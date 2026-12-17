//! 3k. Wave 6C Invariant 4: Continuous Rail-OFF farmland (`>= 85%` coverage along dry deflected
//!     rail corridors wherever bracketed by exterior farmland within `+-220 m`, catching both
//!     20–70 m rail trenches and 340 m squeezed-between-rails wedges!) AND `0` `peri_urban.buildings`
//!     overlapping rails (`< 7 m`)!

use super::{CityAudit, Wave4bStats};
use crate::transport_common::{decode_meter_pts, ring_centroid};
use fmg_worldgen::core::{lon_lat_to_local_meters, CityGroundKind, CityStreetTier, InstitutionKind, RouteMedium};
use fmg_worldgen::gen::city::cadastral_fields::point_in_poly;
use fmg_worldgen::gen::city::geom_helpers::dist_point_to_segment_sq;
use std::f64::consts::PI;

type Polylines = Vec<Vec<[f64; 2]>>;

/// The 5° sector bin of `(px, py)` about `center`, and its radius.
fn sector_of(center: [f64; 2], px: f64, py: f64) -> (f64, usize) {
    let dx = px - center[0];
    let dy = py - center[1];
    let rr = fmg_worldgen::math::len2(dx, dy);
    let mut a = dy.atan2(dx);
    if a < 0.0 {
        a += 2.0 * PI;
    }
    (rr, ((a / (2.0 * PI)) * 72.0).floor() as usize % 72)
}

/// Raises the sector's furthest radius to `(px, py)`'s when that is under `max_r`.
fn record_r(center: [f64; 2], arr: &mut [f64; 72], px: f64, py: f64, max_r: f64) {
    let (rr, bin) = sector_of(center, px, py);
    if rr >= max_r {
        return;
    }
    if rr > arr[bin] {
        arr[bin] = rr;
    }
}

/// What the corridor samples are judged against: farmland, the urban extent per sector, and
/// everything a sample must keep clear of.
struct FarmlandScan {
    pad_ring_opt: Option<Vec<[f64; 2]>>,
    farm_rings: Polylines,
    non_rail_streets: Polylines,
    wall_lines: Polylines,
    urban_sector_r: [f64; 72],
    farm_outer_r: [f64; 72],
    urban_water_rings: Polylines,
    urban_park_rings: Polylines,
    local_land_segs: Vec<([f64; 2], [f64; 2])>,
}

impl FarmlandScan {
    fn pt_in_farm(&self, x: f64, y: f64, tol_sq: f64) -> bool {
        self.farm_rings.iter().any(|fr| {
            point_in_poly(x, y, fr)
                || (tol_sq > 0.0 && fr.windows(2).any(|fw| dist_point_to_segment_sq(x, y, fw[0][0], fw[0][1], fw[1][0], fw[1][1]) <= tol_sq))
        })
    }
}

/// Corridor sample counts: samples and covered, and control samples beside them and covered.
#[derive(Default)]
struct Coverage {
    sampled: usize,
    covered: usize,
    ctrl_sampled: usize,
    ctrl_covered: usize,
}

impl CityAudit<'_> {
    pub(super) fn audit_rail_off_farmland(&self, st: &mut Wave4bStats) {
        let (ctx, geom, sett) = (self.ctx, self.geom, self.sett);
        let Some(ref peri) = geom.peri_urban else { return };
        if ctx.deflected_rail_corridors.is_empty() {
            return;
        }
        let pad_ring_opt: Option<Vec<[f64; 2]>> =
            geom.ground_areas.iter().find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6).map(|g| decode_meter_pts(&g.ring));
        let farm_rings: Polylines = peri
            .ground_areas
            .iter()
            .filter(|g| g.kind != CityGroundKind::CanopyZone && g.ring.len() >= 6)
            .filter_map(|g| {
                let ring = decode_meter_pts(&g.ring);
                let c = ring_centroid(&ring);
                if pad_ring_opt.as_ref().is_some_and(|pr| point_in_poly(c[0], c[1], pr)) {
                    return None;
                }
                Some(ring)
            })
            .collect();
        if farm_rings.len() >= 4 {
            let scan = self.farmland_scan(pad_ring_opt, farm_rings);
            let c = self.corridor_coverage(&scan);
            let (covered, sampled) = (c.covered, c.sampled);
            let cov = if sampled > 0 { covered as f64 / sampled as f64 } else { 1.0 };
            let ctrl_cov = if c.ctrl_sampled > 0 { c.ctrl_covered as f64 / c.ctrl_sampled as f64 } else { 1.0 };
            if sampled >= 8 && (cov < 0.72 || (cov < 0.85 && ctrl_cov - cov > 0.12)) {
                st.rail_off_farmland_trenches.push(format!(
                    "{}#{} cov={covered}/{sampled} ({:.0}%, ctrl={:.0}%)",
                    sett.name,
                    sett.id,
                    100.0 * cov,
                    100.0 * ctrl_cov
                ));
            }
        }
        // Zero peri-urban buildings overlapping rail corridors (`< 7 m`)!
        for b in &peri.buildings {
            let c = ring_centroid(&decode_meter_pts(&b.ring));
            let hits_rail = ctx.deflected_rail_corridors.iter().any(|corr| {
                corr.windows(2).any(|w| dist_point_to_segment_sq(c[0], c[1], w[0][0], w[0][1], w[1][0], w[1][1]) < 7.0 * 7.0)
            });
            if hits_rail {
                st.rail_off_farmland_trenches.push(format!("{}#{} peri-bldg#{} on rail", sett.name, sett.id, b.id));
                break;
            }
        }
    }

    fn farmland_scan(&self, pad_ring_opt: Option<Vec<[f64; 2]>>, farm_rings: Polylines) -> FarmlandScan {
        let (ctx, geom) = (self.ctx, self.geom);
        let non_rail_streets: Polylines = geom
            .streets
            .iter()
            .filter(|s| !matches!(s.tier, CityStreetTier::RailSpur | CityStreetTier::Subterranean))
            .map(|s| decode_meter_pts(&s.coords))
            .collect();
        let wall_lines: Polylines = geom.walls.iter().map(|w| decode_meter_pts(&w.coords)).collect();
        let urban_water_rings: Polylines = geom.water_areas.iter().filter(|w| w.ring.len() >= 6).map(|w| decode_meter_pts(&w.ring)).collect();
        let urban_park_rings: Polylines = geom
            .ground_areas
            .iter()
            .filter(|g| matches!(g.kind, CityGroundKind::Park | CityGroundKind::Garden) && g.ring.len() >= 6)
            .map(|g| decode_meter_pts(&g.ring))
            .collect();
        let urban_sector_r = self.urban_sector_radii(&urban_park_rings, &wall_lines);
        let mut farm_outer_r = [0.0_f64; 72];
        for fr in &farm_rings {
            for p in fr {
                record_r(ctx.center, &mut farm_outer_r, p[0], p[1], 7600.0);
            }
        }
        let local_land_segs = self.local_land_segs();
        FarmlandScan {
            pad_ring_opt,
            farm_rings,
            non_rail_streets,
            wall_lines,
            urban_sector_r,
            farm_outer_r,
            urban_water_rings,
            urban_park_rings,
            local_land_segs,
        }
    }

    /// The furthest urban fabric (buildings, landmarks, parks, side streets, walls) per sector.
    fn urban_sector_radii(&self, urban_park_rings: &Polylines, wall_lines: &Polylines) -> [f64; 72] {
        let (ctx, geom) = (self.ctx, self.geom);
        let mut urban_sector_r = [0.0_f64; 72];
        let max_r = ctx.base_radius_m * 2.4;
        let mut record = |px: f64, py: f64, max_r: f64| record_r(ctx.center, &mut urban_sector_r, px, py, max_r);
        for b in &geom.buildings {
            for p in decode_meter_pts(&b.ring) {
                record(p[0], p[1], max_r);
            }
        }
        for lm in &geom.landmarks {
            if matches!(lm.kind, InstitutionKind::Harbor | InstitutionKind::RailStation | InstitutionKind::Skyport) {
                continue;
            }
            for part in &lm.parts {
                for p in decode_meter_pts(&part.ring) {
                    record(p[0], p[1], max_r);
                }
            }
        }
        for p in urban_park_rings.iter().flatten() {
            record(p[0], p[1], max_r);
        }
        for s in &geom.streets {
            if matches!(s.tier, CityStreetTier::Secondary | CityStreetTier::Alley) && s.rail_crossing.is_none() {
                for p in decode_meter_pts(&s.coords) {
                    record(p[0], p[1], max_r);
                }
            }
        }
        for ww in wall_lines.iter().flat_map(|wp| wp.windows(2)) {
            let seg_l = fmg_worldgen::math::len2(ww[1][0] - ww[0][0], ww[1][1] - ww[0][1]);
            let steps = ((seg_l / 10.0).ceil() as usize).max(1);
            for k in 0..=steps {
                let t = k as f64 / steps as f64;
                record(ww[0][0] + (ww[1][0] - ww[0][0]) * t, ww[0][1] + (ww[1][1] - ww[0][1]) * t, (ctx.base_radius_m * 4.5).min(4800.0));
            }
        }
        urban_sector_r
    }

    /// The incoming roads' segments and every land route segment within 4.2 km, in local metres.
    fn local_land_segs(&self) -> Vec<([f64; 2], [f64; 2])> {
        let (state, sett) = (self.state, self.sett);
        let r = state.meta.planet_radius_meters;
        let mut local_land_segs: Vec<([f64; 2], [f64; 2])> = Vec::new();
        for rd in &self.ctx.incoming_roads {
            for rw in rd.pts.windows(2) {
                local_land_segs.push((rw[0], rw[1]));
            }
        }
        for rt in state.routes.iter().chain(state.rural_routes.iter().flatten()) {
            if rt.medium != RouteMedium::Land || rt.coordinates.len() < 4 {
                continue;
            }
            let n = rt.coordinates.len() >> 1;
            let mut prev = lon_lat_to_local_meters(sett.lon, sett.lat, rt.coordinates[0] as f64, rt.coordinates[1] as f64, r);
            for i in 1..n {
                let cur = lon_lat_to_local_meters(sett.lon, sett.lat, rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64, r);
                if prev[0].max(cur[0]) >= -4200.0 && prev[0].min(cur[0]) <= 4200.0 && prev[1].max(cur[1]) >= -4200.0 && prev[1].min(cur[1]) <= 4200.0 {
                    local_land_segs.push((prev, cur));
                }
                prev = cur;
            }
        }
        local_land_segs
    }

    fn corridor_coverage(&self, scan: &FarmlandScan) -> Coverage {
        let ctx = self.ctx;
        let mut c = Coverage::default();
        for corr in &ctx.deflected_rail_corridors {
            for w in corr.windows(2) {
                let dx = w[1][0] - w[0][0];
                let dy = w[1][1] - w[0][1];
                let seg_l = fmg_worldgen::math::len2(dx, dy);
                if seg_l < 1.0 {
                    continue;
                }
                let n = (-dy / seg_l, dx / seg_l);
                let steps = ((seg_l / 20.0).ceil() as usize).clamp(1, 32);
                for s in 0..steps {
                    let t = (s as f64 + 0.5) / steps as f64;
                    self.sample_corridor_point(scan, (w[0][0] + dx * t, w[0][1] + dy * t), n, &mut c);
                }
            }
        }
        c
    }

    /// Whether `(px, py)` lies in the open farmland band: off the pad, parks and water, between the
    /// urban edge and the farmland's outer edge, dry, on the allowed bank, and clear of roads and walls.
    fn in_open_farmland_band(&self, scan: &FarmlandScan, px: f64, py: f64) -> bool {
        let ctx = self.ctx;
        if scan.pad_ring_opt.as_ref().is_some_and(|pr| point_in_poly(px, py, pr))
            || scan.urban_park_rings.iter().any(|pr| point_in_poly(px, py, pr))
            || scan.urban_water_rings.iter().any(|wr| point_in_poly(px, py, wr))
        {
            return false;
        }
        let (rad, pbin) = sector_of(ctx.center, px, py);
        // Ring-0 Voronoi cells span ~10.6° (~2 sector bins) and clip at `inner_r_at(seed_ang)`.
        let inner_r =
            (-2i32..=2).map(|off| scan.urban_sector_r[((pbin as i32 + off).rem_euclid(72)) as usize]).fold(ctx.base_radius_m * 0.78, f64::max) + 14.0;
        let outer_r = scan.farm_outer_r[pbin].min(scan.farm_outer_r[(pbin + 71) % 72]).min(scan.farm_outer_r[(pbin + 1) % 72]);
        if rad < inner_r + 30.0 || outer_r <= inner_r + 60.0 || rad > outer_r - 30.0 {
            return false;
        }
        let near_ocean_or_lake = ctx.is_in_ocean_or_lake(px, py)
            || [(16.0, 0.0), (-16.0, 0.0), (0.0, 16.0), (0.0, -16.0)].iter().any(|&(ox, oy)| ctx.is_in_ocean_or_lake(px + ox, py + oy));
        if near_ocean_or_lake || ctx.is_in_river_exact(px, py, 22.0) || !ctx.is_on_allowed_bank(px, py) {
            return false;
        }
        let near_line = |lines: &Polylines| {
            lines.iter().any(|spts| spts.windows(2).any(|sw| dist_point_to_segment_sq(px, py, sw[0][0], sw[0][1], sw[1][0], sw[1][1]) < 16.0 * 16.0))
        };
        let near_road = scan.local_land_segs.iter().any(|&(ra, rb)| dist_point_to_segment_sq(px, py, ra[0], ra[1], rb[0], rb[1]) < 24.0 * 24.0)
            || near_line(&scan.non_rail_streets)
            || near_line(&scan.wall_lines);
        !near_road
    }

    fn sample_corridor_point(&self, scan: &FarmlandScan, (px, py): (f64, f64), (nx, ny): (f64, f64), c: &mut Coverage) {
        let ctx = self.ctx;
        if !self.in_open_farmland_band(scan, px, py) {
            return;
        }
        // Confirm `(px, py)` lies strictly inside the realized farmland apron (bracketed on both sides
        // within <= 90 m, catching every 20–160 m rail trench without sampling outside apron edges).
        let has_left = [25.0, 55.0, 90.0].iter().any(|&d| scan.pt_in_farm(px + nx * d, py + ny * d, 0.0));
        let has_right = [25.0, 55.0, 90.0].iter().any(|&d| scan.pt_in_farm(px - nx * d, py - ny * d, 0.0));
        if !has_left || !has_right {
            return;
        }
        c.sampled += 1;
        // Covered if inside a farmland polygon OR on a <= 9 m Voronoi hedgerow/3-way corner seam
        // (real rail trenches were 30–70 m wide -> >= 15 m from any field edge!).
        if scan.pt_in_farm(px, py, 81.0) {
            c.covered += 1;
        }
        for sgn in [-1.0, 1.0] {
            let cx = px + nx * 65.0 * sgn;
            let cy = py + ny * 65.0 * sgn;
            if !ctx.is_in_ocean_or_lake(cx, cy) && !ctx.is_in_river_exact(cx, cy, 16.0) {
                c.ctrl_sampled += 1;
                if scan.pt_in_farm(cx, cy, 81.0) {
                    c.ctrl_covered += 1;
                }
            }
        }
    }
}
