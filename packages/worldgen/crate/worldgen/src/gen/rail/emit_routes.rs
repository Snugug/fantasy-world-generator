//! Each chain laid as drawn track, and its route.

use super::dry_land::edge_key;
use super::emit::{crosses_track, crosses_track_boxed, track_box, Emit};
use super::emit_chains::Chain;
use super::emit_trunks::{OnTrunk, JUNCTION_THROATS_M};
use super::emit_stems::insert_on_track;
use super::lay_layers::JunctionEnds;
use super::lay_rules::ThroatStem;
use super::lay_stretch::{lay_stretch, StretchSpec};
use super::plan_memo::LaidKey;
use crate::core::{Route, RouteMedium, RouteTraffic, Settlement};
use crate::gen::land_routes::scale_traffic;
use crate::jsb::{Float32Array, Uint32Array};
use rustc_hash::FxHashSet;

/// A laid stretch: its points and tunnels.
#[derive(Clone, Debug)]
struct Laid {
    coords: Vec<f32>,
    tunnel_spans: Vec<[i64; 2]>,
    stems: [Option<ThroatStem>; 2],
}

/// A stretch to lay: its stations, the cells of its ends that run on track already laid
/// (`pre`..=`suf` is its own), the trunks it leaves at either end, and its tangents at its stations.
struct StretchEnds<'s> {
    s_u: &'s Settlement,
    s_v: &'s Settlement,
    pre: usize,
    suf: usize,
    head_trunk: Option<usize>,
    tail_trunk: Option<usize>,
    at_u: Option<[f64; 2]>,
    at_v: Option<[f64; 2]>,
}

/// The stations of chain `ch` when it is a stretch to make a route for: two different stations, not
/// all pinned track, and a pair with no route yet (marked as having one now).
pub(super) fn new_stretch<'s>(
    sbc: impl Fn(u32) -> Option<&'s Settlement>,
    pinned_edges: &FxHashSet<u64>,
    emitted: &mut FxHashSet<(i32, i32)>,
    ch: &Chain,
) -> Option<(&'s Settlement, &'s Settlement)> {
    let (s_u, s_v) = (sbc(ch.u)?, sbc(ch.v)?);
    if s_u.id == s_v.id || ch.cells.windows(2).all(|w| pinned_edges.contains(&edge_key(w[0], w[1]))) {
        return None;
    }
    let (id_u, id_v) = (s_u.id as i32, s_v.id as i32);
    emitted.insert((id_u.min(id_v), id_u.max(id_v))).then_some((s_u, s_v))
}

/// How far in from each end `cells` runs on track already laid (`laid(edge key)`): the first and
/// last cells of its own track.
pub(super) fn laid_extent(cells: &[u32], laid: impl Fn(u64) -> bool) -> (usize, usize) {
    let len = cells.len();
    let mut pre = 0;
    while pre + 1 < len && laid(edge_key(cells[pre], cells[pre + 1])) {
        pre += 1;
    }
    let mut suf = len - 1;
    while suf > pre && laid(edge_key(cells[suf - 1], cells[suf])) {
        suf -= 1;
    }
    (pre, suf)
}

/// Gives route `t` the junction point `p` as a point of its own at index `k` (its tunnels and shared
/// runs move with it).
pub(super) fn add_point(t: &mut Route, k: usize, p: [f64; 2]) {
    if k == 0 || k >= t.coordinates.len() / 2 {
        return;
    }
    let mut c: Vec<f32> = t.coordinates.to_vec();
    c.splice(2 * k..2 * k, [p[0] as f32, p[1] as f32]);
    t.coordinates = Float32Array::from(c);
    let up = |x: u32| if x as usize >= k { x + 1 } else { x };
    for s in t.tunnel_spans.iter_mut().chain(t.shared_spans.iter_mut()).flatten() {
        *s = [up(s[0]), up(s[1])];
    }
}

/// A route's points from its parts, the tunnels and the runs shared with other routes among them.
#[derive(Default)]
struct Parts {
    coords: Vec<f32>,
    tunnels: Vec<[u32; 2]>,
    shared: Vec<[u32; 2]>,
}

impl Parts {
    /// Appends part `pts` (its first point dropped after the first part) with its tunnels `tun`.
    fn push(&mut self, pts: &[f32], tun: &[[i64; 2]], shared: bool) {
        let skip: i64 = if !self.coords.is_empty() { 1 } else { 0 };
        let base = (self.coords.len() / 2) as i64 - skip;
        self.coords.extend_from_slice(&pts[(skip * 2) as usize..]);
        for &[a, b] in tun.iter().filter(|&&[a, b]| a >= skip && b >= skip) {
            self.tunnels.push([(base + a) as u32, (base + b) as u32]);
        }
        if shared {
            self.shared.push([base.max(0) as u32, (self.coords.len() / 2 - 1) as u32]);
        }
    }

    /// The trunk's points from the junction on to the station: `tl` read the other way.
    fn push_reversed(&mut self, tl: &OnTrunk) {
        let rev: Vec<f32> = tl.coords.chunks_exact(2).rev().flatten().copied().collect();
        let n1 = (tl.coords.len() / 2) as i64 - 1;
        let tun: Vec<[i64; 2]> = tl.tunnels.iter().map(|&[a, b]| [n1 - b, n1 - a]).collect();
        self.push(&rev, &tun, true);
    }
}

impl Emit<'_, '_> {
    /// Lays each chain as drawn track and makes its route.
    pub fn emit_routes(&mut self) {
        let chains = std::mem::take(&mut self.chains.chains);
        super::emit_routes_par::prelay_independent_chains(self, &chains);
        let mut branch_waves = 0usize;
        for (ci, ch) in chains.iter().enumerate() {
            if branch_waves < 6 && ci > 0 {
                let (pre, suf) = laid_extent(&ch.cells, |k| self.trunks.edge_route.contains_key(&k));
                if ((pre > 0 && pre < ch.cells.len() - 1) || (suf < ch.cells.len() - 1 && suf > pre))
                    && super::emit_routes_par::prelay_ready_branch_wave(self, &chains[ci..])
                {
                    branch_waves += 1;
                }
            }
            self.emit_chain(ch);
        }
        self.chains.chains = chains;
    }

    fn emit_chain(&mut self, ch: &Chain) {
        let args = &self.args;
        let Some((s_u, s_v)) = new_stretch(args.settlement_by_cell, args.pinned_edges, &mut self.trunks.emitted_pairs, ch) else {
            return;
        };
        let len = ch.cells.len();
        // Track already laid by another stretch at either end (running out to a junction, or in from one).
        let (pre, suf) = laid_extent(&ch.cells, |k| self.trunks.edge_route.contains_key(&k));
        let trunk_at = |i: usize| self.trunks.edge_route[&edge_key(ch.cells[i], ch.cells[i + 1])];
        let ends = StretchEnds {
            s_u,
            s_v,
            pre,
            suf,
            head_trunk: (pre > 0 && pre < len - 1).then(|| trunk_at(pre - 1)),
            tail_trunk: (suf < len - 1 && suf > pre).then(|| trunk_at(suf)),
            at_u: self.tangent_at(ch.u, ch.cells[1]),
            at_v: self.tangent_at(ch.v, ch.cells[len - 2]),
        };
        let (mut laid, head, tail) = self.lay_chain(ch, &ends);
        for (end, trunk) in [(&head, ends.head_trunk), (&tail, ends.tail_trunk)] {
            if let (Some(e), Some(t)) = (end, trunk) {
                if let Some(k) = e.insert_at {
                    let c: &[f32] = &self.trunks.out[t].coordinates;
                    let at = |i: usize| [c[2 * i].to_bits(), c[2 * i + 1].to_bits()];
                    let (a, b) = (at(k - 1), at(k));
                    insert_on_track(&mut self.trunks.out, a, b, e.at);
                }
            }
        }
        // Each end that leaves its station by a throat runs out on the track of the lines leaving by it already.
        let mut members = Vec::new();
        for (at_start, station, own) in [(true, ch.u, head.is_none()), (false, ch.v, tail.is_none())] {
            if let Some(stem) = laid.stems[usize::from(!at_start)].filter(|_| own) {
                members.extend(self.share_stem(&mut laid.coords, &mut laid.tunnel_spans, station, stem, at_start).map(|m| (m, at_start)));
            }
        }
        let mut parts = Parts::default();
        if head.is_none() && tail.is_none() {
            parts.coords = laid.coords;
            parts.tunnels = laid.tunnel_spans.into_iter().map(|[a, b]| [a as u32, b as u32]).collect();
        } else {
            let total_coords = head.as_ref().map_or(0, |h| h.coords.len())
                + laid.coords.len()
                + tail.as_ref().map_or(0, |t| t.coords.len());
            parts.coords.reserve(total_coords);
            if let Some(hd) = head.as_ref() {
                parts.push(&hd.coords, &hd.tunnels, true);
            }
            parts.push(&laid.coords, &laid.tunnel_spans, false);
            if let Some(tl) = tail.as_ref() {
                parts.push_reversed(tl);
            }
        }
        self.push_route(ch, s_u, s_v, parts);
        for ((key, part), at_start) in members {
            self.record_stem(key, part, at_start);
        }
    }

    /// The stretch laid on the ground through its cells, free of their centres, leaving each station
    /// along its axis (or, at a junction, along the track it leaves). A branch never crosses the track
    /// it leaves: where its curve away would, it leaves from the next point the track offers. A branch
    /// runs beside the track it leaves at the turnout angle for as long as it stays clear of it, so its
    /// curve away opens broadly instead of hooking off a short throat.
    fn lay_chain(&mut self, ch: &Chain, ends: &StretchEnds) -> (Laid, Option<OnTrunk>, Option<OnTrunk>) {
        let (head_trunk, tail_trunk) = (ends.head_trunk, ends.tail_trunk);
        let head_plan = head_trunk.and_then(|ht| self.prepare_trunk_junction(ht, ends.s_u, ch.cells[ends.pre], ch.cells[ends.pre + 1]));
        let tail_plan = tail_trunk.and_then(|tt| self.prepare_trunk_junction(tt, ends.s_v, ch.cells[ends.suf], ch.cells[ends.suf - 1]));
        let throats: &[f64] = if head_trunk.is_some() || tail_trunk.is_some() { &JUNCTION_THROATS_M } else { &[0.0] };
        let max_choice = head_plan.as_ref().map_or(0, |p| p.len()).max(tail_plan.as_ref().map_or(0, |p| p.len())).min(64);
        let mut first: Option<(Laid, Option<OnTrunk>, Option<OnTrunk>)> = None;
        for &throat_meters in throats {
            let mut choice = 0usize;
            let mut need_uns = false;
            while choice < 64 {
                let h = head_trunk.and_then(|ht| head_plan.as_ref().and_then(|p| self.on_trunk_choice(ht, p, choice)));
                let t = tail_trunk.and_then(|tt| tail_plan.as_ref().and_then(|p| self.on_trunk_choice(tt, p, choice)));
                if choice > 0 && h.is_none() && t.is_none() {
                    break;
                }
                // After choices 0 and 1 both cross, pre-lay the next batch of choices in parallel into memo.laid.
                if choice == 2 && max_choice >= 4 {
                    super::emit_routes_par::prelay_choice_batch(
                        self,
                        ch,
                        (ends.s_u, ends.s_v, ends.pre, ends.suf, ends.head_trunk, ends.tail_trunk, ends.at_u, ends.at_v),
                        (head_plan.as_ref(), tail_plan.as_ref()),
                        throat_meters,
                        2..max_choice.min(8),
                        need_uns,
                    );
                } else if choice > 2 && (choice - 2).is_multiple_of(6) && choice + 1 < max_choice {
                    super::emit_routes_par::prelay_choice_batch(
                        self,
                        ch,
                        (ends.s_u, ends.s_v, ends.pre, ends.suf, ends.head_trunk, ends.tail_trunk, ends.at_u, ends.at_v),
                        (head_plan.as_ref(), tail_plan.as_ref()),
                        throat_meters,
                        choice..(choice + 6).min(max_choice),
                        need_uns,
                    );
                }
                let mut lay = self.lay_with(ch, ends, &h, &t, throat_meters, true);
                if self.crosses_other(&lay.coords, head_trunk, tail_trunk) {
                    need_uns = true;
                    lay = self.lay_with(ch, ends, &h, &t, throat_meters, false);
                }
                let crosses_trunk = |end: &Option<OnTrunk>, trunk: Option<usize>| {
                    end.is_some() && trunk.is_some_and(|i| crosses_track(&lay.coords, &self.trunks.out[i].coordinates))
                };
                let crosses = crosses_trunk(&h, head_trunk)
                    || crosses_trunk(&t, tail_trunk)
                    || ((h.is_some() || t.is_some()) && self.crosses_other(&lay.coords, head_trunk, tail_trunk));
                if !crosses {
                    return (lay, h, t);
                }
                first.get_or_insert((lay, h, t));
                choice += 1;
            }
        }
        first.unwrap()
    }

    /// Whether `coords` crosses any route but the two trunks (each route's box kept until it gains a point).
    fn crosses_other(&self, coords: &[f32], head_trunk: Option<usize>, tail_trunk: Option<usize>) -> bool {
        let a_box = track_box(coords);
        let mut boxes = self.trunks.out_box.borrow_mut();
        self.trunks.out.iter().enumerate().any(|(oi, o)| {
            if Some(oi) == head_trunk || Some(oi) == tail_trunk {
                return false;
            }
            if boxes.len() <= oi {
                boxes.resize(oi + 1, (usize::MAX, [0.0; 4]));
            }
            let n = o.coordinates.len();
            if boxes[oi].0 != n {
                boxes[oi] = (n, track_box(&o.coordinates));
            }
            crosses_track_boxed(coords, &a_box, &o.coordinates, &boxes[oi].1)
        })
    }

    /// Where a stretch starts (or ends) at its station: the station's point, and the way out along its tangent.
    pub(super) fn station_end(&self, station: u32, s: &Settlement, tangent: Option<[f64; 2]>) -> ([f64; 2], Option<[f64; 2]>) {
        let at = self.trunks.station_point.get(&station).copied().unwrap_or([s.lon, s.lat]);
        (at, tangent.map(|d| self.lon_lat_dir_of(station, d)))
    }

    /// The stretch laid (or read back from the memo) between its ends: the junction points where it
    /// leaves a trunk (`h`, `t`), else its stations.
    fn lay_with(&mut self, ch: &Chain, ends: &StretchEnds, h: &Option<OnTrunk>, t: &Option<OnTrunk>, throat_meters: f64, smooth: bool) -> Laid {
        let cells_in: &[u32] = &ch.cells[if h.is_some() { ends.pre } else { 0 }..if t.is_some() { ends.suf + 1 } else { ch.cells.len() }];
        let (start, start_out) = match h {
            Some(h) => (h.at, Some(h.dir)),
            None => self.station_end(ch.u, ends.s_u, ends.at_u),
        };
        let (end, end_out) = match t {
            Some(t) => (t.at, Some(t.dir)),
            None => self.station_end(ch.v, ends.s_v, ends.at_v),
        };
        // The laid line is a function of these alone (and the world), so a later plan reads it back.
        let key = LaidKey::new(cells_in, start, end, start_out, end_out, h.is_some(), t.is_some(), throat_meters, smooth);
        let stretch = match self.args.memo.laid.get(&key) {
            Some(stretch) => stretch,
            None => {
                let junction_ends = JunctionEnds { start: h.is_some(), end: t.is_some(), throat_meters: (throat_meters > 0.0).then_some(throat_meters) };
                let spec = StretchSpec { cells: cells_in, start, end, start_out, end_out, junction_ends, smooth };
                let a = &mut self.args;
                let stretch = lay_stretch(a.state, a.ground, a.laid_ground, a.lay_rules, &spec);
                self.args.memo.laid.entry(key).or_insert(stretch)
            }
        };
        Laid {
            coords: stretch.coords.to_vec(),
            tunnel_spans: stretch.tunnel_spans.iter().map(|s| [s[0] as i64, s[1] as i64]).collect(),
            stems: stretch.stems,
        }
    }

    /// Makes chain `ch`'s route from `parts`, with its traffic on the scale of land routes.
    fn push_route(&mut self, ch: &Chain, s_u: &Settlement, s_v: &Settlement, parts: Parts) {
        let carried = (self.args.chain_traffic)(s_u.id.min(s_v.id), s_u.id.max(s_v.id));
        let busiest = self.args.busiest_tonnes;
        let id = self.trunks.next_id;
        self.trunks.next_id += 1;
        self.trunks.out.push(Route {
            id,
            medium: RouteMedium::Rail,
            surface: None,
            cell_path: Uint32Array::from(ch.cells.clone()),
            coordinates: Float32Array::from(parts.coords),
            tunnel_spans: (!parts.tunnels.is_empty()).then_some(parts.tunnels),
            shared_spans: (!parts.shared.is_empty()).then_some(parts.shared),
            bridge_spans: None,
            ferry_spans: None,
            from_settlement_id: s_u.id as i32,
            to_settlement_id: s_v.id as i32,
            to_rural_site_id: None,
            // Trade and state tonnage on the scale of land routes; the other two are set by the ontology.
            traffic: RouteTraffic {
                trade: scale_traffic(carried.map_or(0.0, |c| c.market) + carried.map_or(0.0, |c| c.goods), busiest),
                administrative: scale_traffic(carried.map_or(0.0, |c| c.state), busiest),
                pilgrimage: 0.25,
                military: 0.65,
            },
            pinned: false,
            length_meters: None,
            surface_before_rail: None,
        });
        let last = self.trunks.out.len() - 1;
        for w in ch.cells.windows(2) {
            self.trunks.edge_route.entry(edge_key(w[0], w[1])).or_insert(last);
        }
    }
}
