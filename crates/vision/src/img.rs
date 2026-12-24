//! Small image helpers: grayscale, integral images, homographies, bilinear sampling.

use crate::RgbaImage;

/// Grayscale image, values 0..1.
pub struct Gray {
    pub w: usize,
    pub h: usize,
    pub d: Vec<f32>,
}

#[inline]
pub fn luma(r: f32, g: f32, b: f32) -> f32 {
    0.299 * r + 0.587 * g + 0.114 * b
}

/// Grayscale with optional integer downscale factor (box average).
pub fn to_gray(img: &RgbaImage, factor: usize) -> Gray {
    let f = factor.max(1);
    let (iw, ih) = (img.width as usize, img.height as usize);
    let w = (iw / f).max(1);
    let h = (ih / f).max(1);
    let mut d = vec![0f32; w * h];
    let inv = 1.0 / (255.0 * (f * f) as f32);
    for y in 0..h {
        for x in 0..w {
            let mut acc = 0f32;
            for yy in y * f..((y + 1) * f).min(ih) {
                let row = yy * iw * 4;
                for xx in x * f..((x + 1) * f).min(iw) {
                    let i = row + xx * 4;
                    acc += luma(img.data[i] as f32, img.data[i + 1] as f32, img.data[i + 2] as f32);
                }
            }
            d[y * w + x] = acc * inv;
        }
    }
    Gray { w, h, d }
}

/// 3x3 box blur (clamped borders).
pub fn blur3(g: &Gray) -> Gray {
    let (w, h) = (g.w, g.h);
    let mut tmp = vec![0f32; w * h];
    for y in 0..h {
        let r = &g.d[y * w..(y + 1) * w];
        for x in 0..w {
            let a = r[x.saturating_sub(1)];
            let b = r[x];
            let c = r[(x + 1).min(w - 1)];
            tmp[y * w + x] = (a + b + c) * (1.0 / 3.0);
        }
    }
    let mut d = vec![0f32; w * h];
    for y in 0..h {
        let y0 = y.saturating_sub(1);
        let y2 = (y + 1).min(h - 1);
        for x in 0..w {
            d[y * w + x] = (tmp[y0 * w + x] + tmp[y * w + x] + tmp[y2 * w + x]) * (1.0 / 3.0);
        }
    }
    Gray { w, h, d }
}

/// Summed-area table of a grayscale image, (w+1)*(h+1).
pub struct Integral {
    pub w: usize,
    pub h: usize,
    s: Vec<f64>,
}

impl Integral {
    pub fn new(g: &Gray) -> Self {
        let (w, h) = (g.w, g.h);
        let mut s = vec![0f64; (w + 1) * (h + 1)];
        for y in 0..h {
            let mut row = 0f64;
            for x in 0..w {
                row += g.d[y * w + x] as f64;
                s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1] + row;
            }
        }
        Integral { w, h, s }
    }
    /// Mean over [x0,x1)x[y0,y1) in float coords (rounded, clamped). Returns None if empty.
    pub fn mean(&self, x0: f32, y0: f32, x1: f32, y1: f32) -> Option<f32> {
        let cx = |v: f32| (v.round().max(0.0) as usize).min(self.w);
        let cy = |v: f32| (v.round().max(0.0) as usize).min(self.h);
        let (a, b, c, d) = (cx(x0), cy(y0), cx(x1), cy(y1));
        if c <= a || d <= b {
            return None;
        }
        let w1 = self.w + 1;
        let sum = self.s[d * w1 + c] - self.s[b * w1 + c] - self.s[d * w1 + a] + self.s[b * w1 + a];
        Some((sum / ((c - a) * (d - b)) as f64) as f32)
    }
}

/// Projective map from board coordinates (u,v in 0..8, u to the right, v down as displayed)
/// to image pixel coordinates.
#[derive(Clone, Copy, Debug)]
pub struct Homography(pub [f64; 9]);

impl Homography {
    /// From a quad (TL, TR, BR, BL) for the 8x8 board.
    pub fn from_quad(q: &[[f32; 2]; 4]) -> Option<Self> {
        let src = [[0.0, 0.0], [8.0, 0.0], [8.0, 8.0], [0.0, 8.0]];
        // Solve A h = b for h (8 unknowns, h33 = 1).
        let mut a = [[0f64; 9]; 8];
        for i in 0..4 {
            let (u, v) = (src[i][0], src[i][1]);
            let (x, y) = (q[i][0] as f64, q[i][1] as f64);
            a[2 * i] = [u, v, 1.0, 0.0, 0.0, 0.0, -u * x, -v * x, x];
            a[2 * i + 1] = [0.0, 0.0, 0.0, u, v, 1.0, -u * y, -v * y, y];
        }
        // Gaussian elimination with partial pivoting.
        for col in 0..8 {
            let mut piv = col;
            for r in col + 1..8 {
                if a[r][col].abs() > a[piv][col].abs() {
                    piv = r;
                }
            }
            if a[piv][col].abs() < 1e-12 {
                return None;
            }
            a.swap(col, piv);
            for r in 0..8 {
                if r != col {
                    let f = a[r][col] / a[col][col];
                    if f != 0.0 {
                        for k in col..9 {
                            a[r][k] -= f * a[col][k];
                        }
                    }
                }
            }
        }
        let mut h = [0f64; 9];
        for i in 0..8 {
            h[i] = a[i][8] / a[i][i];
        }
        h[8] = 1.0;
        if h.iter().any(|v| !v.is_finite()) {
            return None;
        }
        Some(Homography(h))
    }

    #[inline]
    pub fn map(&self, u: f64, v: f64) -> (f64, f64) {
        let h = &self.0;
        let w = h[6] * u + h[7] * v + h[8];
        let w = if w.abs() < 1e-12 { 1e-12 } else { w };
        ((h[0] * u + h[1] * v + h[2]) / w, (h[3] * u + h[4] * v + h[5]) / w)
    }
}

/// Bilinear RGB sample (0..1) with clamped coordinates.
#[inline]
pub fn sample_rgb(img: &RgbaImage, x: f64, y: f64) -> [f32; 3] {
    let w = img.width as usize;
    let h = img.height as usize;
    let xf = (x - 0.5).clamp(0.0, (w - 1) as f64);
    let yf = (y - 0.5).clamp(0.0, (h - 1) as f64);
    let x0 = xf.floor() as usize;
    let y0 = yf.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let fx = (xf - x0 as f64) as f32;
    let fy = (yf - y0 as f64) as f32;
    let d = img.data;
    let mut out = [0f32; 3];
    for c in 0..3 {
        let p00 = d[(y0 * w + x0) * 4 + c] as f32;
        let p10 = d[(y0 * w + x1) * 4 + c] as f32;
        let p01 = d[(y1 * w + x0) * 4 + c] as f32;
        let p11 = d[(y1 * w + x1) * 4 + c] as f32;
        let top = p00 + (p10 - p00) * fx;
        let bot = p01 + (p11 - p01) * fx;
        out[c] = (top + (bot - top) * fy) * (1.0 / 255.0);
    }
    out
}

pub const CROP: usize = 32;

/// RGB crop of one board square (image-oriented row/col) resampled to CROP x CROP,
/// area-averaged by supersampling. `expand` grows the sampled area (in squares) on each side.
pub fn square_crop(img: &RgbaImage, hm: &Homography, row: usize, col: usize, expand: f64) -> Vec<[f32; 3]> {
    // approximate square size in pixels to choose supersampling
    let (x0, y0) = hm.map(col as f64, row as f64);
    let (x1, y1) = hm.map(col as f64 + 1.0, row as f64 + 1.0);
    let (x2, y2) = hm.map(col as f64 + 1.0, row as f64);
    let side = (((x1 - x0).powi(2) + (y1 - y0).powi(2)).sqrt() / std::f64::consts::SQRT_2)
        .max(((x2 - x0).powi(2) + (y2 - y0).powi(2)).sqrt());
    let span = 1.0 + 2.0 * expand;
    let k = ((side * span / CROP as f64).ceil() as usize).clamp(1, 6);
    let mut out = vec![[0f32; 3]; CROP * CROP];
    let inv = 1.0 / (k * k) as f32;
    let step = span / (CROP * k) as f64;
    let u0 = col as f64 - expand;
    let v0 = row as f64 - expand;
    for i in 0..CROP {
        for j in 0..CROP {
            let mut acc = [0f32; 3];
            for a in 0..k {
                let v = v0 + ((i * k + a) as f64 + 0.5) * step;
                for b in 0..k {
                    let u = u0 + ((j * k + b) as f64 + 0.5) * step;
                    let (x, y) = hm.map(u, v);
                    let s = sample_rgb(img, x, y);
                    acc[0] += s[0];
                    acc[1] += s[1];
                    acc[2] += s[2];
                }
            }
            out[i * CROP + j] = [acc[0] * inv, acc[1] * inv, acc[2] * inv];
        }
    }
    out
}

/// Median of a small slice (copies).
pub fn median(v: &[f32]) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    let mut t: Vec<f32> = v.to_vec();
    let m = t.len() / 2;
    t.select_nth_unstable_by(m, |a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    t[m]
}
