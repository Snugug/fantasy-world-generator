//! Port of packages/generator/src/city/site-context/get-world-water-index.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD: `CitySiteContext`'s public fields and methods, `CityCaches`
//! (name, `new`), and the `Local*` / `HarborWaterfront` / `RoadGateEntry` / `RailStationMode` types
//! are what every other city module codes against. The site-context port may add private fields
//! (`queries`, the caches' contents) but must not change the public ones.

use super::is_in_river::SiteQueries;
use crate::core::{
    ArchitecturalStyle, Biome, CityTransitHubs, LandRouteSurface, Settlement, SettlementScaleBand, WaterbodyKind, WorldState,
};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::palimpsest::CityPalimpsest;
use crate::gen::city::station_layout::StationLayout;
use crate::gen::terrain_ground::TerrainGround;
use crate::core::VICTORIAN_RAIL_PARAMS;
use crate::gen::rail_capacity::{rail_main_line_service_ids, rail_stretch_capacities, RailStretchCapacity};
use fmg_js::{js_string_enum, JsMap, JsSet};
use std::cell::OnceCell;

#[derive(Clone, Debug, PartialEq)]
pub struct MeterRingWithBbox {
    pub bbox: [f64; 4],
    pub ring: Vec<Pt>,
}

/// Where a `LonLatRingEntry`'s ring lives in the world state (the TS entry holds the ring itself).
#[derive(Clone, Copy, Debug)]
pub(crate) enum LonLatRingSrc {
    /// `state.landmassPolygons[i]`.
    Landmass(usize),
    /// `state.waterbodies[wb].polygonRings[ring]`.
    Lake(usize, usize),
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct LonLatRingEntry {
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
    pub src: LonLatRingSrc,
}

impl LonLatRingEntry {
    #[inline]
    pub fn ring<'s>(&self, state: &'s WorldState) -> &'s [[f64; 2]] {
        match self.src {
            LonLatRingSrc::Landmass(i) => &state.landmass_polygons[i],
            LonLatRingSrc::Lake(wb, r) => &state.waterbodies[wb].polygon_rings[r],
        }
    }
}

/// `CachedWorldWaterIndex.rivers[i]`; `river` indexes `state.rivers` (the TS keeps the coordinate
/// and discharge arrays, and later finds the river again by its coordinate array).
#[derive(Clone, Copy, Debug)]
pub(crate) struct WaterIndexRiver {
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
    pub river: usize,
}

#[derive(Debug)]
pub(crate) struct CachedWorldWaterIndex {
    pub landmass: Vec<LonLatRingEntry>,
    pub lakes: Vec<LonLatRingEntry>,
    pub rivers: Vec<WaterIndexRiver>,
}

fn index_lon_lat_ring(ring: &[[f64; 2]], src: LonLatRingSrc) -> LonLatRingEntry {
    let mut min_lon = f64::INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for p in ring {
        let x = p[0];
        let y = p[1];
        if x < min_lon {
            min_lon = x;
        }
        if y < min_lat {
            min_lat = y;
        }
        if x > max_lon {
            max_lon = x;
        }
        if y > max_lat {
            max_lat = y;
        }
    }
    LonLatRingEntry { min_lon, min_lat, max_lon, max_lat, src }
}

/// `getWorldWaterIndex(state)`, kept in `caches` (its stamp never changes: the world is not edited
/// while its cities are synthesized).
pub(crate) fn get_world_water_index<'c>(state: &WorldState, caches: &'c CityCaches) -> &'c CachedWorldWaterIndex {
    caches.water_index.get_or_init(|| {
        let landmass: Vec<LonLatRingEntry> = state
            .landmass_polygons
            .iter()
            .enumerate()
            .map(|(i, ring)| index_lon_lat_ring(ring, LonLatRingSrc::Landmass(i)))
            .collect();
        let mut lakes: Vec<LonLatRingEntry> = Vec::new();
        for (wi, wb) in state.waterbodies.iter().enumerate() {
            if wb.kind == WaterbodyKind::Ocean {
                continue;
            }
            for (ri, ring) in wb.polygon_rings.iter().enumerate() {
                lakes.push(index_lon_lat_ring(ring, LonLatRingSrc::Lake(wi, ri)));
            }
        }
        let mut rivers: Vec<WaterIndexRiver> = Vec::new();
        for (ri, r) in state.rivers.iter().enumerate() {
            let coords = &r.coordinates;
            if coords.len() < 4 {
                continue;
            }
            let mut min_lon = f64::INFINITY;
            let mut min_lat = f64::INFINITY;
            let mut max_lon = f64::NEG_INFINITY;
            let mut max_lat = f64::NEG_INFINITY;
            let mut i = 0;
            while i + 1 < coords.len() {
                let x = coords[i] as f64;
                let y = coords[i + 1] as f64;
                if x < min_lon {
                    min_lon = x;
                }
                if y < min_lat {
                    min_lat = y;
                }
                if x > max_lon {
                    max_lon = x;
                }
                if y > max_lat {
                    max_lat = y;
                }
                i += 2;
            }
            rivers.push(WaterIndexRiver { min_lon, min_lat, max_lon, max_lat, river: ri });
        }
        CachedWorldWaterIndex { landmass, lakes, rivers }
    })
}

/// Per-world caches the city synthesis keeps across settlements (the TS module-level `WeakMap`s:
/// the world water index, the ground, rail capacities, ...). Create one per world and pass it to
/// every `synthesize_settlement_geometry` call on that world.
#[derive(Default)]
pub struct CityCaches {
    pub ground: TerrainGround,
    /// `getWorldWaterIndex(state)` (the TS `worldWaterCache`).
    pub(crate) water_index: OnceCell<CachedWorldWaterIndex>,
    /// `railStretchCapacities(state)` (core's memo by the world's services).
    rail_stretch_capacities: OnceCell<JsMap<u32, RailStretchCapacity>>,
    /// `railMainLineServiceIds(state)` (core's memo by the world's services).
    rail_main_line_service_ids: OnceCell<JsSet<u32>>,
}

impl CityCaches {
    pub fn new() -> Self {
        Self::default()
    }

    /// `railStretchCapacities(state)` with the default (Victorian) parameters.
    pub(crate) fn rail_stretch_capacities(&self, state: &WorldState) -> &JsMap<u32, RailStretchCapacity> {
        self.rail_stretch_capacities.get_or_init(|| rail_stretch_capacities(state, &VICTORIAN_RAIL_PARAMS))
    }

    /// `railMainLineServiceIds(state)`.
    pub(crate) fn rail_main_line_service_ids(&self, state: &WorldState) -> &JsSet<u32> {
        self.rail_main_line_service_ids.get_or_init(|| rail_main_line_service_ids(state))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalRiverRun {
    pub river_id: u32,
    pub name: String,
    pub pts: Vec<Pt>,
    pub half_width_m: f64,
    pub discharge: f64,
    pub bbox: [f64; 4],
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalRoadCorridor {
    pub route_id: u32,
    pub pts: Vec<Pt>,
    pub surface: LandRouteSurface,
    pub width_m: f64,
    pub entry_angle_rad: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalRailCorridor {
    pub route_id: u32,
    pub pts: Vec<Pt>,
    pub tangent_angle_rad: f64,
    pub entry_angles: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HarborWaterfront {
    pub is_ocean: bool,
    pub shore_arc: Vec<Pt>,
    pub anchor_point: Pt,
    /// Unit normal pointing from dry land directly into the harbor water.
    pub water_normal: Pt,
    /// Orientation angle so local +Y aligns with +waterNormal and local X follows the shore tangent.
    pub tangent_angle_rad: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RoadGateEntry {
    pub route_id: u32,
    pub pos: Pt,
    pub angle_rad: f64,
    pub width_m: f64,
    pub surface: LandRouteSurface,
}

js_string_enum! {
    pub enum RailStationMode {
        None = "none",
        Terminus = "terminus",
        Through = "through",
        Central = "central",
    }
}

pub struct CitySiteContext<'a> {
    pub state: &'a WorldState,
    pub settlement: &'a Settlement,
    pub style: ArchitecturalStyle,
    pub style_index: u32,
    pub style_spec: &'static ArchitecturalStyleSpec,
    pub palimpsest: CityPalimpsest,
    pub scale_band: SettlementScaleBand,
    pub biome: Biome,
    pub base_radius_m: f64,
    pub max_extent_m: f64,
    pub envelope: Vec<Pt>,
    pub dry_envelope: Vec<Pt>,
    pub center: Pt,
    pub landmass_rings: Vec<MeterRingWithBbox>,
    pub lake_rings: Vec<MeterRingWithBbox>,
    pub local_rivers: Vec<Vec<Pt>>,
    pub local_river_runs: Vec<LocalRiverRun>,
    pub incoming_roads: Vec<LocalRoadCorridor>,
    pub road_gate_entries: Vec<RoadGateEntry>,
    pub rail_corridors: Vec<LocalRailCorridor>,
    /// Deflected rail track centerlines in local city meters matching `city-tile.ts` cosine-bell deflection bit-for-bit.
    pub deflected_rail_corridors: Vec<Vec<Pt>>,
    pub rail_station_mode: RailStationMode,
    pub rail_branch_count: f64,
    pub rail_service_count: f64,
    pub rail_hub_angle_rad: f64,
    pub rail_side_normal: Pt,
    /// The station laid out from the trains that use it (station-layout.ts), or null without rail.
    pub station: Option<StationLayout>,
    pub harbor_waterfront: Option<HarborWaterfront>,
    pub transit_hubs: CityTransitHubs,
    pub land_bearings: Vec<f64>,
    pub rail_bearings: Vec<f64>,
    pub water_bearings: Vec<f64>,
    pub primary_axis_rad: f64,
    pub water_bearing_rad: Option<f64>,
    pub shoreline_points: Vec<Pt>,
    pub uphill_angle_rad: f64,
    pub contour_angle_rad: f64,
    pub all_dry: bool,
    pub has_ocean_or_lake_water: bool,
    /// What the TS closures `isInOceanOrLake`, `isInRiver`, `isInsideEnvelope`, `sampleElevation` capture.
    pub(crate) queries: SiteQueries,
}

impl CitySiteContext<'_> {
    #[inline]
    pub fn is_in_ocean_or_lake(&self, x: f64, y: f64) -> bool {
        self.queries.is_in_ocean_or_lake(x, y)
    }
    /// `isInRiver(x, y, extraMarginM = 0)`: pass `0.0` where the TS omits it.
    #[inline]
    pub fn is_in_river(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.queries.is_in_river(x, y, extra_margin_m)
    }
    /// `isInWater(x, y, extraMarginM = 0)`.
    #[inline]
    pub fn is_in_water(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.is_in_ocean_or_lake(x, y) || self.is_in_river(x, y, extra_margin_m)
    }
    /// `isDry(x, y, extraMarginM = 0)`.
    #[inline]
    pub fn is_dry(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        !self.is_in_water(x, y, extra_margin_m)
    }
    #[inline]
    pub fn is_inside_envelope(&self, x: f64, y: f64) -> bool {
        self.queries.is_inside_envelope(x, y)
    }
    #[inline]
    pub fn sample_elevation(&self, x: f64, y: f64) -> f64 {
        self.queries.sample_elevation(x, y)
    }
}

/// `projectPolyRingToMetersFast(ring, originLon, originLat, mPerDegLon, mPerDegLat)`.
pub fn project_poly_ring_to_meters_fast(
    ring: &[[f64; 2]],
    origin_lon: f64,
    origin_lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
) -> Vec<Pt> {
    ring.iter().map(|pt| [(pt[0] - origin_lon) * m_per_deg_lon, (pt[1] - origin_lat) * m_per_deg_lat]).collect()
}

pub fn bbox_overlaps_range(bbox: &[f64; 4], extent: f64) -> bool {
    bbox[2] >= -extent && bbox[0] <= extent && bbox[3] >= -extent && bbox[1] <= extent
}

/// A coastline ring with every run of consecutive vertices in one and the same region outside the box
/// (beyond one side, or beyond a corner) shortened to the run's first and last vertex. Such a region
/// is convex, so the chord stays in it, and clipping to the box drops the run's inner vertices either
/// way: the clipped ring is vertex for vertex the same, and a whole continent's coast shrinks to the
/// few vertices near the town before it is projected and clipped.
pub fn collapse_runs_outside_box(ring: &[[f64; 2]], min_x: f64, max_x: f64, min_y: f64, max_y: f64) -> Vec<[f64; 2]> {
    let n = ring.len();
    if n < 4 {
        return ring.to_vec();
    }
    // A margin keeps vertices at the box's edge (where rounding could tell in from out) out of runs.
    let ex = (max_x - min_x) * 1e-4;
    let ey = (max_y - min_y) * 1e-4;
    let code = |p: &[f64; 2]| -> u32 {
        (if p[0] < min_x - ex {
            1
        } else if p[0] > max_x + ex {
            2
        } else if p[0] >= min_x + ex && p[0] <= max_x - ex {
            0
        } else {
            16
        }) | (if p[1] < min_y - ey {
            4
        } else if p[1] > max_y + ey {
            8
        } else if p[1] >= min_y + ey && p[1] <= max_y - ey {
            0
        } else {
            16
        })
    };
    let mut out: Vec<[f64; 2]> = Vec::with_capacity(n);
    out.push(ring[0]);
    let mut prev = code(&ring[0]);
    let mut c = code(&ring[1]);
    for i in 1..n - 1 {
        let next = code(&ring[i + 1]);
        if !(c != 0 && (c & 16) == 0 && prev == c && next == c) {
            out.push(ring[i]);
        }
        prev = c;
        c = next;
    }
    out.push(ring[n - 1]);
    out
}
