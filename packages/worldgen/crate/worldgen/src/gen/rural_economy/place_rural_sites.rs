//! Quota-driven countryside rural site placement.

use super::default_radius_meters_for::default_radius_meters_for;
use super::describe_rural_site::describe_rural_site;
use super::generate_rural_economy::PinnedRuralState;
use super::resolve_mine_deposit::{resolve_agrarian_regime, SiteDescriptor, SiteGround};
use super::route_clearance::RouteClearanceIndex;
use super::snap_waterfront::ResolvedSiteCoords;
use super::rural_cell_state::RuralCellState;
use super::site_candidates::{IsTooClose, SiteCandidate, SiteCandidatePool};
use crate::core::{
    create_prng, derive_seed, rural_site_category_of, AgrarianRegime, ArchitecturalStyle, Biome, Culture, Prng,
    RuralSite, RuralSiteContext, RuralSiteKind, TradeGood, WorldState, BIOMES,
};
use crate::gen::naming::generate_polity_name::generate_burg_name;
use crate::gen::polities::open_edge::open_edge_spacing_jitter;
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

/// Where one candidate site ended up and the ground, culture and seed it is described from.
struct SiteSetting<'a> {
    kind: RuralSiteKind,
    cell: u32,
    lon: f64,
    lat: f64,
    waterfront_orient: Option<f64>,
    on_river: bool,
    on_coast: bool,
    culture: Option<&'a Culture>,
    culture_id: u32,
    style: ArchitecturalStyle,
    biome: Biome,
    elev: f64,
    temp: f64,
    slope: f64,
    regime: AgrarianRegime,
    seismic: f64,
    has_tectonics: bool,
    site_seed: u32,
}

impl SiteSetting<'_> {
    /// `describeRuralSite` for this setting with the given roll.
    fn describe(&self, roll: f64) -> SiteDescriptor {
        describe_rural_site(
            self.kind, self.regime, self.biome, self.style,
            SiteGround {
                elev: self.elev, temp_c: self.temp, seismic: self.seismic, has_tectonics: self.has_tectonics,
                on_coast: self.on_coast,
            },
            roll,
        )
    }
}

/// The running state of site placement: the ids, names and cells already taken, and what the
/// kinds placed so far left behind for later kinds.
pub(super) struct RuralSitePlacer<'a> {
    pub(super) state: &'a WorldState,
    pub(super) b_part: &'a mut RuralCellState,
    pub(super) buckets: &'a mut Vec<Vec<SiteCandidate>>,
    is_too_close: &'a mut IsTooClose,
    rural_sites: &'a mut Vec<RuralSite>,
    route_clear: RouteClearanceIndex,
    next_site_id: u32,
    used_names: FxHashSet<String>,
    pub(super) used_site_cells: FxHashSet<u32>,
    pub(super) placed_ore_mine_cells: Vec<u32>,
    seen_gem_specialties: FxHashSet<&'static str>,
}

/// Places every kind's quota of rural sites into `candidates.rural_sites`, in quota order.
pub(super) fn place_rural_sites(
    state: &WorldState,
    pinned: &PinnedRuralState,
    b_part: &mut RuralCellState,
    candidates: &mut SiteCandidatePool,
) {
    let SiteCandidatePool { buckets, is_too_close, occupied_cells, quotas, rural_sites } = candidates;
    let mut placer = RuralSitePlacer {
        state,
        b_part,
        buckets,
        is_too_close,
        rural_sites,
        next_site_id: pinned.pinned_sites.iter().map(|s| s.id).max().unwrap_or(0) + 1,
        used_names: pinned.pinned_sites.iter().map(|s| s.name.clone()).collect(),
        used_site_cells: occupied_cells.clone(),
        placed_ore_mine_cells: Vec::new(),
        seen_gem_specialties: FxHashSet::default(),
        route_clear: RouteClearanceIndex::new(state),
    };
    for &(kind, quota) in quotas.iter() {
        placer.place_kind(kind, quota);
    }
}

impl<'a> RuralSitePlacer<'a> {
    /// Places up to `quota` sites of `kind` from its candidate bucket, best score first.
    fn place_kind(&mut self, kind: RuralSiteKind, quota: f64) {
        if kind == RuralSiteKind::Smelter && !self.placed_ore_mine_cells.is_empty() {
            self.push_smelter_candidates();
        }

        let list = &mut self.buckets[kind as usize];
        list.sort_by(|a, b2| b2.score.total_cmp(&a.score).then(a.cell_id.cmp(&b2.cell_id)));
        let mut placed_for_kind = 0.0;
        let spacing_mult = match kind {
            RuralSiteKind::Mine | RuralSiteKind::Saltworks => 0.72,
            RuralSiteKind::Smelter => 0.45,
            _ => 1.0,
        };

        let mut i = 0;
        while i < self.buckets[kind as usize].len() && placed_for_kind < quota {
            let cand = self.buckets[kind as usize][i];
            i += 1;
            if self.try_place_site(kind, cand.cell_id, spacing_mult) {
                placed_for_kind += 1.0;
            }
        }
    }

    /// Tries to place a `kind` site for the candidate cell `orig_c`; false when the cell is taken,
    /// has no valid ground nearby or is too close to a settlement or an earlier site.
    fn try_place_site(&mut self, kind: RuralSiteKind, orig_c: u32, spacing_mult: f64) -> bool {
        let state = self.state;
        if self.used_site_cells.contains(&orig_c) || self.b_part.open_edge.is_in_clipped_margin(orig_c as usize) {
            return false;
        }
        let (raw_lon, raw_lat) =
            (state.mesh.cell_lon[orig_c as usize] as f64, state.mesh.cell_lat[orig_c as usize] as f64);
        let Some(resolved) = self.route_clear.resolve_rural_site_coords(state, kind, raw_lon, raw_lat, orig_c) else {
            return false;
        };
        let (c, lon, lat) = (resolved.cell, resolved.lon, resolved.lat);
        if self.used_site_cells.contains(&c) || self.b_part.open_edge.is_in_clipped_margin(c as usize) {
            return false;
        }
        let eff_mult = if self.b_part.open_edge.has_open_edge() {
            spacing_mult * open_edge_spacing_jitter(self.b_part.seed, c as u64)
        } else {
            spacing_mult
        };
        if self.is_too_close.call(lon, lat, eff_mult) {
            return false;
        }

        let setting = self.site_setting(kind, resolved);
        let mut site_rng = create_prng(setting.site_seed);
        let desc = self.describe_site(&setting, &mut site_rng);
        let full_name = self.name_site(&setting, &desc, &mut site_rng);

        // Canonical waterfront orientation (+y waterward) or terrain/flow alignment
        let orientation_rad = if let Some(fang) = setting.waterfront_orient {
            fang
        } else if setting.on_river {
            self.b_part.flow_angle[c as usize] as f64
        } else if setting.slope >= 0.025 {
            self.b_part.flow_angle[c as usize] as f64 + PI * 0.5
        } else {
            (site_rng.next_unit() - 0.5) * PI
        };

        let radius_roll = site_rng.next_unit();
        self.push_site(&setting, &desc, full_name, orientation_rad, radius_roll);

        self.used_site_cells.insert(orig_c);
        self.used_site_cells.insert(c);
        if kind == RuralSiteKind::Mine && desc.goods.contains(&TradeGood::Ore) {
            self.placed_ore_mine_cells.push(c);
        }
        self.is_too_close.placed_coords.push([lon, lat]);
        true
    }

    /// Reads the culture, climate and terrain of the resolved cell and derives the site's seed.
    fn site_setting(&self, kind: RuralSiteKind, resolved: ResolvedSiteCoords) -> SiteSetting<'a> {
        let (state, b_part) = (self.state, &*self.b_part);
        let cells = &state.cells;
        let ResolvedSiteCoords { cell: c, lon, lat, waterfront_orient, on_river, on_coast: on_coast_opt } = resolved;
        let cu = c as usize;
        let culture_id = cells.culture_id[cu] as u32;
        let culture = b_part.culture_by_id.get(&culture_id).map(|&i| &state.cultures[i]);
        let style: ArchitecturalStyle =
            culture.map(|c| c.architectural_style).unwrap_or(ArchitecturalStyle::MedievalEuropean);
        let biome = BIOMES[cells.biome_id[cu] as usize];
        let temp = cells.temp_mean_c[cu] as f64;
        let precip = cells.precip_mm[cu] as f64;
        let slope = b_part.slope_grade[cu] as f64;
        SiteSetting {
            kind,
            cell: c,
            lon,
            lat,
            waterfront_orient,
            on_river,
            on_coast: on_coast_opt.unwrap_or(b_part.touches_coast[cu] == 1),
            culture,
            culture_id,
            style,
            biome,
            elev: cells.elevation_meters[cu] as f64,
            temp,
            slope,
            regime: resolve_agrarian_regime(style, biome, temp, precip, on_river, slope),
            seismic: if b_part.has_seismic { cells.seismic_hazard[cu] as f64 } else { 0.0 },
            has_tectonics: b_part.has_tectonics,
            site_seed: derive_seed(b_part.seed as f64, &format!("rural-site:{}:{}", c, kind.as_str())),
        }
    }

    /// Describes the site, re-rolling a gem mine whose specialty an earlier mine already has.
    fn describe_site(&mut self, setting: &SiteSetting, site_rng: &mut Prng) -> SiteDescriptor {
        let mut desc = setting.describe(site_rng.next_unit());
        if setting.kind == RuralSiteKind::Mine && desc.goods.contains(&TradeGood::Gems) {
            if self.seen_gem_specialties.contains(desc.specialty) {
                let max_gem_roll = if setting.seismic >= 95.0 || setting.elev >= 1100.0 {
                    0.45
                } else if setting.has_tectonics {
                    0.39
                } else {
                    0.31
                };
                for _attempt in 0..12 {
                    let alt = setting.describe(site_rng.next_unit() * max_gem_roll);
                    if alt.goods.contains(&TradeGood::Gems) && !self.seen_gem_specialties.contains(alt.specialty) {
                        desc = alt;
                        break;
                    }
                }
            }
            self.seen_gem_specialties.insert(desc.specialty);
        }
        desc
    }

    /// Generates the site's name ("<burg name> <suffix>") in its culture's namebase and reserves it.
    fn name_site(&mut self, setting: &SiteSetting, desc: &SiteDescriptor, site_rng: &mut Prng) -> String {
        let (state, b_part) = (self.state, &*self.b_part);
        let nb = setting
            .culture
            .and_then(|c| b_part.namebase_by_id.get(&c.namebase_id).copied())
            .or(b_part.default_nb)
            .map(|i| &state.namebases[i]);
        let suffix_idx = (site_rng.next_unit() * desc.suffixes.len() as f64).floor();
        let suffix = desc.suffixes.get(suffix_idx as usize).copied().unwrap_or("Works");
        let mut base_name = match nb {
            Some(nb) => generate_burg_name(nb, site_rng, Some(&mut self.used_names)),
            None => format!("Site {}", self.next_site_id),
        };
        let mut full_name = format!("{base_name} {suffix}");
        if self.used_names.contains(&full_name) {
            base_name = match nb {
                Some(nb) => generate_burg_name(nb, site_rng, Some(&mut self.used_names)),
                None => format!("Site {}", self.next_site_id),
            };
            full_name = format!("{base_name} {suffix}");
        }
        self.used_names.insert(full_name.clone());
        full_name
    }

    /// Appends the placed site to `ruralSites` under the next free id.
    fn push_site(
        &mut self,
        setting: &SiteSetting,
        desc: &SiteDescriptor,
        full_name: String,
        orientation_rad: f64,
        radius_roll: f64,
    ) {
        let (cells, b_part) = (&self.state.cells, &*self.b_part);
        let (kind, cu) = (setting.kind, setting.cell as usize);
        let id = self.next_site_id;
        self.next_site_id += 1;
        let radius_meters = (default_radius_meters_for(kind) * (0.88 + radius_roll * 0.24)).round();
        let on_land_route = b_part.on_land_route[cu] == 1;
        self.rural_sites.push(RuralSite {
            id,
            name: full_name,
            kind,
            category: rural_site_category_of(kind),
            specialty: desc.specialty.to_string(),
            technique: desc.technique.to_string(),
            regime: setting.regime,
            cell_id: setting.cell,
            lon: setting.lon,
            lat: setting.lat,
            polity_id: cells.polity_id[cu] as u32,
            culture_id: setting.culture_id,
            style: setting.style,
            nearest_settlement_id: b_part.nearest_sett_id[cu] as u32,
            orientation_rad,
            radius_meters,
            site_seed: setting.site_seed,
            goods: desc.goods.clone(),
            site_context: RuralSiteContext {
                on_river: setting.on_river,
                on_coast: setting.on_coast,
                near_road: on_land_route,
                slope_grade: crate::round_to(setting.slope, 4),
                elevation_meters: setting.elev.round(),
            },
            pinned: false,
        });
    }
}
