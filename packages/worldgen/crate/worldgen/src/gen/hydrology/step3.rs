//! Port of packages/generator/src/hydrology/step3.ts.

use super::cell_runoff::HydrologyCellRunoff;
use super::fractal_displace_chain::{clamp, SYLLABLES_A, SYLLABLES_B};
use super::major_basins::HydrologyMajorBasins;
use super::sanitize_river_polyline::{clean_river_cell_chain, is_dry_land_at_float32, sanitize_river_polyline};
use crate::core::{haversine_meters, River, WorldState};
use crate::gen::spline::{sample_centripetal_catmull_rom_spans, Point2D};
use crate::gen::voronoi_geom::{get_shared_voronoi_edge, CellGridCache};
use fmg_js::jsb::Typed;
use fmg_js::math::hypot2;
use fmg_js::{fround, max, min};

/// Part of `generateHydrology`: Set-up.
pub fn hydrology_step3(state: &mut WorldState, mb: &mut HydrologyMajorBasins, cr: &mut HydrologyCellRunoff, cache: &mut CellGridCache) {
    let WorldState { meta, mesh, cells, .. } = state;
    let n = mb.n;
    let rng = &mut mb.rng;
    for si in 0..cr.sources.len() {
        let src = cr.sources[si];
        if cells.waterbody_id[src] != -1 || (cells.elevation_meters[src] as f64) < 0.0 {
            continue;
        }

        cr.previously_visited.copy_from_slice(&cr.visited_river_cell);
        let mut raw_chain: Vec<usize> = Vec::new();
        let mut cur: i64 = src as i64;
        let mut mouth_wid: i32 = 0;
        let mut terminal_pt: Option<Point2D> = None;
        let mut terminal_flux = cells.runoff_flux[src] as f64;
        let mut guard = 0usize;

        while cur >= 0 && cells.waterbody_id[cur as usize] == -1 && cells.elevation_meters[cur as usize] as f64 >= 0.0 && {
            let g = guard;
            guard += 1;
            g < n
        } {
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
                mouth_wid = 0;
                terminal_pt = None;
                break;
            }

            cur = nxt as i64;
        }

        let chain =
            clean_river_cell_chain(mesh, &raw_chain, &cr.in_river_count, &cr.previously_visited, &mut cr.visited_river_cell);

        if chain.len() < 2 || (chain.len() == 2 && terminal_pt.is_none()) {
            continue;
        }

        let mut control_pts: Vec<Point2D> = Vec::new();
        let mut control_hints: Vec<usize> = Vec::new();
        let mut control_flux: Vec<f64> = Vec::new();
        let mut running_discharge = 0.0;
        let phase_sign = if rng.next() < 0.5 { 1.0 } else { -1.0 };

        if let Some(&sill_start) = cr.lake_outlet_start_pt.get(&chain[0]) {
            running_discharge = cells.runoff_flux[chain[0]] as f64;
            control_pts.push(sill_start);
            control_hints.push(chain[0]);
            control_flux.push(running_discharge);
        }

        let cell_pt = |c: usize| -> Point2D { [mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64] };
        let turn_cos_at_node = |idx: usize| -> f64 {
            if idx == 0 {
                return 1.0;
            }
            let p_prev = cell_pt(chain[idx - 1]);
            let p_cur = cell_pt(chain[idx]);
            let p_next: Option<Point2D> = if idx + 1 < chain.len() { Some(cell_pt(chain[idx + 1])) } else { terminal_pt };
            let Some(p_next) = p_next else { return 1.0 };
            let ux = p_cur[0] - p_prev[0];
            let uy = p_cur[1] - p_prev[1];
            let vx = p_next[0] - p_cur[0];
            let vy = p_next[1] - p_cur[1];
            let lu = hypot2(ux, uy);
            let lv = hypot2(vx, vy);
            if lu < 1e-7 || lv < 1e-7 {
                return 1.0;
            }
            clamp((ux * vx + uy * vy) / (lu * lv), -1.0, 1.0)
        };

        for i in 0..chain.len() {
            let cid = chain[i];
            let lon = mesh.cell_lon[cid] as f64;
            let lat = mesh.cell_lat[cid] as f64;
            running_discharge = max(running_discharge, cells.runoff_flux[cid] as f64);
            control_pts.push([lon, lat]);
            control_hints.push(cid);
            control_flux.push(running_discharge);

            if i < chain.len() - 1 {
                let nid = chain[i + 1];
                let n_lon = mesh.cell_lon[nid] as f64;
                let n_lat = mesh.cell_lat[nid] as f64;
                let edge = get_shared_voronoi_edge(mesh, cid, nid);
                let elev = cells.elevation_meters[cid] as f64;
                let base_meander_amp = if elev < 250.0 {
                    0.28
                } else if elev < 750.0 {
                    0.17
                } else {
                    0.08
                };
                let cos_turn = min(turn_cos_at_node(i), turn_cos_at_node(i + 1));
                let turn_damp = clamp((1.0 + cos_turn) * 0.5, 0.1, 1.0);
                let meander_amp = base_meander_amp * turn_damp;
                let side = (if i % 2 == 0 { 1.0 } else { -1.0 }) * phase_sign;

                let mut mid_pt: Option<Point2D> = None;
                if let Some(edge) = edge {
                    let t = clamp(0.5 + side * meander_amp * (0.65 + 0.35 * rng.next()), 0.18, 0.82);
                    let ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
                    let ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
                    let cand_lon = ex * 0.72 + (lon + n_lon) * 0.5 * 0.28;
                    let cand_lat = ey * 0.72 + (lat + n_lat) * 0.5 * 0.28;
                    let seg_dx = n_lon - lon;
                    let seg_dy = n_lat - lat;
                    let fwd1 = (cand_lon - lon) * seg_dx + (cand_lat - lat) * seg_dy;
                    let fwd2 = (n_lon - cand_lon) * seg_dx + (n_lat - cand_lat) * seg_dy;
                    if fwd1 > 0.0 && fwd2 > 0.0 && is_dry_land_at_float32(mesh, cells, cache, cand_lon, cand_lat, cid) {
                        mid_pt = Some([cand_lon, cand_lat]);
                    } else {
                        let safe_lon = edge.midpoint[0] * 0.85 + (lon + n_lon) * 0.5 * 0.15;
                        let safe_lat = edge.midpoint[1] * 0.85 + (lat + n_lat) * 0.5 * 0.15;
                        if is_dry_land_at_float32(mesh, cells, cache, safe_lon, safe_lat, cid) {
                            mid_pt = Some([safe_lon, safe_lat]);
                        }
                    }
                } else {
                    let cand_lon = (lon + n_lon) * 0.5;
                    let cand_lat = (lat + n_lat) * 0.5;
                    if is_dry_land_at_float32(mesh, cells, cache, cand_lon, cand_lat, cid) {
                        mid_pt = Some([cand_lon, cand_lat]);
                    }
                }

                if let Some(mp) = mid_pt {
                    running_discharge = max(running_discharge, (running_discharge + cells.runoff_flux[nid] as f64) * 0.5);
                    control_pts.push(mp);
                    control_hints.push(cid);
                    control_flux.push(running_discharge);
                }
            }
        }

        if let Some(tp) = terminal_pt {
            if control_pts.len() >= 2 {
                let p_prev = control_pts[control_pts.len() - 2];
                let p_last = control_pts[control_pts.len() - 1];
                let ux = p_last[0] - p_prev[0];
                let uy = p_last[1] - p_prev[1];
                let vx = tp[0] - p_last[0];
                let vy = tp[1] - p_last[1];
                let lu = hypot2(ux, uy);
                let lv = hypot2(vx, vy);
                if lu > 1e-7 && lv > 1e-7 && (ux * vx + uy * vy) / (lu * lv) < -0.35 {
                    control_pts.pop();
                    control_hints.pop();
                    control_flux.pop();
                }
            }
            running_discharge = max(running_discharge, terminal_flux);
            control_pts.push(tp);
            control_hints.push(chain[chain.len() - 1]);
            control_flux.push(running_discharge);
        }

        if control_pts.len() < 2 {
            continue;
        }

        let spans = sample_centripetal_catmull_rom_spans(&control_pts, 4.0);
        let mut raw_coords: Vec<f64> = vec![fround(control_pts[0][0]), fround(control_pts[0][1])];
        let mut raw_discharges: Vec<f64> = vec![control_flux[0]];
        let mut cur_max_dis = control_flux[0];

        for (k, span) in spans.iter().enumerate() {
            let hint = control_hints[k];
            let f0 = control_flux[k];
            let f1 = max(f0, control_flux[k + 1]);
            let is_mouth_span = terminal_pt.is_some() && k == spans.len() - 1;

            let mut span_dry = true;
            let check_end = if is_mouth_span { span.len() as i64 - 2 } else { span.len() as i64 - 1 };
            let mut s = 1i64;
            while s <= check_end {
                let p = span[s as usize];
                if !is_dry_land_at_float32(mesh, cells, cache, p[0], p[1], hint) {
                    span_dry = false;
                    break;
                }
                s += 1;
            }

            if span_dry {
                for s in 1..span.len() {
                    let u = s as f64 / (span.len() - 1) as f64;
                    cur_max_dis = max(cur_max_dis, f0 + (f1 - f0) * u);
                    raw_coords.push(fround(span[s][0]));
                    raw_coords.push(fround(span[s][1]));
                    raw_discharges.push(cur_max_dis);
                }
            } else if !is_mouth_span {
                cur_max_dis = max(cur_max_dis, f1);
                raw_coords.push(fround(control_pts[k + 1][0]));
                raw_coords.push(fround(control_pts[k + 1][1]));
                raw_discharges.push(cur_max_dis);
            } else {
                let p_a = control_pts[k];
                let p_b = control_pts[k + 1];
                for s in 1..=3 {
                    let u = (s as f64 / 4.0) * 0.9;
                    let lx = p_a[0] + (p_b[0] - p_a[0]) * u;
                    let ly = p_a[1] + (p_b[1] - p_a[1]) * u;
                    if is_dry_land_at_float32(mesh, cells, cache, lx, ly, hint) {
                        cur_max_dis = max(cur_max_dis, f0 + (f1 - f0) * u);
                        raw_coords.push(fround(lx));
                        raw_coords.push(fround(ly));
                        raw_discharges.push(cur_max_dis);
                    }
                }
                cur_max_dis = max(cur_max_dis, f1);
                raw_coords.push(fround(p_b[0]));
                raw_coords.push(fround(p_b[1]));
                raw_discharges.push(cur_max_dis);
            }
        }

        let sanitized = sanitize_river_polyline(mesh, cells, cache, &raw_coords, &raw_discharges, chain[0]);
        let coords = sanitized.coords;
        let discharges = sanitized.discharges;

        if discharges.len() < 5 {
            continue;
        }

        let mut path_len_meters = 0.0;
        let mut i = 0usize;
        while (i as i64) < coords.len() as i64 - 2 {
            path_len_meters += haversine_meters(coords[i], coords[i + 1], coords[i + 2], coords[i + 3], meta.planet_radius_meters);
            i += 2;
        }
        if path_len_meters < 5000.0 {
            continue;
        }

        let id = cr.next_river_id;
        cr.next_river_id += 1;
        let a = *rng.pick(SYLLABLES_A);
        let b = *rng.pick(SYLLABLES_B);
        cr.rivers.push(River {
            id,
            name: format!("{a}{b} River"),
            coordinates: Typed(coords.iter().map(|&v| v as f32).collect()),
            discharge_at_vertex: Typed(discharges.iter().map(|&v| v as f32).collect()),
            mouth_waterbody_id: mouth_wid as u32,
            pinned: false,
        });
    }
}
