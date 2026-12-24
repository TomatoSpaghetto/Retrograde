//! Tiny MLP classifier for square contents. Weights are trained offline (tools/train.py) and
//! embedded with include_bytes!. Format (little endian):
//!   b"CVM2", u32 in_dim, u32 n_layers,
//!   per layer: u32 out_dim, u8 kind (0 = f32 weights, 1 = int8 weights with per-row f32 scale)
//!   f32 mean[in_dim], f32 std[in_dim]
//!   per layer: [f32 scale[out]] + weights[out*in] (f32 or i8) + f32 bias[out]
//! Hidden layers use ReLU; the output is softmaxed.

use std::sync::OnceLock;

pub const LABELS: [Option<char>; 13] = [
    None,
    Some('P'),
    Some('N'),
    Some('B'),
    Some('R'),
    Some('Q'),
    Some('K'),
    Some('p'),
    Some('n'),
    Some('b'),
    Some('r'),
    Some('q'),
    Some('k'),
];
pub const NCLASS: usize = 13;

pub fn label_index(c: Option<char>) -> usize {
    LABELS.iter().position(|l| *l == c).unwrap_or(0)
}

enum W {
    F32(Vec<f32>),
    I8 { scale: Vec<f32>, w: Vec<i8> },
}

struct Layer {
    inp: usize,
    out: usize,
    w: W,
    b: Vec<f32>,
}

pub struct Model {
    #[allow(dead_code)]
    pub in_dim: usize,
    mean: Vec<f32>,
    inv_std: Vec<f32>,
    layers: Vec<Layer>,
}

static MODEL_BYTES: &[u8] = include_bytes!("../model/model.bin");
static MODEL: OnceLock<Option<Model>> = OnceLock::new();

pub fn model() -> Option<&'static Model> {
    MODEL.get_or_init(|| Model::parse(MODEL_BYTES)).as_ref()
}

struct Rd<'a> {
    b: &'a [u8],
    i: usize,
}
impl<'a> Rd<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.i + n > self.b.len() {
            return None;
        }
        let s = &self.b[self.i..self.i + n];
        self.i += n;
        Some(s)
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn f32s(&mut self, n: usize) -> Option<Vec<f32>> {
        let s = self.take(n * 4)?;
        Some(s.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
    }
    fn i8s(&mut self, n: usize) -> Option<Vec<i8>> {
        Some(self.take(n)?.iter().map(|&v| v as i8).collect())
    }
}

impl Model {
    pub fn parse(b: &[u8]) -> Option<Model> {
        let mut r = Rd { b, i: 0 };
        if r.take(4)? != b"CVM2" {
            return None;
        }
        let in_dim = r.u32()? as usize;
        let nl = r.u32()? as usize;
        if nl == 0 || nl > 8 || in_dim == 0 || in_dim > 100_000 {
            return None;
        }
        let mut shapes = Vec::new();
        let mut prev = in_dim;
        for _ in 0..nl {
            let out = r.u32()? as usize;
            let kind = r.u8()?;
            shapes.push((prev, out, kind));
            prev = out;
        }
        let mean = r.f32s(in_dim)?;
        let std = r.f32s(in_dim)?;
        let inv_std = std.iter().map(|s| if *s > 1e-8 { 1.0 / s } else { 0.0 }).collect();
        let mut layers = Vec::new();
        for (inp, out, kind) in shapes {
            let w = if kind == 1 {
                let scale = r.f32s(out)?;
                let w = r.i8s(out * inp)?;
                W::I8 { scale, w }
            } else {
                W::F32(r.f32s(out * inp)?)
            };
            let b = r.f32s(out)?;
            layers.push(Layer { inp, out, w, b });
        }
        if layers.last()?.out != NCLASS {
            return None;
        }
        Some(Model { in_dim, mean, inv_std, layers })
    }

    pub fn standardize(&self, f: &[f32]) -> Vec<f32> {
        f.iter().zip(self.mean.iter().zip(&self.inv_std)).map(|(v, (m, s))| (v - m) * s).collect()
    }

    /// Returns (class probabilities, first hidden layer activations).
    pub fn predict(&self, f: &[f32]) -> (Vec<f32>, Vec<f32>) {
        let mut x = self.standardize(f);
        let mut hidden1 = Vec::new();
        let nl = self.layers.len();
        for (li, l) in self.layers.iter().enumerate() {
            let mut y = l.b.clone();
            match &l.w {
                W::F32(w) => {
                    for o in 0..l.out {
                        let row = &w[o * l.inp..(o + 1) * l.inp];
                        y[o] += dot(row, &x);
                    }
                }
                W::I8 { scale, w } => {
                    for o in 0..l.out {
                        let row = &w[o * l.inp..(o + 1) * l.inp];
                        let mut acc = 0f32;
                        for (a, b) in row.iter().zip(&x) {
                            acc += *a as f32 * b;
                        }
                        y[o] += acc * scale[o];
                    }
                }
            }
            if li + 1 < nl {
                for v in y.iter_mut() {
                    if *v < 0.0 {
                        *v = 0.0;
                    }
                }
                if li == 0 {
                    hidden1 = y.clone();
                }
            }
            x = y;
        }
        softmax(&mut x);
        (x, hidden1)
    }
}

#[inline]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut s = [0f32; 4];
    let n = a.len().min(b.len());
    let mut i = 0;
    while i + 4 <= n {
        s[0] += a[i] * b[i];
        s[1] += a[i + 1] * b[i + 1];
        s[2] += a[i + 2] * b[i + 2];
        s[3] += a[i + 3] * b[i + 3];
        i += 4;
    }
    while i < n {
        s[0] += a[i] * b[i];
        i += 1;
    }
    s[0] + s[1] + s[2] + s[3]
}

pub fn softmax(x: &mut [f32]) {
    let m = x.iter().cloned().fold(f32::MIN, f32::max);
    let mut s = 0f32;
    for v in x.iter_mut() {
        *v = (*v - m).exp();
        s += *v;
    }
    for v in x.iter_mut() {
        *v /= s;
    }
}
