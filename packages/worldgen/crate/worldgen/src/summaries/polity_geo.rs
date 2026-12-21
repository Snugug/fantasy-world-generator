//! Each polity's land bounds and label anchor (the interior country-label anchor, else its land
//! centroid; a polity with no land is centred on its capital or the map).

use super::by_id::ById;
use super::label_anchors::polity_label_anchors;
use crate::core::{GeoBounds, WorldState};
use serde::Serialize;

/// `PolityGeoSummary`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PolityGeo {
    pub anchor_lon: f64,
    pub anchor_lat: f64,
    pub bounds: GeoBounds,
}

/// A running bounding box and coordinate sum.
#[derive(Clone, Debug)]
pub(crate) struct Extent {
    pub bounds: GeoBounds,
    pub sum_lon: f64,
    pub sum_lat: f64,
}

impl Extent {
    pub fn at(lon: f64, lat: f64) -> Self {
        Self { bounds: GeoBounds { min_lon: lon, min_lat: lat, max_lon: lon, max_lat: lat }, sum_lon: lon, sum_lat: lat }
    }

    /// Grows the box to (`lon`, `lat`) without adding it to the sums.
    pub fn stretch(&mut self, lon: f64, lat: f64) {
        let b = &mut self.bounds;
        if lon < b.min_lon {
            b.min_lon = lon;
        }
        if lon > b.max_lon {
            b.max_lon = lon;
        }
        if lat < b.min_lat {
            b.min_lat = lat;
        }
        if lat > b.max_lat {
            b.max_lat = lat;
        }
    }
}

/// A box of half-width `pad` degrees around (`lon`, `lat`).
pub(crate) fn padded_bounds(lon: f64, lat: f64, pad: f64) -> GeoBounds {
    GeoBounds { min_lon: lon - pad, min_lat: lat - pad, max_lon: lon + pad, max_lat: lat + pad }
}

/// The land extent and cell count of each polity.
fn polity_extents(state: &WorldState) -> ById<(Extent, usize)> {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let mut out: ById<(Extent, usize)> = ById::default();
    for c in 0..mesh.cell_count as usize {
        let pid = cells.polity_id[c] as u32;
        if cells.elevation_meters[c] < 0.0 || pid == 0 {
            continue;
        }
        let (lon, lat) = (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
        match out.slot(pid) {
            Some((e, n)) => {
                e.stretch(lon, lat);
                e.sum_lon += lon;
                e.sum_lat += lat;
                *n += 1;
            }
            slot @ None => *slot = Some((Extent::at(lon, lat), 1)),
        }
    }
    out
}

/// The geography of every polity, in polity order.
pub fn polity_geo_summaries(state: &WorldState) -> Vec<(u32, PolityGeo)> {
    let extents = polity_extents(state);
    let anchors: ById<[f64; 2]> = polity_label_anchors(state).into_iter().collect();
    let capital: ById<[f64; 2]> = state.settlements.iter().map(|s| (s.id, [s.lon, s.lat])).collect();
    let b = &state.meta.bounds;
    let mut out = Vec::with_capacity(state.polities.len());
    for p in &state.polities {
        let geo = match extents.get(p.id) {
            Some((e, n)) => {
                let anchor = anchors.get(p.id).copied().unwrap_or([e.sum_lon / *n as f64, e.sum_lat / *n as f64]);
                PolityGeo { anchor_lon: anchor[0], anchor_lat: anchor[1], bounds: e.bounds.clone() }
            }
            None => {
                let mid = ((b.min_lon + b.max_lon) * 0.5, (b.min_lat + b.max_lat) * 0.5);
                let [lon, lat] = capital.get(p.capital_settlement_id).copied().unwrap_or([mid.0, mid.1]);
                PolityGeo { anchor_lon: lon, anchor_lat: lat, bounds: padded_bounds(lon, lat, 0.5) }
            }
        };
        out.push((p.id, geo));
    }
    out
}
