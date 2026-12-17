//! The search over sites near the first one for a station clear of the city's roads: tiered by
//! how clear of roads a site is, then by whether the plan's goods depot and turntable fit there.

use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use super::road_conflict_at_2::FoundSite;
use crate::gen::city::station_layout::StationLayout;

/// A candidate of the search: the first layout, or `laid[i]`.
#[derive(Clone, Copy, PartialEq)]
enum Site {
    First,
    At(usize),
}

/// Whether the search goes on to the next offset or stops.
enum Step {
    Next,
    Stop,
}

/// Sites tried after a clear site has been found that is not clear of every road.
const MAX_ROAD_TRIES: usize = 4;
/// Sites tried with no clear site found yet.
const MAX_UNCLEAR_TRIES: usize = 64;

/// What the search has found so far.
pub(super) struct SiteSearch<'s, 'f, 'a, 'b> {
    st: &'s RoadConflictAtState<'a, 'b>,
    first: &'f StationLayout,
    laid: Vec<StationLayout>,
    /// Clear, complete and clear of every incoming route.
    tier0: Option<Site>,
    /// Clear, complete and clear of paved roads (a trail may yield).
    tier1: Option<Site>,
    /// Clear and complete.
    tier2: Option<Site>,
    /// Clear, but its plan's goods depot, turntable or exchange sidings fell back.
    fallback: Option<Site>,
    tries: usize,
    depot_tries: usize,
    road_tries: usize,
    max_road_shift_m: f64,
    max_hub_core_r: f64,
}

/// No goods depot, turntable or exchange sidings fell back at this site.
fn site_complete(lay: &StationLayout) -> bool {
    lay.goods_fallback.is_none() && lay.turntable_fallback.is_none() && lay.exchange_fallback.is_none()
}

/// Counts one more try on `n` and stops once it reaches `max`.
fn counted(n: &mut usize, max: usize) -> Step {
    *n += 1;
    if *n >= max {
        Step::Stop
    } else {
        Step::Next
    }
}

impl<'s, 'f, 'a, 'b> SiteSearch<'s, 'f, 'a, 'b> {
    pub(super) fn new(st: &'s RoadConflictAtState<'a, 'b>, first: &'f StationLayout, max_hub_core_r: f64) -> Self {
        SiteSearch {
            st,
            first,
            laid: Vec::new(),
            tier0: None,
            tier1: None,
            tier2: None,
            fallback: None,
            tries: 0,
            depot_tries: 0,
            road_tries: 0,
            max_road_shift_m: f64::max(260.0, st.b.base_radius_m * 0.65),
            max_hub_core_r,
        }
    }

    /// Tries the offsets nearest first and returns the best site found.
    pub(super) fn run(mut self) -> Option<FoundSite> {
        let st = self.st;
        for &[along, across_m, dist] in &st.offsets {
            let ox = st.rux2 * along - st.ruy2 * across_m;
            let oy = st.ruy2 * along + st.rux2 * across_m;
            match self.screen(ox, oy, dist) {
                Some(Step::Next) => continue,
                Some(Step::Stop) => break,
                None => {}
            }
            let site = if along == 0.0 && across_m == 0.0 {
                Site::First
            } else {
                self.laid.push(st.layout_at([st.hub0[0] + ox, st.hub0[1] + oy], false));
                Site::At(self.laid.len() - 1)
            };
            if let Step::Stop = self.consider(site) {
                break;
            }
        }
        let chosen = self.tier0.or(self.tier1).or(self.tier2).or(self.fallback)?;
        Some(match chosen {
            Site::First => FoundSite::First,
            Site::At(i) => FoundSite::At(self.laid.swap_remove(i)),
        })
    }

    fn at(&self, s: Site) -> &StationLayout {
        match s {
            Site::First => self.first,
            Site::At(i) => &self.laid[i],
        }
    }

    /// A clear, complete site has been found, so the search now only looks for one clearer of roads.
    fn road_phase(&self) -> bool {
        self.tier1.is_some() || self.tier2.is_some()
    }

    /// Rules out the offset `(ox, oy)` (`dist` its weighted length) before laying a station there:
    /// too far from the centre, on the plaza or in water, or (once a clear site is found) too far
    /// off or no clearer of roads.
    fn screen(&self, ox: f64, oy: f64, dist: f64) -> Option<Step> {
        let st = self.st;
        let c = st.b.q.center;
        if crate::math::len2(st.hub0[0] + ox - c[0], st.hub0[1] + oy - c[1]) > self.max_hub_core_r {
            return Some(Step::Next);
        }
        if st.plaza_hit(self.first, ox, oy) || st.wet_at(ox, oy, &st.outline, st.outline_box) {
            return Some(Step::Next);
        }
        if !self.road_phase() {
            return None;
        }
        if dist > self.max_road_shift_m || self.road_tries >= MAX_ROAD_TRIES {
            return Some(Step::Stop);
        }
        st.road_conflict_at(self.first, ox, oy, self.tier1.is_some()).then_some(Step::Next)
    }

    /// Weighs the station laid out at `site`.
    fn consider(&mut self, site: Site) -> Step {
        if self.st.fully_clear(self.at(site)) {
            return self.clear_site(site);
        }
        if self.road_phase() {
            counted(&mut self.road_tries, MAX_ROAD_TRIES)
        } else if let Some(fs) = self.fallback {
            let max = self.max_fallback_tries(fs);
            counted(&mut self.depot_tries, max)
        } else {
            counted(&mut self.tries, MAX_UNCLEAR_TRIES)
        }
    }

    /// Weighs a site that is fully clear: ranked by roads if complete, else kept as a fallback.
    fn clear_site(&mut self, site: Site) -> Step {
        let (st, lay) = (self.st, self.at(site));
        if site_complete(lay) {
            let clear_paved = !st.road_conflict_at(lay, 0.0, 0.0, false);
            let clear_all = clear_paved && !st.road_conflict_at(lay, 0.0, 0.0, true);
            if clear_all {
                self.tier0 = Some(site);
                return Step::Stop;
            }
            if clear_paved && self.tier1.is_none() {
                self.tier1 = Some(site);
            }
            if self.tier2.is_none() {
                self.tier2 = Some(site);
            }
            self.road_tries += 1;
            return Step::Next;
        }
        if self.road_phase() {
            return counted(&mut self.road_tries, MAX_ROAD_TRIES);
        }
        if self.fallback.is_none_or(|fs| self.better_fallback(site, fs)) {
            self.fallback = Some(site);
        }
        let max = self.max_fallback_tries(self.fallback.unwrap());
        counted(&mut self.depot_tries, max)
    }

    /// `site` lays the turntable where the kept fallback `fs` did not, or is clear of trails where
    /// `fs` is not with the same turntable outcome.
    fn better_fallback(&self, site: Site, fs: Site) -> bool {
        let (st, lay, fb) = (self.st, self.at(site), self.at(fs));
        (lay.turntable_fallback.is_none() && fb.turntable_fallback.is_some())
            || (!st.road_conflict_at(lay, 0.0, 0.0, true)
                && st.road_conflict_at(fb, 0.0, 0.0, true)
                && lay.turntable_fallback == fb.turntable_fallback)
    }

    /// More sites are tried for a fallback that lost its turntable than for one that lost only its depot.
    fn max_fallback_tries(&self, fs: Site) -> usize {
        if self.at(fs).turntable_fallback.is_some() {
            16
        } else {
            6
        }
    }
}
