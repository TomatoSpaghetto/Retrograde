//! Minimum-cost assignment (Hungarian algorithm, O(n^3)) for small square matrices.

pub const MAXN: usize = 32;
/// Cost used for impossible pairings.
pub const BIG: i32 = 10_000;

/// `a` is n×n row-major. Returns (total cost, column assigned to each row).
pub fn solve(n: usize, a: &[i32]) -> (i32, [u8; MAXN]) {
    debug_assert!(n <= MAXN - 1);
    const INF: i32 = i32::MAX / 4;
    let mut u = [0i32; MAXN + 1];
    let mut v = [0i32; MAXN + 1];
    let mut p = [0usize; MAXN + 1];
    let mut way = [0usize; MAXN + 1];
    for i in 1..=n {
        p[0] = i;
        let mut j0 = 0usize;
        let mut minv = [INF; MAXN + 1];
        let mut used = [false; MAXN + 1];
        loop {
            used[j0] = true;
            let i0 = p[j0];
            let mut delta = INF;
            let mut j1 = 0usize;
            let row = (i0 - 1) * n;
            for j in 1..=n {
                if !used[j] {
                    let cur = a[row + j - 1] - u[i0] - v[j];
                    if cur < minv[j] {
                        minv[j] = cur;
                        way[j] = j0;
                    }
                    if minv[j] < delta {
                        delta = minv[j];
                        j1 = j;
                    }
                }
            }
            for j in 0..=n {
                if used[j] {
                    u[p[j]] += delta;
                    v[j] -= delta;
                } else {
                    minv[j] -= delta;
                }
            }
            j0 = j1;
            if p[j0] == 0 {
                break;
            }
        }
        loop {
            let j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
            if j0 == 0 {
                break;
            }
        }
    }
    let mut ans = [0u8; MAXN];
    let mut total = 0;
    for j in 1..=n {
        ans[p[j] - 1] = (j - 1) as u8;
    }
    for i in 0..n {
        total += a[i * n + ans[i] as usize];
    }
    (total, ans)
}

#[cfg(test)]
mod tests {
    #[test]
    fn small() {
        let a = [4, 1, 3, 2, 0, 5, 3, 2, 2];
        let (c, _) = super::solve(3, &a);
        assert_eq!(c, 5);
    }
}
