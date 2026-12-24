//! Tiny C-ABI wrapper used to time the reader inside WebAssembly (see tools/wasm_bench.mjs).
//! Build: cargo build --release --target wasm32-unknown-unknown --example wasm_bench
use vision::{ReadOptions, RgbaImage, Source};

#[no_mangle]
pub extern "C" fn vision_alloc(n: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(n);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// Returns length of the placement string written to `out` (or 0 on failure).
#[no_mangle]
pub extern "C" fn vision_read(ptr: *const u8, w: u32, h: u32, out: *mut u8) -> u32 {
    let data = unsafe { std::slice::from_raw_parts(ptr, (w * h * 4) as usize) };
    let img = RgbaImage { width: w, height: h, data };
    let opts = ReadOptions { source: Source::Screenshot, quad: None, white_at_bottom: None, learned: None };
    match vision::read_board(&img, &opts) {
        Ok(r) => {
            let b = r.placement.as_bytes();
            unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), out, b.len()) };
            b.len() as u32
        }
        Err(_) => 0,
    }
}

#[allow(dead_code)]
fn main() {}
