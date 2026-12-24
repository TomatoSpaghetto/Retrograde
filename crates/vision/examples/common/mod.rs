//! Shared helpers for the eval / extract tools.
#![allow(dead_code)]
use serde::Deserialize;
use std::io::BufRead;

#[derive(Deserialize, Clone, Debug)]
pub struct Gt {
    pub file: String,
    pub placement: String,
    pub white_at_bottom: bool,
    pub quad: [[f32; 2]; 4],
    #[serde(default)]
    pub last_move: Option<Vec<String>>,
    #[serde(default)]
    pub stm_hint: Option<String>,
    #[serde(default)]
    pub set: String,
    #[serde(default)]
    pub theme: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub check_side: Option<String>,
}

pub fn load_gt(dir: &str, max: usize) -> Vec<Gt> {
    let f = std::fs::File::open(format!("{}/gt.jsonl", dir)).expect("gt.jsonl");
    std::io::BufReader::new(f)
        .lines()
        .filter_map(|l| l.ok())
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(&l).expect("bad gt line"))
        .take(max)
        .collect()
}

pub struct Loaded {
    pub w: u32,
    pub h: u32,
    pub rgba: Vec<u8>,
}

pub fn load_image(path: &str) -> Loaded {
    let im = image::open(path).expect("image").to_rgba8();
    let (w, h) = im.dimensions();
    Loaded { w, h, rgba: im.into_raw() }
}

pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub fn unit(&mut self) -> f32 {
        (self.next() >> 40) as f32 / (1u64 << 24) as f32
    }
    pub fn range(&mut self, a: f32, b: f32) -> f32 {
        a + (b - a) * self.unit()
    }
}

pub fn arg<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).map(|s| s.as_str())
}

pub fn flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}
