//! Per-square feature vector (computed identically for training and inference).
//!
//! Layout (FEAT_DIM = 716):
//!   [0..576)   HOG-like: 8x8 cells of 4x4 px, 9 unsigned orientation bins, 3x3-neighbourhood
//!              normalisation, clipped
//!   [576..640) (blurred gray - background) pooled to 8x8
//!   [640..704) foreground mask (|blurred gray - background| > t) pooled to 8x8
//!   [704..716) foreground / background statistics
//!   [716..748) silhouette row spans (leftmost..rightmost foreground per row)
//!   [748..780) top profile (first foreground row per column)
//!   [780..784) silhouette scalars (top, bottom, centroid y, max-span row)
//!   [784..928) coarse HOG: 4x4 cells of 8x8 px, 9 bins

use crate::img::{luma, CROP};

pub const FEAT_DIM: usize = 928;
const CELLS: usize = 8;
const BINS: usize = 9;

pub struct SquareStats {
    /// Median RGB of an inset band 3..6 px from the edge (robust to small outline offsets).
    pub inset_rgb: [f32; 3],
    /// Fraction of "ink" pixels in the four corner patches TL, TR, BL, BR (coordinate labels).
    pub corner_ink: [f32; 4],
    /// Mean absolute deviation of the ring from its median (texture / hatching measure).
    pub ring_texture: f32,
}

pub fn features(crop: &[[f32; 3]]) -> (Vec<f32>, SquareStats) {
    let n = CROP;
    let mut g = vec![0f32; n * n];
    for i in 0..n * n {
        let p = crop[i];
        g[i] = luma(p[0], p[1], p[2]);
    }
    // 3x3 blur
    let mut gb = vec![0f32; n * n];
    for y in 0..n {
        for x in 0..n {
            let mut s = 0f32;
            let mut c = 0f32;
            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    let yy = y as i32 + dy;
                    let xx = x as i32 + dx;
                    if yy >= 0 && yy < n as i32 && xx >= 0 && xx < n as i32 {
                        s += g[yy as usize * n + xx as usize];
                        c += 1.0;
                    }
                }
            }
            gb[y * n + x] = s / c;
        }
    }
    // ring statistics
    let mut ring: Vec<f32> = Vec::with_capacity(400);
    for y in 0..n {
        for x in 0..n {
            if y < 3 || y >= n - 3 || x < 3 || x >= n - 3 {
                ring.push(gb[y * n + x]);
            }
        }
    }
    let bg = crate::img::median(&ring);
    let devs: Vec<f32> = ring.iter().map(|v| (v - bg).abs()).collect();
    let mad = crate::img::median(&devs);

    let mut f = vec![0f32; FEAT_DIM];

    // --- HOG
    let mut hist = vec![0f32; CELLS * CELLS * BINS];
    for y in 0..n {
        for x in 0..n {
            let gx = g[y * n + (x + 1).min(n - 1)] - g[y * n + x.saturating_sub(1)];
            let gy = g[(y + 1).min(n - 1) * n + x] - g[y.saturating_sub(1) * n + x];
            let m = (gx * gx + gy * gy).sqrt();
            if m < 1e-4 {
                continue;
            }
            let mut a = gy.atan2(gx);
            if a < 0.0 {
                a += std::f32::consts::PI;
            }
            if a >= std::f32::consts::PI {
                a -= std::f32::consts::PI;
            }
            let bf = a / std::f32::consts::PI * BINS as f32 - 0.5;
            let b0 = bf.floor();
            let w1 = bf - b0;
            let b0i = ((b0 as i32).rem_euclid(BINS as i32)) as usize;
            let b1i = (b0i + 1) % BINS;
            let cell = (y / 4) * CELLS + (x / 4);
            hist[cell * BINS + b0i] += m * (1.0 - w1);
            hist[cell * BINS + b1i] += m * w1;
        }
    }
    let mut energy = vec![0f32; CELLS * CELLS];
    for c in 0..CELLS * CELLS {
        energy[c] = hist[c * BINS..(c + 1) * BINS].iter().map(|v| v * v).sum();
    }
    for cy in 0..CELLS {
        for cx in 0..CELLS {
            let mut e = 0f32;
            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    let yy = cy as i32 + dy;
                    let xx = cx as i32 + dx;
                    if yy >= 0 && yy < CELLS as i32 && xx >= 0 && xx < CELLS as i32 {
                        e += energy[yy as usize * CELLS + xx as usize];
                    }
                }
            }
            let norm = 1.0 / (e + 0.02).sqrt();
            let c = cy * CELLS + cx;
            for b in 0..BINS {
                f[c * BINS + b] = (hist[c * BINS + b] * norm).min(0.4) * 2.5;
            }
        }
    }

    // --- pooled difference and mask
    let t = (3.0 * mad).max(0.1);
    let mut fg_vals: Vec<f32> = Vec::with_capacity(n * n);
    let mut fg_sat = 0f32;
    let mut brighter = 0usize;
    let mut center_fg = 0usize;
    for cy in 0..8 {
        for cx in 0..8 {
            let mut d = 0f32;
            let mut m = 0f32;
            for y in cy * 4..cy * 4 + 4 {
                for x in cx * 4..cx * 4 + 4 {
                    let v = gb[y * n + x];
                    d += v - bg;
                    if (v - bg).abs() > t {
                        m += 1.0;
                    }
                }
            }
            f[576 + cy * 8 + cx] = d / 16.0 * 2.0;
            f[640 + cy * 8 + cx] = m / 16.0;
        }
    }
    let mut center = [0f32; 3];
    for y in 0..n {
        for x in 0..n {
            let v = gb[y * n + x];
            if (v - bg).abs() > t {
                fg_vals.push(v);
                let p = crop[y * n + x];
                fg_sat += p[0].max(p[1]).max(p[2]) - p[0].min(p[1]).min(p[2]);
                if v > bg {
                    brighter += 1;
                }
                if (8..24).contains(&x) && (8..24).contains(&y) {
                    center_fg += 1;
                }
            }
            if (10..22).contains(&x) && (10..22).contains(&y) {
                let p = crop[y * n + x];
                center[0] += p[0];
                center[1] += p[1];
                center[2] += p[2];
            }
        }
    }
    for c in center.iter_mut() {
        *c /= 144.0;
    }
    let nfg = fg_vals.len();
    let fg_frac = nfg as f32 / (n * n) as f32;
    let s = &mut f[704..716];
    s[0] = bg;
    s[1] = fg_frac * 2.0;
    s[2] = center_fg as f32 / 256.0;
    if nfg > 0 {
        fg_vals.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let mean = fg_vals.iter().sum::<f32>() / nfg as f32;
        let var = fg_vals.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / nfg as f32;
        s[3] = mean;
        s[4] = var.sqrt();
        s[5] = fg_vals[nfg / 10];
        s[6] = fg_vals[nfg / 2];
        s[7] = fg_vals[(nfg * 9) / 10];
        s[8] = brighter as f32 / nfg as f32;
        s[9] = fg_sat / nfg as f32;
    } else {
        s[3] = bg;
        s[5] = bg;
        s[6] = bg;
        s[7] = bg;
        s[8] = 0.5;
    }
    s[10] = luma(center[0], center[1], center[2]);
    s[11] = mad * 4.0;
    // --- silhouette (foreground = differs from background; spans fill hollow white pieces)
    {
        let mut top = n as f32;
        let mut bottom = 0f32;
        let mut cy = 0f32;
        let mut cnt = 0f32;
        let mut maxspan = (0usize, 0usize);
        for y in 0..n {
            let mut l = n;
            let mut r = 0usize;
            for x in 0..n {
                let v = gb[y * n + x];
                if (v - bg).abs() > t {
                    l = l.min(x);
                    r = r.max(x);
                    cy += y as f32;
                    cnt += 1.0;
                }
            }
            let span = if r >= l && l < n { r - l + 1 } else { 0 };
            f[716 + y] = span as f32 / n as f32;
            if span > 0 {
                top = top.min(y as f32);
                bottom = bottom.max(y as f32);
            }
            if span > maxspan.0 {
                maxspan = (span, y);
            }
        }
        for x in 0..n {
            let mut first = n;
            for y in 0..n {
                if (gb[y * n + x] - bg).abs() > t {
                    first = y;
                    break;
                }
            }
            f[748 + x] = first as f32 / n as f32;
        }
        f[780] = top / n as f32;
        f[781] = bottom / n as f32;
        f[782] = if cnt > 0.0 { cy / cnt / n as f32 } else { 0.5 };
        f[783] = maxspan.1 as f32 / n as f32;
    }
    // --- coarse HOG from the fine cell histograms (2x2 merge)
    {
        let mut coarse = [0f32; 16 * BINS];
        for cy in 0..CELLS {
            for cx in 0..CELLS {
                let k = (cy / 2) * 4 + cx / 2;
                for b in 0..BINS {
                    coarse[k * BINS + b] += hist[(cy * CELLS + cx) * BINS + b];
                }
            }
        }
        let tot = coarse.iter().map(|v| v * v).sum::<f32>().sqrt() + 0.05;
        for i in 0..16 * BINS {
            f[784 + i] = coarse[i] / tot * 4.0;
        }
    }
    let tl = (3.0 * mad).max(0.1);
    let mut corner_ink = [0f32; 4];
    for (k, (x0, y0)) in [(1usize, 1usize), (21, 1), (1, 20), (21, 20)].iter().enumerate() {
        let mut cnt = 0;
        for y in *y0..*y0 + 11 {
            for x in *x0..*x0 + 10 {
                if (g[y * n + x] - bg).abs() > tl {
                    cnt += 1;
                }
            }
        }
        corner_ink[k] = cnt as f32 / 110.0;
    }
    // texture of the ring excluding its outermost pixel (less sensitive to outline offsets)
    let mut tsum = 0f32;
    let mut tn = 0f32;
    for y in 1..n - 1 {
        for x in 1..n - 1 {
            if y < 3 || y >= n - 3 || x < 3 || x >= n - 3 {
                tsum += (gb[y * n + x] - bg).abs();
                tn += 1.0;
            }
        }
    }
    let ring_texture = tsum / tn;
    let mut ins: [Vec<f32>; 3] = [Vec::with_capacity(300), Vec::with_capacity(300), Vec::with_capacity(300)];
    for y in 3..n - 3 {
        for x in 3..n - 3 {
            if y < 6 || y >= n - 6 || x < 6 || x >= n - 6 {
                let p = crop[y * n + x];
                for c in 0..3 {
                    ins[c].push(p[c]);
                }
            }
        }
    }
    let inset_rgb = [crate::img::median(&ins[0]), crate::img::median(&ins[1]), crate::img::median(&ins[2])];
    (f, SquareStats { inset_rgb, corner_ink, ring_texture })
}
