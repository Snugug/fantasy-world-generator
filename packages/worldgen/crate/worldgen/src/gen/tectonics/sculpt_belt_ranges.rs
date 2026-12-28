//! Sculpt belt ranges (`TectonicTopologySculptBeltRanges`, `tectonic_topology_sculpt_belt_ranges`) for tectonics.

use super::sculpt_archipelago::score_archipelago_volcanoes;
use super::sculpt_tectonic_ridge::VolcanoMarks;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use crate::core::{LandmassTemplate as T, TectonicCrustKind};
use crate::core::MeshGraph;
use rustc_hash::FxHashSet;

pub struct TectonicTopologySculptBeltRanges {
    pub arc_scale: f64,
    pub volcano_candidate_score: Vec<f32>,
    pub volcano_candidate_setting: Vec<u8>,
}

/// Length of `(a, b)`, or 1 when it is zero.
#[inline]
fn hypot_or_1(a: f64, b: f64) -> f64 {
    let h = crate::math::len2(a, b);
    if h == 0.0 || h.is_nan() {
        1.0
    } else {
        h
    }
}

/// The connected clusters of `belt_mask` cells that have at least 6 cells, in cell order.
fn belt_clusters(mesh: &MeshGraph, belt_mask: &[u8]) -> Vec<Vec<usize>> {
    let n = mesh.cell_count as usize;
    let mut visited = vec![0u8; n];
    let mut clusters: Vec<Vec<usize>> = Vec::new();
    for c in 0..n {
        if belt_mask[c] == 0 || visited[c] == 1 {
            continue;
        }
        visited[c] = 1;
        let mut q = vec![c];
        let mut qi = 0;
        while qi < q.len() {
            let u = q[qi];
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if belt_mask[nb] == 1 && visited[nb] == 0 {
                    visited[nb] = 1;
                    q.push(nb);
                }
            }
            qi += 1;
        }
        if q.len() >= 6 {
            clusters.push(q);
        }
    }
    clusters
}

impl<'g, 'm> TectonicTopologyFindNearestCell<'g, 'm> {
    /// The two cells of `comp` farthest apart (found by a double sweep from its first cell) and
    /// the distance between them.
    fn cluster_span(&self, comp: &[usize]) -> (usize, usize, f64) {
        let cx = |c: usize| self.cell_x[c] as f64;
        let cy = |c: usize| self.cell_y[c] as f64;
        let p0 = comp[0];
        let mut end_a = p0;
        let mut max_d = -1.0;
        for &c in comp {
            let d = crate::math::len2(cx(c) - cx(p0), cy(c) - cy(p0));
            if d > max_d {
                max_d = d;
                end_a = c;
            }
        }
        let mut end_b = end_a;
        max_d = -1.0;
        for &c in comp {
            let d = crate::math::len2(cx(c) - cx(end_a), cy(c) - cy(end_a));
            if d > max_d {
                max_d = d;
                end_b = c;
            }
        }
        (end_a, end_b, max_d)
    }

    /// Walks a spine from `a` to `b` through a waypoint: the cell of `cands` nearest their
    /// midpoint pushed sideways by a random bend of up to `max_bend` of their separation.
    fn bent_spine(&mut self, a: usize, b: usize, max_bend: f64, cands: &[usize], mask: Option<&[u8]>) -> Vec<usize> {
        let mid_x = 0.5 * (self.cell_x[a] as f64 + self.cell_x[b] as f64);
        let mid_y = 0.5 * (self.cell_y[a] as f64 + self.cell_y[b] as f64);
        let dx = self.cell_x[b] as f64 - self.cell_x[a] as f64;
        let dy = self.cell_y[b] as f64 - self.cell_y[a] as f64;
        let bend = self.rng.range(-max_bend, max_bend);
        let wp_cell = self.find_nearest_cell(mid_x - dy * bend, mid_y + dx * bend, Some(cands));
        let mut used = FxHashSet::default();
        let mut spine = self.walk_spine(a, wp_cell, &mut used, true, mask);
        let s2 = self.walk_spine(wp_cell, b, &mut used, true, mask);
        spine.extend_from_slice(&s2[1..]);
        spine
    }

    /// `sculptBeltRanges(beltMask, peakRange, maxRanges, minSpan, volcSettingCode, saltOffset)`.
    fn sculpt_belt_ranges(
        &mut self,
        belt_mask: &[u8],
        peak_range: [f64; 2],
        max_ranges: u32,
        min_span: f64,
        volcanoes: VolcanoMarks<'_>,
        salt_offset: f64,
    ) -> u32 {
        let VolcanoMarks { setting_code: volc_setting_code, score: volc_score, setting: volc_setting } = volcanoes;
        let orog = self.regime.orogeny_scale;
        let mut clusters = belt_clusters(self.mesh, belt_mask);

        clusters.sort_by_key(|a| std::cmp::Reverse(a.len()));
        let mut built = 0u32;
        let mut used_plates_for_call: FxHashSet<u8> = FxHashSet::default();
        let is_cont = self.tpl == T::Continents || self.tpl == T::Continent;

        let mut ci = 0;
        while ci < clusters.len() && built < max_ranges {
            let comp = &clusters[ci];
            ci += 1;
            let dom_plate = self.args.cells.plate_id[comp[0]];
            if is_cont && used_plates_for_call.contains(&dom_plate) {
                continue;
            }
            let (end_a, end_b, max_d) = self.cluster_span(comp);
            if max_d < min_span {
                continue;
            }
            let spine = self.bent_spine(end_a, end_b, 0.14, comp, Some(belt_mask));
            if spine.len() >= 4 {
                let peak = self.rng.range(peak_range[0], peak_range[1]) * orog;
                self.sculpt_tectonic_ridge(&spine, peak, salt_offset + built as f64, true, VolcanoMarks {
                    setting_code: volc_setting_code, score: volc_score, setting: volc_setting,
                });
                used_plates_for_call.insert(dom_plate);
                built += 1;
            }
        }
        built
    }
}

/// 1) Leading-edge inland subduction cordilleras: the belt of land cells they may rise on.
fn subduction_belt_mask(ctx: &TectonicTopologyFindNearestCell<'_, '_>) -> Vec<u8> {
    let n = ctx.n;
    let tpl = ctx.tpl;
    let is_cont = tpl == T::Continents || tpl == T::Continent;
    let mut sub_belt_mask = vec![0u8; n];
    for c in 0..n {
        let d = ctx.fields.sub_cont_field.dist[c] as f64;
        if ctx.args.gen.h[c] as f64 >= 20.5 && (0.038..=0.160).contains(&d) {
            let p = &ctx.plates[ctx.args.cells.plate_id[c] as usize - 1];
            let v_len = crate::math::len2(p.vx, p.vy);
            if v_len > 0.05 && is_cont {
                let rel_x = ctx.cell_x[c] as f64 - p.cx;
                let rel_y = ctx.cell_y[c] as f64 - p.cy;
                let r_len = hypot_or_1(rel_x, rel_y);
                let lead_align = (rel_x * p.vx + rel_y * p.vy) / (r_len * v_len);
                if lead_align < 0.35 {
                    continue;
                }
            }
            if tpl == T::Pangea
                && (d > 0.130 || (ctx.fields.sub_cont_field.intensity[c] as f64) < 0.52 || (ctx.fields.collision_field.dist[c] as f64) <= 0.10)
            {
                continue;
            }
            sub_belt_mask[c] = 1;
        }
    }
    if tpl == T::OldWorld {
        sub_belt_mask.fill(0);
    }
    sub_belt_mask
}

/// 2) Continent-continent collision sutures (Himalayan/Alpine spines): the land cells along them.
fn collision_belt_mask(ctx: &TectonicTopologyFindNearestCell<'_, '_>) -> Vec<u8> {
    let n = ctx.n;
    let mut coll_belt_mask = vec![0u8; n];
    for c in 0..n {
        if ctx.args.gen.h[c] as f64 >= 20.0 && ctx.fields.collision_field.dist[c] as f64 <= 0.085 {
            coll_belt_mask[c] = 1;
        }
    }
    coll_belt_mask
}

/// How many ancient craton interior ranges to build, given the `belt_ranges` already built
/// along subduction and collision belts (`coll_ranges_built` of them on collisions).
fn interior_range_target(tpl: T, belt_ranges: u32, coll_ranges_built: u32) -> u32 {
    if matches!(tpl, T::OldWorld | T::Pangea | T::Mediterranean | T::InlandSea) {
        if coll_ranges_built >= 2 {
            0
        } else {
            1
        }
    } else if belt_ranges < 2 {
        3
    } else {
        1
    }
}

/// The farthest-apart of 30 random pairs of `land_cells` whose separation suits a range, if any.
fn sample_range_ends(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, land_cells: &[usize]) -> Option<(usize, usize)> {
    let mut best_a: i64 = -1;
    let mut best_b: i64 = -1;
    let mut best_d = 0.0;
    for _ in 0..30 {
        let a = land_cells[ctx.rng.int(0.0, (land_cells.len() - 1) as f64) as usize];
        let b = land_cells[ctx.rng.int(0.0, (land_cells.len() - 1) as f64) as usize];
        let d = crate::math::len2(ctx.cell_x[b] as f64 - ctx.cell_x[a] as f64, ctx.cell_y[b] as f64 - ctx.cell_y[a] as f64);
        if (0.12..=0.44).contains(&d) && d > best_d {
            best_a = a as i64;
            best_b = b as i64;
            best_d = d;
        }
    }
    if best_a >= 0 && best_b >= 0 {
        Some((best_a as usize, best_b as usize))
    } else {
        None
    }
}

/// 3) Ancient craton interior ranges: up to `target` of them, one per continental plate, tall
///    when fewer than two `belt_ranges` were built.
fn sculpt_interior_ranges(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, target: u32, belt_ranges: u32, volc_score: &mut [f32], volc_setting: &mut [u8]) {
    let orog = ctx.regime.orogeny_scale;
    let mut interior_built = 0;
    for pi in 0..ctx.plates.len() {
        if interior_built >= target {
            break;
        }
        if ctx.plates[pi].crust_kind != TectonicCrustKind::Continental {
            continue;
        }
        let pid = ctx.plates[pi].id as usize;
        let land_cells: Vec<usize> = ctx.plate_cells[pid].iter().copied().filter(|&c| ctx.args.gen.h[c] as f64 >= 20.5).collect();
        if land_cells.len() < 20 {
            continue;
        }
        if let Some((ba, bb)) = sample_range_ends(ctx, &land_cells) {
            let spine = ctx.bent_spine(ba, bb, 0.26, &land_cells, None);
            let peak_rng: [f64; 2] = if belt_ranges < 2 { [46.0, 62.0] } else { [26.0, 38.0] };
            let peak = ctx.rng.range(peak_rng[0], peak_rng[1]) * orog;
            ctx.sculpt_tectonic_ridge(&spine, peak, 60.0 + interior_built as f64, true, VolcanoMarks {
                setting_code: 0, score: volc_score, setting: volc_setting,
            });
            interior_built += 1;
        }
    }
}

/// Sculpts subduction, collisional orogeny, and cratonic mountain ranges while scoring volcano candidates.
pub fn tectonic_topology_sculpt_belt_ranges(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) -> TectonicTopologySculptBeltRanges {
    let n = ctx.n;
    let tpl = ctx.tpl;
    if tpl == T::Volcano {
        return TectonicTopologySculptBeltRanges {
            arc_scale: 0.0,
            volcano_candidate_score: vec![0f32; n],
            volcano_candidate_setting: vec![0u8; n],
        };
    }
    // --- 4B. Sculpt sharp branching FMG Mountain Ranges guided by REAL tectonic boundaries! ---
    let mut volcano_candidate_score = vec![0f32; n];
    let mut volcano_candidate_setting = vec![0u8; n];
    if tpl == T::Archipelago {
        score_archipelago_volcanoes(ctx, &mut volcano_candidate_score, &mut volcano_candidate_setting);
        return TectonicTopologySculptBeltRanges { arc_scale: ctx.regime.island_arc_scale, volcano_candidate_score, volcano_candidate_setting };
    }
    let sub_belt_mask = subduction_belt_mask(ctx);
    let max_sub_ranges = if tpl == T::Pangea {
        1
    } else if matches!(tpl, T::Mediterranean | T::InlandSea) {
        2
    } else {
        4
    };
    let sub_ranges_built = ctx.sculpt_belt_ranges(
        &sub_belt_mask, if tpl == T::Pangea { [40.0, 54.0] } else { [46.0, 62.0] },
        max_sub_ranges, 0.09,
        VolcanoMarks {
            setting_code: 1, score: &mut volcano_candidate_score, setting: &mut volcano_candidate_setting,
        },
        10.0,
    );
    let coll_belt_mask = collision_belt_mask(ctx);
    let coll_ranges_built = ctx.sculpt_belt_ranges(
        &coll_belt_mask, if tpl == T::Pangea { [52.0, 68.0] } else { [50.0, 66.0] }, 3, 0.08,
        VolcanoMarks {
            setting_code: 0, score: &mut volcano_candidate_score, setting: &mut volcano_candidate_setting,
        },
        30.0,
    );
    let belt_ranges = sub_ranges_built + coll_ranges_built;
    let target_interior_ranges = interior_range_target(tpl, belt_ranges, coll_ranges_built);
    sculpt_interior_ranges(ctx, target_interior_ranges, belt_ranges, &mut volcano_candidate_score, &mut volcano_candidate_setting);
    // --- 4C. Tectonic ocean bathymetry, volcanic island arcs, rifts, hotspots & seismic hazard ---
    TectonicTopologySculptBeltRanges { arc_scale: ctx.regime.island_arc_scale, volcano_candidate_score, volcano_candidate_setting }
}
