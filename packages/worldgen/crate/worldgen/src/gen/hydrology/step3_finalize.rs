//! Finalization stage of `hydrology_step3`: coastline delta progradation, waterfall detection,
//! multi-channel branching, organic deltas, and geomorphic estuaries/outlets.

use super::branching::generate_river_branching;
use super::cell_runoff::HydrologyCellRunoff;
use super::delta_network::build_organic_delta;
use super::major_basins::HydrologyMajorBasins;
use super::outlets_and_banks::build_outlets_and_trunk_polygons;
use super::river_grid::{prune_local_self_crossings, sweep_excised_oxbow_polygons, ExcisedOxbow};
use super::terrain_surface::HydroSurface;
use super::waterfalls::detect_waterfalls;
use crate::core::{River, RiverMouthKind, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::jsb::Float32Array;
use rustc_hash::FxHashMap;

pub struct EvolvedMainStem {
    pub id: u32,
    pub name: String,
    pub pts: Vec<Point2D>,
    pub flux: Vec<f64>,
    pub widths: Vec<f64>,
    pub slopes: Vec<f64>,
    pub source_lake_wid: Option<i32>,
    pub mouth_wid: i32,
    pub mouth_kind: RiverMouthKind,
    pub parent_river_id: Option<u32>,
    pub confluence_vertex_index: Option<u32>,
    pub excised_oxbows: Vec<ExcisedOxbow>,
}

/// Progrades delta coastlines, detects waterfalls, and populates secondary channels, estuaries,
/// deltas, and unified `RiverWaterPolygon`s on all evolved rivers.
pub fn finalize_evolved_rivers(
    state: &mut WorldState,
    tg: &TerrainGround,
    mb: &mut HydrologyMajorBasins,
    cr: &mut HydrologyCellRunoff,
    evolved: Vec<EvolvedMainStem>,
    _pending_deltas: &[(usize, i32)],
    river_nav_threshold: f64,
) {
    {
        let surf = HydroSurface::new(state, tg, &mb.filled, &cr.downhill, mb.hydro_seed);
        let pinned_offset = cr.rivers.len() - evolved.len();
        let mut finalized_slot_by_id: FxHashMap<u32, usize> = FxHashMap::default();

        for (ei, mut ev) in evolved.into_iter().enumerate() {
            let r_slot = pinned_offset + ei;
            if let Some(pid) = ev.parent_river_id {
                if let Some(&p_slot) = finalized_slot_by_id.get(&pid) {
                    rebind_tributary_to_finalized_parent(&surf, &cr.rivers[p_slot], &mut ev);
                }
            }
            let wf_verts: &[usize] = &[];
            let mut mouth_blends = vec![0.0_f64; ev.pts.len()];
            // Remove any tight self-crossing loop BEFORE sweeping trunk/delta water polygons!
            prune_local_self_crossings(&mut ev.pts, &mut ev.flux, &mut ev.widths, &mut mouth_blends);
            ev.slopes.resize(ev.pts.len(), 0.0005);

            let mut all_channels = Vec::new();
            let mut all_polys = Vec::new();
            let mut mouth_opening_span = None;

            let mut used_delta = false;
            let mut delta_apex_idx: Option<usize> = None;
            if ev.mouth_kind == RiverMouthKind::Delta && ev.mouth_wid >= 0 {
                let p_in = ev.pts[ev.pts.len().saturating_sub(2)];
                let p_out = *ev.pts.last().unwrap();
                let shore_pt = surf
                    .find_coastline_crossing(p_in, p_out, ev.mouth_wid)
                    .map(|(p, _, _)| p)
                    .unwrap_or(p_out);
                if let Some(delta) = build_organic_delta(
                    &surf,
                    &ev.pts,
                    &ev.flux,
                    ev.mouth_wid,
                    shore_pt,
                    river_nav_threshold,
                    &mut mb.rng,
                ) {
                    delta_apex_idx = Some(delta.apex_idx);
                    ev.pts.truncate(delta.apex_idx);
                    ev.flux.truncate(delta.apex_idx);
                    ev.widths.truncate(delta.apex_idx);
                    ev.slopes.truncate(delta.apex_idx);
                    mouth_blends.truncate(delta.apex_idx);

                    let pre_apex_flux = ev.flux.last().copied().unwrap_or(0.0);
                    ev.pts.extend(delta.main_tail_pts);
                    for f in delta.main_tail_flux {
                        // Preserve monotonic cumulative basin discharge on main stem while
                        // main_tail_widths reflects the narrower split distributary width.
                        ev.flux.push(f.max(pre_apex_flux));
                    }
                    ev.widths.extend(delta.main_tail_widths);
                    ev.slopes.resize(ev.pts.len(), 0.0005);
                    mouth_blends.extend(delta.main_tail_blends);

                    mouth_opening_span = delta.main_opening_span;
                    all_channels.extend(delta.channels);
                    all_polys.extend(delta.water_polygons);
                    used_delta = true;
                } else {
                    ev.mouth_kind = if ev.mouth_wid == 0 {
                        RiverMouthKind::Estuary
                    } else {
                        RiverMouthKind::Lake
                    };
                }
            }

            let branch_out = generate_river_branching(
                &surf,
                &mut ev.pts,
                &ev.flux,
                &mut ev.widths,
                &ev.slopes,
                wf_verts,
                river_nav_threshold,
                &mut mb.rng,
            );
            all_channels.extend(branch_out.channels);
            all_polys.extend(branch_out.water_polygons);

            let mut covered = branch_out.poly_covered;
            if let Some(apex) = delta_apex_idx {
                let tail_start = apex.min(covered.len());
                for k in tail_start..covered.len() {
                    covered[k] = true;
                }
            }
            let out = build_outlets_and_trunk_polygons(
                &surf,
                &mut ev.pts,
                &mut ev.flux,
                &mut ev.widths,
                &covered,
                ev.source_lake_wid,
                ev.mouth_wid,
                ev.mouth_kind,
                &mut mb.rng,
            );
            if !used_delta {
                mouth_blends = out.mouth_blends;
                mouth_opening_span = out.mouth_opening_span;
            }
            all_polys.extend(out.water_polygons);
            all_polys.extend(sweep_excised_oxbow_polygons(&surf, &ev.excised_oxbows, &ev.pts));

            // Eliminate any sharp reversal fold or apex self-crossing introduced by delta/shoreline snapping.
            prune_reversal_folds(&surf, &mut ev.pts, &mut ev.flux, &mut ev.widths, &mut mouth_blends);
            prune_local_self_crossings(&mut ev.pts, &mut ev.flux, &mut ev.widths, &mut mouth_blends);

            let mut coords_f32 = Vec::with_capacity(ev.pts.len() * 2);
            for p in &ev.pts {
                coords_f32.push(p[0] as f32);
                coords_f32.push(p[1] as f32);
            }
            let has_blend = mouth_blends.iter().any(|&b| b > 0.005);

            cr.rivers[r_slot] = River {
                id: ev.id,
                name: ev.name,
                coordinates: Float32Array::from(coords_f32),
                discharge_at_vertex: Float32Array::from(ev.flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
                width_meters_at_vertex: Some(Float32Array::from(ev.widths.iter().map(|&v| v as f32).collect::<Vec<_>>())),
                mouth_blend_at_vertex: if has_blend {
                    Some(Float32Array::from(mouth_blends.iter().map(|&v| v as f32).collect::<Vec<_>>()))
                } else {
                    None
                },
                mouth_waterbody_id: ev.mouth_wid,
                mouth_kind: Some(ev.mouth_kind),
                mouth_opening_span,
                parent_river_id: ev.parent_river_id,
                confluence_vertex_index: ev.confluence_vertex_index,
                channels: if all_channels.is_empty() { None } else { Some(all_channels) },
                water_polygons: if all_polys.is_empty() { None } else { Some(all_polys) },
                pinned: false,
            };
            finalized_slot_by_id.insert(ev.id, r_slot);
        }
    }

    // Incise finalized river valleys FIRST, then detect waterfalls directly on the FINAL river
    // vertices so every waterfall sits strictly on an exact multi-dozen-meter Voronoi escarpment
    // step with zero vertex-index drift!
    incise_river_valleys(state, &cr.rivers);
    let waterfalls = {
        let surf = HydroSurface::new(state, tg, &mb.filled, &cr.downhill, mb.hydro_seed);
        detect_waterfalls(&surf, &cr.rivers)
    };
    state.set_waterfalls(waterfalls);
}

fn incise_river_valleys(state: &mut WorldState, rivers: &[River]) {
    let mesh = &state.mesh;
    let n_cells = mesh.cell_count as usize;
    if n_cells == 0 {
        return;
    }
    let bounds = &state.meta.bounds;
    let cols = 64usize;
    let rows = 48usize;
    let inv_dx = cols as f64 / (bounds.max_lon - bounds.min_lon).max(1e-6);
    let inv_dy = rows as f64 / (bounds.max_lat - bounds.min_lat).max(1e-6);
    let mut seed_grid = vec![0usize; cols * rows];
    for c in 0..n_cells {
        let gx = (((mesh.cell_lon[c] as f64 - bounds.min_lon) * inv_dx).floor() as isize).clamp(0, (cols - 1) as isize) as usize;
        let gy = (((mesh.cell_lat[c] as f64 - bounds.min_lat) * inv_dy).floor() as isize).clamp(0, (rows - 1) as isize) as usize;
        seed_grid[gy * cols + gx] = c;
    }

    for rv in rivers {
        let vc = rv.coordinates.len() / 2;
        if vc < 3 {
            continue;
        }
        let mut running_min = f32::INFINITY;
        let mut last_c = usize::MAX;
        for vi in 0..vc {
            let lon = rv.coordinates[vi * 2] as f64;
            let lat = rv.coordinates[vi * 2 + 1] as f64;
            let hint = if last_c != usize::MAX {
                last_c
            } else {
                let gx = (((lon - bounds.min_lon) * inv_dx).floor() as isize).clamp(0, (cols - 1) as isize) as usize;
                let gy = (((lat - bounds.min_lat) * inv_dy).floor() as isize).clamp(0, (rows - 1) as isize) as usize;
                seed_grid[gy * cols + gx]
            };
            let c = crate::gen::voronoi_geom::find_nearest_cell(mesh, lon, lat, hint as f64);
            last_c = c;
            if state.cells.waterbody_id[c] != -1 {
                continue;
            }
            let e = state.cells.elevation_meters[c];
            if e < 0.0 {
                continue;
            }
            if running_min.is_infinite() {
                running_min = e;
            } else if e > running_min {
                let carved = running_min.max(1.0);
                state.cells.elevation_meters[c] = carved;
            } else {
                running_min = e;
            }
        }
    }
}

/// Re-snaps a tributary's terminal vertex onto the parent river's already-finalized coordinates
/// (after any parent delta truncation, outlet snap, or reversal-fold pruning) so the confluence
/// gap is always 0 m and `confluence_vertex_index` is exact.
fn rebind_tributary_to_finalized_parent(surf: &HydroSurface<'_>, parent: &River, ev: &mut EvolvedMainStem) {
    let pv_count = parent.coordinates.len() / 2;
    if pv_count < 2 || ev.pts.len() < 2 {
        return;
    }
    let tip = *ev.pts.last().unwrap();
    let mut best_vi = 1usize;
    let mut best_d = f64::INFINITY;
    for vi in 1..pv_count {
        let pp = [parent.coordinates[vi * 2] as f64, parent.coordinates[vi * 2 + 1] as f64];
        let d = surf.dist_m(tip, pp);
        if d < best_d {
            best_d = d;
            best_vi = vi;
        }
    }
    let snapped = [parent.coordinates[best_vi * 2] as f64, parent.coordinates[best_vi * 2 + 1] as f64];
    ev.confluence_vertex_index = Some(best_vi as u32);
    *ev.pts.last_mut().unwrap() = snapped;
}

fn prune_reversal_folds(
    surf: &HydroSurface<'_>,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    blends: &mut Vec<f64>,
) {
    let mut changed = true;
    let mut passes = 0usize;
    while changed && passes < 8 && pts.len() >= 4 {
        changed = false;
        passes += 1;
        let mut i = 1usize;
        while i + 1 < pts.len() {
            let a = pts[i - 1];
            let b = pts[i];
            let c = pts[i + 1];
            let m_lon = surf.m_per_deg_lon(b[1]);
            let ax = (b[0] - a[0]) * m_lon;
            let ay = (b[1] - a[1]) * surf.m_per_deg_lat;
            let bx = (c[0] - b[0]) * m_lon;
            let by = (c[1] - b[1]) * surf.m_per_deg_lat;
            let la = (ax * ax + ay * ay).sqrt();
            let lb = (bx * bx + by * by).sqrt();
            let is_fold = la < 1.0 || lb < 1.0 || (ax * bx + ay * by) / (la * lb) <= -0.78;
            if is_fold {
                pts.remove(i);
                flux.remove(i);
                widths.remove(i);
                if i < blends.len() {
                    blends.remove(i);
                }
                changed = true;
                if i > 1 {
                    i -= 1;
                }
            } else {
                i += 1;
            }
        }
    }
    // Re-enforce monotonic cumulative discharge after any vertex removal.
    for i in 1..flux.len() {
        if flux[i] < flux[i - 1] {
            flux[i] = flux[i - 1];
        }
    }
}
