//! Port of packages/generator/src/city/station-layout/add-seg.ts.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_layout::{StationEnd, StationGoodsLayout, StationTrackRole, TRACK_HALF_WIDTH_M};
use crate::core::{platform_faces, station_building_size};
use crate::gen::city::geom_helpers::Pt;

/// `addSeg`'s `part`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SegPart {
    Core,
    Depot,
    Branch,
}

/// `addSeg`'s `street`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SegStreet {
    Track,
    Bridge,
    Block,
}

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// `addSeg(a, b, r, part, street)`.
    pub fn add_seg(&mut self, a: Pt, b: Pt, r: f64, part: SegPart, street: SegStreet) {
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

    /// `addRingFootprint(ring, part, street)`: a rectangle as its long centre line with half its short side.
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

    /// Every track's segments as footprint: the station's core, its depot's, or the open branch's.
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
                // A bridge's ends are points of the track (planDepot), so a bridged segment is one of its spans.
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

    /// The platforms' and the goods shed's rectangles as footprint.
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

    /// `turnEnds` (a Set, in insertion order): the ends engines turn back at.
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

    /// Part of `layoutStationOnce`: `addSeg`, `exchangeSegs`, `addRingFootprint`, `faces`, `size`, `building` and what goes with them.
    pub fn add_seg_part(&mut self) {
        let input = self.input;
        let params = self.params;
        let n_turn = self.n_turn;
        self.add_track_footprints();
        self.add_platform_footprints();
        // ---- The station building and forecourt (plan rule 12).
        let faces = platform_faces(&self.plan, self.terminus);
        let size = station_building_size(faces, self.len_l, &params, input.tier.unwrap_or(input.settlement.administrative_tier));
        self.features.building = None;
        // The goods yard's cart roads (6 m, and a footway) are kept off too.
        let yard_road_grid = self.yard_road_grid();
        self.place_building(&yard_road_grid, faces, &size);
        if let Some(b) = self.features.building.as_ref() {
            let (ring, forecourt) = (b.ring.clone(), b.forecourt.clone());
            self.add_ring_footprint(&ring, SegPart::Core, SegStreet::Block);
            self.add_ring_footprint(&forecourt, SegPart::Core, SegStreet::Block);
        }
        // ---- Engine turntable (rule 14 of core rail-stations.ts).
        self.features.turntable = None;
        self.features.turntable_fallback = None;
        let turn_ends = self.turn_ends();
        if !turn_ends.is_empty() && !input.plain {
            self.lay_turntable(&turn_ends, &yard_road_grid, n_turn);
        }
        // ---- Which track each service uses, and its way through the station on it.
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
