//! Every lake, claimed or not: its centre, shore, owners, outline (the drawn lake contour when
//! there is one), area and name.

use super::context::LandmarkContext;
use super::outline::{cells_boundary_rings, rings_area_km2, rings_bounds};
use super::ownership::assign_ownership;
use super::sacred::{SacredCandidate, SacredKind, SacredTarget};
use super::types::{NaturalLandmark, NaturalLandmarkKind};
use super::{is_dry_land, neighbors, LandmarkBuild};
use crate::core::{Waterbody, WaterbodyKind};
use crate::gen::naming::build_markov_model::js_trim;
use crate::js_round;
use crate::summaries::by_id::ById;

/// The cells of each lake, by waterbody id, in cell order.
fn lake_cells_by_waterbody(ctx: &LandmarkContext) -> ById<Vec<u32>> {
    let mut by_wid: ById<Vec<u32>> = ById::default();
    for (c, &wid) in ctx.state.cells.waterbody_id.iter().enumerate() {
        if wid > 0 {
            by_wid.slot(wid as u32).get_or_insert_with(Vec::new).push(c as u32);
        }
    }
    by_wid
}

/// The mean position of `cids` and the cell nearest it (or the mean of the first drawn ring).
fn lake_centre(ctx: &LandmarkContext, w: &Waterbody, cids: &[u32]) -> (f64, f64, u32) {
    let (mut lon, mut lat) = (0.0, 0.0);
    let mut ref_cell = cids.first().copied().unwrap_or(0);
    if !cids.is_empty() {
        for &c in cids {
            let (x, y) = ctx.cell_lon_lat(c as usize);
            lon += x;
            lat += y;
        }
        lon /= cids.len() as f64;
        lat /= cids.len() as f64;
        let mut best = f64::INFINITY;
        for &c in cids {
            let (x, y) = ctx.cell_lon_lat(c as usize);
            let d = (x - lon) * (x - lon) + (y - lat) * (y - lat);
            if d < best {
                best = d;
                ref_cell = c;
            }
        }
    } else if let Some(ring) = w.polygon_rings.first().filter(|r| !r.is_empty()) {
        for p in ring {
            lon += p[0];
            lat += p[1];
        }
        lon /= ring.len() as f64;
        lat /= ring.len() as f64;
    }
    (lon, lat, ref_cell)
}

/// The dry land cells bordering `cids`, in the order they are first met.
fn shore_cells(ctx: &LandmarkContext, cids: &[u32]) -> Vec<u32> {
    let mut shore = Vec::new();
    for &c in cids {
        for &nb in neighbors(&ctx.state.mesh, c as usize) {
            if !shore.contains(&nb) && is_dry_land(ctx.state, nb as usize) {
                shore.push(nb);
            }
        }
    }
    shore
}

/// The drawn contour of the lake when it has one, else the outline of its cells.
fn lake_outlines(ctx: &LandmarkContext, w: &Waterbody, cids: &[u32]) -> Vec<Vec<f64>> {
    let drawn: Vec<Vec<f64>> =
        w.polygon_rings.iter().filter(|r| r.len() >= 3).map(|r| r.iter().flat_map(|p| [p[0], p[1]]).collect()).collect();
    if !drawn.is_empty() {
        return drawn;
    }
    cells_boundary_rings(&ctx.state.mesh, cids, &ctx.state.meta.bounds)
}

/// The lake's kept name, or a fresh one in the language of the culture at `culture_cell`.
fn lake_name(ctx: &mut LandmarkContext, w: &Waterbody, culture_cell: u32, lon: f64, lat: f64, area_km2: f64) -> String {
    let kept = w.name.as_deref().map(js_trim).unwrap_or("");
    if !kept.is_empty() {
        return kept.to_string();
    }
    let word = ctx.pick_word(culture_cell as usize, lon, lat);
    let allow_tarn = w.surface_elevation_meters >= 900.0 && area_km2 <= 180.0;
    let candidates = if w.kind == WaterbodyKind::SaltwaterLake {
        let forms = LandmarkContext::named(&word, &["_ Salt Lake", "_ Salt Sea", "_ Basin"]);
        ctx.prioritize(forms, &[0.45, 0.35, 0.2])
    } else if allow_tarn {
        let forms = LandmarkContext::named(&word, &["Lake _", "_ Tarn", "_ Loch", "_ Mere"]);
        ctx.prioritize(forms, &[0.48, 0.24, 0.16, 0.12])
    } else {
        let forms = LandmarkContext::named(&word, &["Lake _", "_ Mere", "_ Loch"]);
        ctx.prioritize(forms, &[0.64, 0.22, 0.14])
    };
    ctx.unique_name(candidates)
}

/// Names lake `w` (covering `cids`) and records it as a landmark and sacred candidate.
fn add_lake(ctx: &mut LandmarkContext, build: &mut LandmarkBuild, w: &Waterbody, cids: &[u32]) {
    let (lon, lat, ref_cell) = lake_centre(ctx, w, cids);
    let shore = shore_cells(ctx, cids);
    let sample = if shore.is_empty() { cids.to_vec() } else { shore.clone() };
    let cells = &ctx.state.cells;
    let culture_cell = shore.iter().copied().find(|&c| cells.culture_id[c as usize] > 0).or(shore.first().copied());
    let culture_cell = culture_cell.unwrap_or(ref_cell);
    let outlines = lake_outlines(ctx, w, cids);
    let measured = if outlines.is_empty() { 0.0 } else { rings_area_km2(&outlines, ctx.planet_r) };
    let area_km2 = if measured > 0.0 {
        f64::max(1.0, js_round(measured))
    } else {
        js_round(cids.len().max(1) as f64 * ctx.avg_cell_area_km2)
    };
    let name = lake_name(ctx, w, culture_cell, lon, lat, area_km2);
    build.lake_names.push((w.id, name.clone()));
    let mut lm = NaturalLandmark::new(format!("lake:{}", w.id), NaturalLandmarkKind::Lake, culture_cell, lon, lat);
    lm.name = name;
    lm.waterbody_id = Some(w.id);
    lm.waterbody_kind = Some(w.kind);
    assign_ownership(&mut lm, &ctx.state.cells, &sample);
    lm.prominence = (cids.len().max(1) * 100) as f64;
    lm.area_km2 = Some(area_km2);
    if !outlines.is_empty() {
        build.lake_outlines.push((w.id, outlines.clone()));
        lm.bounds = rings_bounds(&outlines);
        lm.outlines = outlines;
    }
    if !sample.is_empty() {
        let target = SacredTarget::Landmark(build.landmarks.len());
        build.candidates.push(SacredCandidate::new(SacredKind::Lake, lon, lat, culture_cell, sample, 0.0, area_km2, target));
    }
    build.landmarks.push(lm);
}

/// Adds every lake (claimed or not) with cells or a drawn contour.
pub(super) fn collect_lakes(ctx: &mut LandmarkContext, build: &mut LandmarkBuild) {
    let by_wid = lake_cells_by_waterbody(ctx);
    let state = ctx.state;
    for w in state.waterbodies.iter().filter(|w| w.kind != WaterbodyKind::Ocean) {
        let cids = by_wid.get(w.id).map_or(&[][..], |v| v.as_slice());
        if cids.is_empty() && w.polygon_rings.first().is_none_or(|r| r.len() < 3) {
            continue;
        }
        add_lake(ctx, build, w, cids);
    }
}
