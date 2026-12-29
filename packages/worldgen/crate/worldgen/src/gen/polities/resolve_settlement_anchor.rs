//! Resolve settlement anchor helpers (`is_coastal_land_cell`, `resolve_settlement_anchor`, `compute_auto_settlement_count`) for polities.

use super::open_edge::{hash_unit, is_point_on_map_frame, OpenEdgeField};
use super::settlement_anchors::{AnchorIndex, SettlementAnchors};
use super::rendered_dry_land::{bisect_inland_from_shore, near_any_waterfall};
pub use super::rendered_dry_land::is_on_rendered_dry_land;
use crate::core::{Biome, PolityRegime, WorldState, BIOMES, DEFAULT_MAP_WIDTH_KM};
use crate::gen::cultures::count_adjacent_ocean_cells;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;


/// `PALETTE`.
pub const PALETTE: [&str; 10] = [
    "#c94a4a", "#3b7ea1", "#4c9a65", "#c88a32", "#7e57c2", "#b85d8e", "#2f9e95", "#8d6e63", "#5c6bc0", "#9ccc65",
];

/// `REGIMES`.
pub const REGIMES: [PolityRegime; 7] = [
    PolityRegime::Monarchy,
    PolityRegime::Republic,
    PolityRegime::Oligarchy,
    PolityRegime::Theocracy,
    PolityRegime::Magocracy,
    PolityRegime::Stratocracy,
    PolityRegime::Confederation,
];

/// `isCoastalLandCell`.
pub fn is_coastal_land_cell(state: &WorldState, c: usize) -> bool {
    count_adjacent_ocean_cells(state, c) > 0
}

/// Cell `c`'s site and its metres per degree, which every anchor search measures from.
struct AnchorFrame {
    c: usize,
    cx: f64,
    cy: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
}

impl AnchorFrame {
    fn new(state: &WorldState, c: usize) -> Self {
        let cx = state.mesh.cell_lon[c] as f64;
        let cy = state.mesh.cell_lat[c] as f64;
        let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
        let m_per_deg_lon = m_per_deg_lat * (cy * std::f64::consts::PI / 180.0).cos().max(0.15);
        AnchorFrame { c, cx, cy, m_per_deg_lon, m_per_deg_lat }
    }

    /// Cell `c` or an immediate 1-ring dry Voronoi neighbor (so rivers hugging cell borders never
    /// strand river-valley settlements 500 m – 1.5 km off the bank!).
    fn in_c_or_1ring(&self, state: &WorldState, cid: usize) -> bool {
        if cid == self.c {
            return true;
        }
        let mesh = &state.mesh;
        let (s_nb, e_nb) = (mesh.cell_neighbor_offsets[self.c] as usize, mesh.cell_neighbor_offsets[self.c + 1] as usize);
        (s_nb..e_nb).any(|i| mesh.cell_neighbor_ids[i] as usize == cid && state.cells.waterbody_id[cid] == -1)
    }

    fn near_waterfall(&self, state: &WorldState, lon: f64, lat: f64) -> bool {
        near_any_waterfall(state, lon, lat, self.m_per_deg_lon, self.m_per_deg_lat)
    }
}

/// The river vertex an inland settlement sits beside: where it is, the river's direction there
/// (in metres), its half-width, and the vertex's index along the river.
struct RiverVertex {
    at: [f64; 2],
    tangent: [f64; 2],
    half_width: f64,
    vi: usize,
}

/// The nearest river vertex within 11 km whose nearest cell is `c` (or a dry neighbour within
/// 4.8 km), away from waterfalls; the first found wins ties.
fn nearest_river_vertex(state: &WorldState, index: &AnchorIndex, f: &AnchorFrame) -> Option<RiverVertex> {
    let mut best: Option<(f64, RiverVertex)> = None;
    // Only vertices within 11 km can be picked: |Δlat| no more than 11 km of latitude.
    let reach = 11_000.0 / f.m_per_deg_lat * 1.001;
    index.river_vertices_near(f.cy - reach, f.cy + reach, |ri, vi| {
        let rv = &state.rivers[ri];
        let vc = rv.coordinates.len() >> 1;
        let rx = rv.coordinates[vi * 2] as f64;
        let ry = rv.coordinates[vi * 2 + 1] as f64;
        let d = crate::math::len2((rx - f.cx) * f.m_per_deg_lon, (ry - f.cy) * f.m_per_deg_lat);
        if d > 11_000.0 || best.as_ref().is_some_and(|(bd, _)| d >= *bd) {
            return;
        }
        let near_c = state.mesh.nearest_cell(rx, ry, f.c);
        if !f.in_c_or_1ring(state, near_c) || (near_c != f.c && d > 4_800.0) || f.near_waterfall(state, rx, ry) {
            return;
        }
        let p_prev = vi.saturating_sub(1);
        let p_next = (vi + 1).min(vc - 1);
        let tx = (rv.coordinates[p_next * 2] as f64 - rv.coordinates[p_prev * 2] as f64) * f.m_per_deg_lon;
        let ty = (rv.coordinates[p_next * 2 + 1] as f64 - rv.coordinates[p_prev * 2 + 1] as f64) * f.m_per_deg_lat;
        let half_width = rv
            .width_meters_at_vertex
            .as_ref()
            .and_then(|w| w.get(vi).copied())
            .map_or(28.0, |w| (w as f64) * 0.5);
        best = Some((d, RiverVertex { at: [rx, ry], tangent: [tx, ty], half_width, vi }));
    });
    best.map(|(_, v)| v)
}

/// How far downstream and how far back from the bank a settlement at `c` stands: a varied
/// terrain/hash spring anchoring (civic springhead 60-180 m OR downstream terrace 550-1400 m) at a
/// river's source, else a setback that grows with the river's width.
fn riverbank_offsets(c: usize, rv: &RiverVertex) -> (f64, f64) {
    let h = ((c as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as f64 / (u32::MAX as f64);
    let h2 = ((c as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9) >> 32) as f64 / (u32::MAX as f64);
    if rv.vi > 1 {
        (0.0, (rv.half_width * 0.25 + 80.0).clamp(75.0, 155.0))
    } else if h < 0.52 {
        (55.0 + h2 * 95.0, 50.0 + h * 75.0)
    } else {
        (560.0 + h2 * 780.0, 85.0 + h * 95.0)
    }
}

/// A site on solid riverbank ground beside `rv`, on the town's side of the river first.
fn riverbank_anchor(state: &WorldState, f: &AnchorFrame, rv: &RiverVertex) -> Option<[f64; 2]> {
    let ([rx, ry], hw) = (rv.at, rv.half_width);
    let tl = crate::math::len2(rv.tangent[0], rv.tangent[1]).max(1.0);
    let (ux, uy) = (rv.tangent[0] / tl, rv.tangent[1] / tl);
    let (nx, ny) = (-uy, ux);
    let (down_shift, setback_base) = riverbank_offsets(f.c, rv);
    let at = |sgn: f64, off: f64| {
        (rx + (ux * down_shift + nx * sgn * off) / f.m_per_deg_lon, ry + (uy * down_shift + ny * sgn * off) / f.m_per_deg_lat)
    };
    let town_side = (f.cx - rx) * f.m_per_deg_lon * nx + (f.cy - ry) * f.m_per_deg_lat * ny >= 0.0;
    let side_dir = if town_side { 1.0 } else { -1.0 };
    for sgn in [side_dir, -side_dir] {
        // Probe outward from real half-width `hw` until strictly on rendered dry land,
        // then step `setback_base` inland onto solid riverbank ground.
        let max_probe = (hw * 2.5 + 320.0).clamp(180.0, 2200.0);
        let mut probe = hw.max(12.0);
        let mut dry_edge = None;
        while probe <= max_probe {
            let (px, py) = at(sgn, probe);
            if is_on_rendered_dry_land(state, px, py) {
                dry_edge = Some(probe);
                break;
            }
            probe += 24.0;
        }
        let Some(dry_edge) = dry_edge else { continue };
        for extra in [setback_base, setback_base + 70.0, setback_base + 150.0] {
            let (lx, ly) = at(sgn, dry_edge + extra);
            let (lx, ly) = (lx as f32 as f64, ly as f32 as f64);
            let near = state.mesh.nearest_cell(lx, ly, f.c);
            let pushed_to_frame =
                state.mesh.cell_boundary_flags[f.c] == 0 && state.mesh.cell_boundary_flags[near] == 1;
            if !pushed_to_frame
                && f.in_c_or_1ring(state, near)
                && is_on_rendered_dry_land(state, lx, ly)
                && !f.near_waterfall(state, lx, ly)
            {
                return Some([lx, ly]);
            }
        }
    }
    None
}

/// The midpoint of `c`'s best haven edge: its longest ocean edge, edges onto shallower water
/// counting 1.35 times.
fn best_haven_target(state: &WorldState, c: usize) -> Option<[f64; 2]> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut best_target: Option<[f64; 2]> = None;
    let mut best_haven_score = f64::NEG_INFINITY;
    for i in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if cells.waterbody_id[nb] != 0 {
            continue;
        }
        let Some(edge) = get_shared_voronoi_edge(mesh, c, nb) else {
            continue;
        };
        let edge_span = crate::math::len2(edge.v1[0] - edge.v0[0], edge.v1[1] - edge.v0[1]);
        let depth_score = if cells.elevation_meters[nb] as f64 > -450.0 { 1.35 } else { 1.0 };
        let score = edge_span * depth_score;
        if score > best_haven_score {
            best_haven_score = score;
            best_target = Some([edge.midpoint[0], edge.midpoint[1]]);
        }
    }
    best_target
}

/// The shoreline point nearest `target`, if one is nearer than `target` itself is to the cell's
/// site (by the 0.65 squared-distance bound); else `target`.
fn nearest_shore_point(state: &WorldState, index: &AnchorIndex, f: &AnchorFrame, target: [f64; 2]) -> [f64; 2] {
    let mut shore_target = target;
    let mut best_d2 = f64::powf(crate::math::len2(target[0] - f.cx, target[1] - f.cy), 2.0) * 0.65;
    // Only points nearer than the first bound can be picked: |Δlat| below its root.
    let reach = best_d2.sqrt() * 1.001;
    index.shore_points_near(target[1] - reach, target[1] + reach, |ri, pi| {
        let pt = &state.landmass_polygons[ri][pi];
        if is_point_on_map_frame(*pt, &state.meta.bounds) {
            return;
        }
        let dx = pt[0] - target[0];
        let dy = pt[1] - target[1];
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 {
            best_d2 = d2;
            shore_target = *pt;
        }
    });
    shore_target
}

/// Organic intra-cell anchor jitter for inland non-river settlements near clipped dry map borders:
/// breaks the 1-pass Lloyd Voronoi `hop = 1..2` grid-row alignment without deleting cells or
/// carving an empty border moat. Always stays strictly inside cell `c` on rendered dry land.
fn jitter_inland_edge_anchor(state: &WorldState, c: usize, open_edge: &OpenEdgeField, cx: f64, cy: f64) -> [f64; 2] {
    if !open_edge.has_open_edge() || open_edge.edge_dist_meters(c) >= open_edge.cell_span_m() * 3.5 {
        return [cx, cy];
    }
    let mesh = &state.mesh;
    let vs = mesh.cell_vertex_offsets[c] as usize;
    let ve = mesh.cell_vertex_offsets[c + 1] as usize;
    let deg = ve.saturating_sub(vs);
    if deg == 0 {
        return [cx, cy];
    }
    let seed = state.meta.world_seed;
    let v_idx = ((hash_unit(seed, 0x7a1c_3d95_2e41_8b0f, c as u64) * deg as f64).floor() as usize).min(deg - 1);
    let vid = mesh.cell_vertex_ids[vs + v_idx] as usize;
    let (vx, vy) = (mesh.vertex_lon[vid] as f64, mesh.vertex_lat[vid] as f64);
    let t = 0.35 + 0.50 * hash_unit(seed, 0x3f2e_1d4c_5b6a_7890, c as u64);
    let lx = (cx + (vx - cx) * t) as f32 as f64;
    let ly = (cy + (vy - cy) * t) as f32 as f64;
    if !is_point_on_map_frame([lx, ly], &state.meta.bounds)
        && mesh.nearest_cell(lx, ly, c) == c
        && is_on_rendered_dry_land(state, lx, ly)
    {
        [lx, ly]
    } else {
        [cx, cy]
    }
}

/// `resolveSettlementAnchor`.
pub fn resolve_settlement_anchor(
    state: &WorldState,
    c: usize,
    anchors: &SettlementAnchors,
    open_edge: &OpenEdgeField,
) -> [f64; 2] {
    let index = &anchors.index;
    let f = AnchorFrame::new(state, c);
    let (cx, cy) = (f.cx, f.cy);
    if !is_coastal_land_cell(state, c) {
        let bank = nearest_river_vertex(state, index, &f).and_then(|rv| riverbank_anchor(state, &f, &rv));
        return bank.unwrap_or_else(|| jitter_inland_edge_anchor(state, c, open_edge, cx, cy));
    }
    let bisect = |target: [f64; 2], setback_m: f64| bisect_inland_from_shore(state, cx, cy, target, setback_m, f.m_per_deg_lon, f.m_per_deg_lat);
    // 1. Coastal river-mouth port: place 120–240 m inland from the exact rendered dry bank/coastline!
    if let Some(pt) = anchors.river_mouth_by_cell.get(&c).and_then(|&mouth| bisect(mouth, 175.0)) {
        return pt;
    }
    // 2. Haven / coastal shoreline snap via exact dry-land bisection (160–220 m inland from coast).
    best_haven_target(state, c)
        .and_then(|target| bisect(nearest_shore_point(state, index, &f, target), 185.0))
        .unwrap_or([cx, cy])
}

/// `computeAutoSettlementCount`.
pub fn compute_auto_settlement_count(state: &WorldState, habitable_cell_count: usize) -> f64 {
    if habitable_cell_count == 0 {
        return 0.0;
    }
    let hcc = habitable_cell_count as f64;
    let target_capitals = f64::min(state.meta.params.polity_count as f64, f64::max(1.0, (hcc / 8.0).floor()));
    let cell_count = state.mesh.cell_count as f64;
    let land_frac = hcc / f64::max(1.0, cell_count);
    let mesh_res_factor = f64::powf(f64::max(1000.0, cell_count) / 32_000.0, 0.45);
    let map_width_km = state.meta.params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let width_scale = f64::powf(f64::max(400.0, map_width_km) / DEFAULT_MAP_WIDTH_KM, 0.75);
    let raw = (860.0 * land_frac * mesh_res_factor * width_scale).round();
    let min_count = f64::min(hcc, f64::max(target_capitals * 2.0, 16.0));
    let max_count = f64::min(hcc, crate::math::clamp_nan_lo((hcc * 0.65).floor(), 24.0, 850.0));
    let clamped_max = f64::max(min_count, max_count);
    f64::max(min_count, f64::min(clamped_max, raw))
}

/// `terrainExpansionMultiplier`.
pub fn terrain_expansion_multiplier(state: &WorldState, from_cell: usize, to_cell: usize, major_river_flux: f64) -> f64 {
    let cells = &state.cells;
    let elev_to = cells.elevation_meters[to_cell] as f64;
    let wid_to = cells.waterbody_id[to_cell];

    if wid_to == 0 {
        return if elev_to > -650.0 { 4.4 } else { 11.0 };
    }
    if wid_to >= 1 {
        return 3.8;
    }

    let elev_from = f64::max(0.0, cells.elevation_meters[from_cell] as f64);
    let climb = (elev_to - elev_from).abs();

    let elev_factor = if elev_to <= 550.0 {
        0.85 + climb / 900.0
    } else if elev_to <= 1300.0 {
        1.15 + (elev_to - 550.0) / 650.0 + climb / 750.0
    } else {
        f64::min(8.0, 3.6 + (elev_to - 1300.0) / 360.0 + climb / 500.0)
    };

    let biome = BIOMES[cells.biome_id[to_cell] as usize];
    let biome_factor = if biome == Biome::TemperateGrassland
        || biome == Biome::TemperateDeciduousForest
        || biome == Biome::MediterraneanScrub
        || biome == Biome::Savanna
    {
        0.9
    } else if biome == Biome::Desert || biome == Biome::Tundra || biome == Biome::Wetland {
        1.75
    } else if biome == Biome::Ice || biome == Biome::Alpine {
        3.2
    } else {
        1.0
    };

    let flux_to = cells.runoff_flux[to_cell] as f64;
    let river_factor = if flux_to > major_river_flux {
        f64::min(5.5, 3.2 + (flux_to - major_river_flux) / (major_river_flux * 2.0))
    } else {
        1.0
    };

    elev_factor * biome_factor * river_factor
}
