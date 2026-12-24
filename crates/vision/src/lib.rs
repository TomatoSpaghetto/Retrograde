//! Reads a chess position from an image (screenshot or photo).
//!
//! Input images arrive from the browser as RGBA bytes (canvas ImageData).
//! Everything must compile for `wasm32-unknown-unknown`. Public types are serialized to JSON for
//! the web UI, so keep field names stable (snake_case) and document additions in README.md.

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
    /// width * height * 4 bytes, row-major RGBA.
    pub data: &'a [u8],
}

/// Board outline in image pixels: corners in order top-left, top-right, bottom-right,
/// bottom-left *as the board appears in the image* (not by chess coordinates).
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

/// Opaque, JSON-serializable learned appearance data built from user corrections.
/// The UI stores it in localStorage and passes it back in.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Learned {
    pub version: u32,
    pub data: serde_json::Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReadOptions {
    pub source: Source,
    /// Board outline. None = auto-detect (screenshots).
    #[serde(default)]
    pub quad: Option<Quad>,
    /// Force orientation. None = auto-detect.
    #[serde(default)]
    pub white_at_bottom: Option<bool>,
    #[serde(default)]
    pub learned: Option<Learned>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SquareRead {
    /// Algebraic square name, e.g. "e4".
    pub square: String,
    /// FEN piece letter ('K','q',...) or None for empty.
    pub piece: Option<char>,
    pub confidence: f32,
    /// Next most likely readings (up to 2), most likely first.
    #[serde(default)]
    pub alternatives: Vec<Alt>,
}

/// An alternative reading of a square.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Alt {
    pub piece: Option<char>,
    pub p: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReadResult {
    /// FEN piece-placement field (first FEN field).
    pub placement: String,
    /// 64 entries, a8..h8, a7..h7, ..., a1..h1 (FEN order).
    pub squares: Vec<SquareRead>,
    pub quad: Quad,
    pub white_at_bottom: bool,
    pub orientation_confidence: f32,
    /// 'w' or 'b' if a last-move highlight suggests whose turn it is.
    pub side_to_move_hint: Option<char>,
    pub last_move_squares: Vec<String>,
    pub warnings: Vec<String>,
}

/// Auto-detect the board in a screenshot. Returns the outline and a confidence in 0..1.
pub fn detect_board(img: &RgbaImage) -> Option<(Quad, f32)> {
    if read::validate(img).is_err() {
        return None;
    }
    detect::detect(img)
}

/// Read the position.
pub fn read_board(img: &RgbaImage, opts: &ReadOptions) -> Result<ReadResult, String> {
    read::read(img, opts)
}

/// Update learned appearance data from a user-corrected reading of the same image.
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

/// Tooling: raw feature vectors of the 64 squares, image-oriented (row 0 = top of the image).
#[doc(hidden)]
pub fn square_features(img: &RgbaImage, quad: &Quad) -> Option<Vec<Vec<f32>>> {
    read::validate(img).ok()?;
    read::extract(img, quad).map(|s| s.feats)
}

/// Tooling: image-oriented label indices (0 = empty, 1..6 = PNBRQK, 7..12 = pnbrqk).
#[doc(hidden)]
pub fn placement_labels(placement: &str, white_at_bottom: bool) -> Option<Vec<usize>> {
    learn::placement_labels(placement, white_at_bottom)
}

