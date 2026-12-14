//! Main-stem river evolution stage: drainage-order sorting, pure tributary discharge,
//! two-scale non-periodic HK meandering with uniform resampling, acute tangential confluences,
//! and handoff (with live `RiverSpatialGrid` and mutable `TerrainGround`) to `step3_finalize`.

use super::cell_runoff::HydrologyCellRunoff;
use super::confluence_join::attach_acute_confluence;
use super::fractal_displace_chain::{SYLLABLES_A, SYLLABLES_B};
use super::major_basins::HydrologyMajorBasins;
use super::meander_evolution::{
    compute_river_slopes_and_widths, refine_adaptive, relax_valley_axis, resample_river_uniform, run_hk_meander_stage,
};
use super::meander_resample::offset_spring_from_cell_center;
use super::outlets_and_banks::classify_river_mouth;
use super::river_grid::RiverSpatialGrid;
use super::sanitize_river_polyline::{clean_river_cell_chain, sanitize_river_polyline};
use super::step3_finalize::{finalize_evolved_rivers, EvolvedMainStem};
use super::step3_trace::{rank_river_sources, trace_river_cell_chain};
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_width_meters, haversine_meters, River, RiverMouthKind, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::jsb::Float32Array;
use fmg_js::{fround, max};

/// Synthesizes realistic meandering, branching, deltaic, estuarine, and waterfall rivers.
/// Assumes `state.waterbodies` and initial `state.landmass_polygons` are already extracted.
pub fn hydrology_step3(state: &mut WorldState, mb: &mut HydrologyMajorBasins, cr: &mut HydrologyCellRunoff) {
    let n = mb.n;
    let mut tg = TerrainGround::new();

    let source_ranks = rank_river_sources(state, mb, cr);

    let mut grid = RiverSpatialGrid::new(&state.meta.bounds, 64, 48);
    let mut pending_deltas: Vec<(usize, i32)> = Vec::new();
    let river_nav_threshold = 22.0;
    let mut evolved: Vec<EvolvedMainStem> = Vec::new();

    {
        let surf = HydroSurface::new(state, &tg, &mb.filled, &cr.downhill, mb.hydro_seed);
        let mesh = &state.mesh;
        let cells = &state.cells;

        for (src, _, _, _) in source_ranks {
            if cells.waterbody_id[src] != -1 || (cells.elevation_meters[src] as f64) < 0.0 {
                continue;
            }
            let src_lake_wid = cr.lake_outlet_wid.get(&src).copied();
            if cr.cell_owner_river_id[src] != 0 && src_lake_wid.is_none() {
                continue;
            }
            let traced = trace_river_cell_chain(state, cr, src, n);
            let mouth_wid = traced.mouth_wid;
            let terminal_pt = traced.terminal_pt;
            let terminal_flux = traced.terminal_flux;
            let hit_confluence = traced.hit_confluence;
            let candidate_parent_id = traced.candidate_parent_id;
            let confluence_approx_target = traced.confluence_approx_target;

            let chain = clean_river_cell_chain(mesh, &traced.raw_chain, &cr.in_river_count);
            let source_lake_wid = chain.first().and_then(|c0| cr.lake_outlet_wid.get(c0).copied());
            let is_lake_outlet = source_lake_wid.is_some();
            // Reject dry-sink stubs that reached neither a waterbody nor an owned parent river.
            if mouth_wid == -1 && !hit_confluence {
                continue;
            }
            let min_cells = if mouth_wid >= 1 || is_lake_outlet { 1 } else { 2 };
            if chain.len() < min_cells || (chain.len() < 2 && terminal_pt.is_none() && !is_lake_outlet) {
                continue;
            }
            let mut valley_pts: Vec<Point2D> = Vec::with_capacity(chain.len() + 2);
            let mut valley_hints: Vec<usize> = Vec::with_capacity(chain.len() + 2);
            let mut valley_flux: Vec<f64> = Vec::with_capacity(chain.len() + 2);
            let mut run_q = 0.0;

            if let Some(lake_wid) = source_lake_wid {
                run_q = cells.runoff_flux[chain[0]] as f64;
                let c0_pt = [mesh.cell_lon[chain[0]] as f64, mesh.cell_lat[chain[0]] as f64];
                let sill_pt = cr.lake_outlet_start_pt.get(&chain[0]).copied().unwrap_or(c0_pt);
                let lake_shore = surf
                    .find_coastline_crossing(c0_pt, sill_pt, lake_wid)
                    .map(|(p, _, _)| p)
                    .unwrap_or(sill_pt);
                valley_pts.push(lake_shore);
                valley_hints.push(chain[0]);
                valley_flux.push(run_q);
            }
            for (ci_idx, &cid) in chain.iter().enumerate() {
                run_q = max(run_q, cells.runoff_flux[cid] as f64);
                let mut pt = [mesh.cell_lon[cid] as f64, mesh.cell_lat[cid] as f64];
                if ci_idx == 0 && !is_lake_outlet {
                    pt = offset_spring_from_cell_center(&surf, cid, chain.get(1).copied());
                }
                valley_pts.push(pt);
                valley_hints.push(cid);
                valley_flux.push(run_q);
            }
            if let Some(tp) = terminal_pt {
                run_q = max(run_q, terminal_flux);
                valley_pts.push(tp);
                valley_hints.push(*chain.last().unwrap());
                valley_flux.push(run_q);
            }
            if valley_pts.len() < 2 {
                continue;
            }

            let h_source = surf.sample_elev(valley_pts[0][0], valley_pts[0][1]);
            relax_valley_axis(&surf, &mut valley_pts, &valley_hints, h_source);

            let is_ocean_mouth = mouth_wid == 0;
            let macro_ds = (surf.avg_cell_spacing_m * 0.16).clamp(1150.0, 2200.0);
            let (mut pts, mut flux) = resample_river_uniform(&surf, &valley_pts, &valley_flux, macro_ds, 800);
            super::meander_evolution::smooth_centerline_dry(&surf, &mut pts, 5, 0.34);
            let valley_axis_a = pts.clone();
            let valley_elev_a = monotonic_valley_elev(&surf, &valley_axis_a);
            // Coarse macro valley-curve HK pass: NEVER capture oxbows (eliminates coarse pretzel/coastal oxbows!).
            let _ = run_hk_meander_stage(
                &surf,
                &grid,
                &mut pts,
                &mut flux,
                &valley_axis_a,
                &valley_elev_a,
                h_source,
                is_lake_outlet,
                is_ocean_mouth,
                false,
                18,
                (macro_ds * 1.65).max(2800.0),
                18.0,
                1.05,
                Some(macro_ds),
            );

            let (mut pts, mut flux) = refine_adaptive(&surf, &pts, &flux);
            let valley_axis_b = pts.clone();
            let valley_elev_b = monotonic_valley_elev(&surf, &valley_axis_b);
            let avg_q = flux.iter().sum::<f64>() / flux.len().max(1) as f64;
            let avg_w = compute_river_width_meters(avg_q, surf.map_width_km);
            let fine_ds = (avg_w * 1.45).clamp(240.0, 340.0);
            let fine_decay = (avg_w * 1.85).max(fine_ds * 2.75).max(700.0);
            let excised_oxbows = run_hk_meander_stage(
                &surf,
                &grid,
                &mut pts,
                &mut flux,
                &valley_axis_b,
                &valley_elev_b,
                h_source,
                is_lake_outlet,
                is_ocean_mouth,
                true,
                26,
                fine_decay,
                16.0,
                1.05,
                Some(fine_ds),
            );

            let mut parent_river_id = None;
            let mut confluence_vertex_index = None;
            if hit_confluence {
                let approx = confluence_approx_target.unwrap_or_else(|| *pts.last().unwrap());
                if let Some(conf) =
                    attach_acute_confluence(&surf, &grid, &cr.rivers, &mut pts, &mut flux, approx, candidate_parent_id)
                {
                    parent_river_id = Some(conf.parent_river_id);
                    confluence_vertex_index = Some(conf.confluence_vertex_index);
                }
            }
            // Hard contract: NEVER emit an orphan confluence (`mouth_wid == -1 && parent_river_id.is_none()`)!
            if mouth_wid == -1 && parent_river_id.is_none() {
                continue;
            }

            let mut raw_coords = Vec::with_capacity(pts.len() * 2);
            for p in &pts {
                raw_coords.push(fround(p[0]));
                raw_coords.push(fround(p[1]));
            }
            let sanitized = sanitize_river_polyline(mesh, cells, &raw_coords, &flux, chain[0]);
            if sanitized.discharges.len() < 5 {
                continue;
            }
            let mut path_len_m = 0.0;
            let mut k = 0usize;
            while k + 3 < sanitized.coords.len() {
                path_len_m += haversine_meters(
                    sanitized.coords[k],
                    sanitized.coords[k + 1],
                    sanitized.coords[k + 2],
                    sanitized.coords[k + 3],
                    state.meta.planet_radius_meters,
                );
                k += 2;
            }
            let min_len_m = if is_lake_outlet {
                1200.0
            } else if mouth_wid >= 1 {
                2200.0
            } else {
                5000.0
            };
            if path_len_m < min_len_m {
                continue;
            }

            let clean_pts: Vec<Point2D> = (0..sanitized.discharges.len())
                .map(|j| [sanitized.coords[j * 2], sanitized.coords[j * 2 + 1]])
                .collect();
            let clean_flux = sanitized.discharges;
            let (_, slopes, widths) = compute_river_slopes_and_widths(&surf, &clean_pts, &clean_flux, is_lake_outlet);
            let mouth_kind = if hit_confluence {
                RiverMouthKind::Confluence
            } else {
                classify_river_mouth(&surf, &clean_pts, &clean_flux, mouth_wid)
            };

            let id = cr.next_river_id;
            cr.next_river_id += 1;
            let a = *mb.rng.pick(SYLLABLES_A);
            let b = *mb.rng.pick(SYLLABLES_B);
            let name = format!("{a}{b} River");

            // Commit atomic cell ownership ONLY AFTER river passes ALL acceptance checks!
            for &cid in &chain {
                if cr.cell_owner_river_id[cid] == 0 {
                    cr.cell_owner_river_id[cid] = id;
                }
            }
            let r_idx = cr.rivers.len();
            grid.insert_polyline(r_idx, &clean_pts);

            cr.rivers.push(River {
                id,
                name: name.clone(),
                coordinates: Float32Array::from(sanitized.coords.iter().map(|&v| v as f32).collect::<Vec<_>>()),
                discharge_at_vertex: Float32Array::from(clean_flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
                width_meters_at_vertex: Some(Float32Array::from(widths.iter().map(|&v| v as f32).collect::<Vec<_>>())),
                mouth_blend_at_vertex: None,
                mouth_waterbody_id: mouth_wid,
                mouth_kind: Some(mouth_kind),
                mouth_opening_span: None,
                source_lake_waterbody_id: source_lake_wid.map(|w| w as u32),
                source_opening_span: None,
                parent_river_id,
                confluence_vertex_index,
                channels: None,
                water_polygons: None,
                pinned: false,
            });
            if mouth_kind == RiverMouthKind::Delta && mouth_wid == 0 {
                pending_deltas.push((evolved.len(), mouth_wid));
            }
            evolved.push(EvolvedMainStem {
                id,
                name,
                pts: clean_pts,
                flux: clean_flux,
                widths,
                slopes,
                source_lake_wid,
                mouth_wid,
                mouth_kind,
                parent_river_id,
                confluence_vertex_index,
                confluence_approx_target,
                excised_oxbows,
            });
        }
    }

    finalize_evolved_rivers(state, &mut tg, mb, cr, evolved, &pending_deltas, river_nav_threshold);
}

fn monotonic_valley_elev(surf: &HydroSurface<'_>, axis: &[Point2D]) -> Vec<f64> {
    let mut out = Vec::with_capacity(axis.len());
    let mut run_min = f64::INFINITY;
    for &p in axis {
        let h = surf.sample_elev(p[0], p[1]);
        run_min = run_min.min(h);
        out.push(run_min);
    }
    out
}
