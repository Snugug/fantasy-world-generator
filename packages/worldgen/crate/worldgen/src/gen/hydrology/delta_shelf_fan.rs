//! The shelf fan one major river mouth progrades: which shallow ocean cells it takes, how they
//! become low delta land, and how the mouth then drains through them to the sea.

use super::cell_runoff::HydrologyCellRunoff;
use super::major_basins::HydrologyMajorBasins;
use crate::core::{MeshGraph, WorldState};

/// An arcuate fan seaward of the coastal land cell `mouth_c`, whose river (discharge `flux`)
/// enters the ocean at `ocean_c`. `(ux, uy)` is the unit seaward direction in metres.
pub(super) struct ShelfFan {
    mouth_c: usize,
    ocean_c: usize,
    flux: f64,
    pub(super) mx: f64,
    pub(super) my: f64,
    pub(super) m_lon: f64,
    m_per_deg_lat: f64,
    ux: f64,
    uy: f64,
    fan_radius: f64,
}

impl ShelfFan {
    /// The fan of `mouth` = `(mouth cell, ocean cell, flux)`.
    pub(super) fn at_mouth(mesh: &MeshGraph, mouth: (usize, usize, f64), m_per_deg_lat: f64, cell_spacing_m: f64) -> Self {
        let (mouth_c, ocean_c, flux) = mouth;
        let mx = mesh.cell_lon[mouth_c] as f64;
        let my = mesh.cell_lat[mouth_c] as f64;
        let m_lon = m_per_deg_lat * (my * std::f64::consts::PI / 180.0).cos().max(0.15);

        // Compute outward seaward direction from mouth cell toward ocean cell.
        let ox = mesh.cell_lon[ocean_c] as f64;
        let oy = mesh.cell_lat[ocean_c] as f64;
        let dx0 = (ox - mx) * m_lon;
        let dy0 = (oy - my) * m_per_deg_lat;
        let d0 = (dx0 * dx0 + dy0 * dy0).sqrt().max(1.0);
        let ux = dx0 / d0;
        let uy = dy0 / d0;

        let fan_radius = cell_spacing_m * (1.85 + ((flux - 82.0) / 260.0).clamp(0.0, 0.95));
        ShelfFan { mouth_c, ocean_c, flux, mx, my, m_lon, m_per_deg_lat, ux, uy, fan_radius }
    }

    /// Collect 1-ring & 2-ring shallow coastal-shelf ocean cells inside a ~110 deg arcuate fan,
    /// nearest first and capped to a realistic coastal bulge; `None` if there are too few.
    pub(super) fn collect_shelf_cells(&self, state: &WorldState) -> Option<Vec<(usize, f64)>> {
        let mouth_c = self.mouth_c;
        let mut ring1: Vec<usize> = Vec::new();
        let s0 = state.mesh.cell_neighbor_offsets[mouth_c] as usize;
        let e0 = state.mesh.cell_neighbor_offsets[mouth_c + 1] as usize;
        for i in s0..e0 {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            if state.cells.waterbody_id[nb] == 0 && (state.cells.elevation_meters[nb] as f64) > -340.0 {
                ring1.push(nb);
            }
        }
        if ring1.is_empty() {
            return None;
        }

        let mut fan_cells = self.flood_shelf_cells(state, &ring1);

        if fan_cells.len() < 2 {
            return None;
        }
        // Cap delta fan to a realistic coastal bulge (3..8 Voronoi cells ~ 35..75 km across).
        fan_cells.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        let max_fan = if self.flux >= 180.0 { 7 } else { 5 };
        fan_cells.truncate(max_fan);
        Some(fan_cells)
    }

    /// Floods outward from the ocean cell and the mouth's shallow neighbours `ring1`, keeping the
    /// shallow ocean cells inside the fan's radius and seaward arc, each with its distance.
    fn flood_shelf_cells(&self, state: &WorldState, ring1: &[usize]) -> Vec<(usize, f64)> {
        let (mx, my, m_lon, m_per_deg_lat) = (self.mx, self.my, self.m_lon, self.m_per_deg_lat);
        let n = state.mesh.cell_count as usize;
        let mut fan_cells: Vec<(usize, f64)> = Vec::new();
        let mut seen = vec![false; n];
        let mut frontier = vec![self.ocean_c];
        seen[self.ocean_c] = true;
        for &nb in ring1 {
            if !seen[nb] {
                seen[nb] = true;
                frontier.push(nb);
            }
        }

        let mut idx = 0usize;
        while idx < frontier.len() {
            let u = frontier[idx];
            idx += 1;
            let cx = state.mesh.cell_lon[u] as f64;
            let cy = state.mesh.cell_lat[u] as f64;
            let rx = (cx - mx) * m_lon;
            let ry = (cy - my) * m_per_deg_lat;
            let dist = (rx * rx + ry * ry).sqrt();
            if dist > self.fan_radius || dist < 1.0 {
                continue;
            }
            let cos_ang = (rx * self.ux + ry * self.uy) / dist;
            // Arcuate Nile-like semicircle fan seaward of mouth cell.
            if cos_ang < 0.12 {
                continue;
            }
            if state.cells.waterbody_id[u] != 0 || (state.cells.elevation_meters[u] as f64) <= -340.0 {
                continue;
            }
            fan_cells.push((u, dist));

            let su = state.mesh.cell_neighbor_offsets[u] as usize;
            let eu = state.mesh.cell_neighbor_offsets[u + 1] as usize;
            for j in su..eu {
                let nb = state.mesh.cell_neighbor_ids[j] as usize;
                if !seen[nb] {
                    seen[nb] = true;
                    frontier.push(nb);
                }
            }
        }
        fan_cells
    }

    /// Morphologically close any 1-cell trapped ocean pocket surrounded on >= 50% of sides
    /// by land or prograded fan cells so concave `-220 m` ocean pockets never sit inside a delta!
    pub(super) fn close_trapped_ocean_pockets(&self, state: &WorldState, fan_cells: &mut Vec<(usize, f64)>) {
        let mut fan_set: rustc_hash::FxHashSet<usize> = fan_cells.iter().map(|&(c, _)| c).collect();
        let mut enclosed_ocean: Vec<(usize, f64)> = Vec::new();
        for &(fc, _) in fan_cells.iter() {
            let sf = state.mesh.cell_neighbor_offsets[fc] as usize;
            let ef = state.mesh.cell_neighbor_offsets[fc + 1] as usize;
            for j in sf..ef {
                let nb = state.mesh.cell_neighbor_ids[j] as usize;
                if state.cells.waterbody_id[nb] != 0 || fan_set.contains(&nb) {
                    continue;
                }
                let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
                let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
                let deg = (en - sn).max(1);
                let land_nbs = (sn..en)
                    .filter(|&k| {
                        let u = state.mesh.cell_neighbor_ids[k] as usize;
                        state.cells.waterbody_id[u] != 0 || fan_set.contains(&u)
                    })
                    .count();
                if land_nbs * 2 >= deg && land_nbs >= 3 {
                    let rx = (state.mesh.cell_lon[nb] as f64 - self.mx) * self.m_lon;
                    let ry = (state.mesh.cell_lat[nb] as f64 - self.my) * self.m_per_deg_lat;
                    enclosed_ocean.push((nb, crate::math::len2(rx, ry)));
                }
            }
        }
        for (oc, d) in enclosed_ocean {
            if fan_set.insert(oc) {
                fan_cells.push((oc, d));
            }
        }
    }

    /// Promote fan cells strictly DOWNHILL of `mouth_c` (never creating a +1.2..3.5 m uphill dam!).
    pub(super) fn promote_to_delta_land(&self, state: &mut WorldState, mb: &mut HydrologyMajorBasins, fan_cells: &[(usize, f64)]) {
        let flux = self.flux;
        let mouth_elev = (state.cells.elevation_meters[self.mouth_c] as f64).max(0.5);
        let max_fan_elev = (mouth_elev - 0.15).max(0.25);
        for &(fc, dist) in fan_cells {
            let t = (dist / self.fan_radius).clamp(0.0, 1.0);
            let delta_elev = (mouth_elev * (0.85 - 0.55 * t)).clamp(0.20, max_fan_elev);
            state.cells.waterbody_id[fc] = -1;
            state.cells.elevation_meters[fc] = delta_elev as f32;
            state.cells.runoff_flux[fc] = (flux * (0.45 + 0.35 * (1.0 - t))) as f32;
            state.cells.precip_mm[fc] = (state.cells.precip_mm[fc] as f64).max(880.0) as f32;
            mb.filled[fc] = delta_elev;
        }
    }

    /// Route downhill cleanly from `mouth_c` through the prograded delta rim out into open ocean!
    pub(super) fn route_mouth_through_rim(&self, state: &WorldState, cr: &mut HydrologyCellRunoff, fan_cells: &[(usize, f64)]) {
        let mouth_c = self.mouth_c;
        let mut best_rim = self.ocean_c;
        let mut best_rim_score = f64::NEG_INFINITY;
        for &(fc, dist) in fan_cells {
            let sf = state.mesh.cell_neighbor_offsets[fc] as usize;
            let ef = state.mesh.cell_neighbor_offsets[fc + 1] as usize;
            let mut sea_nb: Option<usize> = None;
            for j in sf..ef {
                let nb = state.mesh.cell_neighbor_ids[j] as usize;
                if state.cells.waterbody_id[nb] == 0 {
                    sea_nb = Some(nb);
                    break;
                }
            }
            if let Some(s_nb) = sea_nb {
                cr.downhill[fc] = s_nb as i32;
                if dist > best_rim_score {
                    best_rim_score = dist;
                    best_rim = fc;
                }
            }
        }
        // Ensure `mouth_c` flows into an adjacent prograded fan cell that drains to ocean.
        let s0 = state.mesh.cell_neighbor_offsets[mouth_c] as usize;
        let e0 = state.mesh.cell_neighbor_offsets[mouth_c + 1] as usize;
        let mut linked = false;
        for i in s0..e0 {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            if nb == best_rim || fan_cells.iter().any(|&(fc, _)| fc == nb) {
                if cr.downhill[nb] >= 0 {
                    cr.downhill[mouth_c] = nb as i32;
                    linked = true;
                    break;
                }
            }
        }
        if !linked {
            cr.downhill[mouth_c] = best_rim as i32;
        }
    }
}
