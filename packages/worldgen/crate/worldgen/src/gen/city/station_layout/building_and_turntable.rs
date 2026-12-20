//! Footprint segment recording, station building placement (plan rule 12), and engine turntable placement (rule 14).

use super::layout_context::StationLayoutContext;
use super::station_layout::{StationBuilding, StationEnd, StationGoodsLayout, StationTrackRole, TRACK_HALF_WIDTH_M};
use crate::core::{platform_faces, station_building_size, StationBuildingSize};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};

/// Which part of the station a footprint segment belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum SegPart {
    Core,
    Depot,
    Branch,
}

/// How city streets interact with a footprint segment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum SegStreet {
    Track,
    Bridge,
    Block,
}

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    /// Inserts one footprint segment into the clearance grids and expands the world bounding box.
    pub(super) fn add_seg(&mut self, a: Pt, b: Pt, r: f64, part: SegPart, street: SegStreet) {
        self.ground.footprint.insert_segment(a[0], a[1], b[0], b[1], r);
        if part != SegPart::Branch {
            self.ground.street_cut.insert_segment(a[0], a[1], b[0], b[1], r);
        }
        if street == SegStreet::Block {
            self.ground.street_block.insert_segment(a[0], a[1], b[0], b[1], r);
        }
        if street == SegStreet::Bridge {
            self.ground.platform_block.insert_segment(a[0], a[1], b[0], b[1], r);
        }
        let seg = [a[0], a[1], b[0], b[1], r];
        self.ground.footprint_segs.push(seg);
        if part == SegPart::Core {
            self.ground.core_segs.push(seg);
        }
        self.ground.bx0 = [self.ground.bx0, a[0] - r, b[0] - r].iter().copied().fold(f64::INFINITY, f64::min);
        self.ground.by0 = [self.ground.by0, a[1] - r, b[1] - r].iter().copied().fold(f64::INFINITY, f64::min);
        self.ground.bx1 = [self.ground.bx1, a[0] + r, b[0] + r].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        self.ground.by1 = [self.ground.by1, a[1] + r, b[1] + r].iter().copied().fold(f64::NEG_INFINITY, f64::max);
    }

    /// Records a rectangular polygon ring as its long centre line with half its short side as radius.
    pub(super) fn add_ring_footprint(&mut self, ring: &[Pt], part: SegPart, street: SegStreet) {
        let e01 = crate::math::len2(ring[1][0] - ring[0][0], ring[1][1] - ring[0][1]);
        let e12 = crate::math::len2(ring[2][0] - ring[1][0], ring[2][1] - ring[1][1]);
        let mid = |p: Pt, q: Pt| -> Pt { [(p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0] };
        if e01 >= e12 {
            self.add_seg(mid(ring[0], ring[3]), mid(ring[1], ring[2]), e12 / 2.0, part, street);
        } else {
            self.add_seg(mid(ring[0], ring[1]), mid(ring[3], ring[2]), e01 / 2.0, part, street);
        }
    }

    /// Records every track's segments as footprint: core station, depot, or open freight branch.
    fn add_track_footprints(&mut self) {
        let tracks = std::mem::take(&mut self.tracks_out);
        for (ti, t) in tracks.iter().enumerate() {
            let part = if !self.freight.branch_tracks.contains(&ti) {
                SegPart::Core
            } else if t.role == StationTrackRole::GoodsBranch {
                SegPart::Branch
            } else {
                SegPart::Depot
            };
            let from_seg = self.ground.footprint_segs.len();
            // The branch's lead off the station track is the station's ground too.
            let lead_segs: i64 = if part == SegPart::Branch {
                match self.goods_choice.depot.as_ref() {
                    Some(dp) => dp.lead_pts as i64 - 1,
                    None => 0,
                }
            } else {
                0
            };
            let empty: Vec<Vec<Pt>> = Vec::new();
            let bridged = t.bridges.as_ref().unwrap_or(&empty);
            let mut i = 0;
            while i + 1 < t.pts.len() {
                self.add_seg(t.pts[i], t.pts[i + 1], TRACK_HALF_WIDTH_M, if (i as i64) < lead_segs { SegPart::Core } else { part }, SegStreet::Track);
                // A bridge's ends are points of the track (plan_depot), so a bridged segment is one of its spans.
                let a = t.pts[i];
                let b = t.pts[i + 1];
                if bridged.iter().any(|pq| pq[0][0] == a[0] && pq[0][1] == a[1] && pq[1][0] == b[0] && pq[1][1] == b[1]) {
                    let last = self.ground.footprint_segs[self.ground.footprint_segs.len() - 1];
                    self.ground.bridge_segs.push(last);
                }
                i += 1;
            }
            if self.freight.exchange_tracks.contains(&ti) {
                let segs: Vec<_> = self.ground.footprint_segs[from_seg..].to_vec();
                self.ground.exchange_segs.extend(segs);
            }
        }
        self.tracks_out = tracks;
    }

    /// Records all platform areas and the goods shed as footprint segments.
    fn add_platform_footprints(&mut self) {
        let platforms = std::mem::take(&mut self.features.platforms);
        for (i, p) in platforms.iter().enumerate() {
            let part = if self.features.depot_platforms_from >= 0 && i as i64 >= self.features.depot_platforms_from { SegPart::Depot } else { SegPart::Core };
            self.add_ring_footprint(&p.ring, part, SegStreet::Bridge);
        }
        self.features.platforms = platforms;
        if let Some(shed) = self.features.goods_shed.clone() {
            let part = if self.goods_choice.goods_layout == StationGoodsLayout::Depot { SegPart::Depot } else { SegPart::Core };
            self.add_ring_footprint(&shed, part, SegStreet::Bridge);
        }
    }

    /// Goods yard cart roads (6 m plus footway) as a clearance grid the building and turntable keep off.
    fn yard_road_grid(&self) -> SegmentClearanceGrid {
        let mut yard_road_grid = SegmentClearanceGrid::new(48.0);
        for r in &self.features.yard_roads {
            let mut i = 0;
            while i + 1 < r.len() {
                yard_road_grid.insert_segment(r[i][0], r[i][1], r[i + 1][0], r[i + 1][1], 3.0 + 2.0);
                i += 1;
            }
        }
        yard_road_grid
    }

    /// Whether a rectangle (station coordinates) is dry and clear of the station footprint and cart roads.
    fn building_fits(&self, yard_road_grid: &SegmentClearanceGrid, s0: f64, s1: f64, y0: f64, y1: f64) -> bool {
        let ns = f64::max(1.0, ((s1 - s0) / 6.0).ceil());
        let ny = f64::max(1.0, ((y1 - y0).abs() / 6.0).ceil());
        let mut i = 0.0;
        while i <= ns {
            let mut j = 0.0;
            while j <= ny {
                let p = self.to_world(s0 + ((s1 - s0) * i) / ns, y0 + ((y1 - y0) * j) / ny);
                if self.is_water(p[0], p[1], 1.0) {
                    return false;
                }
                if self.ground.footprint.overlaps(p[0], p[1], 0.5, 0.0) {
                    return false;
                }
                if yard_road_grid.overlaps(p[0], p[1], 0.5, 0.0) {
                    return false;
                }
                j += 1.0;
            }
            i += 1.0;
        }
        true
    }

    /// Constructs the station building centred at `sc` on `side`, with its near wall at `y_in` and forecourt beyond.
    fn building_at(&self, side: f64, sc: f64, y_in: f64, faces: f64, size: &StationBuildingSize) -> StationBuilding {
        let half_b = size.length_m / 2.0;
        let y_mid = y_in + size.depth_m;
        let y_out = y_mid + size.forecourt_depth_m;
        let ring: Vec<Pt> = vec![
            self.to_world(sc - half_b, side * y_in),
            self.to_world(sc + half_b, side * y_in),
            self.to_world(sc + half_b, side * y_mid),
            self.to_world(sc - half_b, side * y_mid),
        ];
        let forecourt: Vec<Pt> = vec![
            self.to_world(sc - half_b, side * y_mid),
            self.to_world(sc + half_b, side * y_mid),
            self.to_world(sc + half_b, side * y_out),
            self.to_world(sc - half_b, side * y_out),
        ];
        StationBuilding {
            center: self.to_world(sc, side * (y_in + size.depth_m / 2.0)),
            // Local +y (rotate (0,1) by angle) must equal side·l: angle = axis on +y, axis + π otherwise.
            angle_rad: if side > 0.0 { self.axis_rad } else { self.axis_rad + std::f64::consts::PI },
            length_m: size.length_m,
            depth_m: size.depth_m,
            forecourt_depth_m: size.forecourt_depth_m,
            faces,
            ring,
            forecourt,
            approach: self.to_world(sc, side * (y_out + 8.0)),
        }
    }

    /// Places the building on the town side, else the far side: the first site along the platforms that fits.
    fn place_building(&mut self, yard_road_grid: &SegmentClearanceGrid, faces: f64, size: &StationBuildingSize) {
        let half_b = size.length_m / 2.0;
        for side in [self.town_side, self.far_side] {
            // Not across exchange roads laid alongside the platforms (passengers would cross them).
            if let Some(ex) = self.goods_choice.exchange_choice {
                if !ex.outward && side == ex.yard.side {
                    continue;
                }
            }
            for extra_y in [0.0, 8.0, 18.0, 30.0] {
                for k in [0.0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1.0, -1.0] {
                    let sc = k * self.len_l;
                    let mut extent = 0.0;
                    for r in &self.ground.rects {
                        if r[1] < sc - half_b || r[0] > sc + half_b {
                            continue;
                        }
                        extent = [extent, r[2] * side, r[3] * side].iter().copied().fold(f64::NEG_INFINITY, f64::max);
                    }
                    let y_in = extent + 3.0 + extra_y;
                    let y_mid = y_in + size.depth_m;
                    let y_out = y_mid + size.forecourt_depth_m;
                    if !self.building_fits(yard_road_grid, sc - half_b, sc + half_b, side * y_in, side * y_out) {
                        continue;
                    }
                    self.features.building = Some(self.building_at(side, sc, y_in, faces, size));
                    return;
                }
            }
        }
    }

    /// Unique station ends where engines turn back, in insertion order.
    fn turn_ends(&self) -> Vec<StationEnd> {
        let mut turn_ends: Vec<StationEnd> = Vec::new();
        for c in &self.calls {
            if c.trains_per_day > 0.0 && !c.ends.is_empty() && (self.terminus || c.ends.len() == 1) {
                let e = if self.terminus { StationEnd::A } else { c.ends[0] };
                if !turn_ends.contains(&e) {
                    turn_ends.push(e);
                }
            }
        }
        turn_ends
    }

    /// Stage 6: records track and platform footprints, places the station building and turntable, and records `building_side`.
    pub(super) fn place_building_and_turntable(&mut self) {
        let input = self.input;
        let params = self.params;
        let n_turn = self.n_turn;
        self.add_track_footprints();
        self.add_platform_footprints();
        // Station building and forecourt (plan rule 12).
        let faces = platform_faces(&self.plan, self.terminus);
        let size = station_building_size(faces, self.len_l, &params, input.tier.unwrap_or(input.settlement.administrative_tier));
        self.features.building = None;
        let yard_road_grid = self.yard_road_grid();
        self.place_building(&yard_road_grid, faces, &size);
        if let Some(b) = self.features.building.as_ref() {
            let (ring, forecourt) = (b.ring.clone(), b.forecourt.clone());
            self.add_ring_footprint(&ring, SegPart::Core, SegStreet::Block);
            self.add_ring_footprint(&forecourt, SegPart::Core, SegStreet::Block);
        }
        // Engine turntable (plan rule 14).
        self.features.turntable = None;
        self.features.turntable_fallback = None;
        let turn_ends = self.turn_ends();
        if !turn_ends.is_empty() && !input.plain {
            self.lay_turntable(&turn_ends, &yard_road_grid, n_turn);
        }
        // Building side guides passenger track tie-breaking during service assignment.
        self.features.building_side = match self.features.building.as_ref() {
            Some(b) => {
                if (b.center[0] - self.hub[0]) * self.l[0] + (b.center[1] - self.hub[1]) * self.l[1] >= 0.0 {
                    1.0
                } else {
                    -1.0
                }
            }
            None => self.town_side,
        };
        self.tracks_before_assign = self.tracks_out.len();
    }
}
