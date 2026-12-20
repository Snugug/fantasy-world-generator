//! Single-pass station layout pipeline orchestrating stages 1 through 7.

use super::layout_context::StationLayoutContext;
use super::station_calls::{end_of, StationLayoutInput};
use super::station_layout::{StationEnd, StationLayout, AB};
use std::collections::BTreeMap;

/// Runs one complete station layout pass (platforms, throats, goods/depot, structures, service paths).
pub(super) fn layout_station_once(input: &StationLayoutInput) -> StationLayout {
    let mut st = StationLayoutContext::lay_platform_tracks(input);
    st.size_goods_tracks();
    st.plan_freight_depot();
    st.choose_goods_yard_and_throats();
    st.lay_tracks_and_yards();
    st.place_building_and_turntable();
    st.assign_services_and_bounds();
    let terminus = st.terminus;
    let axis_rad = st.axis_rad;
    let mut route_ends: BTreeMap<u32, StationEnd> = BTreeMap::new();
    for ap in input.approaches {
        route_ends.insert(ap.route_id, if terminus { StationEnd::A } else { end_of(ap.bearing_rad, axis_rad) });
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
