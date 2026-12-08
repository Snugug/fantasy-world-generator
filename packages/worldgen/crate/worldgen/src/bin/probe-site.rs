//! TEMPORARY (site-context port check): the Rust side of harness/site-probe.ts.
//!
//!   probe-site <transport.jsb> <out.jsb> [--only i,j,...]

use fmg_js::jsb;
use fmg_worldgen::core::{Biome, CityTransitHubs, LandRouteSurface, WorldState};
use fmg_worldgen::gen::city::site_context::{build_city_site_context, CityCaches, RailStationMode};
use serde::Serialize;

type Pt = [f64; 2];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Ring {
    bbox: [f64; 4],
    ring: Vec<Pt>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RiverRun {
    river_id: u32,
    name: String,
    pts: Vec<Pt>,
    half_width_m: f64,
    discharge: f64,
    bbox: [f64; 4],
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Road {
    route_id: u32,
    pts: Vec<Pt>,
    surface: LandRouteSurface,
    width_m: f64,
    entry_angle_rad: f64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Gate {
    route_id: u32,
    pos: Pt,
    angle_rad: f64,
    width_m: f64,
    surface: LandRouteSurface,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Rail {
    route_id: u32,
    pts: Vec<Pt>,
    tangent_angle_rad: f64,
    entry_angles: Vec<f64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Station {
    hub: Pt,
    axis_rad: f64,
    on_dry_land: Option<bool>,
    moved_m: Option<f64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Harbor {
    is_ocean: bool,
    shore_arc: Vec<Pt>,
    anchor_point: Pt,
    water_normal: Pt,
    tangent_angle_rad: f64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Geo {
    biome: Biome,
    base_radius_m: f64,
    max_extent_m: f64,
    envelope: Vec<Pt>,
    dry_envelope: Vec<Pt>,
    center: Pt,
    landmass_rings: Vec<Ring>,
    lake_rings: Vec<Ring>,
    local_rivers: Vec<Vec<Pt>>,
    local_river_runs: Vec<RiverRun>,
    incoming_roads: Vec<Road>,
    road_gate_entries: Vec<Gate>,
    rail_corridors: Vec<Rail>,
    deflected_rail_corridors: Vec<Vec<Pt>>,
    rail_station_mode: RailStationMode,
    rail_branch_count: f64,
    rail_service_count: f64,
    rail_hub_angle_rad: f64,
    rail_side_normal: Pt,
    station: Option<Station>,
    harbor_waterfront: Option<Harbor>,
    transit_hubs: CityTransitHubs,
    land_bearings: Vec<f64>,
    rail_bearings: Vec<f64>,
    water_bearings: Vec<f64>,
    primary_axis_rad: f64,
    water_bearing_rad: Option<f64>,
    shoreline_points: Vec<Pt>,
    uphill_angle_rad: f64,
    contour_angle_rad: f64,
    all_dry: bool,
    has_ocean_or_lake_water: bool,
    mask: Vec<f64>,
    elev: Vec<f64>,
}
#[derive(Serialize)]
struct Entry {
    id: u32,
    geometry: Geo,
}

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut only: Option<Vec<usize>> = None;
    if let Some(i) = args.iter().position(|a| a == "--only") {
        only = Some(args[i + 1].split(',').filter(|s| !s.is_empty()).map(|s| s.parse().unwrap()).collect());
        args.drain(i..i + 2);
    }
    let state: WorldState = jsb::from_bytes(&std::fs::read(&args[0]).unwrap()).unwrap();
    let caches = CityCaches::new();
    let mut out: Vec<Entry> = Vec::new();
    for (i, s) in state.settlements.iter().enumerate() {
        if let Some(o) = &only {
            if !o.contains(&i) {
                continue;
            }
        }
        if std::env::var_os("FMG_TRACE").is_some() {
            eprintln!("probe {i}");
        }
        let ctx = build_city_site_context(&state, s, &caches);
        let ext = ctx.max_extent_m * 1.2;
        let mut mask = Vec::new();
        let mut elev = Vec::new();
        for gy in 0..=24 {
            for gx in 0..=24 {
                let x = -ext + (2.0 * ext * gx as f64) / 24.0;
                let y = -ext + (2.0 * ext * gy as f64) / 24.0;
                let m = (if ctx.is_in_ocean_or_lake(x, y) { 1 } else { 0 })
                    | (if ctx.is_in_river(x, y, 0.0) { 2 } else { 0 })
                    | (if ctx.is_in_river(x, y, 30.0) { 4 } else { 0 })
                    | (if ctx.is_inside_envelope(x, y) { 8 } else { 0 })
                    | (if ctx.is_dry(x, y, 12.0) { 16 } else { 0 });
                mask.push(m as f64);
                elev.push(ctx.sample_elevation(x, y));
            }
        }
        let geometry = Geo {
            biome: ctx.biome,
            base_radius_m: ctx.base_radius_m,
            max_extent_m: ctx.max_extent_m,
            envelope: ctx.envelope.clone(),
            dry_envelope: ctx.dry_envelope.clone(),
            center: ctx.center,
            landmass_rings: ctx.landmass_rings.iter().map(|r| Ring { bbox: r.bbox, ring: r.ring.clone() }).collect(),
            lake_rings: ctx.lake_rings.iter().map(|r| Ring { bbox: r.bbox, ring: r.ring.clone() }).collect(),
            local_rivers: ctx.local_rivers.clone(),
            local_river_runs: ctx
                .local_river_runs
                .iter()
                .map(|r| RiverRun {
                    river_id: r.river_id,
                    name: r.name.clone(),
                    pts: r.pts.clone(),
                    half_width_m: r.half_width_m,
                    discharge: r.discharge,
                    bbox: r.bbox,
                })
                .collect(),
            incoming_roads: ctx
                .incoming_roads
                .iter()
                .map(|r| Road {
                    route_id: r.route_id,
                    pts: r.pts.clone(),
                    surface: r.surface,
                    width_m: r.width_m,
                    entry_angle_rad: r.entry_angle_rad,
                })
                .collect(),
            road_gate_entries: ctx
                .road_gate_entries
                .iter()
                .map(|g| Gate { route_id: g.route_id, pos: g.pos, angle_rad: g.angle_rad, width_m: g.width_m, surface: g.surface })
                .collect(),
            rail_corridors: ctx
                .rail_corridors
                .iter()
                .map(|r| Rail {
                    route_id: r.route_id,
                    pts: r.pts.clone(),
                    tangent_angle_rad: r.tangent_angle_rad,
                    entry_angles: r.entry_angles.clone(),
                })
                .collect(),
            deflected_rail_corridors: ctx.deflected_rail_corridors.clone(),
            rail_station_mode: ctx.rail_station_mode,
            rail_branch_count: ctx.rail_branch_count,
            rail_service_count: ctx.rail_service_count,
            rail_hub_angle_rad: ctx.rail_hub_angle_rad,
            rail_side_normal: ctx.rail_side_normal,
            station: ctx
                .station
                .as_ref()
                .map(|l| Station { hub: l.hub, axis_rad: l.axis_rad, on_dry_land: l.on_dry_land, moved_m: l.moved_m }),
            harbor_waterfront: ctx.harbor_waterfront.as_ref().map(|h| Harbor {
                is_ocean: h.is_ocean,
                shore_arc: h.shore_arc.clone(),
                anchor_point: h.anchor_point,
                water_normal: h.water_normal,
                tangent_angle_rad: h.tangent_angle_rad,
            }),
            transit_hubs: ctx.transit_hubs.clone(),
            land_bearings: ctx.land_bearings.clone(),
            rail_bearings: ctx.rail_bearings.clone(),
            water_bearings: ctx.water_bearings.clone(),
            primary_axis_rad: ctx.primary_axis_rad,
            water_bearing_rad: ctx.water_bearing_rad,
            shoreline_points: ctx.shoreline_points.clone(),
            uphill_angle_rad: ctx.uphill_angle_rad,
            contour_angle_rad: ctx.contour_angle_rad,
            all_dry: ctx.all_dry,
            has_ocean_or_lake_water: ctx.has_ocean_or_lake_water,
            mask,
            elev,
        };
        out.push(Entry { id: s.id, geometry });
    }
    std::fs::write(&args[1], jsb::to_bytes(&out).unwrap()).unwrap();
}
