//! Part of find-nearest-cell.ts (steps 2–3 of `generateTectonicTopology`): every edge between
//! cells of two plates classified by the plates' relative motion (collision, subduction, rift,
//! ridge or transform), seeding the geodesic geological fields propagated from those boundaries.

use super::add_plate::pair_key;
use super::build_warp_grid::{clamp, plate_velocity_at, InternalPlate, TectonicRegimeConfig};
use super::extract_tectonic_boundaries::{find_shared_voronoi_vertices, propagate_boundary_field, BoundaryEdgeSeg, BoundaryField};
use crate::core::{MeshGraph, TectonicBoundaryKind, TectonicCrustKind};
use rustc_hash::FxHashSet;

/// Seed cells of one field and their intensities.
#[derive(Default)]
struct SeedList {
    cells: Vec<usize>,
    inten: Vec<f64>,
}

impl SeedList {
    fn push(&mut self, c: usize, intensity: f64) {
        self.cells.push(c);
        self.inten.push(intensity);
    }

    fn push_pair(&mut self, u: usize, v: usize, intensity: f64) {
        self.cells.extend_from_slice(&[u, v]);
        self.inten.extend_from_slice(&[intensity, intensity]);
    }
}

/// The seeds of every boundary field, and the boundary's Voronoi edge segments.
#[derive(Default)]
struct BoundarySeeds {
    sub_ocean: SeedList,
    sub_override_cont: SeedList,
    sub_override_ocean: SeedList,
    collision: SeedList,
    ridge: SeedList,
    rift: SeedList,
    transform: SeedList,
    rift_clear: SeedList,
    segs: Vec<BoundaryEdgeSeg>,
}

/// The geological fields propagated from the plate boundaries.
pub struct BoundaryFields {
    pub boundary_edge_segs: Vec<BoundaryEdgeSeg>,
    pub sub_ocean_field: BoundaryField,
    pub sub_cont_field: BoundaryField,
    pub sub_arc_field: BoundaryField,
    pub collision_field: BoundaryField,
    pub ridge_field: BoundaryField,
    pub rift_field: BoundaryField,
    pub transform_field: BoundaryField,
    pub rift_clear_field: BoundaryField,
}

/// What classifying the boundaries reads.
pub(super) struct PlateLayout<'a> {
    pub(super) mesh: &'a MeshGraph,
    pub(super) plates: &'a [InternalPlate],
    pub(super) plate_id: &'a [u8],
    pub(super) cell_x: &'a [f32],
    pub(super) cell_y: &'a [f32],
    pub(super) divergent_pairs: &'a FxHashSet<u32>,
    /// Continents or continent template: only rifts between two continental plates are primary.
    pub(super) is_cont_tpl: bool,
}

#[inline]
fn hypot_or(dx: f64, dy: f64, d: f64) -> f64 {
    let h = crate::math::len2(dx, dy);
    if h == 0.0 || h.is_nan() {
        d
    } else {
        h
    }
}

/// Classifies every plate boundary and propagates its fields, ocean-side fields within the
/// oceanic plates (`ocean_mask`) and land-side ones within the continental plates (`cont_mask`).
pub(super) fn plate_boundary_fields(
    l: &PlateLayout<'_>,
    regime: &TectonicRegimeConfig,
    ocean_mask: &[u8],
    cont_mask: &[u8],
) -> BoundaryFields {
    let mut s = BoundarySeeds::default();
    for u in 0..l.mesh.cell_count as usize {
        let around = l.mesh.cell_neighbor_offsets[u] as usize..l.mesh.cell_neighbor_offsets[u + 1] as usize;
        for &v in &l.mesh.cell_neighbor_ids[around] {
            let v = v as usize;
            if v > u && l.plate_id[u] != l.plate_id[v] {
                classify_edge(l, &mut s, u, v);
            }
        }
    }
    let (mesh, cx, cy) = (l.mesh, l.cell_x, l.cell_y);
    let (om, cm) = (Some(ocean_mask), Some(cont_mask));
    let field = |seeds: &SeedList, max_dist: f64, mask: Option<&[u8]>| propagate_boundary_field(mesh, cx, cy, &seeds.cells, &seeds.inten, max_dist, mask);
    BoundaryFields {
        sub_ocean_field: field(&s.sub_ocean, 0.11, om),
        sub_cont_field: field(&s.sub_override_cont, 0.24, cm),
        sub_arc_field: field(&s.sub_override_ocean, 0.12, om),
        collision_field: field(&s.collision, 0.22, cm),
        ridge_field: field(&s.ridge, 0.24, om),
        rift_field: field(&s.rift, 0.11, cm),
        transform_field: field(&s.transform, 0.075, None),
        rift_clear_field: field(&s.rift_clear, regime.rift_clearance * 1.45, None),
        boundary_edge_segs: s.segs,
    }
}

/// The relative motion of the plates across the edge from `u` to `v`: closing speed along the
/// edge normal, and shear speed along it.
fn edge_motion(l: &PlateLayout<'_>, plate_u: &InternalPlate, plate_v: &InternalPlate, u: usize, v: usize) -> (f64, f64) {
    let (cell_x, cell_y) = (l.cell_x, l.cell_y);
    let mx = 0.5 * (cell_x[u] as f64 + cell_x[v] as f64);
    let my = 0.5 * (cell_y[u] as f64 + cell_y[v] as f64);
    let mut nx = cell_x[v] as f64 - cell_x[u] as f64;
    let mut ny = cell_y[v] as f64 - cell_y[u] as f64;
    let n_len = hypot_or(nx, ny, 1e-6);
    nx /= n_len;
    ny /= n_len;
    let [vx_u, vy_u] = plate_velocity_at(plate_u, mx, my);
    let [vx_v, vy_v] = plate_velocity_at(plate_v, mx, my);
    let dvx = vx_u - vx_v;
    let dvy = vy_u - vy_v;
    (dvx * nx + dvy * ny, (dvx * ny - dvy * nx).abs())
}

/// Classifies the plate boundary edge between cells `u` and `v`, seeding its fields.
fn classify_edge(l: &PlateLayout<'_>, s: &mut BoundarySeeds, u: usize, v: usize) {
    let (p_u, p_v) = (l.plate_id[u] as u32, l.plate_id[v] as u32);
    let plate_u = &l.plates[p_u as usize - 1];
    let plate_v = &l.plates[p_v as usize - 1];
    let (vn, vt) = edge_motion(l, plate_u, plate_v, u, v);
    let plate_cont_u = plate_u.crust_kind == TectonicCrustKind::Continental;
    let plate_cont_v = plate_v.crust_kind == TectonicCrustKind::Continental;
    let both_cont = plate_cont_u && plate_cont_v;
    let divergent = l.divergent_pairs.contains(&pair_key(p_u, p_v));
    let is_primary_rift_pair = if l.is_cont_tpl { both_cont && divergent } else { divergent };
    if is_primary_rift_pair && vn < 0.25 {
        s.rift_clear.push_pair(u, v, 0.88);
    }
    let (kind, intensity, overriding_plate_id) = if vn > 0.14 && vn >= vt * 0.55 {
        let intensity = clamp(vn / 1.35, 0.22, 1.0);
        let (kind, overriding) = seed_convergent(l, s, u, v, (plate_cont_u, plate_cont_v), intensity);
        (kind, intensity, overriding)
    } else if vn < -0.14 && -vn >= vt * 0.50 {
        let intensity = clamp(-vn / 1.35, 0.22, 1.0);
        let kind = if both_cont {
            s.rift.push_pair(u, v, intensity);
            TectonicBoundaryKind::DivergentRift
        } else {
            s.ridge.push_pair(u, v, intensity);
            TectonicBoundaryKind::DivergentRidge
        };
        if is_primary_rift_pair {
            s.rift_clear.push_pair(u, v, intensity);
        }
        (kind, intensity, None)
    } else {
        let intensity = clamp(f64::max(vt, vn.abs()) / 1.35, 0.18, 1.0);
        s.transform.push_pair(u, v, intensity);
        if is_primary_rift_pair && vn < 0.08 {
            s.rift_clear.push_pair(u, v, f64::max(0.5, intensity));
        }
        (TectonicBoundaryKind::Transform, intensity, None)
    };
    if let Some([va, vb]) = find_shared_voronoi_vertices(l.mesh, u, v) {
        s.segs.push(BoundaryEdgeSeg { va, vb, plate_a_id: p_u, plate_b_id: p_v, kind, intensity, overriding_plate_id });
    }
}

/// A converging boundary: a collision between two continents, else a subduction whose
/// overriding side (the continent, or by plate id parity between two oceans) is seeded as such;
/// returns its kind and overriding plate.
fn seed_convergent(
    l: &PlateLayout<'_>,
    s: &mut BoundarySeeds,
    u: usize,
    v: usize,
    (plate_cont_u, plate_cont_v): (bool, bool),
    intensity: f64,
) -> (TectonicBoundaryKind, Option<u32>) {
    if plate_cont_u && plate_cont_v {
        s.collision.push_pair(u, v, intensity);
        return (TectonicBoundaryKind::ConvergentCollision, None);
    }
    let (p_u, p_v) = (l.plate_id[u] as u32, l.plate_id[v] as u32);
    let u_overrides = if plate_cont_u != plate_cont_v {
        plate_cont_u
    } else if (p_u + p_v) % 2 == 0 {
        p_u > p_v
    } else {
        p_u < p_v
    };
    let ov_cell = if u_overrides { u } else { v };
    let sub_cell = if u_overrides { v } else { u };
    if plate_cont_u != plate_cont_v {
        s.sub_override_cont.push(ov_cell, intensity);
    } else {
        s.sub_override_ocean.push(ov_cell, intensity);
    }
    s.sub_ocean.push(sub_cell, intensity);
    (TectonicBoundaryKind::ConvergentSubduction, Some(l.plate_id[ov_cell] as u32))
}
