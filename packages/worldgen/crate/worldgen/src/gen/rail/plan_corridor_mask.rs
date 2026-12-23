//! Exact chord-bounded corridor and ellipse cell masks for rail planning (`Plan`).

use crate::core::geo::haversine_meters;
use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_memo::Mask;
use crate::gen::rail::rules::RAIL_NETWORK_RULES;
use crate::gen::road_graph::get_route_spatial_cache;
use rustc_hash::FxHashSet;
use std::cell::RefCell;
use std::rc::Rc;

thread_local! {
    static CORRIDOR_QUEUE_TLS: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

pub(crate) fn clear_corridor_queue_tls() {
    CORRIDOR_QUEUE_TLS.with(|q| *q.borrow_mut() = Vec::new());
}

/// Unit-sphere Cartesian vector for `(lon_deg, lat_deg)`.
#[inline]
pub(super) fn unit_vec_deg(lon: f64, lat: f64) -> [f64; 3] {
    let lon_r = lon.to_radians();
    let lat_r = lat.to_radians();
    let cos_lat = lat_r.cos();
    [cos_lat * lon_r.cos(), cos_lat * lon_r.sin(), lat_r.sin()]
}

/// Exact sum-of-distances test `haversine(a, c) + haversine(c, b) <= reach` accelerated with
/// mathematically sound unit-sphere chord bounds (falls back to `haversine_meters` only in the
/// thin boundary shell).
#[inline]
#[allow(clippy::too_many_arguments)]
pub(super) fn within_ellipse_exact(
    ua: [f64; 3],
    ub: [f64; 3],
    uc: [f64; 3],
    (a_lon, a_lat): (f64, f64),
    (b_lon, b_lat): (f64, f64),
    (c_lon, c_lat): (f64, f64),
    r: f64,
    reach: f64,
) -> bool {
    let (dxa, dya, dza) = (ua[0] - uc[0], ua[1] - uc[1], ua[2] - uc[2]);
    let ca = (dxa * dxa + dya * dya + dza * dza).sqrt();
    if r * ca > reach + 1e-3 {
        return false;
    }
    let (dxb, dyb, dzb) = (ub[0] - uc[0], ub[1] - uc[1], ub[2] - uc[2]);
    let cb = (dxb * dxb + dyb * dyb + dzb * dzb).sqrt();
    if r * (ca + cb) > reach + 1e-3 {
        return false;
    }
    if ca <= 1.4 && cb <= 1.4 {
        let upper = r * (ca * (1.0 + 0.06 * ca * ca) + cb * (1.0 + 0.06 * cb * cb));
        if upper <= reach - 1e-3 {
            return true;
        }
    }
    haversine_meters(a_lon, a_lat, c_lon, c_lat, r) + haversine_meters(c_lon, c_lat, b_lon, b_lat, r) <= reach
}

#[inline]
fn within_any_goal_ellipse(
    ut: [f64; 3],
    uc: [f64; 3],
    (t_lon, t_lat): (f64, f64),
    (c_lon, c_lat): (f64, f64),
    reaches: &[([f64; 3], f64, f64, f64)],
    max_reach: f64,
    r: f64,
) -> bool {
    let (dxt, dyt, dzt) = (ut[0] - uc[0], ut[1] - uc[1], ut[2] - uc[2]);
    let ct = (dxt * dxt + dyt * dyt + dzt * dzt).sqrt();
    if r * ct > max_reach + 1e-3 {
        return false;
    }
    let ct_hi = if ct <= 1.4 { r * ct * (1.0 + 0.06 * ct * ct) } else { f64::INFINITY };
    let mut dt_exact: Option<f64> = None;
    reaches.iter().any(|&(ug, glon, glat, reach)| {
        let (dx, dy, dz) = (ug[0] - uc[0], ug[1] - uc[1], ug[2] - uc[2]);
        let cg = (dx * dx + dy * dy + dz * dz).sqrt();
        if r * (ct + cg) > reach + 1e-3 {
            return false;
        }
        if cg <= 1.4 && ct_hi + r * cg * (1.0 + 0.06 * cg * cg) <= reach - 1e-3 {
            return true;
        }
        let dt = *dt_exact.get_or_insert_with(|| haversine_meters(t_lon, t_lat, c_lon, c_lat, r));
        dt + haversine_meters(c_lon, c_lat, glon, glat, r) <= reach
    })
}

impl<'a> Plan<'a> {
    /// The corridor between `a` and `b` at widening `tier` (0 = 1.4x, 1 = 2.6x, 2 = 3.2x), kept in `memo.corridor`.
    pub fn corridor_tier(&mut self, a: &Settlement, b: &Settlement, tier: u8) -> Mask {
        let key = (a.id.min(b.id), a.id.max(b.id), tier);
        if let Some(kept) = self.args.memo.corridor.get(&key) {
            return kept.clone();
        }
        let (factor, margin) = match tier {
            0 => (RAIL_NETWORK_RULES.max_stretch_detour, 2.0),
            1 => (2.6, 4.5),
            _ => (3.2, 6.0),
        };
        let kept: Mask = Rc::new(self.corridor_of(a, b, factor, margin));
        self.args.memo.corridor.insert(key, kept.clone());
        self.args.memo.kept_corridors.get_or_insert_with(FxHashSet::default).insert(Rc::as_ptr(&kept) as usize);
        kept
    }

    /// The narrow 1.4x corridor between `a` and `b` (kept in `memo.corridor`).
    pub fn gap_corridor(&mut self, a: &Settlement, b: &Settlement) -> Mask {
        self.corridor_tier(a, b, 0)
    }

    /// Cells no farther from `a` and `b` together than `factor` times their straight distance plus `margin` cells.
    pub fn corridor_of(&self, a: &Settlement, b: &Settlement, factor: f64, margin: f64) -> Vec<u8> {
        let mesh = &self.args.state.mesh;
        let r = self.world.r;
        let spatial = get_route_spatial_cache(self.args.state);
        let uxyz = &spatial.unit_xyz;
        let (ua, ub) = (unit_vec_deg(a.lon, a.lat), unit_vec_deg(b.lon, b.lat));
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let reach = factor * self.world.dist(a, b) + margin * self.calls.cell_km * 1000.0;
        CORRIDOR_QUEUE_TLS.with_borrow_mut(|queue| {
            queue.clear();
            queue.push(a.cell_id);
            mask[a.cell_id as usize] = 1;
            let mut i = 0;
            while i < queue.len() {
                let c = queue[i] as usize;
                for k in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                    let nb = mesh.cell_neighbor_ids[k];
                    let nbu = nb as usize;
                    if mask[nbu] == 1 {
                        continue;
                    }
                    let (lon, lat) = (mesh.cell_lon[nbu] as f64, mesh.cell_lat[nbu] as f64);
                    if within_ellipse_exact(ua, ub, uxyz[nbu], (a.lon, a.lat), (b.lon, b.lat), (lon, lat), r, reach) {
                        mask[nbu] = 1;
                        queue.push(nb);
                    }
                }
                i += 1;
            }
        });
        mask[b.cell_id as usize] = 1;
        mask
    }

    /// Union of ellipses from `t` to each target in `targets` (tier 0 = 1.5x + 3 cells, tier 1 = 3.0x + 5 cells).
    pub(crate) fn multi_goal_corridor(&mut self, t: &Settlement, targets: &[&Settlement], tier: u8) -> Mask {
        let ids: Vec<u32> = targets.iter().map(|s| s.id).collect();
        let key = (t.id, ids, tier);
        if let Some(kept) = self.args.memo.multi_corridor.get(&key) {
            return kept.clone();
        }
        let (factor, margin) = if tier == 0 { (1.5, 3.0) } else { (3.0, 5.0) };
        let mask = Rc::new(self.multi_goal_corridor_of(t, targets, factor, margin));
        self.args.memo.multi_corridor.insert(key, mask.clone());
        self.args.memo.kept_corridors.get_or_insert_with(FxHashSet::default).insert(Rc::as_ptr(&mask) as usize);
        mask
    }

    fn multi_goal_corridor_of(&self, t: &Settlement, targets: &[&Settlement], factor: f64, margin: f64) -> Vec<u8> {
        let mesh = &self.args.state.mesh;
        let r = self.world.r;
        let spatial = get_route_spatial_cache(self.args.state);
        let uxyz = &spatial.unit_xyz;
        let ut = unit_vec_deg(t.lon, t.lat);
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let margin_m = margin * self.calls.cell_km * 1000.0;
        let max_excess_m = if factor <= 1.6 { 600_000.0 } else { 950_000.0 };
        let reaches: Vec<([f64; 3], f64, f64, f64)> = targets
            .iter()
            .map(|s| {
                let d = self.world.dist(t, s);
                (unit_vec_deg(s.lon, s.lat), s.lon, s.lat, (factor * d + margin_m).min(d + max_excess_m))
            })
            .collect();
        let max_reach = reaches.iter().fold(0.0_f64, |m, r| m.max(r.3));
        CORRIDOR_QUEUE_TLS.with_borrow_mut(|queue| {
            queue.clear();
            queue.push(t.cell_id);
            mask[t.cell_id as usize] = 1;
            let mut i = 0;
            while i < queue.len() {
                let c = queue[i] as usize;
                for k in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                    let nb = mesh.cell_neighbor_ids[k];
                    let nbu = nb as usize;
                    if mask[nbu] == 1 {
                        continue;
                    }
                    let (lon, lat) = (mesh.cell_lon[nbu] as f64, mesh.cell_lat[nbu] as f64);
                    if within_any_goal_ellipse(ut, uxyz[nbu], (t.lon, t.lat), (lon, lat), &reaches, max_reach, r) {
                        mask[nbu] = 1;
                        queue.push(nb);
                    }
                }
                i += 1;
            }
        });
        for s in targets {
            mask[s.cell_id as usize] = 1;
        }
        mask
    }
}
