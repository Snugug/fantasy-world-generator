//! Builds the bank mask: rasterises dry land around the centre, labels its connected components
//! and decides which secondary banks a historical bridge could reach.

use super::bank_topology::{BankMaskGrid, GRID_N, URBAN_BRIDGEABLE_MAX_M};
use super::site_queries::SiteQueries;
use std::collections::VecDeque;

/// The dry-land raster being labelled, with the queries and measures every stage shares.
struct BankRaster<'q> {
    q: &'q SiteQueries,
    extent_m: f64,
    cell_m: f64,
    /// The core urban reach (`base_radius_m * 1.15`) around `q.center`.
    core_r: f64,
    dry: Vec<bool>,
    comp_id: Vec<u16>,
}

/// The widest channel and whether a tidal mouth lies inside the core urban reach.
struct UrbanChannel {
    max_urban_w: f64,
    has_estuary_mouth: bool,
}

impl BankRaster<'_> {
    /// The centre coordinate of raster column or row `g`.
    fn cell_mid(&self, g: usize) -> f64 {
        -self.extent_m + (g as f64 + 0.5) * self.cell_m
    }

    /// Marks every cell whose centre is neither sea, lake nor river.
    fn rasterize_dry(&mut self) {
        let q = self.q;
        for gy in 0..GRID_N {
            let y = self.cell_mid(gy);
            for gx in 0..GRID_N {
                let x = self.cell_mid(gx);
                if !q.is_in_ocean_or_lake(x, y) && !q.is_in_river(x, y, 0.0) {
                    self.dry[gy * GRID_N + gx] = true;
                }
            }
        }
    }

    /// The dry pixel closest to `q.center`, searched in growing squares.
    fn primary_seed(&self) -> Option<usize> {
        let (q, extent_m, cell_m, dry) = (self.q, self.extent_m, self.cell_m, &self.dry);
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
        seed_primary
    }

    /// Whether the step between two neighbouring cell centres stays out of the water.
    fn edge_stays_dry(&self, gx: usize, gy: usize, nx: usize, ny: usize) -> bool {
        let q = self.q;
        let x0 = self.cell_mid(gx);
        let y0 = self.cell_mid(gy);
        let x1 = self.cell_mid(nx);
        let y1 = self.cell_mid(ny);
        for &t in &[0.25, 0.5, 0.75] {
            let mx = x0 + (x1 - x0) * t;
            let my = y0 + (y1 - y0) * t;
            if q.is_in_ocean_or_lake(mx, my) || q.is_in_river(mx, my, 0.0) {
                return false;
            }
        }
        true
    }

    /// Labels every dry cell reachable from `start` over dry steps with `cid`.
    fn flood(&mut self, start: usize, cid: u16) {
        let mut queue = VecDeque::new();
        self.comp_id[start] = cid;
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
                    if self.dry[nidx] && self.comp_id[nidx] == 0 && self.edge_stays_dry(gx, gy, nux, nuy) {
                        self.comp_id[nidx] = cid;
                        queue.push_back(nidx);
                    }
                }
            }
        }
    }

    /// Labels component 1 from the seed nearest the centre, then every other dry component in
    /// raster order. Returns the next unused component id.
    fn label_components(&mut self) -> u16 {
        let mut next_comp = 1u16;
        // Start component 1 from the dry pixel closest to `q.center`.
        if let Some(sp) = self.primary_seed() {
            self.flood(sp, next_comp);
            next_comp += 1;
        }
        for idx in 0..GRID_N * GRID_N {
            if self.dry[idx] && self.comp_id[idx] == 0 && next_comp < u16::MAX {
                self.flood(idx, next_comp);
                next_comp += 1;
            }
        }
        next_comp
    }

    /// Measure local river width & estuary mouth_blend inside the core urban reach (`<= base_radius_m * 1.15`).
    fn measure_urban_channel(&self) -> UrbanChannel {
        let (q, core_r) = (self.q, self.core_r);
        let mut max_urban_w = 0.0f64;
        let mut has_estuary_mouth = false;
        for run in &q.local_river_runs {
            for (i, &p) in run.pts.iter().enumerate() {
                if crate::math::len2(p[0] - q.center[0], p[1] - q.center[1]) <= core_r {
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
        UrbanChannel { max_urban_w, has_estuary_mouth }
    }

    /// Whether any cell of component `cid` lies inside the core urban reach.
    fn component_in_core(&self, cid: u16) -> bool {
        let (q, core_r) = (self.q, self.core_r);
        for gy in 0..GRID_N {
            let y = self.cell_mid(gy);
            for gx in 0..GRID_N {
                if self.comp_id[gy * GRID_N + gx] == cid
                    && crate::math::len2(self.cell_mid(gx) - q.center[0], y - q.center[1]) <= core_r
                {
                    return true;
                }
            }
        }
        false
    }

    /// Walks from cell `(gx, gy)` of a secondary bank along `(dx, dy)` to the first cell of the
    /// primary bank within `max_step_cells`, and says whether a verified crossing with dry ends
    /// joins the two.
    fn ray_bridges_to_primary(&self, gx: usize, gy: usize, (dx, dy): (isize, isize), max_step_cells: isize) -> bool {
        let q = self.q;
        let x = self.cell_mid(gx);
        let y = self.cell_mid(gy);
        for k in 1..=max_step_cells {
            let nx = gx as isize + dx * k;
            let ny = gy as isize + dy * k;
            if nx < 0 || ny < 0 || nx >= GRID_N as isize || ny >= GRID_N as isize {
                break;
            }
            if self.comp_id[ny as usize * GRID_N + nx as usize] == 1 {
                let tx = self.cell_mid(nx as usize);
                let ty = self.cell_mid(ny as usize);
                if let Some((pa, pb, span)) = q.resolve_verified_river_crossing([tx, ty], [x, y], URBAN_BRIDGEABLE_MAX_M) {
                    let l = span.max(1.0);
                    let ux = (pb[0] - pa[0]) / l;
                    let uy = (pb[1] - pa[1]) / l;
                    let b0 = [pa[0] - ux * 3.0, pa[1] - uy * 3.0];
                    let b1 = [pb[0] + ux * 3.0, pb[1] + uy * 3.0];
                    if q.is_dry(b0[0], b0[1], 0.0) && q.is_dry(b1[0], b1[1], 0.0) {
                        return true;
                    }
                }
                break;
            }
        }
        false
    }

    /// Whether component `cid` has at least one valid bridgeable crossing (`<= 300 m`,
    /// `mouth_blend < 0.35`, clear of ocean coast) from component 1 within the core reach.
    fn component_bridged(&self, cid: u16, max_step_cells: isize) -> bool {
        let (q, core_r) = (self.q, self.core_r);
        for gy in 0..GRID_N {
            let y = self.cell_mid(gy);
            for gx in 0..GRID_N {
                if self.comp_id[gy * GRID_N + gx] != cid {
                    continue;
                }
                let x = self.cell_mid(gx);
                if crate::math::len2(x - q.center[0], y - q.center[1]) > core_r {
                    continue;
                }
                for step in [(1isize, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, 1), (1, -1), (-1, -1)] {
                    if self.ray_bridges_to_primary(gx, gy, step, max_step_cells) {
                        return true;
                    }
                }
            }
        }
        false
    }
}

/// Which components are allowed to build on, and what that says about the banks.
struct BankVerdict {
    allowed: Vec<bool>,
    has_forbidden_bank: bool,
    single_bank_estuary: bool,
}

/// Check which secondary components (cid >= 2) have at least one valid bridgeable crossing
/// (`<= 300 m`, `mouth_blend < 0.35`, clear of ocean coast) from component 1 within `core_r`.
fn judge_banks(raster: &BankRaster<'_>, next_comp: u16, channel: &UrbanChannel) -> BankVerdict {
    let UrbanChannel { max_urban_w, has_estuary_mouth } = *channel;
    let mut allowed = vec![false; next_comp as usize];
    if allowed.len() > 1 {
        allowed[1] = true;
    }
    let mut any_unbridgeable = false;
    let mut any_bridged_secondary = false;
    let mut has_secondary_in_core = false;
    let max_step_cells = ((URBAN_BRIDGEABLE_MAX_M / raster.cell_m).ceil() as isize).clamp(2, 24);
    for cid in 2..next_comp {
        let in_core = raster.component_in_core(cid);
        if in_core {
            has_secondary_in_core = true;
        }
        let bridged = in_core
            && !has_estuary_mouth
            && max_urban_w <= URBAN_BRIDGEABLE_MAX_M + 40.0
            && raster.component_bridged(cid, max_step_cells);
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
    BankVerdict { allowed, has_forbidden_bank, single_bank_estuary }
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
    let extent_m = f64::max(max_extent_m * 1.15, base_radius_m * 1.65)
        .clamp(900.0_f64.min(max_safe), max_safe.min(3_400.0));
    let cell_m = (2.0 * extent_m) / (GRID_N as f64);

    let mut raster = BankRaster {
        q,
        extent_m,
        cell_m,
        core_r: base_radius_m * 1.15,
        dry: vec![false; GRID_N * GRID_N],
        comp_id: vec![0u16; GRID_N * GRID_N],
    };
    raster.rasterize_dry();
    let next_comp = raster.label_components();
    let channel = raster.measure_urban_channel();
    let BankVerdict { allowed, has_forbidden_bank, single_bank_estuary } = judge_banks(&raster, next_comp, &channel);
    Some(BankMaskGrid {
        extent_m,
        cell_m,
        comp_id: raster.comp_id,
        allowed,
        has_forbidden_bank,
        single_bank_estuary,
        max_urban_channel_width_m: channel.max_urban_w,
    })
}
