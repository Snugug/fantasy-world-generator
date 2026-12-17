//! Port of packages/generator/src/tectonics/sculpt-belt-ranges.ts.

use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use crate::core::{LandmassTemplate as T, TectonicCrustKind};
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

impl<'g, 'm> TectonicTopologyFindNearestCell<'g, 'm> {
    /// `sculptBeltRanges(beltMask, peakRange, maxRanges, minSpan, volcSettingCode, saltOffset)`.
    #[allow(clippy::too_many_arguments)]
    fn sculpt_belt_ranges(
        &mut self,
        belt_mask: &[u8],
        peak_range: [f64; 2],
        max_ranges: u32,
        min_span: f64,
        volc_setting_code: u8,
        salt_offset: f64,
        volc_score: &mut [f32],
        volc_setting: &mut [u8],
    ) -> u32 {
        let n = self.n;
        let mesh = self.mesh;
        let orog = self.regime.orogeny_scale;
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
            if max_d < min_span {
                continue;
            }

            let mid_x = 0.5 * (cx(end_a) + cx(end_b));
            let mid_y = 0.5 * (cy(end_a) + cy(end_b));
            let dx = cx(end_b) - cx(end_a);
            let dy = cy(end_b) - cy(end_a);
            let bend = self.rng.range(-0.14, 0.14);
            let wp_cell = self.find_nearest_cell(mid_x - dy * bend, mid_y + dx * bend, Some(comp));

            let mut used = FxHashSet::default();
            let mut spine = self.walk_spine(end_a, wp_cell, &mut used, true, Some(belt_mask));
            let s2 = self.walk_spine(wp_cell, end_b, &mut used, true, Some(belt_mask));
            spine.extend_from_slice(&s2[1..]);
            if spine.len() >= 4 {
                let peak = self.rng.range(peak_range[0], peak_range[1]) * orog;
                self.sculpt_tectonic_ridge(
                    &spine,
                    peak,
                    salt_offset + built as f64,
                    true,
                    volc_setting_code,
                    volc_score,
                    volc_setting,
                );
                used_plates_for_call.insert(dom_plate);
                built += 1;
            }
        }
        built
    }
}

/// Part of `generateTectonicTopology`: `volcanoCandidateScore`, `volcanoCandidateSetting`, `orog`, `sculptBeltRanges`, ... .
pub fn tectonic_topology_sculpt_belt_ranges(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) -> TectonicTopologySculptBeltRanges {
    let n = ctx.n;
    let tpl = ctx.tpl;
    let is_cont = tpl == T::Continents || tpl == T::Continent;
    // --- 4B. Sculpt sharp branching FMG Mountain Ranges guided by REAL tectonic boundaries! ---
    let mut volcano_candidate_score = vec![0f32; n];
    let mut volcano_candidate_setting = vec![0u8; n];
    let orog = ctx.regime.orogeny_scale;
    // 1) Leading-edge inland subduction cordilleras
    let mut sub_belt_mask = vec![0u8; n];
    for c in 0..n {
        let d = ctx.fields.sub_cont_field.dist[c] as f64;
        if ctx.args.gen.h[c] as f64 >= 20.5 && d >= 0.038 && d <= 0.160 {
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
    let sub_ranges_built = ctx.sculpt_belt_ranges(
        &sub_belt_mask,
        if tpl == T::Pangea { [40.0, 54.0] } else { [46.0, 62.0] },
        if tpl == T::Pangea { 1 } else { 4 },
        0.09,
        1,
        10.0,
        &mut volcano_candidate_score,
        &mut volcano_candidate_setting,
    );
    // 2) Continent-continent collision sutures (Himalayan/Alpine spines)
    let mut coll_belt_mask = vec![0u8; n];
    for c in 0..n {
        if ctx.args.gen.h[c] as f64 >= 20.0 && ctx.fields.collision_field.dist[c] as f64 <= 0.085 {
            coll_belt_mask[c] = 1;
        }
    }
    let coll_ranges_built = ctx.sculpt_belt_ranges(
        &coll_belt_mask,
        if tpl == T::Pangea { [52.0, 68.0] } else { [50.0, 66.0] },
        3,
        0.08,
        0,
        30.0,
        &mut volcano_candidate_score,
        &mut volcano_candidate_setting,
    );
    // 3) Ancient craton interior ranges
    let target_interior_ranges = if tpl == T::OldWorld && sub_ranges_built + coll_ranges_built >= 1 {
        0
    } else if tpl == T::Pangea {
        if coll_ranges_built >= 2 {
            0
        } else {
            1
        }
    } else if sub_ranges_built + coll_ranges_built < 2 {
        3
    } else {
        1
    };
    let mut interior_built = 0;
    for pi in 0..ctx.plates.len() {
        if interior_built >= target_interior_ranges {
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
        let mut best_a: i64 = -1;
        let mut best_b: i64 = -1;
        let mut best_d = 0.0;
        for _ in 0..30 {
            let a = land_cells[ctx.rng.int(0.0, (land_cells.len() - 1) as f64) as usize];
            let b = land_cells[ctx.rng.int(0.0, (land_cells.len() - 1) as f64) as usize];
            let d = crate::math::len2(ctx.cell_x[b] as f64 - ctx.cell_x[a] as f64, ctx.cell_y[b] as f64 - ctx.cell_y[a] as f64);
            if d >= 0.12 && d <= 0.44 && d > best_d {
                best_a = a as i64;
                best_b = b as i64;
                best_d = d;
            }
        }
        if best_a >= 0 && best_b >= 0 {
            let (ba, bb) = (best_a as usize, best_b as usize);
            let mid_x = 0.5 * (ctx.cell_x[ba] as f64 + ctx.cell_x[bb] as f64);
            let mid_y = 0.5 * (ctx.cell_y[ba] as f64 + ctx.cell_y[bb] as f64);
            let dx = ctx.cell_x[bb] as f64 - ctx.cell_x[ba] as f64;
            let dy = ctx.cell_y[bb] as f64 - ctx.cell_y[ba] as f64;
            let bend = ctx.rng.range(-0.26, 0.26);
            let wp_cell = ctx.find_nearest_cell(mid_x - dy * bend, mid_y + dx * bend, Some(&land_cells));
            let mut used = FxHashSet::default();
            let mut spine = ctx.walk_spine(ba, wp_cell, &mut used, true, None);
            let s2 = ctx.walk_spine(wp_cell, bb, &mut used, true, None);
            spine.extend_from_slice(&s2[1..]);
            let peak_rng: [f64; 2] = if sub_ranges_built + coll_ranges_built < 2 { [46.0, 62.0] } else { [26.0, 38.0] };
            let peak = ctx.rng.range(peak_rng[0], peak_rng[1]) * orog;
            ctx.sculpt_tectonic_ridge(
                &spine,
                peak,
                60.0 + interior_built as f64,
                true,
                0,
                &mut volcano_candidate_score,
                &mut volcano_candidate_setting,
            );
            interior_built += 1;
        }
    }
    // --- 4C. Tectonic ocean bathymetry, volcanic island arcs, rifts, hotspots & seismic hazard ---
    TectonicTopologySculptBeltRanges { arc_scale: ctx.regime.island_arc_scale, volcano_candidate_score, volcano_candidate_setting }
}
