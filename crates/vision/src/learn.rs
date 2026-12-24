//! Learning from corrections: per-label prototypes of the classifier's hidden-layer embedding,
//! kept separately for screenshots and photos. Serialized compactly (int8 + scale, base64) so a
//! full store stays well under ~40 KB of JSON.

use crate::model::{label_index, model, LABELS, NCLASS};
use crate::read::extract;
use crate::{Learned, Quad, RgbaImage, Source};
use serde::{Deserialize, Serialize};

pub const STORE_VERSION: u32 = 1;
const MAX_PER_LABEL: usize = 6;
const MERGE_SIM: f32 = 0.97;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct ProtoJson {
    /// "screenshot" | "photo"
    src: String,
    /// FEN letter or "." for empty
    label: String,
    /// base64 of int8 values
    v: String,
    s: f32,
    n: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoreJson {
    dim: usize,
    protos: Vec<ProtoJson>,
}

struct Proto {
    src: Source,
    label: usize,
    v: Vec<f32>,
    n: u32,
}

pub(crate) struct ProtoStore {
    dim: usize,
    protos: Vec<Proto>,
}

fn src_name(s: Source) -> &'static str {
    match s {
        Source::Screenshot => "screenshot",
        Source::Photo => "photo",
    }
}

fn label_name(l: usize) -> String {
    LABELS[l].map(|c| c.to_string()).unwrap_or_else(|| ".".into())
}

fn normalize(v: &mut [f32]) {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if n > 1e-9 {
        for x in v.iter_mut() {
            *x /= n;
        }
    }
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for ch in data.chunks(3) {
        let b = [ch[0], *ch.get(1).unwrap_or(&0), *ch.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if ch.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if ch.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let mut val = [255u8; 256];
    for (i, c) in B64.iter().enumerate() {
        val[*c as usize] = i as u8;
    }
    let bytes: Vec<u8> = s.bytes().filter(|c| *c != b'=').collect();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    for ch in bytes.chunks(4) {
        let mut n = 0u32;
        for (k, c) in ch.iter().enumerate() {
            let v = val[*c as usize];
            if v == 255 {
                return None;
            }
            n |= (v as u32) << (18 - 6 * k);
        }
        out.push((n >> 16) as u8);
        if ch.len() > 2 {
            out.push((n >> 8) as u8);
        }
        if ch.len() > 3 {
            out.push(n as u8);
        }
    }
    Some(out)
}

impl ProtoStore {
    pub fn empty(dim: usize) -> Self {
        ProtoStore { dim, protos: Vec::new() }
    }

    pub fn from_learned(l: &Learned) -> Option<Self> {
        if l.version != STORE_VERSION {
            return None;
        }
        let sj: StoreJson = serde_json::from_value(l.data.clone()).ok()?;
        let mut protos = Vec::new();
        for p in sj.protos {
            let src = match p.src.as_str() {
                "photo" => Source::Photo,
                _ => Source::Screenshot,
            };
            let label = if p.label == "." { 0 } else { label_index(p.label.chars().next()) };
            let raw = b64_decode(&p.v)?;
            if raw.len() != sj.dim {
                continue;
            }
            let mut v: Vec<f32> = raw.iter().map(|b| *b as i8 as f32 * p.s).collect();
            normalize(&mut v);
            protos.push(Proto { src, label, v, n: p.n.max(1) });
        }
        Some(ProtoStore { dim: sj.dim, protos })
    }

    pub fn to_learned(&self) -> Learned {
        let protos = self
            .protos
            .iter()
            .map(|p| {
                let m = p.v.iter().fold(0f32, |a, b| a.max(b.abs())).max(1e-9);
                let s = m / 127.0;
                let q: Vec<u8> = p.v.iter().map(|x| ((x / s).round().clamp(-127.0, 127.0) as i8) as u8).collect();
                ProtoJson { src: src_name(p.src).into(), label: label_name(p.label), v: b64_encode(&q), s, n: p.n }
            })
            .collect();
        Learned {
            version: STORE_VERSION,
            data: serde_json::to_value(StoreJson { dim: self.dim, protos }).unwrap_or(serde_json::Value::Null),
        }
    }

    fn add(&mut self, src: Source, label: usize, mut v: Vec<f32>) {
        normalize(&mut v);
        let mut best: Option<(usize, f32)> = None;
        for (i, p) in self.protos.iter().enumerate() {
            if p.src == src && p.label == label {
                let s = dot(&p.v, &v);
                if best.map_or(true, |b| s > b.1) {
                    best = Some((i, s));
                }
            }
        }
        let count = self.protos.iter().filter(|p| p.src == src && p.label == label).count();
        match best {
            Some((i, s)) if s > MERGE_SIM || count >= MAX_PER_LABEL => {
                let p = &mut self.protos[i];
                let n = p.n.min(30) as f32;
                for (a, b) in p.v.iter_mut().zip(&v) {
                    *a = (*a * n + b) / (n + 1.0);
                }
                normalize(&mut p.v);
                p.n = p.n.saturating_add(1);
            }
            _ => self.protos.push(Proto { src, label, v, n: 1 }),
        }
    }

    /// Blend prototype evidence into classifier probabilities.
    pub fn blend(&self, src: Source, hidden: &[Vec<f32>], probs: &mut [Vec<f32>]) {
        let mine: Vec<&Proto> = self.protos.iter().filter(|p| p.src == src && p.v.len() == self.dim).collect();
        let labels_present: Vec<bool> = (0..NCLASS).map(|l| mine.iter().any(|p| p.label == l)).collect();
        if labels_present.iter().filter(|b| **b).count() < 2 {
            return;
        }
        for (h, p) in hidden.iter().zip(probs.iter_mut()) {
            if h.len() != self.dim {
                continue;
            }
            let mut hv = h.clone();
            normalize(&mut hv);
            let mut sims = vec![f32::MIN; NCLASS];
            for pr in &mine {
                let s = dot(&pr.v, &hv);
                if s > sims[pr.label] {
                    sims[pr.label] = s;
                }
            }
            let best = sims.iter().cloned().fold(f32::MIN, f32::max);
            if best < 0.80 {
                continue;
            }
            let w = ((best - 0.80) / 0.12).clamp(0.0, 1.0) * 0.85;
            let mut q = vec![0f32; NCLASS];
            for l in 0..NCLASS {
                let s = if labels_present[l] { sims[l] } else { best - 0.08 };
                q[l] = ((s - best) * 40.0).exp();
            }
            let qs: f32 = q.iter().sum();
            let mut out = vec![0f32; NCLASS];
            let mut tot = 0f32;
            for l in 0..NCLASS {
                out[l] = p[l].max(1e-6).powf(1.0 - w) * (q[l] / qs).max(1e-6).powf(w);
                tot += out[l];
            }
            for l in 0..NCLASS {
                p[l] = out[l] / tot;
            }
        }
    }
}

/// Map a FEN placement to image-oriented labels.
pub(crate) fn placement_labels(placement: &str, wab: bool) -> Option<Vec<usize>> {
    let field = placement.split_whitespace().next()?;
    let ranks: Vec<&str> = field.split('/').collect();
    if ranks.len() != 8 {
        return None;
    }
    let mut out = vec![0usize; 64];
    for (ri, row) in ranks.iter().enumerate() {
        let rank = 8 - ri; // 8..1
        let mut file = 0usize;
        for ch in row.chars() {
            if let Some(d) = ch.to_digit(10) {
                file += d as usize;
            } else {
                if file >= 8 || !"PNBRQKpnbrqk".contains(ch) {
                    return None;
                }
                let (r, c) = if wab { (8 - rank, file) } else { (rank - 1, 7 - file) };
                out[r * 8 + c] = label_index(Some(ch));
                file += 1;
            }
        }
        if file != 8 {
            return None;
        }
    }
    Some(out)
}

pub(crate) fn learn(
    img: &RgbaImage,
    quad: &Quad,
    wab: bool,
    placement: &str,
    source: Source,
    prev: Option<Learned>,
) -> Result<Learned, String> {
    crate::read::validate(img)?;
    if !crate::read::quad_ok(img, quad) {
        return Err("Invalid board outline.".into());
    }
    let m = model().ok_or("The piece classifier failed to load.")?;
    let labels = placement_labels(placement, wab).ok_or("Invalid FEN placement.")?;
    let sq = extract(img, quad).ok_or("Degenerate board outline.")?;
    let hidden: Vec<Vec<f32>> = sq.feats.iter().map(|f| m.predict(f).1).collect();
    let dim = hidden.first().map(|h| h.len()).unwrap_or(0);
    let mut store = prev.as_ref().and_then(ProtoStore::from_learned).filter(|s| s.dim == dim).unwrap_or_else(|| ProtoStore::empty(dim));
    // occupied squares: all; empties: up to 4 light + 4 dark
    let mut empties = [0usize; 2];
    for i in 0..64 {
        let l = labels[i];
        if l == 0 {
            let par = (i / 8 + i % 8) % 2;
            if empties[par] >= 4 {
                continue;
            }
            empties[par] += 1;
        }
        store.add(source, l, hidden[i].clone());
    }
    Ok(store.to_learned())
}
