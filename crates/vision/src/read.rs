//! The read pipeline: crops → features → classifier → learned blend → per-image consistency →
//! orientation → chess constraints → highlight analysis.

use crate::features::{features, SquareStats};
use crate::img::{square_crop, Homography};
use crate::learn::ProtoStore;
use crate::model::{label_index, model, LABELS, NCLASS};
use crate::{Alt, Quad, ReadOptions, ReadResult, RgbaImage, Source, SquareRead};

pub(crate) struct Squares {
    /// image-oriented, index = row*8 + col (row 0 = top of image)
    pub feats: Vec<Vec<f32>>,
    pub stats: Vec<SquareStats>,
}

pub(crate) fn extract(img: &RgbaImage, quad: &Quad) -> Option<Squares> {
    let hm = Homography::from_quad(&quad.corners)?;
    let mut feats = Vec::with_capacity(64);
    let mut stats = Vec::with_capacity(64);
    for r in 0..8 {
        for c in 0..8 {
            let crop = square_crop(img, &hm, r, c, 0.0);
            let (f, s) = features(&crop);
            feats.push(f);
            stats.push(s);
        }
    }
    Some(Squares { feats, stats })
}

pub(crate) fn validate(img: &RgbaImage) -> Result<(), String> {
    if img.width < 16 || img.height < 16 {
        return Err("The image is too small to contain a readable board.".into());
    }
    let need = img.width as usize * img.height as usize * 4;
    if img.data.len() < need {
        return Err(format!("Image data is {} bytes, expected {}.", img.data.len(), need));
    }
    Ok(())
}

pub(crate) fn quad_ok(img: &RgbaImage, q: &Quad) -> bool {
    let (w, h) = (img.width as f32, img.height as f32);
    let finite = q.corners.iter().all(|c| c[0].is_finite() && c[1].is_finite());
    if !finite {
        return false;
    }
    // area must be reasonable
    let c = &q.corners;
    let mut area = 0f32;
    for i in 0..4 {
        let j = (i + 1) % 4;
        area += c[i][0] * c[j][1] - c[j][0] * c[i][1];
    }
    let area = area.abs() / 2.0;
    area > 64.0 * 16.0 && c.iter().all(|p| p[0] > -w && p[0] < 2.0 * w && p[1] > -h && p[1] < 2.0 * h)
}

pub(crate) fn square_name_for(r: usize, c: usize, wab: bool) -> String {
    let (file, rank) = if wab { (c, 8 - r) } else { (7 - c, r + 1) };
    format!("{}{}", (b'a' + file as u8) as char, rank)
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let mut ab = 0f32;
    let mut aa = 0f32;
    let mut bb = 0f32;
    for (x, y) in a.iter().zip(b) {
        ab += x * y;
        aa += x * x;
        bb += y * y;
    }
    if aa <= 1e-12 || bb <= 1e-12 {
        return 0.0;
    }
    ab / (aa.sqrt() * bb.sqrt())
}

fn argmax(p: &[f32]) -> usize {
    let mut b = 0;
    for i in 1..p.len() {
        if p[i] > p[b] {
            b = i;
        }
    }
    b
}

fn renorm(p: &mut [f32]) {
    let s: f32 = p.iter().sum();
    if s > 0.0 {
        for v in p.iter_mut() {
            *v /= s;
        }
    } else {
        for v in p.iter_mut() {
            *v = 1.0 / NCLASS as f32;
        }
    }
}

pub(crate) fn read(img: &RgbaImage, opts: &ReadOptions) -> Result<ReadResult, String> {
    validate(img)?;
    let m = model().ok_or("The piece classifier failed to load.")?;
    let mut warnings: Vec<String> = Vec::new();
    let quad = match &opts.quad {
        Some(q) => {
            if !quad_ok(img, q) {
                return Err("The board outline is invalid (corners are too close together or off the image).".into());
            }
            q.clone()
        }
        None => match crate::detect::detect(img) {
            Some((q, conf)) => {
                if conf < 0.5 {
                    warnings.push("Not sure this is the whole board; check the outline.".into());
                }
                q
            }
            None => {
                return Err("Couldn't find a chessboard in this image. Drag the outline onto the board's corners and read again.".into())
            }
        },
    };
    let sq = extract(img, &quad).ok_or("The board outline is degenerate.")?;

    // --- classifier
    let mut probs: Vec<Vec<f32>> = Vec::with_capacity(64);
    let mut hidden: Vec<Vec<f32>> = Vec::with_capacity(64);
    for f in &sq.feats {
        let (p, h) = m.predict(f);
        probs.push(p);
        hidden.push(h);
    }

    // --- learned prototypes from earlier corrections
    if let Some(l) = &opts.learned {
        if let Some(store) = ProtoStore::from_learned(l) {
            store.blend(opts.source, &hidden, &mut probs);
        }
    }

    // --- per-image consistency: identical-looking occupied squares share evidence
    consistency(&hidden, &mut probs);

    // --- chess constraints independent of orientation: no pawns on image rows 0 / 7
    for c in 0..8 {
        for r in [0usize, 7] {
            let p = &mut probs[r * 8 + c];
            p[label_index(Some('P'))] *= 0.02;
            p[label_index(Some('p'))] *= 0.02;
            renorm(p);
        }
    }

    // --- orientation
    let (wab, oconf) = match opts.white_at_bottom {
        Some(v) => (v, 1.0),
        None => orientation(&probs, &sq.stats),
    };

    // --- exactly one king per side, at most 8 pawns per side
    for (k, name) in [('K', "white"), ('k', "black")] {
        let ki = label_index(Some(k));
        let best = (0..64).max_by(|a, b| probs[*a][ki].partial_cmp(&probs[*b][ki]).unwrap()).unwrap();
        let pk = probs[best][ki];
        if pk > 0.01 {
            for i in 0..64 {
                if i != best {
                    probs[i][ki] *= 0.05;
                    renorm(&mut probs[i]);
                }
            }
            if argmax(&probs[best]) != ki {
                if pk < 0.15 {
                    warnings.push(format!("Couldn't clearly see the {} king; please check it.", name));
                }
                for v in probs[best].iter_mut() {
                    *v *= 0.25;
                }
                probs[best][ki] = probs[best][ki] / 0.25 * 0.25 + 0.75;
                renorm(&mut probs[best]);
            }
        } else {
            warnings.push(format!("No {} king found.", name));
        }
    }
    for pc in ['P', 'p'] {
        let pi = label_index(Some(pc));
        let mut idx: Vec<usize> = (0..64).filter(|i| argmax(&probs[*i]) == pi).collect();
        if idx.len() > 8 {
            idx.sort_by(|a, b| probs[*b][pi].partial_cmp(&probs[*a][pi]).unwrap());
            for &i in &idx[8..] {
                probs[i][pi] *= 0.1;
                renorm(&mut probs[i]);
            }
        }
    }

    // --- labels
    let labels: Vec<usize> = probs.iter().map(|p| argmax(p)).collect();

    // --- highlights → last move and side to move
    let (last_sq, stm) = highlights(&sq.stats, &labels, wab);

    // --- photos are a beta feature
    let photo = opts.source == Source::Photo;
    if photo {
        warnings.push(
            "Photo reading is experimental: piece placement and colours are usually right, but piece types often need fixing."
                .into(),
        );
    }

    // --- assemble in FEN order
    let mut squares = Vec::with_capacity(64);
    let mut placement = String::new();
    for rank in (1..=8).rev() {
        let mut empty = 0;
        for file in 0..8 {
            let (r, c) = if wab { (8 - rank, file) } else { (rank - 1, 7 - file) };
            let i = r * 8 + c;
            let p = &probs[i];
            let li = labels[i];
            let mut order: Vec<usize> = (0..NCLASS).collect();
            order.sort_by(|a, b| p[*b].partial_cmp(&p[*a]).unwrap());
            let mut conf = p[li];
            if photo && li != 0 {
                conf = conf.min(0.6);
            }
            let alternatives = order.iter().skip(1).take(2).filter(|k| p[**k] > 0.01).map(|k| Alt { piece: LABELS[*k], p: p[*k] }).collect();
            squares.push(SquareRead {
                square: format!("{}{}", (b'a' + file as u8) as char, rank),
                piece: LABELS[li],
                confidence: conf,
                alternatives,
            });
            match LABELS[li] {
                None => empty += 1,
                Some(ch) => {
                    if empty > 0 {
                        placement.push_str(&empty.to_string());
                        empty = 0;
                    }
                    placement.push(ch);
                }
            }
        }
        if empty > 0 {
            placement.push_str(&empty.to_string());
        }
        if rank > 1 {
            placement.push('/');
        }
    }
    let low = squares.iter().filter(|s| s.confidence < 0.6).count();
    if low > 0 && !photo {
        warnings.push(format!("{} square{} read with low confidence.", low, if low == 1 { "" } else { "s" }));
    }
    if opts.white_at_bottom.is_none() && oconf < 0.5 {
        warnings.push("Not sure which side is at the bottom; flip the board if needed.".into());
    }
    Ok(ReadResult {
        placement,
        squares,
        quad,
        white_at_bottom: wab,
        orientation_confidence: oconf,
        side_to_move_hint: stm,
        last_move_squares: last_sq,
        warnings,
    })
}

fn consistency(hidden: &[Vec<f32>], probs: &mut [Vec<f32>]) {
    const TAU: f32 = 0.96;
    let occ: Vec<usize> = (0..64).filter(|i| probs[*i][0] < 0.5).collect();
    let logp: Vec<Vec<f32>> = probs.iter().map(|p| p.iter().map(|v| v.max(1e-6).ln()).collect()).collect();
    let mut out: Vec<(usize, Vec<f32>)> = Vec::new();
    for &i in &occ {
        let mut acc = logp[i].clone();
        let mut wsum = 1.0f32;
        for &j in &occ {
            if i == j {
                continue;
            }
            let s = cosine(&hidden[i], &hidden[j]);
            if s > TAU {
                let w = (s - TAU) / (1.0 - TAU) * 0.8;
                for k in 0..NCLASS {
                    acc[k] += w * logp[j][k];
                }
                wsum += w;
            }
        }
        if wsum > 1.0 {
            let mut p: Vec<f32> = acc.iter().map(|v| (v / wsum).exp()).collect();
            renorm(&mut p);
            out.push((i, p));
        }
    }
    for (i, p) in out {
        probs[i] = p;
    }
}

/// Digit ink relative to the mean, for '1'..'8' (averaged over common UI fonts).
const DIGIT_INK: [f32; 8] = [0.741, 0.974, 1.02, 1.021, 1.055, 1.173, 0.737, 1.278];

/// Coordinate labels: correlate corner ink down an edge column with the digit-ink pattern,
/// using only squares that look empty (pieces would add ink). Returns a signed correlation
/// (+ = white at bottom) and whether labels seem present.
fn label_orientation(stats: &[SquareStats], probs: &[Vec<f32>]) -> (f32, bool) {
    // white at bottom: rows top..bottom read 8..1
    let mut d = [0f32; 8];
    for r in 0..8 {
        d[r] = DIGIT_INK[7 - r] - DIGIT_INK[r];
    }
    let mut best = (0f32, false);
    for c in [0usize, 7] {
        let rows: Vec<usize> = (0..8).filter(|r| probs[r * 8 + c][0] > 0.5 && stats[r * 8 + c].ring_texture < 0.04).collect();
        if rows.len() < 4 {
            continue;
        }
        for k in 0..4 {
            let v: Vec<f32> = rows.iter().map(|r| stats[r * 8 + c].corner_ink[k]).collect();
            let dd: Vec<f32> = rows.iter().map(|r| d[*r]).collect();
            let n = v.len() as f32;
            let mean = v.iter().sum::<f32>() / n;
            let minv = v.iter().cloned().fold(f32::MAX, f32::min);
            let maxv = v.iter().cloned().fold(f32::MIN, f32::max);
            // labels: every empty square in the column has a little ink, none is full
            if mean < 0.03 || minv < 0.01 || maxv > 0.6 {
                continue;
            }
            let md = dd.iter().sum::<f32>() / n;
            let sv = v.iter().map(|x| (x - mean) * (x - mean)).sum::<f32>().sqrt();
            let sd = dd.iter().map(|x| (x - md) * (x - md)).sum::<f32>().sqrt();
            if sv < 1e-4 || sd < 1e-4 {
                continue;
            }
            let corr: f32 = v.iter().zip(&dd).map(|(x, w)| (x - mean) * (w - md)).sum::<f32>() / (sv * sd);
            // fewer rows = weaker evidence
            let corr = corr * (rows.len() as f32 / 8.0).sqrt();
            if corr.abs() > best.0.abs() {
                best = (corr, true);
            }
        }
    }
    best
}

/// Rough rank priors (own perspective, rank 1..8) for pawns and kings in real games.
const PAWN_RANK: [f32; 8] = [0.001, 0.45, 0.2, 0.17, 0.11, 0.05, 0.02, 0.001];
const KING_RANK: [f32; 8] = [0.55, 0.2, 0.1, 0.06, 0.04, 0.025, 0.015, 0.01];
const PIECE_RANK: [f32; 8] = [0.3, 0.2, 0.17, 0.12, 0.09, 0.06, 0.04, 0.02];

/// Returns (white_at_bottom, confidence).
fn orientation(probs: &[Vec<f32>], stats: &[SquareStats]) -> (bool, f32) {
    // log-likelihood ratio of "white at bottom" vs "black at bottom"
    let mut score = 0f32;
    for r in 0..8 {
        // white's own rank (0-based) for this image row if white is at the bottom; flipped otherwise
        let wr_wab = 7 - r;
        let wr_flip = r;
        for c in 0..8 {
            let p = &probs[r * 8 + c];
            let llr = |prior: &[f32; 8], own_wab: usize, own_flip: usize| (prior[own_wab] / prior[own_flip]).ln();
            // white pieces: own rank = wr; black pieces: own rank = 7 - wr
            score += p[1] * llr(&PAWN_RANK, wr_wab, wr_flip) + p[7] * llr(&PAWN_RANK, 7 - wr_wab, 7 - wr_flip);
            score += p[6] * llr(&KING_RANK, wr_wab, wr_flip) + p[12] * llr(&KING_RANK, 7 - wr_wab, 7 - wr_flip);
            let wo: f32 = (2..6).map(|k| p[k]).sum();
            let bo: f32 = (8..12).map(|k| p[k]).sum();
            score += 0.5 * (wo * llr(&PIECE_RANK, wr_wab, wr_flip) + bo * llr(&PIECE_RANK, 7 - wr_wab, 7 - wr_flip));
        }
    }
    let (lc, present) = label_orientation(stats, probs);
    // labels, when clearly present, are far more reliable than piece placement
    if present && lc.abs() > 0.4 {
        score += 60.0 * (lc - 0.3 * lc.signum());
    }
    let conf = 1.0 - (-score.abs() / 4.0).exp();
    (score >= 0.0, conf)
}

/// A check glow shifts the square towards red: red rises relative to both green and blue.
fn is_red_shift(d: [f32; 3]) -> bool {
    d[0] - d[1] > 0.1 && d[0] - d[2] > 0.05 && d[1] < 0.0
}

fn highlights(stats: &[SquareStats], labels: &[usize], wab: bool) -> (Vec<String>, Option<char>) {
    // class medians of ring colour per parity
    let mut med = [[0f32; 3]; 2];
    for par in 0..2 {
        for ch in 0..3 {
            let v: Vec<f32> = (0..64).filter(|i| (i / 8 + i % 8) % 2 == par).map(|i| stats[i].inset_rgb[ch]).collect();
            med[par][ch] = crate::img::median(&v);
        }
    }
    let dev: Vec<[f32; 3]> = (0..64)
        .map(|i| {
            let par = (i / 8 + i % 8) % 2;
            let r = stats[i].inset_rgb;
            [r[0] - med[par][0], r[1] - med[par][1], r[2] - med[par][2]]
        })
        .collect();
    let mag: Vec<f32> = dev.iter().map(|d| (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt()).collect();
    let base = crate::img::median(&mag);
    let thr = (4.0 * base).max(0.06);
    // highlight candidates: clearly tinted, flat (not hatched / grainy) squares with a coloured shift
    let chroma = |d: [f32; 3]| d[0].max(d[1]).max(d[2]) - d[0].min(d[1]).min(d[2]);
    let mut cand: Vec<usize> = (0..64).filter(|i| mag[*i] > thr && stats[*i].ring_texture < 0.08 && chroma(dev[*i]) > 0.03).collect();
    cand.sort_by(|a, b| mag[*b].partial_cmp(&mag[*a]).unwrap());
    let wk = label_index(Some('K'));
    let bk = label_index(Some('k'));

    // check glow: red tint around a king
    let mut check: Option<char> = None;
    for i in 0..64 {
        if labels[i] == wk || labels[i] == bk {
            let d = dev[i];
            if is_red_shift(d) {
                check = Some(if labels[i] == wk { 'w' } else { 'b' });
            }
        }
    }

    let mut last = Vec::new();
    let mut stm = None;
    // Best pair explained by one translucent overlay: ring = (1-a)*bg + a*C, same a and C.
    let ring = |i: usize| stats[i].inset_rgb;
    let bgc = |i: usize| med[(i / 8 + i % 8) % 2];
    let mut best_pair: Option<(usize, usize, f32)> = None;
    let top: Vec<usize> = cand.iter().cloned().take(6).collect();
    for x in 0..top.len() {
        for y in x + 1..top.len() {
            let (i, j) = (top[x], top[y]);
            let (oi, oj, bi, bj) = (ring(i), ring(j), bgc(i), bgc(j));
            let dob: Vec<f32> = (0..3).map(|k| oi[k] - oj[k]).collect();
            let dbg: Vec<f32> = (0..3).map(|k| bi[k] - bj[k]).collect();
            let nb = dbg.iter().map(|v| v * v).sum::<f32>();
            let (one_minus_a, resid) = if nb < 1e-4 {
                // same background: the two tinted squares must look the same
                (f32::NAN, dob.iter().map(|v| v * v).sum::<f32>().sqrt())
            } else {
                let t = dob.iter().zip(&dbg).map(|(a, b)| a * b).sum::<f32>() / nb;
                let r = dob.iter().zip(&dbg).map(|(a, b)| (a - t * b).powi(2)).sum::<f32>().sqrt();
                (t, r)
            };
            if !one_minus_a.is_nan() {
                let a = 1.0 - one_minus_a;
                if !(0.08..=0.97).contains(&a) {
                    continue;
                }
                // implied overlay colour must be a real colour
                let ok = (0..3).all(|k| {
                    let c = (oi[k] - one_minus_a * bi[k]) / a;
                    (-0.15..=1.15).contains(&c)
                });
                if !ok {
                    continue;
                }
            }
            let scale = mag[i].min(mag[j]);
            let rel = resid / scale.max(1e-3);
            if rel < 0.35 && best_pair.map_or(true, |b| rel < b.2) {
                best_pair = Some((i, j, rel));
            }
        }
    }
    let pair = best_pair.map(|(i, j, _)| (i, j));
    if let Some((a, b)) = pair {
        let (da, db) = (dev[a], dev[b]);
        let redish = is_red_shift;
        let king_sq = |i: usize| labels[i] == wk || labels[i] == bk;
        let is_check_glow = (redish(da) && king_sq(a)) || (redish(db) && king_sq(b));
        if !is_check_glow {
            last = vec![square_name_for(a / 8, a % 8, wab), square_name_for(b / 8, b % 8, wab)];
            let occ_a = labels[a] != 0;
            let occ_b = labels[b] != 0;
            let to = if occ_a && !occ_b {
                Some(a)
            } else if occ_b && !occ_a {
                Some(b)
            } else {
                None
            };
            if let Some(t) = to {
                let white = (1..7).contains(&labels[t]);
                stm = Some(if white { 'b' } else { 'w' });
                let from = if t == a { b } else { a };
                last = vec![square_name_for(from / 8, from % 8, wab), square_name_for(t / 8, t % 8, wab)];
            }
            // a king on a highlighted square is tinted, not in check
            if check.is_some() {
                let kings_hl = [a, b].iter().any(|&i| king_sq(i));
                if kings_hl {
                    check = None;
                }
            }
        }
    }
    if check.is_some() {
        stm = check;
    }
    (last, stm)
}
