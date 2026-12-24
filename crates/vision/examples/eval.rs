//! Evaluate detection + reading on a generated suite.
//! usage: eval <suite_dir> [--gt-quad] [--gt-orient] [--max N] [--learn] [--verbose] [--photo]
//!   --gt-quad    skip detection, use the ground-truth outline (classifier-only numbers)
//!   --gt-orient  force the ground-truth orientation
//!   --learn      per piece set: learn from the first image (ground truth), then read the rest
//!                with and without the learned data
mod common;
use common::*;
use std::collections::BTreeMap;
use std::time::Instant;
use vision::{Learned, Quad, ReadOptions, RgbaImage, Source};

fn fen_squares(p: &str) -> Vec<char> {
    let mut v = Vec::with_capacity(64);
    for row in p.split('/') {
        for ch in row.chars() {
            if let Some(d) = ch.to_digit(10) {
                for _ in 0..d {
                    v.push('.');
                }
            } else {
                v.push(ch);
            }
        }
    }
    v
}

fn quad_err(a: &Quad, b: &[[f32; 2]; 4]) -> f32 {
    let p = ((b[1][0] - b[0][0]).powi(2) + (b[1][1] - b[0][1]).powi(2)).sqrt() / 8.0;
    let mut m = 0f32;
    for i in 0..4 {
        let d = ((a.corners[i][0] - b[i][0]).powi(2) + (a.corners[i][1] - b[i][1]).powi(2)).sqrt();
        m = m.max(d);
    }
    m / p
}

#[derive(Default)]
struct Acc {
    images: usize,
    detected: usize,
    squares: usize,
    correct: usize,
    exact: usize,
    orient_ok: usize,
    occ_ok: usize,
    color_ok: usize,
    stm_total: usize,
    stm_ok: usize,
    stm_false: usize,
    ms: f64,
}

impl Acc {
    fn print(&self, name: &str) {
        let pct = |a: usize, b: usize| if b == 0 { 0.0 } else { 100.0 * a as f64 / b as f64 };
        println!(
            "{:<22} n={:<4} detect={:>5.1}% square={:>6.2}% exact={:>5.1}% orient={:>5.1}% occ={:>6.2}% colour={:>6.2}% stm={:>5.1}% (false {}) {:>6.1} ms/img",
            name,
            self.images,
            pct(self.detected, self.images),
            pct(self.correct, self.squares),
            pct(self.exact, self.images),
            pct(self.orient_ok, self.detected),
            pct(self.occ_ok, self.squares),
            pct(self.color_ok, self.squares),
            pct(self.stm_ok, self.stm_total),
            self.stm_false,
            self.ms / self.images.max(1) as f64
        );
    }
}

fn score(acc: &mut Acc, g: &Gt, r: &Result<vision::ReadResult, String>, ms: f64, gt_quad: bool, confusion: &mut BTreeMap<(char, char), usize>) {
    acc.images += 1;
    acc.ms += ms;
    let truth = fen_squares(&g.placement);
    let r = match r {
        Ok(r) => r,
        Err(_) => {
            acc.squares += 64;
            return;
        }
    };
    let qe = quad_err(&r.quad, &g.quad);
    let det = gt_quad || qe < 0.25;
    if det {
        acc.detected += 1;
    }
    if r.white_at_bottom == g.white_at_bottom && det {
        acc.orient_ok += 1;
    }
    let pred = fen_squares(&r.placement);
    let mut all = true;
    for i in 0..64 {
        acc.squares += 1;
        let (t, p) = (truth[i], pred.get(i).cloned().unwrap_or('?'));
        if t == p {
            acc.correct += 1;
        } else {
            all = false;
            *confusion.entry((t, p)).or_default() += 1;
        }
        if (t == '.') == (p == '.') {
            acc.occ_ok += 1;
            if t == '.' || t.is_uppercase() == p.is_uppercase() {
                acc.color_ok += 1;
            }
        }
    }
    if all {
        acc.exact += 1;
    }
    let gt_stm = g.stm_hint.clone().or(g.check_side.clone());
    match (&gt_stm, r.side_to_move_hint) {
        (Some(t), Some(p)) => {
            acc.stm_total += 1;
            if t.starts_with(p) {
                acc.stm_ok += 1;
            }
        }
        (Some(_), None) => acc.stm_total += 1,
        (None, Some(_)) => acc.stm_false += 1,
        _ => {}
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = &args[1];
    let max: usize = arg(&args, "--max").map(|v| v.parse().unwrap()).unwrap_or(usize::MAX);
    let gt_quad = flag(&args, "--gt-quad");
    let gt_orient = flag(&args, "--gt-orient");
    let verbose = flag(&args, "--verbose");
    let learn = flag(&args, "--learn");
    let gts = load_gt(dir, max);
    let mut total = Acc::default();
    let mut per_set: BTreeMap<String, Acc> = BTreeMap::new();
    let mut per_theme: BTreeMap<String, Acc> = BTreeMap::new();
    let mut per_kind: BTreeMap<String, Acc> = BTreeMap::new();
    let mut confusion: BTreeMap<(char, char), usize> = BTreeMap::new();
    let mut decode_ms = 0f64;
    let mut learned: BTreeMap<String, Learned> = BTreeMap::new();
    let mut with_learn = Acc::default();
    let mut without_learn = Acc::default();
    let mut c2 = BTreeMap::new();
    for g in &gts {
        let td = Instant::now();
        let im = load_image(&format!("{}/{}", dir, g.file));
        decode_ms += td.elapsed().as_secs_f64() * 1000.0;
        let img = RgbaImage { width: im.w, height: im.h, data: &im.rgba };
        let source = if g.source == "photo" { Source::Photo } else { Source::Screenshot };
        let mut opts = ReadOptions {
            source,
            quad: if gt_quad || source == Source::Photo { Some(Quad { corners: g.quad }) } else { None },
            white_at_bottom: if gt_orient { Some(g.white_at_bottom) } else { None },
            learned: None,
        };
        let t = Instant::now();
        let r = vision::read_board(&img, &opts);
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        if learn {
            if let Some(l) = learned.get(&g.set) {
                score(&mut without_learn, g, &r, ms, gt_quad, &mut c2);
                opts.learned = Some(l.clone());
                let r2 = vision::read_board(&img, &opts);
                score(&mut with_learn, g, &r2, ms, gt_quad, &mut c2);
            } else {
                let l = vision::learn(&img, &Quad { corners: g.quad }, g.white_at_bottom, &g.placement, source, None).unwrap();
                learned.insert(g.set.clone(), l);
            }
        }
        if flag(&args, "--orient-fails") {
            if let Ok(rr) = &r {
                if rr.white_at_bottom != g.white_at_bottom && g.kind == "game" {
                    println!("ORIENT {} theme={} set={} conf={:.2}", g.file, g.theme, g.set, rr.orientation_confidence);
                }
            }
        }
        if flag(&args, "--stm-fails") {
            if let Ok(rr) = &r {
                let gt_stm = g.stm_hint.clone().or(g.check_side.clone());
                let ok = match (&gt_stm, rr.side_to_move_hint) { (Some(t), Some(p)) => t.starts_with(p), (None, None) => true, _ => false };
                if !ok {
                    println!("STM {} theme={} gt={:?} lm={:?} check={:?} got={:?} lm_got={:?}", g.file, g.theme, g.stm_hint, g.last_move, g.check_side, rr.side_to_move_hint, rr.last_move_squares);
                }
            }
        }
        if verbose {
            if let Ok(rr) = &r {
                if rr.placement != g.placement {
                    println!("{} [{}] {}\n   truth {}\n   read  {}  wab={} conf={:.2} warn={:?}", g.file, g.set, g.theme, g.placement, rr.placement, rr.white_at_bottom, rr.orientation_confidence, rr.warnings);
                }
            } else if let Err(e) = &r {
                println!("{} [{}] ERROR {}", g.file, g.set, e);
            }
        }
        score(&mut total, g, &r, ms, gt_quad, &mut confusion);
        score(per_set.entry(g.set.clone()).or_default(), g, &r, ms, gt_quad, &mut BTreeMap::new());
        score(per_theme.entry(g.theme.clone()).or_default(), g, &r, ms, gt_quad, &mut BTreeMap::new());
        score(per_kind.entry(g.kind.clone()).or_default(), g, &r, ms, gt_quad, &mut BTreeMap::new());
    }
    println!("== {} (decode {:.1} ms/img)", dir, decode_ms / gts.len().max(1) as f64);
    total.print("TOTAL");
    if flag(&args, "--sets") {
        for (k, a) in &per_set {
            a.print(&format!("set:{}", k));
        }
    }
    if flag(&args, "--themes") {
        for (k, a) in &per_theme {
            a.print(&format!("theme:{}", k));
        }
    }
    for (k, a) in &per_kind {
        a.print(&format!("kind:{}", k));
    }
    let mut conf: Vec<_> = confusion.into_iter().collect();
    conf.sort_by(|a, b| b.1.cmp(&a.1));
    let top: Vec<String> = conf.iter().take(12).map(|((t, p), n)| format!("{}→{}:{}", t, p, n)).collect();
    println!("top confusions (truth→read): {}", top.join(" "));
    if learn {
        without_learn.print("without learned");
        with_learn.print("with learned");
    }
}
