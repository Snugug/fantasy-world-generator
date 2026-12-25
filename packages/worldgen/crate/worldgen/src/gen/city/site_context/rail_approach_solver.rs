//! Single-source-of-truth city rail approach solver: produces both `CityTransitRailApproaches`
//! (for TS tile rendering) and `deflected_rail_corridors` (for Rust city clearance) from the exact
//! same dry-routed, minimum-curve-radius-respecting approach curves.

use super::site_build::SiteBuild;
use super::rail_approach_curve::ApproachObstacles;
use super::rail_approach_direct::shore_splice_s;
use super::rail_approach_helpers::{corridor_bank_info, cum_arc, route_local_from_station, sample_at_arc};
use super::rail_approach_junctions::{
    finalize_merged_approach, solve_converging_approach, JunctionMergeChoice, MergeSearch, EnteringRoute,
};
use crate::core::{CityRailApproach, CityTransitRailApproaches, RailThroatEnd, RailThroatEnds};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::station_calls::end_of;
use crate::gen::city::station_layout::{StationEnd, StationLayout};
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use rustc_hash::FxHashMap;

pub(crate) const THROAT_LEAD_M: f64 = 40.0;

/// A station's approaches as solved, with where the one solved is spliced into its route (`s`
/// metres out) and the route segment it is spliced on.
pub(super) type Spliced = (CityRailApproach, f64, usize);

/// Where a station's approaches are solved for: its layout, its hub, and the radius around the
/// city within which its lines are deflected.
#[derive(Clone, Copy)]
pub(crate) struct ApproachSite<'l> {
    pub lay: &'l StationLayout,
    pub hub: Pt,
    pub deflect_r: f64,
}

/// The approaches solved at a site: what the tiles draw, and the corridors the city keeps clear.
pub(crate) type SolvedApproaches = (CityTransitRailApproaches, Vec<Vec<Pt>>);

/// The radius around the city within which lines into a station at `hub` are deflected.
pub(crate) fn rail_deflect_radius(base_radius_m: f64, hub: Pt) -> f64 {
    f64::min(9_200.0, f64::max(base_radius_m * 1.25, crate::math::len2(hub[0], hub[1]) * 2.45))
}

fn stitch_deflected(raw_pts: &[Pt], sp_seg: usize, app_pts: &[Pt]) -> Vec<Pt> {
    let mut full = raw_pts[sp_seg + 1..].to_vec();
    full.reverse();
    if let (Some(&last), Some(&first)) = (full.last(), app_pts.first()) {
        if crate::math::len2(last[0] - first[0], last[1] - first[1]) < 0.5 {
            full.pop();
        }
    }
    full.extend_from_slice(app_pts);
    full
}

/// A rail route into the station, in local metres from its station end outward.
pub(super) struct RawEntry {
    pub route_id: u32,
    pub end: RailThroatEnd,
    pub pts: Vec<Pt>,
    pub cum: Vec<f64>,
    pub total_route_m: f64,
}

/// Where an entry meets the station: the throat end it leaves by (`ex` outward along the axis),
/// the throat point and the lead beyond it, how far out it may be spliced, and its banks.
pub(super) struct Frame {
    pub ex: Pt,
    pub throat_len: f64,
    pub throat_pt: Pt,
    pub lead_pt: Pt,
    pub max_s: f64,
    pub sb_comp: Option<u16>,
    pub min_dry_s: Option<f64>,
    pub min_r_hub: f64,
    /// Where the line last stands on land before it runs out over sea or lake, if it does so
    /// within `max_s`: the abutment its bridge leaves from.
    pub shore_s: Option<f64>,
}

/// Solves authoritative dry minimum-radius rail approach curves for every rail corridor entering
/// the station the city has sited.
pub(crate) fn solve_city_rail_approaches(b: &SiteBuild<'_>) -> Option<SolvedApproaches> {
    let site = ApproachSite { lay: b.station_layout.as_ref()?, hub: b.rail_hub_meters?, deflect_r: b.rail_deflect_radius_m };
    solve_rail_approaches_at(b, site)
}

/// Solves the approaches into a station laid out at `site`.
pub(crate) fn solve_rail_approaches_at(b: &SiteBuild<'_>, site: ApproachSite<'_>) -> Option<SolvedApproaches> {
    let ends = site.lay.throat_ends_m;
    if ends.a <= 0.0 && ends.b <= 0.0 {
        return None;
    }
    let entries = raw_entries(b, site);
    if entries.is_empty() {
        return None;
    }
    let dry_idx = get_rendered_dry_land_index(b.state);
    let mut s = Solver::new(b, site, &dry_idx, entries);
    for idx in 0..s.entries.len() {
        s.solve_entry(idx);
    }
    Some(s.finish())
}

/// Each rail route into the station once, with the throat end it arrives at.
pub(super) fn raw_entries(b: &SiteBuild<'_>, site: ApproachSite<'_>) -> Vec<RawEntry> {
    let (lay, hub) = (site.lay, site.hub);
    let min_keep_m = lay.throat_ends_m.a.max(lay.throat_ends_m.b) + 2_400.0;
    let mut entries: Vec<RawEntry> = Vec::new();
    for corr in &b.rail_corridors {
        if entries.iter().any(|e| e.route_id == corr.route_id) {
            continue;
        }
        let Some((pts, total_route_m)) = route_local_from_station(b, corr.route_id, min_keep_m) else {
            continue;
        };
        if pts.len() < 2 {
            continue;
        }
        let st_end = lay.route_ends.get(&corr.route_id).copied().unwrap_or_else(|| {
            let far = pts.last().copied().unwrap_or([0.0, 0.0]);
            let bearing = (far[1] - hub[1]).atan2(far[0] - hub[0]);
            if lay.terminus { StationEnd::A } else { end_of(bearing, lay.axis_rad) }
        });
        let end = match st_end {
            StationEnd::A => RailThroatEnd::A,
            StationEnd::B => RailThroatEnd::B,
        };
        let cum = cum_arc(&pts);
        entries.push(RawEntry { route_id: corr.route_id, end, pts, cum, total_route_m });
    }
    entries
}

/// For each entry, the earlier entry it shares its station-side stem with (an earlier route in
/// `state.routes` is the trunk) and the last raw index they share.
fn shared_stems(entries: &[RawEntry]) -> Vec<Option<(usize, usize)>> {
    let mut shared_with: Vec<Option<(usize, usize)>> = vec![None; entries.len()];
    for i in 1..entries.len() {
        let mut best: Option<(usize, usize)> = None;
        for j in 0..i {
            let (pi, pj) = (&entries[i].pts, &entries[j].pts);
            let max_k = pi.len().min(pj.len());
            let mut k = 0usize;
            while k < max_k && crate::math::len2(pi[k][0] - pj[k][0], pi[k][1] - pj[k][1]) < 2.0 {
                k += 1;
            }
            if k >= 2 && best.is_none_or(|(_, bk)| k - 1 > bk) {
                best = Some((j, k - 1));
            }
        }
        shared_with[i] = best;
    }
    shared_with
}

/// The approaches into one station as they are solved, entry by entry.
pub(super) struct Solver<'s, 'a> {
    pub b: &'s SiteBuild<'a>,
    pub site: ApproachSite<'s>,
    dry_idx: &'s RenderedDryLandIndex,
    pub check_plaza: bool,
    plaza_r: f64,
    pub entries: Vec<RawEntry>,
    pub shared_with: Vec<Option<(usize, usize)>>,
    solved: FxHashMap<usize, (CityRailApproach, f64)>,
    deflected: Vec<Vec<Pt>>,
}

impl<'s, 'a> Solver<'s, 'a> {
    pub(super) fn new(b: &'s SiteBuild<'a>, site: ApproachSite<'s>, dry_idx: &'s RenderedDryLandIndex, entries: Vec<RawEntry>) -> Self {
        let plaza_r = super::rail_approach_curve::plaza_reach_m(b.base_radius_m) + 6.0;
        let hub = site.hub;
        let check_plaza = crate::math::len2(hub[0] - b.q.center[0], hub[1] - b.q.center[1]) > plaza_r + 12.0;
        let shared_with = shared_stems(&entries);
        let n = entries.len();
        Solver {
            b,
            site,
            dry_idx,
            check_plaza,
            plaza_r,
            entries,
            shared_with,
            solved: FxHashMap::default(),
            deflected: Vec::with_capacity(n),
        }
    }

    /// What an approach must keep off; a river is in the way only for an approach on one bank.
    pub(super) fn obs(&self, same_bank_river: bool) -> ApproachObstacles<'s> {
        let b = self.b;
        ApproachObstacles {
            q: &b.q,
            dry_idx: self.dry_idx,
            origin_lon: b.settlement.lon,
            origin_lat: b.settlement.lat,
            m_per_deg_lon: b.m_per_deg_lon,
            m_per_deg_lat: b.m_per_deg_lat,
            clip_bound_m: b.clip_bound_m,
            base_radius_m: b.base_radius_m,
            center: b.q.center,
            plaza_r: self.plaza_r,
            check_plaza: self.check_plaza,
            harbor: b.harbor_waterfront.as_ref(),
            quay_pad: 22.0,
            same_bank_river,
        }
    }

    pub(super) fn frame(&self, ent: &RawEntry) -> Frame {
        let (lay, hub, b) = (self.site.lay, self.site.hub, self.b);
        let (la, lb) = (lay.throat_ends_m.a, lay.throat_ends_m.b);
        let (ax_a, ax_b): (Pt, Pt) = ([-lay.u[0], -lay.u[1]], [lay.u[0], lay.u[1]]);
        let (ex, throat_len) = match ent.end {
            RailThroatEnd::A if la > 0.0 => (ax_a, la),
            RailThroatEnd::B if lb > 0.0 => (ax_b, lb),
            _ => if la > 0.0 { (ax_a, la) } else { (ax_b, lb) },
        };
        let throat_pt = [hub[0] + ex[0] * throat_len, hub[1] + ex[1] * throat_len];
        let lead_pt = [hub[0] + ex[0] * (throat_len + THROAT_LEAD_M), hub[1] + ex[1] * (throat_len + THROAT_LEAD_M)];
        let max_s = (ent.total_route_m * 0.44)
            .min(*ent.cum.last().unwrap_or(&0.0))
            .min((b.clip_bound_m + 1_400.0).max(throat_len + THROAT_LEAD_M + 2_000.0));
        let (sb_comp, min_dry_s) =
            corridor_bank_info(&self.obs(false), &ent.pts, &ent.cum, hub, throat_pt, self.site.deflect_r.max(b.base_radius_m));
        let hub_shift = crate::math::len2(hub[0] - ent.pts[0][0], hub[1] - ent.pts[0][1]);
        let min_r_hub = (throat_len + THROAT_LEAD_M + 460.0).max(hub_shift * 1.65).max(b.base_radius_m * 0.85);
        let shore_s = shore_splice_s(&self.obs(false), ent, max_s);
        Frame { ex, throat_len, throat_pt, lead_pt, max_s, sb_comp, min_dry_s, min_r_hub, shore_s }
    }

    /// Solves entry `idx`: onto the line it shares a stem with, else onto an earlier line at the
    /// same station end, else on its own.
    fn solve_entry(&mut self, idx: usize) {
        let f = self.frame(&self.entries[idx]);
        let merged = match self.shared_with[idx] {
            Some((trunk_i, j_raw_idx)) => self.onto_shared_stem(idx, trunk_i, j_raw_idx, &f),
            None => self.onto_same_end_trunk(idx, &f),
        };
        let (app, sp_s, sp_seg) = match merged {
            Some(m) => m,
            None => self.direct(idx, &f),
        };
        self.deflected.push(stitch_deflected(&self.entries[idx].pts, sp_seg, &app.pts));
        self.solved.insert(idx, (app, sp_s));
    }

    /// Entry `idx` shares its station-side stem with `trunk_i` up to raw index `j_raw_idx`: takes the
    /// trunk's approach if it splices beyond the shared stem, else converges onto it.
    fn onto_shared_stem(&self, idx: usize, trunk_i: usize, j_raw_idx: usize, f: &Frame) -> Option<Spliced> {
        let (trunk_app, trunk_splice_s) = self.solved.get(&trunk_i)?;
        let trunk_splice_s = *trunk_splice_s;
        let ent = &self.entries[idx];
        let j_arc = ent.cum[j_raw_idx];
        if j_arc >= trunk_splice_s - 5.0 && f.min_dry_s.is_none_or(|ds| trunk_splice_s + 5.0 >= ds) {
            let mut app = trunk_app.clone();
            app.route_id = ent.route_id;
            let (_, _, seg) = sample_at_arc(&ent.pts, &ent.cum, trunk_splice_s);
            return Some((app, trunk_splice_s, seg));
        }
        let base_frac = (1.0 - (j_arc / trunk_splice_s.max(1.0))).clamp(0.08, 0.82);
        let base_b_s = (j_arc + 460.0).max(f.min_r_hub).max(f.min_dry_s.unwrap_or(0.0)).min(f.max_s);
        let fracs = [base_frac, (base_frac * 0.52).max(0.06), (base_frac * 1.25).min(0.88)];
        let best = solve_converging_approach(
            &self.b.q, &|sb| self.obs(sb),
            EnteringRoute { ent_pts: &ent.pts, ent_cum: &ent.cum, raw_start_idx: j_raw_idx }, trunk_app,
            MergeSearch { fracs: &fracs, base_b_s, min_b_s: j_arc + 220.0, max_s: f.max_s }, f.sb_comp, f.min_dry_s,
        )
        .filter(JunctionMergeChoice::is_clean_merge)?;
        Some(finalize_merged_approach(ent.route_id, ent.end, ent.pts[j_raw_idx], trunk_app, best))
    }

    /// Secondary route entering the same station end: try merging tangentially onto the primary
    /// trunk approach outside the throat so only one double-track line enters `throat_pt`.
    fn onto_same_end_trunk(&self, idx: usize, f: &Frame) -> Option<Spliced> {
        let ent = &self.entries[idx];
        let trunk_i = (0..idx).find(|&pi| {
            self.entries[pi].end == ent.end && self.solved.get(&pi).is_some_and(|(a, _)| a.junction_idx.is_none())
        })?;
        let (trunk_app, _) = &self.solved[&trunk_i];
        let base_b_s = (f.min_r_hub + 220.0).max(f.min_dry_s.unwrap_or(0.0)).min(f.max_s);
        let best = solve_converging_approach(
            &self.b.q, &|sb| self.obs(sb), EnteringRoute { ent_pts: &ent.pts, ent_cum: &ent.cum, raw_start_idx: 0 },
            trunk_app, MergeSearch { fracs: &[0.55, 0.35, 0.75], base_b_s, min_b_s: 260.0, max_s: f.max_s },
            f.sb_comp, f.min_dry_s,
        )
        .filter(JunctionMergeChoice::is_clean_merge)?;
        Some(finalize_merged_approach(ent.route_id, ent.end, ent.pts[0], trunk_app, best))
    }

    fn finish(mut self) -> SolvedApproaches {
        let ends = self.site.lay.throat_ends_m;
        let approaches: Vec<CityRailApproach> = (0..self.entries.len()).filter_map(|i| self.solved.remove(&i).map(|(app, _)| app)).collect();
        (CityTransitRailApproaches { throat_ends_m: RailThroatEnds { a: ends.a, b: ends.b }, approaches }, self.deflected)
    }
}
