//! Connected dry-land bank topology, dry civic center resolution, and historical single-bank vs
//! bridgeable twin-bank urban regime classification.

pub use super::bank_mask_builder::build_bank_mask_grid;

pub(super) const GRID_N: usize = 96;
/// Maximum historical masonry bridge span for twin-bank urban integration.
pub const URBAN_BRIDGEABLE_MAX_M: f64 = 300.0;

#[derive(Clone, Debug)]
pub struct BankMaskGrid {
    pub(super) extent_m: f64,
    pub(super) cell_m: f64,
    /// `0` = water/unbuildable, `1` = primary bank, `2..` = other connected dry components.
    pub(super) comp_id: Vec<u16>,
    /// True for `comp_id` values belonging to `buildable_domain` (primary + bridged secondary banks).
    pub(super) allowed: Vec<bool>,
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
