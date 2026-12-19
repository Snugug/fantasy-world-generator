//! Where each incoming road is handed over to the streets: its gate on the hand-off circle, or
//! the outermost dry point of the road itself (the road loop of push-gate-entry.ts).

use super::build_city_site_context_args::SiteBuild;
use super::get_world_water_index::{LocalRoadCorridor, RoadGateEntry};
use crate::gen::city::geom_helpers::Pt;

impl SiteBuild<'_> {
    /// Exact circle-crossing gate entries right at the city wall / outer ring
    pub(super) fn place_road_gates(&mut self) {
        let center = self.q.center;
        let road_hand_off_radius_m = self.road_hand_off_radius_m;
        self.road_gate_entries = Vec::new();
        let roads = std::mem::take(&mut self.incoming_roads);
        for road in &roads {
            // 1. Prefer the exact crossing with `road_hand_off_radius_m` when it lands on dry allowed
            //    ground inside `dry_envelope` (normal inland & twin-bank settlements).
            let mut found_dry_on_road = self.push_hand_off_circle_gates(road);
            // 2. Coastal / meander-loop / single-bank cities: the circular disk crosses water or the
            //    forbidden bank, so walk along the ACTUAL incoming highway centerline to find the
            //    outermost point where it enters the city's dry allowed bank inside `dry_envelope`!
            if !found_dry_on_road {
                if let Some((_, pos, ang)) = self.outermost_dry_point_on_road(road) {
                    found_dry_on_road = true;
                    self.push_road_gate(road, pos, ang);
                }
            }
            if !found_dry_on_road {
                let gx = center[0] + f64::cos(road.entry_angle_rad) * road_hand_off_radius_m;
                let gy = center[1] + f64::sin(road.entry_angle_rad) * road_hand_off_radius_m;
                self.push_road_gate(road, [gx, gy], road.entry_angle_rad);
            }
        }
        self.incoming_roads = roads;
    }

    /// Offers a gate for `road` at `pos`, heading out along `angle_rad`.
    fn push_road_gate(&mut self, road: &LocalRoadCorridor, pos: Pt, angle_rad: f64) {
        self.push_gate_entry(RoadGateEntry {
            route_id: road.route_id,
            pos,
            angle_rad,
            width_m: road.width_m,
            surface: road.surface,
        });
    }

    /// Whether a point is out of the water, on an allowed bank and inside the dry envelope.
    fn is_dry_gate_ground(&self, x: f64, y: f64) -> bool {
        !self.q.is_in_water(x, y, 4.0)
            && self.q.is_on_allowed_bank(x, y)
            && self.is_inside_dry(x, y)
    }

    /// Offers a gate wherever the road crosses the hand-off circle on dry gate ground. Returns
    /// whether it found any such crossing.
    fn push_hand_off_circle_gates(&mut self, road: &LocalRoadCorridor) -> bool {
        let center = self.q.center;
        let road_hand_off_radius_m = self.road_hand_off_radius_m;
        let mut found_dry_on_road = false;
        for w in road.pts.windows(2) {
            let a = w[0];
            let b = w[1];
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            let aa = dx * dx + dy * dy;
            if aa < 1e-8 {
                continue;
            }
            let ax = a[0] - center[0];
            let ay = a[1] - center[1];
            let bb = 2.0 * (ax * dx + ay * dy);
            let cc = ax * ax + ay * ay - road_hand_off_radius_m * road_hand_off_radius_m;
            let disc = bb * bb - 4.0 * aa * cc;
            if disc < 0.0 {
                continue;
            }
            let sqrt_d = disc.sqrt();
            for t in [(-bb - sqrt_d) / (2.0 * aa), (-bb + sqrt_d) / (2.0 * aa)] {
                if t >= -1e-6 && t <= 1.0 + 1e-6 {
                    let tc = f64::max(0.0, f64::min(1.0, t));
                    let gx = a[0] + tc * dx;
                    let gy = a[1] + tc * dy;
                    if self.is_dry_gate_ground(gx, gy) {
                        found_dry_on_road = true;
                        let out_ang = if dx * (gx - center[0]) + dy * (gy - center[1]) >= 0.0 {
                            f64::atan2(dy, dx)
                        } else {
                            f64::atan2(-dy, -dx)
                        };
                        self.push_road_gate(road, [gx, gy], out_ang);
                    }
                }
            }
        }
        found_dry_on_road
    }

    /// The point of the road farthest from the centre (within the gate reach) that stands on dry
    /// gate ground, as (distance, point, outward bearing along the road).
    fn outermost_dry_point_on_road(&self, road: &LocalRoadCorridor) -> Option<(f64, Pt, f64)> {
        let center = self.q.center;
        let max_gate_r = f64::max(self.road_hand_off_radius_m * 1.12, self.base_radius_m * 0.96);
            let mut best_pt: Option<(f64, [f64; 2], f64)> = None;
            for w in road.pts.windows(2) {
                let a = w[0];
                let b = w[1];
                let seg_len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
                let steps = ((seg_len / 16.0).ceil() as usize).clamp(1, 48);
                for s in 0..=steps {
                    let t = s as f64 / steps as f64;
                    let px = a[0] + (b[0] - a[0]) * t;
                    let py = a[1] + (b[1] - a[1]) * t;
                    let dc = crate::math::len2(px - center[0], py - center[1]);
                    if dc > max_gate_r {
                        continue;
                    }
                if self.is_dry_gate_ground(px, py) {
                        // Outward direction along the highway segment away from `center`.
                        let out_ang = if (b[0] - a[0]) * (px - center[0]) + (b[1] - a[1]) * (py - center[1]) >= 0.0 {
                            f64::atan2(b[1] - a[1], b[0] - a[0])
                        } else {
                            f64::atan2(a[1] - b[1], a[0] - b[0])
                        };
                        if best_pt.is_none_or(|(bd, _, _)| dc > bd) {
                            best_pt = Some((dc, [px, py], out_ang));
                        }
                    }
                }
            }
        best_pt
    }
}
