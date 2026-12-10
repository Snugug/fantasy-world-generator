//! Main-stem river evolution stage: drainage-order sorting, two-scale non-periodic HK meandering,
//! acute tangential confluences, and handoff to `step3_finalize`.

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
use super::terrain_surface::HydroSurface;
use crate::core::{haversine_meters, River, RiverMouthKind, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::TerrainGround;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use fmg_js::jsb::Float32Array;
use fmg_js::{fround, max};

/// Synthesizes realistic meandering, branching, deltaic, estuarine, and waterfall rivers.
/// Assumes `state.waterbodies` and initial `state.landmass_polygons` are already extracted.
pub fn hydrology_step3(state: &mut WorldState, mb: &mut HydrologyMajorBasins, cr: &mut HydrologyCellRunoff) {
    let n = mb.n;
    let tg = TerrainGround::new();

    // Sort river sources descending by downstream mouth flux, then path length, then elevation
    // so major continental trunks always claim the main valley before tributaries.
    let mut source_ranks: Vec<(usize, f64, usize, f64)> = cr
        .sources
        .iter()
        .map(|&src| {
            let mut cur = src as i32;
            let mut max_q = state.cells.runoff_flux[src] as f64;
            let mut hops = 0usize;
            while cur >= 0 && hops < n {
                let u = cur as usize;
                if state.cells.waterbody_id[u] != -1 || (state.cells.elevation_meters[u] as f64) < 0.0 {
                    break;
                }
                max_q = max_q.max(state.cells.runoff_flux[u] as f64);
                cur = cr.downhill[u];
                hops += 1;
            }
            (src, max_q, hops, mb.filled[src])
        })
        .collect();
    source_ranks.sort_by(|a, b| {
        b.1.total_cmp(&a.1)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| b.3.total_cmp(&a.3))
            .then_with(|| a.0.cmp(&b.0))
    });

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
            cr.previously_visited.copy_from_slice(&cr.visited_river_cell);
            let mut raw_chain: Vec<usize> = Vec::new();
            let mut cur: i64 = src as i64;
            let mut mouth_wid: i32 = -1;
            let mut terminal_pt: Option<Point2D> = None;
            let mut terminal_flux = cells.runoff_flux[src] as f64;
            let mut hit_confluence = false;
            let mut guard = 0usize;

            while cur >= 0
                && cells.waterbody_id[cur as usize] == -1
                && cells.elevation_meters[cur as usize] as f64 >= 0.0
                && guard < n
            {
                guard += 1;
                let cu = cur as usize;
                raw_chain.push(cu);
                cr.visited_river_cell[cu] = 1;

                let nxt = cr.downhill[cu];
                if nxt < 0 {
                    break;
                }
                let nx = nxt as usize;
                let nxt_wid = cells.waterbody_id[nx];
                let midpoint_or_avg = |a: usize, b: usize| -> Point2D {
                    match get_shared_voronoi_edge(mesh, a, b) {
                        Some(edge) => edge.midpoint,
                        None => [
                            (mesh.cell_lon[a] as f64 + mesh.cell_lon[b] as f64) * 0.5,
                            (mesh.cell_lat[a] as f64 + mesh.cell_lat[b] as f64) * 0.5,
                        ],
                    }
                };
                if nxt_wid >= 1 {
                    mouth_wid = nxt_wid;
                    terminal_pt = Some(midpoint_or_avg(cu, nx));
                    terminal_flux = cells.runoff_flux[cu] as f64;
                    break;
                }
                if nxt_wid == 0 || (cells.elevation_meters[nx] as f64) < 0.0 {
                    mouth_wid = 0;
                    terminal_pt = Some(midpoint_or_avg(cu, nx));
                    terminal_flux = cells.runoff_flux[cu] as f64;
                    break;
                }
                if cr.previously_visited[nx] == 1 {
                    raw_chain.push(nx);
                    mouth_wid = -1;
                    hit_confluence = true;
                    terminal_pt = None;
                    break;
                }
                cur = nxt as i64;
            }

            let chain = clean_river_cell_chain(
                mesh,
                &raw_chain,
                &cr.in_river_count,
                &cr.previously_visited,
                &mut cr.visited_river_cell,
            );
            if chain.len() < 2 || (chain.len() == 2 && terminal_pt.is_none()) {
                continue;
            }

            let source_lake_wid = cr.lake_outlet_wid.get(&chain[0]).copied();
            let is_lake_outlet = source_lake_wid.is_some();
            let mut valley_pts: Vec<Point2D> = Vec::with_capacity(chain.len() + 2);
            let mut valley_hints: Vec<usize> = Vec::with_capacity(chain.len() + 2);
            let mut valley_flux: Vec<f64> = Vec::with_capacity(chain.len() + 2);
            let mut run_q = 0.0;

            if let Some(lake_wid) = source_lake_wid {
                run_q = cells.runoff_flux[chain[0]] as f64;
                let c0_pt = [mesh.cell_lon[chain[0]] as f64, mesh.cell_lat[chain[0]] as f64];
                let sill_pt = cr.lake_outlet_start_pt.get(&chain[0]).copied().unwrap_or(c0_pt);
                // Snap the lake outlet start directly onto the lake's ACTUAL rendered polygon ring!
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
                // Offset non-lake springs organically onto an uphill ridge flank inside the source
                // cell (never pinned dead-center on the Voronoi centroid right under forest labels!).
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

            let macro_ds = (surf.avg_cell_spacing_m * 0.16).clamp(1150.0, 2200.0);
            let (mut pts, mut flux) = resample_river_uniform(&surf, &valley_pts, &valley_flux, macro_ds, 800);
            // Gently relax Voronoi corners without flattening genuine valley bends before HK evolution.
            super::meander_evolution::smooth_centerline_dry(&surf, &mut pts, 5, 0.34);
            let valley_axis_a = pts.clone();
            let valley_elev_a: Vec<f64> = valley_axis_a.iter().map(|&p| surf.sample_elev(p[0], p[1])).collect();
            let mut excised_oxbows = run_hk_meander_stage(
                &surf,
                &grid,
                &mut pts,
                &mut flux,
                &valley_axis_a,
                &valley_elev_a,
                h_source,
                is_lake_outlet,
                32,
                (macro_ds * 1.7).max(3000.0),
                23.0,
                1.05,
                Some(macro_ds),
            );

            let (mut pts, mut flux) = refine_adaptive(&surf, &pts, &flux);
            let valley_axis_b = pts.clone();
            let valley_elev_b: Vec<f64> = valley_axis_b.iter().map(|&p| surf.sample_elev(p[0], p[1])).collect();
            let fine_oxbows = run_hk_meander_stage(
                &surf,
                &grid,
                &mut pts,
                &mut flux,
                &valley_axis_b,
                &valley_elev_b,
                h_source,
                is_lake_outlet,
                8,
                1450.0,
                11.0,
                0.28,
                None,
            );
            excised_oxbows.extend(fine_oxbows);

            let mut parent_river_id = None;
            let mut confluence_vertex_index = None;
            if hit_confluence {
                let approx = *pts.last().unwrap();
                if let Some(conf) = attach_acute_confluence(&surf, &grid, &cr.rivers, &mut pts, &mut flux, approx) {
                    parent_river_id = Some(conf.parent_river_id);
                    confluence_vertex_index = Some(conf.confluence_vertex_index);
                }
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
            if path_len_m < 5000.0 {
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
                excised_oxbows,
            });
        }
    }

    finalize_evolved_rivers(state, &tg, mb, cr, evolved, &pending_deltas, river_nav_threshold);
}
