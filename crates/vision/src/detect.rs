//! Board detection for screenshots.
//!
//! A board's internal grid lines are columns (rows) where the horizontal (vertical) gradient
//! flips sign every square: light→dark then dark→light along the same line. For each column we
//! sum positive and negative gradients separately and keep `min(pos, neg)`, which is large only
//! when both signs are present. Seven equally spaced peaks = the 7 internal lines. Candidates
//! from both axes are combined and verified by checking that the 64 squares really alternate
//! between two background tones.

use crate::img::{blur3, to_gray, Gray, Integral};
use crate::{Quad, RgbaImage};

#[derive(Clone, Copy, Debug)]
struct Lattice {
    o: f32,
    p: f32,
    score: f32,
}

const GRAD_T: f32 = 0.015;

/// Gradient sums with prefix sums so profiles restricted to a band are O(length).
struct Grads {
    w: usize,
    h: usize,
    /// column-cumulative (over y) of positive / negative dx: (h+1) x w
    cxp: Vec<f32>,
    cxn: Vec<f32>,
    /// row-cumulative (over x) of positive / negative dy: h x (w+1)
    cyp: Vec<f32>,
    cyn: Vec<f32>,
}

impl Grads {
    fn new(g: &Gray) -> Self {
        let (w, h) = (g.w, g.h);
        let mut cxp = vec![0f32; (h + 1) * w];
        let mut cxn = vec![0f32; (h + 1) * w];
        let mut cyp = vec![0f32; h * (w + 1)];
        let mut cyn = vec![0f32; h * (w + 1)];
        for y in 0..h {
            let r = &g.d[y * w..(y + 1) * w];
            for x in 0..w {
                let (mut p, mut n) = (0f32, 0f32);
                if x + 1 < w {
                    let d = r[x + 1] - r[x];
                    if d > GRAD_T {
                        p = d;
                    } else if d < -GRAD_T {
                        n = -d;
                    }
                }
                cxp[(y + 1) * w + x] = cxp[y * w + x] + p;
                cxn[(y + 1) * w + x] = cxn[y * w + x] + n;
            }
            let mut ap = 0f32;
            let mut an = 0f32;
            for x in 0..w {
                if y + 1 < h {
                    let d = g.d[(y + 1) * w + x] - r[x];
                    if d > GRAD_T {
                        ap += d;
                    } else if d < -GRAD_T {
                        an -= d;
                    }
                }
                cyp[y * (w + 1) + x + 1] = ap;
                cyn[y * (w + 1) + x + 1] = an;
            }
        }
        Grads { w, h, cxp, cxn, cyp, cyn }
    }
    /// Column profile over rows [y0, y1): min(sum pos dx, sum neg dx).
    fn col(&self, y0: usize, y1: usize) -> Vec<f32> {
        let (y0, y1) = (y0.min(self.h), y1.min(self.h));
        let w = self.w;
        (0..w)
            .map(|x| {
                let p = self.cxp[y1 * w + x] - self.cxp[y0 * w + x];
                let n = self.cxn[y1 * w + x] - self.cxn[y0 * w + x];
                p.min(n).max(0.0)
            })
            .collect()
    }
    /// Row profile over columns [x0, x1).
    fn row(&self, x0: usize, x1: usize) -> Vec<f32> {
        let (x0, x1) = (x0.min(self.w), x1.min(self.w));
        let w1 = self.w + 1;
        (0..self.h)
            .map(|y| {
                let p = self.cyp[y * w1 + x1] - self.cyp[y * w1 + x0];
                let n = self.cyn[y * w1 + x1] - self.cyn[y * w1 + x0];
                p.min(n).max(0.0)
            })
            .collect()
    }
}

#[inline]
fn interp(prof: &[f32], x: f32) -> f32 {
    if x < 0.0 {
        return 0.0;
    }
    let i = x.floor() as usize;
    if i + 1 >= prof.len() {
        return if i < prof.len() { prof[i] } else { 0.0 };
    }
    let f = x - i as f32;
    prof[i] * (1.0 - f) + prof[i + 1] * f
}

fn robust_score(v: &mut [f32; 7]) -> f32 {
    let mut s = *v;
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let med = s[3];
    let cap = 1.5 * med;
    // weakest line matters: a real board has all seven.
    v.iter().map(|x| x.min(cap)).sum::<f32>() + 2.0 * s[1]
}

/// Find the best lattices (7 internal lines, period p) in a profile, by hypothesising lattices
/// from pairs of profile peaks.
fn find_lattices(prof: &[f32], pmin: f32, pmax: f32, top: usize) -> Vec<Lattice> {
    let n = prof.len();
    if n < 16 || pmax < pmin {
        return vec![];
    }
    let mut m3 = vec![0f32; n];
    for i in 0..n {
        let a = if i > 0 { prof[i - 1] } else { 0.0 };
        let c = if i + 1 < n { prof[i + 1] } else { 0.0 };
        m3[i] = prof[i].max(a).max(c);
    }
    // local maxima
    let mut peaks: Vec<(usize, f32)> = (1..n - 1)
        .filter(|&i| prof[i] > 0.0 && prof[i] >= prof[i - 1] && prof[i] > prof[i + 1])
        .map(|i| (i, prof[i]))
        .collect();
    peaks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    peaks.truncate(80);
    peaks.sort_by_key(|p| p.0);
    let mut cands: Vec<Lattice> = Vec::new();
    for i in 0..peaks.len() {
        for j in i + 1..peaks.len() {
            let d = (peaks[j].0 - peaks[i].0) as f32;
            if d > 6.0 * pmax + 2.0 {
                break;
            }
            for m in 1..=6usize {
                let p = d / m as f32;
                if p < pmin || p > pmax {
                    continue;
                }
                for k in 1..=(7 - m) {
                    let o = peaks[i].0 as f32 - k as f32 * p;
                    if o < -0.6 * p || o + 8.0 * p > n as f32 + 0.6 * p {
                        continue;
                    }
                    let mut v = [0f32; 7];
                    for kk in 0..7 {
                        let x = (o + (kk + 1) as f32 * p).round();
                        let xi = if x < 0.0 { 0 } else { (x as usize).min(n - 1) };
                        v[kk] = m3[xi];
                    }
                    let s = robust_score(&mut v);
                    cands.push(Lattice { o, p, score: s });
                }
            }
        }
    }
    cands.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap());
    let mut out: Vec<Lattice> = Vec::new();
    for c in cands {
        if out.iter().any(|q| (q.p - c.p).abs() < 0.06 * q.p && (q.o - c.o).abs() < 0.35 * q.p) {
            continue;
        }
        out.push(c);
        if out.len() >= top {
            break;
        }
    }
    out.into_iter().map(|l| refine(prof, l)).collect()
}

/// Sub-pixel refinement of offset and period using the interpolated profile.
fn refine(prof: &[f32], l: Lattice) -> Lattice {
    let mut best = l;
    let mut best_s = -1.0;
    let mut dp = -0.8f32;
    while dp <= 0.8 {
        let p = l.p + dp * (l.p / 40.0).max(1.0);
        let mut d_o = -1.5f32;
        while d_o <= 1.5 {
            let o = l.o + d_o;
            let mut v = [0f32; 7];
            for k in 0..7 {
                v[k] = interp(prof, o + (k + 1) as f32 * p);
            }
            let s: f32 = v.iter().sum::<f32>() + 2.0 * v.iter().cloned().fold(f32::MAX, f32::min);
            if s > best_s {
                best_s = s;
                best = Lattice { o, p, score: l.score };
            }
            d_o += 0.25;
        }
        dp += 0.1;
    }
    best
}

/// Verification: squares must alternate between two tones. Returns (score, contrast).
fn verify(ii: &Integral, ox: f32, px: f32, oy: f32, py: f32) -> (f32, f32) {
    let mut vals = [0f32; 64];
    let b = 0.16;
    let offs: [(f32, f32); 8] = [
        (0.06, 0.06),
        (0.78, 0.06),
        (0.06, 0.78),
        (0.78, 0.78),
        (0.42, 0.04),
        (0.42, 0.80),
        (0.04, 0.42),
        (0.80, 0.42),
    ];
    for r in 0..8 {
        for c in 0..8 {
            let x0 = ox + c as f32 * px;
            let y0 = oy + r as f32 * py;
            let mut s = [0f32; 8];
            let mut n = 0;
            for (dx, dy) in offs.iter() {
                if let Some(m) = ii.mean(x0 + dx * px, y0 + dy * py, x0 + (dx + b) * px, y0 + (dy + b) * py) {
                    s[n] = m;
                    n += 1;
                }
            }
            if n < 4 {
                return (0.0, 0.0);
            }
            let sl = &mut s[..n];
            sl.sort_by(|a, b| a.partial_cmp(b).unwrap());
            vals[r * 8 + c] = sl[n / 2];
        }
    }
    let mut a: Vec<f32> = Vec::with_capacity(32);
    let mut bb: Vec<f32> = Vec::with_capacity(32);
    for r in 0..8 {
        for c in 0..8 {
            if (r + c) % 2 == 0 {
                a.push(vals[r * 8 + c]);
            } else {
                bb.push(vals[r * 8 + c]);
            }
        }
    }
    let ma = crate::img::median(&a);
    let mb = crate::img::median(&bb);
    let contrast = (ma - mb).abs();
    if contrast < 0.02 {
        return (0.0, contrast);
    }
    let mut dev: Vec<f32> = a.iter().map(|v| (v - ma).abs()).chain(bb.iter().map(|v| (v - mb).abs())).collect();
    dev.sort_by(|x, y| x.partial_cmp(y).unwrap());
    let trimmed = &dev[..58];
    let disp = trimmed.iter().sum::<f32>() / trimmed.len() as f32;
    let consistent = dev.iter().filter(|d| **d < contrast * 0.35).count() as f32 / 64.0;
    let score = contrast / (disp + 0.012) * consistent * consistent;
    (score, contrast)
}

/// Cheap checkerboard score: three border boxes per square, robust class statistics.
fn verify_fast(ii: &Integral, ox: f32, px: f32, oy: f32, py: f32) -> f32 {
    let mut cls: [Vec<f32>; 2] = [Vec::with_capacity(32), Vec::with_capacity(32)];
    for r in 0..8 {
        for c in 0..8 {
            let x0 = ox + c as f32 * px;
            let y0 = oy + r as f32 * py;
            let mut v = [0f32; 3];
            let mut n = 0;
            for (dx, dy) in [(0.06f32, 0.06f32), (0.76, 0.06), (0.06, 0.42)] {
                if let Some(m) = ii.mean(x0 + dx * px, y0 + dy * py, x0 + (dx + 0.18) * px, y0 + (dy + 0.18) * py) {
                    v[n] = m;
                    n += 1;
                }
            }
            if n == 0 {
                return 0.0;
            }
            let m = if n == 3 { v[0] + v[1] + v[2] - v[0].max(v[1]).max(v[2]) - v[0].min(v[1]).min(v[2]) } else { v[0] };
            cls[(r + c) % 2].push(m);
        }
    }
    let ma = crate::img::median(&cls[0]);
    let mb = crate::img::median(&cls[1]);
    let c = (ma - mb).abs();
    let mut dev: Vec<f32> = cls[0].iter().map(|v| (v - ma).abs()).chain(cls[1].iter().map(|v| (v - mb).abs())).collect();
    let mad = {
        let k = 40;
        dev.select_nth_unstable_by(k, |a, b| a.partial_cmp(b).unwrap());
        dev[k]
    };
    c / (mad + 0.012)
}

/// Ratio of gradient-line strength on the lattice lines vs. half a square away, measured at the
/// pyramid level where squares are ~10-25 px (texture and hatching average out there).
fn sharpness(pyr: &[(usize, Grads)], ox: f32, px: f32, oy: f32, py: f32) -> f32 {
    let mut pick = &pyr[0];
    for l in pyr {
        if px / (l.0 as f32) >= 10.0 {
            pick = l;
        }
    }
    let (lv, gr) = (pick.0 as f32, &pick.1);
    let (ox, px, oy, py) = ((ox - (lv - 1.0) / 2.0) / lv, px / lv, (oy - (lv - 1.0) / 2.0) / lv, py / lv);
    let clampu = |v: f32, n: usize| (v.max(0.0) as usize).min(n);
    let colp = gr.col(clampu(oy, gr.h), clampu(oy + 8.0 * py, gr.h));
    let rowp = gr.row(clampu(ox, gr.w), clampu(ox + 8.0 * px, gr.w));
    let ratio = |prof: &[f32], o: f32, p: f32| {
        let (mut on, mut off) = (0f32, 0f32);
        for k in 1..8 {
            on += interp(prof, o + k as f32 * p);
            off += interp(prof, o + (k as f32 - 0.5) * p);
        }
        off += interp(prof, o + 7.5 * p);
        on / 7.0 / (off / 8.0 + 1e-3)
    };
    ratio(&colp, ox, px).min(ratio(&rowp, oy, py))
}

/// With the period known from one axis, find the best offset on the other axis.
/// `x_axis` = search the x offset using columns restricted to the board's rows.
fn fixed_period_offset(gr: &Grads, x_axis: bool, o_other: f32, p: f32, o_guess: f32) -> f32 {
    let clampu = |v: f32, n: usize| (v.max(0.0) as usize).min(n);
    let prof = if x_axis {
        gr.col(clampu(o_other, gr.h), clampu(o_other + 8.0 * p, gr.h))
    } else {
        gr.row(clampu(o_other, gr.w), clampu(o_other + 8.0 * p, gr.w))
    };
    let n = prof.len() as f32;
    let mut best = (f32::MIN, o_guess);
    let mut o = -0.3 * p;
    while o + 8.0 * p <= n + 0.3 * p {
        let mut v = [0f32; 7];
        for k in 0..7 {
            v[k] = interp(&prof, o + (k + 1) as f32 * p);
        }
        let s = robust_score(&mut v);
        if s > best.0 {
            best = (s, o);
        }
        o += 0.5;
    }
    best.1
}

/// Candidate lattices found at one pyramid level, in level pixels.
fn candidates(gr: &Grads, pmin: f32, out: &mut Vec<(Lattice, Lattice)>) {
    let (w, h) = (gr.w, gr.h);
    let pmax_x = (w as f32 / 7.6).min(h as f32 / 7.0);
    let pmax_y = (h as f32 / 7.6).min(w as f32 / 7.0);
    if pmax_x < pmin || pmax_y < pmin {
        return;
    }
    let band = |o: f32, p: f32, n: usize| ((o.max(0.0)) as usize, ((o + 8.0 * p).max(0.0) as usize).min(n));
    // profiles over the full extent and over overlapping halves / quarters, so a small board
    // next to a big text panel still produces peaks
    let bands = |n: usize| {
        let mut v = vec![(0usize, n)];
        for parts in [2usize, 4] {
            let step = n / parts;
            if step < 64 {
                break;
            }
            let mut a = 0;
            while a + step <= n {
                v.push((a, (a + 2 * step).min(n)));
                if a + 2 * step >= n {
                    break;
                }
                a += step;
            }
        }
        v
    };
    let mut xs: Vec<Lattice> = Vec::new();
    for (y0, y1) in bands(h) {
        let pm = pmax_x.min((y1 - y0) as f32 / 7.0);
        xs.extend(find_lattices(&gr.col(y0, y1), pmin, pm, if y0 == 0 && y1 == h { 5 } else { 2 }));
    }
    let mut ys: Vec<Lattice> = Vec::new();
    for (x0, x1) in bands(w) {
        let pm = pmax_y.min((x1 - x0) as f32 / 7.0);
        ys.extend(find_lattices(&gr.row(x0, x1), pmin, pm, if x0 == 0 && x1 == w { 5 } else { 2 }));
    }
    for lx in xs {
        let (x0, x1) = band(lx.o, lx.p, w);
        if x1 <= x0 + 8 {
            continue;
        }
        for ly in find_lattices(&gr.row(x0, x1), (lx.p * 0.975).max(pmin), lx.p * 1.025, 3) {
            let (y0, y1) = band(ly.o, ly.p, h);
            let lx2 = if y1 > y0 + 8 { refine(&gr.col(y0, y1), lx) } else { lx };
            out.push((lx2, ly));
        }
    }
    for ly in ys {
        let (y0, y1) = band(ly.o, ly.p, h);
        if y1 <= y0 + 8 {
            continue;
        }
        for lx in find_lattices(&gr.col(y0, y1), (ly.p * 0.975).max(pmin), ly.p * 1.025, 3) {
            let (x0, x1) = band(lx.o, lx.p, w);
            let ly2 = if x1 > x0 + 8 { refine(&gr.row(x0, x1), ly) } else { ly };
            out.push((lx, ly2));
        }
    }
}

/// Detect the board. Returns quad and confidence 0..1.
pub fn detect(img: &RgbaImage) -> Option<(Quad, f32)> {
    let (iw, ih) = (img.width as usize, img.height as usize);
    if iw < 64 || ih < 64 || img.data.len() < iw * ih * 4 {
        return None;
    }
    // Base level at <= ~1600 px on the long side, plus coarser levels (hatched / textured
    // squares average out there).
    let base = ((iw.max(ih) + 1599) / 1600).max(1);
    let g0 = to_gray(img, base);
    let ii = Integral::new(&g0);
    let mut cands: Vec<(Lattice, Lattice, f32)> = Vec::new();
    let mut level = 1usize;
    let mut g = blur3(&g0);
    let mut pyr: Vec<(usize, Grads)> = Vec::new();
    loop {
        let mut v = Vec::new();
        // squares under ~10 px at a level are found at finer levels
        let gr = Grads::new(&g);
        candidates(&gr, if level == 1 { 12.0 / base as f32 } else { 9.0 }.max(8.0), &mut v);
        pyr.push((level, gr));
        let f = level as f32;
        for (lx, ly) in v {
            let s = |l: Lattice| Lattice { o: l.o * f + (f - 1.0) / 2.0, p: l.p * f, score: l.score };
            cands.push((s(lx), s(ly), f));
        }
        if g.w.min(g.h) < 160 || level >= 4 {
            break;
        }
        // next level: 2x box downscale
        let (w2, h2) = (g.w / 2, g.h / 2);
        let mut d = vec![0f32; w2 * h2];
        for y in 0..h2 {
            for x in 0..w2 {
                d[y * w2 + x] = 0.25 * (g.d[2 * y * g.w + 2 * x] + g.d[2 * y * g.w + 2 * x + 1] + g.d[(2 * y + 1) * g.w + 2 * x] + g.d[(2 * y + 1) * g.w + 2 * x + 1]);
            }
        }
        g = Gray { w: w2, h: h2, d };
        level *= 2;
    }
    let (w, h) = (g0.w as f32, g0.h as f32);
    // stage 1: dedupe and score every candidate (with ±1-square shifts) using a cheap check
    cands.retain(|(lx, ly, _)| (lx.p / ly.p - 1.0).abs() <= 0.06);
    let mut uniq: Vec<(f32, f32, f32, f32)> = Vec::new();
    for (lx, ly, _) in &cands {
        for sx in [-1.0f32, 0.0, 1.0] {
            for sy in [-1.0f32, 0.0, 1.0] {
                let (ox, oy) = (lx.o + sx * lx.p, ly.o + sy * ly.p);
                let (tx, ty) = (0.25 * lx.p, 0.25 * ly.p);
                if ox < -tx || oy < -ty || ox + 8.0 * lx.p > w + tx || oy + 8.0 * ly.p > h + ty {
                    continue;
                }
                if uniq.iter().any(|u| (u.0 - ox).abs() < 0.04 * lx.p && (u.2 - oy).abs() < 0.04 * ly.p && (u.1 / lx.p - 1.0).abs() < 0.005 && (u.3 / ly.p - 1.0).abs() < 0.005) {
                    continue;
                }
                uniq.push((ox, lx.p, oy, ly.p));
            }
        }
    }
    let mut scored: Vec<(f32, (f32, f32, f32, f32))> = uniq
        .iter()
        .map(|u| {
            let f = verify_fast(&ii, u.0, u.1, u.2, u.3);
            let sh = if f > 0.5 { sharpness(&pyr, u.0, u.1, u.2, u.3) } else { 0.0 };
            (f * sh.min(4.0).sqrt(), *u)
        })
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    scored.truncate(30);
    // stage 2: full verification (with a square-forced variant) and grid-line sharpness
    let mut best: Option<(f32, f32, f32, f32, f32)> = None;
    for (_, (ox, px, oy, py)) in scored {
        let pm = 0.5 * (px + py);
        let fy = fixed_period_offset(&pyr[0].1, false, ox, px, oy);
        let fx = fixed_period_offset(&pyr[0].1, true, oy, py, ox);
        let variants = [(ox, px, oy, py), (ox + 4.0 * (px - pm), pm, oy + 4.0 * (py - pm), pm), (ox, pm, oy, pm), (ox, px, fy, px), (fx, py, oy, py)];
        for (vx, vpx, vy, vpy) in variants {
            let (s, _contrast) = verify(&ii, vx, vpx, vy, vpy);
            if s <= 0.0 {
                continue;
            }
            let sh = sharpness(&pyr, vx, vpx, vy, vpy);
            let s = s * sh.min(4.0).sqrt() * (1.0 + 0.15 * (vpx.min(vpy) / 40.0).min(1.0));
            if best.map_or(true, |b| s > b.0) {
                best = Some((s, vx, vpx, vy, vpy));
            }
        }
    }
    let (s, ox, px, oy, py) = best?;
    if s <= 0.0 {
        return None;
    }
    // final sub-pixel polish at the base level
    let gr = &pyr[0].1;
    let lx = refine(&gr.col(oy.max(0.0) as usize, (oy + 8.0 * py).max(0.0) as usize), Lattice { o: ox, p: px, score: 0.0 });
    let ly = refine(&gr.row(ox.max(0.0) as usize, (ox + 8.0 * px).max(0.0) as usize), Lattice { o: oy, p: py, score: 0.0 });
    let (s2, _) = verify(&ii, lx.o, lx.p, ly.o, ly.p);
    let (ox, px, oy, py) = if s2 >= s * 0.95 { (lx.o, lx.p, ly.o, ly.p) } else { (ox, px, oy, py) };
    let f = base as f32;
    let (x0, y0, x1, y1) = (ox * f, oy * f, (ox + 8.0 * px) * f, (oy + 8.0 * py) * f);
    let conf = (1.0 - (-s / 6.0).exp()).clamp(0.0, 1.0);
    Some((Quad { corners: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] }, conf))
}
