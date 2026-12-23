//! Precomputed 1-ring weighted least-squares cell gradient base (`GradBase`) for fast incremental
//! cell-perturbation evaluation inside `valley_ground_sens.rs`.

use crate::core::WorldState;

#[derive(Clone, Copy)]
pub(super) struct NbGeom {
    pub(super) nb: u32,
    pub(super) dx: f64,
    pub(super) dy: f64,
    pub(super) w: f64,
    pub(super) h_nb_raw: f64,
    pub(super) h_nb: f64,
    pub(super) dh: f64,
}

pub(super) struct GradBase {
    pub(super) id: u32,
    h0: f64,
    is_land0: bool,
    inv_det_08: f64,
    sxx: f64,
    sxy: f64,
    syy: f64,
    base_sxz: f64,
    base_syz: f64,
    sum_w_dx: f64,
    sum_w_dy: f64,
    raw_min_dh: f64,
    raw_max_dh: f64,
    valid: bool,
    nb_start: u16,
    nb_len: u16,
}

#[inline]
fn clamp_nb_h(is_land0: bool, h_nb_raw: f64) -> f64 {
    if is_land0 && h_nb_raw < 0.0 {
        f64::max(-12.0, h_nb_raw * 0.04)
    } else if !is_land0 && h_nb_raw >= 0.0 {
        f64::min(12.0, h_nb_raw * 0.04)
    } else {
        h_nb_raw
    }
}

impl GradBase {
    pub(super) fn build(state: &WorldState, elev: &[f32], id: u32, nbs_out: &mut Vec<NbGeom>) -> Self {
        let mesh = &state.mesh;
        let c = id as usize;
        let (lon, lat, h0) = (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64, elev[c] as f64);
        let is_land0 = h0 >= 0.0;
        let nb_start = nbs_out.len() as u16;
        let (mut sxx, mut sxy, mut syy, mut sxz, mut syz) = (0.0, 0.0, 0.0, 0.0, 0.0);
        let (mut sum_w_dx, mut sum_w_dy) = (0.0, 0.0);
        let (mut raw_min_dh, mut raw_max_dh) = (f64::INFINITY, f64::NEG_INFINITY);
        let mut count = 0u32;
        for i in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
            let nb = mesh.cell_neighbor_ids[i];
            let dx = mesh.cell_lon[nb as usize] as f64 - lon;
            let dy = mesh.cell_lat[nb as usize] as f64 - lat;
            let d2 = dx * dx + dy * dy;
            if d2 < 1e-12 {
                continue;
            }
            let h_nb_raw = elev[nb as usize] as f64;
            let h_nb = clamp_nb_h(is_land0, h_nb_raw);
            let dh = h_nb - h0;
            if dh < raw_min_dh { raw_min_dh = dh; }
            if dh > raw_max_dh { raw_max_dh = dh; }
            let w = 1.0 / f64::max(1e-6, d2);
            sxx += w * dx * dx;
            sxy += w * dx * dy;
            syy += w * dy * dy;
            sxz += w * dx * dh;
            syz += w * dy * dh;
            sum_w_dx += w * dx;
            sum_w_dy += w * dy;
            count += 1;
            nbs_out.push(NbGeom { nb, dx, dy, w, h_nb_raw, h_nb, dh });
        }
        let det = sxx * syy - sxy * sxy;
        let valid = count >= 2 && det > 1e-12;
        Self {
            id,
            h0,
            is_land0,
            inv_det_08: if valid { 0.8 / det } else { 0.0 },
            sxx,
            sxy,
            syy,
            base_sxz: sxz,
            base_syz: syz,
            sum_w_dx,
            sum_w_dy,
            raw_min_dh,
            raw_max_dh,
            valid,
            nb_start,
            nb_len: (nbs_out.len() as u16) - nb_start,
        }
    }

    /// Exact gradient of `self.id` when cell `moved_id` is lowered to `moved_h`.
    #[inline]
    pub(super) fn gradient_with_override(&self, nbs: &[NbGeom], moved_id: u32, moved_h: f64) -> (f32, f32) {
        if !self.valid {
            return (0.0, 0.0);
        }
        let slice = &nbs[self.nb_start as usize..(self.nb_start + self.nb_len) as usize];
        let (sxz, syz, min_dh, max_dh) = self.rhs_with_override(slice, moved_id, moved_h);
        let gx = (self.syy * sxz - self.sxy * syz) * self.inv_det_08;
        let gy = (self.sxx * syz - self.sxy * sxz) * self.inv_det_08;
        let mut alpha = 1.0_f64;
        for nb in slice {
            let delta = (gx * nb.dx + gy * nb.dy) * 0.5;
            if delta > max_dh && delta > 1e-9 {
                alpha = f64::min(alpha, max_dh / delta);
            } else if delta < min_dh && delta < -1e-9 {
                alpha = f64::min(alpha, min_dh / delta);
            }
        }
        ((gx * alpha) as f32, (gy * alpha) as f32)
    }

    #[inline]
    fn rhs_with_override(&self, slice: &[NbGeom], moved_id: u32, moved_h: f64) -> (f64, f64, f64, f64) {
        if moved_id == self.id {
            let new_land0 = moved_h >= 0.0;
            if new_land0 == self.is_land0 {
                let d = self.h0 - moved_h;
                return (
                    self.base_sxz + self.sum_w_dx * d,
                    self.base_syz + self.sum_w_dy * d,
                    (self.raw_min_dh + d).min(0.0),
                    (self.raw_max_dh + d).max(0.0),
                );
            }
            let (mut sxz, mut syz, mut mn, mut mx) = (0.0, 0.0, 0.0_f64, 0.0_f64);
            for nb in slice {
                let dh = clamp_nb_h(new_land0, nb.h_nb_raw) - moved_h;
                if dh < mn { mn = dh; }
                if dh > mx { mx = dh; }
                sxz += nb.w * nb.dx * dh;
                syz += nb.w * nb.dy * dh;
            }
            return (sxz, syz, mn, mx);
        }
        let (mut sxz, mut syz, mut mn, mut mx) = (self.base_sxz, self.base_syz, 0.0_f64, 0.0_f64);
        for nb in slice {
            let dh = if nb.nb == moved_id {
                let new_h_nb = clamp_nb_h(self.is_land0, moved_h);
                let delta = new_h_nb - nb.h_nb;
                sxz += nb.w * nb.dx * delta;
                syz += nb.w * nb.dy * delta;
                new_h_nb - self.h0
            } else {
                nb.dh
            };
            if dh < mn { mn = dh; }
            if dh > mx { mx = dh; }
        }
        (sxz, syz, mn, mx)
    }
}
