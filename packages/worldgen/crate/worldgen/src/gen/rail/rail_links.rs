//! The plan's stretches of track as links between stations: the network laid so far, kept and
//! grown as chains are laid, with the stretches of a path being tried laid over it.

use std::collections::BTreeMap;
use std::rc::Rc;

use crate::gen::rail::plan_world::{pair_key_of, PlanWorld};

/// Station id → the stations it is joined to and the metres of track to each.
type LinkMap = BTreeMap<u32, Vec<(u32, f64)>>;

/// Station id → the stations it is joined to and the metres of track to each: the network's
/// links, then those of the stretches laid over it (station, other, metres), each in the order
/// it was added.
#[derive(Clone, Debug, Default)]
pub struct RailLinks {
    base: Rc<LinkMap>,
    extra: Vec<(u32, u32, f64)>,
}

impl RailLinks {
    /// The stations `id` is joined to and the metres to each, in the order they were added.
    pub fn of(&self, id: u32) -> impl Iterator<Item = (u32, f64)> + '_ {
        let base = self.base.get(&id).map_or(&[][..], |l| l.as_slice()).iter().copied();
        let extra = self.extra.iter().filter_map(move |&(a, b, m)| {
            if a == id {
                Some((b, m))
            } else if b == id {
                Some((a, m))
            } else {
                None
            }
        });
        base.chain(extra)
    }

    /// How many stretches leave station `id`.
    pub fn count(&self, id: u32) -> usize {
        self.base.get(&id).map_or(0, |l| l.len()) + self.extra.iter().filter(|&&(a, b, _)| a == id || b == id).count()
    }

    /// Whether any stretch leaves station `id`.
    pub fn contains_key(&self, id: &u32) -> bool {
        self.base.contains_key(id) || self.extra.iter().any(|&(a, b, _)| a == *id || b == *id)
    }

    /// Every station a stretch leaves, by id.
    pub fn stations(&self) -> Vec<u32> {
        let mut own: Vec<u32> = self.extra.iter().flat_map(|&(a, b, _)| [a, b]).filter(|id| !self.base.contains_key(id)).collect();
        own.sort_unstable();
        own.dedup();
        let mut out: Vec<u32> = Vec::with_capacity(self.base.len() + own.len());
        let mut own = own.into_iter().peekable();
        for &id in self.base.keys() {
            while let Some(o) = own.next_if(|&o| o < id) {
                out.push(o);
            }
            out.push(id);
        }
        out.extend(own);
        out
    }
}

/// The network's links as last read: made from the first `chains` of `chain_list`, in the
/// `clears`-th network (`clear_chains` starts a new one).
#[derive(Default)]
pub struct KeptLinks {
    clears: u32,
    chains: usize,
    links: Rc<LinkMap>,
}

/// Adds the stretch between `a` and `b` to both.
fn add(links: &mut LinkMap, a: u32, b: u32, m: f64) {
    links.entry(a).or_default().push((b, m));
    links.entry(b).or_default().push((a, m));
}

impl PlanWorld<'_> {
    /// Every stretch laid, plus the stretches of `path` between consecutive stations (without
    /// cloning segments into `Vec<Vec<u32>>`).
    pub fn links_with_path(&self, path: &[u32]) -> RailLinks {
        let mut stretches: Vec<(u32, u32, f64)> = Vec::new();
        let mut prev: Option<usize> = None;
        for (i, &c) in path.iter().enumerate() {
            if self.settlement_cells.contains(&c) {
                if let Some(lo) = prev {
                    let seg = &path[lo..=i];
                    let a = self.settlement_by_cell[&seg[0]];
                    let b = self.settlement_by_cell[&seg[seg.len() - 1]];
                    if a.id != b.id && !self.chain_by_pair.contains_key(&pair_key_of(a.id, b.id)) {
                        stretches.push((a.id, b.id, self.path_meters(seg)));
                    }
                }
                prev = Some(i);
            }
        }
        RailLinks { base: self.network_links(), extra: stretches }
    }

    /// Every stretch laid, plus the stretches `extra` lays over them (those between two stations
    /// with no chain yet).
    pub fn links_with(&self, extra: &[Vec<u32>]) -> RailLinks {
        let mut stretches: Vec<(u32, u32, f64)> = Vec::new();
        for seg in extra {
            let a = self.settlement_by_cell[&seg[0]];
            let b = self.settlement_by_cell[&seg[seg.len() - 1]];
            if a.id != b.id && !self.chain_by_pair.contains_key(&pair_key_of(a.id, b.id)) {
                stretches.push((a.id, b.id, self.path_meters(seg)));
            }
        }
        RailLinks { base: self.network_links(), extra: stretches }
    }

    /// The links of every chain laid, grown from those last read by the chains laid since.
    fn network_links(&self) -> Rc<LinkMap> {
        let mut kept = self.links_kept.borrow_mut();
        if kept.clears != self.chain_clears {
            *kept = KeptLinks { clears: self.chain_clears, ..KeptLinks::default() };
        }
        if kept.chains < self.chain_list.len() {
            let from = kept.chains;
            let links = Rc::make_mut(&mut kept.links);
            for c in &self.chain_list[from..] {
                let meters = c.meters.get().unwrap_or_else(|| {
                    let m = self.path_meters(&c.chain);
                    c.meters.set(Some(m));
                    m
                });
                add(links, c.lo, c.hi, meters);
            }
            kept.chains = self.chain_list.len();
        }
        Rc::clone(&kept.links)
    }
}
