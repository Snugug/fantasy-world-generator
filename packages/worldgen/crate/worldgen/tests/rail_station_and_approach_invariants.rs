//! Multi-seed, multi-template regression tests for urban rail station siting
//! and rail approach curvature / geometry (Issue #66).

use fmg_worldgen::core::{LandmassTemplate, RouteMedium, Settlement, WorldState};
use fmg_worldgen::gen::city::site_context::build_city_site_context::build_city_site_context;
use fmg_worldgen::gen::city::site_context::get_world_water_index::{CityCaches, CitySiteContext, RailStationMode};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};

mod polyline_curvature;
use polyline_curvature::{measure_polyline_curvature, PolylineCurvatureStats};

fn build_world(seed: u32, template: LandmassTemplate, target_cell_count: u32) -> WorldState {
    let params = GenerateWorldParams {
        world_seed: seed,
        target_cell_count: Some(target_cell_count),
        template: Some(template),
        aspect_preset: None,
        format_id: None,
        orientation: None,
        landmass_orientation: None,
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
    };
    generate_world(&params, &mut |_, _| {})
}

/// One rail station under audit: its town, the city site built for it, where its hub stands, and
/// the failures found so far.
struct StationAudit<'a> {
    label: &'a str,
    sett: &'a Settlement,
    ctx: &'a CitySiteContext<'a>,
    hub: [f64; 2],
    failures: &'a mut Vec<String>,
}

impl StationAudit<'_> {
    /// How far the hub stands from the realized city centre.
    fn hub_to_center_meters(&self) -> f64 {
        fmg_worldgen::math::len2(self.hub[0] - self.ctx.center[0], self.hub[1] - self.ctx.center[1])
    }

    /// Prints the station's siting figures (called for the town named Ventia).
    fn print_siting_diagnostics(&self) {
        let (label, sett, ctx, hub) = (self.label, self.sett, self.ctx, self.hub);
        let d_hub_center = self.hub_to_center_meters();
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

    /// 1. Hub must sit on dry allowed land.
    fn check_hub_on_dry_land(&mut self) {
        let (label, sett, ctx, hub) = (self.label, self.sett, self.ctx, self.hub);
        if !ctx.is_dry(hub[0], hub[1], 8.0) {
            self.failures.push(format!(
                "{label} {}#{}: rail hub ({:.0},{:.0}) is not on dry allowed land",
                sett.name, sett.id, hub[0], hub[1]
            ));
        }
    }

    /// 2. Through & central stations must lie within bounded distance of realized ctx.center
    ///    (never stranded in a stale (0,0) corner when ctx.center shifted inland).
    fn check_hub_near_center(&mut self) {
        let (label, sett, ctx) = (self.label, self.sett, self.ctx);
        let d_hub_center = self.hub_to_center_meters();
        let d_center_origin = fmg_worldgen::math::len2(ctx.center[0], ctx.center[1]);
        let is_through_or_central = matches!(ctx.rail_station_mode, RailStationMode::Through | RailStationMode::Central);
        let max_hub_dist = (ctx.base_radius_m * 0.72).max(260.0);
        if is_through_or_central && d_hub_center > max_hub_dist {
            self.failures.push(format!(
                "{label} {}#{}: {:?} hub stranded {:.0}m from ctx.center ({:.2}x base_r={:.0}m, centerShift={:.0}m, singleBank={})",
                sett.name, sett.id, ctx.rail_station_mode, d_hub_center,
                d_hub_center / ctx.base_radius_m.max(1.0), ctx.base_radius_m,
                d_center_origin, ctx.is_single_bank_estuary()
            ));
        }
    }

    /// 3. Dry throat ends and lead-in clearance along station axis on every active throat end.
    fn check_throat_ends_dry(&mut self) {
        let (label, sett, ctx, hub) = (self.label, self.sett, self.ctx, self.hub);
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
                    self.failures.push(format!(
                        "{label} {}#{}: throat {end_name}+{extra:.0}m at ({:.0},{:.0}) is wet/off-bank (singleBank={})",
                        sett.name, sett.id, px, py, ctx.is_single_bank_estuary()
                    ));
                    break;
                }
            }
        }
    }

    /// 4. Approach curvature, minimum bend radius, and zero hairpins/zigzags on Rust deflected corridors.
    fn check_approach_curvature(&mut self) {
        let (sett, ctx, hub) = (self.sett, self.ctx, self.hub);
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
            self.check_curvature_limits(ci, &stats);
        }
    }

    /// The limits one approach's curvature must keep: vertex kink, 30m turn, radius, zigzags, cumulative turn.
    fn check_curvature_limits(&mut self, ci: usize, stats: &PolylineCurvatureStats) {
        let (label, sett) = (self.label, self.sett);
        if stats.max_vertex_turn_deg > 42.0 {
            self.failures.push(format!(
                "{label} {}#{} corr[{ci}]: sharp vertex kink {:.1} deg (> 42 deg)",
                sett.name, sett.id, stats.max_vertex_turn_deg
            ));
        }
        if stats.max_30m_turn_deg > 28.0 {
            self.failures.push(format!(
                "{label} {}#{} corr[{ci}]: tight 30m turn {:.1} deg (minR={:.0}m)",
                sett.name, sett.id, stats.max_30m_turn_deg, stats.min_radius_m
            ));
        }
        if stats.min_radius_m < 110.0 {
            self.failures.push(format!(
                "{label} {}#{} corr[{ci}]: tight curve radius {:.1}m (< 110m)",
                sett.name, sett.id, stats.min_radius_m
            ));
        }
        if stats.zigzag_count > 0 {
            self.failures.push(format!(
                "{label} {}#{} corr[{ci}]: {} sharp zigzag reversals",
                sett.name, sett.id, stats.zigzag_count
            ));
        }
        if stats.max_window_cum_turn_deg > 110.0 {
            self.failures.push(format!(
                "{label} {}#{} corr[{ci}]: excessive cumulative turn {:.1} deg in 300m window",
                sett.name, sett.id, stats.max_window_cum_turn_deg
            ));
        }
    }

    /// 5. Authoritative Rust rail_approaches must be populated and match deflected_rail_corridors.
    fn check_rail_approaches_match(&mut self) {
        let (label, sett, ctx) = (self.label, self.sett, self.ctx);
        if !ctx.deflected_rail_corridors.is_empty() {
            let apps = ctx.transit_hubs.rail_approaches.as_ref().and_then(|o| o.as_ref());
            match apps {
                None => self.failures.push(format!(
                    "{label} {}#{}: missing transit_hubs.rail_approaches despite {} deflected corridors",
                    sett.name, sett.id, ctx.deflected_rail_corridors.len()
                )),
                Some(ra) if ra.approaches.len() != ctx.deflected_rail_corridors.len() => {
                    self.failures.push(format!(
                        "{label} {}#{}: rail_approaches count {} != deflected_rail_corridors count {}",
                        sett.name, sett.id, ra.approaches.len(), ctx.deflected_rail_corridors.len()
                    ));
                }
                _ => {}
            }
        }
    }
}

/// The ids of every settlement a rail route starts or ends at.
fn rail_settlement_ids(state: &WorldState) -> std::collections::HashSet<u32> {
    let mut rail_sids = std::collections::HashSet::new();
    for r in &state.routes {
        if r.medium == RouteMedium::Rail {
            rail_sids.insert(r.from_settlement_id as u32);
            rail_sids.insert(r.to_settlement_id as u32);
        }
    }
    rail_sids
}

fn audit_world_rail_stations_and_approaches(state: &WorldState, label: &str) -> Vec<String> {
    let caches = CityCaches::new();
    let mut failures: Vec<String> = Vec::new();
    let mut rail_station_count = 0usize;
    let rail_sids = rail_settlement_ids(state);

    for sett in &state.settlements {
        if !rail_sids.contains(&sett.id) {
            continue;
        }
        let ctx = build_city_site_context(state, sett, &caches);
        let Some(hub) = ctx.transit_hubs.rail_hub_meters else { continue };
        rail_station_count += 1;

        let mut audit = StationAudit { label, sett, ctx: &ctx, hub, failures: &mut failures };
        if sett.name == "Ventia" {
            audit.print_siting_diagnostics();
        }
        audit.check_hub_on_dry_land();
        audit.check_hub_near_center();
        audit.check_throat_ends_dry();
        audit.check_approach_curvature();
        audit.check_rail_approaches_match();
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
