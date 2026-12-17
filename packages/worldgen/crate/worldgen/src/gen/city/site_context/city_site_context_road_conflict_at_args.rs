//! Port of packages/generator/src/city/site-context/city-site-context-road-conflict-at-args.ts.
//!
//! `CitySiteContextRoadConflictAtArgs` (the site build so far) and, with it, the locals the parts of
//! `citySiteContextRoadConflictAt` share (`RoadConflictAtState`).

use super::build_city_site_context_args::SiteBuild;
use super::road_conflict_at::SitingRoadSeg;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::StationApproach;
use rustc_hash::FxHashMap;
use std::cell::{Cell, OnceCell};

pub(crate) struct RoadConflictAtState<'s, 'a> {
    pub b: &'s SiteBuild<'a>,
    // layout-at.ts
    pub approaches: Vec<StationApproach>,
    /// Where each approach's line lies well out from the station (None: known by its bearing only).
    pub approach_outer: Vec<Option<Pt>>,
    /// `railRouteEnds` (only looked up).
    pub rail_route_ends: FxHashMap<u32, [u32; 2]>,
    pub plaza_keep_r: f64,
    /// `quayTargets` (`depotTargetsAtQuays`' memo).
    pub quay_targets: OnceCell<Vec<Pt>>,
    pub hub0: Pt,
    // road-conflict-at-2.ts
    pub outline: Vec<f64>,
    /// `sampleBoxes.get(outline)`.
    pub outline_box: [f64; 4],
    pub last_wet: Cell<usize>,
    pub siting_road_segs: Vec<SitingRoadSeg>,
    pub rux2: f64,
    pub ruy2: f64,
    pub offsets: Vec<[f64; 3]>,
    /// A site is clear only if every line into it has a way round on to it (`approaches_reachable`).
    pub need_reachable_approaches: bool,
}
