//! Step 4C of `generateTectonicTopology`: ocean bathymetry, volcanic island arcs, rifts, hotspots
//! and seismic hazard, applied to each cell from the plate-boundary fields.

use super::build_warp_grid::{clamp, plate_velocity_at, smoothstep, Hotspot};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::sculpt_volcano::volcanic_anchor_seismicity;
use crate::core::LandmassTemplate as T;

type Ctx<'a, 'g, 'm> = &'a TectonicTopologyFindNearestCell<'g, 'm>;

/// One cell's height, seismic hazard and volcano candidacy while the boundary features are applied.
struct CellRelief {
    c: usize,
    x: f64,
    y: f64,
    h: f64,
    is_ocean: bool,
    fbm_med: f64,
    ridge_n: f64,
    arc_bead: f64,
    seis: f64,
    volc_score: f64,
    volc_setting: u8,
}

impl CellRelief {
    /// The cell's state before any boundary feature: its height and the detail noise it samples.
    fn at(ctx: Ctx<'_, '_, '_>, c: usize, volc_score: f32, volc_setting: u8) -> Self {
        let x = ctx.cell_x[c] as f64;
        let y = ctx.cell_y[c] as f64;
        let h = ctx.args.gen.h[c] as f64;
        let is_ocean = h < 19.5;
        let fbm_med = ctx.detail_noise.fbm(x * 7.6 - 2.1, y * 7.6 + 5.7, 2);
        let ridge_n = ctx.detail_noise.ridge(x * 8.4 + 1.5, y * 8.4 - 6.2, 3);
        let arc_bead = ctx.detail_noise.fbm(x * 12.0 - 4.2, y * 12.0 + 8.6, 2) * 0.5 + 0.5;
        CellRelief { c, x, y, h, is_ocean, fbm_med, ridge_n, arc_bead, seis: 0.0, volc_score: volc_score as f64, volc_setting }
    }

    /// Mid-ocean ridge bathymetry (stays cleanly underwater).
    fn mid_ocean_ridge(&mut self, ctx: Ctx<'_, '_, '_>) {
        let d_ridge = ctx.fields.ridge_field.dist[self.c] as f64;
        if self.is_ocean && d_ridge < 0.22 {
            let i_ridge = ctx.fields.ridge_field.intensity[self.c] as f64;
            let thermal = f64::exp(-d_ridge / 0.09);
            let axial_notch = if d_ridge < 0.014 { -1.6 * (1.0 - d_ridge / 0.014) } else { 0.0 };
            self.h = f64::min(16.5, self.h + (5.8 * thermal + axial_notch) * (0.65 + 0.35 * i_ridge));
            self.seis = f64::max(self.seis, (64.0 + 38.0 * i_ridge) * f64::exp(-d_ridge / 0.03));
        }
    }

    /// Divergent spreading clearance ONLY on non-`continents` regimes.
    fn rift_clearance(&mut self, ctx: Ctx<'_, '_, '_>, is_cont: bool) {
        let (x, y) = (self.x, self.y);
        if !is_cont && ctx.regime.rift_clearance > 0.02 {
            let d_clear = ctx.fields.rift_clear_field.dist[self.c] as f64;
            let pid = ctx.args.cells.plate_id[self.c] as f64;
            let bank_mod = clamp(0.98 + 0.56 * ctx.noise.fbm(x * 2.8 + pid * 3.7, y * 2.8 - pid * 2.9, 3), 0.48, 1.55);
            let eff_clear = ctx.regime.rift_clearance * bank_mod;
            if d_clear < eff_clear {
                let t_clear = smoothstep(eff_clear, eff_clear * 0.08, d_clear);
                let ocean_floor = 5.0 + f64::max(0.0, self.fbm_med) * 3.8;
                self.h = self.h * (1.0 - t_clear) + f64::min(self.h, ocean_floor) * t_clear;
            }
        }
    }

    /// Offshore subduction trench.
    fn subduction_trench(&mut self, ctx: Ctx<'_, '_, '_>) {
        let d_sub_ocean = ctx.fields.sub_ocean_field.dist[self.c] as f64;
        if self.is_ocean && d_sub_ocean < 0.095 {
            let i_sub = ctx.fields.sub_ocean_field.intensity[self.c] as f64;
            let trench = f64::exp(-f64::powf((d_sub_ocean - 0.026) / 0.024, 2.0));
            self.h -= 3.8 * trench * i_sub;
            self.seis = f64::max(self.seis, (182.0 + 70.0 * i_sub) * f64::exp(-d_sub_ocean / 0.04));
        }
    }

    /// Subduction zone seismicity & volcanic arc score on overriding continental plate.
    fn continental_arc(&mut self, ctx: Ctx<'_, '_, '_>) {
        let d_sub_cont = ctx.fields.sub_cont_field.dist[self.c] as f64;
        if d_sub_cont < 0.20 && !self.is_ocean {
            let i_sub = f64::max(0.45, ctx.fields.sub_cont_field.intensity[self.c] as f64);
            self.seis = f64::max(self.seis, (175.0 + 78.0 * i_sub) * f64::exp(-d_sub_cont / 0.072));
            let arc_band = f64::exp(-f64::powf((d_sub_cont - 0.068) / 0.036, 2.0));
            let v_sub = arc_band * i_sub * (0.45 + 0.55 * self.ridge_n);
            if v_sub > self.volc_score {
                self.volc_score = v_sub;
                self.volc_setting = 1;
            }
        }
    }

    /// Whether island arcs and hotspot chains may rise here: off the rim of a sea-ringed world
    /// and outside the blocked straits.
    fn arc_rim_ok(&self, ctx: Ctx<'_, '_, '_>) -> bool {
        let u = ctx.cell_u[self.c] as f64;
        let v = ctx.cell_v[self.c] as f64;
        (!ctx.regime.sea_ringed || [u, 1.0 - u, v, 1.0 - v].iter().copied().fold(f64::INFINITY, f64::min) > 0.11)
            && match &ctx.continents_strait_block {
                None => true,
                Some(sb) => sb[self.c] == 0,
            }
    }

    /// Beaded oceanic volcanic island arc.
    fn island_arc(&mut self, ctx: Ctx<'_, '_, '_>, arc_rim_ok: bool, arc_scale: f64) {
        let d_arc = ctx.fields.sub_arc_field.dist[self.c] as f64;
        if self.is_ocean && d_arc < 0.11 && arc_rim_ok {
            let i_arc = f64::max(0.40, ctx.fields.sub_arc_field.intensity[self.c] as f64);
            let arc_band = f64::exp(-f64::powf((d_arc - 0.040) / 0.016, 2.0));
            let submerged_ridge = 6.5 * arc_band * i_arc;
            let island_cone = smoothstep(0.62, 0.88, self.arc_bead * 0.68 + self.ridge_n * 0.36);
            let emergent_peak = 20.0 * island_cone * arc_band * i_arc * arc_scale;
            self.h += submerged_ridge + emergent_peak;
            self.seis = f64::max(self.seis, (152.0 + 70.0 * i_arc) * f64::exp(-d_arc / 0.045));
            let v_arc = arc_band * i_arc * island_cone;
            if v_arc > self.volc_score {
                self.volc_score = v_arc;
                self.volc_setting = 2;
            }
        }
    }

    /// Collision belt seismicity.
    fn collision_seismicity(&mut self, ctx: Ctx<'_, '_, '_>) {
        let d_coll = ctx.fields.collision_field.dist[self.c] as f64;
        if d_coll < 0.18 && !self.is_ocean {
            let i_coll = f64::max(0.45, ctx.fields.collision_field.intensity[self.c] as f64);
            self.seis = f64::max(self.seis, (150.0 + 82.0 * i_coll) * f64::exp(-d_coll / 0.072));
        }
    }

    /// Continental rift valley.
    fn rift_valley(&mut self, ctx: Ctx<'_, '_, '_>) {
        let d_rift = ctx.fields.rift_field.dist[self.c] as f64;
        if d_rift < 0.095 && !self.is_ocean {
            let i_rift = ctx.fields.rift_field.intensity[self.c] as f64;
            let valley = f64::exp(-d_rift / 0.018);
            let shoulder = f64::exp(-f64::powf((d_rift - 0.040) / 0.022, 2.0));
            self.h = f64::max(21.2, self.h - 6.5 * valley * i_rift) + 5.5 * shoulder * i_rift;
            self.seis = f64::max(self.seis, (108.0 + 52.0 * i_rift) * f64::exp(-d_rift / 0.045));
            let v_rift = (0.72 * valley + 0.48 * shoulder) * i_rift;
            if v_rift > self.volc_score {
                self.volc_score = v_rift;
                self.volc_setting = 3;
            }
        }
    }

    /// Transform fault scarp & linear seismic zone.
    fn transform_scarp(&mut self, ctx: Ctx<'_, '_, '_>) {
        let d_trans = ctx.fields.transform_field.dist[self.c] as f64;
        if d_trans < 0.065 {
            let i_trans = ctx.fields.transform_field.intensity[self.c] as f64;
            let scarp = f64::exp(-d_trans / 0.018);
            self.h += (if self.fbm_med > 0.0 { 3.2 } else { -2.8 }) * scarp * i_trans;
            self.seis = f64::max(self.seis, (136.0 + 68.0 * i_trans) * f64::exp(-d_trans / 0.032));
        }
    }

    /// One mantle hotspot's volcanic chain, trailing along its plate's motion `[pvx, pvy]`.
    fn hotspot_chain(&mut self, hi: usize, hs: &Hotspot, [pvx, pvy]: [f64; 2]) {
        let p_len = {
            let l = crate::math::len2(pvx, pvy);
            if l == 0.0 || l.is_nan() {
                1.0
            } else {
                l
            }
        };
        let dir_x = pvx / p_len;
        let dir_y = pvy / p_len;
        let dx = self.x - hs.x;
        let dy = self.y - hs.y;
        let along = dx * dir_x + dy * dir_y;
        let across = (-dx * dir_y + dy * dir_x).abs();
        if along >= -0.04 && along <= hs.trail_len && across < 0.055 {
            let age = clamp(along / hs.trail_len, 0.0, 1.0);
            let pulse = 0.52 + 0.48 * f64::cos(along * 74.0 + hi as f64 * 2.1);
            let swell = f64::exp(-(across * across) / 0.00048) * (1.0 - age * 0.72) * pulse;
            let head_bonus = f64::exp(-(dx * dx + dy * dy) / 0.00072);
            let boost = (15.5 * swell + 20.0 * head_bonus) * hs.strength;
            self.h += boost;
            if head_bonus > 0.35 || (swell > 0.45 && age < 0.55) {
                let v_hs = f64::max(head_bonus, swell * 0.85) * hs.strength;
                if v_hs > self.volc_score {
                    self.volc_score = v_hs;
                    self.volc_setting = 4;
                }
            }
            self.seis = f64::max(self.seis, 68.0 * head_bonus * hs.strength);
        }
    }

    /// The cell's seismic hazard byte, with its noise.
    fn seismic_hazard(&self, ctx: Ctx<'_, '_, '_>) -> u8 {
        let seis_noise = 0.88 + 0.24 * ctx.detail_noise.noise_2d(self.x * 9.0 + 3.1, self.y * 9.0 - 2.7);
        (clamp(self.seis * seis_noise, 0.0, 255.0)).round() as u8
    }
}

/// Applies every plate-boundary feature to every cell: writes heights and seismic hazard, and
/// raises the volcano candidate scores and settings.
pub(super) fn sculpt_boundary_relief(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    arc_scale: f64,
    volcano_candidate_score: &mut [f32],
    volcano_candidate_setting: &mut [u8],
) {
    let is_cont = ctx.tpl == T::Continents || ctx.tpl == T::Continent;
    let is_archipelago = ctx.tpl == T::Archipelago;
    let is_volcano = ctx.tpl == T::Volcano;
    let hotspot_dirs: Vec<[f64; 2]> = ctx
        .hotspots
        .iter()
        .map(|hs| plate_velocity_at(&ctx.plates[hs.plate_idx], hs.x, hs.y))
        .collect();
    for c in 0..ctx.n {
        let mut cell = CellRelief::at(ctx, c, volcano_candidate_score[c], volcano_candidate_setting[c]);
        cell.mid_ocean_ridge(ctx);
        cell.rift_clearance(ctx, is_cont);
        cell.subduction_trench(ctx);
        if !is_volcano {
            cell.continental_arc(ctx);
            let arc_rim_ok = cell.arc_rim_ok(ctx);
            if !is_archipelago {
                cell.island_arc(ctx, arc_rim_ok, arc_scale);
            }
            cell.collision_seismicity(ctx);
            cell.rift_valley(ctx);
            cell.transform_scarp(ctx);
            // Mantle hotspot volcanic chains (archipelago sculpts its own non-fusing hotspot islands)
            if arc_rim_ok && !is_archipelago {
                for (hi, hs) in ctx.hotspots.iter().enumerate() {
                    cell.hotspot_chain(hi, hs, hotspot_dirs[hi]);
                }
            }
        } else {
            cell.transform_scarp(ctx);
            cell.seis = f64::max(cell.seis, volcanic_anchor_seismicity(ctx, cell.x, cell.y));
        }
        ctx.args.gen.h[c] = clamp(cell.h, 0.0, 97.0) as f32;
        ctx.args.cells.seismic_hazard[c] = cell.seismic_hazard(ctx);
        volcano_candidate_score[c] = cell.volc_score as f32;
        volcano_candidate_setting[c] = cell.volc_setting;
    }
}
