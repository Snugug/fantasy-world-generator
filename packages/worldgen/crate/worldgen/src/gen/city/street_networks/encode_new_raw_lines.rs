//! Port of packages/generator/src/city/street-networks/encode-new-raw-lines.ts.

use rustc_hash::{FxHashMap, FxHashSet};

use super::generate_street_network::{RailHit, StreetNetworkState};
use super::raw_street_line::{RawStreetLine, RAIL_BRIDGE_PARAPET_M};
use crate::core::{encode_meter_polyline, CityRailCrossing, CityStreetSegment, CityStreetTier, InstitutionKind};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, polyline_length, segment_intersection, Pt};
use crate::gen::city::landmarks::{transit_precinct_radius_m, LANDMARK_STREET_MARGIN_M};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::{on_station_footprint, StationTrackRole, STATION_TRACK_DRAW_WIDTH_M};
use fmg_js::math;

/// `minZoomOf`.
#[inline]
fn min_zoom_of(tier: CityStreetTier) -> u32 {
    if tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway || tier == CityStreetTier::Bridge || tier == CityStreetTier::RailSpur {
        7
    } else {
        10
    }
}

/// `TRANSIT_KINDS`.
pub(crate) fn is_transit_kind(kind: InstitutionKind) -> bool {
    matches!(
        kind,
        InstitutionKind::TeleportationCircle
            | InstitutionKind::Skyport
            | InstitutionKind::RailStation
            | InstitutionKind::Harbor
            | InstitutionKind::NavalYard
    )
}

const CELL: f64 = 64.0;

#[inline]
fn bucket_key(gx: f64, gy: f64) -> i64 {
    ((gx + 4096.0) * 8192.0 + (gy + 4096.0)) as i64
}

impl StreetNetworkState {
    /// Part of `generateStreetNetwork`: `branchLines`, `minZoomOf`, `streets`, `idSeq`,
    /// `encodedRawCount`, `encodeNewRawLines` and what goes with them (the running line's crossings,
    /// the precinct cuts, the freight branch bridges and the first encoding pass).
    pub(crate) fn encode_new_raw_lines_part(&mut self, ctx: &CitySiteContext) {
        let station = ctx.station.as_ref();
        // The running line through the town beyond the station: every street crossing it crosses on a
        // bridge where that end of the station is double track, on the level where it is single.
        let branch_lines: Vec<&Vec<Pt>> = match station {
            Some(st) => st.tracks.iter().filter(|t| t.role == StationTrackRole::GoodsBranch).map(|t| &t.pts).collect(),
            None => Vec::new(),
        };
        if !ctx.deflected_rail_corridors.is_empty() || !branch_lines.is_empty() {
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
                        let mut gx = (fmg_js::min(a[0], b[0]) / CELL).floor();
                        while gx <= (fmg_js::max(a[0], b[0]) / CELL).floor() {
                            let mut gy = (fmg_js::min(a[1], b[1]) / CELL).floor();
                            while gy <= (fmg_js::max(a[1], b[1]) / CELL).floor() {
                                buckets.entry(bucket_key(gx, gy)).or_default().push(idx);
                                gy += 1.0;
                            }
                            gx += 1.0;
                        }
                    }
                }
            }
            let double_at = |p: Pt| -> bool {
                let Some(st) = station else { return true };
                let along = (p[0] - st.hub[0]) * st.u[0] + (p[1] - st.hub[1]) * st.u[1];
                if st.terminus || along < 0.0 {
                    st.double_track_at.a
                } else {
                    st.double_track_at.b
                }
            };
            let min_sin = math::sin(self.min_crossing_angle_rad);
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
                    let mut gx = (fmg_js::min(p[0], q[0]) / CELL).floor();
                    while gx <= (fmg_js::max(p[0], q[0]) / CELL).floor() {
                        let mut gy = (fmg_js::min(p[1], q[1]) / CELL).floor();
                        while gy <= (fmg_js::max(p[1], q[1]) / CELL).floor() {
                            if let Some(list) = buckets.get(&bucket_key(gx, gy)) {
                                for &si in list {
                                    if !seen.insert(si) {
                                        continue;
                                    }
                                    let s = segs[si];
                                    let Some(hit) = segment_intersection(p[0], p[1], q[0], q[1], s[0], s[1], s[2], s[3]) else {
                                        continue;
                                    };
                                    let at: Pt = [hit.x, hit.y];
                                    // The station's own crossings were laid above.
                                    if station.is_some() && on_station_footprint(station, at[0], at[1], 1.0, true) {
                                        continue;
                                    }
                                    let branch = s[4] == 1.0;
                                    let rl = math::hypot2(s[2] - s[0], s[3] - s[1]);
                                    let sl = math::hypot2(q[0] - p[0], q[1] - p[1]);
                                    if rl < 1e-9 || sl < 1e-9 {
                                        continue;
                                    }
                                    let dir: Pt = [(s[2] - s[0]) / rl, (s[3] - s[1]) / rl];
                                    let ux = (q[0] - p[0]) / sl;
                                    let uy = (q[1] - p[1]) / sl;
                                    let sin = fmg_js::max(min_sin, (ux * dir[1] - uy * dir[0]).abs());
                                    let double = !branch && double_at(at);
                                    // The line's ground on the map: two tracks 3.4 m apart or one, and the service stripes beside it.
                                    let half = ((if double { 3.05 } else { 1.35 }) + (if branch { 1.0 } else { 6.0 })) / sin;
                                    pending.push((
                                        [at[0] - ux * half, at[1] - uy * half],
                                        [at[0] + ux * half, at[1] + uy * half],
                                        item.tier,
                                        item.width_m,
                                        double,
                                        RailHit { at, dir },
                                    ));
                                }
                            }
                            gy += 1.0;
                        }
                        gx += 1.0;
                    }
                }
            }
            // `addCrossing` only appends to `crossings`, which this loop does not read: applied in order.
            for (from, to, tier, w, double, rail) in pending {
                self.add_crossing(ctx, from, to, tier, w, double, &[rail]);
            }
        }
        let crossings = std::mem::take(&mut self.crossings);
        self.raw_lines.extend(crossings.iter().cloned());
        self.crossings = crossings;
        // A skyport's or teleportation circle's precinct is kept clear of streets: every street is cut
        // where it would come onto the precinct; a street ending there is the way in.
        for (hub, kind) in [
            (ctx.transit_hubs.skyport_hub_meters, InstitutionKind::Skyport),
            (ctx.transit_hubs.teleport_hub_meters, InstitutionKind::TeleportationCircle),
        ] {
            let Some(hub) = hub else { continue };
            let Some(r0) = transit_precinct_radius_m(ctx, kind) else { continue };
            let mut kept: Vec<RawStreetLine> = Vec::with_capacity(self.raw_lines.len());
            for item in std::mem::take(&mut self.raw_lines) {
                if matches!(item.tier, CityStreetTier::RailSpur | CityStreetTier::Subterranean | CityStreetTier::Bridge) {
                    kept.push(item);
                    continue;
                }
                let r = r0 + item.width_m / 2.0 + LANDMARK_STREET_MARGIN_M + 0.25;
                let inside = |p: Pt| -> bool { math::hypot2(p[0] - hub[0], p[1] - hub[1]) < r };
                let mut touches = false;
                let mut i = 0;
                while i + 1 < item.pts.len() && !touches {
                    touches = dist_point_to_segment_sq(hub[0], hub[1], item.pts[i][0], item.pts[i][1], item.pts[i + 1][0], item.pts[i + 1][1])
                        < r * r;
                    i += 1;
                }
                if !touches {
                    kept.push(item);
                    continue;
                }
                // Split at the circle: each segment's parts outside it.
                let mut run: Vec<Pt> = Vec::new();
                let flush = |run: &mut Vec<Pt>, kept: &mut Vec<RawStreetLine>| {
                    if run.len() >= 2 {
                        kept.push(RawStreetLine { pts: std::mem::take(run), ..item.clone() });
                    }
                    run.clear();
                };
                for i in 0..item.pts.len().saturating_sub(1) {
                    let a = item.pts[i];
                    let b = item.pts[i + 1];
                    let dx = b[0] - a[0];
                    let dy = b[1] - a[1];
                    let aa = dx * dx + dy * dy;
                    let bb = 2.0 * ((a[0] - hub[0]) * dx + (a[1] - hub[1]) * dy);
                    let cc = math::pow(a[0] - hub[0], 2.0) + math::pow(a[1] - hub[1], 2.0) - r * r;
                    let disc = bb * bb - 4.0 * aa * cc;
                    if aa < 1e-12 {
                        continue;
                    }
                    if disc <= 0.0 {
                        if !inside(a) {
                            if run.is_empty() {
                                run.push(a);
                            }
                            run.push(b);
                        }
                        continue;
                    }
                    let t0 = (-bb - disc.sqrt()) / (2.0 * aa);
                    let t1 = (-bb + disc.sqrt()) / (2.0 * aa);
                    let at = |t: f64| -> Pt { [a[0] + dx * t, a[1] + dy * t] };
                    if t0 > 0.0 && t0 < 1.0 {
                        if run.is_empty() {
                            run.push(a);
                        }
                        run.push(at(t0));
                        flush(&mut run, &mut kept);
                    } else if t0 >= 1.0 || t1 <= 0.0 {
                        if run.is_empty() {
                            run.push(a);
                        }
                        run.push(b);
                        continue;
                    } else {
                        flush(&mut run, &mut kept);
                    }
                    if t1 < 1.0 {
                        run.push(at(fmg_js::max(0.0, t1)));
                        run.push(b);
                    }
                }
                flush(&mut run, &mut kept);
            }
            self.raw_lines = kept;
            self.bridge_of_raw.clear();
            self.yard_raw.clear();
        }
        self.connect_all_bridgeheads_to_streets(ctx);
        let (sanitized, mut bridge_decks) =
            super::sanitize_rail_spurs::sanitize_rail_spurs_over_water(ctx, std::mem::take(&mut self.raw_lines));
        self.raw_lines = sanitized;

        // A freight branch's or sanitized track's river bridge: its deck, first so it is drawn beneath the track it carries.
        if let Some(st) = station {
            for t in &st.tracks {
                for span in t.bridges.iter().flatten() {
                    if span.len() < 2 || polyline_length(span) < 1.0 {
                        continue;
                    }
                    bridge_decks.push((span.clone(), Some(true)));
                }
            }
        }
        for (span, freight) in bridge_decks {
            let id = self.id_seq;
            self.id_seq += 1;
            self.streets.push(CityStreetSegment {
                id,
                tier: CityStreetTier::RailSpur,
                coords: encode_meter_polyline(&span),
                width_meters: STATION_TRACK_DRAW_WIDTH_M + 2.0 * RAIL_BRIDGE_PARAPET_M,
                min_zoom: min_zoom_of(CityStreetTier::RailSpur),
                rail_crossing: None,
                freight,
                rail_bridge: Some(true),
            });
        }
        // Lines are encoded as they are laid: streets joining key landmarks are added after the first pass.
        self.encode_new_raw_lines();
    }

    /// `encodeNewRawLines`.
    pub(crate) fn encode_new_raw_lines(&mut self) {
        while self.encoded_raw_count < self.raw_lines.len() {
            let item = &self.raw_lines[self.encoded_raw_count];
            self.encoded_raw_count += 1;
            if item.pts.len() < 2 {
                continue;
            }
            // A crossing's rails are as long as the street is wide.
            if polyline_length(&item.pts) < (if item.rail_crossing == Some(CityRailCrossing::Rails) { 1.0 } else { 4.0 }) {
                continue;
            }
            let id = self.id_seq;
            self.id_seq += 1;
            self.streets.push(CityStreetSegment {
                id,
                tier: item.tier,
                coords: encode_meter_polyline(&item.pts),
                width_meters: item.width_m,
                min_zoom: min_zoom_of(item.carries.unwrap_or(item.tier)),
                rail_crossing: item.rail_crossing,
                freight: if item.freight == Some(true) { Some(true) } else { None },
                rail_bridge: None,
            });
        }
    }
}
