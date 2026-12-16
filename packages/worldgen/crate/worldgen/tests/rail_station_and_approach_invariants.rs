//! Multi-seed, multi-template regression tests for urban rail station siting
//! and rail approach curvature / geometry (Issue #66).

use fmg_worldgen::core::{LandmassTemplate, RouteMedium, WorldState};
use fmg_worldgen::gen::city::site_context::build_city_site_context::build_city_site_context;
use fmg_worldgen::gen::city::site_context::get_world_water_index::{CityCaches, RailStationMode};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};

fn build_world(seed: u32, template: LandmassTemplate, target_cell_count: u32) -> WorldState {
    let params = GenerateWorldParams {
        world_seed: seed,
        target_cell_count: Some(target_cell_count),
        template: Some(template),
        aspect_preset: None,
        format_id: None,
        orientation: None,
        rotation_quarter_turns: None,
        map_width_km: None,
        climate_band: None,
        temperature_offset_c: None,
        bounds: None,
        polity_count: None,
        settlement_count: None,
        world_tone: None,
        transport_tech: None,
        sea_level_offset_meters: None,
        rainfall_multiplier: None,
        key_order: Vec::new(),
    };
    generate_world(&params, &mut |_, _| {})
}

/// Resamples a 2D polyline in meters at approximately uniform `step_m` spacing
/// (keeping both endpoints) so curvature and turning-angle metrics are independent
/// of vertex density.
fn resample_polyline(pts: &[[f64; 2]], step_m: f64) -> Vec<[f64; 2]> {
    if pts.len() < 2 {
        return pts.to_vec();
    }
    let mut cum = Vec::with_capacity(pts.len());
    cum.push(0.0);
    for w in pts.windows(2) {
        let d = fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
        cum.push(cum.last().copied().unwrap_or(0.0) + d);
    }
    let total = *cum.last().unwrap_or(&0.0);
    if total < step_m {
        return vec![pts[0], *pts.last().unwrap()];
    }
    let n = (total / step_m).round().max(2.0) as usize;
    let mut out = Vec::with_capacity(n + 1);
    let mut seg = 0usize;
    for i in 0..=n {
        let target = total * (i as f64 / n as f64);
        while seg + 1 < cum.len() - 1 && cum[seg + 1] < target {
            seg += 1;
        }
        let s0 = cum[seg];
        let s1 = cum[seg + 1];
        let t = if s1 > s0 + 1e-9 { ((target - s0) / (s1 - s0)).clamp(0.0, 1.0) } else { 0.0 };
        let a = pts[seg];
        let b = pts[seg + 1];
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    out
}

/// Signed turn angle in radians in `[-PI, PI]` from `a -> b` to `b -> c`.
fn signed_turn_rad(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    let v1x = b[0] - a[0];
    let v1y = b[1] - a[1];
    let v2x = c[0] - b[0];
    let v2y = c[1] - b[1];
    let l1 = fmg_worldgen::math::len2(v1x, v1y);
    let l2 = fmg_worldgen::math::len2(v2x, v2y);
    if l1 < 1e-6 || l2 < 1e-6 {
        return 0.0;
    }
    let cross = (v1x * v2y - v1y * v2x) / (l1 * l2);
    let dot = ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0);
    cross.atan2(dot)
}

#[derive(Debug)]
struct PolylineCurvatureStats {
    max_vertex_turn_deg: f64,
    max_30m_turn_deg: f64,
    min_radius_m: f64,
    max_window_cum_turn_deg: f64,
    zigzag_count: usize,
}

fn measure_polyline_curvature(pts: &[[f64; 2]]) -> PolylineCurvatureStats {
    let mut max_vertex_turn_deg = 0.0f64;
    for w in pts.windows(3) {
        let d1 = fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
        let d2 = fmg_worldgen::math::len2(w[2][0] - w[1][0], w[2][1] - w[1][1]);
        if d1 >= 4.0 && d2 >= 4.0 {
            let deg = signed_turn_rad(w[0], w[1], w[2]).abs().to_degrees();
            max_vertex_turn_deg = max_vertex_turn_deg.max(deg);
        }
    }

    let step = 30.0;
    let resampled = resample_polyline(pts, step);
    let mut turns: Vec<f64> = Vec::new();
    let mut max_30m_turn_deg = 0.0f64;
    let mut min_radius_m = f64::INFINITY;
    for w in resampled.windows(3) {
        let t_rad = signed_turn_rad(w[0], w[1], w[2]);
        let abs_t = t_rad.abs();
        turns.push(t_rad);
        max_30m_turn_deg = max_30m_turn_deg.max(abs_t.to_degrees());
        if abs_t > 1e-4 {
            let chord = 0.5 * (fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]) + fmg_worldgen::math::len2(w[2][0] - w[1][0], w[2][1] - w[1][1]));
            let r = chord / (2.0 * (abs_t * 0.5).sin().max(1e-6));
            min_radius_m = min_radius_m.min(r);
        }
    }

    // Cumulative turning angle inside any 300 m sliding window (10 steps of 30 m)
    let mut max_window_cum_turn_deg = 0.0f64;
    let win = 10usize;
    for i in 0..turns.len() {
        let end = (i + win).min(turns.len());
        let sum_abs: f64 = turns[i..end].iter().map(|t| t.abs().to_degrees()).sum();
        max_window_cum_turn_deg = max_window_cum_turn_deg.max(sum_abs);
    }

    // Zigzag: two sharp opposite-sign turns (> 20 deg over 30 m) within 120 m (4 steps)
    let mut zigzag_count = 0usize;
    for i in 0..turns.len() {
        let ti = turns[i].to_degrees();
        if ti.abs() < 20.0 {
            continue;
        }
        for j in (i + 1)..(i + 4).min(turns.len()) {
            let tj = turns[j].to_degrees();
            if tj.abs() >= 20.0 && ti * tj < 0.0 {
                zigzag_count += 1;
                break;
            }
        }
    }

    PolylineCurvatureStats {
        max_vertex_turn_deg,
        max_30m_turn_deg,
        min_radius_m,
        max_window_cum_turn_deg,
        zigzag_count,
    }
}

fn audit_world_rail_stations_and_approaches(state: &WorldState, label: &str) -> Vec<String> {
    let caches = CityCaches::new();
    let mut failures: Vec<String> = Vec::new();
    let mut rail_station_count = 0usize;

    let mut rail_sids = std::collections::HashSet::new();
    for r in &state.routes {
        if r.medium == RouteMedium::Rail {
            rail_sids.insert(r.from_settlement_id as u32);
            rail_sids.insert(r.to_settlement_id as u32);
        }
    }

    for sett in &state.settlements {
        if !rail_sids.contains(&sett.id) {
            continue;
        }
        let ctx = build_city_site_context(state, sett, &caches);
        let Some(hub) = ctx.transit_hubs.rail_hub_meters else { continue };
        rail_station_count += 1;

        let d_hub_center = fmg_worldgen::math::len2(hub[0] - ctx.center[0], hub[1] - ctx.center[1]);
        let d_center_origin = fmg_worldgen::math::len2(ctx.center[0], ctx.center[1]);
        let is_through_or_central = matches!(ctx.rail_station_mode, RailStationMode::Through | RailStationMode::Central);
        let max_hub_dist = (ctx.base_radius_m * 0.72).max(260.0);

        if sett.name == "Ventia" {
            println!(
                "[DIAG {label}] Ventia(#{}): mode={:?} singleBank={} base_r={:.1} center=({:.1},{:.1}) hub=({:.1},{:.1}) d_hub_center={:.1} (ratio={:.2}) axis_deg={:.1} throats=({:.1},{:.1}) deflect_r={:.1} corr_n={} defl_n={}",
                sett.id,
                ctx.rail_station_mode,
                ctx.is_single_bank_estuary(),
                ctx.base_radius_m,
                ctx.center[0], ctx.center[1],
                hub[0], hub[1],
                d_hub_center,
                d_hub_center / ctx.base_radius_m.max(1.0),
                ctx.transit_hubs.rail_axis_rad.to_degrees(),
                ctx.transit_hubs.rail_throat_ends_m.a,
                ctx.transit_hubs.rail_throat_ends_m.b,
                ctx.transit_hubs.rail_deflect_radius_m,
                ctx.rail_corridors.len(),
                ctx.deflected_rail_corridors.len(),
            );
        }

        // 1. Hub must sit on dry allowed land.
        if !ctx.is_dry(hub[0], hub[1], 8.0) {
            failures.push(format!(
                "{label} {}#{}: rail hub ({:.0},{:.0}) is not on dry allowed land",
                sett.name, sett.id, hub[0], hub[1]
            ));
        }

        // 2. Through & central stations must lie within bounded distance of realized ctx.center
        //    (never stranded in a stale (0,0) corner when ctx.center shifted inland).
        if is_through_or_central && d_hub_center > max_hub_dist {
            failures.push(format!(
                "{label} {}#{}: {:?} hub stranded {:.0}m from ctx.center ({:.2}x base_r={:.0}m, centerShift={:.0}m, singleBank={})",
                sett.name, sett.id, ctx.rail_station_mode, d_hub_center,
                d_hub_center / ctx.base_radius_m.max(1.0), ctx.base_radius_m,
                d_center_origin, ctx.is_single_bank_estuary()
            ));
        }

        // 3. Dry throat ends and lead-in clearance along station axis on every active throat end.
        let axis = ctx.transit_hubs.rail_axis_rad;
        let ux = axis.cos();
        let uy = axis.sin();
        // `transit_hubs.rail_axis_rad = atan2(-lay.u[1], -lay.u[0])` points toward end `a` (`+1.0`),
        // so end `b` lies along `-1.0` (`+lay.u`).
        let ends = [
            ("a", 1.0, ctx.transit_hubs.rail_throat_ends_m.a),
            ("b", -1.0, ctx.transit_hubs.rail_throat_ends_m.b),
        ];
        for (end_name, sgn, throat_len) in ends {
            if throat_len <= 0.0 {
                continue;
            }
            for &extra in &[0.0_f64, 25.0, 50.0] {
                let r = throat_len + extra;
                let px = hub[0] + ux * sgn * r;
                let py = hub[1] + uy * sgn * r;
                if ctx.is_in_ocean_or_lake(px, py)
                    || ctx.is_in_river(px, py, 0.0)
                    || !ctx.is_on_allowed_bank(px, py)
                {
                    failures.push(format!(
                        "{label} {}#{}: throat {end_name}+{extra:.0}m at ({:.0},{:.0}) is wet/off-bank (singleBank={})",
                        sett.name, sett.id, px, py, ctx.is_single_bank_estuary()
                    ));
                    break;
                }
            }
        }

        // 4. Approach curvature, minimum bend radius, and zero hairpins/zigzags on Rust deflected corridors.
        for (ci, corr) in ctx.deflected_rail_corridors.iter().enumerate() {
            if corr.len() < 3 {
                continue;
            }
            // Clip to the full city approach zone (within max(bellR, base_r * 2.2) of hub or origin)
            let zone_r = ctx.transit_hubs.rail_deflect_radius_m.max(ctx.base_radius_m * 2.2) + 400.0;
            let local_pts: Vec<[f64; 2]> = corr
                .iter()
                .copied()
                .filter(|p| fmg_worldgen::math::len2(p[0] - hub[0], p[1] - hub[1]) <= zone_r)
                .collect();
            if local_pts.len() < 3 {
                continue;
            }
            let stats = measure_polyline_curvature(&local_pts);
            if sett.name == "Ventia" {
                println!(
                    "  [Ventia corr {ci}] pts={} maxVtxTurn={:.1}deg max30mTurn={:.1}deg minR={:.1}m maxWinCum={:.1}deg zigzags={}",
                    local_pts.len(),
                    stats.max_vertex_turn_deg,
                    stats.max_30m_turn_deg,
                    stats.min_radius_m,
                    stats.max_window_cum_turn_deg,
                    stats.zigzag_count,
                );
            }
            if stats.max_vertex_turn_deg > 42.0 {
                failures.push(format!(
                    "{label} {}#{} corr[{ci}]: sharp vertex kink {:.1} deg (> 42 deg)",
                    sett.name, sett.id, stats.max_vertex_turn_deg
                ));
            }
            if stats.max_30m_turn_deg > 28.0 {
                failures.push(format!(
                    "{label} {}#{} corr[{ci}]: tight 30m turn {:.1} deg (minR={:.0}m)",
                    sett.name, sett.id, stats.max_30m_turn_deg, stats.min_radius_m
                ));
            }
            if stats.min_radius_m < 110.0 {
                failures.push(format!(
                    "{label} {}#{} corr[{ci}]: tight curve radius {:.1}m (< 110m)",
                    sett.name, sett.id, stats.min_radius_m
                ));
            }
            if stats.zigzag_count > 0 {
                failures.push(format!(
                    "{label} {}#{} corr[{ci}]: {} sharp zigzag reversals",
                    sett.name, sett.id, stats.zigzag_count
                ));
            }
            if stats.max_window_cum_turn_deg > 110.0 {
                failures.push(format!(
                    "{label} {}#{} corr[{ci}]: excessive cumulative turn {:.1} deg in 300m window",
                    sett.name, sett.id, stats.max_window_cum_turn_deg
                ));
            }
        }
        // 5. Authoritative Rust rail_approaches must be populated and match deflected_rail_corridors.
        if !ctx.deflected_rail_corridors.is_empty() {
            let apps = ctx.transit_hubs.rail_approaches.as_ref().and_then(|o| o.as_ref());
            match apps {
                None => failures.push(format!(
                    "{label} {}#{}: missing transit_hubs.rail_approaches despite {} deflected corridors",
                    sett.name, sett.id, ctx.deflected_rail_corridors.len()
                )),
                Some(ra) if ra.approaches.len() != ctx.deflected_rail_corridors.len() => {
                    failures.push(format!(
                        "{label} {}#{}: rail_approaches count {} != deflected_rail_corridors count {}",
                        sett.name, sett.id, ra.approaches.len(), ctx.deflected_rail_corridors.len()
                    ));
                }
                _ => {}
            }
        }
    }
    println!("[{label}] audited {rail_station_count} rail stations, {} failures", failures.len());
    failures
}

#[test]
fn rail_stations_and_approaches_multi_seed_multi_template() {
    let cases = [
        (2026u32, LandmassTemplate::Continents, 32_000u32),
        (42u32, LandmassTemplate::Continents, 16_000u32),
        (1u32, LandmassTemplate::Pangea, 8_000u32),
        (7u32, LandmassTemplate::Archipelago, 8_000u32),
        (215935u32, LandmassTemplate::Shattered, 8_000u32),
        (424242u32, LandmassTemplate::Mediterranean, 8_000u32),
    ];
    let mut all_failures: Vec<String> = Vec::new();
    for (seed, tmpl, cells) in cases {
        let label = format!("{tmpl:?}-{seed}-{cells}");
        let state = build_world(seed, tmpl, cells);
        let f = audit_world_rail_stations_and_approaches(&state, &label);
        all_failures.extend(f);
    }
    assert!(
        all_failures.is_empty(),
        "Rail station placement & approach geometry failures ({}):\n  {}",
        all_failures.len(),
        all_failures.iter().take(60).cloned().collect::<Vec<_>>().join("\n  ")
    );
}
