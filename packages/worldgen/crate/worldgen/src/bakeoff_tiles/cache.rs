//! Immutable, `Sync`-safe world-level cache for representative bake-off tile compilation.

use super::macro_prep::{build_macro_rails, build_macro_routes, PreprojectedMacroLine};
use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized, rad_to_deg};
use crate::core::{AdministrativeTier, RealizedSettlementGeometry, RouteMedium, Settlement, WorldState};
use crate::loaded_world::LoadedWorld;
use crate::summaries::label_anchors::polity_label_anchors;
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::{Arc, Mutex};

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

/// Shared immutable tile compilation cache built once per world from `&mut LoadedWorld`.
///
/// Safe to share across any number of Rayon threads via `&SliceTileCache`.
pub struct SliceTileCache {
    pub routes: Vec<PreprojectedMacroLine>,
    pub rails: Vec<PreprojectedMacroLine>,
    pub settlements: Vec<IndexedSettlement>,
    pub country_labels: Vec<LabelAnchor>,
    pub city_labels: Vec<LabelAnchor>,
    capital_coord: (f64, f64),
    settlement_geom: Mutex<FxHashMap<usize, Arc<RealizedSettlementGeometry>>>,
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
    IndexedSettlement {
        index,
        id: s.id,
        lon: s.lon,
        lat: s.lat,
        min_lon: s.lon - pad_lon,
        min_lat: s.lat - pad_lat,
        max_lon: s.lon + pad_lon,
        max_lat: s.lat + pad_lat,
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

fn build_country_labels(state: &WorldState) -> Vec<LabelAnchor> {
    let anchors: FxHashMap<u32, [f64; 2]> = polity_label_anchors(state).into_iter().collect();
    let mut out = Vec::with_capacity(state.polities.len());
    for p in &state.polities {
        if let Some(&[lon, lat]) = anchors.get(&p.id) {
            let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
            out.push(LabelAnchor {
                name: p.name.clone(),
                nx,
                ny,
                category: 5.0,
                priority: 100.0,
                min_zoom: 0,
            });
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

impl SliceTileCache {
    /// Initializes all resident caches on `world` and builds the immutable `SliceTileCache`.
    pub fn build(world: &mut LoadedWorld) -> Self {
        world.ensure_tile_caches();
        let state = &world.state;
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

        let mut pre_geom = FxHashMap::default();
        for (i, s) in state.settlements.iter().enumerate() {
            if let Some(ref g) = s.realized_geometry {
                pre_geom.insert(i, Arc::new((**g).clone()));
            }
        }
        if let Some(cap) = best_cap {
            if !pre_geom.contains_key(&cap.index) {
                if let Some(g) = world.synthesize_settlement_geometry(cap.index) {
                    pre_geom.insert(cap.index, Arc::new(g));
                }
            }
        }

        Self {
            routes,
            rails,
            settlements,
            country_labels,
            city_labels,
            capital_coord,
            settlement_geom: Mutex::new(pre_geom),
        }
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

    /// Thread-safe on-demand lookup/synthesis of a settlement's `RealizedSettlementGeometry`.
    pub fn resolve_settlement_geometry(
        &self,
        world: &LoadedWorld,
        index: usize,
    ) -> Option<Arc<RealizedSettlementGeometry>> {
        if let Some(existing) = self.settlement_geom.lock().unwrap_or_else(|e| e.into_inner()).get(&index) {
            return Some(Arc::clone(existing));
        }
        let geom = Arc::new(world.synthesize_settlement_geometry(index)?);
        let mut map = self.settlement_geom.lock().unwrap_or_else(|e| e.into_inner());
        Some(Arc::clone(map.entry(index).or_insert(geom)))
    }

    /// Returns all settlements whose padded geographic bounding box intersects `[min_lon..max_lon] × [min_lat..max_lat]`.
    pub fn settlements_in_bounds(
        &self,
        min_lon: f64,
        min_lat: f64,
        max_lon: f64,
        max_lat: f64,
    ) -> Vec<&IndexedSettlement> {
        self.settlements
            .iter()
            .filter(|s| s.max_lon >= min_lon && s.min_lon <= max_lon && s.max_lat >= min_lat && s.min_lat <= max_lat)
            .collect()
    }
}
