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
    let mut freight_tracks = st.freight.branch_tracks.clone();
    freight_tracks.sort_unstable();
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
        throat_ends_m: AB { a: st.throats.throat_a, b: if terminus { 0.0 } else { st.throats.throat_b } },
        route_ends,
        platform_ends_m: AB { a: st.plat_end_a, b: st.plat_end_b },
        tracks: st.tracks_out,
        platforms: st.features.platforms,
        goods_shed: st.features.goods_shed,
        yard_roads: st.features.yard_roads,
        building: st.features.building,
        goods_layout: st.goods_choice.goods_layout,
        goods_fallback: st.goods_choice.goods_fallback,
        freight_tracks,
        exchange_tracks: st.freight.exchange_tracks,
        exchange_siding_tracks: st.freight.exchange_siding_tracks,
        exchange_fallback: st.goods_choice.exchange_fallback,
        turntable: st.features.turntable,
        turntable_fallback: st.features.turntable_fallback,
        service_paths: st.service_paths,
        on_dry_land: None,
        moved_m: None,
        rects: st.ground.rects,
        footprint: st.ground.footprint,
        street_cut: st.ground.street_cut,
        street_block: st.ground.street_block,
        platform_block: st.ground.platform_block,
        footprint_segs: st.ground.footprint_segs,
        bridge_segs: st.ground.bridge_segs,
        core_segs: st.ground.core_segs,
        exchange_segs: st.ground.exchange_segs,
        bbox: [st.ground.bx0, st.ground.by0, st.ground.bx1, st.ground.by1],
        local_box: st.local_box,
    }
}
