//! Reusable rolling rail-graph scratch (`LineGraphs` + `PlanBuiltScratch`) for `Plan::plan_built`.
//!
//! Keeps `PlanarRailGraphState` buffers (for both the rolling per-line squaring graph and the final
//! built graph) plus inline-storage `SlotList`s alive in `RailPlanMemo` across replan rounds so
//! `plan_built` does not allocate ~600k `Vec` slots and 38 `PlanarRailGraphState`s per world.

use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::graph::PlanarRailGraphState;

/// Compact sorted list of line slots touching a cell: inline up to 4 entries (99.9% of cells,
/// zero heap allocation), spilling to a boxed `Vec<u32>` only at dense multi-line hubs.
#[derive(Clone, Default)]
struct SlotList {
    inline: [u32; 4],
    len: u8,
    extra: Option<Box<Vec<u32>>>,
}

impl SlotList {
    #[inline]
    fn is_empty(&self) -> bool {
        self.len == 0 && self.extra.as_ref().is_none_or(|v| v.is_empty())
    }

    #[inline]
    fn len(&self) -> usize {
        match &self.extra {
            Some(v) => v.len(),
            None => self.len as usize,
        }
    }

    #[inline]
    fn as_slice(&self) -> &[u32] {
        match &self.extra {
            Some(v) => v.as_slice(),
            None => &self.inline[..self.len as usize],
        }
    }

    #[inline]
    fn clear(&mut self) {
        self.len = 0;
        if let Some(v) = self.extra.as_mut() {
            v.clear();
        }
    }

    fn insert_sorted(&mut self, slot: u32) {
        if let Some(v) = self.extra.as_mut() {
            let at = v.partition_point(|&x| x < slot);
            v.insert(at, slot);
            return;
        }
        let n = self.len as usize;
        if n < 4 {
            let at = self.inline[..n].partition_point(|&x| x < slot);
            for i in (at..n).rev() {
                self.inline[i + 1] = self.inline[i];
            }
            self.inline[at] = slot;
            self.len = (n + 1) as u8;
        } else {
            let mut v = Vec::with_capacity(8);
            v.extend_from_slice(&self.inline);
            let at = v.partition_point(|&x| x < slot);
            v.insert(at, slot);
            self.len = 0;
            self.extra = Some(Box::new(v));
        }
    }

    fn remove_sorted(&mut self, slot: u32) {
        if let Some(v) = self.extra.as_mut() {
            let at = v.partition_point(|&x| x < slot);
            v.remove(at);
            return;
        }
        let n = self.len as usize;
        let at = self.inline[..n].partition_point(|&x| x < slot);
        for i in at..n - 1 {
            self.inline[i] = self.inline[i + 1];
        }
        self.len = (n - 1) as u8;
    }
}

/// Rolling graph used by `plan_built` to square each line against pinned routes + every other line.
pub(crate) struct LineGraphs<'a> {
    pub(crate) g: PlanarRailGraphState<'a>,
    /// Paths by slot: pinned routes first, then the lines.
    pub(crate) paths: Vec<Vec<u32>>,
    /// The first line's slot.
    pub(crate) first_line: usize,
    /// Slots of the paths on track through each cell, ascending (one entry per path).
    slots_of: Vec<SlotList>,
    /// Cells whose `slots_of` became non-empty during this plan (for O(|track|) sparse reset).
    touched_slots: Vec<u32>,
    c1: Vec<u32>,
    c2: Vec<u32>,
    /// Lines whose path holds each settlement cell (one per line).
    station_lines: FxHashMap<u32, u32>,
    ring_cnt: Vec<u32>,
    /// Laid edges: (paths laying it, its segment).
    edge_cnt: FxHashMap<u64, (u32, u32)>,
    ring_dirty: Vec<u32>,
    ring_flag: Vec<u8>,
    nb_dirty: Vec<u32>,
    nb_flag: Vec<u8>,
    seen: Vec<u32>,
    seen_gen: u32,
    scratch: Vec<u32>,
}

impl<'a> LineGraphs<'a> {
    pub(crate) fn new(g: PlanarRailGraphState<'a>) -> Self {
        let n = g.state.mesh.cell_count as usize;
        LineGraphs {
            g,
            paths: Vec::new(),
            first_line: 0,
            slots_of: vec![SlotList::default(); n],
            touched_slots: Vec::new(),
            c1: vec![0; n],
            c2: vec![0; n],
            station_lines: FxHashMap::default(),
            ring_cnt: vec![0; n],
            edge_cnt: FxHashMap::default(),
            ring_dirty: Vec::new(),
            ring_flag: vec![0; n],
            nb_dirty: Vec::new(),
            nb_flag: vec![0; n],
            seen: vec![0; n],
            seen_gen: 0,
            scratch: Vec::new(),
        }
    }

    pub(crate) fn reset(
        &mut self,
        capital_cells: Rc<FxHashSet<u32>>,
        existing: &[&[u32]],
        lines: &[Vec<u32>],
    ) {
        self.g.reset_for_plan(capital_cells);
        self.paths.clear();
        self.paths.extend(existing.iter().map(|p| p.to_vec()));
        self.first_line = self.paths.len();
        self.paths.extend(lines.iter().cloned());
        for &c in &self.touched_slots {
            self.slots_of[c as usize].clear();
        }
        self.touched_slots.clear();
        self.c1.fill(0);
        self.c2.fill(0);
        self.station_lines.clear();
        self.ring_cnt.fill(0);
        self.edge_cnt.clear();
        for &c in &self.ring_dirty {
            self.ring_flag[c as usize] = 0;
        }
        self.ring_dirty.clear();
        for &c in &self.nb_dirty {
            self.nb_flag[c as usize] = 0;
        }
        self.nb_dirty.clear();
        self.scratch.clear();
    }

    fn next_gen(&mut self) -> u32 {
        self.seen_gen = self.seen_gen.wrapping_add(1);
        if self.seen_gen == 0 {
            self.seen.fill(0);
            self.seen_gen = 1;
        }
        self.seen_gen
    }

    #[inline]
    fn ring_mark(&mut self, c: u32) {
        if self.ring_flag[c as usize] == 0 {
            self.ring_flag[c as usize] = 1;
            self.ring_dirty.push(c);
        }
    }

    /// Cell `c` comes onto track (`on`) or leaves it: the counts round it.
    fn node_turn(&mut self, c: u32, on: bool) {
        let mesh = &self.g.state.mesh;
        self.ring_mark(c);
        for k in mesh.cell_neighbor_offsets[c as usize] as usize..mesh.cell_neighbor_offsets[c as usize + 1] as usize {
            let x = mesh.cell_neighbor_ids[k];
            self.ring_mark(x);
            let before = self.c1[x as usize];
            self.c1[x as usize] = if on { before + 1 } else { before - 1 };
            let now = self.c1[x as usize];
            if (before == 0) != (now == 0) {
                for k2 in mesh.cell_neighbor_offsets[x as usize] as usize..mesh.cell_neighbor_offsets[x as usize + 1] as usize {
                    let y = mesh.cell_neighbor_ids[k2];
                    self.ring_mark(y);
                    if now > 0 {
                        self.c2[y as usize] += 1;
                    } else {
                        self.c2[y as usize] -= 1;
                    }
                }
            }
        }
    }

    /// Slot `slot`'s path goes on track (`on`) or comes off it.
    pub(crate) fn track(&mut self, slot: usize, on: bool) {
        let gen = self.next_gen();
        let path = std::mem::take(&mut self.paths[slot]);
        for &c in &path {
            let cu = c as usize;
            if self.nb_flag[cu] == 0 {
                self.nb_flag[cu] = 1;
                self.nb_dirty.push(c);
            }
            if self.seen[cu] == gen {
                continue;
            }
            self.seen[cu] = gen;
            let slots = &mut self.slots_of[cu];
            let was_empty = slots.is_empty();
            if on {
                slots.insert_sorted(slot as u32);
                if was_empty {
                    self.touched_slots.push(c);
                }
            } else {
                slots.remove_sorted(slot as u32);
            }
            let len = slots.len();
            if (on && len == 1) || (!on && len == 0) {
                self.node_turn(c, on);
            }
        }
        for i in 0..path.len().saturating_sub(1) {
            let (u, v) = (path[i], path[i + 1]);
            if u == v {
                continue;
            }
            let key = edge_key(u, v);
            if on {
                let e = self.edge_cnt.entry(key).or_insert((0, 0));
                e.0 += 1;
                if e.0 == 1 {
                    e.1 = self.g.edge_on(u, v);
                }
            } else {
                let e = self.edge_cnt.get_mut(&key).expect("edge laid");
                e.0 -= 1;
                if e.0 == 0 {
                    let seg = e.1;
                    self.edge_cnt.remove(&key);
                    self.g.edge_off(u, v, seg);
                }
            }
        }
        self.paths[slot] = path;
    }

    /// Line slot `slot`'s stations marked (`on`) or unmarked.
    pub(crate) fn stations(&mut self, slot: usize, on: bool, settlement_cells: &FxHashSet<u32>) {
        let gen = self.next_gen();
        let path = std::mem::take(&mut self.paths[slot]);
        for &c in &path {
            if self.seen[c as usize] == gen || !settlement_cells.contains(&c) {
                continue;
            }
            self.seen[c as usize] = gen;
            let cnt = self.station_lines.entry(c).or_insert(0);
            let flips = if on {
                *cnt += 1;
                *cnt == 1
            } else {
                *cnt -= 1;
                *cnt == 0
            };
            if flips {
                let ring = self.g.ring_of(c);
                for &x in ring.iter() {
                    let r = &mut self.ring_cnt[x as usize];
                    if on {
                        *r += 1;
                    } else {
                        *r -= 1;
                    }
                    let lit = *r > 0;
                    self.g.set_station_ring(x, lit);
                }
            }
        }
        self.paths[slot] = path;
    }

    /// The marks and neighbour lists of the cells touched since the last flush.
    pub(crate) fn flush(&mut self) {
        for i in 0..self.ring_dirty.len() {
            let c = self.ring_dirty[i];
            self.ring_flag[c as usize] = 0;
            let on = !self.slots_of[c as usize].is_empty();
            self.g.set_ring_marks(c, on, self.c1[c as usize], self.c2[c as usize]);
        }
        self.ring_dirty.clear();
        for i in 0..self.nb_dirty.len() {
            let c = self.nb_dirty[i];
            self.nb_flag[c as usize] = 0;
            self.scratch.clear();
            for &slot in self.slots_of[c as usize].as_slice() {
                let p = &self.paths[slot as usize];
                for k in 0..p.len() {
                    if p[k] != c {
                        continue;
                    }
                    if k > 0 && p[k - 1] != c && !self.scratch.contains(&p[k - 1]) {
                        self.scratch.push(p[k - 1]);
                    }
                    if k + 1 < p.len() && p[k + 1] != c && !self.scratch.contains(&p[k + 1]) {
                        self.scratch.push(p[k + 1]);
                    }
                }
            }
            self.g.node_neighbors.replace(c, &self.scratch);
        }
        self.nb_dirty.clear();
    }
}

/// Persisted across replans in `RailPlanMemo` to reuse both `LineGraphs` and `built_graph`.
#[derive(Default)]
pub struct PlanBuiltScratch<'a> {
    pub(crate) rolled: Option<LineGraphs<'a>>,
    pub(crate) built_graph: Option<PlanarRailGraphState<'a>>,
}
