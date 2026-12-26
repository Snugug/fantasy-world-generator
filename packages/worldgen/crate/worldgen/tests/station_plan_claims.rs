//! Claims about what a station is built with (`plan_station`), from the owner's station rulings
//! (2026-11-25, 2026-11-26) and the two research reports (reports/Train frequency and platform
//! need.md, reports/Railway station layout and freight.md), not from the code. If one fails, fix
//! the code.

use fmg_worldgen::core::{
    plan_station, DirCounts, EndCounts, GoodsKind, RailEraParams, RailServiceKind, RunRoundFor,
    SeparateReason, StationCall, StationPlan, StationSite, VICTORIAN_RAIL_PARAMS,
};
use fmg_worldgen::gen::city::station_layout::StationEnd;

const P: RailEraParams = VICTORIAN_RAIL_PARAMS;
const NO_SITE: StationSite = StationSite { quay_distance_m: None, refuge_loops: None };

fn call(service_id: u32, trains_per_day: f64, kind: RailServiceKind, ends: Vec<StationEnd>, stops: bool) -> StationCall {
    StationCall { service_id, kind, trains_per_day, ends, stops, main_line: None }
}

fn through(service_id: u32, trains_per_day: f64) -> StationCall {
    call(service_id, trains_per_day, RailServiceKind::Passenger, vec![StationEnd::A, StationEnd::B], true)
}

fn goods(service_id: u32, trains_per_day: f64, stops: bool) -> StationCall {
    call(service_id, trains_per_day, RailServiceKind::Goods, vec![StationEnd::A, StationEnd::B], stops)
}

fn turns_back(service_id: u32, trains_per_day: f64, end: StationEnd) -> StationCall {
    call(service_id, trains_per_day, RailServiceKind::Passenger, vec![end], true)
}

fn plan(calls: &[StationCall], tonnes: f64) -> StationPlan {
    plan_station(calls, tonnes, &P, &NO_SITE)
}

fn at_quays(calls: &[StationCall], tonnes: f64, quay_distance_m: Option<f64>) -> StationPlan {
    plan_station(calls, tonnes, &P, &StationSite { quay_distance_m, refuge_loops: None })
}

/// Every track a station is built with: platform tracks both ways, bays, through tracks both ways.
fn total_tracks(p: &StationPlan) -> f64 {
    p.platform_tracks.a_to_b + p.platform_tracks.b_to_a + p.bays.a + p.bays.b + 2.0 * p.through_tracks
}

const ONE_EACH_WAY: DirCounts = DirCounts { a_to_b: 1.0, b_to_a: 1.0 };
const NO_BAYS: EndCounts = EndCounts { a: 0.0, b: 0.0 };

// ---- Platform tracks are per direction, not per service

#[test]
fn one_service_at_victorian_frequencies_gets_one_platform_track_a_direction_no_through_track_no_bay() {
    for n in 4..=9 {
        let p = plan(&[through(1, n as f64)], 0.0);
        assert_eq!(p.platform_tracks, ONE_EACH_WAY, "{n} trains a day");
        assert_eq!(p.through_tracks, 0.0);
        assert_eq!(p.bays, NO_BAYS);
    }
}

#[test]
fn two_services_on_the_same_track_share_one_platform_track_a_direction() {
    let p = plan(&[through(1, P.min_passenger_trains_main), through(2, P.min_passenger_trains_main)], 0.0);
    assert_eq!(p.platform_tracks, ONE_EACH_WAY);
    assert_eq!(p.through_tracks, 0.0);
}

#[test]
fn stopping_trains_alone_never_get_a_through_track_however_busy() {
    let calls: Vec<_> = (0..12).map(|i| through(i, P.max_passenger_trains)).collect();
    assert_eq!(plan(&calls, 0.0).through_tracks, 0.0);
}

// ---- Trains that turn back

#[test]
fn a_service_terminating_at_a_through_station_gets_a_bay_at_its_end_and_the_engine_can_run_round() {
    let p = plan(&[through(1, P.min_passenger_trains_main), turns_back(2, P.min_passenger_trains_branch, StationEnd::B)], 0.0);
    assert_eq!(p.bays, EndCounts { a: 0.0, b: 1.0 });
    assert_eq!(p.platform_tracks, ONE_EACH_WAY);
    assert!(p.run_round);
}

#[test]
fn a_terminus_is_all_dead_end_faces_with_a_run_round_loop_and_no_through_tracks() {
    let p = plan(&[turns_back(1, P.min_passenger_trains_main, StationEnd::A)], 0.0);
    assert_eq!(p.platform_tracks, DirCounts { a_to_b: 0.0, b_to_a: 0.0 });
    assert!(p.bays.a >= 1.0);
    assert_eq!(p.through_tracks, 0.0);
    assert!(p.run_round);
}

#[test]
fn a_station_where_no_train_turns_back_needs_no_run_round_loop() {
    assert!(!plan(&[through(1, 9.0), through(2, 4.0)], 0.0).run_round);
}

// Owner 2026-11-26: a freight branch's junction faces one way, so goods trains from the other
// direction must run round at the station to take the branch engine first.
#[test]
fn a_station_whose_goods_go_to_a_separate_goods_station_runs_round_for_its_branch() {
    let calls = [through(1, 9.0), goods(2, 1.0, true)];
    let by_sidings = plan(&calls, (P.max_yard_sidings + 1.0) * P.goods_tonnes_per_siding);
    assert_eq!(by_sidings.goods.kind, GoodsKind::Separate);
    assert!(by_sidings.run_round);
    assert_eq!(by_sidings.run_round_for, RunRoundFor { turnback: false, branch: true });
    let dock = at_quays(&calls, P.dock_branch_min_sidings * P.goods_tonnes_per_siding, Some(P.dock_branch_min_distance_m));
    assert_eq!(dock.goods.separate_reason, Some(SeparateReason::Dock));
    assert!(dock.run_round_for.branch);
    // A yard beside the platforms is entered by reversing off the running line: no loop for it.
    let yard = plan(&calls, P.goods_tonnes_per_siding);
    assert_eq!(yard.goods.kind, GoodsKind::Yard);
    assert!(!yard.run_round);
}

// ---- Through tracks are for non-stopping trains passing stopping ones

fn frequent_stoppers() -> Vec<StationCall> {
    (0..4).map(|i| through(i, P.max_passenger_trains)).collect()
}

#[test]
fn non_stopping_goods_beside_frequent_stopping_trains_get_one_through_track_and_never_more() {
    let mut calls = frequent_stoppers();
    calls.push(goods(10, 30.0, false));
    assert_eq!(plan(&calls, 0.0).through_tracks, 1.0);
    for n in [30.0, 100.0, 500.0] {
        let mut calls = frequent_stoppers();
        calls.push(goods(10, n, false));
        assert!(plan(&calls, 0.0).through_tracks <= 1.0, "{n} non-stopping goods a day");
    }
}

#[test]
fn a_non_stopping_goods_train_at_a_victorian_country_station_needs_no_through_track() {
    let p = plan(&[through(1, P.min_passenger_trains_branch), goods(2, P.min_goods_trains, false)], 0.0);
    assert_eq!(p.through_tracks, 0.0);
}

// ---- Track counts move the right way with traffic and the cap

/// A named traffic pattern: the calls it makes at `n` trains a day.
type Scenario = (&'static str, fn(f64) -> Vec<StationCall>);

fn scenarios() -> Vec<Scenario> {
    vec![
        ("one through service", |n| vec![through(1, n)]),
        ("three through services", |n| vec![through(1, n), through(2, n), through(3, n)]),
        ("stoppers with passing goods", |n| vec![through(1, n), through(2, n), goods(3, n, false)]),
        ("through and terminating", |n| vec![through(1, n), turns_back(2, n, StationEnd::A), turns_back(3, n, StationEnd::B)]),
        ("terminus", |n| vec![turns_back(1, n, StationEnd::A), turns_back(2, n, StationEnd::A)]),
    ]
}

#[test]
fn more_trains_never_give_fewer_tracks() {
    for (name, make) in scenarios() {
        let mut last = 0.0;
        for n in 1..=400 {
            let tracks = total_tracks(&plan(&make(n as f64), 0.0));
            assert!(tracks >= last, "{name}: {n} trains a day");
            last = tracks;
        }
    }
}

#[test]
fn doubling_the_utilisation_cap_never_gives_more_tracks() {
    let loose = RailEraParams { utilisation_cap: P.utilisation_cap * 2.0, ..P };
    for (name, make) in scenarios() {
        for n in (1..=400).step_by(7) {
            let calls = make(n as f64);
            let loose_tracks = total_tracks(&plan_station(&calls, 0.0, &loose, &NO_SITE));
            assert!(loose_tracks <= total_tracks(&plan(&calls, 0.0)), "{name}: {n} trains a day");
        }
    }
}
