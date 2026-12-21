//! Working state, configuration types, initialization, and bounding-box calculation for
//! peri-urban belt synthesis (`PeriUrbanBelt`).

use super::orchard_canopies::ClippedParcel;
use super::split_poly_across_segments::{expand_bounds, CorridorSeg};
use crate::core::{
    AgrarianRegime, ArchitecturalStyle, Biome, CityBuildingFootprint, CityGroundArea, CityGroundKind, CityLandmarkFeature,
    CityStreetSegment, CityWallSegment, CityWaterLine, Prng, Settlement, SettlementScaleBand, WallMaterial, WorldState,
};
use crate::gen::city::cadastral_fields::{OrganicVoronoiCell, ParcelProduceInfo, VoronoiParcelSeed};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;

/// Number of angular sectors the urban perimeter is measured in.
pub const SECTORS: usize = 72;

/// Kind of extractive complex reserved for a peri-urban parcel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExtractiveKind {
    Mine,
    Quarry,
    Salt,
}

/// Role assigned to a parcel in the peri-urban industrial quarter.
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
    pub has_drawn_river: bool,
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
    /// Indices of clipped cells belonging to each cluster, used for exterior-only fencing.
    pub cluster_a_cells: Vec<usize>,
    pub cluster_b_cells: Vec<usize>,
}

/// The settlement's mine, quarry, or saltworks, and the signals that select it.
pub struct ExtractionPlan {
    pub seismic: f64,
    pub has_tectonics: bool,
    pub on_coast: bool,
    pub wants_gems: bool,
    pub wants_mine: bool,
    pub kind: Option<ExtractiveKind>,
    /// Index of the reserved extractive cell (`-1` if none).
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

/// How many windmills and draft paddocks the belt may hold, and how many it has placed.
#[derive(Default)]
pub struct FarmsteadQuotas {
    pub windmills_placed: u32,
    pub max_windmills: u32,
    pub draft_paddocks_placed: u32,
    pub max_draft_paddocks: u32,
}

/// Shared working state across all stages of peri-urban belt generation.
pub struct PeriUrbanBelt<'a, 's> {
    // Inputs
    pub ctx: &'a CitySiteContext<'s>,
    pub streets: &'a StreetNetworkResult,
    pub walls_water: &'a WallsAndWaterResult,
    pub landmarks: &'a [CityLandmarkFeature],
    pub buildings: &'a [CityBuildingFootprint],
    pub rng: &'a mut Prng,

    // Site metadata
    pub base_radius_m: f64,
    pub biome: Biome,
    pub center: Pt,
    pub scale_band: SettlementScaleBand,
    pub settlement: &'s Settlement,
    pub state: &'s WorldState,
    pub style: ArchitecturalStyle,
    pub style_index: u32,

    // Surveyed perimeter, corridors, and seeding parameters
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

    // Voronoi cells, emitted geometry, and agrarian planning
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

    // Clipping boxes, clipped parcels, and special-use reservations
    pub corridor_split_boxes: Vec<f64>,
    pub wall_clip_boxes: Vec<f64>,
    pub clipped_cells: Vec<ClippedParcel>,
    pub extraction: ExtractionPlan,
    /// Per-clipped-cell industrial role assignment (looked up by cell index).
    pub industrial_cell_roles: Vec<Option<IndustrialRole>>,

    // Quotas for scattered rural structures
    pub quotas: FarmsteadQuotas,
}

impl<'a, 's> PeriUrbanBelt<'a, 's> {
    /// Initializes working state for a settlement site before surveying corridors or seeding parcels.
    pub fn for_site(
        ctx: &'a CitySiteContext<'s>,
        streets: &'a StreetNetworkResult,
        walls_water: &'a WallsAndWaterResult,
        landmarks: &'a [CityLandmarkFeature],
        buildings: &'a [CityBuildingFootprint],
        rng: &'a mut Prng,
    ) -> Self {
        PeriUrbanBelt {
            ctx,
            streets,
            walls_water,
            landmarks,
            buildings,
            rng,
            base_radius_m: ctx.base_radius_m,
            biome: ctx.biome,
            center: ctx.center,
            scale_band: ctx.scale_band,
            settlement: ctx.settlement,
            state: ctx.state,
            style: ctx.style,
            style_index: ctx.style_index,
            climate: SiteClimate::default(),
            regime: AgrarianRegime::OpenFieldStrips,
            smooth_inner_r: [0.0; SECTORS],
            smooth_wall_r: [0.0; SECTORS],
            mean_urban_r: 0.0,
            apron: ApronOutline::default(),
            wall_segs: Vec::new(),
            corridor_segs: Vec::new(),
            road_segs: Vec::new(),
            river_segs: Vec::new(),
            rail_lines: Vec::new(),
            cell_spacing: 0.0,
            ring_count: 0.0,
            seeds: Vec::new(),
            inner_guard_count: 0.0,
            voronoi_cells: Vec::new(),
            ground_areas: Vec::new(),
            water_lines: Vec::new(),
            enclosures: Vec::new(),
            peri_buildings: Vec::new(),
            haul_streets: Vec::new(),
            fence_mat: WallMaterial::LivingThorn,
            ward_id: String::new(),
            g_id: 0,
            wl_id: 0,
            enc_id: 0,
            b_id: 0,
            canopy_bounds: CanopyBounds::empty(),
            is_arid_no_river: false,
            is_pastoral_only: false,
            orchard_ok: false,
            prefers_wool: false,
            prefers_dairy: false,
            pasture_bias: 0.0,
            orchards: OrchardPlan::default(),
            corridor_split_boxes: Vec::new(),
            wall_clip_boxes: Vec::new(),
            clipped_cells: Vec::new(),
            extraction: ExtractionPlan::none(),
            industrial_cell_roles: Vec::new(),
            quotas: FarmsteadQuotas::default(),
        }
    }

    /// Computes the overall `[min_x, min_y, max_x, max_y]` bounding box in meters across all
    /// emitted peri-urban ground areas, canopies, canals, enclosures, and farm buildings.
    pub fn compute_bounds(&self) -> [f64; 4] {
        let mut bounds = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        for g in &self.ground_areas {
            if g.kind != CityGroundKind::CanopyZone {
                expand_bounds(&g.ring, 0.0, &mut bounds);
            }
        }
        if self.canopy_bounds.min_qx <= self.canopy_bounds.max_qx {
            let q = [
                self.canopy_bounds.min_qx as i16,
                self.canopy_bounds.min_qy as i16,
                self.canopy_bounds.max_qx as i16,
                self.canopy_bounds.max_qy as i16,
            ];
            expand_bounds(&q, 0.0, &mut bounds);
        }
        for wl in &self.water_lines {
            expand_bounds(&wl.coords, wl.width_meters, &mut bounds);
        }
        for enc in &self.enclosures {
            expand_bounds(&enc.coords, enc.thickness_meters, &mut bounds);
        }
        for b in &self.peri_buildings {
            expand_bounds(&b.ring, 0.0, &mut bounds);
        }
        bounds
    }
}
