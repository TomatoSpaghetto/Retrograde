use serde::{Deserialize, Serialize};

mod detect;
mod features;
mod img;
mod learn;
mod model;
mod read;

pub use features::FEAT_DIM;

pub struct RgbaImage<'a> {
    pub width: u32,
    pub height: u32,
    pub data: &'a [u8],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Quad {
    pub corners: [[f32; 2]; 4],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Screenshot,
    Photo,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Learned {
    pub version: u32,
    pub data: serde_json::Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReadOptions {
    pub source: Source,
    #[serde(default)]
    pub quad: Option<Quad>,
    #[serde(default)]
    pub white_at_bottom: Option<bool>,
    #[serde(default)]
    pub learned: Option<Learned>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SquareRead {
    pub square: String,
    pub piece: Option<char>,
    pub confidence: f32,
    #[serde(default)]
    pub alternatives: Vec<Alt>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Alt {
    pub piece: Option<char>,
    pub p: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReadResult {
    pub placement: String,
    pub squares: Vec<SquareRead>,
    pub quad: Quad,
    pub white_at_bottom: bool,
    pub orientation_confidence: f32,
    pub side_to_move_hint: Option<char>,
    pub last_move_squares: Vec<String>,
    pub warnings: Vec<String>,
}

pub fn detect_board(img: &RgbaImage) -> Option<(Quad, f32)> {
    if read::validate(img).is_err() {
        return None;
    }
    detect::detect(img)
}

pub fn read_board(img: &RgbaImage, opts: &ReadOptions) -> Result<ReadResult, String> {
    read::read(img, opts)
}

pub fn learn(
    img: &RgbaImage,
    quad: &Quad,
    white_at_bottom: bool,
    placement: &str,
    source: Source,
    prev: Option<Learned>,
) -> Result<Learned, String> {
    learn::learn(img, quad, white_at_bottom, placement, source, prev)
}

#[doc(hidden)]
pub fn square_features(img: &RgbaImage, quad: &Quad) -> Option<Vec<Vec<f32>>> {
    read::validate(img).ok()?;
    read::extract(img, quad).map(|s| s.feats)
}

#[doc(hidden)]
pub fn placement_labels(placement: &str, white_at_bottom: bool) -> Option<Vec<usize>> {
    learn::placement_labels(placement, white_at_bottom)
}
