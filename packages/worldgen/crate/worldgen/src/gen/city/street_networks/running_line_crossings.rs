//! The running line through the town beyond the station (part of encode-new-raw-lines.ts): every street
//! crossing it crosses on a bridge where that end of the station is double track, on the level where it is single.

use rustc_hash::{FxHashMap, FxHashSet};

use super::generate_street_network::{RailHit, StreetNetworkState};
use super::raw_street_line::RawStreetLine;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{segment_intersection, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::{on_station_footprint, StationLayout, StationTrackRole};

const CELL: f64 = 64.0;

#[inline]
fn bucket_key(gx: f64, gy: f64) -> i64 {
    ((gx + 4096.0) * 8192.0 + (gy + 4096.0)) as i64
}

/// The rail segments streets may cross, bucketed on a coarse grid.
struct RailSegGrid {
    buckets: FxHashMap<i64, Vec<usize>>,
    /// x0, y0, x1, y1, and 1 for the freight branch.
    segs: Vec<[f64; 5]>,
}

/// A crossing to lay: from, to, the street's tier and width, whether on a bridge, and the rail crossed.
type PendingCrossing = (Pt, Pt, CityStreetTier, f64, bool, RailHit);

/// The deflected rail corridors and the freight branch lines as bucketed segments.
fn rail_seg_grid(ctx: &CitySiteContext, branch_lines: Vec<&Vec<Pt>>) -> RailSegGrid {
    let mut buckets: FxHashMap<i64, Vec<usize>> = FxHashMap::default();
    // x0, y0, x1, y1, and 1 for the freight branch.
    let mut segs: Vec<[f64; 5]> = Vec::new();
    let groups: [(Vec<&Vec<Pt>>, f64); 2] = [(ctx.deflected_rail_corridors.iter().collect(), 0.0), (branch_lines, 1.0)];
    for (lines, branch) in &groups {
        for corr in lines {
            for i in 0..corr.len().saturating_sub(1) {
                let a = corr[i];
                let b = corr[i + 1];
                let idx = segs.len();
                segs.push([a[0], a[1], b[0], b[1], *branch]);
                let mut gx = (f64::min(a[0], b[0]) / CELL).floor();
                while gx <= (f64::max(a[0], b[0]) / CELL).floor() {
                    let mut gy = (f64::min(a[1], b[1]) / CELL).floor();
                    while gy <= (f64::max(a[1], b[1]) / CELL).floor() {
                        buckets.entry(bucket_key(gx, gy)).or_default().push(idx);
                        gy += 1.0;
                    }
                    gx += 1.0;
                }
            }
        }
    }
    RailSegGrid { buckets, segs }
}

/// Whether the running line is double track at a point: by the end of the station it lies beyond.
fn double_track_at(station: Option<&StationLayout>, p: Pt) -> bool {
    let Some(st) = station else { return true };
    let along = (p[0] - st.hub[0]) * st.u[0] + (p[1] - st.hub[1]) * st.u[1];
    if st.terminus || along < 0.0 {
        st.double_track_at.a
    } else {
        st.double_track_at.b
    }
}

/// The crossing of street segment p–q over rail segment `s`, if they cross clear of the station.
fn crossing_of(ctx: &CitySiteContext, item: &RawStreetLine, p: Pt, q: Pt, s: [f64; 5], min_sin: f64) -> Option<PendingCrossing> {
    let station = ctx.station.as_ref();
    let Some(hit) = segment_intersection(p[0], p[1], q[0], q[1], s[0], s[1], s[2], s[3]) else {
        return None;
    };
    let at: Pt = [hit.x, hit.y];
    // The station's own crossings were laid above.
    if station.is_some() && on_station_footprint(station, at[0], at[1], 1.0, true) {
        return None;
    }
    let branch = s[4] == 1.0;
    let rl = crate::math::len2(s[2] - s[0], s[3] - s[1]);
    let sl = crate::math::len2(q[0] - p[0], q[1] - p[1]);
    if rl < 1e-9 || sl < 1e-9 {
        return None;
    }
    let dir: Pt = [(s[2] - s[0]) / rl, (s[3] - s[1]) / rl];
    let ux = (q[0] - p[0]) / sl;
    let uy = (q[1] - p[1]) / sl;
    let sin = f64::max(min_sin, (ux * dir[1] - uy * dir[0]).abs());
    let double = !branch && double_track_at(station, at);
    // The line's ground on the map: two tracks 3.4 m apart or one, and the service stripes beside it.
    let half = ((if double { 3.05 } else { 1.35 }) + (if branch { 1.0 } else { 6.0 })) / sin;
    Some((
        [at[0] - ux * half, at[1] - uy * half],
        [at[0] + ux * half, at[1] + uy * half],
        item.tier,
        item.width_m,
        double,
        RailHit { at, dir },
    ))
}

impl StreetNetworkState {
    /// Every crossing of a street over the rail segments, in the order of the streets.
    fn pending_rail_crossings(&self, ctx: &CitySiteContext, grid: &RailSegGrid) -> Vec<PendingCrossing> {
        let min_sin = f64::sin(self.min_crossing_angle_rad);
        let mut seen: FxHashSet<usize> = FxHashSet::default();
        let mut pending: Vec<(Pt, Pt, CityStreetTier, f64, bool, RailHit)> = Vec::new();
        for (ii, item) in self.raw_lines.iter().enumerate() {
            use CityStreetTier as T;
            if item.tier == T::RailSpur || item.tier == T::Bridge || item.tier == T::CanopyWalk || item.tier == T::Subterranean {
                continue;
            }
            if self.yard_raw.contains(&ii) {
                continue;
            }
            for i in 0..item.pts.len().saturating_sub(1) {
                let p = item.pts[i];
                let q = item.pts[i + 1];
                seen.clear();
                let mut gx = (f64::min(p[0], q[0]) / CELL).floor();
                while gx <= (f64::max(p[0], q[0]) / CELL).floor() {
                    let mut gy = (f64::min(p[1], q[1]) / CELL).floor();
                    while gy <= (f64::max(p[1], q[1]) / CELL).floor() {
                        if let Some(list) = grid.buckets.get(&bucket_key(gx, gy)) {
                            for &si in list {
                                if !seen.insert(si) {
                                    continue;
                                }
                                if let Some(crossing) = crossing_of(ctx, item, p, q, grid.segs[si], min_sin) {
                                    pending.push(crossing);
                                }
                            }
                        }
                        gy += 1.0;
                    }
                    gx += 1.0;
                }
            }
        }
        pending
    }

    /// The running line through the town beyond the station: every street crossing it crosses on a
    /// bridge where that end of the station is double track, on the level where it is single.
    pub(super) fn add_running_line_crossings(&mut self, ctx: &CitySiteContext) {
        let station = ctx.station.as_ref();
        let branch_lines: Vec<&Vec<Pt>> = match station {
            Some(st) => st.tracks.iter().filter(|t| t.role == StationTrackRole::GoodsBranch).map(|t| &t.pts).collect(),
            None => Vec::new(),
        };
        if !ctx.deflected_rail_corridors.is_empty() || !branch_lines.is_empty() {
            let grid = rail_seg_grid(ctx, branch_lines);
            let pending = self.pending_rail_crossings(ctx, &grid);
            // `addCrossing` only appends to `crossings`, which this loop does not read: applied in order.
            for (from, to, tier, w, double, rail) in pending {
                self.add_crossing(ctx, from, to, tier, w, double, &[rail]);
            }
        }
    }
}
