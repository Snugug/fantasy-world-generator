//! Rail routes as polylines with tunnel and bridge flags per segment: reading them from a route's
//! spans, cleaning shared stretches once for every route on them, and writing them back.

use super::rail_water::{lon_scale, TrackLine};
use crate::core::{Route, RouteMedium};
use crate::gen::spline::Point2D;
use crate::jsb::Float32Array;
use rustc_hash::{FxHashMap, FxHashSet};

/// A track line with a bridge flag per segment too.
#[derive(Clone, Default)]
pub(super) struct BridgedLine {
    pub line: TrackLine,
    pub br: Vec<bool>,
}

impl BridgedLine {
    pub fn with_capacity(points: usize) -> Self {
        BridgedLine { line: TrackLine::with_capacity(points), br: Vec::with_capacity(points) }
    }

    /// Appends `pt` as [`TrackLine::push`] does, flagging the new segment a bridge if `br`.
    pub fn push(&mut self, pt: Point2D, tun: bool, br: bool) {
        if self.line.push(pt, tun) {
            self.br.push(br);
        }
    }

    /// Appends a cleaned stretch (reversed if `flip`), sharing its first point with the line's last.
    fn append_stretch(&mut self, s: &BridgedLine, flip: bool) {
        let skip = usize::from(!self.line.pts.is_empty());
        if flip {
            self.line.pts.extend(s.line.pts.iter().rev().skip(skip));
            self.line.tun.extend(s.line.tun.iter().rev());
            self.br.extend(s.br.iter().rev());
        } else {
            self.line.pts.extend(s.line.pts.iter().skip(skip));
            self.line.tun.extend(&s.line.tun);
            self.br.extend(&s.br);
        }
    }
}

/// The points of a route's flat `[lon, lat, ...]` coordinates.
pub(super) fn route_points(route: &Route) -> Vec<Point2D> {
    route.coordinates.as_chunks::<2>().0.iter().map(|c| [c[0] as f64, c[1] as f64]).collect()
}

/// Writes `out` back onto `route`: its coordinates, its shared spans moved onto the new points,
/// and its tunnel and bridge spans.
pub(super) fn apply_sanitized_route_output(route: &mut Route, raw_pts: &[Point2D], out: &BridgedLine) {
    let flat: Vec<f32> = out.line.pts.iter().flat_map(|p| [p[0] as f32, p[1] as f32]).collect();
    let old_shared = route.shared_spans.as_deref().unwrap_or(&[]);
    route.shared_spans = map_spans_to_sanitized(raw_pts, &out.line.pts, old_shared);
    route.coordinates = Float32Array::from(flat);
    route.tunnel_spans = Some(seg_flags_to_spans(&out.line.tun)).filter(|s| !s.is_empty());
    route.bridge_spans = Some(seg_flags_to_spans(&out.br)).filter(|s| !s.is_empty());
}

/// A point by the bits of its `f32` coordinates.
pub(super) type QuantPt = (u32, u32);
/// A stretch of track by its points and tunnel flags.
pub(super) type StretchKey = (Vec<QuantPt>, Vec<bool>);

#[inline]
pub(super) fn quant_pt_bits(p: Point2D) -> QuantPt {
    ((p[0] as f32).to_bits(), (p[1] as f32).to_bits())
}

/// The points where three or more rail tracks meet (counting each neighbour once).
pub(super) fn collect_rail_junction_vertices(routes: &[Route]) -> FxHashSet<QuantPt> {
    let mut adj: FxHashMap<QuantPt, Vec<QuantPt>> = FxHashMap::default();
    for route in routes {
        if route.medium != RouteMedium::Rail || route.coordinates.len() < 4 {
            continue;
        }
        let c = &route.coordinates;
        for s in c.windows(4).step_by(2) {
            let a = (s[0].to_bits(), s[1].to_bits());
            let b = (s[2].to_bits(), s[3].to_bits());
            if a == b {
                continue;
            }
            for (from, to) in [(a, b), (b, a)] {
                let nbrs = adj.entry(from).or_default();
                if !nbrs.contains(&to) {
                    nbrs.push(to);
                }
            }
        }
    }
    adj.into_iter().filter_map(|(k, nbrs)| (nbrs.len() >= 3).then_some(k)).collect()
}

pub(super) fn collect_route_stretches(
    raw_pts: &[Point2D],
    tun_flags: &[bool],
    junctions: &FxHashSet<QuantPt>,
    index_by_key: &mut FxHashMap<StretchKey, usize>,
    unique: &mut Vec<TrackLine>,
) -> Vec<(usize, bool)> {
    let n = raw_pts.len();
    let mut splits: Vec<usize> = vec![0];
    splits.extend((1..n - 1).filter(|&i| junctions.contains(&quant_pt_bits(raw_pts[i]))));
    splits.push(n - 1);
    let mut refs = Vec::with_capacity(splits.len().saturating_sub(1));
    for w in splits.windows(2) {
        let (s, e) = (w[0], w[1]);
        if e <= s {
            continue;
        }
        let (stretch, flip) = canonical_stretch(&raw_pts[s..=e], &tun_flags[s..e]);
        let key: StretchKey = (stretch.pts.iter().map(|&p| quant_pt_bits(p)).collect(), stretch.tun.clone());
        let id = *index_by_key.entry(key).or_insert_with(|| {
            let id = unique.len();
            unique.push(stretch);
            id
        });
        refs.push((id, flip));
    }
    refs
}

/// Reassembles a sanitized route from its deduplicated stretch references.
pub(super) fn assemble_sanitized_route(n_raw: usize, refs: &[(usize, bool)], cleaned: &[BridgedLine]) -> BridgedLine {
    let mut out = BridgedLine::with_capacity(n_raw * 2);
    for &(id, flip) in refs {
        out.append_stretch(&cleaned[id], flip);
    }
    out
}

/// The stretch in its fixed direction (lower end first), and whether that reverses it.
fn canonical_stretch(pts: &[Point2D], tun: &[bool]) -> (TrackLine, bool) {
    let mut stretch = TrackLine { pts: pts.to_vec(), tun: tun.to_vec() };
    let n = pts.len();
    let (qa, qb) = (quant_pt_bits(pts[0]), quant_pt_bits(pts[n - 1]));
    let flip = if qa != qb {
        qa > qb
    } else {
        n >= 3 && quant_pt_bits(pts[1]) > quant_pt_bits(pts[n - 2])
    };
    if flip {
        stretch.pts.reverse();
        stretch.tun.reverse();
    }
    (stretch, flip)
}

/// Whether a bridge `b0 -> b1` between `app_prev` and `exit_dry` neither folds back nor bends
/// more than 60° on or off it.
pub(super) fn bridge_elbow_ok(app_prev: Point2D, b0: Point2D, b1: Point2D, exit_dry: Point2D) -> bool {
    let cos_lat = lon_scale(b0[1]);
    let v0 = ((b0[0] - app_prev[0]) * cos_lat, b0[1] - app_prev[1]);
    let v1 = ((b1[0] - b0[0]) * cos_lat, b1[1] - b0[1]);
    let v2 = ((exit_dry[0] - b1[0]) * cos_lat, exit_dry[1] - b1[1]);
    let (l0, l1, l2) = (crate::math::len2(v0.0, v0.1), crate::math::len2(v1.0, v1.1), crate::math::len2(v2.0, v2.1));
    let d01 = if l0 > 1e-9 && l1 > 1e-9 { (v0.0 * v1.0 + v0.1 * v1.1) / (l0 * l1) } else { 1.0 };
    let d12 = if l1 > 1e-9 && l2 > 1e-9 { (v1.0 * v2.0 + v1.1 * v2.1) / (l1 * l2) } else { 1.0 };
    d01 >= 0.5 && d12 >= 0.5
}

/// The segment flags of a line of `n_pts` points with the segments in `spans` set.
pub(super) fn spans_to_seg_flags(n_pts: usize, spans: &[[u32; 2]]) -> Vec<bool> {
    let n_seg = n_pts.saturating_sub(1);
    let mut flags = vec![false; n_seg];
    for &[s, e] in spans {
        for flag in flags.iter_mut().take((e as usize).min(n_seg)).skip(s as usize) {
            *flag = true;
        }
    }
    flags
}

/// The runs of set flags, as `(first, one past the last)`.
pub(super) fn flag_runs(flags: &[bool]) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut k = 0usize;
    while k < flags.len() {
        if !flags[k] {
            k += 1;
            continue;
        }
        let s = k;
        while k + 1 < flags.len() && flags[k + 1] {
            k += 1;
        }
        out.push((s, k + 1));
        k += 1;
    }
    out
}

pub(super) fn seg_flags_to_spans(flags: &[bool]) -> Vec<[u32; 2]> {
    flag_runs(flags).into_iter().map(|(s, e)| [s as u32, e as u32]).collect()
}

/// `spans` (segment ranges of `raw_pts`) moved onto the nearest points of `out_pts`, in order.
pub(super) fn map_spans_to_sanitized(raw_pts: &[Point2D], out_pts: &[Point2D], spans: &[[u32; 2]]) -> Option<Vec<[u32; 2]>> {
    if spans.is_empty() || out_pts.len() < 2 {
        return None;
    }
    let nearest = |target: Point2D, lo: usize| -> usize {
        let mut best_i = lo;
        let mut best_d2 = f64::INFINITY;
        for (i, p) in out_pts.iter().enumerate().skip(lo) {
            let d2 = (p[0] - target[0]).powi(2) + (p[1] - target[1]).powi(2);
            if d2 < best_d2 {
                best_d2 = d2;
                best_i = i;
            }
        }
        best_i
    };
    let mut mapped = Vec::with_capacity(spans.len());
    let mut cursor = 0usize;
    for &[s, e] in spans {
        let ns = nearest(raw_pts[(s as usize).min(raw_pts.len() - 1)], cursor);
        let ne = nearest(raw_pts[(e as usize).min(raw_pts.len() - 1)], ns);
        if ne > ns {
            mapped.push([ns as u32, ne as u32]);
            cursor = ne;
        }
    }
    Some(mapped).filter(|m| !m.is_empty())
}
