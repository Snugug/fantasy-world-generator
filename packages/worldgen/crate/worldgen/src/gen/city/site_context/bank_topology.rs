//! Connected dry-land bank topology, dry civic center resolution, and historical single-bank vs
//! bridgeable twin-bank urban regime classification.

use super::site_queries::SiteQueries;
use fmg_js::math;
use std::collections::VecDeque;

const GRID_N: usize = 96;
/// Maximum historical masonry bridge span for twin-bank urban integration.
pub const URBAN_BRIDGEABLE_MAX_M: f64 = 300.0;

#[derive(Clone, Debug)]
pub struct BankMaskGrid {
    extent_m: f64,
    cell_m: f64,
    /// `0` = water/unbuildable, `1` = primary bank, `2..` = other connected dry components.
    comp_id: Vec<u16>,
    /// True for `comp_id` values belonging to `buildable_domain` (primary + bridged secondary banks).
    allowed: Vec<bool>,
    /// True if ANY secondary dry component (`cid >= 2`) is forbidden/unbridgeable.
    pub has_forbidden_bank: bool,
    /// True ONLY when NO secondary dry bank (`cid >= 2`) is bridged/allowed (strictly single-banked).
    pub single_bank_estuary: bool,
    pub max_urban_channel_width_m: f64,
}

impl BankMaskGrid {
    #[inline]
    fn coord_to_idx(&self, x: f64, y: f64) -> Option<(usize, usize)> {
        let gx = ((x + self.extent_m) / self.cell_m).floor() as isize;
        let gy = ((y + self.extent_m) / self.cell_m).floor() as isize;
        if gx < 0 || gy < 0 || gx >= GRID_N as isize || gy >= GRID_N as isize {
            return None;
        }
        Some((gx as usize, gy as usize))
    }

    /// True if `(x, y)` lies on `primary_bank` or a secondary dry bank connected by a bridgeable
    /// (`<= 300 m`, non-estuary-mouth) channel. Outside the raster box, falls back to `true` unless
    /// `single_bank_estuary` blocks the opposite half-plane.
    pub fn is_on_allowed_bank(&self, x: f64, y: f64) -> bool {
        if !self.has_forbidden_bank {
            return true;
        }
        let Some((gx, gy)) = self.coord_to_idx(x, y) else {
            // Clamp to nearest boundary cell so peri-urban fringe respects bank topology.
            let cx = (((x + self.extent_m) / self.cell_m).floor() as isize).clamp(0, GRID_N as isize - 1) as usize;
            let cy = (((y + self.extent_m) / self.cell_m).floor() as isize).clamp(0, GRID_N as isize - 1) as usize;
            let cid = self.comp_id[cy * GRID_N + cx] as usize;
            return cid > 0 && self.allowed.get(cid).copied().unwrap_or(false);
        };
        let cid = self.comp_id[gy * GRID_N + gx] as usize;
        if cid > 0 {
            return self.allowed.get(cid).copied().unwrap_or(false);
        }
        // On a bank-border raster pixel, check immediate 4-neighbors for allowed bank membership.
        for (dx, dy) in [(-1isize, 0), (1, 0), (0, -1), (0, 1)] {
            let nx = gx as isize + dx;
            let ny = gy as isize + dy;
            if nx >= 0 && ny >= 0 && nx < GRID_N as isize && ny < GRID_N as isize {
                let ncid = self.comp_id[ny as usize * GRID_N + nx as usize] as usize;
                if ncid > 0 && self.allowed.get(ncid).copied().unwrap_or(false) {
                    return true;
                }
            }
        }
        false
    }

    pub fn has_allowed_secondary_bank(&self) -> bool {
        self.allowed.iter().skip(2).any(|&a| a)
    }

    pub fn component_at(&self, x: f64, y: f64) -> u16 {
        let Some((gx, gy)) = self.coord_to_idx(x, y) else { return 0 };
        let cid = self.comp_id[gy * GRID_N + gx];
        if cid > 0 {
            return cid;
        }
        for (dx, dy) in [(-1isize, 0), (1, 0), (0, -1), (0, 1)] {
            let nx = gx as isize + dx;
            let ny = gy as isize + dy;
            if nx >= 0 && ny >= 0 && nx < GRID_N as isize && ny < GRID_N as isize {
                let ncid = self.comp_id[ny as usize * GRID_N + nx as usize];
                if ncid > 0 {
                    return ncid;
                }
            }
        }
        0
    }

    pub fn same_component_as_center(&self, x: f64, y: f64) -> bool {
        let Some((gx, gy)) = self.coord_to_idx(x, y) else {
            return !self.single_bank_estuary;
        };
        let cid = self.comp_id[gy * GRID_N + gx];
        if cid == 1 {
            return true;
        }
        if cid == 0 {
            for (dx, dy) in [(-1isize, 0), (1, 0), (0, -1), (0, 1)] {
                let nx = gx as isize + dx;
                let ny = gy as isize + dy;
                if nx >= 0 && ny >= 0 && nx < GRID_N as isize && ny < GRID_N as isize {
                    if self.comp_id[ny as usize * GRID_N + nx as usize] == 1 {
                        return true;
                    }
                }
            }
        }
        false
    }
}

/// Builds connected dry-land components from `q` around `q.center` and classifies whether any
/// intersecting urban channel is unbridgeable (`> 300 m` or tidal mouth `mouth_blend >= 0.35`).
pub fn build_bank_mask_grid(
    q: &SiteQueries,
    base_radius_m: f64,
    max_extent_m: f64,
    clip_bound_m: f64,
) -> Option<BankMaskGrid> {
    if q.local_river_runs.is_empty() && q.local_river_polys.is_empty() {
        return None;
    }
    // Keep strictly inside the clipped river box (`±clip_bound_m`) so flood-fill can never wrap
    // around clipped river endpoints and falsely merge opposite banks into one component.
    let max_safe = (clip_bound_m - 24.0).max(400.0);
    let extent_m = fmg_js::max(max_extent_m * 1.15, base_radius_m * 1.65)
        .clamp(900.0_f64.min(max_safe), max_safe.min(3_400.0));
    let cell_m = (2.0 * extent_m) / (GRID_N as f64);

    let mut dry = vec![false; GRID_N * GRID_N];
    for gy in 0..GRID_N {
        let y = -extent_m + (gy as f64 + 0.5) * cell_m;
        for gx in 0..GRID_N {
            let x = -extent_m + (gx as f64 + 0.5) * cell_m;
            if !q.is_in_ocean_or_lake(x, y) && !q.is_in_river(x, y, 0.0) {
                dry[gy * GRID_N + gx] = true;
            }
        }
    }

    let mut comp_id = vec![0u16; GRID_N * GRID_N];
    let mut next_comp = 1u16;

    // Start component 1 from the dry pixel closest to `q.center`.
    let cx_i = (((q.center[0] + extent_m) / cell_m).floor() as isize).clamp(0, GRID_N as isize - 1) as usize;
    let cy_i = (((q.center[1] + extent_m) / cell_m).floor() as isize).clamp(0, GRID_N as isize - 1) as usize;
    let mut seed_primary = None;
    for rad in 0..=10isize {
        for dy in -rad..=rad {
            for dx in -rad..=rad {
                let nx = cx_i as isize + dx;
                let ny = cy_i as isize + dy;
                if nx >= 0 && ny >= 0 && nx < GRID_N as isize && ny < GRID_N as isize {
                    let idx = ny as usize * GRID_N + nx as usize;
                    if dry[idx] {
                        seed_primary = Some(idx);
                        break;
                    }
                }
            }
            if seed_primary.is_some() {
                break;
            }
        }
        if seed_primary.is_some() {
            break;
        }
    }

    let edge_stays_dry = |gx: usize, gy: usize, nx: usize, ny: usize| -> bool {
        let x0 = -extent_m + (gx as f64 + 0.5) * cell_m;
        let y0 = -extent_m + (gy as f64 + 0.5) * cell_m;
        let x1 = -extent_m + (nx as f64 + 0.5) * cell_m;
        let y1 = -extent_m + (ny as f64 + 0.5) * cell_m;
        for &t in &[0.25, 0.5, 0.75] {
            let mx = x0 + (x1 - x0) * t;
            let my = y0 + (y1 - y0) * t;
            if q.is_in_ocean_or_lake(mx, my) || q.is_in_river(mx, my, 0.0) {
                return false;
            }
        }
        true
    };

    let flood = |start: usize, cid: u16, comp_id: &mut [u16]| {
        let mut queue = VecDeque::new();
        comp_id[start] = cid;
        queue.push_back(start);
        while let Some(idx) = queue.pop_front() {
            let gx = idx % GRID_N;
            let gy = idx / GRID_N;
            for (dx, dy) in [(-1isize, 0), (1, 0), (0, -1), (0, 1)] {
                let nx = gx as isize + dx;
                let ny = gy as isize + dy;
                if nx >= 0 && ny >= 0 && nx < GRID_N as isize && ny < GRID_N as isize {
                    let nux = nx as usize;
                    let nuy = ny as usize;
                    let nidx = nuy * GRID_N + nux;
                    if dry[nidx] && comp_id[nidx] == 0 && edge_stays_dry(gx, gy, nux, nuy) {
                        comp_id[nidx] = cid;
                        queue.push_back(nidx);
                    }
                }
            }
        }
    };

    if let Some(sp) = seed_primary {
        flood(sp, next_comp, &mut comp_id);
        next_comp += 1;
    }
    for idx in 0..GRID_N * GRID_N {
        if dry[idx] && comp_id[idx] == 0 && next_comp < u16::MAX {
            flood(idx, next_comp, &mut comp_id);
            next_comp += 1;
        }
    }

    // Measure local river width & estuary mouth_blend inside the core urban reach (`<= base_radius_m * 1.15`).
    let core_r = base_radius_m * 1.15;
    let mut max_urban_w = 0.0f64;
    let mut has_estuary_mouth = false;
    for run in &q.local_river_runs {
        for (i, &p) in run.pts.iter().enumerate() {
            if math::hypot2(p[0] - q.center[0], p[1] - q.center[1]) <= core_r {
                let hw = run.half_widths_m.get(i).copied().unwrap_or(run.half_width_m);
                max_urban_w = max_urban_w.max(hw * 2.0);
                let mb = run.mouth_blends.get(i).copied().unwrap_or(0.0);
                if mb >= 0.35 {
                    has_estuary_mouth = true;
                }
            }
        }
    }
    for poly in &q.local_river_polys {
        let [bx0, by0, bx1, by1] = poly.outer.bbox;
        if q.center[0] + core_r >= bx0
            && q.center[0] - core_r <= bx1
            && q.center[1] + core_r >= by0
            && q.center[1] - core_r <= by1
            && poly.max_mouth_blend >= 0.35
        {
            has_estuary_mouth = true;
        }
    }

    // Check which secondary components (cid >= 2) have at least one valid bridgeable crossing
    // (`<= 300 m`, `mouth_blend < 0.35`, clear of ocean coast) from component 1 within `core_r`.
    let mut allowed = vec![false; next_comp as usize];
    if allowed.len() > 1 {
        allowed[1] = true;
    }
    let mut any_unbridgeable = false;
    let mut any_bridged_secondary = false;
    let mut has_secondary_in_core = false;
    let max_step_cells = ((URBAN_BRIDGEABLE_MAX_M / cell_m).ceil() as isize).clamp(2, 24);
    for cid in 2..next_comp {
        let mut in_core = false;
        let mut bridged = false;
        for gy in 0..GRID_N {
            let y = -extent_m + (gy as f64 + 0.5) * cell_m;
            for gx in 0..GRID_N {
                if comp_id[gy * GRID_N + gx] == cid
                    && math::hypot2(-extent_m + (gx as f64 + 0.5) * cell_m - q.center[0], y - q.center[1]) <= core_r
                {
                    in_core = true;
                    break;
                }
            }
            if in_core {
                break;
            }
        }
        if in_core {
            has_secondary_in_core = true;
        }
        if in_core && !has_estuary_mouth && max_urban_w <= URBAN_BRIDGEABLE_MAX_M + 40.0 {
            'search: for gy in 0..GRID_N {
                let y = -extent_m + (gy as f64 + 0.5) * cell_m;
                for gx in 0..GRID_N {
                    if comp_id[gy * GRID_N + gx] != cid {
                        continue;
                    }
                    let x = -extent_m + (gx as f64 + 0.5) * cell_m;
                    if math::hypot2(x - q.center[0], y - q.center[1]) > core_r {
                        continue;
                    }
                    for (dx, dy) in [(1isize, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, 1), (1, -1), (-1, -1)] {
                        for k in 1..=max_step_cells {
                            let nx = gx as isize + dx * k;
                            let ny = gy as isize + dy * k;
                            if nx < 0 || ny < 0 || nx >= GRID_N as isize || ny >= GRID_N as isize {
                                break;
                            }
                            if comp_id[ny as usize * GRID_N + nx as usize] == 1 {
                                let tx = -extent_m + (nx as f64 + 0.5) * cell_m;
                                let ty = -extent_m + (ny as f64 + 0.5) * cell_m;
                                if let Some((pa, pb, span)) = q.resolve_verified_river_crossing([tx, ty], [x, y], URBAN_BRIDGEABLE_MAX_M) {
                                    let l = span.max(1.0);
                                    let ux = (pb[0] - pa[0]) / l;
                                    let uy = (pb[1] - pa[1]) / l;
                                    let b0 = [pa[0] - ux * 3.0, pa[1] - uy * 3.0];
                                    let b1 = [pb[0] + ux * 3.0, pb[1] + uy * 3.0];
                                    if q.is_dry(b0[0], b0[1], 0.0) && q.is_dry(b1[0], b1[1], 0.0) {
                                        bridged = true;
                                        break 'search;
                                    }
                                }
                                break;
                            }
                        }
                    }
                }
            }
        }
        allowed[cid as usize] = bridged;
        if bridged {
            any_bridged_secondary = true;
        } else {
            any_unbridgeable = true;
        }
    }

    // Strictly single-banked ONLY when estuary mouth, channel > 300 m, or a secondary bank inside
    // `core_r` cannot be bridged! Distant unbridgeable components only set `has_forbidden_bank`.
    let single_bank_estuary = has_estuary_mouth
        || max_urban_w > URBAN_BRIDGEABLE_MAX_M
        || (has_secondary_in_core && !any_bridged_secondary);
    if single_bank_estuary {
        for a in allowed.iter_mut().skip(2) {
            *a = false;
        }
    }
    let has_forbidden_bank = single_bank_estuary || any_unbridgeable;
    Some(BankMaskGrid {
        extent_m,
        cell_m,
        comp_id,
        allowed,
        has_forbidden_bank,
        single_bank_estuary,
        max_urban_channel_width_m: max_urban_w,
    })
}
