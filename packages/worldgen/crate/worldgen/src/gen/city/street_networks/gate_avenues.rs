//! Regional highway gate avenues connecting external road entries into the urban arterial network.

use super::street_line_emitter::LineLimits;
use super::connect_point_to_main_road_network::ConnectOptions;
use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::GatePoint;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{segment_intersection, Pt};
use crate::gen::city::site_context::get_world_water_index::RoadGateEntry;
use crate::gen::city::site_context::CitySiteContext;

impl StreetNetworkState {
    /// A gate on an orthogonal rectangular grid: onto the outer perimeter boulevard, else an orthogonal
    /// L-dogleg to the nearest cardinal axis (never a diagonal chord across the courtyard blocks).
    fn add_gate_avenue_on_grid(&mut self, ctx: &CitySiteContext, gate: &RoadGateEntry, outer_overlap_pt: Pt, w: f64) {
        let (cx, cy) = (self.cx, self.cy);
        let dx = gate.pos[0] - cx;
        let dy = gate.pos[1] - cy;
        let lx = dx * self.cos_a + dy * self.sin_a;
        let ly = -dx * self.sin_a + dy * self.cos_a;
        let clamped_x = lx.clamp(-self.rect_half_w, self.rect_half_w);
        let clamped_y = ly.clamp(-self.rect_half_h, self.rect_half_h);
        // Project onto nearest edge of the outer rectangular perimeter boulevard
        let d_x = (self.rect_half_w - clamped_x.abs()).abs();
        let d_y = (self.rect_half_h - clamped_y.abs()).abs();
        let perim_pt = if lx.abs() > self.rect_half_w || ly.abs() > self.rect_half_h {
            self.rot_pt(clamped_x, clamped_y)
        } else if d_x <= d_y {
            self.rot_pt(if lx >= 0.0 { self.rect_half_w } else { -self.rect_half_w }, ly)
        } else {
            self.rot_pt(lx, if ly >= 0.0 { self.rect_half_h } else { -self.rect_half_h })
        };
        if !Self::segment_crosses_ocean_or_lake(ctx, gate.pos, perim_pt)
            && ctx.is_dry(perim_pt[0], perim_pt[1], 0.5)
        {
            let mut pts = vec![outer_overlap_pt, gate.pos];
            if crate::math::len2(perim_pt[0] - gate.pos[0], perim_pt[1] - gate.pos[1]) > 4.0 {
                pts.push(perim_pt);
            }
            self.add_line(ctx, CityStreetTier::Arterial, pts, w, LineLimits {
                check_dry: true, clip_to_city: false, allow_station: true,
            });
        } else {
            // Fallback orthogonal L-dogleg to nearest cardinal axis (never diagonal!)
            let elbow = if lx.abs() >= ly.abs() { self.rot_pt(lx, 0.0) } else { self.rot_pt(0.0, ly) };
            let pts = if ctx.is_dry(elbow[0], elbow[1], 1.0)
                && !Self::segment_crosses_ocean_or_lake(ctx, gate.pos, elbow)
            {
                vec![outer_overlap_pt, gate.pos, elbow]
            } else {
                vec![outer_overlap_pt, gate.pos]
            };
            self.add_line(ctx, CityStreetTier::Arterial, pts, w, LineLimits {
                check_dry: true, clip_to_city: false, allow_station: true,
            });
        }
    }

    /// Casts inward along the gate ray toward the centre: the first real emitted arterial/causeway it meets.
    fn first_arterial_on_gate_ray(&mut self, gate_pos: Pt) -> Option<(Pt, f64)> {
        let (cx, cy) = (self.cx, self.cy);
        let comps = self.compute_main_road_components();
        let inward_end: Pt = [cx, cy];
        let mut best_ray_hit: Option<(Pt, f64)> = None;
        for &li in &comps.primary_component {
            let line = &self.raw_lines[li];
            if line.tier != CityStreetTier::Arterial && line.tier != CityStreetTier::Causeway {
                continue;
            }
            for pi in 0..line.pts.len().saturating_sub(1) {
                let a = line.pts[pi];
                let b = line.pts[pi + 1];
                let Some(hit) = segment_intersection(gate_pos, inward_end, a, b)
                else {
                    continue;
                };
                if hit.t >= 0.0 && hit.t <= 1.0 && best_ray_hit.is_none_or(|(_, t)| hit.t < t) {
                    best_ray_hit = Some(([hit.x, hit.y], hit.t));
                }
            }
        }
        best_ray_hit
    }

    /// 5. A real regional highway gate avenue.
    pub(super) fn add_gate_avenue(&mut self, ctx: &CitySiteContext, gate: &RoadGateEntry) {
        let profile = self.profile;
        let ux = f64::cos(gate.angle_rad);
        let uy = f64::sin(gate.angle_rad);
        // Overlap outward across the urban hull handoff boundary while staying dry for a 0.0 px seamless handoff
        let mut overlap_m = 28.0;
        while overlap_m > 4.0 && !ctx.is_dry(gate.pos[0] + ux * overlap_m, gate.pos[1] + uy * overlap_m, 1.0) {
            overlap_m -= 6.0;
        }
        let outer_overlap_pt: Pt = [gate.pos[0] + ux * overlap_m, gate.pos[1] + uy * overlap_m];
        let w = f64::max(profile.arterial_width_m, gate.width_m);

        // For orthogonal rectangular East Asian / CardinalWard grids, route oblique gates onto
        // the outer perimeter boulevard (or along an orthogonal L-dogleg), NEVER slashing a
        // diagonal highway chord across interior courtyard blocks!
        if self.is_rect_grid {
            self.add_gate_avenue_on_grid(ctx, gate, outer_overlap_pt, w);
            self.gate_points.push(GatePoint { pos: gate.pos, angle_rad: gate.angle_rad });
            return;
        }

        // Cast inward along the gate ray toward `center` to find the first real emitted arterial/causeway.
        let best_ray_hit = self.first_arterial_on_gate_ray(gate.pos);

        match best_ray_hit {
            Some((pt, _)) if !Self::segment_crosses_ocean_or_lake(ctx, gate.pos, pt) => {
                // Terminate EXACTLY on the receiving ring/arterial centerline
                self.add_line(ctx, CityStreetTier::Arterial, vec![outer_overlap_pt, gate.pos, pt], w, LineLimits {
                    check_dry: true, clip_to_city: false, allow_station: true,
                });
            }
            _ => {
                // No direct inward ray intersection: join nearest main arterial
                self.connect_point_to_main_road_network(
                    ctx,
                    gate.pos,
                    CityStreetTier::Arterial,
                    w,
                    ConnectOptions {
                        allow_station: Some(true),
                        edge_offset_m: Some(0.0),
                        skip_dist_m: Some(0.0),
                        prepend_pts: Some(vec![outer_overlap_pt]),
                    },
                );
            }
        }
        self.gate_points.push(GatePoint { pos: gate.pos, angle_rad: gate.angle_rad });
    }
}
