//! Lines of a tile (coastlines, borders, the map frame, rivers): a polyline cut into the runs that
//! lie inside the tile, and each run extruded into a strip the renderer widens on the GPU. Each
//! vertex is `[x, y, ex, ey, d, side, fid, cat, a, b]`: the point, its offset direction (scaled at
//! mitres), the distance along the line, which side it is on (-1, 0 at a bevel centre, 1), the
//! feature id and category, and two values per point (style scalars, or a river's width and blend).

use crate::tile_clip::ClipBox;

/// A point of a line in tile units, with its distance along the line and its two values.
#[derive(Clone, Copy, Debug)]
pub struct LinePt {
    pub x: f64,
    pub y: f64,
    pub d: f64,
    pub a: f64,
    pub b: f64,
}

/// Cuts a polyline of `segments` segments (`ends(i)`: segment `i`'s ends in tile units) into its
/// runs inside `clip`, calling `emit` with each run of two or more points. A run also ends where
/// `key` changes between segments; `emit` gets the run's key. `point_along(i, ends, t)` is the
/// point `t` of the way along segment `i`.
pub fn cut_runs(
    segments: usize,
    clip: ClipBox,
    ends: impl Fn(usize) -> [[f64; 2]; 2],
    key: impl Fn(usize) -> bool,
    point_along: impl Fn(usize, [[f64; 2]; 2], f64) -> LinePt,
    run: &mut Vec<LinePt>,
    mut emit: impl FnMut(&[LinePt], bool),
) {
    run.clear();
    let mut run_key = false;
    let mut flush = |run: &mut Vec<LinePt>, run_key: bool| {
        if run.len() >= 2 {
            emit(run, run_key);
        }
        run.clear();
    };
    for i in 0..segments {
        let seg = ends(i);
        let Some((t0, t1)) = clip.segment(seg[0], seg[1]) else {
            flush(run, run_key);
            continue;
        };
        if !run.is_empty() && (key(i) != run_key || t0 > 1e-6) {
            flush(run, run_key);
        }
        run_key = key(i);
        if run.is_empty() {
            run.push(point_along(i, seg, t0));
        }
        let end = point_along(i, seg, t1);
        let prev = run[run.len() - 1];
        if (end.x - prev.x).powi(2) + (end.y - prev.y).powi(2) > 1e-6 {
            run.push(end);
        }
        if t1 < 1.0 - 1e-6 {
            flush(run, run_key);
        }
    }
    flush(run, run_key);
}

/// The unit direction from `p` to `q` and the distance; no direction when they (almost) coincide.
fn direction(p: &LinePt, q: &LinePt) -> (Option<[f64; 2]>, f64) {
    let (dx, dy) = (q.x - p.x, q.y - p.y);
    let len = (dx * dx + dy * dy).sqrt();
    ((len > 1e-6).then(|| [dx / len, dy / len]), len)
}

/// The left normal of direction `d`.
fn normal(d: [f64; 2]) -> [f64; 2] {
    [-d[1], d[0]]
}

fn neg(v: [f64; 2]) -> [f64; 2] {
    [-v[0], -v[1]]
}

/// A turn of the line at a point: the normals before (`n1`) and after (`n2`), the unit normal
/// halfway between (`mid`), and which way it turns (`cross > 0`: left).
struct Turn {
    n1: [f64; 2],
    n2: [f64; 2],
    mid: [f64; 2],
    cross: f64,
}

impl Turn {
    fn new(d1: [f64; 2], d2: [f64; 2]) -> Self {
        let (n1, n2) = (normal(d1), normal(d2));
        let m = [n1[0] + n2[0], n1[1] + n2[1]];
        let m_len = (m[0] * m[0] + m[1] * m[1]).sqrt();
        let mid = if m_len < 1e-4 { d1 } else { [m[0] / m_len, m[1] / m_len] };
        Turn { n1, n2, mid, cross: d1[0] * d2[1] - d1[1] * d2[0] }
    }
}

/// Strip vertices and triangles of a tile's lines.
#[derive(Default)]
pub struct LineMesh {
    pub verts: Vec<f32>,
    pub indices: Vec<u32>,
    v_count: u32,
}

impl LineMesh {
    pub fn with_capacity(verts: usize, indices: usize) -> Self {
        LineMesh { verts: Vec::with_capacity(verts), indices: Vec::with_capacity(indices), v_count: 0 }
    }

    fn emit(&mut self, p: &LinePt, e: [f64; 2], side: f32, [fid, cat]: [f32; 2]) -> u32 {
        let idx = self.v_count;
        self.v_count += 1;
        let (x, y, ex, ey, d, a, b) = (p.x as f32, p.y as f32, e[0] as f32, e[1] as f32, p.d as f32, p.a as f32, p.b as f32);
        self.verts.extend_from_slice(&[x, y, ex, ey, d, side, fid, cat, a, b]);
        idx
    }

    fn tri(&mut self, a: u32, b: u32, c: u32) {
        self.indices.extend_from_slice(&[a, b, c]);
    }

    /// Joins the previous point's left and right vertices (if any) to `l` and `r`.
    fn connect(&mut self, prev: Option<[u32; 2]>, l: u32, r: u32) {
        if let Some([pl, pr]) = prev {
            self.tri(pl, pr, l);
            self.tri(pr, r, l);
        }
    }

    /// A short or very sharp turn: the strip ends square on both legs, and a wedge around the
    /// centre fills the outside of the turn.
    fn bevel_join(&mut self, p: &LinePt, t: &Turn, prev: Option<[u32; 2]>, style: [f32; 2]) -> [u32; 2] {
        let vl1 = self.emit(p, neg(t.n1), -1.0, style);
        let vr1 = self.emit(p, t.n1, 1.0, style);
        self.connect(prev, vl1, vr1);
        let vc = self.emit(p, [0.0, 0.0], 0.0, style);
        let vl2 = self.emit(p, neg(t.n2), -1.0, style);
        let vr2 = self.emit(p, t.n2, 1.0, style);
        if t.cross > 0.0 {
            let vm = self.emit(p, neg(t.mid), -1.0, style);
            self.tri(vl1, vc, vm);
            self.tri(vm, vc, vl2);
        } else {
            let vm = self.emit(p, t.mid, 1.0, style);
            self.tri(vc, vr1, vm);
            self.tri(vc, vm, vr2);
        }
        [vl2, vr2]
    }

    /// A clear turn: one shared vertex on the inside (pulled in, at most 1.4 widths), and the
    /// outside rounded by the normals before, halfway and after.
    fn mitre_join(&mut self, p: &LinePt, t: &Turn, prev: Option<[u32; 2]>, style: [f32; 2]) -> [u32; 2] {
        let inner_scale = (1.0 / (t.mid[0] * t.n1[0] + t.mid[1] * t.n1[1]).max(0.55)).min(1.4);
        let inner = [t.mid[0] * inner_scale, t.mid[1] * inner_scale];
        if t.cross > 0.0 {
            let v_in = self.emit(p, inner, 1.0, style);
            let vo1 = self.emit(p, neg(t.n1), -1.0, style);
            let vom = self.emit(p, neg(t.mid), -1.0, style);
            let vo2 = self.emit(p, neg(t.n2), -1.0, style);
            self.connect(prev, vo1, v_in);
            self.tri(vo1, v_in, vom);
            self.tri(vom, v_in, vo2);
            [vo2, v_in]
        } else {
            let v_in = self.emit(p, neg(inner), -1.0, style);
            let vo1 = self.emit(p, t.n1, 1.0, style);
            let vom = self.emit(p, t.mid, 1.0, style);
            let vo2 = self.emit(p, t.n2, 1.0, style);
            self.connect(prev, v_in, vo1);
            self.tri(v_in, vo1, vom);
            self.tri(v_in, vom, vo2);
            [v_in, vo2]
        }
    }

    /// Extrudes `run` (two or more points) with feature id and category `style`. Gentle turns
    /// get a mitre at most `max_miter` widths long.
    pub fn push_run(&mut self, run: &[LinePt], style: [f32; 2], max_miter: f64) {
        let mut prev: Option<[u32; 2]> = None;
        for (i, p) in run.iter().enumerate() {
            let (d_in, len_in) = if i > 0 { direction(&run[i - 1], p) } else { (None, f64::INFINITY) };
            let (d_out, len_out) = run.get(i + 1).map_or((None, f64::INFINITY), |q| direction(p, q));
            let e = match (d_in, d_out) {
                (Some(d1), Some(d2)) => {
                    let (dot, shortest) = (d1[0] * d2[0] + d1[1] * d2[1], len_in.min(len_out));
                    let t = Turn::new(d1, d2);
                    if dot < 0.906 || (shortest < 12.0 && dot < 0.995) {
                        let join = if shortest < 16.0 || dot <= -0.25 { Self::bevel_join } else { Self::mitre_join };
                        prev = Some(join(self, p, &t, prev, style));
                        continue;
                    }
                    let scale = (1.0 / (t.mid[0] * t.n1[0] + t.mid[1] * t.n1[1]).max(1.0 / max_miter)).min(max_miter);
                    [t.mid[0] * scale, t.mid[1] * scale]
                }
                (Some(d), None) | (None, Some(d)) => normal(d),
                (None, None) => [0.0, 0.0],
            };
            let (vl, vr) = (self.emit(p, neg(e), -1.0, style), self.emit(p, e, 1.0, style));
            self.connect(prev, vl, vr);
            prev = Some([vl, vr]);
        }
    }

    /// `[vert_len, idx_len, verts..., indices...]`, each a little-endian 4-byte word.
    pub fn pack_binary(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity((2 + self.verts.len() + self.indices.len()) * 4);
        out.extend_from_slice(&(self.verts.len() as u32).to_le_bytes());
        out.extend_from_slice(&(self.indices.len() as u32).to_le_bytes());
        out.extend(self.verts.iter().flat_map(|v| v.to_le_bytes()));
        out.extend(self.indices.iter().flat_map(|i| i.to_le_bytes()));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::{cut_runs, LineMesh, LinePt};
    use crate::tile_clip::ClipBox;

    fn pt(x: f64, y: f64) -> LinePt {
        LinePt { x, y, d: 0.0, a: 0.0, b: 0.0 }
    }

    /// The strip's triangles with each vertex moved `width` along its offset.
    fn widened(mesh: &LineMesh, width: f64) -> Vec<[[f64; 2]; 3]> {
        let at = |v: u32| {
            let o = v as usize * 10;
            let f = |k: usize| mesh.verts[o + k] as f64;
            [f(0) + f(2) * width, f(1) + f(3) * width]
        };
        mesh.indices.chunks(3).map(|t| [at(t[0]), at(t[1]), at(t[2])]).collect()
    }

    fn covers(tri: &[[f64; 2]; 3], p: [f64; 2]) -> bool {
        let side = |a: [f64; 2], b: [f64; 2]| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        let s = [side(tri[0], tri[1]), side(tri[1], tri[2]), side(tri[2], tri[0])];
        s.iter().all(|&v| v >= -1e-9) || s.iter().all(|&v| v <= 1e-9)
    }

    /// A zigzag with gentle, clear, sharp and reversing turns, extruded `width` each side: every
    /// point within half a width of the centreline is covered by the strip, and no strip corner
    /// lies further from the line than the longest mitre allows.
    #[test]
    fn the_strip_covers_the_line_and_stays_near_it() {
        let run: Vec<LinePt> = [[0.0, 0.0], [100.0, 0.0], [190.0, 20.0], [230.0, 90.0], [200.0, 10.0], [300.0, 40.0], [305.0, 300.0]]
            .map(|[x, y]| pt(x, y))
            .to_vec();
        let mut mesh = LineMesh::default();
        mesh.push_run(&run, [1.0, 2.0], 2.5);
        let (width, tris) = (4.0, widened(&mesh, 4.0));
        let dist_to_line = |p: [f64; 2]| {
            run.windows(2).map(|s| {
                let (a, b) = ([s[0].x, s[0].y], [s[1].x, s[1].y]);
                let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
                let t = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
                crate::math::len2(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t)
            }).fold(f64::INFINITY, f64::min)
        };
        for s in run.windows(2) {
            let (dx, dy) = (s[1].x - s[0].x, s[1].y - s[0].y);
            let len = crate::math::len2(dx, dy);
            let n = [-dy / len, dx / len];
            for k in 0..50 {
                let t = (k as f64 + 0.5) / 50.0;
                for off in [-0.5, 0.0, 0.5] {
                    let p = [s[0].x + dx * t + n[0] * off * width, s[0].y + dy * t + n[1] * off * width];
                    assert!(tris.iter().any(|tri| covers(tri, p)), "{p:?} is not covered");
                }
            }
        }
        for corner in tris.iter().flatten() {
            assert!(dist_to_line(*corner) <= 2.5 * width + 1e-6, "{corner:?} is far from the line");
        }
    }

    /// Runs keep exactly the part of the line inside the box, split where the line leaves it and
    /// where the key changes.
    #[test]
    fn runs_are_the_parts_inside_the_box() {
        let line = [[-50.0, 50.0], [50.0, 50.0], [150.0, 50.0], [150.0, 150.0], [50.0, 150.0], [50.0, 90.0], [80.0, 90.0]];
        let clip = ClipBox { lo: 0.0, hi: 100.0 };
        let key = |i: usize| i == 5;
        let along = |_, [p, q]: [[f64; 2]; 2], t: f64| pt(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t);
        let mut runs: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();
        cut_runs(line.len() - 1, clip, |i| [line[i], line[i + 1]], key, along, &mut Vec::new(), |r, k| {
            runs.push((r.iter().map(|p| [p.x, p.y]).collect(), k));
        });
        let expected = vec![
            (vec![[0.0, 50.0], [50.0, 50.0], [100.0, 50.0]], false),
            (vec![[50.0, 100.0], [50.0, 90.0]], false),
            (vec![[50.0, 90.0], [80.0, 90.0]], true),
        ];
        assert_eq!(runs.len(), expected.len());
        for ((got, got_key), (want, want_key)) in runs.iter().zip(&expected) {
            assert_eq!(got_key, want_key);
            assert_eq!(got.len(), want.len(), "{got:?} vs {want:?}");
            for (g, w) in got.iter().zip(want) {
                assert!((g[0] - w[0]).abs() < 1e-9 && (g[1] - w[1]).abs() < 1e-9, "{got:?} vs {want:?}");
            }
        }
    }
}
