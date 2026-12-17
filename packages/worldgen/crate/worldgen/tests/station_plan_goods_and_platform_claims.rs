//! Claims about a station's goods facilities, platforms and refuge loops (`plan_station`), from
//! the owner's station rulings (2026-11-25) and the research report reports/Railway station
//! layout and freight.md, not from the code. If one fails, fix the code.

use fmg_worldgen::core::{
    plan_station, platform_faces, DirCounts, GoodsKind, RailEraParams, RailServiceKind, SeparateReason, StationCall,
    StationPlan, StationSite, VICTORIAN_RAIL_PARAMS,
};
use fmg_worldgen::gen::city::station_layout::station_layout::StationEnd;

const P: RailEraParams = VICTORIAN_RAIL_PARAMS;
const NO_SITE: StationSite = StationSite { quay_distance_m: None, refuge_loops: None };

fn call(service_id: u32, trains_per_day: f64, kind: RailServiceKind, ends: Vec<StationEnd>, stops: bool) -> StationCall {
    StationCall { service_id, kind, trains_per_day, ends, stops, main_line: None }
}

fn through(service_id: u32, trains_per_day: f64) -> StationCall {
    call(service_id, trains_per_day, RailServiceKind::Passenger, vec![StationEnd::A, StationEnd::B], true)
}

fn goods_train(service_id: u32, trains_per_day: f64, stops: bool) -> StationCall {
    call(service_id, trains_per_day, RailServiceKind::Goods, vec![StationEnd::A, StationEnd::B], stops)
}

fn plan(calls: &[StationCall], tonnes: f64) -> StationPlan {
    plan_station(calls, tonnes, &P, &NO_SITE)
}

fn at_quays(calls: &[StationCall], tonnes: f64, quay_distance_m: Option<f64>) -> StationPlan {
    plan_station(calls, tonnes, &P, &StationSite { quay_distance_m, refuge_loops: None })
}

fn calls() -> [StationCall; 2] {
    [through(1, 9.0), goods_train(2, 1.0, true)]
}

fn tonnes_for(sidings: f64) -> f64 {
    sidings * P.goods_tonnes_per_siding
}

// ---- Goods facilities

#[test]
fn goods_needing_more_sidings_than_a_yard_holds_go_to_a_separate_goods_station() {
    let goods = plan(&calls(), tonnes_for(P.max_yard_sidings + 1.0)).goods;
    assert_eq!(goods.kind, GoodsKind::Separate);
    assert_eq!(goods.separate_reason, Some(SeparateReason::Sidings));
    assert!(goods.reversing_access);
}

#[test]
fn goods_a_yard_can_hold_go_to_a_yard_beside_the_passenger_station_entered_by_reversing() {
    let goods = plan(&calls(), tonnes_for(P.max_yard_sidings)).goods;
    assert_eq!(goods.kind, GoodsKind::Yard);
    assert_eq!(goods.separate_reason, None);
    assert!(goods.reversing_access);
}

#[test]
fn a_port_whose_quays_lie_away_from_the_station_has_its_goods_station_at_the_quays() {
    let t = tonnes_for(P.dock_branch_min_sidings);
    assert_eq!(at_quays(&calls(), t, Some(P.dock_branch_min_distance_m)).goods.separate_reason, Some(SeparateReason::Dock));
    // Quays beside the station, a halt's traffic, or no harbour: a yard.
    assert_eq!(at_quays(&calls(), t, Some(P.dock_branch_min_distance_m - 1.0)).goods.kind, GoodsKind::Yard);
    assert_eq!(at_quays(&calls(), tonnes_for(P.dock_branch_min_sidings - 1.0), Some(5000.0)).goods.kind, GoodsKind::Yard);
    assert_eq!(at_quays(&calls(), t, None).goods.kind, GoodsKind::Yard);
}

#[test]
fn a_station_with_no_goods_traffic_and_no_goods_train_stopping_has_no_goods_facilities() {
    assert_eq!(plan(&[through(1, 9.0), goods_train(2, 1.0, false)], 0.0).goods.kind, GoodsKind::None);
}

#[test]
fn sidings_never_shrink_as_tonnes_grow_and_grow_from_the_first_siding_to_many() {
    let mut last = 0.0;
    for t in (1..=3000).step_by(10) {
        let sidings = plan(&calls(), t as f64).goods.sidings;
        assert!(sidings >= last, "{t} tonnes a day");
        last = sidings;
    }
    assert!(plan(&calls(), 3000.0).goods.sidings > plan(&calls(), 1.0).goods.sidings);
}

// ---- Geometry and the unused station

// Owner 2026-11-25: platforms hold the longest train calling; main-line trains are longer than branch ones.
#[test]
fn platform_length_follows_the_longest_train_stopping_plus_engine_and_margin() {
    let base = plan(&[through(1, 9.0)], 0.0).platform_length_m;
    let more_carriages = RailEraParams { carriages_per_branch_train: P.carriages_per_branch_train + 2.0, ..P };
    let longer = plan_station(&[through(1, 9.0)], 0.0, &more_carriages, &NO_SITE).platform_length_m;
    assert!((longer - base - 2.0 * P.carriage_length_m).abs() < 1e-6);
    let wider_margin = RailEraParams { platform_margin_m: P.platform_margin_m + 10.0, ..P };
    let wider = plan_station(&[through(1, 9.0)], 0.0, &wider_margin, &NO_SITE).platform_length_m;
    assert!((wider - base - 10.0).abs() < 1e-6);
    assert!(base > P.carriages_per_branch_train * P.carriage_length_m);
}

#[test]
fn a_main_line_train_stopping_lengthens_the_platforms_and_one_passing_through_does_not() {
    let main = |c: StationCall| StationCall { main_line: Some(true), ..c };
    let branch = plan(&[through(1, 4.0)], 0.0).platform_length_m;
    let with_main = plan(&[through(1, 4.0), main(through(2, 9.0))], 0.0).platform_length_m;
    let extra = (P.carriages_per_main_train - P.carriages_per_branch_train) * P.carriage_length_m;
    assert!((with_main - branch - extra).abs() < 1e-6);
    let passing = call(2, 1.0, RailServiceKind::Passenger, vec![StationEnd::A, StationEnd::B], false);
    assert!((plan(&[through(1, 4.0), main(passing)], 0.0).platform_length_m - branch).abs() < 1e-6);
    assert!(P.carriages_per_main_train > P.carriages_per_branch_train);
}

#[test]
fn one_platform_track_a_direction_has_side_platforms_and_two_have_islands() {
    assert!(!plan(&[through(1, 9.0)], 0.0).island);
    let busy: Vec<_> = (0..12).map(|i| through(i, P.max_passenger_trains)).collect();
    let p = plan(&busy, 0.0);
    assert!(p.platform_tracks.a_to_b >= 2.0);
    assert!(p.island);
}

#[test]
fn a_station_no_train_uses_is_a_halt_one_platform_track_a_direction_and_nothing_else() {
    let p = plan(&[], 0.0);
    assert_eq!(p.platform_tracks, DirCounts { a_to_b: 1.0, b_to_a: 1.0 });
    assert_eq!((p.bays.a, p.bays.b), (0.0, 0.0));
    assert_eq!(p.through_tracks, 0.0);
    assert!(!p.run_round);
    assert_eq!(p.goods.kind, GoodsKind::None);
}

// ---- Holding points where trains share a stretch (rule 11)

#[test]
fn refuge_loops_asked_of_a_station_appear_in_its_plan_per_direction() {
    let asked = StationSite { quay_distance_m: None, refuge_loops: Some(DirCounts { a_to_b: 1.0, b_to_a: 0.0 }) };
    assert_eq!(plan_station(&[through(1, 9.0)], 0.0, &P, &asked).refuge_loops, DirCounts { a_to_b: 1.0, b_to_a: 0.0 });
    assert_eq!(plan(&[through(1, 9.0)], 0.0).refuge_loops, DirCounts { a_to_b: 0.0, b_to_a: 0.0 });
}

// ---- The station building follows the plan (rule 12)

#[test]
fn faces_count_every_platform_track_and_bay_and_a_terminus_has_at_least_one() {
    let turns_back = |end: StationEnd| call(2, 4.0, RailServiceKind::Passenger, vec![end], true);
    let p = plan(&[through(1, 9.0), turns_back(StationEnd::B)], 0.0);
    assert_eq!(platform_faces(&p, false), 3.0);
    assert!(platform_faces(&plan(&[turns_back(StationEnd::A)], 0.0), true) >= 1.0);
}
