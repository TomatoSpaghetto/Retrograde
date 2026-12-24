//! Extract per-square features + labels from a generated suite for training.
//! usage: extract <suite_dir> <out.bin> [--empty-frac 0.25] [--jitter 0.04] [--seed 1] [--max N]
//! Output: b"CVF1", u32 n, u32 dim, u8 labels[n], u16 image[n], f32 x[n*dim]
mod common;
use common::*;
use std::io::Write;
use vision::{Quad, RgbaImage};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = &args[1];
    let out = &args[2];
    let empty_frac: f32 = arg(&args, "--empty-frac").map(|v| v.parse().unwrap()).unwrap_or(0.25);
    let jitter: f32 = arg(&args, "--jitter").map(|v| v.parse().unwrap()).unwrap_or(0.04);
    let max: usize = arg(&args, "--max").map(|v| v.parse().unwrap()).unwrap_or(usize::MAX);
    let mut rng = Rng(arg(&args, "--seed").map(|v| v.parse().unwrap()).unwrap_or(1) * 2654435761 + 7);
    let gts = load_gt(dir, max);
    let mut labels: Vec<u8> = Vec::new();
    let mut imgs: Vec<u16> = Vec::new();
    let mut xs: Vec<f32> = Vec::new();
    let t0 = std::time::Instant::now();
    for (gi, g) in gts.iter().enumerate() {
        let im = load_image(&format!("{}/{}", dir, g.file));
        let img = RgbaImage { width: im.w, height: im.h, data: &im.rgba };
        let p = (g.quad[1][0] - g.quad[0][0]).abs().max((g.quad[3][1] - g.quad[0][1]).abs()) / 8.0;
        let (dx, dy) = (rng.range(-jitter, jitter) * p, rng.range(-jitter, jitter) * p);
        let sc = 1.0 + rng.range(-jitter, jitter) / 4.0;
        let cx = (g.quad[0][0] + g.quad[2][0]) / 2.0;
        let cy = (g.quad[0][1] + g.quad[2][1]) / 2.0;
        let mut q = g.quad;
        for c in q.iter_mut() {
            c[0] = cx + (c[0] - cx) * sc + dx;
            c[1] = cy + (c[1] - cy) * sc + dy;
        }
        let feats = vision::square_features(&img, &Quad { corners: q }).expect("features");
        let lab = vision::placement_labels(&g.placement, g.white_at_bottom).expect("labels");
        for i in 0..64 {
            if lab[i] == 0 && rng.unit() > empty_frac {
                continue;
            }
            labels.push(lab[i] as u8);
            imgs.push(gi as u16);
            xs.extend_from_slice(&feats[i]);
        }
        if gi % 500 == 499 {
            eprintln!("{} images, {:.1}s", gi + 1, t0.elapsed().as_secs_f32());
        }
    }
    let n = labels.len() as u32;
    let dim = vision::FEAT_DIM as u32;
    let mut f = std::io::BufWriter::new(std::fs::File::create(out).unwrap());
    f.write_all(b"CVF1").unwrap();
    f.write_all(&n.to_le_bytes()).unwrap();
    f.write_all(&dim.to_le_bytes()).unwrap();
    f.write_all(&labels).unwrap();
    for i in &imgs {
        f.write_all(&i.to_le_bytes()).unwrap();
    }
    let bytes: Vec<u8> = xs.iter().flat_map(|v| v.to_le_bytes()).collect();
    f.write_all(&bytes).unwrap();
    eprintln!("wrote {} samples from {} images in {:.1}s", n, gts.len(), t0.elapsed().as_secs_f32());
}
