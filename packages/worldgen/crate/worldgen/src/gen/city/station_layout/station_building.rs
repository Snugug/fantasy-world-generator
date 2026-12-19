//! The station building and forecourt of add-seg.ts (plan rule 12): where they fit beside the platforms.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_layout::StationBuilding;
use crate::core::StationBuildingSize;
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// The goods yard's cart roads (6 m, and a footway) as ground the building keeps off.
    pub(super) fn yard_road_grid(&self) -> SegmentClearanceGrid {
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

    /// Whether a rectangle (station coordinates) is dry and off the station's footprint and the yard's cart roads.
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

    /// The building centred at `sc` on `side`, its near wall `y_in` from the axis, with its forecourt beyond.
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

    /// Places the building on the town side, else the far side: the first place along the platforms and out from them that fits.
    pub(super) fn place_building(&mut self, yard_road_grid: &SegmentClearanceGrid, faces: f64, size: &StationBuildingSize) {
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
}
