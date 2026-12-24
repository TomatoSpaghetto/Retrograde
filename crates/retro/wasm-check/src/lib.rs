use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn solve_json(req: &str) -> String {
    let req: retro::SolveRequest = match serde_json::from_str(req) {
        Ok(r) => r,
        Err(e) => return format!("{{\"error\":\"{e}\"}}"),
    };
    let mut live = 0usize;
    let mut calls = 0usize;
    let rep = retro::solve(&req, &mut |p| {
        calls += 1;
        live += p.new_solutions.len();
        true
    });
    match rep {
        Ok(r) => {
            let mut v = serde_json::to_value(&r).unwrap();
            v["live_solutions"] = live.into();
            v["progress_calls"] = calls.into();
            v.to_string()
        }
        Err(e) => format!("{{\"error\":{}}}", serde_json::to_string(&e).unwrap()),
    }
}

#[wasm_bindgen]
pub fn children_bounds_json(fen: &str, target: &str) -> String {
    match retro::children_bounds(fen, target, &Default::default()) {
        Ok(v) => serde_json::to_string(&v).unwrap(),
        Err(e) => format!("{{\"error\":{}}}", serde_json::to_string(&e).unwrap()),
    }
}

#[wasm_bindgen]
pub fn feasible_within_json(fen: &str, target: &str, max_plies: u32, node_limit: u32) -> String {
    match retro::feasible_within(fen, target, max_plies, &Default::default(), node_limit as u64) {
        Ok(v) => serde_json::to_string(&v).unwrap(),
        Err(e) => format!("{{\"error\":{}}}", serde_json::to_string(&e).unwrap()),
    }
}
