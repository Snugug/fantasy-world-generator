//! Port of packages/generator/src/city/street-networks/generate-street-network.ts.
//!
//! The TS splits the giant original `generateStreetNetwork` into parts returning their closures and
//! locals; here the whole closure state is one struct, [`StreetNetworkState`], and each part's
//! closures are `impl` methods in that part's mirror file. `ctx` is passed to every method (the state
//! outlives the site context: `connectKeyLandmarks` runs later).

use std::rc::Rc;

use super::raw_street_line::{GatePoint, RailStationAnchor, RawStreetLine, StreetNetworkResult};
use crate::core::{CityStreetSegment, CityStreetTier, Prng, SettlementScaleBand};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;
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

/// Eminent-domain railway right-of-way mask: the rail corridors' segments near the town (each with its
/// box: x0, y0, x1, y1, min x, min y, max x, max y), the box about them all and the corridor's half width.
pub(crate) struct RailRightOfWay {
    pub(crate) segs: Vec<[f64; 8]>,
    pub(crate) b_min_x: f64,
    pub(crate) b_min_y: f64,
    pub(crate) b_max_x: f64,
    pub(crate) b_max_y: f64,
    pub(crate) corridor_half_w: f64,
    pub(crate) corridor_half_w_sq: f64,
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
    pub(crate) rail: RailRightOfWay,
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
    pub(crate) fn sq_ring(&mut self, ctx: &CitySiteContext, rad: f64, tier: CityStreetTier, w: f64) {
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
    // Streets propose river crossings first so urban bridges align with real avenues & grid axes;
    // embankments (for rivers >= 24 m) and any needed twin-bank fallback bridges run after.
    s.emit_street_pattern(ctx, profile, rng);
    s.add_crossing_part(ctx);
    s.ensure_urban_bridges_and_embankments(ctx);
    if ctx.station.is_some() {
        s.cut_line(ctx);
    }
    s.connect_all_bridgeheads_to_streets(ctx);
    s.encode_new_raw_lines_part(ctx);
    let streets = std::mem::take(&mut s.streets);
    let raw_lines = std::mem::take(&mut s.raw_lines);
    let gate_points = std::mem::take(&mut s.unique_gates);
    let rail_anchor = s.rail_anchor.take();
    StreetNetworkResult { streets, raw_lines, gate_points, rail_anchor, net: Some(Box::new(s)) }
}
