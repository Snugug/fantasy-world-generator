//! Spatial index construction and parallel water-cell marking for `RenderedDryLandIndex`.

use super::rendered_dry_land_index::{
    DryLandRiverPoly, GridFrame, RenderedDryLandIndex, ShoreEdge, COLS, ROWS,
};
use crate::core::{RiverIslandKind, WaterbodyKind, WorldState};
use crate::gen::hydrology::ring_spatial::{
    collect_covered_grid_cells_f32, GridParityRing, YStripRing,
};
use crate::grid_buckets::GridBuckets;
use rayon::prelude::*;

pub(super) fn build_index(state: &WorldState, stamp: [usize; 8]) -> RenderedDryLandIndex {
    let b = &state.meta.bounds;
    let frame = GridFrame {
        min_lon: b.min_lon,
        min_lat: b.min_lat,
        inv_dx: COLS as f64 / (b.max_lon - b.min_lon).max(1e-6),
        inv_dy: ROWS as f64 / (b.max_lat - b.min_lat).max(1e-6),
    };
    let has_landmass = !state.landmass_polygons.is_empty();
    let build_landmass = || {
        let GridFrame { min_lon, min_lat, inv_dx, inv_dy } = frame;
        GridParityRing::from_f64_rings(
            &state.landmass_polygons,
            min_lon,
            min_lat,
            inv_dx,
            inv_dy,
            COLS,
            ROWS,
        )
    };
    // Avoid nested Rayon fork-join when already running on a worker thread (prevents work-stealing
    // stack inversion if called lazily from inside a per-city task).
    let ((landmass, (lakes, lake_cells)), ((river_polys, river_poly_cells), salt_shore_buckets)) =
        if rayon::current_thread_index().is_some() {
            (
                (build_landmass(), index_lakes(state, frame)),
                (index_river_polys(state, frame), index_salt_shore_edges(state, frame)),
            )
        } else {
            rayon::join(
                || rayon::join(build_landmass, || index_lakes(state, frame)),
                || rayon::join(|| index_river_polys(state, frame), || index_salt_shore_edges(state, frame)),
            )
        };
    let mut index = RenderedDryLandIndex {
        stamp,
        has_landmass,
        frame,
        landmass,
        lakes,
        lake_cells,
        river_polys,
        river_poly_cells,
        salt_shore_buckets,
        cell_may_have_water: vec![0u8; COLS * ROWS],
    };
    if has_landmass {
        mark_cells_that_may_have_water(&mut index);
    }
    index
}

/// Every lake's outline, and the grid cells its bounding box covers.
fn index_lakes(state: &WorldState, frame: GridFrame) -> (Vec<YStripRing>, GridBuckets<u32>) {
    let lakes: Vec<YStripRing> = state
        .waterbodies
        .iter()
        .filter(|wb| wb.kind != WaterbodyKind::Ocean && !wb.polygon_rings.is_empty())
        .map(|wb| YStripRing::from_f64_rings(&wb.polygon_rings))
        .filter(|ys| !ys.is_empty())
        .collect();
    let lake_cells = GridBuckets::build(COLS * ROWS, || {
        lakes.iter().enumerate().flat_map(move |(idx, ys)| {
            frame.cells_of_box([ys.bb[0], ys.bb[1]], [ys.bb[2], ys.bb[3]]).map(move |ci| (ci, idx as u32))
        })
    });
    (lakes, lake_cells)
}

/// Every river water polygon (with its habitable islands), and the grid cells it covers.
fn index_river_polys(state: &WorldState, frame: GridFrame) -> (Vec<DryLandRiverPoly>, GridBuckets<u32>) {
    let mut river_polys = Vec::new();
    let mut covered_pairs: Vec<(u32, u32)> = Vec::new();
    let mut covered_scratch = Vec::with_capacity(64);
    let water_polys = state.rivers.iter().filter_map(|r| r.water_polygons.as_ref()).flatten();
    for poly in water_polys.filter(|p| p.outer_ring.len() >= 6) {
        let outer = YStripRing::from_f32_flat(&poly.outer_ring[..]);
        if outer.is_empty() {
            continue;
        }
        let habitable_islands = poly
            .islands
            .iter()
            .enumerate()
            .filter(|&(idx, isl)| {
                !poly.island_kinds.get(idx).is_some_and(|k| *k == RiverIslandKind::GravelBar) && isl.len() >= 6
            })
            .map(|(_, isl)| YStripRing::from_f32_flat(&isl[..]))
            .filter(|iys| !iys.is_empty())
            .collect();
        let pi = river_polys.len() as u32;
        let GridFrame { min_lon, min_lat, inv_dx, inv_dy } = frame;
        collect_covered_grid_cells_f32(
            &poly.outer_ring[..],
            &outer,
            [min_lon, min_lat],
            [inv_dx, inv_dy],
            [COLS, ROWS],
            &mut covered_scratch,
        );
        covered_pairs.extend(covered_scratch.iter().map(|&ci| (ci as u32, pi)));
        river_polys.push(DryLandRiverPoly { outer, habitable_islands });
    }
    let cells = GridBuckets::build(COLS * ROWS, || covered_pairs.iter().map(|&(ci, pi)| (ci as usize, pi)));
    (river_polys, cells)
}

/// The edges of the landmass outlines (ocean shore) and saltwater lake outlines, by every grid
/// cell their bounding boxes cover.
fn index_salt_shore_edges(state: &WorldState, frame: GridFrame) -> GridBuckets<ShoreEdge> {
    let salt_lakes = state.waterbodies.iter().filter(|wb| wb.kind == WaterbodyKind::SaltwaterLake);
    let rings: Vec<(&[[f64; 2]], bool)> = state
        .landmass_polygons
        .iter()
        .map(|r| (r.as_slice(), true))
        .chain(salt_lakes.flat_map(|wb| wb.polygon_rings.iter().map(|r| (r.as_slice(), false))))
        .filter(|(ring, _)| ring.len() >= 3)
        .collect();
    GridBuckets::build(COLS * ROWS, || {
        rings.iter().flat_map(move |&(ring, is_ocean)| {
            let n = ring.len();
            (0..n).flat_map(move |i| {
                let (a, b) = (ring[i], ring[(i + 1) % n]);
                let e = ShoreEdge { a, b, is_ocean };
                let (lo, hi) = ([a[0].min(b[0]), a[1].min(b[1])], [a[0].max(b[0]), a[1].max(b[1])]);
                frame.cells_of_box(lo, hi).map(move |ci| (ci, e))
            })
        })
    })
}

/// Marks every grid cell holding shore, lake or river water, or whose center is off the land,
/// row by row in parallel.
fn mark_cells_that_may_have_water(index: &mut RenderedDryLandIndex) {
    let f = index.frame;
    let dx = 1.0 / f.inv_dx;
    let dy = 1.0 / f.inv_dy;
    let mut marks = std::mem::take(&mut index.cell_may_have_water);
    let this = &*index;
    let mark_row = |(gy, row_marks): (usize, &mut [u8])| {
        let cy = f.min_lat + (gy as f64 + 0.5) * dy;
        let row = gy * COLS;
        for (gx, mark) in row_marks.iter_mut().enumerate() {
            let ci = row + gx;
            if !this.salt_shore_buckets.of(ci).is_empty()
                || !this.lake_cells.of(ci).is_empty()
                || !this.river_poly_cells.of(ci).is_empty()
                || !this.landmass.contains([f.min_lon + (gx as f64 + 0.5) * dx, cy])
            {
                *mark = 1;
            }
        }
    };
    if rayon::current_thread_index().is_some() {
        marks.chunks_mut(COLS).enumerate().for_each(mark_row);
    } else {
        marks.par_chunks_mut(COLS).enumerate().for_each(mark_row);
    }
    index.cell_may_have_water = marks;
}
