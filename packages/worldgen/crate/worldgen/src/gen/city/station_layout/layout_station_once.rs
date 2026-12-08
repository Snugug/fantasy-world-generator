//! Port of packages/generator/src/city/station-layout/layout-station-once.ts.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_calls::{end_of, StationLayoutInput};
use super::station_layout::{StationEnd, StationLayout, AB};
use fmg_js::JsObject;

/// `layoutStationOnce(input)`.
pub fn layout_station_once(input: &StationLayoutInput) -> StationLayout {
    let mut st = LayoutStationOnce::lay_platform_tracks(input);
    st.fan_at_part();
    st.plan_depot_part();
    st.yard_choice_part();
    st.lay_yard_part();
    st.add_seg_part();
    st.service_paths_part();
    let terminus = st.terminus;
    let axis_rad = st.axis_rad;
    let mut route_ends: JsObject<StationEnd> = JsObject::new();
    for ap in input.approaches {
        route_ends.insert_num(ap.route_id as f64, if terminus { StationEnd::A } else { end_of(ap.bearing_rad, axis_rad) });
    }
    let mut freight_tracks = st.branch_tracks.clone();
    fmg_js::sort::v8_sort_copy(&mut freight_tracks, |p, q| p as f64 - q as f64);
    StationLayout {
        plan: st.plan,
        calls: st.calls,
        goods_tonnes_per_day: st.goods_tonnes_per_day,
        params: st.params,
        hub: st.hub,
        axis_rad,
        u: st.u,
        l: st.l,
        town_side: st.town_side,
        terminus,
        double_track: st.double_track,
        double_track_at: st.double_at,
        throat_ends_m: AB { a: st.throat_a, b: if terminus { 0.0 } else { st.throat_b } },
        route_ends,
        platform_ends_m: AB { a: st.plat_end_a, b: st.plat_end_b },
        tracks: st.tracks_out,
        platforms: st.platforms,
        goods_shed: st.goods_shed,
        yard_roads: st.yard_roads,
        building: st.building,
        goods_layout: st.goods_layout,
        goods_fallback: st.goods_fallback,
        freight_tracks,
        exchange_tracks: st.exchange_tracks,
        exchange_siding_tracks: st.exchange_siding_tracks,
        exchange_fallback: st.exchange_fallback,
        turntable: st.turntable,
        turntable_fallback: st.turntable_fallback,
        service_paths: st.service_paths,
        on_dry_land: None,
        moved_m: None,
        rects: st.rects,
        footprint: st.footprint,
        street_cut: st.street_cut,
        street_block: st.street_block,
        platform_block: st.platform_block,
        footprint_segs: st.footprint_segs,
        bridge_segs: st.bridge_segs,
        core_segs: st.core_segs,
        exchange_segs: st.exchange_segs,
        bbox: [st.bx0, st.by0, st.bx1, st.by1],
        local_box: st.local_box,
    }
}
