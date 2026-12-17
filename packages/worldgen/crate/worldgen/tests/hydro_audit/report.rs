//! The audit report's summary line and its core assertions.

use super::WorldAuditReport;
use fmg_worldgen::core::WorldState;

pub fn print_report(label: &str, state: &WorldState, rep: &WorldAuditReport) {
    let sinu_str = if rep.delta_max_sinu > 0.0 {
        format!("{:.3}..{:.3}", rep.delta_min_sinu, rep.delta_max_sinu)
    } else {
        "-".to_string()
    };
    let spread_str: Vec<String> = rep.delta_fan_spreads_deg.iter().map(|d| format!("{d:.1}°")).collect();
    println!(
        "[{label}] rivers={} lakes={} braids={} rias={} deltas={} mouths={:?} fanSpread=[{}] sinu={} maxRev10k={:.2} deltaCorr={} oxbows={} graze={} lakeFlat={} deltaStr={} deltaInc={} deltaStep={} polySI={} islSI={} lineSI={} sharp={} (max={:.1}°) deltaX={} overlapSpan={} badBlend={} cellUp={} gndUp={} reentry={} dryStub={} confBad={}/{}/{}/{} estBad={} lakeSI={} lakeFrame={} w6a(orph={},gap={},rX={},oxX={},oxM={},oxS={},lakeNoOut={},braidOut={},lasso={},dRetouch={}) wf={:?}",
        state.rivers.len(),
        rep.lake_count,
        rep.braid_zone_count,
        rep.ria_count,
        rep.delta_count,
        rep.delta_mouths_per_delta,
        spread_str.join(","),
        sinu_str,
        rep.delta_max_rev_per_10km,
        rep.delta_corrugation_violations,
        rep.oxbow_count,
        rep.mouth_graze_count,
        rep.lake_flat_wall_count,
        rep.delta_straight_arm_count,
        rep.delta_acute_mouth_count,
        rep.delta_width_step_violations,
        rep.poly_si_count,
        rep.island_si_count,
        rep.centerline_si_count,
        rep.sharp_bend_violations,
        rep.max_sharp_deg,
        rep.cross_river_delta_hits,
        rep.overlapping_mouth_spans,
        rep.missing_blend_end,
        rep.cell_uphill_violations,
        rep.ground_uphill_violations,
        rep.mouth_reentry_violations,
        rep.dry_mouth_stubs,
        rep.confluence_flare_violations,
        rep.confluence_inversion_violations,
        rep.confluence_parent_pinch_violations,
        rep.confluence_angle_violations,
        rep.estuary_ratio_violations,
        rep.lake_si_count,
        rep.lake_frame_edge_count,
        rep.orphan_confluence_count,
        rep.confluence_endpoint_gap_count,
        rep.river_river_x_crossings,
        rep.oxbow_river_intersections,
        rep.oxbow_near_mouth_violations,
        rep.oxbow_shape_violations,
        rep.freshwater_lakes_missing_outlet,
        rep.braid_outside_poly_violations,
        rep.coastal_lasso_violations,
        rep.delta_arm_retouch_violations,
        rep.wf_kinds,
    );
}

pub fn assert_core_invariants(label: &str, rep: &WorldAuditReport) {
    assert_eq!(rep.poly_si_count, 0, "{label}: self-intersecting river water polygons");
    assert_eq!(rep.island_si_count, 0, "{label}: self-intersecting river islands");
    assert_eq!(rep.centerline_si_count, 0, "{label}: self-intersecting river/channel centerlines");
    assert_eq!(rep.sharp_bend_violations, 0, "{label}: sharp bends > 76° (max {:.1}°)", rep.max_sharp_deg);
    assert_eq!(rep.cross_river_delta_hits, 0, "{label}: cross-river delta collisions");
    assert_eq!(rep.overlapping_mouth_spans, 0, "{label}: overlapping mouthOpeningSpans");
    assert_eq!(rep.missing_blend_end, 0, "{label}: missing or invalid mouthBlendAtVertex");
    assert_eq!(rep.cell_uphill_violations, 0, "{label}: cell uphill flow (max {:.2}m)", rep.max_cell_uphill_m);
    assert_eq!(rep.ground_uphill_violations, 0, "{label}: TerrainGround uphill flow (max {:.2}m)", rep.max_ground_uphill_m);
    assert_eq!(rep.mouth_reentry_violations, 0, "{label}: ocean/lake-to-land mouth re-entry");
    assert_eq!(rep.dry_mouth_stubs, 0, "{label}: dry-land mouth stubs");
    assert_eq!(rep.confluence_flare_violations, 0, "{label}: tributary discharge trumpet-flares");
    assert_eq!(rep.confluence_inversion_violations, 0, "{label}: tributary width inversions");
    assert_eq!(rep.confluence_parent_pinch_violations, 0, "{label}: parent downstream width pinches");
    assert_eq!(rep.confluence_angle_violations, 0, "{label}: obtuse confluence angles > 80°");
    assert_eq!(rep.estuary_ratio_violations, 0, "{label}: estuary proportion violations");
    assert_eq!(rep.wf_crest_errors, 0, "{label}: waterfall crest-to-vertex offset > 15m");
    assert_eq!(rep.lake_si_count, 0, "{label}: self-intersecting lake polygons");
    assert_eq!(rep.lake_frame_edge_count, 0, "{label}: map-frame 90° box lake edges");
    assert_eq!(rep.lake_flat_wall_count, 0, "{label}: lake axis-aligned flat walls >= 3 km");
    assert_eq!(rep.bad_tarn_count, 0, "{label}: lowland/large Tarn misnaming");
    assert_eq!(rep.outflowing_lakes_without_inflow, 0, "{label}: outflowing lakes without inflow river");
    assert_eq!(rep.non_monotonic_discharge, 0, "{label}: non-monotonic main-stem river discharge");
    assert_eq!(rep.mouth_graze_count, 0, "{label}: near-mouth ocean coastline-grazing loops");
    assert_eq!(rep.delta_straight_arm_count, 0, "{label}: straight delta distributary arms >= 4.5 km (sinu < 1.035)");
    assert_eq!(rep.delta_corrugation_violations, 0, "{label}: corrugated high-frequency delta arms (avg half-wave < 2600 m)");
    assert_eq!(rep.delta_low_mouth_count, 0, "{label}: collapsed delta with < 2 coastal mouths");
    assert_eq!(rep.delta_acute_mouth_count, 0, "{label}: acute grazing delta coastal mouths (< 35°)");
    assert_eq!(rep.delta_width_step_violations, 0, "{label}: abrupt delta apex/fork width steps (> 12%)");
    assert_eq!(rep.oxbow_vkink_violations, 0, "{label}: V-kink oxbow cutoffs (interior angle < 115°)");
    assert_eq!(rep.orphan_confluence_count, 0, "{label}: orphan confluences (mouth_wid == -1 with no parent)");
    assert_eq!(rep.confluence_endpoint_gap_count, 0, "{label}: confluence endpoint gaps > 1.5 m from parent");
    assert_eq!(rep.river_river_x_crossings, 0, "{label}: global river-river interior X-crossings");
    assert_eq!(rep.oxbow_river_intersections, 0, "{label}: oxbow intersecting a river/channel/polygon");
    assert_eq!(rep.oxbow_near_mouth_violations, 0, "{label}: oxbow within < 1.5 km of an ocean mouth");
    assert_eq!(rep.oxbow_shape_violations, 0, "{label}: oxbow chord_ratio outside [0.16, 0.62] or max turn > 30°");
    assert_eq!(rep.freshwater_lakes_missing_outlet, 0, "{label}: FreshwaterLake waterbodies without finalized outlet river");
    assert_eq!(rep.braid_outside_poly_violations, 0, "{label}: braid channel vertices/midpoints outside river water_polygons");
    assert_eq!(rep.coastal_lasso_violations, 0, "{label}: coastal lasso loops (> 155° turn or > 1.65 sinuosity over final 8 km)");
    assert_eq!(rep.delta_arm_retouch_violations, 0, "{label}: non-collar sibling delta arm re-touches");
}
