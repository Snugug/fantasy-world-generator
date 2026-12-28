//! Immutable, `Sync`-safe world-level cache for representative bake-off tile compilation.
//!
//! Uses lock-free `OnceLock` slots for lazy on-demand city synthesis (no capital pre-synthesis)
//! and 32×32 CSR spatial grids over `[0, 1]²` normalized Mercator for O(1) tile queries.

use super::macro_prep::{build_macro_rails, build_macro_routes, PreprojectedMacroLine};
use super::spatial_grid::MercatorCsrGrid;
use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized, rad_to_deg};
use crate::core::{AdministrativeTier, RealizedSettlementGeometry, RouteMedium, Settlement, WorldState};
use crate::loaded_world::LoadedWorld;
use crate::summaries::label_anchors::polity_label_anchors;
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::Arc;

use super::rayon_once::RayonOnceCell;

/// Pre-indexed settlement bounding box and metadata for fast tile queries.
#[derive(Clone, Debug)]
pub struct IndexedSettlement {
    pub index: usize,
    pub id: u32,
    pub lon: f64,
    pub lat: f64,
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub population: f64,
    pub is_capital: bool,
    pub has_rail: bool,
}

/// Preprojected point label anchor (polity realm title or settlement marker/label).
#[derive(Clone, Debug)]
pub struct LabelAnchor {
    pub name: String,
    pub nx: f64,
    pub ny: f64,
    pub category: f32,
    pub priority: f32,
    pub min_zoom: u32,
}

/// 32×32 CSR spatial indices for all world-level vector & label collections.
pub struct SliceSpatialGrids {
    pub routes: MercatorCsrGrid,
    pub rails: MercatorCsrGrid,
    pub settlements: MercatorCsrGrid,
    pub country_labels: MercatorCsrGrid,
    pub city_labels: MercatorCsrGrid,
    pub pre_river_lines: MercatorCsrGrid,
    pub pre_tri_rivers: MercatorCsrGrid,
    pub coastlines: MercatorCsrGrid,
    pub borders: MercatorCsrGrid,
    pub map_frame: MercatorCsrGrid,
}

/// Shared immutable tile compilation cache built once per world from `&mut LoadedWorld`.
///
/// Safe to share across any number of Rayon threads via `&SliceTileCache`.
pub struct SliceTileCache {
    pub routes: Vec<PreprojectedMacroLine>,
    pub rails: Vec<PreprojectedMacroLine>,
    pub settlements: Vec<IndexedSettlement>,
    pub country_labels: Vec<LabelAnchor>,
    pub city_labels: Vec<LabelAnchor>,
    pub grids: SliceSpatialGrids,
    capital_coord: (f64, f64),
    pub(super) extra_chars: String,
    settlement_geom: Vec<RayonOnceCell<Option<Arc<RealizedSettlementGeometry>>>>,
}

fn settlement_rail_ids(state: &WorldState) -> FxHashSet<u32> {
    let mut ids = FxHashSet::default();
    for r in &state.routes {
        if r.medium == RouteMedium::Rail {
            if r.from_settlement_id >= 0 {
                ids.insert(r.from_settlement_id as u32);
            }
            if r.to_settlement_id >= 0 {
                ids.insert(r.to_settlement_id as u32);
            }
        }
    }
    ids
}

fn index_settlement(index: usize, s: &Settlement, radius_m: f64, rail_ids: &FxHashSet<u32>) -> IndexedSettlement {
    let (mut max_lon_r, mut max_lat_r) = (0.0_f64, 0.0_f64);
    for &[lon, lat] in &s.boundary_polygon {
        max_lon_r = max_lon_r.max((lon - s.lon).abs());
        max_lat_r = max_lat_r.max((lat - s.lat).abs());
    }
    let cos_lat = deg_to_rad(s.lat).cos().max(0.05);
    let min_pad_lat = rad_to_deg(10_500.0 / radius_m);
    let min_pad_lon = rad_to_deg(10_500.0 / (radius_m * cos_lat));
    let pad_lon = (max_lon_r * 5.0).max(min_pad_lon);
    let pad_lat = (max_lat_r * 5.0).max(min_pad_lat);
    let (min_lon, max_lon) = (s.lon - pad_lon, s.lon + pad_lon);
    let (min_lat, max_lat) = (s.lat - pad_lat, s.lat + pad_lat);
    let [min_nx, min_ny] = lon_lat_to_mercator_normalized(min_lon, max_lat);
    let [max_nx, max_ny] = lon_lat_to_mercator_normalized(max_lon, min_lat);
    IndexedSettlement {
        index,
        id: s.id,
        lon: s.lon,
        lat: s.lat,
        min_lon,
        min_lat,
        max_lon,
        max_lat,
        min_nx,
        min_ny,
        max_nx,
        max_ny,
        population: s.population,
        is_capital: s.administrative_tier == AdministrativeTier::Capital,
        has_rail: rail_ids.contains(&s.id),
    }
}

fn pick_capital_settlement(settlements: &[IndexedSettlement]) -> Option<&IndexedSettlement> {
    let best_by = |pred: fn(&IndexedSettlement) -> bool| {
        settlements
            .iter()
            .filter(|s| pred(s))
            .max_by(|a, b| a.population.total_cmp(&b.population).then_with(|| b.id.cmp(&a.id)))
    };
    best_by(|s| s.is_capital && s.has_rail)
        .or_else(|| best_by(|s| s.is_capital))
        .or_else(|| best_by(|s| s.has_rail))
        .or_else(|| best_by(|_| true))
}

pub(super) fn build_country_labels(state: &WorldState) -> Vec<LabelAnchor> {
    let anchors: FxHashMap<u32, [f64; 2]> = polity_label_anchors(state).into_iter().collect();
    let mut out = Vec::with_capacity(state.polities.len());
    for p in &state.polities {
        if let Some(&[lon, lat]) = anchors.get(&p.id) {
            let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
            out.push(LabelAnchor { name: p.name.clone(), nx, ny, category: 5.0, priority: 100.0, min_zoom: 0 });
        }
    }
    out
}

fn build_city_labels(state: &WorldState) -> Vec<LabelAnchor> {
    let mut out = Vec::with_capacity(state.settlements.len());
    for s in &state.settlements {
        let is_cap = s.administrative_tier == AdministrativeTier::Capital;
        let category = match s.administrative_tier {
            AdministrativeTier::Capital => 4.0,
            AdministrativeTier::Provincial => 3.0,
            AdministrativeTier::Municipal => 2.0,
            AdministrativeTier::None => 1.0,
        };
        let min_zoom = if is_cap { 0 } else { 4 };
        let priority = if is_cap {
            40.0
        } else {
            let hash = s.id.wrapping_mul(2_654_435_761) as f64 / 4_294_967_296.0;
            (20.0 + hash * 0.99) as f32
        };
        let [nx, ny] = lon_lat_to_mercator_normalized(s.lon, s.lat);
        out.push(LabelAnchor { name: s.name.clone(), nx, ny, category, priority, min_zoom });
    }
    out
}

fn build_spatial_grids(
    world: &LoadedWorld,
    routes: &[PreprojectedMacroLine],
    rails: &[PreprojectedMacroLine],
    settlements: &[IndexedSettlement],
    country_labels: &[LabelAnchor],
    city_labels: &[LabelAnchor],
) -> SliceSpatialGrids {
    let sc = world.static_vector_tile_cache().expect("static_vector_tile_cache initialized");
    let rlines = world.pre_river_lines().expect("pre_river_lines initialized");
    let rtris = world.pre_tri_rivers().expect("pre_tri_rivers initialized");

    let (g_routes, (g_rails, g_settle)) = rayon::join(
        || MercatorCsrGrid::build(routes.len(), |i| [routes[i].min_nx, routes[i].min_ny, routes[i].max_nx, routes[i].max_ny]),
        || {
            rayon::join(
                || MercatorCsrGrid::build(rails.len(), |i| [rails[i].min_nx, rails[i].min_ny, rails[i].max_nx, rails[i].max_ny]),
                || MercatorCsrGrid::build(settlements.len(), |i| [settlements[i].min_nx, settlements[i].min_ny, settlements[i].max_nx, settlements[i].max_ny]),
            )
        },
    );
    let ((g_clbl, g_slbl), (g_rl, g_rt)) = rayon::join(
        || {
            (
                MercatorCsrGrid::build(country_labels.len(), |i| [country_labels[i].nx, country_labels[i].ny, country_labels[i].nx, country_labels[i].ny]),
                MercatorCsrGrid::build(city_labels.len(), |i| [city_labels[i].nx, city_labels[i].ny, city_labels[i].nx, city_labels[i].ny]),
            )
        },
        || {
            (
                MercatorCsrGrid::build(rlines.len(), |i| [rlines[i].min_nx, rlines[i].min_ny, rlines[i].max_nx, rlines[i].max_ny]),
                MercatorCsrGrid::build(rtris.len(), |i| [rtris[i].min_nx, rtris[i].min_ny, rtris[i].max_nx, rtris[i].max_ny]),
            )
        },
    );
    let coastlines = MercatorCsrGrid::build(sc.coastlines.len(), |i| [sc.coastlines[i].min_nx, sc.coastlines[i].min_ny, sc.coastlines[i].max_nx, sc.coastlines[i].max_ny]);
    let borders = MercatorCsrGrid::build(sc.borders.len(), |i| [sc.borders[i].min_nx, sc.borders[i].min_ny, sc.borders[i].max_nx, sc.borders[i].max_ny]);
    let map_frame = MercatorCsrGrid::build(sc.map_frame.len(), |i| [sc.map_frame[i].min_nx, sc.map_frame[i].min_ny, sc.map_frame[i].max_nx, sc.map_frame[i].max_ny]);

    SliceSpatialGrids {
        routes: g_routes,
        rails: g_rails,
        settlements: g_settle,
        country_labels: g_clbl,
        city_labels: g_slbl,
        pre_river_lines: g_rl,
        pre_tri_rivers: g_rt,
        coastlines,
        borders,
        map_frame,
    }
}

impl SliceTileCache {
    /// Initializes all resident caches on `world` and builds the immutable `SliceTileCache`.
    /// Does NOT pre-synthesize any city (including the capital); synthesis runs lazily on demand.
    pub fn build(world: &LoadedWorld) -> Self {
        world.ensure_tile_caches();
        if let Some(tc) = world.terrain_tile_cache() {
            let _ = tc.escarpments(&world.state);
        }
        let state = &world.state;
        let _ = crate::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index(state);
        let rail_ids = settlement_rail_ids(state);
        let radius_m = state.meta.planet_radius_meters;
        let settlements: Vec<IndexedSettlement> = state
            .settlements
            .iter()
            .enumerate()
            .map(|(i, s)| index_settlement(i, s, radius_m, &rail_ids))
            .collect();

        let best_cap = pick_capital_settlement(&settlements);
        let capital_coord = best_cap.map(|s| (s.lon, s.lat)).unwrap_or_else(|| {
            let b = &state.meta.bounds;
            ((b.min_lon + b.max_lon) * 0.5, (b.min_lat + b.max_lat) * 0.5)
        });

        let ((routes, rails), (country_labels, city_labels)) = rayon::join(
            || rayon::join(|| build_macro_routes(state), || build_macro_rails(state)),
            || rayon::join(|| build_country_labels(state), || build_city_labels(state)),
        );

        let settlement_geom: Vec<RayonOnceCell<Option<Arc<RealizedSettlementGeometry>>>> = state
            .settlements
            .iter()
            .map(|s| {
                let lock = RayonOnceCell::new();
                if let Some(ref g) = s.realized_geometry {
                    lock.set_precomputed(Some(Arc::new((**g).clone())));
                }
                lock
            })
            .collect();

        let grids = build_spatial_grids(world, &routes, &rails, &settlements, &country_labels, &city_labels);
        let extra_chars = world.world_extra_chars();

        Self {
            routes,
            rails,
            settlements,
            country_labels,
            city_labels,
            grids,
            capital_coord,
            extra_chars,
            settlement_geom,
        }
    }

    /// Unique non-ASCII characters (plus uppercase forms) across all world names for glyph atlas parity.
    #[inline]
    pub fn world_extra_chars(&self) -> &str {
        &self.extra_chars
    }

    /// Geographic `(lon, lat)` of the largest rail-connected capital (with graceful fallbacks).
    #[inline]
    pub fn capital_coord(&self) -> (f64, f64) {
        self.capital_coord
    }

    /// Slippy-map `(x, y)` tile coordinate containing `capital_coord()` at zoom `z`.
    pub fn capital_tile_coord(&self, z: u32) -> (u32, u32) {
        let (lon, lat) = self.capital_coord;
        let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
        let scale = (1u64 << z.min(30)) as f64;
        let max_idx = ((1u64 << z.min(30)) - 1) as u32;
        let x = ((nx * scale).floor().max(0.0) as u32).min(max_idx);
        let y = ((ny * scale).floor().max(0.0) as u32).min(max_idx);
        (x, y)
    }

    /// Lock-free O(1) lookup / single-flight on-demand synthesis of a settlement's geometry.
    pub fn resolve_settlement_geometry(
        &self,
        world: &LoadedWorld,
        index: usize,
    ) -> Option<Arc<RealizedSettlementGeometry>> {
        let slot = self.settlement_geom.get(index)?;
        slot.get_or_init(|| world.synthesize_settlement_geometry(index).map(Arc::new))
            .as_ref()
            .map(Arc::clone)
    }

    /// Returns whether settlement `index` has already been synthesized/cached (test/diagnostic helper).
    #[inline]
    pub fn is_settlement_cached(&self, index: usize) -> bool {
        self.settlement_geom.get(index).is_some_and(|slot| slot.get().is_some())
    }

    /// Returns all settlements whose padded geographic bounding box intersects `[min_lon..max_lon] × [min_lat..max_lat]`.
    pub fn settlements_in_bounds(
        &self,
        min_lon: f64,
        min_lat: f64,
        max_lon: f64,
        max_lat: f64,
    ) -> Vec<&IndexedSettlement> {
        let [lo_x, lo_y] = lon_lat_to_mercator_normalized(min_lon, max_lat);
        let [hi_x, hi_y] = lon_lat_to_mercator_normalized(max_lon, min_lat);
        let mut cands = Vec::new();
        self.grids.settlements.collect_sorted([lo_x, lo_y], [hi_x, hi_y], &mut cands);
        cands
            .into_iter()
            .filter_map(|idx| {
                let s = &self.settlements[idx as usize];
                (s.max_lon >= min_lon && s.min_lon <= max_lon && s.max_lat >= min_lat && s.min_lat <= max_lat)
                    .then_some(s)
            })
            .collect()
    }
}
