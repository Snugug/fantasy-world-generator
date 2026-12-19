//! Port of packages/generator/src/city/peri-urban/build-peri-urban-belt-args.ts.
//!
//! The TS splits `buildPeriUrbanBelt` into parts that hand each other objects of locals and
//! closures. The port keeps them as one state struct, [`PeriUrbanBelt`]: the arguments, then every
//! part's locals (its `{ now }` boxes as plain fields). Each part's closures are `impl` methods in
//! that part's mirror file.

use super::populate_orchard_canopies::ClippedParcel;
use super::split_poly_across_segments::CorridorSeg;
use crate::core::{
    AgrarianRegime, ArchitecturalStyle, Biome, CityBuildingFootprint, CityGroundArea, CityLandmarkFeature,
    CityStreetSegment, CityWallSegment, CityWaterLine, Prng, Settlement, SettlementScaleBand, WallMaterial, WorldState,
};
use crate::gen::city::cadastral_fields::{OrganicVoronoiCell, ParcelProduceInfo, VoronoiParcelSeed};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;

/// Number of angular sectors the urban perimeter is measured in (`SECTORS`).
pub const SECTORS: usize = 72;

/// `extractiveKind`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExtractiveKind {
    Mine,
    Quarry,
    Salt,
}

/// The values of `industrialCellRoles`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IndustrialRole {
    Tannery,
    KilnFoundry,
    RailYard,
}

/// The settlement cell's climate and relief.
#[derive(Default)]
pub struct SiteClimate {
    pub cell_id: usize,
    pub temp_c: f64,
    pub precip: f64,
    pub flux: f64,
    pub elev: f64,
    pub has_bluffs: bool,
}

/// The undulating outer edge of the agrarian apron: its base depth and the phases of its three waves.
#[derive(Default)]
pub struct ApronOutline {
    pub ph1: f64,
    pub ph2: f64,
    pub ph3: f64,
    pub base_depth: f64,
}

/// The quantized bounding box of every canopy pushed so far.
pub struct CanopyBounds {
    pub min_qx: f64,
    pub min_qy: f64,
    pub max_qx: f64,
    pub max_qy: f64,
}

impl CanopyBounds {
    /// The box before any canopy is pushed.
    pub fn empty() -> Self {
        CanopyBounds { min_qx: 32767.0, min_qy: 32767.0, max_qx: -32768.0, max_qy: -32768.0 }
    }
}

/// Where the two orchard/vineyard clusters sit, how they are planted, and what they grow.
#[derive(Default)]
pub struct OrchardPlan {
    pub sector_a: f64,
    pub sector_b: f64,
    pub vineyard_axis_rad: f64,
    pub axis_a: f64,
    pub axis_b: f64,
    pub cluster_a_prod: Option<ParcelProduceInfo>,
    pub cluster_b_prod: Option<ParcelProduceInfo>,
    /// The clipped cells (by index) of each cluster, whose `poly` the TS collects (cluster-apolys.ts).
    pub cluster_a_cells: Vec<usize>,
    pub cluster_b_cells: Vec<usize>,
}

/// The settlement's mine, quarry or saltworks, and what decides it.
pub struct ExtractionPlan {
    pub seismic: f64,
    pub has_tectonics: bool,
    pub on_coast: bool,
    pub wants_gems: bool,
    pub wants_mine: bool,
    /// `extractiveKind`.
    pub kind: Option<ExtractiveKind>,
    /// `extractiveCellIdx.now` (`-1`: none).
    pub cell_idx: i64,
    pub mine_center: Option<Pt>,
}

impl ExtractionPlan {
    /// No extractive complex decided yet.
    pub fn none() -> Self {
        ExtractionPlan {
            seismic: 0.0,
            has_tectonics: false,
            on_coast: false,
            wants_gems: false,
            wants_mine: false,
            kind: None,
            cell_idx: -1,
            mine_center: None,
        }
    }
}

/// How many windmills and draft paddocks the belt may hold, and how many it has.
#[derive(Default)]
pub struct FarmsteadQuotas {
    pub windmills_placed: u32,
    pub max_windmills: u32,
    pub draft_paddocks_placed: u32,
    pub max_draft_paddocks: u32,
}

/// `buildPeriUrbanBelt`'s arguments and the locals of all its parts.
pub struct PeriUrbanBelt<'a, 's> {
    // BuildPeriUrbanBeltArgs
    pub ctx: &'a CitySiteContext<'s>,
    pub streets: &'a StreetNetworkResult,
    pub walls_water: &'a WallsAndWaterResult,
    pub landmarks: &'a [CityLandmarkFeature],
    pub buildings: &'a [CityBuildingFootprint],
    pub rng: &'a mut Prng,

    // settlement.ts
    pub base_radius_m: f64,
    pub biome: Biome,
    pub center: Pt,
    pub scale_band: SettlementScaleBand,
    pub settlement: &'s Settlement,
    pub state: &'s WorldState,
    pub style: ArchitecturalStyle,
    pub style_index: u32,

    // collect-passing-routes.ts
    pub climate: SiteClimate,
    pub regime: AgrarianRegime,
    pub smooth_inner_r: [f64; SECTORS],
    pub smooth_wall_r: [f64; SECTORS],
    pub mean_urban_r: f64,
    pub apron: ApronOutline,
    pub wall_segs: Vec<CorridorSeg>,
    pub corridor_segs: Vec<CorridorSeg>,
    pub road_segs: Vec<[f64; 4]>,
    pub river_segs: Vec<[f64; 4]>,
    pub rail_lines: Vec<Vec<[f64; 4]>>,
    pub cell_spacing: f64,
    pub ring_count: f64,
    pub seeds: Vec<VoronoiParcelSeed>,
    pub inner_guard_count: f64,

    // push-canopy.ts
    pub voronoi_cells: Vec<OrganicVoronoiCell>,
    pub ground_areas: Vec<CityGroundArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub enclosures: Vec<CityWallSegment>,
    pub peri_buildings: Vec<CityBuildingFootprint>,
    pub haul_streets: Vec<CityStreetSegment>,
    pub fence_mat: WallMaterial,
    pub ward_id: String,
    pub g_id: u32,
    pub wl_id: u32,
    pub enc_id: u32,
    pub b_id: u32,
    pub canopy_bounds: CanopyBounds,
    pub is_arid_no_river: bool,
    pub is_pastoral_only: bool,
    pub orchard_ok: bool,
    pub prefers_wool: bool,
    pub prefers_dairy: bool,
    pub pasture_bias: f64,
    pub orchards: OrchardPlan,

    // populate-orchard-canopies.ts
    pub corridor_split_boxes: Vec<f64>,

    // clip-voronoi-cell.ts
    pub wall_clip_boxes: Vec<f64>,
    pub clipped_cells: Vec<ClippedParcel>,
    pub extraction: ExtractionPlan,
    /// `industrialCellRoles` (only looked up, never iterated): per clipped cell.
    pub industrial_cell_roles: Vec<Option<IndustrialRole>>,

    // lay-out-intramural-plots.ts
    pub quotas: FarmsteadQuotas,
}
