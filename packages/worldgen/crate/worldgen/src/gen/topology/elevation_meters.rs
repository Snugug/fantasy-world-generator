//! Turning the 0–100 heightmap into cell elevations in meters: the height curve, a gentle rise
//! inland from the coast, fine and ridged noise detail, and the sea-level offset.

use super::heightmap_generator::HeightmapGenerator;
use crate::core::{MeshGraph, WorldCells, WorldMeta, PIN_ELEVATION};
use crate::gen::noise::Noise2D;

/// Meters above (or below) sea level of heightmap height `h` (sea level at 20).
fn fmg_height_to_meters(h: f64) -> f64 {
    if h >= 20.0 {
        let t = f64::min(1.0, (h - 20.0) / 80.0);
        return 6.0 + t.powf(2.2) * 4080.0;
    }
    let d = f64::min(1.0, (20.0 - h) / 20.0);
    if d <= 0.25 {
        return -15.0 - (d / 0.25) * 225.0;
    }
    if d <= 0.6 {
        return -240.0 - ((d - 0.25) / 0.35) * 1560.0;
    }
    -1800.0 - ((d - 0.6) / 0.4) * 2150.0
}

/// Neighbor steps from each cell to the nearest sea cell (closed map edges count as sea), up to
/// 17; `u16::MAX` beyond.
fn coast_hops(gen: &HeightmapGenerator<'_>, mesh: &MeshGraph, boundary_open: bool) -> Vec<u16> {
    let n = mesh.cell_count as usize;
    let mut coast_hops = vec![u16::MAX; n];
    let mut coast_q: Vec<usize> = Vec::with_capacity(n / 2);
    for c in 0..n {
        let is_sea = (gen.h[c] as f64) < 20.0 || (!boundary_open && mesh.cell_boundary_flags[c] == 1);
        if is_sea {
            coast_hops[c] = 0;
            coast_q.push(c);
        }
    }
    let mut cqi = 0usize;
    while cqi < coast_q.len() {
        let u = coast_q[cqi];
        cqi += 1;
        let next_hop = coast_hops[u].saturating_add(1);
        if next_hop > 16 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if coast_hops[nb] == u16::MAX {
                coast_hops[nb] = next_hop;
                coast_q.push(nb);
            }
        }
    }
    coast_hops
}

/// What every cell's elevation reads.
struct ElevationInputs<'a> {
    gen: &'a HeightmapGenerator<'a>,
    mesh: &'a MeshGraph,
    micro_noise: &'a Noise2D,
    coast_hops: Vec<u16>,
    avg_cell_km: f64,
    sea_off: f64,
    boundary_open: bool,
}

/// Writes every unpinned cell's elevation in meters from the heightmap.
pub(super) fn write_elevation_meters(
    gen: &HeightmapGenerator<'_>,
    mesh: &MeshGraph,
    meta: &WorldMeta,
    cells: &mut WorldCells,
    micro_noise: &Noise2D,
    boundary_open: bool,
) {
    let n = mesh.cell_count as usize;
    let inputs = ElevationInputs {
        gen,
        mesh,
        micro_noise,
        coast_hops: coast_hops(gen, mesh, boundary_open),
        avg_cell_km: meta.params.map_width_km.unwrap_or(3200.0) / (n as f64).sqrt().max(10.0),
        sea_off: meta.params.sea_level_offset_meters,
        boundary_open,
    };
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_ELEVATION) != 0 {
            continue;
        }
        cells.elevation_meters[c] = cell_elevation_meters(&inputs, c) as f32;
    }
}

/// The elevation of cell `c` in meters.
fn cell_elevation_meters(inp: &ElevationInputs<'_>, c: usize) -> f64 {
    let (gen, bflags, sea_off) = (inp.gen, &inp.mesh.cell_boundary_flags, inp.sea_off);
    let nx = gen.raw_nx[c] as f64;
    let ny = gen.raw_ny[c] as f64;
    let detail = inp.micro_noise.fbm(nx * 16.0, ny * 16.0, 3);
    let ridge_detail = inp.micro_noise.ridge(nx * 22.0 + 3.7, ny * 22.0 - 4.9, 3);
    let mut h_val = gen.h[c] as f64;
    if !inp.boundary_open && bflags[c] == 1 {
        h_val = f64::min(h_val, 12.0);
    }
    let base_meters = fmg_height_to_meters(h_val);
    let mountain_relief = if base_meters > 900.0 { (ridge_detail - 0.35) * 260.0 } else { 0.0 };
    let land_detail_amp = 3.0 + (base_meters / 300.0).clamp(0.0, 1.0) * 23.0;
    let coast_hops = inp.coast_hops[c];
    let coastal_macro_slope = if h_val >= 20.0 && base_meters < 80.0 && coast_hops != u16::MAX {
        let fade = ((80.0 - base_meters) / 80.0).clamp(0.0, 1.0);
        let inland_km = (coast_hops.min(9) as f64) * inp.avg_cell_km;
        inland_km * 0.16 * fade
    } else {
        0.0
    };
    let mut elev_meters = base_meters
        + coastal_macro_slope
        + (if base_meters >= 0.0 { detail * land_detail_amp + mountain_relief } else { detail * 90.0 })
        + sea_off;
    if h_val >= 20.0 && sea_off >= 0.0 && elev_meters < 5.0 {
        elev_meters = 5.0;
    } else if h_val < 20.0 && sea_off <= 0.0 && elev_meters > -8.0 {
        elev_meters = -8.0;
    }
    if !inp.boundary_open && bflags[c] == 1 {
        elev_meters = f64::min(elev_meters, -120.0);
    }
    elev_meters
}
