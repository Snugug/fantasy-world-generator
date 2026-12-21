//! `TerritoryGeographySummary` for every polity, province and municipality: anchor, bounds, biome
//! shares, elevation and temperature ranges, mean precipitation, peak seismic hazard, cell-level
//! faith/language/culture shares, and the volcanoes and natural landmarks inside it.

use super::polity_geo::{padded_bounds, PolityGeo};
use super::by_id::ById;
use super::territory_accum::{accumulate_territories, ByTier, Tally, TerritoryAccum, Tier};
use crate::core::{Biome, GeoBounds, Settlement, WorldState, BIOMES};
use crate::gen::natural_landmarks::NaturalLandmark;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct BiomeShare {
    pub biome: Biome,
    pub share: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct IdShare {
    pub id: u32,
    pub share: f64,
}

/// `TerritoryGeographySummary`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct TerritoryGeography {
    pub anchor_lon: f64,
    pub anchor_lat: f64,
    pub bounds: GeoBounds,
    pub biomes: Vec<BiomeShare>,
    pub min_elev_m: f64,
    pub max_elev_m: f64,
    pub min_temp_c: f64,
    pub max_temp_c: f64,
    pub mean_precip_mm: f64,
    pub peak_seismic_hazard: u8,
    pub cell_religions: Vec<IdShare>,
    pub cell_languages: Vec<IdShare>,
    pub cell_cultures: Vec<IdShare>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub volcano_ids: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub natural_landmark_ids: Option<Vec<String>>,
}

/// Lists of ids by territory, each id once, in the order first added.
struct Members<T>(ByTier<Vec<T>>);

impl<T: PartialEq> Members<T> {
    fn new() -> Self {
        Self(ByTier::new())
    }

    fn add(&mut self, tier: Tier, id: u32, v: T) {
        if id == 0 {
            return;
        }
        let list = self.0.slot(tier, id).get_or_insert_with(Vec::new);
        if !list.contains(&v) {
            list.push(v);
        }
    }
}

/// The volcanoes in each territory.
fn volcano_members(state: &WorldState) -> Members<u32> {
    let mut m = Members::new();
    for v in state.volcanoes.iter().filter(|v| v.cell_id < state.mesh.cell_count) {
        for tier in Tier::ALL {
            m.add(tier, tier.id_at(state, v.cell_id as usize), v.id);
        }
    }
    m
}

/// The natural landmarks in each territory (an area landmark in every polity it overlaps).
fn landmark_members(landmarks: &[NaturalLandmark]) -> Members<String> {
    let mut m = Members::new();
    for nl in landmarks {
        let single = [nl.polity_id];
        let polities = if nl.polity_ids.is_empty() { &single[..] } else { &nl.polity_ids[..] };
        for &pid in polities {
            m.add(Tier::Polity, pid, nl.id.clone());
        }
        m.add(Tier::Province, nl.province_id, nl.id.clone());
        m.add(Tier::Municipality, nl.municipality_id, nl.id.clone());
    }
    m
}

/// `tally` as shares of `total`, largest first (ties by id).
fn id_shares(tally: &Tally, total: usize) -> Vec<IdShare> {
    let mut out: Vec<IdShare> = tally.0.iter().filter(|e| e.1 > 0).map(|&(id, n)| IdShare { id, share: n as f64 / total as f64 }).collect();
    out.sort_by(|a, b| b.share.total_cmp(&a.share).then(a.id.cmp(&b.id)));
    out
}

/// The summary of a territory with land cells.
fn summary_of(acc: &TerritoryAccum, anchor: Option<(f64, f64)>, bounds: Option<&GeoBounds>) -> TerritoryGeography {
    let n = acc.count as f64;
    let mut biomes: Vec<BiomeShare> = acc
        .biomes
        .0
        .iter()
        .filter_map(|&(bid, cnt)| BIOMES.get(bid as usize).map(|&biome| BiomeShare { biome, share: cnt as f64 / n }))
        .collect();
    biomes.sort_by(|a, b| b.share.total_cmp(&a.share).then(a.biome.as_str().cmp(b.biome.as_str())));
    let (lon, lat) = anchor.unwrap_or((acc.extent.sum_lon / n, acc.extent.sum_lat / n));
    TerritoryGeography {
        anchor_lon: lon,
        anchor_lat: lat,
        bounds: bounds.cloned().unwrap_or_else(|| acc.extent.bounds.clone()),
        biomes,
        min_elev_m: acc.min_elev.round(),
        max_elev_m: acc.max_elev.round(),
        min_temp_c: (acc.min_temp * 10.0).round() / 10.0,
        max_temp_c: (acc.max_temp * 10.0).round() / 10.0,
        mean_precip_mm: (acc.sum_precip / n).round(),
        peak_seismic_hazard: acc.peak_seismic,
        cell_religions: id_shares(&acc.religions, acc.count),
        cell_languages: id_shares(&acc.languages, acc.count),
        cell_cultures: id_shares(&acc.cultures, acc.count),
        volcano_ids: None,
        natural_landmark_ids: None,
    }
}

/// The summary of a territory without land cells, from its seat's cell (or the map's centre).
fn fallback_summary(state: &WorldState, seat: Option<&Settlement>, geo: Option<&PolityGeo>) -> TerritoryGeography {
    let b = &state.meta.bounds;
    let anchor_lon = geo.map(|g| g.anchor_lon).or(seat.map(|s| s.lon)).unwrap_or((b.min_lon + b.max_lon) * 0.5);
    let anchor_lat = geo.map(|g| g.anchor_lat).or(seat.map(|s| s.lat)).unwrap_or((b.min_lat + b.max_lat) * 0.5);
    let cid = seat.map_or(0, |s| s.cell_id as usize);
    let cells = &state.cells;
    let has_cell = cid < state.mesh.cell_count as usize;
    let biome = if has_cell { BIOMES.get(cells.biome_id[cid] as usize).copied() } else { None };
    let elev = if has_cell { (cells.elevation_meters[cid] as f64).round() } else { 0.0 };
    let temp = if has_cell { (cells.temp_mean_c[cid] as f64 * 10.0).round() / 10.0 } else { 12.0 };
    TerritoryGeography {
        anchor_lon,
        anchor_lat,
        bounds: geo.map_or_else(|| padded_bounds(anchor_lon, anchor_lat, 0.5), |g| g.bounds.clone()),
        biomes: vec![BiomeShare { biome: biome.unwrap_or(Biome::TemperateGrassland), share: 1.0 }],
        min_elev_m: elev,
        max_elev_m: elev,
        min_temp_c: temp,
        max_temp_c: temp,
        mean_precip_mm: if has_cell { (cells.precip_mm[cid] as f64).round() } else { 600.0 },
        peak_seismic_hazard: if has_cell { cells.seismic_hazard[cid] } else { 0 },
        cell_religions: Vec::new(),
        cell_languages: Vec::new(),
        cell_cultures: Vec::new(),
        volcano_ids: None,
        natural_landmark_ids: None,
    }
}

/// `Record<"polity:<id>" | "province:<id>" | "municipality:<id>", TerritoryGeographySummary>`.
pub fn territory_geography_summaries(
    state: &WorldState,
    polity_geo: &[(u32, PolityGeo)],
    landmarks: &[NaturalLandmark],
) -> BTreeMap<String, TerritoryGeography> {
    let accums = accumulate_territories(state);
    let (volcanoes, natural) = (volcano_members(state), landmark_members(landmarks));
    let seats: ById<&Settlement> = state.settlements.iter().map(|s| (s.id, s)).collect();
    let territories = state.polities.iter().map(|p| (Tier::Polity, p.id, p.capital_settlement_id));
    let territories = territories
        .chain(state.provinces.iter().map(|p| (Tier::Province, p.id, p.seat_settlement_id)))
        .chain(state.municipalities.iter().map(|m| (Tier::Municipality, m.id, m.seat_settlement_id)));
    let geo_of: ById<&PolityGeo> = polity_geo.iter().map(|(id, g)| (*id, g)).collect();
    let mut out = BTreeMap::new();
    for (tier, id, seat_id) in territories {
        let seat = seats.get(seat_id).copied();
        let geo = if tier == Tier::Polity { geo_of.get(id).copied() } else { None };
        let mut summary = match accums.get(tier, id) {
            Some(acc) => {
                let anchor = geo.map(|g| (g.anchor_lon, g.anchor_lat)).or(seat.map(|s| (s.lon, s.lat)));
                summary_of(acc, anchor, geo.map(|g| &g.bounds))
            }
            None => fallback_summary(state, seat, geo),
        };
        summary.volcano_ids = volcanoes.0.get(tier, id).cloned();
        summary.natural_landmark_ids = natural.0.get(tier, id).cloned();
        out.insert(format!("{}:{id}", tier.prefix()), summary);
    }
    out
}
