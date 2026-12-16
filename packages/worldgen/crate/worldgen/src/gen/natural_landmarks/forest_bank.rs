//! Which bank of which major river each forest cell lies on, so forest tracts split cleanly along
//! major rivers, and the named river each forest cell lies along.

use super::context::LandmarkContext;
use crate::core::{River, BIOMES, Biome};

const GW: usize = 64;
const GH: usize = 36;

/// Forest cells, the major rivers, and each cell's nearest major river bank.
pub(super) struct ForestBankIndex<'a> {
    pub is_forest: Vec<bool>,
    pub major_rivers: Vec<&'a River>,
    /// Id of the nearest major river (0 when none is near).
    pub bank_river_id: Vec<u32>,
    /// Which side of that river the cell lies on.
    pub bank_side: Vec<i8>,
    /// Index into `major_rivers` of the first named river passing near the cell.
    pub named_river: Vec<Option<usize>>,
}

impl ForestBankIndex<'_> {
    /// Whether stepping from `u` to `v` crosses a major river.
    pub fn crosses_major_river(&self, u: usize, v: usize) -> bool {
        let ru = self.bank_river_id[u];
        ru != 0 && ru == self.bank_river_id[v] && self.bank_side[u] != self.bank_side[v]
    }
}

/// Whether `biome` is a forest.
pub(super) fn is_forest_biome(biome: Biome) -> bool {
    matches!(
        biome,
        Biome::BorealForest
            | Biome::TemperateRainforest
            | Biome::TemperateDeciduousForest
            | Biome::TropicalSeasonalForest
            | Biome::TropicalRainforest
    )
}

/// A coarse lon/lat grid over the map for finding forest cells near a river segment.
struct Grid {
    min_lon: f64,
    min_lat: f64,
    inv_lon: f64,
    inv_lat: f64,
    /// Squared reach (degrees²) from a river segment's midpoint.
    search_d2: f64,
    buckets: Vec<Vec<u32>>,
}

impl Grid {
    fn new(ctx: &LandmarkContext) -> Self {
        let lon_span = f64::max(1e-4, ctx.max_lon - ctx.min_lon);
        let lat_span = f64::max(1e-4, ctx.max_lat - ctx.min_lat);
        let (inv_lon, inv_lat) = (GW as f64 / lon_span, GH as f64 / lat_span);
        let search_deg = f64::max(lon_span / GW as f64, lat_span / GH as f64) * 0.9;
        let search_d2 = search_deg * search_deg;
        Self { min_lon: ctx.min_lon, min_lat: ctx.min_lat, inv_lon, inv_lat, search_d2, buckets: vec![Vec::new(); GW * GH] }
    }

    /// The grid column and row holding (`lon`, `lat`), clamped to the grid.
    fn slot(&self, lon: f64, lat: f64) -> (usize, usize) {
        let clamp = |v: f64, n: usize| if v < 0.0 { 0 } else if v >= n as f64 { n - 1 } else { v as usize };
        (clamp(((lon - self.min_lon) * self.inv_lon).floor(), GW), clamp(((lat - self.min_lat) * self.inv_lat).floor(), GH))
    }
}

/// Rivers of at least two segments, largest peak discharge first; the top 45% are major.
fn major_rivers(rivers: &[River]) -> Vec<&River> {
    let ranked: Vec<(&River, f64)> = rivers
        .iter()
        .filter(|rv| rv.coordinates.len() >= 4)
        .map(|rv| {
            let max_q = rv.discharge_at_vertex.iter().fold(0.0_f64, |m, &q| if q as f64 > m { q as f64 } else { m });
            (rv, if max_q > 0.0 { max_q } else { rv.coordinates.len() as f64 })
        })
        .collect();
    let ranked = crate::stable_sorted(ranked, &|a, b| crate::ord(b.1 - a.1));
    let cutoff = f64::max(1.0, (ranked.len() as f64 * 0.45).ceil()) as usize;
    ranked.into_iter().take(cutoff).map(|(rv, _)| rv).collect()
}

/// Records every forest cell within reach of the segments of major river `r_idx`.
fn index_river(ctx: &LandmarkContext, grid: &Grid, idx: &mut ForestBankIndex, dist2: &mut [f64], r_idx: usize) {
    let rv = idx.major_rivers[r_idx];
    let has_name = !rv.name.is_empty();
    let pts: Vec<(f64, f64)> = rv.coordinates.chunks_exact(2).map(|p| (p[0] as f64, p[1] as f64)).collect();
    for seg in pts.windows(2) {
        let ((ax, ay), (bx, by)) = (seg[0], seg[1]);
        let (dx, dy) = (bx - ax, by - ay);
        if dx == 0.0 && dy == 0.0 {
            continue;
        }
        let (mx, my) = ((ax + bx) * 0.5, (ay + by) * 0.5);
        let (gx0, gy0) = grid.slot(mx, my);
        for gy in gy0.saturating_sub(1)..=(gy0 + 1).min(GH - 1) {
            for gx in gx0.saturating_sub(1)..=(gx0 + 1).min(GW - 1) {
                for &c in &grid.buckets[gy * GW + gx] {
                    let c = c as usize;
                    let (cx, cy) = ctx.cell_lon_lat(c);
                    let (ddx, ddy) = (cx - mx, cy - my);
                    let d2 = ddx * ddx + ddy * ddy;
                    if d2 > grid.search_d2 {
                        continue;
                    }
                    if has_name && idx.named_river[c].is_none() {
                        idx.named_river[c] = Some(r_idx);
                    }
                    if d2 < dist2[c] {
                        dist2[c] = d2;
                        idx.bank_river_id[c] = rv.id;
                        idx.bank_side[c] = if dx * (cy - ay) - dy * (cx - ax) >= 0.0 { 1 } else { -1 };
                    }
                }
            }
        }
    }
}

/// The forest cells of the map and their major river banks.
pub(super) fn build_forest_bank_index<'a>(ctx: &LandmarkContext<'a>) -> ForestBankIndex<'a> {
    let state = ctx.state;
    let n = state.mesh.cell_count as usize;
    let mut grid = Grid::new(ctx);
    let mut is_forest = vec![false; n];
    for c in (0..n).filter(|&c| super::is_dry_land(state, c)) {
        let biome = BIOMES.get(state.cells.biome_id[c] as usize);
        if !biome.is_some_and(|&b| is_forest_biome(b)) {
            continue;
        }
        is_forest[c] = true;
        let (lon, lat) = ctx.cell_lon_lat(c);
        let (gx, gy) = grid.slot(lon, lat);
        grid.buckets[gy * GW + gx].push(c as u32);
    }
    let rivers = major_rivers(&state.rivers);
    let mut idx = ForestBankIndex { is_forest, major_rivers: rivers, bank_river_id: vec![0; n], bank_side: vec![0; n], named_river: vec![None; n] };
    let mut dist2 = vec![f64::INFINITY; n];
    for r_idx in 0..idx.major_rivers.len() {
        index_river(ctx, &grid, &mut idx, &mut dist2, r_idx);
    }
    idx
}
