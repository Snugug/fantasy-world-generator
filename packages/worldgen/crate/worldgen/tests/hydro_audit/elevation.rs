//! 5. Monotonic elevation (discrete Voronoi + continuous TerrainGround) on main stem & channels.

use super::{World, WorldAuditReport};
use fmg_worldgen::core::terrain_surface::ground_candidates_of::ground_candidates_of;
use fmg_worldgen::gen::spline::Point2D;
use fmg_worldgen::gen::terrain_ground::ground_elevation_at;
use fmg_worldgen::gen::voronoi_geom::find_nearest_cell;

/// Walks `poly_pts` downstream, counting cell and ground elevation rises over the running low.
pub(super) fn check_elev_mono(w: &World<'_>, river_id: u32, poly_pts: &[Point2D], rep: &mut WorldAuditReport) {
    let (state, tg) = (w.state, &w.tg);
    let mut run_cell = f64::INFINITY;
    let mut run_ground = f64::INFINITY;
    let mut hint = 0usize;
    for &p in poly_pts {
        hint = find_nearest_cell(&state.mesh, p[0], p[1], hint as f64);
        if state.cells.waterbody_id[hint] != -1 {
            continue;
        }
        let ce = state.cells.elevation_meters[hint] as f64;
        if ce < 0.0 {
            continue;
        }
        if run_cell.is_infinite() {
            run_cell = ce;
        } else if ce > run_cell + 0.02 {
            rep.cell_uphill_violations += 1;
            rep.max_cell_uphill_m = rep.max_cell_uphill_m.max(ce - run_cell);
        } else {
            run_cell = ce;
        }
        let ge = ground_elevation_at(tg, state, p[0], p[1]);
        if ge >= 0.0 {
            if run_ground.is_infinite() {
                run_ground = ge;
            } else if ge > run_ground + 1.05 {
                if rep.ground_uphill_violations < 3 {
                    ground_uphill_diag(w, (river_id, hint, p), (ce, ge, run_ground));
                }
                rep.ground_uphill_violations += 1;
                rep.max_ground_uphill_m = rep.max_ground_uphill_m.max(ge - run_ground);
            } else {
                run_ground = ge;
            }
        }
    }
}

/// Prints the ground candidates around `p` that stand above the running ground low.
fn ground_uphill_diag(w: &World<'_>, (river_id, hint, p): (u32, usize, Point2D), (ce, ge, run_ground): (f64, f64, f64)) {
    let state = w.state;
    let grd = w.tg.get(state);
    let cands = ground_candidates_of(state, &grd.field, hint as u32, &grd.table);
    let mut hi = Vec::new();
    for e in &cands.entries {
        let nb = e.id as usize;
        let dx = p[0] - e.cx as f64;
        let dy = p[1] - e.cy as f64;
        let rad = e.r as f64;
        let d = fmg_worldgen::math::len2(dx, dy);
        let h0 = e.h0 as f64;
        let pl = h0 + e.gx as f64 * dx + e.gy as f64 * dy;
        if d < rad && (h0 > run_ground + 0.5 || pl > run_ground + 0.5) {
            hi.push(format!("nb={nb}(wb={} h0={h0:.1} pl={pl:.1} d/r={:.2})", state.cells.waterbody_id[nb], d / rad));
        }
    }
    eprintln!("  [gndUp diag] r={} c={hint} ce={ce:.2} ge={ge:.2} run={run_ground:.2} hi={hi:?}", river_id);
}
