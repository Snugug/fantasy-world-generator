//! World summaries the app shows but never draws from the tiles: natural landmarks, polity and
//! territory geography, interior label anchors and town accessibility details, encoded as JSB for
//! the resident `LoadedWorld`.

pub mod by_id;
pub mod city_a11y;
pub mod label_anchors;
pub mod polity_geo;
pub mod territory;
mod territory_accum;

use crate::core::{CityLandmarkFeature, CityWardPolygon, WorldState};
use crate::gen::natural_landmarks::{extract_natural_landmarks, NaturalLandmarks};
use crate::loaded_world::LoadedWorld;
use city_a11y::{city_a11y_details, CityFrame};
use fmg_js::jsb;
use label_anchors::{polity_label_anchors, region_label_anchors};
use by_id::ById;

fn encode<T: serde::Serialize>(value: &T, what: &str) -> Result<Vec<u8>, String> {
    jsb::to_bytes(value).map_err(|e| format!("{what}: encode: {e}"))
}

/// `[id, lon, lat, id, lon, lat, ...]`.
fn flat_anchors(anchors: Vec<(u32, [f64; 2])>) -> Vec<f64> {
    anchors.into_iter().flat_map(|(id, [lon, lat])| [id as f64, lon, lat]).collect()
}

/// Runs `a` and `b`, at once when built with threads.
fn join<A: Send, B: Send>(a: impl FnOnce() -> A + Send, b: impl FnOnce() -> B + Send) -> (A, B) {
    #[cfg(feature = "parallel")]
    {
        rayon::join(a, b)
    }
    #[cfg(not(feature = "parallel"))]
    {
        (a(), b())
    }
}

/// Province label anchors, kept clear of the realm label and the province's towns.
pub fn province_label_anchors(state: &WorldState) -> Vec<(u32, [f64; 2])> {
    let realm: ById<[f64; 2]> = polity_label_anchors(state).into_iter().collect();
    let mut avoid: ById<Vec<[f64; 2]>> = ById::default();
    for p in &state.provinces {
        avoid.insert(p.id, realm.get(p.polity_id).map(|&pt| vec![pt]).unwrap_or_default());
    }
    for s in &state.settlements {
        let prov = s.province_id.unwrap_or_else(|| state.cells.province_id.get(s.cell_id as usize).map_or(0, |&p| p as u32));
        if let Some(pts) = avoid.get_mut(prov).filter(|_| prov > 0) {
            pts.push([s.lon, s.lat]);
        }
    }
    region_label_anchors(state, &state.cells.province_id, &avoid)
}

/// Municipality label anchors, kept clear of the municipality's towns.
pub fn municipality_label_anchors(state: &WorldState) -> Vec<(u32, [f64; 2])> {
    let mut avoid: ById<Vec<[f64; 2]>> = state.municipalities.iter().map(|m| (m.id, Vec::new())).collect();
    for s in &state.settlements {
        let muni = s.municipality_id.unwrap_or_else(|| state.cells.municipality_id.get(s.cell_id as usize).map_or(0, |&m| m as u32));
        if let Some(pts) = avoid.get_mut(muni).filter(|_| muni > 0) {
            pts.push([s.lon, s.lat]);
        }
    }
    region_label_anchors(state, &state.cells.municipality_id, &avoid)
}

impl LoadedWorld {
    /// The natural landmarks of the resident world, extracted once.
    fn natural_landmarks(&mut self) -> &NaturalLandmarks {
        let state = &self.state;
        self.natural_landmarks.get_or_insert_with(|| extract_natural_landmarks(state))
    }

    /// `{ naturalLandmarks, lakeNames, lakeOutlines, volcanoSacredReligionIds }` as JSB.
    pub fn natural_landmarks_jsb(&mut self) -> Result<Vec<u8>, String> {
        encode(self.natural_landmarks(), "natural landmarks")
    }

    /// `Record<polityId, PolityGeoSummary>` as JSB.
    pub fn polity_geo_jsb(&self) -> Result<Vec<u8>, String> {
        encode(&crate::numbered_record(polity_geo::polity_geo_summaries(&self.state)), "polity geography")
    }

    /// `Record<territoryKey, TerritoryGeographySummary>` as JSB.
    pub fn territory_geography_jsb(&mut self) -> Result<Vec<u8>, String> {
        let state = &self.state;
        let geo = match self.natural_landmarks {
            Some(_) => polity_geo::polity_geo_summaries(state),
            None => {
                let (geo, nl) = join(|| polity_geo::polity_geo_summaries(state), || extract_natural_landmarks(state));
                self.natural_landmarks = Some(nl);
                geo
            }
        };
        let landmarks = self.natural_landmarks.as_ref().map_or(&[][..], |nl| &nl.natural_landmarks[..]);
        encode(&territory::territory_geography_summaries(state, &geo, landmarks), "territory geography")
    }

    /// Polity label anchors as `[id, lon, lat, ...]`.
    pub fn polity_label_anchors(&self) -> Vec<f64> {
        flat_anchors(polity_label_anchors(&self.state))
    }

    /// Province label anchors as `[id, lon, lat, ...]`.
    pub fn province_label_anchors(&self) -> Vec<f64> {
        flat_anchors(province_label_anchors(&self.state))
    }

    /// Municipality label anchors as `[id, lon, lat, ...]`.
    pub fn municipality_label_anchors(&self) -> Vec<f64> {
        flat_anchors(municipality_label_anchors(&self.state))
    }

    /// The accessibility details of `state.settlements[index]` from its realized geometry's
    /// `[wards, landmarks]` (JSB), as JSB `{ wards, landmarks }`.
    pub fn city_a11y_jsb(&self, index: usize, geometry: &[u8]) -> Result<Vec<u8>, String> {
        let s = self.state.settlements.get(index).ok_or_else(|| format!("no settlement at index {index}"))?;
        let (wards, landmarks): (Vec<CityWardPolygon>, Vec<CityLandmarkFeature>) =
            jsb::from_bytes(geometry).map_err(|e| format!("city geometry: decode: {e}"))?;
        let frame = CityFrame { origin_lon: s.lon, origin_lat: s.lat, planet_radius_meters: self.state.meta.planet_radius_meters };
        encode(&city_a11y_details(frame, &wards, &landmarks), "city accessibility")
    }
}
