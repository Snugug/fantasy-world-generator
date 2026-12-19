//! Is near road or rail corridor (`WallsAndWaterIsNearRoadOrRailCorridor`, `WallPolicy`, `build_fortifications`) for walls and water.


use super::build_wall_circuit_ring::{always_unwalled_styles_has, WaterAreaMask};
use super::generate_walls_and_water_args::GenerateWallsAndWaterArgs;
use super::wall_circuits::build_wall_circuits;
use crate::core::{
    AdministrativeTier, ArchitecturalStyle, ArchitectureLayeringMode, Biome, CityFortNode, CityStreetTier, CityWallSegment,
    CityWaterArea, CityWaterLine, ManmadeWaterFeature, Settlement, SettlementScaleBand, SettlementTerrainFeature,
    WallTopology,
};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::city::street_networks::{RawStreetLine, StreetNetworkResult};

/// What `wallsAndWaterIsNearRoadOrRailCorridor` returns: the locals of `generateWallsAndWater` the
/// later parts share (the `now` boxes are plain fields).
pub struct WallsAndWaterIsNearRoadOrRailCorridor<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    pub allow_walls: bool,
    pub base_radius_m: f64,
    pub biome: Biome,
    pub cx: f64,
    pub cy: f64,
    pub fort_nodes: Vec<CityFortNode>,
    pub outer_wall_scale: f64,
    pub outer_wall_thickness: f64,
    pub outer_wall_ring: Vec<Pt>,
    pub primary_axis_rad: f64,
    pub scale_band: SettlementScaleBand,
    pub settlement: &'c Settlement,
    pub style: ArchitecturalStyle,
    pub terrain_features: &'c [SettlementTerrainFeature],
    pub wall_radii: Vec<f64>,
    pub walls: Vec<CityWallSegment>,
    pub water_area_id: u32,
    pub water_area_rings: Vec<WaterAreaMask>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_features: &'c [ManmadeWaterFeature],
    pub water_line_id: u32,
    pub water_lines: Vec<CityWaterLine>,
    /// [ax, ay, bx, by, minX, minY, maxX, maxY, extraClearanceM]
    major_segs: Vec<[f64; 9]>,
}

impl WallsAndWaterIsNearRoadOrRailCorridor<'_, '_> {
    pub fn is_near_road_or_rail_corridor(&self, x: f64, y: f64, clearance_m: f64) -> bool {
        if on_station_footprint(self.ctx.station.as_ref(), x, y, clearance_m, false) {
            return true;
        }
        for s in &self.major_segs {
            let eff_clear = clearance_m + s[8];
            if x < s[4] - eff_clear || x > s[6] + eff_clear || y < s[5] - eff_clear || y > s[7] + eff_clear {
                continue;
            }
            if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) <= eff_clear * eff_clear {
                return true;
            }
        }
        false
    }
}

fn seg_entry(ax: f64, ay: f64, bx: f64, by: f64, extra: f64) -> [f64; 9] {
    [
        ax,
        ay,
        bx,
        by,
        if ax < bx { ax } else { bx },
        if ay < by { ay } else { by },
        if ax > bx { ax } else { bx },
        if ay > by { ay } else { by },
        extra,
    ]
}

/// Whether the settlement may be walled, and the two findings that decide how.
#[derive(Clone, Copy)]
pub(super) struct WallPolicy {
    pub nomadic_can_wall: bool,
    pub is_reoccupied_ruin: bool,
    pub allow_walls: bool,
}

impl WallPolicy {
    /// 1. Fortifications obeying scale, style, river channels, and road/rail gate corridors
    fn of(ctx: &CitySiteContext) -> Self {
        let settlement = ctx.settlement;
        let scale_band = ctx.scale_band;
        let style = ctx.palimpsest.wall_style();
        let wall_topology = settlement.physical_form.wall_topology;
        let nomadic_can_wall = style != ArchitecturalStyle::Nomadic
            || (settlement.administrative_tier == AdministrativeTier::Capital
                && (scale_band == SettlementScaleBand::City || scale_band == SettlementScaleBand::Metropolis));
        let is_reoccupied_ruin =
            ctx.palimpsest.layering_mode == ArchitectureLayeringMode::ReoccupiedRuin && ctx.palimpsest.substrate_style.is_some();
        let allow_walls = (scale_band != SettlementScaleBand::Village
            && !always_unwalled_styles_has(style)
            && wall_topology != WallTopology::Unwalled
            && nomadic_can_wall)
            || is_reoccupied_ruin;
        WallPolicy { nomadic_can_wall, is_reoccupied_ruin, allow_walls }
    }
}

/// The arterials, causeways and rail spurs that do not cross the railway.
fn major_street_lines(streets: &StreetNetworkResult) -> Vec<&RawStreetLine> {
    streets
        .raw_lines
        .iter()
        .filter(|l| {
            l.rail_crossing.is_none()
                && (l.tier == CityStreetTier::Arterial || l.tier == CityStreetTier::Causeway || l.tier == CityStreetTier::RailSpur)
        })
        .collect()
}

/// The segments of the major streets and deflected rail corridors, each with its bounding box
/// and extra clearance.
fn major_corridor_segs(major_street_lines: &[&RawStreetLine], ctx: &CitySiteContext) -> Vec<[f64; 9]> {
    let mut major_segs: Vec<[f64; 9]> = Vec::new();
    for l in major_street_lines {
        let extra_clear = if l.tier == CityStreetTier::RailSpur { 7.0 } else { 0.0 };
        for i in 0..l.pts.len().saturating_sub(1) {
            major_segs.push(seg_entry(l.pts[i][0], l.pts[i][1], l.pts[i + 1][0], l.pts[i + 1][1], extra_clear));
        }
    }
    for r_pts in &ctx.deflected_rail_corridors {
        for i in 0..r_pts.len().saturating_sub(1) {
            major_segs.push(seg_entry(r_pts[i][0], r_pts[i][1], r_pts[i + 1][0], r_pts[i + 1][1], 9.0));
        }
    }
    major_segs
}

/// Part of `generateWallsAndWater`: `settlement`, `scaleBand`, `center`, `baseRadiusM`, `primaryAxisRad`, `biome` and what goes with them.
pub fn build_fortifications<'a, 'c>(
    args: &mut GenerateWallsAndWaterArgs<'a, 'c>,
) -> WallsAndWaterIsNearRoadOrRailCorridor<'a, 'c> {
    let ctx: &'a CitySiteContext<'c> = args.ctx;
    let streets = args.streets;
    let settlement: &'c Settlement = ctx.settlement;
    let scale_band = ctx.scale_band;
    let center = ctx.center;
    let base_radius_m = ctx.base_radius_m;
    let primary_axis_rad = ctx.primary_axis_rad;
    let biome = ctx.biome;
    let style = ctx.palimpsest.wall_style();
    let terrain_features: &'c [SettlementTerrainFeature] = &settlement.physical_form.terrain_features;
    let water_features: &'c [ManmadeWaterFeature] = &settlement.physical_form.water_features;
    let [cx, cy] = center;
    let policy = WallPolicy::of(ctx);
    let allow_walls = policy.allow_walls;
    let outer_wall_scale = 0.78;
    let major_street_lines = major_street_lines(streets);
    let major_segs = major_corridor_segs(&major_street_lines, ctx);
    let mut part = WallsAndWaterIsNearRoadOrRailCorridor {
        ctx,
        allow_walls,
        base_radius_m,
        biome,
        cx,
        cy,
        fort_nodes: Vec::new(),
        outer_wall_scale,
        outer_wall_thickness: 8.0,
        outer_wall_ring: Vec::new(),
        primary_axis_rad,
        scale_band,
        settlement,
        style,
        terrain_features,
        wall_radii: Vec::new(),
        walls: Vec::new(),
        // 2. City Waterworks (harbors, quays, moats, baray, stepwell, chinampa, aguada, tidal, aqueduct)
        water_area_id: 1,
        water_area_rings: Vec::new(),
        water_areas: Vec::new(),
        water_features,
        water_line_id: 1,
        water_lines: Vec::new(),
        major_segs,
    };
    if allow_walls {
        build_wall_circuits(args, &mut part, &major_street_lines, policy);
    }
    part
}
