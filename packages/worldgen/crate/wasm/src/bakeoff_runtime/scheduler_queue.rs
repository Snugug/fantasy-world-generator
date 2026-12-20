//! Internal lock-protected priority queue, bounded concurrency tracker, and cooperative
//! cancellation state backing `TileScheduler`.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::CompiledSliceTile;
use rustc_hash::{FxHashMap, FxHashSet};

use super::camera::TileKey;
use super::scheduler::ReadyTile;

pub(super) struct PendingEntry {
    pub key: TileKey,
    pub dist_sq: f64,
    pub seq: u64,
    pub enqueued_ms: f64,
}

pub(super) struct ActiveJob {
    pub token: u64,
    pub cancel: Arc<AtomicBool>,
}

pub(super) struct SpawnSpec {
    pub key: TileKey,
    pub token: u64,
    pub enqueued_ms: f64,
    pub cancel: Arc<AtomicBool>,
}

pub(super) struct SchedulerState {
    /// Every key currently in `pending`, `active`, or `ready` (cleared only on pop or cancel).
    pub scheduled: FxHashSet<TileKey>,
    pub pending: Vec<PendingEntry>,
    pub active: FxHashMap<TileKey, ActiveJob>,
    pub ready: VecDeque<ReadyTile>,
    pub active_running: usize,
    pub max_active: usize,
    next_token: u64,
    next_seq: u64,
}

impl SchedulerState {
    pub(super) fn new(max_active: usize) -> Self {
        Self {
            scheduled: FxHashSet::default(),
            pending: Vec::new(),
            active: FxHashMap::default(),
            ready: VecDeque::new(),
            active_running: 0,
            max_active: max_active.max(1),
            next_token: 1,
            next_seq: 1,
        }
    }

    fn pop_highest_priority_pending(&mut self) -> Option<PendingEntry> {
        let mut best_idx: Option<usize> = None;
        for (i, entry) in self.pending.iter().enumerate() {
            let better = match best_idx {
                None => true,
                Some(bi) => {
                    let b = &self.pending[bi];
                    entry.dist_sq < b.dist_sq
                        || (entry.dist_sq == b.dist_sq && entry.seq < b.seq)
                }
            };
            if better {
                best_idx = Some(i);
            }
        }
        best_idx.map(|i| self.pending.swap_remove(i))
    }

    pub(super) fn take_spawn_batch(&mut self) -> Vec<SpawnSpec> {
        let mut batch = Vec::new();
        while self.active_running < self.max_active {
            let Some(entry) = self.pop_highest_priority_pending() else {
                break;
            };
            let token = self.next_token;
            self.next_token = self.next_token.wrapping_add(1).max(1);
            let cancel = Arc::new(AtomicBool::new(false));
            self.active.insert(entry.key, ActiveJob { token, cancel: Arc::clone(&cancel) });
            self.active_running += 1;
            batch.push(SpawnSpec {
                key: entry.key,
                token,
                enqueued_ms: entry.enqueued_ms,
                cancel,
            });
        }
        batch
    }

    pub(super) fn enqueue_one(&mut self, key: TileKey, dist_sq: f64, now: f64) -> bool {
        if self.scheduled.contains(&key) {
            if let Some(p) = self.pending.iter_mut().find(|e| e.key == key) {
                p.dist_sq = dist_sq;
            }
            return false;
        }
        let seq = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1);
        self.scheduled.insert(key);
        self.pending.push(PendingEntry { key, dist_sq, seq, enqueued_ms: now });
        true
    }

    pub(super) fn finish_job(
        &mut self,
        spec: &SpawnSpec,
        compiled: Option<CompiledSliceTile>,
        queue_wait_ms: f64,
        compile_ms: f64,
    ) -> Vec<SpawnSpec> {
        self.active_running = self.active_running.saturating_sub(1);
        let still_active = self.active.get(&spec.key).is_some_and(|j| j.token == spec.token);
        if still_active {
            self.active.remove(&spec.key);
            if let Some(tile) = compiled {
                if !spec.cancel.load(Ordering::Relaxed) {
                    // Key stays in `scheduled` until popped via `pop_ready`/`drain_ready`.
                    self.ready.push_back(ReadyTile {
                        key: spec.key,
                        tile,
                        queue_wait_ms,
                        compile_ms,
                    });
                } else {
                    self.scheduled.remove(&spec.key);
                }
            } else {
                self.scheduled.remove(&spec.key);
            }
        }
        self.take_spawn_batch()
    }

    pub(super) fn cancel_stale(&mut self, keep: &[TileKey]) {
        let keep_set: Option<FxHashSet<TileKey>> =
            if keep.len() > 8 { Some(keep.iter().copied().collect()) } else { None };
        let is_kept = |k: &TileKey| match &keep_set {
            Some(set) => set.contains(k),
            None => keep.contains(k),
        };
        let mut removed = Vec::new();
        self.pending.retain(|e| {
            let ok = is_kept(&e.key);
            if !ok {
                removed.push(e.key);
            }
            ok
        });
        self.active.retain(|k, job| {
            let ok = is_kept(k);
            if !ok {
                job.cancel.store(true, Ordering::Relaxed);
                removed.push(*k);
            }
            ok
        });
        self.ready.retain(|item| {
            let ok = is_kept(&item.key);
            if !ok {
                removed.push(item.key);
            }
            ok
        });
        for k in removed {
            self.scheduled.remove(&k);
        }
    }
}
