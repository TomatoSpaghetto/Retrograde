//! Print detection failures: detect_dbg <suite_dir> [--max N]
mod common;
use common::*;
use vision::RgbaImage;
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = &args[1];
    let max: usize = arg(&args, "--max").map(|v| v.parse().unwrap()).unwrap_or(usize::MAX);
    let mut fails = 0;
    let mut tot_ms = 0.0;
    let gts = load_gt(dir, max);
    for g in &gts {
        let im = load_image(&format!("{}/{}", dir, g.file));
        let img = RgbaImage { width: im.w, height: im.h, data: &im.rgba };
        let t = std::time::Instant::now();
        let d = vision::detect_board(&img);
        tot_ms += t.elapsed().as_secs_f64() * 1000.0;
        let p = (g.quad[1][0] - g.quad[0][0]) / 8.0;
        let ok = d.as_ref().map_or(false, |(q, _)| (0..4).all(|i| ((q.corners[i][0] - g.quad[i][0]).powi(2) + (q.corners[i][1] - g.quad[i][1]).powi(2)).sqrt() < 0.25 * p));
        if !ok {
            fails += 1;
            println!("{} {}x{} theme={} set={} gt=({:.0},{:.0},{:.0}) got={:?}", g.file, im.w, im.h, g.theme, g.set, g.quad[0][0], g.quad[0][1], p * 8.0,
                d.map(|(q, c)| format!("({:.0},{:.0},{:.0}x{:.0}) conf {:.2}", q.corners[0][0], q.corners[0][1], q.corners[1][0] - q.corners[0][0], q.corners[3][1]-q.corners[0][1], c)));
        }
    }
    println!("fails {}/{}  detect {:.1} ms/img", fails, gts.len(), tot_ms / gts.len() as f64);
}
