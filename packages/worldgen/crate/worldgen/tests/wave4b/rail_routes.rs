//! 1b. Wave 6C: Macro Rail hydrography (`bridge_spans`, 0 ocean/lake intrusions, 0 longitudinal river runs!)

use super::Wave4bStats;
use fmg_worldgen::core::geo::haversine_meters;
use fmg_worldgen::core::{Route, RouteMedium, WorldState};
use fmg_worldgen::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use fmg_worldgen::gen::road_graph::lake_dry_index::LakePolygonIndex;
use fmg_worldgen::gen::road_graph::river_crossing_index::{RiverCrossingIndex, RiverWaterHit};
use std::f64::consts::PI;

type WaterIndexes<'a> = (&'a LakePolygonIndex, &'a RiverCrossingIndex, &'a RenderedDryLandIndex);

pub fn audit_rail_routes(state: &WorldState, idx: WaterIndexes<'_>, st: &mut Wave4bStats) {
    for rt in &state.routes {
        if rt.medium != RouteMedium::Rail {
            continue;
        }
        let n = rt.coordinates.len() >> 1;
        if n < 2 {
            continue;
        }
        let brs = rt.bridge_spans.as_deref().unwrap_or(&[]);
        st.total_rail_bridge_spans += brs.len();
        audit_rail_route(state, rt, idx, st);
    }
}

/// The water a rail segment runs over: metres of it, whether any is ocean or lake (not river),
/// and the first river hit.
struct SegWater {
    water_m: f64,
    ocean_or_lake: bool,
    rv_hit: Option<RiverWaterHit>,
}

fn probe_segment(a: [f64; 2], b: [f64; 2], seg_len: f64, (lake_idx, river_idx, dry_idx): WaterIndexes<'_>) -> SegWater {
    let has_hydro = river_idx.bbox_has_hydro(a, b, 0.0);
    let probes = ((seg_len / 12.0).ceil() as usize).clamp(3, 256);
    let mut out = SegWater { water_m: 0.0, ocean_or_lake: false, rv_hit: None };
    let step_m = seg_len / probes as f64;
    for s in 1..probes {
        let t = s as f64 / probes as f64;
        let px = a[0] + (b[0] - a[0]) * t;
        let py = a[1] + (b[1] - a[1]) * t;
        let rv = if has_hydro { river_idx.query_river_water(px, py, 0.0, 10.0) } else { None };
        if let Some(h) = rv {
            out.water_m += step_m;
            if out.rv_hit.is_none() {
                out.rv_hit = Some(h);
            }
        } else if lake_idx.point_in_any_lake(px, py) || !dry_idx.is_dry_land(px, py) {
            out.water_m += step_m;
            // A bar inside a river's banks is neither sea nor lake: a bridge may stand on it.
            let sea_or_lake = lake_idx.point_in_any_lake(px, py) || !dry_idx.is_land_not_ocean_or_lake(px, py);
            if sea_or_lake && river_idx.query_river_water(px, py, 20.0, 10.0).is_none() {
                out.ocean_or_lake = true;
            }
        }
    }
    out
}

/// A rail route's run along river water: metres, widest river, parallelism-weighted metres.
#[derive(Default)]
struct WetRun {
    m: f64,
    max_w: f64,
    par_w: f64,
}

fn audit_rail_route(state: &WorldState, rt: &Route, idx: WaterIndexes<'_>, st: &mut Wave4bStats) {
    let r = state.meta.planet_radius_meters;
    let n = rt.coordinates.len() >> 1;
    let tun = rt.tunnel_spans.as_deref().unwrap_or(&[]);
    let brs = rt.bridge_spans.as_deref().unwrap_or(&[]);
    let in_tun = |k: usize| tun.iter().any(|&[s, e]| k >= s as usize && k < e as usize);
    let in_br = |k: usize| brs.iter().any(|&[s, e]| k >= s as usize && k < e as usize);
    let mut run = WetRun::default();
    let (mut flagged_ocean, mut flagged_unbridged, mut flagged_long) = (false, false, false);
    for k in 0..n - 1 {
        if in_tun(k) {
            run = WetRun::default();
            continue;
        }
        let a = [rt.coordinates[k * 2] as f64, rt.coordinates[k * 2 + 1] as f64];
        let b = [rt.coordinates[(k + 1) * 2] as f64, rt.coordinates[(k + 1) * 2 + 1] as f64];
        let seg = probe_segment(a, b, haversine_meters(a[0], a[1], b[0], b[1], r), idx);
        if seg.ocean_or_lake && !flagged_ocean {
            st.rail_longitudinal_or_ocean_intrusions.push(format!("rail#{} ocean/lake @ seg {k}/{} ({:.4},{:.4})", rt.id, n - 1, a[0], a[1]));
            flagged_ocean = true;
        }
        let seg_water_m = seg.water_m;
        if seg_water_m >= 10.0 && !in_br(k) && !flagged_unbridged {
            st.unbridged_rail_river_crossings.push(format!("rail#{} seg {k}/{} water={seg_water_m:.1}m ({:.4},{:.4})", rt.id, n - 1, a[0], a[1]));
            flagged_unbridged = true;
        }
        if let Some(h) = seg.rv_hit {
            let is_longitudinal = extend_wet_run(&mut run, (a, b), &h, seg_water_m, r);
            if !flagged_long && is_longitudinal {
                let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
                let (wet_run_m, wet_max_w, avg_par) = (run.m, run.max_w, run.par_w / run.m.max(1.0));
                st.rail_longitudinal_or_ocean_intrusions.push(format!(
                    "rail#{} longitudinal={wet_run_m:.0}m w={wet_max_w:.0}m par={avg_par:.2} @ ({:.4},{:.4})",
                    rt.id, mid[0], mid[1]
                ));
                flagged_long = true;
            }
        } else {
            run = WetRun::default();
        }
    }
}

/// Adds a river-wet segment to the run; whether the run is now a longitudinal river run.
fn extend_wet_run(run: &mut WetRun, (a, b): ([f64; 2], [f64; 2]), h: &RiverWaterHit, seg_water_m: f64, r: f64) -> bool {
    let m_lat_rail = r * PI / 180.0;
    let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let m_lon_r = m_lat_rail * (mid[1] * PI / 180.0).cos().max(0.15);
    let sdx = (b[0] - a[0]) * m_lon_r;
    let sdy = (b[1] - a[1]) * m_lat_rail;
    let sl = fmg_worldgen::math::len2(sdx, sdy).max(1e-6);
    let par = ((sdx / sl) * h.tangent[0] + (sdy / sl) * h.tangent[1]).abs();
    run.m += seg_water_m;
    run.par_w += par * seg_water_m;
    run.max_w = run.max_w.max(h.width_m);
    let avg_par = run.par_w / run.m.max(1.0);
    run.m > (run.max_w * 2.4).max(220.0) && avg_par > 0.72
}
