//! Odd inputs must never panic; a clean synthetic board must be detected precisely.
use vision::*;

fn opts() -> ReadOptions {
    ReadOptions { source: Source::Screenshot, quad: None, white_at_bottom: None, learned: None }
}

fn checkerboard(w: u32, h: u32, x0: u32, y0: u32, size: u32) -> Vec<u8> {
    let mut d = vec![0u8; (w * h * 4) as usize];
    let mut seed = 12345u32;
    for y in 0..h {
        for x in 0..w {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let noise = (seed >> 28) as i32 - 8;
            let i = ((y * w + x) * 4) as usize;
            let (mut r, mut g, mut b) = (40i32, 38, 35);
            if x >= x0 && x < x0 + size && y >= y0 && y < y0 + size {
                let c = ((x - x0) * 8 / size + (y - y0) * 8 / size) % 2;
                (r, g, b) = if c == 0 { (240, 217, 181) } else { (181, 136, 99) };
            }
            d[i] = (r + noise).clamp(0, 255) as u8;
            d[i + 1] = (g + noise).clamp(0, 255) as u8;
            d[i + 2] = (b + noise).clamp(0, 255) as u8;
            d[i + 3] = 255;
        }
    }
    d
}

#[test]
fn detects_plain_board() {
    let (w, h) = (900u32, 600u32);
    let d = checkerboard(w, h, 213, 77, 400);
    let img = RgbaImage { width: w, height: h, data: &d };
    let (q, conf) = detect_board(&img).expect("board");
    let want = [[213.0, 77.0], [613.0, 77.0], [613.0, 477.0], [213.0, 477.0]];
    for i in 0..4 {
        assert!((q.corners[i][0] - want[i][0]).abs() < 2.5 && (q.corners[i][1] - want[i][1]).abs() < 2.5, "{:?}", q);
    }
    assert!(conf > 0.5);
    // empty board reads as empty, with king warnings rather than errors
    let r = read_board(&img, &opts()).expect("read");
    assert_eq!(r.placement, "8/8/8/8/8/8/8/8");
    assert!(r.warnings.iter().any(|w| w.contains("king")));
}

#[test]
fn odd_images_do_not_panic() {
    let cases: Vec<(u32, u32, Vec<u8>)> = vec![
        (0, 0, vec![]),
        (1, 1, vec![0, 0, 0, 255]),
        (15, 15, vec![128; 15 * 15 * 4]),
        (100, 100, vec![0; 10]), // data too short
        (500, 500, vec![0; 500 * 500 * 4]),
        (300, 300, (0..300 * 300 * 4).map(|i| ((i * 7919) % 251) as u8).collect()),
        (2000, 64, vec![200; 2000 * 64 * 4]),
        (64, 2000, vec![200; 64 * 2000 * 4]),
    ];
    for (w, h, d) in &cases {
        let img = RgbaImage { width: *w, height: *h, data: d };
        let _ = detect_board(&img);
        let _ = read_board(&img, &opts());
        let q = Quad { corners: [[0.0, 0.0], [*w as f32, 0.0], [*w as f32, *h as f32], [0.0, *h as f32]] };
        let _ = learn(&img, &q, true, "8/8/8/8/8/8/8/8", Source::Screenshot, None);
    }
}

#[test]
fn odd_quads_and_learned_data_do_not_panic() {
    let (w, h) = (500u32, 500u32);
    let d = checkerboard(w, h, 50, 50, 400);
    let img = RgbaImage { width: w, height: h, data: &d };
    let quads = [
        [[f32::NAN, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
        [[0.0, 0.0], [0.0, 0.0], [0.0, 0.0], [0.0, 0.0]],
        [[1e9, 1e9], [-1e9, 1e9], [1e9, -1e9], [0.0, 0.0]],
        [[450.0, 450.0], [50.0, 450.0], [50.0, 50.0], [450.0, 50.0]], // rotated 180
        [[50.0, 50.0], [450.0, 60.0], [400.0, 470.0], [60.0, 430.0]], // perspective
        [[f32::INFINITY, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
    ];
    for q in quads {
        let mut o = opts();
        o.quad = Some(Quad { corners: q });
        let _ = read_board(&img, &o);
        o.source = Source::Photo;
        let _ = read_board(&img, &o);
        let _ = learn(&img, &Quad { corners: q }, false, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR", Source::Photo, None);
    }
    let bad_learned = vec![
        Learned { version: 1, data: serde_json::json!(null) },
        Learned { version: 1, data: serde_json::json!({"dim": 3, "protos": [{"src": "x", "label": "Z", "v": "@@@", "s": 1.0, "n": 0}]}) },
        Learned { version: 99, data: serde_json::json!({}) },
        Learned { version: 1, data: serde_json::json!({"dim": 192, "protos": [{"src": "photo", "label": "K", "v": "AAAA", "s": f32::MAX, "n": 1}]}) },
    ];
    for l in bad_learned {
        let mut o = opts();
        o.learned = Some(l.clone());
        let _ = read_board(&img, &o);
        let q = Quad { corners: [[50.0, 50.0], [450.0, 50.0], [450.0, 450.0], [50.0, 450.0]] };
        let _ = learn(&img, &q, true, "8/8/8/8/8/8/8/8", Source::Screenshot, Some(l));
    }
    let q = Quad { corners: [[50.0, 50.0], [450.0, 50.0], [450.0, 450.0], [50.0, 450.0]] };
    for p in ["", "8/8", "9/8/8/8/8/8/8/8", "xx", "8/8/8/8/8/8/8/8/8", "pppppppppp/8/8/8/8/8/8/8"] {
        assert!(learn(&img, &q, true, p, Source::Screenshot, None).is_err(), "{}", p);
    }
}

#[test]
fn learned_round_trip() {
    let (w, h) = (500u32, 500u32);
    let d = checkerboard(w, h, 50, 50, 400);
    let img = RgbaImage { width: w, height: h, data: &d };
    let q = Quad { corners: [[50.0, 50.0], [450.0, 50.0], [450.0, 450.0], [50.0, 450.0]] };
    let mut l = learn(&img, &q, true, "8/8/8/8/8/8/8/8", Source::Screenshot, None).unwrap();
    for _ in 0..30 {
        l = learn(&img, &q, true, "8/8/8/8/8/8/8/8", Source::Screenshot, Some(l)).unwrap();
    }
    let json = serde_json::to_string(&l).unwrap();
    assert!(json.len() < 60_000, "store grew to {} bytes", json.len());
    let back: Learned = serde_json::from_str(&json).unwrap();
    let mut o = opts();
    o.quad = Some(q);
    o.learned = Some(back);
    assert!(read_board(&img, &o).is_ok());
}
