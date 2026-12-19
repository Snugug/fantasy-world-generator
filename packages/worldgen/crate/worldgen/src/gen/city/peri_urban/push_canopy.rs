//! Push canopy types (`PeriShape`) for peri urban.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::split_poly_across_segments::fence_material_for_style;
use crate::core::{AgrarianRegime, ArchitecturalStyle, Biome, CityGroundKind, TradeGood};
use crate::gen::city::cadastral_fields::{
    build_organic_voronoi_cells, resolve_parcel_produce, ParcelProduceContext, ParcelProduceInfo, VoronoiParcelSeed,
};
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
    /// Inner guard ring (inside the urban core) so inner field cells meet the town organically
    fn seed_inner_guard_ring(&mut self) {
        let (center, cell_spacing, inner_guard_count) = (self.center, self.cell_spacing, self.inner_guard_count);
        let mut i = 0.0;
        while i < inner_guard_count {
            let a = (i / inner_guard_count) * PI * 2.0;
            // Place inner guard seeds deep enough inside `inner_r` that their un-emitted Voronoi cells
            // never bulge outward past `inner_r` and carve blank voids out of ring-0 farmland.
            let r = f64::max(24.0, self.inner_r_at(a) - cell_spacing * 1.25);
            self.seeds.push(VoronoiParcelSeed {
                x: center[0] + f64::cos(a) * r,
                y: center[1] + f64::sin(a) * r,
                ring_frac: -0.2,
                is_guard: true,
            });
            i += 1.0;
        }
    }

    /// Farmland parcel rings filling the apron continuously
    fn seed_farmland_rings(&mut self) {
        let (ctx, center) = (self.ctx, self.center);
        let (cell_spacing, base_depth, mean_urban_r) = (self.cell_spacing, self.apron.base_depth, self.mean_urban_r);
        let ring_count = self.ring_count;
        let mut ring = 0.0;
        while ring < ring_count {
            let base_frac = (ring + 0.5) / ring_count;
            let approx_r = mean_urban_r + base_depth * base_frac;
            let count = f64::max(10.0, f64::min(34.0, ((2.0 * PI * approx_r) / cell_spacing).round()));
            let phase = (ring % 2.0) * (PI / count) + ctx.primary_axis_rad;
            let mut i = 0.0;
            while i < count {
                let a = phase + (i / count) * PI * 2.0 + self.rng.range(-0.28 / count, 0.28 / count) * PI * 2.0;
                let in_r = self.inner_r_at(a);
                let out_r = self.outer_r_at(a);
                let frac = f64::max(
                    0.08,
                    f64::min(0.94, base_frac + self.rng.range(-0.14 / ring_count, 0.14 / ring_count)),
                );
                let r = in_r + (out_r - in_r) * frac;
                let x = center[0] + f64::cos(a) * r;
                let y = center[1] + f64::sin(a) * r;
                i += 1.0;
                if x.abs() > 7200.0 || y.abs() > 7200.0 {
                    continue;
                }
                if !self.is_pt_peri_dry(x, y, 8.0) {
                    continue;
                }
                self.seeds.push(VoronoiParcelSeed { x, y, ring_frac: frac, is_guard: false });
            }
            ring += 1.0;
        }
    }

    /// Outer guard ring beyond the undulating outer apron so exterior field boundaries stay organic
    fn seed_outer_guard_ring(&mut self) {
        let center = self.center;
        let (cell_spacing, base_depth, mean_urban_r) = (self.cell_spacing, self.apron.base_depth, self.mean_urban_r);
        let outer_guard_count = f64::max(
            20.0,
            f64::min(48.0, ((2.0 * PI * (mean_urban_r + base_depth)) / (cell_spacing * 0.9)).round()),
        );
        let mut i = 0.0;
        while i < outer_guard_count {
            let a = (i / outer_guard_count) * PI * 2.0 + self.rng.range(-0.04, 0.04);
            let r = self.outer_r_at(a) + cell_spacing * 0.55;
            self.seeds.push(VoronoiParcelSeed {
                x: center[0] + f64::cos(a) * r,
                y: center[1] + f64::sin(a) * r,
                ring_frac: 1.2,
                is_guard: true,
            });
            i += 1.0;
        }
    }

    /// Whether the land carries only pasture, and whether orchards grow here.
    fn classify_land_use(&mut self) {
        let (ctx, style, biome) = (self.ctx, self.style, self.biome);
        let flux = self.climate.flux;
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
    }

    /// Orchard anchor sectors and planting axes.
    fn orient_orchards(&mut self) {
        let ctx = self.ctx;
        // Coherent angular anchor sectors for connected-component orchard/vineyard plots
        self.orchards.sector_a = self.rng.range(-PI, PI);
        self.orchards.sector_b =
            ((self.orchards.sector_a + PI * 0.92 + self.rng.range(-0.35, 0.35) + PI * 3.0) % (PI * 2.0)) - PI;
        // Single consistent solar/contour trellis axis across the whole settlement
        self.orchards.vineyard_axis_rad = if self.regime == AgrarianRegime::HillsideTerrace {
            ctx.contour_angle_rad
        } else {
            PI * 0.5 + self.rng.range(-0.12, 0.12)
        };
        self.orchards.axis_a = self.orchards.vineyard_axis_rad + self.rng.range(-0.18, 0.18);
        self.orchards.axis_b = self.orchards.vineyard_axis_rad + self.rng.range(-0.18, 0.18);
    }

    /// Read settlement economy early: the livestock leanings, and the crop each orchard cluster prefers.
    fn read_crop_preferences(&mut self) -> (Option<OrchardPrefer>, Option<OrchardPrefer>) {
        let settlement = self.settlement;
        let surplus = &settlement.economy.surplus_deficit;
        let prod = &settlement.economy.production;
        let prefers_wine = surplus.get_or0(TradeGood::Wine) > 0.5 || prod.get_or0(TradeGood::Wine) > 1.0;
        let prefers_olive = surplus.get_or0(TradeGood::OliveOil) > 0.5 || prod.get_or0(TradeGood::OliveOil) > 1.0;
        let prefers_cider = surplus.get_or0(TradeGood::Cider) > 0.5 || prod.get_or0(TradeGood::Cider) > 1.0;
        self.prefers_wool = surplus.get_or0(TradeGood::Wool) > surplus.get_or0(TradeGood::Dairy) && prod.get_or0(TradeGood::Wool) > 1.0;
        self.prefers_dairy = surplus.get_or0(TradeGood::Dairy) > 1.0 || prod.get_or0(TradeGood::Dairy) > prod.get_or0(TradeGood::Wool) * 1.4;
        self.pasture_bias = {
            let livestock_val = prod.get_or0(TradeGood::Livestock)
                + prod.get_or0(TradeGood::Dairy) * 1.2
                + prod.get_or0(TradeGood::Wool) * 2.5;
            let grain_val = prod.get_or0(TradeGood::Grain);
            if livestock_val <= 0.0 && grain_val <= 0.0 {
                0.0
            } else {
                let share = livestock_val / f64::max(1.0, livestock_val + grain_val * 0.45);
                f64::max(-0.18, f64::min(0.28, share - 0.35))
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
        (cluster_a_pref, cluster_b_pref)
    }

    /// One consistent crop per contiguous orchard/vineyard cluster, different between the two.
    fn pick_cluster_produce(&mut self, cluster_a_pref: Option<OrchardPrefer>, cluster_b_pref: Option<OrchardPrefer>) {
        let roll_a = self.rng.next();
        let cluster_a_prod = self.pick_orchard_cluster_produce(cluster_a_pref, roll_a);
        let roll_b = (self.rng.next() + 0.45) % 1.0;
        let mut cluster_b_prod = self.pick_orchard_cluster_produce(cluster_b_pref, roll_b);
        if cluster_b_prod.label == cluster_a_prod.label {
            let roll = (self.rng.next() + 0.68) % 1.0;
            cluster_b_prod = self.produce(CityGroundKind::Orchard, roll, true, false, false);
        }
        self.orchards.cluster_a_prod = Some(cluster_a_prod);
        self.orchards.cluster_b_prod = Some(cluster_b_prod);
    }

    /// Part of `buildPeriUrbanBelt`: `outerGuardCount`, `maxExtent`, `voronoiCells`, `groundAreas`, `waterLines`,
    /// `enclosures` and what goes with them.
    pub fn seed_parcels_and_plan_crops(&mut self) {
        let (center, settlement, style) = (self.center, self.settlement, self.style);
        let (cell_spacing, base_depth, mean_urban_r) = (self.cell_spacing, self.apron.base_depth, self.mean_urban_r);
        self.seed_inner_guard_ring();
        self.seed_farmland_rings();
        self.seed_outer_guard_ring();
        let max_extent = f64::min(7600.0, mean_urban_r + base_depth * 1.65 + cell_spacing * 1.5);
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
        self.classify_land_use();
        self.orient_orchards();
        let (cluster_a_pref, cluster_b_pref) = self.read_crop_preferences();
        self.pick_cluster_produce(cluster_a_pref, cluster_b_pref);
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
        resolve_parcel_produce(kind, self.regime, self.style, self.biome, self.climate.temp_c, self.climate.precip, roll, Some(&pctx))
    }

    /// `resolveParcelProduce(kind, regime, style, biome, tempC, precip, roll)` (no produce context).
    pub fn produce_no_ctx(&self, kind: CityGroundKind, roll: f64) -> ParcelProduceInfo {
        resolve_parcel_produce(kind, self.regime, self.style, self.biome, self.climate.temp_c, self.climate.precip, roll, None)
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
}
