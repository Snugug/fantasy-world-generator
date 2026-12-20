//! Exact shader numeric codes (`CITY_POLY_ROLE` / `CITY_LINE_KIND`), Sutherland-Hodgman
//! tile-rectangle polygon clipping, and ear-clipping polygon accumulator for city layers.

use super::types::RawMesh;
use crate::core::city_geometry::{
    CityBuildingKind, CityFortNodeKind, CityGroundKind, CityLandmarkPartRole, CityStreetTier, CityWaterKind,
    CITY_METER_SCALE,
};
use crate::core::WallMaterial;
use crate::polygon_fill::{fill_triangles, FillScratch};
use crate::tile_clip::TILE_EXTENT;

pub const CITY_CLIP_MIN: f64 = -128.0;
pub const CITY_CLIP_MAX: f64 = TILE_EXTENT + 128.0;

pub const ROLE_SHADOW: f32 = 20.0;
pub const ROLE_RUIN_MASONRY: f32 = 43.0;
pub const LINE_KIND_WATER: f32 = 8.0;
pub const LINE_KIND_RUINED_WALL: f32 = 19.0;
pub const LINE_KIND_FREIGHT_TRACK: f32 = 25.0;
pub const LINE_KIND_RAIL_BRIDGE_DECK: f32 = 35.0;
pub const LINE_KIND_DIRT_TRACK: f32 = 39.0;

pub fn ground_role_code(kind: CityGroundKind) -> f32 {
    match kind {
        CityGroundKind::UrbanPad => 0.0,
        CityGroundKind::Block => 1.0,
        CityGroundKind::Plaza => 2.0,
        CityGroundKind::Park => 3.0,
        CityGroundKind::Garden => 4.0,
        CityGroundKind::Field => 5.0,
        CityGroundKind::Terrace => 6.0,
        CityGroundKind::CanopyZone => 7.0,
        CityGroundKind::Platform => 8.0,
        CityGroundKind::Pasture => 44.0,
        CityGroundKind::Orchard => 45.0,
        CityGroundKind::Paddy => 46.0,
        CityGroundKind::QuarryPit => 47.0,
        CityGroundKind::SaltPan => 48.0,
        CityGroundKind::IndustrialYard => 49.0,
    }
}

pub fn water_role_code(kind: CityWaterKind) -> f32 {
    match kind {
        CityWaterKind::Canal => 10.0,
        CityWaterKind::Moat => 11.0,
        CityWaterKind::Baray => 12.0,
        CityWaterKind::Pond => 13.0,
        CityWaterKind::TidalPool => 14.0,
        CityWaterKind::Quay => 15.0,
        CityWaterKind::Aqueduct => 16.0,
        CityWaterKind::Stepwell => 17.0,
    }
}

pub fn building_role_code(kind: CityBuildingKind) -> f32 {
    match kind {
        CityBuildingKind::Dock => 22.0,
        CityBuildingKind::Residential
        | CityBuildingKind::Commercial
        | CityBuildingKind::Workshop
        | CityBuildingKind::Warehouse
        | CityBuildingKind::Barn => 21.0,
        _ => 23.0,
    }
}

pub fn landmark_role_code(role: CityLandmarkPartRole) -> f32 {
    match role {
        CityLandmarkPartRole::Plinth | CityLandmarkPartRole::Precinct | CityLandmarkPartRole::Track => 30.0,
        CityLandmarkPartRole::Main | CityLandmarkPartRole::Wing => 31.0,
        CityLandmarkPartRole::Tower | CityLandmarkPartRole::Dome => 32.0,
        CityLandmarkPartRole::Courtyard => 33.0,
        CityLandmarkPartRole::Water => 34.0,
        CityLandmarkPartRole::Subterranean => 35.0,
    }
}

pub fn fort_node_role_code(kind: CityFortNodeKind, ruined: bool) -> f32 {
    if ruined {
        return ROLE_RUIN_MASONRY;
    }
    match kind {
        CityFortNodeKind::Tower => 40.0,
        CityFortNodeKind::Bastion => 41.0,
        CityFortNodeKind::Gatehouse => 42.0,
    }
}

pub fn street_line_kind(tier: CityStreetTier) -> f32 {
    match tier {
        CityStreetTier::Arterial => 0.0,
        CityStreetTier::Secondary => 1.0,
        CityStreetTier::Alley => 2.0,
        CityStreetTier::Bridge => 3.0,
        CityStreetTier::CanopyWalk => 4.0,
        CityStreetTier::Subterranean => 5.0,
        CityStreetTier::Causeway => 6.0,
        CityStreetTier::RailSpur => 7.0,
    }
}

pub fn street_draw_order(kind: f32) -> u8 {
    match kind.round() as i32 {
        8 => 0,
        5 => 1,
        2 => 2,
        1 => 3,
        4 => 4,
        6 => 5,
        0 => 6,
        3 => 7,
        7 => 8,
        _ => 3,
    }
}

pub fn wall_line_kind(mat: WallMaterial, ruined: bool, enclosure_rank: u32) -> f32 {
    if ruined {
        return LINE_KIND_RUINED_WALL;
    }
    if enclosure_rank == 0 {
        return match mat {
            WallMaterial::LivingThorn => 36.0,
            WallMaterial::DryStone | WallMaterial::AshlarMasonry => 37.0,
            _ => 38.0,
        };
    }
    match mat {
        WallMaterial::None | WallMaterial::AshlarMasonry => 10.0,
        WallMaterial::DryStone => 11.0,
        WallMaterial::Mudbrick => 12.0,
        WallMaterial::Earthwork => 13.0,
        WallMaterial::Palisade => 14.0,
        WallMaterial::RoomblockPerimeter => 15.0,
        WallMaterial::ChitinResin => 16.0,
        WallMaterial::LivingThorn => 17.0,
        WallMaterial::BrassLattice => 18.0,
    }
}

/// Projects quantized city coordinates `[qx, qy, ...]` (0.25 m units) into tile space.
pub fn project_quantized_pairs(coords: &[i16], ox: f64, oy: f64, scale: f64) -> Vec<[f64; 2]> {
    let mut out = Vec::with_capacity(coords.len() / 2);
    let inv_s = scale / CITY_METER_SCALE;
    for pair in coords.chunks_exact(2) {
        out.push([ox + (pair[0] as f64) * inv_s, oy - (pair[1] as f64) * inv_s]);
    }
    out
}

/// Shifts a projected ring by `(dx, dy)` in tile units (used for building/landmark shadows).
pub fn shift_ring(ring: &[[f64; 2]], dx: f64, dy: f64) -> Vec<[f64; 2]> {
    ring.iter().map(|&[x, y]| [x + dx, y + dy]).collect()
}

fn clip_half_plane(src: &[[f64; 2]], axis: usize, limit: f64, keep_ge: bool) -> Vec<[f64; 2]> {
    if src.len() < 3 {
        return Vec::new();
    }
    let inside = |p: [f64; 2]| if keep_ge { p[axis] >= limit } else { p[axis] <= limit };
    let mut out = Vec::with_capacity(src.len() + 2);
    let mut prev = *src.last().unwrap();
    let mut prev_in = inside(prev);
    for &cur in src {
        let cur_in = inside(cur);
        if cur_in != prev_in {
            let d = cur[axis] - prev[axis];
            let t = if d.abs() > 1e-12 { (limit - prev[axis]) / d } else { 0.0 };
            let mut cut = [prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t];
            cut[axis] = limit;
            out.push(cut);
        }
        if cur_in {
            out.push(cur);
        }
        prev = cur;
        prev_in = cur_in;
    }
    out
}

/// Clips a ring against `[CITY_CLIP_MIN, CITY_CLIP_MAX]^2`; returns empty when outside.
pub fn clip_ring_to_tile(ring: &[[f64; 2]]) -> Vec<[f64; 2]> {
    if ring.len() < 3 {
        return Vec::new();
    }
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in ring {
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x);
        y1 = y1.max(y);
    }
    if x1 < CITY_CLIP_MIN || x0 > CITY_CLIP_MAX || y1 < CITY_CLIP_MIN || y0 > CITY_CLIP_MAX {
        return Vec::new();
    }
    if x0 >= CITY_CLIP_MIN && x1 <= CITY_CLIP_MAX && y0 >= CITY_CLIP_MIN && y1 <= CITY_CLIP_MAX {
        return ring.to_vec();
    }
    let r = clip_half_plane(ring, 0, CITY_CLIP_MIN, true);
    let r = clip_half_plane(&r, 0, CITY_CLIP_MAX, false);
    let r = clip_half_plane(&r, 1, CITY_CLIP_MIN, true);
    let r = clip_half_plane(&r, 1, CITY_CLIP_MAX, false);
    if r.len() >= 3 { r } else { Vec::new() }
}

/// Accumulates triangulated 6-float city polygon vertices (`[x, y, fid, cat, scalar_a, scalar_b]`).
#[derive(Default)]
pub struct PolyMeshAcc {
    pub verts: Vec<f32>,
    pub indices: Vec<u32>,
    v_count: u32,
}

impl PolyMeshAcc {
    pub fn push_clipped_poly(
        &mut self,
        outer: &[[f64; 2]],
        holes: &[Vec<[f64; 2]>],
        attrs: [f32; 4],
        scratch: &mut FillScratch,
    ) -> bool {
        let c_outer = clip_ring_to_tile(outer);
        if c_outer.len() < 3 {
            return false;
        }
        let mut pts = c_outer;
        let mut ring_starts = Vec::new();
        for h in holes {
            let ch = clip_ring_to_tile(h);
            if ch.len() >= 3 {
                ring_starts.push(pts.len());
                pts.extend(ch);
            }
        }
        let tris = fill_triangles(&pts, &ring_starts, scratch);
        if tris.is_empty() {
            return false;
        }
        let base = self.v_count;
        let [fid, cat, sa, sb] = attrs;
        self.verts.reserve(pts.len() * 6);
        for &[x, y] in &pts {
            self.verts.extend_from_slice(&[x as f32, y as f32, fid, cat, sa, sb]);
        }
        self.indices.reserve(tris.len() * 3);
        for &[a, b, c] in tris {
            self.indices.extend_from_slice(&[base + a, base + b, base + c]);
        }
        self.v_count += pts.len() as u32;
        true
    }

    pub fn append(&mut self, other: &Self) {
        if other.indices.is_empty() {
            return;
        }
        let base = self.v_count;
        self.verts.extend_from_slice(&other.verts);
        self.indices.reserve(other.indices.len());
        for &i in &other.indices {
            self.indices.push(base + i);
        }
        self.v_count += other.v_count;
    }

    pub fn into_raw(self) -> RawMesh {
        RawMesh { vertices: self.verts, indices: self.indices }
    }
}
