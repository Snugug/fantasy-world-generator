//! Reads the train services off a rail network: which stretches one train runs over, end to end.
//!
//! [`Services`] holds the network as stretches between stations; the steps that pair the tracks at
//! each station and read lines off the pairings are its methods, in the services_* files.

use super::services_geometry::leaving_direction;
use super::services_rules::{FACING_SIGHT_KM, HEADING_SIGHT_KM, MAX_SHARE_OF_SPAN, MAX_STATIONS, MIN_STATIONS};
use crate::core::geo::{flat_line_meters, haversine_meters};
use crate::core::{AdministrativeTier, RailService, RailServiceKind, Route, Settlement, WorldState};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::hash_map::Entry;

/// A rail route between two stations.
pub struct Stretch<'a> {
    pub route: &'a Route,
    pub a: u32,
    pub b: u32,
    pub km: f64,
}

/// A track at a station: the way it leaves, as drawn and some way out.
#[derive(Clone, Debug)]
pub struct Leg {
    pub s: usize,
    pub dir: [f64; 2],
    pub far: [f64; 2],
    pub facing: [f64; 2],
}

/// R15 caps of a piece of network.
#[derive(Clone, Copy, Debug)]
pub struct Caps {
    pub stations: usize,
    pub km: f64,
}

/// The network services are read from, and which stretches a train runs through from one to the next.
pub struct Services<'a> {
    pub ports: &'a FxHashSet<u32>,
    pub by_id: FxHashMap<u32, &'a Settlement>,
    pub stretches: Vec<Stretch<'a>>,
    /// The stations, ascending.
    pub stations: Vec<u32>,
    pub legs_at: FxHashMap<u32, Vec<Leg>>,
    /// Where a line too long is best cut.
    pub hubs: FxHashSet<u32>,
    /// The caps of each station's piece of network.
    pub caps: FxHashMap<u32, Caps>,
    /// `partner[2s + end]`: the stretch stretch s carries on into at its a (0) or b (1) end.
    pub partner: Vec<Option<usize>>,
}

/// The train services of a rail network. `ports`: stations that are water ports (a service may end at one).
pub fn derive_rail_services(state: &WorldState, rail_routes: &[&Route], ports: &FxHashSet<u32>) -> Vec<RailService> {
    let Some(mut svc) = Services::new(state, rail_routes, ports) else { return Vec::new() };
    svc.pair_tracks();
    svc.services_lines();
    let stubs = svc.join_stubs();
    // Service kind and trains a day are set by the service-level calculation.
    svc.services_out(stubs)
        .into_iter()
        .enumerate()
        .map(|(id, l)| RailService {
            id: id as u32,
            route_ids: l.stretches.iter().map(|&s| svc.stretches[s].route.id).collect(),
            station_ids: l.stations,
            kind: RailServiceKind::Passenger,
            trains_per_day: 0.0,
            pattern: None,
            short_workings: None,
            through_portions: None,
        })
        .collect()
}

impl<'a> Services<'a> {
    /// The network of `rail_routes` (None when no route joins two stations), with its hubs and caps.
    fn new(state: &'a WorldState, rail_routes: &[&'a Route], ports: &'a FxHashSet<u32>) -> Option<Self> {
        let r = state.meta.planet_radius_meters;
        let by_id: FxHashMap<u32, &'a Settlement> = state.settlements.iter().map(|s| (s.id, s)).collect();
        let station = |id: i32| u32::try_from(id).ok().filter(|id| by_id.contains_key(id));
        let stretches: Vec<Stretch<'a>> = rail_routes
            .iter()
            .filter(|route| route.from_settlement_id != route.to_settlement_id && route.coordinates.len() >= 4)
            .filter_map(|&route| {
                let (a, b) = (station(route.from_settlement_id)?, station(route.to_settlement_id)?);
                let m = route.length_meters.unwrap_or_else(|| flat_line_meters(&route.coordinates, r));
                Some(Stretch { route, a, b, km: m / 1000.0 })
            })
            .collect();
        if stretches.is_empty() {
            return None;
        }
        let mut svc = Services {
            ports,
            by_id,
            stretches,
            stations: Vec::new(),
            legs_at: FxHashMap::default(),
            hubs: FxHashSet::default(),
            caps: FxHashMap::default(),
            partner: Vec::new(),
        };
        svc.read_legs();
        svc.find_hubs();
        svc.piece_caps(r);
        svc.partner = vec![None; svc.stretches.len() * 2];
        Some(svc)
    }

    /// The tracks at each station: the way each leaves, as drawn and some way out.
    fn read_legs(&mut self) {
        for (i, st) in self.stretches.iter().enumerate() {
            for at in [st.a, st.b] {
                let s = self.by_id[&at];
                let c: &[f32] = &st.route.coordinates;
                let leg = Leg {
                    s: i,
                    dir: leaving_direction(c, s.lon, s.lat, 0.5),
                    far: leaving_direction(c, s.lon, s.lat, HEADING_SIGHT_KM),
                    facing: leaving_direction(c, s.lon, s.lat, FACING_SIGHT_KM),
                };
                self.legs_at.entry(at).or_default().push(leg);
            }
        }
        self.stations = self.legs_at.keys().copied().collect();
        self.stations.sort_unstable();
    }

    /// Hubs, where a line too long is best cut: junctions, end stations, capitals and the biggest
    /// towns (about √n of them), and ports.
    fn find_hubs(&mut self) {
        let mut pops: Vec<f64> = self.stations.iter().map(|&id| self.pop_of(id)).collect();
        let k = f64::min(pops.len() as f64 - 1.0, f64::max(0.0, ((pops.len() as f64).sqrt()).round() - 1.0));
        // The k-th largest population.
        let (_, &mut city_pop, _) = pops.select_nth_unstable_by(k as usize, |x, y| y.total_cmp(x));
        self.hubs = self
            .stations
            .iter()
            .copied()
            .filter(|&id| {
                self.legs(id).len() != 2
                    || self.is_end_station(id)
                    || self.by_id[&id].administrative_tier == AdministrativeTier::Capital
                    || self.pop_of(id) >= city_pop
                    || self.ports.contains(&id)
            })
            .collect();
    }

    /// Each piece of network's caps (R15), from its stations and its span, for each of its stations.
    fn piece_caps(&mut self, r: f64) {
        let mut piece: FxHashMap<u32, u32> = FxHashMap::default();
        for &id in &self.stations {
            if piece.contains_key(&id) {
                continue;
            }
            let mut stack = vec![id];
            piece.insert(id, id);
            while let Some(v) = stack.pop() {
                for l in self.legs(v) {
                    let u = self.other_end(l.s, v);
                    if let Entry::Vacant(slot) = piece.entry(u) {
                        slot.insert(id);
                        stack.push(u);
                    }
                }
            }
        }
        let mut stats: FxHashMap<u32, (f64, f64)> = FxHashMap::default();
        for (i, &a) in self.stations.iter().enumerate() {
            let sa = self.by_id[&a];
            let p = piece[&a];
            let mut span = stats.get(&p).map_or(0.0, |s| s.1);
            for &b in self.stations[i + 1..].iter().filter(|b| piece[b] == p) {
                let sb = self.by_id[&b];
                span = f64::max(span, haversine_meters(sa.lon, sa.lat, sb.lon, sb.lat, r) / 1000.0);
            }
            let entry = stats.entry(p).or_insert((0.0, 0.0));
            *entry = (entry.0 + 1.0, span);
        }
        for &id in &self.stations {
            let (count, span) = stats[&piece[&id]];
            let stations = f64::max(MIN_STATIONS as f64, f64::min(MAX_STATIONS as f64, (2.0 * count.sqrt()).round()));
            self.caps.insert(id, Caps { stations: stations as usize, km: f64::max(MAX_SHARE_OF_SPAN * span, 0.0) });
        }
    }
}
