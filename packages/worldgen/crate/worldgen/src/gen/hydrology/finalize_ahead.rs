//! Finalizes evolved stems in their fixed order while working ahead in parallel. A stem is
//! finalized against the rivers finalized before it, so the stems of a window are each finalized
//! against the rivers as they stand when the window opens, through a view of the grid that
//! records what it read. The window's stems are then registered in order: a stem whose view read
//! no bucket written by the stems registered before it would have been finalized the same way in
//! its turn, and its result stands; any other is finalized again in its turn. The outcome is that
//! of finalizing one stem at a time, whatever the window size or thread count.

use super::crossing_guard::{register_and_pack_river, PendingOxbows};
use super::finalize_rivers::EvolvedMainStem;
use super::finalize_stem::{ConfluenceHints, FinalizedStem, StemFinalizer};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::{River, RiverChannel, RiverWaterPolygon};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};

/// The most stems finalized ahead at once.
const WINDOW: usize = 24;

/// A stem finalized ahead of its turn (`None` if it has to be dropped), with the grid buckets
/// that was decided on.
type Ahead = (Option<FinalizedStem>, Vec<u64>);

/// The finalized rivers as they build up, stem by stem.
pub(super) struct FinalizedRivers<'a> {
    pub(super) surf: &'a HydroSurface<'a>,
    pub(super) rivers: &'a mut Vec<River>,
    pub(super) hydro_seed: u32,
    pub(super) finalized_grid: &'a mut RiverSpatialGrid,
    pub(super) river_nav_threshold: f64,
    pub(super) conf: ConfluenceHints,
    pub(super) finalized_slot_by_id: FxHashMap<u32, usize>,
    pub(super) delta_apex_by_id: FxHashMap<u32, usize>,
    pub(super) dropped_slots: FxHashSet<usize>,
    pub(super) pending_oxbows: Vec<PendingOxbows>,
}

impl FinalizedRivers<'_> {
    /// Finalizes `evolved` in `order` (parents before tributaries); stem `ei` becomes the river
    /// of slot `pinned_offset + ei`, or a dropped slot.
    pub(super) fn finalize_all(&mut self, evolved: Vec<EvolvedMainStem>, order: &[usize], pinned_offset: usize) {
        let index_by_id: FxHashMap<u32, usize> = evolved.iter().enumerate().map(|(ei, ev)| (ev.id, ei)).collect();
        let mut waiting: Vec<Option<EvolvedMainStem>> = evolved.into_iter().map(Some).collect();
        let mut rest = order;
        while !rest.is_empty() {
            let (window, later) = rest.split_at(window_len(rest, &waiting, &index_by_id));
            rest = later;
            let write_window = self.finalized_grid.begin_write_window();
            let mut ahead = self.finalize_ahead(window, &waiting, pinned_offset).into_iter();
            for &ei in window {
                let ahead_of_turn = ahead.next();
                let Some(ev) = waiting[ei].take() else { continue };
                let r_slot = pinned_offset + ei;
                let id = ev.id;
                let stem = match ahead_of_turn {
                    Some((stem, read)) if self.finalized_grid.none_written_since(&read, write_window) => stem.map(|mut stem| {
                        stem.ev.name = ev.name;
                        stem.ev.excised_oxbows = ev.excised_oxbows;
                        stem
                    }),
                    _ => self.finalizer(self.finalized_grid).finalize_stem(ev, r_slot),
                };
                self.register(id, r_slot, stem);
            }
        }
    }

    /// Each stem of `window` finalized against the rivers as they stand now, in parallel; nothing
    /// for a window of one stem, which is simply finalized in its turn.
    fn finalize_ahead(
        &self,
        window: &[usize],
        waiting: &[Option<EvolvedMainStem>],
        pinned_offset: usize,
    ) -> Vec<Ahead> {
        if window.len() < 2 {
            return Vec::new();
        }
        window
            .par_iter()
            .map(|&ei| {
                let view = self.finalized_grid.reading_view();
                let stem = waiting[ei]
                    .as_ref()
                    .and_then(|ev| self.finalizer(&view).finalize_stem(ev.course_copy(), pinned_offset + ei));
                (stem, view.into_read_buckets())
            })
            .collect()
    }

    /// A finalizer of one stem against the rivers finalized so far, reading their segments
    /// through `grid` (the grid itself or a view of it).
    fn finalizer<'s>(&'s self, grid: &'s RiverSpatialGrid) -> StemFinalizer<'s> {
        StemFinalizer {
            surf: self.surf,
            rivers: self.rivers,
            hydro_seed: self.hydro_seed,
            finalized_grid: grid,
            river_nav_threshold: self.river_nav_threshold,
            conf: &self.conf,
            finalized_slot_by_id: &self.finalized_slot_by_id,
            delta_apex_by_id: &self.delta_apex_by_id,
        }
    }

    /// Registers the finalized stem of river `id` and its channels in the grid and packs it into
    /// `rivers[r_slot]`; a stem that had to be dropped (`None`) only marks its slot.
    fn register(&mut self, id: u32, r_slot: usize, stem: Option<FinalizedStem>) {
        let Some(stem) = stem else {
            self.dropped_slots.insert(r_slot);
            return;
        };
        if let Some(apex) = stem.delta_apex_idx {
            self.delta_apex_by_id.insert(id, apex);
        }
        self.rivers[r_slot] = register_and_pack_river(
            stem.ev,
            r_slot,
            stem.mouth_blends,
            StemWater {
                mouth_opening_span: stem.mouth_opening_span,
                source_opening_span: stem.source_opening_span,
                all_channels: stem.channels,
                all_polys: stem.polys,
            },
            self.finalized_grid,
            &mut self.pending_oxbows,
        );
        self.finalized_slot_by_id.insert(id, r_slot);
    }
}

/// How many of the stems at the head of `rest` to finalize ahead together: up to `WINDOW`,
/// stopping before a stem whose parent is still waiting, since it can only be finalized once
/// that parent is. The first stem is always taken.
fn window_len(rest: &[usize], waiting: &[Option<EvolvedMainStem>], index_by_id: &FxHashMap<u32, usize>) -> usize {
    let parent_waits = |ei: usize| {
        let parent = waiting[ei].as_ref().and_then(|ev| ev.parent_river_id);
        parent.and_then(|pid| index_by_id.get(&pid)).is_some_and(|&pi| waiting[pi].is_some())
    };
    let more = rest.iter().take(WINDOW).skip(1).take_while(|&&ei| !parent_waits(ei)).count();
    1 + more
}

/// A finalized stem's water: the openings at its mouth and source, its channels and its water polygons.
pub(crate) struct StemWater {
    pub(crate) mouth_opening_span: Option<[[f64; 2]; 2]>,
    pub(crate) source_opening_span: Option<[[f64; 2]; 2]>,
    pub(crate) all_channels: Vec<RiverChannel>,
    pub(crate) all_polys: Vec<RiverWaterPolygon>,
}
