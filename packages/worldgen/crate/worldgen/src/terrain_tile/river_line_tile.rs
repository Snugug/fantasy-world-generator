//! Parallel Rust/Rayon river centerline preprojection and per-tile GPU line compilation,
//! mirroring `packages/tiles/src/river-line-buffer.ts` bit-for-bit.

use super::river_line_mesh::{
    clip_river_seg_interval, RiverLineMeshBuilder, RiverPt, RIVER_CLIP_MAX, RIVER_CLIP_MIN, RIVER_TILE_EXTENT,
};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{compute_river_width_meters, RiverChannelKind, WaterbodyKind, WorldState};
use crate::gen::hydrology::ring_spatial::YStripRing;
#[cfg(feature = "parallel")]
use rayon::prelude::*;
use rustc_hash::FxHashSet;

pub struct PreprojectedRiverLine {
    pub id: u32,
    pub mouth_kind: u8,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
    pub widths: Vec<f32>,
    pub blends: Vec<f32>,
    pub cum_merc: Vec<f64>,
    pub seg_poly_backed: Vec<u8>,
}

#[allow(clippy::too_many_arguments)]
fn preproject_polyline(
    id: u32,
    coords: &[f32],
    discharges: &[f32],
    raw_widths: Option<&[f32]>,
    raw_blends: Option<&[f32]>,
    mouth_kind: u8,
    poly_rings: &[YStripRing],
    map_width_km: f64,
) -> Option<PreprojectedRiverLine> {
    let n = coords.len() >> 1;
    if n < 2 {
        return None;
    }
    let mut nx = vec![0.0_f64; n];
    let mut ny = vec![0.0_f64; n];
    let mut widths = vec![0.0_f32; n];
    let mut blends = vec![0.0_f32; n];
    let mut cum_merc = vec![0.0_f64; n];
    let mut seg_poly_backed = vec![0u8; n - 1];

    let mut min_nx = f64::INFINITY;
    let mut min_ny = f64::INFINITY;
    let mut max_nx = f64::NEG_INFINITY;
    let mut max_ny = f64::NEG_INFINITY;

    for i in 0..n {
        let lon = coords[i * 2] as f64;
        let lat = coords[i * 2 + 1] as f64;
        let [mx, my] = lon_lat_to_mercator_normalized(lon, lat);
        nx[i] = mx;
        ny[i] = my;
        if mx < min_nx {
            min_nx = mx;
        }
        if my < min_ny {
            min_ny = my;
        }
        if mx > max_nx {
            max_nx = mx;
        }
        if my > max_ny {
            max_ny = my;
        }
        if i > 0 {
            cum_merc[i] = cum_merc[i - 1] + (mx - nx[i - 1]).hypot(my - ny[i - 1]);
        }
        let w = raw_widths.and_then(|rw| rw.get(i).copied());
        widths[i] = match w {
            Some(v) if v.is_finite() && v > 0.0 => v,
            _ => compute_river_width_meters(discharges.get(i).copied().unwrap_or(0.6) as f64, map_width_km) as f32,
        };
        let b = raw_blends.and_then(|rb| rb.get(i).copied());
        blends[i] = match b {
            Some(v) if v.is_finite() => v.clamp(0.0, 1.0),
            _ => 0.0,
        };
    }

    if !poly_rings.is_empty() {
        for i in 0..n - 1 {
            let mid_lon = (coords[i * 2] as f64 + coords[(i + 1) * 2] as f64) * 0.5;
            let mid_lat = (coords[i * 2 + 1] as f64 + coords[(i + 1) * 2 + 1] as f64) * 0.5;
            if poly_rings.iter().any(|r| r.contains(mid_lon, mid_lat)) {
                seg_poly_backed[i] = 1;
            }
        }
    }

    Some(PreprojectedRiverLine {
        id,
        mouth_kind,
        min_nx,
        min_ny,
        max_nx,
        max_ny,
        nx,
        ny,
        widths,
        blends,
        cum_merc,
        seg_poly_backed,
    })
}

/// Preprojects all river main stems and secondary channels in parallel via Rayon.
pub fn preproject_river_lines(state: &WorldState) -> Vec<PreprojectedRiverLine> {
    let map_width_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let mut salt_lake_ids: FxHashSet<u32> = FxHashSet::default();
    for w in &state.waterbodies {
        if w.kind == WaterbodyKind::SaltwaterLake {
            salt_lake_ids.insert(w.id);
        }
    }
    let mouth_kind_for = |wid: i32| -> u8 {
        if wid < 1 { 0 } else if salt_lake_ids.contains(&(wid as u32)) { 2 } else { 1 }
    };

    let build_one = |r: &crate::core::River| -> Vec<PreprojectedRiverLine> {
        let poly_rings: Vec<YStripRing> = r
            .water_polygons
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .map(|p| YStripRing::from_f32_flat(&p.outer_ring[..]))
            .filter(|ys| !ys.is_empty())
            .collect();
        let mut items = Vec::with_capacity(1 + r.channels.as_deref().map_or(0, |c| c.len()));
        if let Some(main) = preproject_polyline(
            r.id,
            &r.coordinates[..],
            &r.discharge_at_vertex[..],
            r.width_meters_at_vertex.as_deref().map(|a| &a[..]),
            r.mouth_blend_at_vertex.as_deref().map(|a| &a[..]),
            mouth_kind_for(r.mouth_waterbody_id),
            &poly_rings,
            map_width_km,
        ) {
            items.push(main);
        }
        for (ci, ch) in r.channels.as_deref().unwrap_or(&[]).iter().enumerate() {
            if ch.kind == RiverChannelKind::Braid && !poly_rings.is_empty() {
                continue;
            }
            if let Some(sub) = preproject_polyline(
                r.id * 1000 + ci as u32 + 1,
                &ch.coordinates[..],
                &ch.discharge_at_vertex[..],
                Some(&ch.width_meters_at_vertex[..]),
                ch.mouth_blend_at_vertex.as_deref().map(|a| &a[..]),
                mouth_kind_for(ch.mouth_waterbody_id),
                &poly_rings,
                map_width_km,
            ) {
                items.push(sub);
            }
        }
        items
    };

    #[cfg(feature = "parallel")]
    let per_river: Vec<Vec<PreprojectedRiverLine>> = state.rivers.par_iter().map(build_one).collect();
    #[cfg(not(feature = "parallel"))]
    let per_river: Vec<Vec<PreprojectedRiverLine>> = state.rivers.iter().map(build_one).collect();

    let total: usize = per_river.iter().map(Vec::len).sum();
    let mut out = Vec::with_capacity(total);
    for v in per_river {
        out.extend(v);
    }
    out
}

/// Clips & extrudes all preprojected river centerlines intersecting tile `(z, x, y)`.
pub fn compile_river_lines_tile_binary(lines: &[PreprojectedRiverLine], z: u32, x: u32, y: u32) -> Vec<u8> {
    let mut builder = RiverLineMeshBuilder::with_capacity(4096 * 10, 8192);
    let scale = (1u64 << z.min(30)) as f64;
    let tx = x as f64;
    let ty = y as f64;
    let tile_min_nx = (tx + RIVER_CLIP_MIN / RIVER_TILE_EXTENT) / scale;
    let tile_max_nx = (tx + RIVER_CLIP_MAX / RIVER_TILE_EXTENT) / scale;
    let tile_min_ny = (ty + RIVER_CLIP_MIN / RIVER_TILE_EXTENT) / scale;
    let tile_max_ny = (ty + RIVER_CLIP_MAX / RIVER_TILE_EXTENT) / scale;
    let dist_scale = scale * RIVER_TILE_EXTENT;

    let mut run: Vec<RiverPt> = Vec::with_capacity(256);
    for line in lines {
        if line.max_nx < tile_min_nx
            || line.min_nx > tile_max_nx
            || line.max_ny < tile_min_ny
            || line.min_ny > tile_max_ny
        {
            continue;
        }
        let n = line.nx.len();
        let fid = line.id as f32;
        run.clear();
        let mut run_pb: i8 = -1;

        let flush = |builder: &mut RiverLineMeshBuilder, run: &mut Vec<RiverPt>, run_pb: &mut i8| {
            if run.len() >= 2 {
                let pb = *run_pb != 0;
                let cat: f32 = match (line.mouth_kind, pb) {
                    (2, true) => 6.0,
                    (2, false) => 5.0,
                    (1, true) => 4.0,
                    (1, false) => 3.0,
                    (_, true) => 2.0,
                    (_, false) => 1.0,
                };
                builder.push_run(run, fid, cat);
            }
            run.clear();
            *run_pb = -1;
        };

        for i in 0..n - 1 {
            let ax = (line.nx[i] * scale - tx) * RIVER_TILE_EXTENT;
            let ay = (line.ny[i] * scale - ty) * RIVER_TILE_EXTENT;
            let bx = (line.nx[i + 1] * scale - tx) * RIVER_TILE_EXTENT;
            let by = (line.ny[i + 1] * scale - ty) * RIVER_TILE_EXTENT;
            let Some((t0, t1)) = clip_river_seg_interval(ax, ay, bx, by) else {
                flush(&mut builder, &mut run, &mut run_pb);
                continue;
            };
            let pb = line.seg_poly_backed[i] as i8;
            if !run.is_empty() && pb != run_pb {
                flush(&mut builder, &mut run, &mut run_pb);
            }
            run_pb = pb;

            let w0 = line.widths[i] as f64;
            let w1 = line.widths[i + 1] as f64;
            let b0 = line.blends[i] as f64;
            let b1 = line.blends[i + 1] as f64;
            let d0 = line.cum_merc[i] * dist_scale;
            let d1 = line.cum_merc[i + 1] * dist_scale;

            if t0 > 1e-6 && !run.is_empty() {
                flush(&mut builder, &mut run, &mut run_pb);
                run_pb = pb;
            }
            if run.is_empty() {
                run.push(RiverPt {
                    x: ax + (bx - ax) * t0,
                    y: ay + (by - ay) * t0,
                    w: w0 + (w1 - w0) * t0,
                    b: b0 + (b1 - b0) * t0,
                    d: d0 + (d1 - d0) * t0,
                });
            }
            let end_pt = RiverPt {
                x: ax + (bx - ax) * t1,
                y: ay + (by - ay) * t1,
                w: w0 + (w1 - w0) * t1,
                b: b0 + (b1 - b0) * t1,
                d: d0 + (d1 - d0) * t1,
            };
            let prev = *run.last().unwrap();
            let dx = end_pt.x - prev.x;
            let dy = end_pt.y - prev.y;
            if dx * dx + dy * dy > 1e-6 {
                run.push(end_pt);
            }
            if t1 < 1.0 - 1e-6 {
                flush(&mut builder, &mut run, &mut run_pb);
            }
        }
        flush(&mut builder, &mut run, &mut run_pb);
    }
    builder.pack_binary()
}
