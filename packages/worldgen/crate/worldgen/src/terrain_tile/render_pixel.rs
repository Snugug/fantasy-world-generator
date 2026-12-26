//! One pixel of a terrain field tile (`render.rs`): the triangle under it, the nearest real cell, and
//! the ground, rain and temperature there.

use super::cache::TerrainTileCache;
use super::escarpment::apply_waterfall_escarpment_elevation;
use super::render::{TileFrame, ABYSS};
use super::tri::LoadedTri;
use crate::core::terrain_surface::compute_cell_elevation_gradients::surface_elevation_in_triangle;
use crate::core::terrain_surface::ground_candidate_ids::IdBuildScratch;
use crate::core::terrain_surface::ground_candidates_of::{
    filter_ground_candidates_for_box, smooth_ground_elevation_from_ids, smooth_ground_elevation_with_candidates, GroundCand,
    GroundCandidates, GroundInputs,
};
use crate::core::terrain_surface::volcanic_relief::evaluate_volcanic_relief_specs_at_lon_lat;
use crate::core::terrain_surface::volcanic_relief_profiles::VolcanoReliefSpec;
use rustc_hash::FxHashMap;

/// The ground candidates of the last real cell a band sampled: at z ≥ 6 those of every cell it met,
/// filtered to the tile; below that, the cell's ids in the cache's id table. A band reuses its
/// buffers, so sampling allocates nothing per pixel.
struct NearCandidates {
    cell: usize,
    lon: f64,
    lat: f64,
    elev: f64,
    /// At z ≥ 6, the candidates of `cell` filtered to the tile.
    current: GroundCandidates,
    scratch: IdBuildScratch,
    by_cell: FxHashMap<usize, GroundCandidates>,
}

impl NearCandidates {
    fn new() -> Self {
        let current = GroundCandidates { entries: Vec::new(), land_mode: 0, max_elev: f32::INFINITY };
        Self { cell: usize::MAX, lon: 0.0, lat: 0.0, elev: 0.0, current, scratch: IdBuildScratch::default(), by_cell: FxHashMap::default() }
    }

    /// Moves on to real cell `near`: its site, its height and (z ≥ 6) its candidates.
    fn load(&mut self, f: &TileFrame<'_>, near: usize) {
        let (c, state) = (f.cache, f.state);
        self.cell = near;
        self.lon = state.mesh.cell_lon[near] as f64;
        self.lat = state.mesh.cell_lat[near] as f64;
        self.elev = c.base_elev[near] as f64;
        if !f.use_filtered {
            return;
        }
        if !self.by_cell.contains_key(&near) {
            let inputs = ground_inputs(f);
            let (ids, land_mode) = c.cand_ids.of(inputs, near, &mut self.scratch);
            let entries: Vec<GroundCand> = ids.iter().map(|&id| inputs.candidate(self.lon, self.lat, id)).collect();
            let full = GroundCandidates { entries, land_mode, max_elev: f32::INFINITY };
            let [min_lon, max_lon, min_lat, max_lat] = f.query;
            let filtered = filter_ground_candidates_for_box(&full, min_lon, max_lon, min_lat, max_lat).into_owned();
            self.by_cell.insert(near, filtered);
        }
        let kept = &self.by_cell[&near];
        self.current.entries.clear();
        self.current.entries.extend_from_slice(&kept.entries);
        self.current.land_mode = kept.land_mode;
    }
}

/// The tile cache's ground: volcano-raised cell heights and their gradients and reach.
#[inline]
pub(super) fn ground_inputs<'a>(f: &TileFrame<'a>) -> GroundInputs<'a> {
    GroundInputs { state: f.state, field: &f.cache.ground, elev: &f.cache.base_elev }
}

/// One band's walk: the triangle and cell it is at, where its current row started, and the
/// volcanoes whose relief reaches the band's latitudes.
pub(super) struct BandWalk<'a> {
    tri: LoadedTri,
    last_cell: usize,
    row_start_tri: i32,
    row_start_cell: usize,
    cand: NearCandidates,
    volcanoes: Vec<&'a VolcanoReliefSpec>,
}

impl<'a> BandWalk<'a> {
    /// A walk from triangle `init_tri` and cell `init_cell` over a band whose rows sample latitudes
    /// `q_lats` (clamped onto the map), in the order they are sampled.
    pub(super) fn new(f: &TileFrame<'a>, init_tri: i32, init_cell: usize, q_lats: impl Iterator<Item = f64>) -> Self {
        let mut tri = LoadedTri::empty();
        if f.tri_count > 0 && init_tri >= 0 && init_tri < f.tri_count {
            tri.load(f.cache, init_tri);
        }
        let cand = NearCandidates::new();
        let (lo, hi) = q_lats.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), q| (lo.min(q), hi.max(q)));
        // The tile's volcanoes (in their order) whose relief's box reaches the band's rows.
        let volcanoes = f.volcano_specs.iter().copied().filter(|s| s.max_lat >= lo && s.min_lat <= hi).collect();
        Self { row_start_tri: tri.idx, tri, last_cell: init_cell, row_start_cell: init_cell, cand, volcanoes }
    }

    /// Back to where the previous row started.
    pub(super) fn restart_row(&mut self, cache: &TerrainTileCache) {
        if self.row_start_tri >= 0 && self.row_start_tri != self.tri.idx {
            self.tri.load(cache, self.row_start_tri);
        }
        self.last_cell = self.row_start_cell;
    }

    /// The current row starts where the walk is now.
    pub(super) fn mark_row_start(&mut self) {
        self.row_start_tri = self.tri.idx;
        self.row_start_cell = self.last_cell;
    }
}

/// A pixel's values before it is faded off the map.
struct Sample {
    elev: f64,
    precip: f64,
    temp: f64,
    is_land: f32,
}

/// `[elev, precip, temp, isLand]` at (`lon`, `lat`), and whether the walk moved there (an abyss pixel
/// far off the map leaves it where it was). `dy_out` and `q_lat` are the row's distance off the map and
/// its latitude clamped onto it.
#[inline]
pub(super) fn render_pixel(f: &TileFrame<'_>, w: &mut BandWalk<'_>, lon: f64, lat: f64, dy_out: f64, q_lat: f64) -> ([f32; 4], bool) {
    let Some(dist_out) = distance_off_map(f, lon, dy_out) else { return (ABYSS, false) };
    let Some((hwa, hwb, hwc)) = locate_triangle(f, w, lon, lat) else {
        let c = f.cache;
        let c0 = c.neighbors.nearest(c.pts.as_chunks::<2>().0, [lon, lat], w.last_cell);
        w.last_cell = c0;
        let elev = c.elev[c0] as f64;
        let s = Sample { elev, precip: c.precip[c0] as f64, temp: c.temp[c0] as f64, is_land: land_flag(f, dist_out, elev) };
        return (finish_pixel(f, s, dist_out, lon, lat), true);
    };
    if dist_out == 0.0 {
        if let Some(px) = exact_vertex_pixel(f, &w.tri, lon, lat) {
            return (px, true);
        }
    }
    let q_lon = if f.fully_inside { lon } else { lon.clamp(f.bounds[0], f.bounds[2]) };
    let near = nearest_real_cell(f, w, q_lon, q_lat);
    let elev = if near < f.real_n {
        ground_elevation(f, &mut w.cand, &w.volcanoes, near, q_lon, q_lat)
    } else {
        let (c, t) = (f.cache, &w.tri);
        surface_elevation_in_triangle(&c.pts, &c.elev, &c.grad_lon, &c.grad_lat, [t.a as u32, t.b as u32, t.c as u32], [hwa, hwb, hwc], [lon, lat])
    };
    let (cwa, cwb, cwc) = (hwa.max(0.0), hwb.max(0.0), hwc.max(0.0));
    let inv_w = 1.0 / (cwa + cwb + cwc).max(1e-12);
    let (wa, wb, wc) = (cwa * inv_w, cwb * inv_w, cwc * inv_w);
    let t = &w.tri;
    let precip = wa * t.pa + wb * t.pb + wc * t.pc;
    let temp = wa * t.ta + wb * t.tb + wc * t.tc;
    let s = Sample { elev, precip, temp, is_land: land_flag(f, dist_out, elev) };
    (finish_pixel(f, s, dist_out, lon, lat), true)
}

/// How far (`lon`, on a row `dy_out` off the map) lies off the map (0 on it), or None past the point
/// where it is all abyss.
#[inline]
fn distance_off_map(f: &TileFrame<'_>, lon: f64, dy_out: f64) -> Option<f64> {
    if f.fully_inside {
        return Some(0.0);
    }
    let dx_out = 0.0_f64.max(f.bounds[0] - lon).max(lon - f.bounds[2]);
    if dx_out > 0.0 || dy_out > 0.0 {
        let dist_out = (dx_out * dx_out + dy_out * dy_out).sqrt();
        return if dist_out >= f.decay_cutoff { None } else { Some(dist_out) };
    }
    Some(0.0)
}

/// The barycentric weights of (`lon`, `lat`) in the triangle under it, walking there from the last
/// triangle (or from the nearest cell's); None off the triangulation.
#[inline]
fn locate_triangle(f: &TileFrame<'_>, w: &mut BandWalk<'_>, lon: f64, lat: f64) -> Option<(f64, f64, f64)> {
    let tri = &mut w.tri;
    if tri.valid {
        let v2x = lon - tri.ax;
        let v2y = lat - tri.ay;
        let wb = (v2x * tri.v1y - tri.v1x * v2y) * tri.inv_den;
        let wc = (tri.v0x * v2y - v2x * tri.v0y) * tri.inv_den;
        let wa = 1.0 - wb - wc;
        if wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6 {
            return Some((wa, wb, wc));
        }
    }
    if f.tri_count <= 0 {
        return None;
    }
    if tri.idx >= 0 {
        let start = tri.idx;
        if let Some(hit) = tri.try_walk(f.cache, start, 6, lon, lat) {
            return Some(hit);
        }
    }
    let c0 = f.cache.neighbors.nearest(f.cache.pts.as_chunks::<2>().0, [lon, lat], w.last_cell);
    w.last_cell = c0;
    let seed_tri = f.cache.site_start_tri[c0];
    if seed_tri >= 0 {
        w.tri.try_walk(f.cache, seed_tri, 32, lon, lat)
    } else {
        None
    }
}

/// The cell's own values when (`lon`, `lat`) is one of the triangle's real cell sites.
#[inline]
fn exact_vertex_pixel(f: &TileFrame<'_>, tri: &LoadedTri, lon: f64, lat: f64) -> Option<[f32; 4]> {
    let c = f.cache;
    let ec = [tri.a, tri.b, tri.c].into_iter().find(|&vi| {
        if vi >= f.real_n {
            return false;
        }
        let dx = c.pts[vi * 2] - lon;
        let dy = c.pts[vi * 2 + 1] - lat;
        dx * dx + dy * dy < 1e-11
    })?;
    let mut h = c.elev[ec] as f64;
    if !f.escarpments.is_empty() {
        h = apply_waterfall_escarpment_elevation(h, &f.escarpments, lon, lat);
    }
    Some([h as f32, c.precip[ec], c.temp[ec], if h >= 0.0 { 1.0 } else { 0.0 }])
}

/// The real cell nearest (`q_lon`, `q_lat`): the walk's last cell while the point is within half the
/// distance to its nearest neighbour, else the nearest of the triangle's sites when that holds for
/// it, else a search. The walk's last cell follows the real cells found.
#[inline]
fn nearest_real_cell(f: &TileFrame<'_>, w: &mut BandWalk<'_>, q_lon: f64, q_lat: f64) -> usize {
    let (c, mesh, real_n) = (f.cache, &f.state.mesh, f.real_n);
    let last = w.last_cell;
    if last < real_n {
        let ndx = q_lon - mesh.cell_lon[last] as f64;
        let ndy = q_lat - mesh.cell_lat[last] as f64;
        if ndx * ndx + ndy * ndy < c.min_half_dist_sq[last] {
            return last;
        }
    }
    let mut best_seed = last;
    let mut best_d2 = f64::INFINITY;
    for &vi in &[w.tri.a, w.tri.b, w.tri.c] {
        if vi < real_n {
            let vdx = q_lon - mesh.cell_lon[vi] as f64;
            let vdy = q_lat - mesh.cell_lat[vi] as f64;
            let vd2 = vdx * vdx + vdy * vdy;
            if vd2 < best_d2 {
                best_d2 = vd2;
                best_seed = vi;
            }
        }
    }
    if best_seed < real_n && best_d2 < c.min_half_dist_sq[best_seed] {
        w.last_cell = best_seed;
        return best_seed;
    }
    let near = c.neighbors.nearest(c.pts.as_chunks::<2>().0, [q_lon, q_lat], best_seed);
    if near < real_n {
        w.last_cell = near;
        return near;
    }
    let mut best_grid_d2 = f64::INFINITY;
    let mut best_id = near;
    c.grid.for_each_within(f.state, q_lon, q_lat, c.avg_spacing * 3.0, |cid, d2| {
        if d2 < best_grid_d2 {
            best_grid_d2 = d2;
            best_id = cid;
        }
    });
    best_id
}

/// The ground's elevation at (`q_lon`, `q_lat`) from the candidates of real cell `near`, with
/// volcanic relief.
#[inline]
fn ground_elevation(f: &TileFrame<'_>, cand: &mut NearCandidates, volcanoes: &[&VolcanoReliefSpec], near: usize, q_lon: f64, q_lat: f64) -> f64 {
    if near != cand.cell {
        cand.load(f, near);
    }
    let c = f.cache;
    let mut elev = if f.use_filtered {
        smooth_ground_elevation_with_candidates(&cand.current, cand.lon, cand.lat, cand.elev, q_lon, q_lat)
    } else {
        let inputs = ground_inputs(f);
        let (ids, land_mode) = c.cand_ids.of(inputs, near, &mut cand.scratch);
        smooth_ground_elevation_from_ids(inputs, ids, land_mode, near, q_lon, q_lat)
    };
    if !volcanoes.is_empty() {
        elev += evaluate_volcanic_relief_specs_at_lon_lat(&c.volcano_relief, volcanoes, q_lon, q_lat);
    }
    elev
}

#[inline]
fn land_flag(f: &TileFrame<'_>, dist_out: f64, elev: f64) -> f32 {
    if dist_out <= f.land_edge_max_dist && elev >= 0.0 {
        1.0
    } else {
        0.0
    }
}

/// Fades a sample off the map into the abyss, or cuts waterfall escarpments into it on the map.
#[inline]
fn finish_pixel(f: &TileFrame<'_>, s: Sample, dist_out: f64, lon: f64, lat: f64) -> [f32; 4] {
    let Sample { mut elev, mut precip, mut temp, is_land } = s;
    if dist_out > 0.0 {
        let ratio = dist_out * f.inv_decay_scale;
        let abyss_mix = 1.0 - (-(ratio * ratio)).exp();
        elev += (-2400.0 - elev) * abyss_mix;
        precip += (400.0 - precip) * abyss_mix;
        temp += (12.0 - temp) * abyss_mix;
    } else if !f.escarpments.is_empty() {
        elev = apply_waterfall_escarpment_elevation(elev, &f.escarpments, lon, lat);
    }
    [elev as f32, precip as f32, temp as f32, is_land]
}
