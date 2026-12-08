//! Port of packages/generator/src/city/street-networks/generate-street-network.ts.
//!
//! The TS splits the giant original `generateStreetNetwork` into parts returning their closures and
//! locals; here the whole closure state is one struct, [`StreetNetworkState`], and each part's
//! closures are `impl` methods in that part's mirror file. `ctx` is passed to every method (the state
//! outlives the site context: `connectKeyLandmarks` runs later).

use std::f64::consts::PI;
use std::rc::Rc;

use super::raw_street_line::{GatePoint, RailStationAnchor, RawStreetLine, StreetNetworkResult};
use crate::core::{CityStreetSegment, CityStreetTier, Prng, SettlementScaleBand};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;
use fmg_js::math;
use rustc_hash::FxHashMap;

/// `emittedBridges[]`: a bank-to-bank bridge laid by `addLine` (its `pts` are shared with the
/// `bridge` raw line `flushNewBridges` pushes for it).
#[derive(Clone, Debug)]
pub(crate) struct EmittedBridge {
    pub pts: Vec<Pt>,
    pub width_m: f64,
    pub mid: Pt,
}

/// `computeMainRoadComponents`'s result (raw-line indexes).
#[derive(Clone, Debug, Default)]
pub(crate) struct MainRoadComponents {
    #[allow(dead_code)]
    pub indices: Vec<usize>,
    pub components: Vec<Vec<usize>>,
    pub primary_component: Vec<usize>,
}

/// `{ at, dir }`: a rail a street crosses.
#[derive(Clone, Copy, Debug)]
pub(crate) struct RailHit {
    pub at: Pt,
    pub dir: Pt,
}

/// `crossingEnds[]`: indexes into `crossings`.
#[derive(Clone, Debug)]
pub(crate) struct CrossingEnd {
    pub lines: Vec<usize>,
    pub from: Pt,
    pub to: Pt,
}

/// The closure state of `generateStreetNetwork` that `connectKeyLandmarks` keeps using.
pub struct StreetNetworkState {
    pub(crate) profile: CityStyleProfile,
    // ---- isInRailEminentDomain part
    pub(crate) base_radius_m: f64,
    pub(crate) scale_band: SettlementScaleBand,
    pub(crate) primary_axis_rad: f64,
    pub(crate) contour_angle_rad: f64,
    pub(crate) raw_lines: Vec<RawStreetLine>,
    pub(crate) gate_points: Vec<GatePoint>,
    pub(crate) cx: f64,
    pub(crate) cy: f64,
    pub(crate) is_village: bool,
    pub(crate) ring_count: f64,
    pub(crate) allow_alley: bool,
    pub(crate) inner_ring_r: f64,
    pub(crate) outer_ring_r: f64,
    pub(crate) dry_inner_r_sq: f64,
    pub(crate) emitted_bridges: Vec<EmittedBridge>,
    pub(crate) rail_block_segs: Vec<[f64; 8]>,
    pub(crate) rail_b_min_x: f64,
    pub(crate) rail_b_min_y: f64,
    pub(crate) rail_b_max_x: f64,
    pub(crate) rail_b_max_y: f64,
    pub(crate) rail_corridor_half_w: f64,
    pub(crate) rail_corridor_half_w_sq: f64,
    pub(crate) teleport_hub_pos: Option<Pt>,
    pub(crate) skyport_hub_pos: Option<Pt>,
    // ---- addSpoke part
    /// `radialArterialRays` (`{ angleRad, maxR }`); kept as the TS keeps it, never read.
    #[allow(dead_code)]
    pub(crate) radial_arterial_rays: Vec<(f64, f64)>,
    pub(crate) core_outer_ring_r: f64,
    pub(crate) pattern: StreetNetworkPattern,
    pub(crate) cos_a: f64,
    pub(crate) sin_a: f64,
    pub(crate) is_ortho_grid: bool,
    pub(crate) is_rect_grid: bool,
    pub(crate) rect_half_w: f64,
    pub(crate) rect_half_h: f64,
    pub(crate) core_span: f64,
    pub(crate) emitted_bridge_count: usize,
    pub(crate) cached_main_comp_raw_len: Option<usize>,
    pub(crate) cached_main_comp_bridge_len: Option<usize>,
    pub(crate) cached_main_comp_result: Option<Rc<MainRoadComponents>>,
    /// Raw-line index -> emitted bridge whose `pts` array the raw line shares (TS aliasing), for raw
    /// lines pushed by `flushNewBridges` since `raw_lines` was last rebuilt.
    pub(crate) bridge_of_raw: FxHashMap<usize, usize>,
    // ---- ensureMainRoadConnectivity part
    pub(crate) real_gate_angles: Vec<f64>,
    pub(crate) transit_hub_angles: Vec<f64>,
    // ---- addCrossing part
    pub(crate) rail_anchor: Option<RailStationAnchor>,
    /// `yardRoadLines` as raw-line indexes (valid until the cut pass rebuilds `raw_lines`; then
    /// `yard_raw` holds their new indexes).
    pub(crate) yard_road_lines: Vec<usize>,
    pub(crate) yard_raw: Vec<usize>,
    pub(crate) crossings: Vec<RawStreetLine>,
    pub(crate) crossing_ends: Vec<CrossingEnd>,
    pub(crate) unique_gates: Vec<GatePoint>,
    pub(crate) min_crossing_angle_rad: f64,
    // ---- encodeNewRawLines part
    pub(crate) streets: Vec<CityStreetSegment>,
    pub(crate) id_seq: u32,
    pub(crate) encoded_raw_count: usize,
}

impl StreetNetworkState {
    /// `rotPt`.
    #[inline]
    pub(crate) fn rot_pt(&self, lx: f64, ly: f64) -> Pt {
        [self.cx + lx * self.cos_a - ly * self.sin_a, self.cy + lx * self.sin_a + ly * self.cos_a]
    }

    /// `sqRing` of the processional / mandala branch.
    fn sq_ring(&mut self, ctx: &CitySiteContext, rad: f64, tier: CityStreetTier, w: f64) {
        let pts = vec![
            self.rot_pt(-rad, -rad),
            self.rot_pt(rad, -rad),
            self.rot_pt(rad, rad),
            self.rot_pt(-rad, rad),
            self.rot_pt(-rad, -rad),
        ];
        self.add_line(ctx, tier, pts, w, true, true, false);
    }
}

pub fn generate_street_network(ctx: &CitySiteContext, profile: &CityStyleProfile, rng: &mut Prng) -> StreetNetworkResult {
    let mut s = StreetNetworkState::is_in_rail_eminent_domain_part(ctx, *profile);
    s.add_spoke_part(ctx);
    s.ensure_main_road_connectivity_part(ctx);
    let (base_radius_m, cx, cy, inner_ring_r, outer_ring_r, primary_axis_rad, ring_count, is_village, allow_alley) = (
        s.base_radius_m,
        s.cx,
        s.cy,
        s.inner_ring_r,
        s.outer_ring_r,
        s.primary_axis_rad,
        s.ring_count,
        s.is_village,
        s.allow_alley,
    );
    let scale_band = s.scale_band;
    let contour_angle_rad = s.contour_angle_rad;
    let core_outer_ring_r = s.core_outer_ring_r;
    let core_span = s.core_span;
    let center: Pt = [cx, cy];
    use CityStreetTier as T;
    use StreetNetworkPattern as P;
    let pattern = s.pattern;
    if s.is_ortho_grid {
        s.step(ctx);
    } else if pattern == P::RadialBurgage || pattern == P::CulDeSacTree {
        s.outer_fracs(ctx, rng);
    } else if pattern == P::ProcessionalAxial || pattern == P::MandalaConcentric {
        let inner_sq = inner_ring_r;
        s.sq_ring(ctx, inner_sq, T::Arterial, profile.arterial_width_m);
        let m = s.match_external_approaches_to_axes(ctx, 0.72, core_outer_ring_r * 0.72);
        for k in 0..4 {
            let a = m.arm_targets[k].unwrap_or(m.nom_angles[k]);
            s.add_spoke(ctx, a, inner_sq, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
            s.gate_points.push(GatePoint { pos: [cx + math::cos(a) * outer_ring_r, cy + math::sin(a) * outer_ring_r], angle_rad: a });
        }
        let mut max_sq = inner_sq;
        let mut r = 1.0;
        while r <= ring_count {
            let rad = base_radius_m * (0.32 + (r / (ring_count + 0.35)) * 0.46);
            max_sq = rad;
            s.sq_ring(ctx, rad, T::Secondary, profile.secondary_width_m);
            r += 1.0;
        }
        if allow_alley {
            let step = profile.block_size_m;
            let n_lines = fmg_js::max(1.0, fmg_js::min(6.0, ((max_sq * 0.9) / step).floor()));
            let mut k = -n_lines;
            while k <= n_lines {
                if k != 0.0 {
                    let off = k * step;
                    if off.abs() < max_sq * 0.92 {
                        let p = vec![s.rot_pt(off, -max_sq), s.rot_pt(off, max_sq)];
                        s.add_line(ctx, T::Alley, p, profile.alley_width_m, true, true, false);
                        let p = vec![s.rot_pt(-max_sq, off), s.rot_pt(max_sq, off)];
                        s.add_line(ctx, T::Alley, p, profile.alley_width_m, true, true, false);
                    }
                }
                k += 1.0;
            }
        }
    } else if pattern == P::PolycentricCauseway {
        s.add_arc_ring(ctx, inner_ring_r, 20.0, T::Causeway, profile.arterial_width_m, 0.02);
        let hub_count = if is_village { 3 } else if scale_band == SettlementScaleBand::Town { 4 } else { 6 };
        let mut hubs: Vec<Pt> = Vec::with_capacity(hub_count);
        for i in 0..hub_count {
            let a = primary_axis_rad + (i as f64 / hub_count as f64) * PI * 2.0 + rng.range(-0.16, 0.16);
            let d = base_radius_m * rng.range(0.46, 0.72);
            let hp: Pt = [cx + math::cos(a) * d, cy + math::sin(a) * d];
            hubs.push(hp);
            s.add_spoke(ctx, a, inner_ring_r, d, T::Causeway, profile.arterial_width_m, 0.0, true);
        }
        for i in 0..hubs.len() {
            let next = (i + 1) % hubs.len();
            s.add_line(ctx, T::Secondary, vec![hubs[i], hubs[next]], profile.secondary_width_m, true, true, false);
        }
    } else if pattern == P::ShorelineRibbon {
        let shore_angle = match ctx.water_bearing_rad {
            Some(w) => w + PI * 0.5,
            None => primary_axis_rad,
        };
        let span = base_radius_m * 0.80;
        let ux = math::cos(shore_angle);
        let uy = math::sin(shore_angle);
        let nx = -uy;
        let ny = ux;
        s.add_arc_ring(ctx, inner_ring_r, 20.0, T::Arterial, profile.arterial_width_m, 0.02);
        let ribbons = if is_village { 2.0 } else { ring_count + 1.0 };
        let mut r = 0.0;
        while r < ribbons {
            let offset = (r - 0.3) * profile.block_size_m * 0.9;
            let mut pts: Vec<Pt> = Vec::with_capacity(9);
            for si in -4..=4 {
                let sf = si as f64;
                let along = (sf / 4.0) * span * fmg_js::max(0.5, 1.0 - offset.abs() / (base_radius_m * 1.4));
                let arc_bend = math::sin((sf / 4.0) * PI) * 14.0;
                pts.push([cx + ux * along + nx * (offset + arc_bend), cy + uy * along + ny * (offset + arc_bend)]);
            }
            let (tier, w) = if r == 0.0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
            s.add_line(ctx, tier, pts, w, true, true, false);
            r += 1.0;
        }
        let max_off = (ribbons - 1.3) * profile.block_size_m * 0.9;
        let min_off = -0.3 * profile.block_size_m * 0.9;
        for si in -3..=3 {
            let along = (si as f64 / 3.5) * span * 0.72;
            s.add_line(
                ctx,
                if allow_alley { T::Alley } else { T::Secondary },
                vec![
                    [cx + ux * along + nx * min_off, cy + uy * along + ny * min_off],
                    [cx + ux * along + nx * max_off, cy + uy * along + ny * max_off],
                ],
                profile.secondary_width_m,
                true,
                true,
                false,
            );
        }
    } else if pattern == P::SeasonalRingCamp {
        s.add_arc_ring(ctx, inner_ring_r, 20.0, T::Arterial, profile.arterial_width_m, 0.015);
        let rings = if is_village { 1 } else if scale_band == SettlementScaleBand::Town { 2 } else { 3 };
        for r in 1..=rings {
            s.add_arc_ring(ctx, base_radius_m * (0.34 + r as f64 * 0.14), 24.0, T::Secondary, profile.secondary_width_m, 0.015);
        }
        s.add_spoke(ctx, primary_axis_rad, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
        s.add_spoke(ctx, primary_axis_rad + PI, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
    } else if pattern == P::TerracedContour {
        let c_cos = math::cos(contour_angle_rad);
        let c_sin = math::sin(contour_angle_rad);
        let band_cnt: i32 = if is_village { 2 } else if scale_band == SettlementScaleBand::Town { 3 } else { 5 };
        s.add_arc_ring(ctx, inner_ring_r, 20.0, T::Arterial, profile.arterial_width_m, 0.02);
        for b in -band_cnt..=band_cnt {
            let off = b as f64 * profile.block_size_m * 0.9;
            let chord = fmg_js::max(0.0, outer_ring_r * outer_ring_r - off * off).sqrt();
            if chord < 32.0 {
                continue;
            }
            let mut pts: Vec<Pt> = Vec::with_capacity(7);
            for si in -3..=3 {
                let t = si as f64 / 3.0;
                let along = t * chord;
                let curve = math::sin(t * PI * 0.8) * 14.0;
                pts.push([cx + along * c_cos - (off + curve) * c_sin, cy + along * c_sin + (off + curve) * c_cos]);
            }
            let (tier, w) = if b == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
            s.add_line(ctx, tier, pts, w, true, true, false);
        }
        s.add_spoke(ctx, contour_angle_rad + PI * 0.5, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
        s.add_spoke(ctx, contour_angle_rad - PI * 0.5, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
    } else if pattern == P::SubterraneanArterial {
        s.add_arc_ring(ctx, inner_ring_r, 16.0, T::Arterial, profile.arterial_width_m, 0.0);
        let gate_dir = ctx.land_bearings.first().copied().unwrap_or(ctx.uphill_angle_rad + PI);
        s.add_spoke(ctx, gate_dir, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
        let delve_dir = ctx.uphill_angle_rad;
        for ang in [delve_dir, delve_dir + PI * 0.38, delve_dir - PI * 0.38] {
            s.add_line(
                ctx,
                T::Subterranean,
                vec![center, [cx + math::cos(ang) * outer_ring_r, cy + math::sin(ang) * outer_ring_r]],
                profile.arterial_width_m * 0.9,
                false,
                true,
                false,
            );
        }
        s.add_arc_ring(ctx, base_radius_m * 0.45, 8.0, T::Subterranean, profile.secondary_width_m, 0.0);
    } else if pattern == P::ArborealCanopyWeb {
        let spokes = if is_village { 5.0 } else { 8.0 };
        let inner_r = fmg_js::min(85.0, base_radius_m * 0.14);
        s.add_arc_ring(ctx, inner_r, 18.0, T::CanopyWalk, profile.secondary_width_m, 0.04);
        // When paved regional highways enter a Sylvan Canopy city, provide a ground-level arterial
        // ring encircling the core so every gate road & transit hub connects continuously!
        if !ctx.road_gate_entries.is_empty() || ctx.transit_hubs.rail_hub_meters.is_some() || ctx.transit_hubs.teleport_hub_meters.is_some() {
            s.add_arc_ring(ctx, inner_ring_r, 24.0, T::Arterial, profile.arterial_width_m, 0.02);
        }
        let mut i = 0.0;
        while i < spokes {
            let a = primary_axis_rad + (i / spokes) * PI * 2.0;
            s.add_spoke(ctx, a, inner_r, outer_ring_r, T::CanopyWalk, profile.secondary_width_m, 0.10, true);
            i += 1.0;
        }
        let max_loops = fmg_js::min(4.0, ring_count + 1.0);
        let mut r = 1.0;
        while r <= max_loops {
            let rad = fmg_js::min(outer_ring_r, core_span * (0.28 + (r / (max_loops + 0.2)) * 0.72));
            s.add_arc_ring(ctx, rad, 22.0, T::CanopyWalk, profile.secondary_width_m * 0.9, 0.05);
            r += 1.0;
        }
    } else if pattern == P::CragBridgeNetwork {
        // Octagonal Jade-Peak Inner Ring Boulevard so gate avenues & hub connectors never pinch into a center singularity
        s.add_arc_ring(ctx, inner_ring_r, 8.0, T::Arterial, profile.arterial_width_m, 0.0);
        let peaks: usize = if is_village { 4 } else { 7 };
        let mut nodes: Vec<Pt> = Vec::with_capacity(peaks);
        for i in 0..peaks {
            let a = primary_axis_rad + (i as f64 / peaks as f64) * PI * 2.0;
            let d = base_radius_m * (0.42 + (i % 2) as f64 * 0.26);
            let start_pt: Pt = [cx + math::cos(a) * inner_ring_r, cy + math::sin(a) * inner_ring_r];
            let np: Pt = [cx + math::cos(a) * d, cy + math::sin(a) * d];
            nodes.push(np);
            s.add_line(ctx, T::Bridge, vec![start_pt, np], profile.secondary_width_m, false, true, false);
        }
        for i in 0..nodes.len() {
            let next = (i + 1) % nodes.len();
            s.add_line(ctx, T::Bridge, vec![nodes[i], nodes[next]], profile.alley_width_m * 1.3, false, true, false);
        }
    } else if pattern == P::AmphibiousCanalRings {
        s.outer_fracs_2(ctx);
    } else if pattern == P::CellularHiveVoronoi {
        s.add_arc_ring(ctx, inner_ring_r, 6.0, T::Arterial, profile.arterial_width_m, 0.0);
        let spokes = 6.0;
        let mut i = 0.0;
        while i < spokes {
            let a = (i / spokes) * PI * 2.0 + primary_axis_rad;
            s.add_spoke(ctx, a, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
            s.add_spoke(ctx, a + PI / 6.0, inner_ring_r, outer_ring_r * 0.9, T::Subterranean, profile.secondary_width_m, 0.0, true);
            i += 1.0;
        }
        let mut r = 1.0;
        while r <= ring_count {
            s.add_arc_ring(ctx, base_radius_m * (0.34 + (r / (ring_count + 0.35)) * 0.42), 6.0, T::Secondary, profile.secondary_width_m, 0.0);
            r += 1.0;
        }
    } else if pattern == P::PhyllotacticVeinSpiral {
        s.add_arc_ring(ctx, inner_ring_r, 22.0, T::Arterial, profile.arterial_width_m, 0.02);
        let arms: usize = if is_village { 5 } else { 8 };
        for i in 0..arms {
            let base_a = primary_axis_rad + (i as f64 / arms as f64) * PI * 2.0;
            let mut pts: Vec<Pt> = Vec::with_capacity(7);
            for si in 0..=6 {
                let t = si as f64 / 6.0;
                let a = base_a + t * 0.65;
                let r = inner_ring_r + (outer_ring_r - inner_ring_r) * t;
                pts.push([cx + math::cos(a) * r, cy + math::sin(a) * r]);
            }
            let (tier, w) =
                if i % 2 == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
            s.add_line(ctx, tier, pts, w, true, true, false);
        }
        let mut r = 1.0;
        while r <= ring_count {
            s.add_arc_ring(
                ctx,
                base_radius_m * (0.34 + (r / (ring_count + 0.4)) * 0.42),
                24.0,
                T::Secondary,
                profile.secondary_width_m * 0.85,
                0.03,
            );
            r += 1.0;
        }
    } else if pattern == P::GeometricGearLattice {
        s.add_arc_ring(ctx, inner_ring_r, 24.0, T::Arterial, profile.arterial_width_m, 0.0);
        let spokes: usize = 8;
        for i in 0..spokes {
            let a = primary_axis_rad + (i as f64 / spokes as f64) * PI * 2.0;
            let (tier, w) =
                if i % 2 == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
            s.add_spoke(ctx, a, inner_ring_r, outer_ring_r, tier, w, 0.0, true);
        }
        let mut r = 1.0;
        while r <= ring_count {
            let rad = base_radius_m * (0.34 + (r / (ring_count + 0.3)) * 0.42);
            s.add_arc_ring(ctx, rad, 24.0, T::Secondary, profile.secondary_width_m, 0.0);
            s.add_arc_ring(ctx, rad * 0.84, 16.0, T::Subterranean, profile.alley_width_m, 0.0);
            r += 1.0;
        }
    }
    s.add_crossing_part(ctx);
    if ctx.station.is_some() {
        s.cut_line(ctx);
    }
    s.encode_new_raw_lines_part(ctx);
    let streets = std::mem::take(&mut s.streets);
    let raw_lines = std::mem::take(&mut s.raw_lines);
    let gate_points = std::mem::take(&mut s.unique_gates);
    let rail_anchor = s.rail_anchor.take();
    StreetNetworkResult { streets, raw_lines, gate_points, rail_anchor, net: Some(Box::new(s)) }
}
