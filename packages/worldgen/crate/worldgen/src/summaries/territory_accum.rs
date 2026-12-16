//! One pass over the land cells gathering, for every polity, province and municipality, its
//! extent, terrain and climate ranges, biome mix and cell-level faith, language and culture shares.

use super::by_id::ById;
use super::polity_geo::Extent;
use crate::core::WorldState;

/// The territory tiers a summary is kept for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Tier {
    Polity,
    Province,
    Municipality,
}

impl Tier {
    pub const ALL: [Tier; 3] = [Tier::Polity, Tier::Province, Tier::Municipality];

    /// The `"<tier>:<id>"` key prefix.
    pub fn prefix(self) -> &'static str {
        match self {
            Tier::Polity => "polity",
            Tier::Province => "province",
            Tier::Municipality => "municipality",
        }
    }

    /// The territory of this tier holding cell `c` (0 for none).
    pub fn id_at(self, state: &WorldState, c: usize) -> u32 {
        let cells = &state.cells;
        match self {
            Tier::Polity => cells.polity_id[c] as u32,
            Tier::Province => cells.province_id[c] as u32,
            Tier::Municipality => cells.municipality_id[c] as u32,
        }
    }
}

/// One value per territory of each tier, by id.
pub struct ByTier<T>([ById<T>; 3]);

impl<T> ByTier<T> {
    pub fn new() -> Self {
        Self([ById::default(), ById::default(), ById::default()])
    }

    pub fn get(&self, tier: Tier, id: u32) -> Option<&T> {
        self.0[tier as usize].get(id)
    }

    /// The slot of territory `id` of `tier`, empty until filled.
    pub fn slot(&mut self, tier: Tier, id: u32) -> &mut Option<T> {
        self.0[tier as usize].slot(id)
    }
}

/// Counts by id, in the order the ids are first met.
#[derive(Clone, Debug, Default)]
pub struct Tally(pub Vec<(u32, usize)>);

impl Tally {
    pub fn add(&mut self, id: u32) {
        match self.0.iter_mut().find(|(k, _)| *k == id) {
            Some(e) => e.1 += 1,
            None => self.0.push((id, 1)),
        }
    }
}

/// What one land cell contributes.
struct CellSample {
    lon: f64,
    lat: f64,
    biome: u8,
    elev: f64,
    temp: f64,
    precip: f64,
    seismic: u8,
    religion: u16,
    language: u16,
    culture: u16,
}

/// The running summary of one territory.
#[derive(Clone, Debug)]
pub struct TerritoryAccum {
    pub extent: Extent,
    pub count: usize,
    pub biomes: Tally,
    pub min_elev: f64,
    pub max_elev: f64,
    pub min_temp: f64,
    pub max_temp: f64,
    pub sum_precip: f64,
    pub peak_seismic: u8,
    pub religions: Tally,
    pub languages: Tally,
    pub cultures: Tally,
}

impl TerritoryAccum {
    /// Starts at sample `s` (whose position is then added once more by `add`, as the TS did).
    fn start(s: &CellSample) -> Self {
        Self {
            extent: Extent::at(s.lon, s.lat),
            count: 0,
            biomes: Tally::default(),
            min_elev: s.elev,
            max_elev: s.elev,
            min_temp: s.temp,
            max_temp: s.temp,
            sum_precip: 0.0,
            peak_seismic: s.seismic,
            religions: Tally::default(),
            languages: Tally::default(),
            cultures: Tally::default(),
        }
    }

    fn widen(&mut self, s: &CellSample) {
        self.extent.stretch(s.lon, s.lat);
        self.min_elev = if s.elev < self.min_elev { s.elev } else { self.min_elev };
        self.max_elev = if s.elev > self.max_elev { s.elev } else { self.max_elev };
        self.min_temp = if s.temp < self.min_temp { s.temp } else { self.min_temp };
        self.max_temp = if s.temp > self.max_temp { s.temp } else { self.max_temp };
        self.peak_seismic = self.peak_seismic.max(s.seismic);
    }

    fn add(&mut self, s: &CellSample) {
        self.extent.sum_lon += s.lon;
        self.extent.sum_lat += s.lat;
        self.sum_precip += s.precip;
        self.count += 1;
        self.biomes.add(s.biome as u32);
        for (tally, id) in [(&mut self.religions, s.religion), (&mut self.languages, s.language), (&mut self.cultures, s.culture)] {
            if id > 0 {
                tally.add(id as u32);
            }
        }
    }
}

fn sample(state: &WorldState, c: usize) -> CellSample {
    let cells = &state.cells;
    CellSample {
        lon: state.mesh.cell_lon[c] as f64,
        lat: state.mesh.cell_lat[c] as f64,
        biome: cells.biome_id[c],
        elev: cells.elevation_meters[c] as f64,
        temp: cells.temp_mean_c[c] as f64,
        precip: cells.precip_mm[c] as f64,
        seismic: cells.seismic_hazard[c],
        religion: cells.religion_id[c],
        language: cells.language_id[c],
        culture: cells.culture_id[c],
    }
}

/// The accumulated summary of every territory, by tier and id.
pub fn accumulate_territories(state: &WorldState) -> ByTier<TerritoryAccum> {
    let mut out: ByTier<TerritoryAccum> = ByTier::new();
    for c in (0..state.mesh.cell_count as usize).filter(|&c| crate::gen::natural_landmarks::is_dry_land(state, c)) {
        let s = sample(state, c);
        for tier in Tier::ALL {
            let id = tier.id_at(state, c);
            if id == 0 {
                continue;
            }
            let acc = out.slot(tier, id);
            if let Some(acc) = acc.as_mut() {
                acc.widen(&s);
            } else {
                *acc = Some(TerritoryAccum::start(&s));
            }
            acc.as_mut().expect("just filled").add(&s);
        }
    }
    out
}
