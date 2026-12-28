//! Hypsometric interpolation, resolution-scaled NW hillshading, coastline darkening, and
//! endorheic inland lake shading for template previews.

use super::get_blob_power::clamp;
use super::preview_cache::PreviewRasterLookup;
use super::preview_ramp::{sample_hypsometric_ramp, COL_INLAND_LAKE};

/// Each pixel's elevation, interpolated across its triangle of cells.
///
/// On mixed land/ocean coastal triangles, deep bathymetry (-200..-1800 m) would otherwise bias
/// raw linear interpolation heavily below 0 m and shrink narrow islands, bridges, and islets.
/// Instead, land/ocean membership follows the symmetric geometric midpoint (`land_weight >= 0.5`)
/// and interpolates elevation within the winning side's vertices.
fn interpolate_elevations(lookup: &PreviewRasterLookup, cell_elev: &[f32], total_pixels: usize) -> Vec<f32> {
    let mut elev_grid = vec![0.0_f32; total_pixels];
    for p in 0..total_pixels {
        let w0 = lookup.tri_w0[p] as f64;
        let w1 = lookup.tri_w1[p] as f64;
        let w2 = 1.0 - w0 - w1;
        let e0 = cell_elev[lookup.tri_c0[p] as usize] as f64;
        let e1 = cell_elev[lookup.tri_c1[p] as usize] as f64;
        let e2 = cell_elev[lookup.tri_c2[p] as usize] as f64;
        let l0 = e0 >= 0.0;
        let l1 = e1 >= 0.0;
        let l2 = e2 >= 0.0;
        let e = if l0 == l1 && l1 == l2 {
            w0 * e0 + w1 * e1 + w2 * e2
        } else {
            let mut land_w = 0.0;
            let mut land_sum = 0.0;
            let mut sea_w = 0.0;
            let mut sea_sum = 0.0;
            for (w, elev, is_land) in [(w0, e0, l0), (w1, e1, l1), (w2, e2, l2)] {
                if is_land {
                    land_w += w;
                    land_sum += w * elev;
                } else {
                    sea_w += w;
                    sea_sum += w * elev;
                }
            }
            if land_w >= 0.5 {
                (land_sum / land_w.max(1e-6)).max(0.0)
            } else {
                (sea_sum / sea_w.max(1e-6)).min(-1.0)
            }
        };
        elev_grid[p] = e as f32;
    }
    elev_grid
}

/// Elevation up to which a sea-less preview shows its interior as lake: the lowest 2.8% of
/// interior pixels when the relief exceeds 800 m, else none.
fn endorheic_lake_cutoff(elev_grid: &[f32], w: usize, h: usize, has_ocean_pixels: bool) -> (f64, usize, usize) {
    let mx = (w / 24).max(4);
    let my = (h / 18).max(3);
    let mut cutoff = f64::NEG_INFINITY;
    if !has_ocean_pixels && h > my * 2 && w > mx * 2 {
        let mut interior_elevs = Vec::with_capacity((h - my * 2) * (w - mx * 2));
        for py in my..(h - my) {
            for px in mx..(w - mx) {
                interior_elevs.push(elev_grid[py * w + px] as f64);
            }
        }
        if !interior_elevs.is_empty() {
            interior_elevs.sort_by(|a, b| a.total_cmp(b));
            let max_perim = *interior_elevs.last().unwrap();
            let min_int = interior_elevs[0];
            if max_perim - min_int > 800.0 {
                let idx = ((interior_elevs.len() as f64 * 0.028).floor() as usize).max(2);
                cutoff = interior_elevs[idx.min(interior_elevs.len() - 1)];
            }
        }
    }
    (cutoff, mx, my)
}

struct PixelRelief {
    shade: f64,
    tc: f64,
    bc: f64,
    ml: f64,
    mr: f64,
}

/// Sobel hillshade of pixel `(px, py)`, lit from the north-west, resolution-scaled so relief
/// contrast stays consistent across thumbnail sizes.
fn pixel_relief(elev_grid: &[f32], w: usize, h: usize, px: usize, py: usize, z_scale: f64) -> PixelRelief {
    let y_prev = py.saturating_sub(1);
    let y_next = (py + 1).min(h - 1);
    let x_prev = px.saturating_sub(1);
    let x_next = (px + 1).min(w - 1);
    let tl = elev_grid[y_prev * w + x_prev] as f64;
    let tc = elev_grid[y_prev * w + px] as f64;
    let tr = elev_grid[y_prev * w + x_next] as f64;
    let ml = elev_grid[py * w + x_prev] as f64;
    let mr = elev_grid[py * w + x_next] as f64;
    let bl = elev_grid[y_next * w + x_prev] as f64;
    let bc = elev_grid[y_next * w + px] as f64;
    let br = elev_grid[y_next * w + x_next] as f64;

    let dzdx = (tr + 2.0 * mr + br - (tl + 2.0 * ml + bl)) * 0.125;
    let dzdy = (bl + 2.0 * bc + br - (tl + 2.0 * tc + tr)) * 0.125;
    let inv_len = 1.0 / (dzdx * dzdx + dzdy * dzdy + z_scale * z_scale).sqrt();
    let shade = clamp((-dzdx * 0.62 - dzdy * 0.62 + z_scale * 0.48) * inv_len, 0.0, 1.0);
    PixelRelief { shade, tc, bc, ml, mr }
}

fn shaded_color(elev: f64, is_endorheic_lake: bool, relief: &PixelRelief) -> [f64; 3] {
    let PixelRelief { shade, tc, bc, ml, mr } = *relief;
    let [mut r, mut g, mut b] = if is_endorheic_lake {
        COL_INLAND_LAKE
    } else {
        sample_hypsometric_ramp(elev)
    };

    if elev >= 0.0 && !is_endorheic_lake {
        let light = 0.74 + 0.44 * shade;
        r *= light;
        g *= light;
        b *= light;
        if tc < 0.0 || bc < 0.0 || ml < 0.0 || mr < 0.0 {
            r *= 0.55;
            g *= 0.58;
            b *= 0.62;
        }
    } else {
        let ocean_light = 0.92 + 0.15 * shade;
        r *= ocean_light;
        g *= ocean_light;
        b *= ocean_light;
    }
    [r, g, b]
}

fn shade_pixels(elev_grid: &[f32], w: usize, h: usize) -> Vec<u8> {
    let total_pixels = w * h;
    let has_ocean_pixels = elev_grid.iter().any(|&e| e < 0.0);
    let (cutoff, mx, my) = endorheic_lake_cutoff(elev_grid, w, h, has_ocean_pixels);
    let z_scale = 520.0 * (96.0 / w.max(h) as f64);
    let mut out = vec![0u8; total_pixels * 4];
    for py in 0..h {
        for px in 0..w {
            let p = py * w + px;
            let elev = elev_grid[p] as f64;
            let is_endorheic_lake = !has_ocean_pixels
                && px >= mx
                && px < w.saturating_sub(mx)
                && py >= my
                && py < h.saturating_sub(my)
                && elev <= cutoff;
            let relief = pixel_relief(elev_grid, w, h, px, py, z_scale);
            let [r, g, b] = shaded_color(elev, is_endorheic_lake, &relief);

            let o = p * 4;
            out[o] = r.clamp(0.0, 255.0).round() as u8;
            out[o + 1] = g.clamp(0.0, 255.0).round() as u8;
            out[o + 2] = b.clamp(0.0, 255.0).round() as u8;
            out[o + 3] = 255;
        }
    }
    out
}

/// Interpolates `cell_elev` across `lookup` and shades the `(w × h × 4)` RGBA preview buffer.
pub(super) fn render_from_elevations(lookup: &PreviewRasterLookup, cell_elev: &[f32], w: usize, h: usize) -> Vec<u8> {
    let elev_grid = interpolate_elevations(lookup, cell_elev, w * h);
    shade_pixels(&elev_grid, w, h)
}
