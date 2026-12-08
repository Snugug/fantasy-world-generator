//! Port of packages/generator/src/city/peri-urban/push-canopy.ts.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::split_poly_across_segments::fence_material_for_style;
use crate::core::{
    encode_meter_polyline, encode_meter_ring, quantize_city_meters, AgrarianRegime, ArchitecturalStyle, Biome,
    CityBuildingFootprint, CityBuildingKind, CityGroundArea, CityGroundKind, CityWallSegment, TradeGood, WallMaterial,
};
use crate::gen::city::cadastral_fields::{
    build_organic_voronoi_cells, resolve_parcel_produce, ParcelProduceContext, ParcelProduceInfo, VoronoiParcelSeed,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, l_shape_poly, rect_poly, regular_poly, Pt};
use crate::gen::city::station_layout::on_station_footprint;
use fmg_js::jsb::Int16Array;
use fmg_js::math;
use std::f64::consts::PI;

/// `pushPeriBuilding`'s `shape`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PeriShape {
    Rect,
    L,
    Oct,
    Round,
}

/// The cluster crop preference of `pickOrchardClusterProduce`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OrchardPrefer {
    Wine,
    Olive,
    Cider,
}

impl PeriUrbanBelt<'_, '_> {
    /// Part of `buildPeriUrbanBelt`: `outerGuardCount`, `maxExtent`, `voronoiCells`, `groundAreas`, `waterLines`,
    /// `enclosures` and what goes with them.
    pub fn push_canopy_part(&mut self) {
        let ctx = self.ctx;
        let center = self.center;
        let settlement = self.settlement;
        let style = self.style;
        let biome = self.biome;
        let cell_spacing = self.cell_spacing;
        let base_depth = self.base_depth;
        let mean_urban_r = self.mean_urban_r;
        let inner_guard_count = self.inner_guard_count;
        let mut i = 0.0;
        while i < inner_guard_count {
            let a = (i / inner_guard_count) * PI * 2.0;
            let r = fmg_js::max(40.0, self.inner_r_at(a) - cell_spacing * 0.42);
            self.seeds.push(VoronoiParcelSeed {
                x: center[0] + math::cos(a) * r,
                y: center[1] + math::sin(a) * r,
                ring_frac: -0.2,
                is_guard: true,
            });
            i += 1.0;
        }
        // Farmland parcel rings filling the apron continuously
        let ring_count = self.ring_count;
        let mut ring = 0.0;
        while ring < ring_count {
            let base_frac = (ring + 0.5) / ring_count;
            let approx_r = mean_urban_r + base_depth * base_frac;
            let count = fmg_js::max(10.0, fmg_js::min(34.0, fmg_js::round((2.0 * PI * approx_r) / cell_spacing)));
            let phase = (ring % 2.0) * (PI / count) + ctx.primary_axis_rad;
            let mut i = 0.0;
            while i < count {
                let a = phase + (i / count) * PI * 2.0 + self.rng.range(-0.28 / count, 0.28 / count) * PI * 2.0;
                let in_r = self.inner_r_at(a);
                let out_r = self.outer_r_at(a);
                let frac = fmg_js::max(
                    0.08,
                    fmg_js::min(0.94, base_frac + self.rng.range(-0.14 / ring_count, 0.14 / ring_count)),
                );
                let r = in_r + (out_r - in_r) * frac;
                let x = center[0] + math::cos(a) * r;
                let y = center[1] + math::sin(a) * r;
                i += 1.0;
                if x.abs() > 7200.0 || y.abs() > 7200.0 {
                    continue;
                }
                if !ctx.is_dry(x, y, 8.0) {
                    continue;
                }
                if on_station_footprint(ctx.station.as_ref(), x, y, 22.0, false) {
                    continue;
                }
                self.seeds.push(VoronoiParcelSeed { x, y, ring_frac: frac, is_guard: false });
            }
            ring += 1.0;
        }
        // Outer guard ring beyond the undulating outer apron so exterior field boundaries stay organic
        let outer_guard_count = fmg_js::max(
            20.0,
            fmg_js::min(48.0, fmg_js::round((2.0 * PI * (mean_urban_r + base_depth)) / (cell_spacing * 0.9))),
        );
        let mut i = 0.0;
        while i < outer_guard_count {
            let a = (i / outer_guard_count) * PI * 2.0 + self.rng.range(-0.04, 0.04);
            let r = self.outer_r_at(a) + cell_spacing * 0.55;
            self.seeds.push(VoronoiParcelSeed {
                x: center[0] + math::cos(a) * r,
                y: center[1] + math::sin(a) * r,
                ring_frac: 1.2,
                is_guard: true,
            });
            i += 1.0;
        }
        let max_extent = fmg_js::min(7600.0, mean_urban_r + base_depth * 1.65 + cell_spacing * 1.5);
        self.voronoi_cells = build_organic_voronoi_cells(
            &self.seeds,
            [center[0] - max_extent, center[1] - max_extent, center[0] + max_extent, center[1] + max_extent],
        );
        self.fence_mat = fence_material_for_style(style);
        self.ward_id = settlement.wards.last().map_or_else(|| "ward-periurban".to_string(), |w| w.id.clone());
        let sid = settlement.id;
        self.g_id = 80_000 + sid * 400;
        self.wl_id = 90_000 + sid * 80;
        self.enc_id = 95_000 + sid * 240;
        self.b_id = 85_000 + sid * 160;
        let flux = self.flux;
        self.is_arid_no_river = biome == Biome::Desert && flux < 4.0 && ctx.local_river_runs.is_empty();
        self.is_pastoral_only = biome == Biome::Tundra
            || biome == Biome::Alpine
            || style == ArchitecturalStyle::Nomadic
            || self.is_arid_no_river;
        self.orchard_ok = !self.is_pastoral_only
            && (biome == Biome::MediterraneanScrub
                || biome == Biome::TemperateDeciduousForest
                || biome == Biome::TemperateRainforest
                || biome == Biome::TropicalSeasonalForest
                || biome == Biome::TropicalRainforest
                || (biome == Biome::Desert && flux >= 4.0));
        // Coherent angular anchor sectors for connected-component orchard/vineyard plots
        self.orchard_sector_a = self.rng.range(-PI, PI);
        self.orchard_sector_b =
            ((self.orchard_sector_a + PI * 0.92 + self.rng.range(-0.35, 0.35) + PI * 3.0) % (PI * 2.0)) - PI;
        // Single consistent solar/contour trellis axis across the whole settlement
        self.vineyard_axis_rad = if self.regime == AgrarianRegime::HillsideTerrace {
            ctx.contour_angle_rad
        } else {
            PI * 0.5 + self.rng.range(-0.12, 0.12)
        };
        self.orchard_axis_a = self.vineyard_axis_rad + self.rng.range(-0.18, 0.18);
        self.orchard_axis_b = self.vineyard_axis_rad + self.rng.range(-0.18, 0.18);
        // Read settlement economy early
        let surplus = &settlement.economy.surplus_deficit;
        let prod = &settlement.economy.production;
        let s = |k: &str| surplus.get(k).copied().unwrap_or(0.0);
        let p = |k: &str| prod.get(k).copied().unwrap_or(0.0);
        let prefers_wine = s("wine") > 0.5 || p("wine") > 1.0;
        let prefers_olive = s("olive-oil") > 0.5 || p("olive-oil") > 1.0;
        let prefers_cider = s("cider") > 0.5 || p("cider") > 1.0;
        self.prefers_wool = s("wool") > s("dairy") && p("wool") > 1.0;
        self.prefers_dairy = s("dairy") > 1.0 || p("dairy") > p("wool") * 1.4;
        self.pasture_bias = {
            let livestock_val = p("livestock") + p("dairy") * 1.2 + p("wool") * 2.5;
            let grain_val = p("grain");
            if livestock_val <= 0.0 && grain_val <= 0.0 {
                0.0
            } else {
                let share = livestock_val / fmg_js::max(1.0, livestock_val + grain_val * 0.45);
                fmg_js::max(-0.18, fmg_js::min(0.28, share - 0.35))
            }
        };
        // One consistent crop per contiguous orchard/vineyard cluster
        let cluster_a_pref = if prefers_wine {
            Some(OrchardPrefer::Wine)
        } else if prefers_olive {
            Some(OrchardPrefer::Olive)
        } else if prefers_cider {
            Some(OrchardPrefer::Cider)
        } else {
            None
        };
        let cluster_b_pref = if prefers_olive && cluster_a_pref != Some(OrchardPrefer::Olive) {
            Some(OrchardPrefer::Olive)
        } else if prefers_cider && cluster_a_pref != Some(OrchardPrefer::Cider) {
            Some(OrchardPrefer::Cider)
        } else if prefers_wine && cluster_a_pref != Some(OrchardPrefer::Wine) {
            Some(OrchardPrefer::Wine)
        } else {
            None
        };
        let roll_a = self.rng.next();
        let cluster_a_prod = self.pick_orchard_cluster_produce(cluster_a_pref, roll_a);
        let roll_b = (self.rng.next() + 0.45) % 1.0;
        let mut cluster_b_prod = self.pick_orchard_cluster_produce(cluster_b_pref, roll_b);
        if cluster_b_prod.label == cluster_a_prod.label {
            let roll = (self.rng.next() + 0.68) % 1.0;
            cluster_b_prod = self.produce(CityGroundKind::Orchard, roll, true, false, false);
        }
        self.cluster_a_prod = Some(cluster_a_prod);
        self.cluster_b_prod = Some(cluster_b_prod);
    }

    fn pick_orchard_cluster_produce(&self, prefer: Option<OrchardPrefer>, fallback_roll: f64) -> ParcelProduceInfo {
        let probe_rolls = [0.12, 0.48, 0.72, 0.88, fallback_roll];
        if let Some(prefer) = prefer {
            let target_good = match prefer {
                OrchardPrefer::Wine => TradeGood::Wine,
                OrchardPrefer::Olive => TradeGood::OliveOil,
                OrchardPrefer::Cider => TradeGood::Cider,
            };
            for r in probe_rolls {
                let cand = self.produce(CityGroundKind::Orchard, r, true, false, false);
                if cand.good == target_good {
                    return cand;
                }
            }
        }
        self.produce(CityGroundKind::Orchard, fallback_roll, true, false, false)
    }

    /// `resolveParcelProduce(kind, regime, style, biome, tempC, precip, roll, ctx)` with this belt's
    /// regime and climate. The produce context is only read for truthiness (`ctx?.isDraftPaddock`,
    /// `ctx?.nearRiver`), so an absent flag and `false` are the same.
    pub fn produce(
        &self,
        kind: CityGroundKind,
        roll: f64,
        is_inner: bool,
        near_river: bool,
        is_draft_paddock: bool,
    ) -> ParcelProduceInfo {
        let pctx = ParcelProduceContext {
            is_inner: Some(is_inner),
            near_river: Some(near_river),
            is_draft_paddock: Some(is_draft_paddock),
        };
        resolve_parcel_produce(kind, self.regime, self.style, self.biome, self.temp_c, self.precip, roll, Some(&pctx))
    }

    /// `resolveParcelProduce(kind, regime, style, biome, tempC, precip, roll)` (no produce context).
    pub fn produce_no_ctx(&self, kind: CityGroundKind, roll: f64) -> ParcelProduceInfo {
        resolve_parcel_produce(kind, self.regime, self.style, self.biome, self.temp_c, self.precip, roll, None)
    }

    pub fn pick_pasture_roll(&self, raw_roll: f64) -> f64 {
        if self.prefers_wool && raw_roll > 0.25 && raw_roll < 0.78 {
            return 0.56;
        }
        if self.prefers_dairy && raw_roll < 0.62 {
            return 0.22;
        }
        raw_roll
    }

    pub fn ang_diff(a: f64, b: f64) -> f64 {
        let mut d = (a - b).abs() % (PI * 2.0);
        if d > PI {
            d = PI * 2.0 - d;
        }
        d
    }

    /// `pushGround(rawPts, kind, tone, _minZoom, detailLabel, produceGood, parcelForm)`.
    pub fn push_ground(
        &mut self,
        raw_pts: &[Pt],
        kind: CityGroundKind,
        tone: usize,
        detail_label: Option<&str>,
        produce_good: Option<TradeGood>,
        parcel_form: Option<&str>,
    ) -> bool {
        let Some(clean) = ensure_closed_unique_ring(raw_pts, 10.0) else {
            return false;
        };
        let ring = encode_meter_ring(&clean);
        if kind == CityGroundKind::CanopyZone {
            self.note_canopy_ring(&ring);
        }
        let id = self.g_id;
        self.g_id += 1;
        self.ground_areas.push(CityGroundArea {
            id,
            kind,
            ward_id: self.ward_id.clone(),
            ring,
            holes: None,
            tone: (tone & 3) as u32,
            // Emit continuously from z7 (same zoom as city-ground layer)
            min_zoom: 7,
            style_index: Some(self.style_index),
            detail_label: Some(detail_label.map(str::to_string)),
            parcel_form: Some(parcel_form.map(str::to_string)),
            produce_good: Some(produce_good),
        });
        true
    }

    fn note_canopy_ring(&mut self, ring: &[i16]) {
        let mut i = 0;
        while i + 1 < ring.len() {
            let qx = ring[i] as f64;
            let qy = ring[i + 1] as f64;
            if qx < self.canopy_min_qx {
                self.canopy_min_qx = qx;
            }
            if qx > self.canopy_max_qx {
                self.canopy_max_qx = qx;
            }
            if qy < self.canopy_min_qy {
                self.canopy_min_qy = qy;
            }
            if qy > self.canopy_max_qy {
                self.canopy_max_qy = qy;
            }
            i += 2;
        }
    }

    /// `pushGround(pts, 'canopy-zone', 3, 11)` for a tree crown or vine row: a counter-clockwise polygon with
    /// finite corners, sides of 3 m or more and an area of 17 m² or more, which `ensureClosedUniqueRing`
    /// returns unchanged and `encodeMeterRing` encodes corner by corner.
    pub fn push_canopy(&mut self, pts: &[Pt]) {
        let n = pts.len();
        let mut ring: Vec<i16> = Vec::with_capacity(n * 2);
        for p in pts {
            let qx = quantize_city_meters(p[0]);
            let qy = quantize_city_meters(p[1]);
            ring.push(qx as i16);
            ring.push(qy as i16);
            if qx < self.canopy_min_qx {
                self.canopy_min_qx = qx;
            }
            if qx > self.canopy_max_qx {
                self.canopy_max_qx = qx;
            }
            if qy < self.canopy_min_qy {
                self.canopy_min_qy = qy;
            }
            if qy > self.canopy_max_qy {
                self.canopy_max_qy = qy;
            }
        }
        let id = self.g_id;
        self.g_id += 1;
        self.ground_areas.push(CityGroundArea {
            id,
            kind: CityGroundKind::CanopyZone,
            ward_id: self.ward_id.clone(),
            ring: Int16Array::from(ring),
            holes: None,
            tone: 3,
            min_zoom: 7,
            style_index: Some(self.style_index),
            detail_label: Some(None),
            parcel_form: Some(None),
            produce_good: Some(None),
        });
    }

    /// `pushEnclosure(ringPts, material = fenceMat)`.
    pub fn push_enclosure(&mut self, ring_pts: &[Pt], material: Option<WallMaterial>) {
        if ring_pts.len() < 3 {
            return;
        }
        let mut closed: Vec<Pt> = Vec::with_capacity(ring_pts.len() + 1);
        closed.extend_from_slice(ring_pts);
        closed.push(ring_pts[0]);
        let id = self.enc_id;
        self.enc_id += 1;
        self.enclosures.push(CityWallSegment {
            id,
            coords: encode_meter_polyline(&closed),
            material: material.unwrap_or(self.fence_mat),
            thickness_meters: 1.05,
            enclosure_rank: 0,
            min_zoom: 7,
            style_index: Some(self.style_index),
            ruined: None,
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub fn push_peri_building(
        &mut self,
        x: f64,
        y: f64,
        w: f64,
        d: f64,
        ang: f64,
        kind: CityBuildingKind,
        shape: PeriShape,
        height_class: u8,
        roof_tone: u32,
    ) {
        if !self.ctx.is_dry(x, y, fmg_js::max(w, d) * 0.6) {
            return;
        }
        if self.is_point_corridor_blocked(x, y, fmg_js::max(w, d) * 0.55) {
            return;
        }
        let pts = match shape {
            PeriShape::Oct => regular_poly(8.0, fmg_js::max(w, d) * 0.5, ang, x, y),
            PeriShape::Round => regular_poly(10.0, fmg_js::max(w, d) * 0.5, ang, x, y),
            PeriShape::L => l_shape_poly(w, d, 0.5, 0.5, ang, x, y),
            PeriShape::Rect => rect_poly(w, d, ang, x, y),
        };
        let Some(clean) = ensure_closed_unique_ring(&pts, 4.0) else {
            return;
        };
        let id = self.b_id;
        self.b_id += 1;
        self.peri_buildings.push(CityBuildingFootprint {
            id,
            ward_id: self.ward_id.clone(),
            kind,
            ring: encode_meter_ring(&clean),
            holes: None,
            roof_tone: roof_tone & 3,
            height_class,
            min_zoom: 10,
            style_index: Some(self.style_index),
        });
    }
}
