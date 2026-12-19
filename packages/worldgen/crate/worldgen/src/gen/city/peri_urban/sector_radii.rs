//! Angular sector measurement of realized urban footprint (buildings, landmarks, streets, walls)
//! and dry coastal/bank reach for peri-urban farmland apron seeding.

use super::build_peri_urban_belt_args::{PeriUrbanBelt, SECTORS};
use super::split_poly_across_segments::CorridorSeg;
use crate::core::{dequantize_city_meters, CityStreetTier, InstitutionKind};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::on_station_footprint;
use std::f64::consts::PI;

pub(crate) fn record_radial_point(center: Pt, x: f64, y: f64, target: &mut [f64; SECTORS], max_r: f64) {
    let dx = x - center[0];
    let dy = y - center[1];
    let r = crate::math::len2(dx, dy);
    if r >= max_r {
        return;
    }
    let mut a = f64::atan2(dy, dx);
    if a < 0.0 {
        a += PI * 2.0;
    }
    let idx = ((a / (PI * 2.0)) * SECTORS as f64).floor() as usize % SECTORS;
    if r > target[idx] {
        target[idx] = r;
    }
}

pub(crate) fn scan_ring_into(center: Pt, buf: &[i16], target: &mut [f64; SECTORS], max_r: f64, densify: bool) {
    let n_pts = buf.len() >> 1;
    for i in 0..n_pts {
        let ax = dequantize_city_meters(buf[i * 2] as f64);
        let ay = dequantize_city_meters(buf[i * 2 + 1] as f64);
        record_radial_point(center, ax, ay, target, max_r);
        if densify && i + 1 < n_pts {
            let bx = dequantize_city_meters(buf[(i + 1) * 2] as f64);
            let by = dequantize_city_meters(buf[(i + 1) * 2 + 1] as f64);
            let seg_len = crate::math::len2(bx - ax, by - ay);
            let steps = f64::max(1.0, (seg_len / 10.0).ceil());
            let mut s = 1.0;
            while s < steps {
                let t = s / steps;
                record_radial_point(center, ax + (bx - ax) * t, ay + (by - ay) * t, target, max_r);
                s += 1.0;
            }
        }
    }
}

impl PeriUrbanBelt<'_, '_> {
    /// Farthest reach per sector of buildings, landmarks and minor streets, off the station footprint.
    fn built_sector_radii(&self, max_built_r: f64) -> [f64; SECTORS] {
        let ctx = self.ctx;
        let center = self.center;
        let mut built_sector_r = [0.0; SECTORS];
        for b in self.buildings {
            // Skip rail goods sheds on the station footprint so they never expand `smooth_inner_r`
            // and carve a blank notch out of underlying Rail-OFF farmland.
            if ctx.station.is_some() && b.ring.len() >= 2 {
                let bx = dequantize_city_meters(b.ring[0] as f64);
                let by = dequantize_city_meters(b.ring[1] as f64);
                if on_station_footprint(ctx.station.as_ref(), bx, by, 14.0, false) {
                    continue;
                }
            }
            scan_ring_into(center, &b.ring, &mut built_sector_r, max_built_r, false);
        }
        for lm in self.landmarks {
            if matches!(lm.kind, InstitutionKind::Harbor | InstitutionKind::RailStation | InstitutionKind::Skyport) {
                continue;
            }
            for p in &lm.parts {
                scan_ring_into(center, &p.ring, &mut built_sector_r, max_built_r, false);
            }
        }
        for st in &self.streets.raw_lines {
            if st.rail_crossing.is_some() {
                continue;
            }
            if matches!(st.tier, CityStreetTier::Secondary | CityStreetTier::Alley) {
                for &pt in &st.pts {
                    if on_station_footprint(ctx.station.as_ref(), pt[0], pt[1], 14.0, false) {
                        continue;
                    }
                    record_radial_point(center, pt[0], pt[1], &mut built_sector_r, max_built_r);
                }
            }
        }
        built_sector_r
    }

    /// Farthest wall reach per sector, with single-bin gate gaps filled, and the walls as corridor segments.
    fn wall_sector_radii(&self, max_wall_r: f64) -> ([f64; SECTORS], Vec<CorridorSeg>) {
        let center = self.center;
        let mut wall_sector_r = [0.0; SECTORS];
        let mut wall_segs: Vec<CorridorSeg> = Vec::new();
        for w in &self.walls_water.walls {
            scan_ring_into(center, &w.coords, &mut wall_sector_r, max_wall_r, true);
            let n_pts = w.coords.len() >> 1;
            let clear = f64::max(6.5, w.thickness_meters + 4.0);
            for i in 0..n_pts.saturating_sub(1) {
                let ax = dequantize_city_meters(w.coords[i * 2] as f64);
                let ay = dequantize_city_meters(w.coords[i * 2 + 1] as f64);
                let bx = dequantize_city_meters(w.coords[(i + 1) * 2] as f64);
                let by = dequantize_city_meters(w.coords[(i + 1) * 2 + 1] as f64);
                wall_segs.push([ax, ay, bx, by, clear]);
            }
        }
        // Fill any single-bin gate gap in wallSectorR from immediate neighbors so gates don't pull fields inward
        for _pass in 0..2 {
            for i in 0..SECTORS {
                let prev = wall_sector_r[(i + SECTORS - 1) % SECTORS];
                let next = wall_sector_r[(i + 1) % SECTORS];
                if prev > 0.0 && next > 0.0 && wall_sector_r[i] < f64::min(prev, next) * 0.85 {
                    wall_sector_r[i] = (prev + next) * 0.5;
                }
            }
        }
        (wall_sector_r, wall_segs)
    }

    /// How far sector `i` runs out from the centre before open water or a forbidden bank.
    fn dry_reach_in_sector(&self, i: usize) -> f64 {
        let (ctx, center, base_radius_m) = (self.ctx, self.center, self.base_radius_m);
        let a = ((i as f64 + 0.5) / SECTORS as f64) * PI * 2.0;
        let (ux, uy) = (f64::cos(a), f64::sin(a));
        let mut reach = 0.0;
        let max_probe = base_radius_m * 0.90;
        let step = f64::max(28.0, max_probe / 14.0);
        let mut d = step;
        while d <= max_probe {
            let px = center[0] + ux * d;
            let py = center[1] + uy * d;
            if ctx.is_in_ocean_or_lake(px, py) || !ctx.is_on_allowed_bank(px, py) {
                break;
            }
            reach = d;
            d += step;
        }
        reach
    }

    /// Measures realized urban footprint + dry coastal/bank reach per angular sector, populating
    /// `smooth_inner_r`, `smooth_wall_r`, `mean_urban_r`, and returning outer `wall_segs`.
    pub(crate) fn measure_urban_sector_radii(&mut self) -> Vec<CorridorSeg> {
        let ctx = self.ctx;
        let base_radius_m = self.base_radius_m;

        let max_built_r = base_radius_m * 2.4;
        let max_wall_r = f64::min(4800.0, base_radius_m * 4.5);
        let built_sector_r = self.built_sector_radii(max_built_r);
        let (wall_sector_r, wall_segs) = self.wall_sector_radii(max_wall_r);

        let mut sector_r = [0.0; SECTORS];
        let mut dry_reach = [base_radius_m * 0.90; SECTORS];
        for i in 0..SECTORS {
            let floor_r = if ctx.all_dry {
                base_radius_m * 0.78
            } else {
                let reach = self.dry_reach_in_sector(i);
                dry_reach[i] = reach;
                f64::min(base_radius_m * 0.78, f64::max(36.0, reach * 0.72))
            };
            sector_r[i] = [floor_r, built_sector_r[i], wall_sector_r[i]].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        }

        // Light 1-pass circular smoothing + 14 m fringe margin (clamped inside realized dry reach on coasts)
        let mut mean_urban_r = 0.0;
        for i in 0..SECTORS {
            let prev = (i + SECTORS - 1) % SECTORS;
            let next = (i + 1) % SECTORS;
            let mut r = f64::min(
                3600.0,
                f64::max(sector_r[i], (sector_r[prev] + sector_r[i] * 2.0 + sector_r[next]) * 0.25) + 14.0,
            );
            if !ctx.all_dry {
                let local_cap = [built_sector_r[i], wall_sector_r[i], dry_reach[i] * 0.80].iter().copied().fold(f64::NEG_INFINITY, f64::max) + 24.0;
                r = f64::min(r, local_cap);
            }
            self.smooth_inner_r[i] = r;
            self.smooth_wall_r[i] = wall_sector_r[i];
            mean_urban_r += r;
        }
        self.mean_urban_r = mean_urban_r / SECTORS as f64;
        wall_segs
    }
}
