//! The first measurements of a settlement's site: its style and biome, its envelope ring, the
//! local clip box around it and the tilt of the ground (the opening of is-in-river.ts).

use super::clip_world_ring_to_local_box::clip_world_ring_to_local_box;
use super::get_world_water_index::{bbox_overlaps_range, CityCaches, LonLatRingEntry, MeterRingWithBbox};
use crate::core::geo::{deg_to_rad, rad_to_deg};
use crate::core::{
    local_meters_to_lon_lat, lon_lat_to_local_meters, resolve_settlement_scale_band, ArchitecturalStyle, Biome, Settlement,
    SettlementScaleBand, WorldState, BIOMES,
};
use crate::gen::architectural_styles::{get_architectural_style_spec, ArchitecturalStyleSpec};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ring_bbox, Pt};
use crate::gen::city::palimpsest::{resolve_city_palimpsest, style_index_of, CityPalimpsest};
use crate::gen::terrain_ground::ground_elevation_at;
use std::f64::consts::PI;

/// The nearest non-water biome among the cell's neighbours and their neighbours, preferring one
/// that is not ice.
fn nearest_dry_neighbor_biome(state: &WorldState, cell_id: usize) -> Option<Biome> {
    let cells = &state.cells;
    let mesh = &state.mesh;
    let sx = mesh.cell_lon[cell_id] as f64;
    let sy = mesh.cell_lat[cell_id] as f64;
    let mut best_non_ice: Option<(f64, Biome)> = None;
    let mut best_any: Option<(f64, Biome)> = None;
    let mut consider = |nb: usize| {
        let Some(&bid) = cells.biome_id.get(nb) else { return };
        let Some(&b) = BIOMES.get(bid as usize) else { return };
        if matches!(b, Biome::Ocean | Biome::Lake) {
            return;
        }
        let d2 = (mesh.cell_lon[nb] as f64 - sx).powi(2) + (mesh.cell_lat[nb] as f64 - sy).powi(2);
        if b != Biome::Ice && best_non_ice.is_none_or(|(bd, _)| d2 < bd) {
            best_non_ice = Some((d2, b));
        }
        if best_any.is_none_or(|(bd, _)| d2 < bd) {
            best_any = Some((d2, b));
        }
    };
    let s0 = mesh.cell_neighbor_offsets[cell_id] as usize;
    let e0 = mesh.cell_neighbor_offsets[cell_id + 1] as usize;
    for &nb in &mesh.cell_neighbor_ids[s0..e0] {
        let nbi = nb as usize;
        consider(nbi);
        if nbi + 1 < mesh.cell_neighbor_offsets.len() {
            let s1 = mesh.cell_neighbor_offsets[nbi] as usize;
            let e1 = mesh.cell_neighbor_offsets[nbi + 1] as usize;
            for &nb2 in &mesh.cell_neighbor_ids[s1..e1] {
                consider(nb2 as usize);
            }
        }
    }
    best_non_ice.or(best_any).map(|(_, b)| b)
}

fn resolve_dry_land_biome(state: &WorldState, cell_id: usize) -> Biome {
    let cells = &state.cells;
    let raw = if cell_id < cells.biome_id.len() {
        BIOMES.get(cells.biome_id[cell_id] as usize).copied().unwrap_or(Biome::TemperateDeciduousForest)
    } else {
        Biome::TemperateDeciduousForest
    };
    if !matches!(raw, Biome::Ocean | Biome::Lake) {
        return raw;
    }
    let mesh = &state.mesh;
    if cell_id < mesh.cell_count as usize && cell_id + 1 < mesh.cell_neighbor_offsets.len() {
        if let Some(b) = nearest_dry_neighbor_biome(state, cell_id) {
            return b;
        }
    }
    Biome::TemperateDeciduousForest
}

/// The settlement's building style, period layering, scale band and dry-land biome.
pub(super) struct SiteIdentity {
    pub style: ArchitecturalStyle,
    pub style_index: u32,
    pub style_spec: &'static ArchitecturalStyleSpec,
    pub palimpsest: CityPalimpsest,
    pub scale_band: SettlementScaleBand,
    pub biome: Biome,
}

impl SiteIdentity {
    /// Reads the style from the settlement's architecture, else its culture, and what follows from it.
    pub(super) fn resolve(state: &WorldState, settlement: &Settlement) -> Self {
        let culture = state.cultures.iter().find(|c| c.id == settlement.culture_id);
        let style: ArchitecturalStyle = settlement
            .architecture
            .as_ref()
            .map(|a| a.primary_style)
            .or(culture.map(|c| c.architectural_style))
            .unwrap_or(ArchitecturalStyle::MedievalEuropean);
        let style_index = style_index_of(style);
        let style_spec = get_architectural_style_spec(style);
        let palimpsest = resolve_city_palimpsest(state, settlement, style);
        let scale_band = resolve_settlement_scale_band(settlement.population, settlement.administrative_tier);
        let biome = resolve_dry_land_biome(state, settlement.cell_id as usize);
        SiteIdentity { style, style_index, style_spec, palimpsest, scale_band, biome }
    }
}

/// The settlement's outline ring in local metres with its mean (`base_radius_m`) and working
/// (`max_extent_m`) radii.
pub(super) struct SiteEnvelope {
    pub ring: Vec<Pt>,
    pub base_radius_m: f64,
    pub max_extent_m: f64,
}

/// The boundary polygon scaled into local metres, or a 24-gon sized from the population when
/// the settlement has no usable boundary.
fn scaled_boundary_ring(settlement: &Settlement, radius_m: f64, raw_mult: f64) -> Vec<Pt> {
    // Calibrate city physical span (~3,200 people/km^2 pre-industrial density) while honoring cultural multiplier
    let scale_mult = 1.65 * raw_mult;
    let mut envelope: Vec<Pt> = Vec::new();
    if settlement.boundary_polygon.len() >= 3 {
        for &[lon, lat] in &settlement.boundary_polygon {
            let [dx, dy] = lon_lat_to_local_meters(settlement.lon, settlement.lat, lon, lat, radius_m);
            envelope.push([dx * scale_mult, dy * scale_mult]);
        }
        envelope = ensure_closed_unique_ring(&envelope, 100.0).unwrap_or_default();
    }
    if envelope.len() < 3 {
        let fallback_r = f64::max(
            160.0,
            (((f64::max(500.0, settlement.population) / 3_200.0) * 1_000_000.0) / PI).sqrt(),
        ) * raw_mult;
        envelope = Vec::with_capacity(24);
        for i in 0..24 {
            let a = (i as f64 / 24.0) * PI * 2.0;
            envelope.push([f64::cos(a) * fallback_r, f64::sin(a) * fallback_r]);
        }
    }
    envelope
}

impl SiteEnvelope {
    /// Builds the ring, then compresses metropolises and clamps the whole to 7 km.
    pub(super) fn build(settlement: &Settlement, radius_m: f64, raw_mult: f64) -> Self {
        let mut envelope = scaled_boundary_ring(settlement, radius_m, raw_mult);
        let mut sum_r = 0.0;
        let mut max_r = 0.0;
        for &[x, y] in &envelope {
            let r = crate::math::len2(x, y);
            sum_r += r;
            if r > max_r {
                max_r = r;
            }
        }
        let unclamped_r = f64::max(120.0, sum_r / envelope.len() as f64);
        // Pre-industrial metropolises grow denser rather than sprawling to modern car-suburb radii
        // (compress normalized human radius before cultural footprintScaleMultiplier so cyclopean/burrow ratios stay exact)
        let norm_r = unclamped_r / f64::max(0.25, raw_mult);
        let mut target_r = unclamped_r;
        if norm_r > 1_600.0 {
            let compressed_norm_r = f64::min(2_800.0, 1_600.0 + (norm_r - 1_600.0) * 0.45);
            target_r = compressed_norm_r * raw_mult;
            let comp_scale = target_r / unclamped_r;
            for p in envelope.iter_mut() {
                *p = [p[0] * comp_scale, p[1] * comp_scale];
            }
            max_r *= comp_scale;
        }
        if max_r > 7_000.0 {
            let clamp_scale = 7_000.0 / max_r;
            for p in envelope.iter_mut() {
                *p = [p[0] * clamp_scale, p[1] * clamp_scale];
            }
            max_r = 7_000.0;
        }
        let base_radius_m = f64::min(7_000.0, target_r);
        let max_extent_m = f64::min(7_400.0, f64::max(base_radius_m * 1.35, max_r * 1.15));
        SiteEnvelope { ring: envelope, base_radius_m, max_extent_m }
    }
}

/// The square box around the settlement that world geometry is clipped to, in metres and as a
/// longitude/latitude range.
pub(super) struct LocalClipBox {
    pub has_harbor: bool,
    pub clip_bound_m: f64,
    pub m_per_deg_lat: f64,
    pub m_per_deg_lon: f64,
    pub q_min_lon: f64,
    pub q_max_lon: f64,
    pub q_min_lat: f64,
    pub q_max_lat: f64,
}

impl LocalClipBox {
    /// The box reaching past the settlement's extent (wider search for harbors).
    pub(super) fn around(settlement: &Settlement, radius_m: f64, max_extent_m: f64, has_harbor: bool) -> Self {
        let clip_bound_m = f64::min(
            7_600.0,
            if has_harbor { f64::max(max_extent_m + 600.0, 3_800.0) } else { max_extent_m + 400.0 },
        );
        let cos_lat = f64::max(1e-5, f64::cos(deg_to_rad(settlement.lat)));
        let m_per_deg_lat = deg_to_rad(1.0) * radius_m;
        let m_per_deg_lon = m_per_deg_lat * cos_lat;
        let d_lat = rad_to_deg(clip_bound_m / radius_m);
        let d_lon = rad_to_deg(clip_bound_m / (radius_m * cos_lat));
        let q_min_lon = settlement.lon - d_lon;
        let q_max_lon = settlement.lon + d_lon;
        let q_min_lat = settlement.lat - d_lat;
        let q_max_lat = settlement.lat + d_lat;
        LocalClipBox { has_harbor, clip_bound_m, m_per_deg_lat, m_per_deg_lon, q_min_lon, q_max_lon, q_min_lat, q_max_lat }
    }
}

/// The world rings that reach into the clip box, clipped to it in local metres.
pub(super) fn clip_water_rings(
    state: &WorldState,
    settlement: &Settlement,
    clip: &LocalClipBox,
    entries: &[LonLatRingEntry],
) -> Vec<MeterRingWithBbox> {
    let clip_bound_m = clip.clip_bound_m;
    let mut rings: Vec<MeterRingWithBbox> = Vec::new();
    for entry in entries {
        let clipped = clip_world_ring_to_local_box(
            state,
            entry,
            settlement.lon,
            settlement.lat,
            clip.q_min_lon,
            clip.q_max_lon,
            clip.q_min_lat,
            clip.q_max_lat,
            clip.m_per_deg_lon,
            clip.m_per_deg_lat,
            clip_bound_m,
        );
        if let Some(clipped) = clipped {
            let bbox = ring_bbox(&clipped);
            if bbox_overlaps_range(&bbox, clip_bound_m - 50.0) {
                rings.push(MeterRingWithBbox { bbox, ring: clipped });
            }
        }
    }
    rings
}

/// The ground at the settlement as a plane: height at the centre, slope east and north, and
/// the uphill and contour directions.
pub(super) struct ElevationPlane {
    pub e0: f64,
    pub d_edx: f64,
    pub d_edy: f64,
    pub uphill_angle_rad: f64,
    pub contour_angle_rad: f64,
}

/// Sample a 3-point local elevation plane via core's smoothGroundElevation
pub(super) fn sample_elevation_plane(
    state: &WorldState,
    settlement: &Settlement,
    caches: &CityCaches,
    radius_m: f64,
    base_radius_m: f64,
) -> ElevationPlane {
    let probe = f64::max(40.0, base_radius_m * 0.45);
    let e0 = ground_elevation_at(&caches.ground, state, settlement.lon, settlement.lat);
    let [lon_e, lat_e] = local_meters_to_lon_lat(settlement.lon, settlement.lat, probe, 0.0, radius_m);
    let [lon_n, lat_n] = local_meters_to_lon_lat(settlement.lon, settlement.lat, 0.0, probe, radius_m);
    let e_x = ground_elevation_at(&caches.ground, state, lon_e, lat_e);
    let e_y = ground_elevation_at(&caches.ground, state, lon_n, lat_n);
    let d_edx = (e_x - e0) / probe;
    let d_edy = (e_y - e0) / probe;
    let gx_elev = (e_x - e0) * 2.0;
    let gy_elev = (e_y - e0) * 2.0;
    let uphill_angle_rad = if crate::math::len2(gx_elev, gy_elev) > 0.05 { f64::atan2(gy_elev, gx_elev) } else { PI * 0.35 };
    let contour_angle_rad = uphill_angle_rad + PI * 0.5;
    ElevationPlane { e0, d_edx, d_edy, uphill_angle_rad, contour_angle_rad }
}
