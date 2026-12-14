//! Port of packages/generator/src/rail/emit-routes.ts.

use super::dry_land::edge_key;
use super::emit::{crosses_track, Emit};
use super::emit_trunks::{OnTrunk, JUNCTION_THROATS_M};
use super::lay_layers::JunctionEnds;
use super::lay_stretch::lay_stretch;
use crate::core::{Route, RouteMedium, RouteTraffic};
use crate::gen::land_routes::scale_traffic;
use fmg_js::jsb::{Float32Array, Uint32Array};
use fmg_js::num::number_to_string;

/// A laid stretch as this part reads it (copied out of the memo's `LaidStretch`).
#[derive(Clone, Debug)]
struct Laid {
    coords: Vec<f32>,
    tunnel_spans: Vec<[i64; 2]>,
}

/// `addPoint(t, k, p)`: gives route `t` the junction point `p` as a point of its own at index `k`
/// (its tunnels and shared runs move with it).
fn add_point(t: &mut Route, k: i64, p: [f64; 2]) {
    if k <= 0 || k >= (t.coordinates.len() / 2) as i64 {
        return;
    }
    let k = k as usize;
    let mut c: Vec<f32> = Vec::with_capacity(t.coordinates.len() + 2);
    c.extend_from_slice(&t.coordinates[..2 * k]);
    c.push(p[0] as f32);
    c.push(p[1] as f32);
    c.extend_from_slice(&t.coordinates[2 * k..]);
    t.coordinates = Float32Array::from(c);
    let up = |x: u32| -> u32 {
        if x as usize >= k {
            x + 1
        } else {
            x
        }
    };
    if let Some(spans) = t.tunnel_spans.as_mut() {
        for s in spans.iter_mut() {
            *s = [up(s[0]), up(s[1])];
        }
    }
    if let Some(spans) = t.shared_spans.as_mut() {
        for s in spans.iter_mut() {
            *s = [up(s[0]), up(s[1])];
        }
    }
}

/// `layWith`'s memo key: the laid line is a function of these alone (and the world).
fn lay_key(
    cells_in: &[u32],
    start: [f64; 2],
    end: [f64; 2],
    start_out: Option<[f64; 2]>,
    end_out: Option<[f64; 2]>,
    h: bool,
    t: bool,
    throat_meters: f64,
    smooth: bool,
) -> String {
    let mut key = String::with_capacity(cells_in.len() * 6 + 96);
    for (i, c) in cells_in.iter().enumerate() {
        if i > 0 {
            key.push(',');
        }
        key.push_str(&c.to_string());
    }
    let pair = |p: [f64; 2]| format!("{},{}", number_to_string(p[0]), number_to_string(p[1]));
    key.push('|');
    key.push_str(&pair(start));
    key.push('|');
    key.push_str(&pair(end));
    key.push('|');
    if let Some(d) = start_out {
        key.push_str(&pair(d));
    }
    key.push('|');
    if let Some(d) = end_out {
        key.push_str(&pair(d));
    }
    key.push('|');
    key.push(if h { '1' } else { '0' });
    key.push(if t { '1' } else { '0' });
    key.push('|');
    key.push_str(&number_to_string(throat_meters));
    key.push('|');
    key.push(if smooth { '1' } else { '0' });
    key
}

impl Emit<'_, '_> {
    /// `emitRoutes(args, chainsPart, trunksPart)`: lays each chain as drawn track and makes its route.
    pub fn emit_routes(&mut self) {
        let sbc = self.args.settlement_by_cell;
        let chains = std::mem::take(&mut self.chains.chains);
        for ch in &chains {
            let (Some(s_u), Some(s_v)) = (sbc(ch.u), sbc(ch.v)) else { continue };
            if s_u.id == s_v.id {
                continue;
            }
            let len = ch.cells.len();
            let mut all_pinned = true;
            for i in 0..len - 1 {
                if !self.args.pinned_edges.contains(&edge_key(ch.cells[i], ch.cells[i + 1])) {
                    all_pinned = false;
                    break;
                }
            }
            if all_pinned {
                continue;
            }
            let (id_u, id_v) = (s_u.id as i32, s_v.id as i32);
            let key = (id_u.min(id_v), id_u.max(id_v));
            if self.trunks.emitted_pairs.contains(&key) {
                continue;
            }
            self.trunks.emitted_pairs.insert(key);
            let first_u = ch.cells[1];
            let first_v = ch.cells[len - 2];
            let at_u = self.tangent_at(ch.u, first_u);
            let at_v = self.tangent_at(ch.v, first_v);
            // Track already laid by another stretch at either end (running out to a junction, or in from one).
            let laid_edge = |emit: &Self, i: usize| -> i64 {
                emit.trunks.edge_route.get(&edge_key(ch.cells[i], ch.cells[i + 1])).map_or(-1, |&x| x as i64)
            };
            let mut pre = 0;
            while pre + 1 < len && laid_edge(self, pre) >= 0 {
                pre += 1;
            }
            let mut suf = len - 1;
            while suf > pre && laid_edge(self, suf - 1) >= 0 {
                suf -= 1;
            }
            let head_trunk: Option<usize> =
                if pre > 0 && pre < len - 1 { Some(laid_edge(self, pre - 1) as usize) } else { None };
            let tail_trunk: Option<usize> = if suf < len - 1 && suf > pre { Some(laid_edge(self, suf) as usize) } else { None };
            let mut head: Option<OnTrunk> = None;
            let mut tail: Option<OnTrunk> = None;
            let mut laid: Option<Laid> = None;
            // The line is laid on the ground through the stretch's cells, free of their centres, leaving each
            // station along its axis (or, at a junction, along the track it leaves). A branch never crosses
            // the track it leaves: where its curve away would, it leaves from the next point the track offers.
            // A branch runs beside the track it leaves at the turnout angle for as long as it stays clear of
            // it, so its curve away opens broadly instead of hooking off a short throat.
            let mut found = false;
            let throats: &[f64] = if head_trunk.is_some() || tail_trunk.is_some() { &JUNCTION_THROATS_M } else { &[0.0] };
            for &throat_meters in throats {
                if found {
                    break;
                }
                for choice in 0..64 {
                    let h = head_trunk.and_then(|ht| self.on_trunk(ht, s_u, ch.cells[pre], ch.cells[pre + 1], choice));
                    let t = tail_trunk.and_then(|tt| self.on_trunk(tt, s_v, ch.cells[suf], ch.cells[suf - 1], choice));
                    if choice > 0 && h.is_none() && t.is_none() {
                        break;
                    }
                    let mut lay = self.lay_with(ch, pre, suf, &h, &t, at_u, at_v, s_u, s_v, throat_meters, true);
                    // Smoothing slides the line within its cells; where that takes it across a line already drawn,
                    // the stretch is laid as it lay before smoothing.
                    if self.crosses_other(&lay.coords, head_trunk, tail_trunk) {
                        lay = self.lay_with(ch, pre, suf, &h, &t, at_u, at_v, s_u, s_v, throat_meters, false);
                    }
                    if laid.is_none() {
                        laid = Some(lay.clone());
                        head = h.clone();
                        tail = t.clone();
                    }
                    // Nor any track already drawn: a branch leaving early runs beside the track through cells
                    // other lines may also cross.
                    let crosses = (h.is_some()
                        && head_trunk.is_some_and(|ht| crosses_track(&lay.coords, &self.trunks.out[ht].coordinates)))
                        || (t.is_some()
                            && tail_trunk.is_some_and(|tt| crosses_track(&lay.coords, &self.trunks.out[tt].coordinates)))
                        || ((h.is_some() || t.is_some()) && self.crosses_other(&lay.coords, head_trunk, tail_trunk));
                    if !crosses {
                        laid = Some(lay);
                        head = h;
                        tail = t;
                        found = true;
                        break;
                    }
                }
            }
            let laid = laid.unwrap();
            if let (Some(hd), Some(ht)) = (head.as_ref(), head_trunk) {
                if hd.insert_at > 0 {
                    add_point(&mut self.trunks.out[ht], hd.insert_at, hd.at);
                }
            }
            if let (Some(tl), Some(tt)) = (tail.as_ref(), tail_trunk) {
                if tl.insert_at > 0 {
                    add_point(&mut self.trunks.out[tt], tl.insert_at, tl.at);
                }
            }
            let mut parts: Vec<f32> = Vec::new();
            let mut spans: Vec<[u32; 2]> = Vec::new();
            let mut shared_spans: Vec<[u32; 2]> = Vec::new();
            let mut push_part = |pts: &[f32], tun: &[[i64; 2]], shared: bool| {
                let skip: i64 = if !parts.is_empty() { 1 } else { 0 };
                let base = (parts.len() / 2) as i64 - skip;
                parts.extend_from_slice(&pts[(skip * 2) as usize..]);
                for &[a, b] in tun {
                    if a >= skip && b >= skip {
                        spans.push([(base + a) as u32, (base + b) as u32]);
                    }
                }
                if shared {
                    shared_spans.push([base.max(0) as u32, (parts.len() / 2 - 1) as u32]);
                }
            };
            if let Some(hd) = head.as_ref() {
                push_part(&hd.coords, &hd.tunnels, true);
            }
            push_part(&laid.coords, &laid.tunnel_spans, false);
            if let Some(tl) = tail.as_ref() {
                // From the junction on to the station: the trunk's points read the other way.
                let n = tl.coords.len() / 2;
                let mut rev = vec![0.0f32; tl.coords.len()];
                for k in 0..n {
                    rev[2 * k] = tl.coords[2 * (n - 1 - k)];
                    rev[2 * k + 1] = tl.coords[2 * (n - 1 - k) + 1];
                }
                let n1 = n as i64 - 1;
                let tun: Vec<[i64; 2]> = tl.tunnels.iter().map(|&[a, b]| [n1 - b, n1 - a]).collect();
                push_part(&rev, &tun, true);
            }
            let carried = (self.args.chain_traffic)(s_u.id.min(s_v.id), s_u.id.max(s_v.id));
            let busiest = self.args.busiest_tonnes;
            let id = self.trunks.next_id;
            self.trunks.next_id += 1;
            self.trunks.out.push(Route {
                id,
                medium: RouteMedium::Rail,
                surface: None,
                cell_path: Uint32Array::from(ch.cells.clone()),
                coordinates: Float32Array::from(parts),
                tunnel_spans: if !spans.is_empty() { Some(spans) } else { None },
                shared_spans: if !shared_spans.is_empty() { Some(shared_spans) } else { None },
                bridge_spans: None,
                ferry_spans: None,
                from_settlement_id: s_u.id as i32,
                to_settlement_id: s_v.id as i32,
                to_rural_site_id: None,
                // Trade and state tonnage on the scale of land routes; the other two are set by the ontology.
                traffic: RouteTraffic {
                    trade: scale_traffic(
                        carried.map_or(0.0, |c| c.market) + carried.map_or(0.0, |c| c.goods),
                        busiest,
                    ),
                    administrative: scale_traffic(carried.map_or(0.0, |c| c.state), busiest),
                    pilgrimage: 0.25,
                    military: 0.65,
                },
                pinned: false,
                length_meters: None,
                surface_before_rail: None,
                key_order: Vec::new(),
            });
            let last = self.trunks.out.len() - 1;
            for i in 0..len - 1 {
                let k = edge_key(ch.cells[i], ch.cells[i + 1]);
                self.trunks.edge_route.entry(k).or_insert(last);
            }
        }
        self.chains.chains = chains;
    }

    /// `out.some((o) => o !== headTrunk && o !== tailTrunk && crossesTrack(coords, o.coordinates))`.
    fn crosses_other(&self, coords: &[f32], head_trunk: Option<usize>, tail_trunk: Option<usize>) -> bool {
        // The same test as `crosses_track` on each, with the boxes kept (a route's box is worked out
        // again only when it has gained a point).
        let a_box = super::emit::track_box(coords);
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
                boxes[oi] = (n, super::emit::track_box(&o.coordinates));
            }
            super::emit::crosses_track_boxed(coords, &a_box, &o.coordinates, &boxes[oi].1)
        })
    }

    /// `layWith(smooth)`.
    #[allow(clippy::too_many_arguments)]
    fn lay_with(
        &mut self,
        ch: &super::emit_chains::Chain,
        pre: usize,
        suf: usize,
        h: &Option<OnTrunk>,
        t: &Option<OnTrunk>,
        at_u: Option<[f64; 2]>,
        at_v: Option<[f64; 2]>,
        s_u: &crate::core::Settlement,
        s_v: &crate::core::Settlement,
        throat_meters: f64,
        smooth: bool,
    ) -> Laid {
        let cells_in: &[u32] = &ch.cells[if h.is_some() { pre } else { 0 }..if t.is_some() { suf + 1 } else { ch.cells.len() }];
        let start = match h {
            Some(h) => h.at,
            None => self.trunks.station_point.get(&ch.u).copied().unwrap_or([s_u.lon, s_u.lat]),
        };
        let end = match t {
            Some(t) => t.at,
            None => self.trunks.station_point.get(&ch.v).copied().unwrap_or([s_v.lon, s_v.lat]),
        };
        let start_out = match h {
            Some(h) => Some(h.dir),
            None => at_u.map(|d| self.lon_lat_dir_of(ch.u, d)),
        };
        let end_out = match t {
            Some(t) => Some(t.dir),
            None => at_v.map(|d| self.lon_lat_dir_of(ch.v, d)),
        };
        // The laid line is a function of these alone (and the world), so a later plan reads it back.
        let key = lay_key(cells_in, start, end, start_out, end_out, h.is_some(), t.is_some(), throat_meters, smooth);
        if !self.args.memo.laid.contains_key(&key) {
            let ends = JunctionEnds {
                start: h.is_some(),
                end: t.is_some(),
                throat_meters: if throat_meters > 0.0 { Some(throat_meters) } else { None },
            };
            let stretch = lay_stretch(self.args.state, self.args.ground, self.args.laid_ground, self.args.lay_rules, cells_in, start, end, start_out, end_out, &ends, smooth);
            self.args.memo.laid.insert(key.clone(), stretch);
        }
        let stretch = &self.args.memo.laid[&key];
        Laid {
            coords: stretch.coords.iter().copied().collect(),
            tunnel_spans: stretch.tunnel_spans.iter().map(|s| [s[0] as i64, s[1] as i64]).collect(),
        }
    }
}
