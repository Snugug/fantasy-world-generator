//! The wards of a settlement: a village's commons and farms, or a town's upper, market, craft
//! and outer wards with a park, college and sacred precinct where warranted; the ward each
//! institution is anchored in; and the old-town, citadel and foreign-quarter culture tags.

use super::add_ward_2::SettlementOntologiesAddWardAddWard;
use super::register_endpoint::SettlementOntologiesRegisterEndpoint;
use super::wall_topology::SettlementOntologiesAddWardWallTopology;
use crate::core::{
    AdministrativeTier, ArchitectureLayeringMode, Institution, InstitutionDistribution, InstitutionDomain, InstitutionKind,
    PolityRegime, ReligionForm, Settlement, SettlementArchitecture, SettlementTerrainFeature, UrbanDensity, WallTopology,
    WardCultureTag, WardLandUse, WealthStratum, WorldState,
};

/// Lays out the wards of `s` and anchors each of its institutions in one.
pub(super) fn lay_out_wards(
    state: &WorldState,
    rep: &SettlementOntologiesRegisterEndpoint,
    s: &Settlement,
    wt: &mut SettlementOntologiesAddWardWallTopology,
    is_scholarly_hub: bool,
    aw: &mut SettlementOntologiesAddWardAddWard,
) {
    if s.population < 2_500.0 {
        lay_out_village(state, s, wt, aw);
    } else {
        lay_out_town(state, rep, s, wt, is_scholarly_hub, aw);
    }
}

/// Anchors `inst` in ward `target`.
fn anchor(inst: &mut Institution, aw: &mut SettlementOntologiesAddWardAddWard, target: usize) {
    inst.anchored_ward_id = Some(aw.wards[target].id.clone());
    aw.wards[target].institution_ids.push(inst.id.clone());
}

/// Tags the ward `citadel` of a dual city with the polity's culture, or the ward `old_town` of a
/// conquest overlay with the substrate culture.
fn tag_layered_culture(
    state: &WorldState,
    s: &Settlement,
    wt: &SettlementOntologiesAddWardWallTopology,
    aw: &mut SettlementOntologiesAddWardAddWard,
    citadel: usize,
    old_town: impl FnOnce(&SettlementOntologiesAddWardAddWard) -> usize,
) {
    let arch = &wt.arch;
    if arch.layering_mode == ArchitectureLayeringMode::DualCity {
        let polity = wt.polity.map(|p| &state.polities[p]);
        aw.wards[citadel].culture_tag = Some(WardCultureTag::CitadelEnclave);
        aw.wards[citadel].culture_id = Some(polity.map_or(s.culture_id, |p| p.dominant_culture_id));
    } else if arch.layering_mode == ArchitectureLayeringMode::ConquestOverlay && arch.substrate_culture_id.is_some_and(|c| c != 0) {
        let target = old_town(aw);
        aw.wards[target].culture_tag = Some(WardCultureTag::OldTown);
        aw.wards[target].culture_id = arch.substrate_culture_id;
    }
}

/// A village: its commons (holding every institution but a park's), its farms and its park.
fn lay_out_village(
    state: &WorldState,
    s: &Settlement,
    wt: &mut SettlementOntologiesAddWardWallTopology,
    aw: &mut SettlementOntologiesAddWardAddWard,
) {
    let enclosure = if wt.wall_topology == WallTopology::Unwalled { 0 } else { 1 };
    let center = aw.add_ward("Village Commons", WardLandUse::Residential, WealthStratum::Modest, UrbanDensity::Sparse, enclosure);
    aw.add_ward("Outlying Farms", WardLandUse::Agrarian, WealthStratum::Poor, UrbanDensity::Sparse, 0);
    let park_ward =
        wt.parkland_name.map(|name| aw.add_ward(name, WardLandUse::Parkland, WealthStratum::Modest, UrbanDensity::Sparse, enclosure));
    for inst in wt.institutions.iter_mut() {
        let target = match park_ward {
            Some(p) if inst.kind == InstitutionKind::Park || inst.kind == InstitutionKind::Garden => p,
            _ => center,
        };
        anchor(inst, aw, target);
    }
    tag_layered_culture(state, s, wt, aw, center, |_| center);
}

/// The wards of a town, by role.
struct TownWards {
    high: usize,
    market: usize,
    craft: usize,
    outer: usize,
    park: Option<usize>,
    academic: Option<usize>,
    sacred: Option<usize>,
}

/// A town: its wards, the institutions anchored in them, and its culture tags.
fn lay_out_town(
    state: &WorldState,
    rep: &SettlementOntologiesRegisterEndpoint,
    s: &Settlement,
    wt: &mut SettlementOntologiesAddWardWallTopology,
    is_scholarly_hub: bool,
    aw: &mut SettlementOntologiesAddWardAddWard,
) {
    let w = add_town_wards(state, s, wt, is_scholarly_hub, aw);
    for inst in wt.institutions.iter_mut() {
        let target = town_ward_for(inst, &wt.primary_religious_inst_ids, &w);
        anchor(inst, aw, target);
    }
    // Culture tags honor the outside-in enclosure rank (0 = Outer Sprawl, max = Upper Ward).
    let (high, market) = (w.high, w.market);
    tag_layered_culture(state, s, wt, aw, high, |aw| if aw.wards[market].enclosure_rank > 0 { market } else { high });
    let harbor = wt.features.contains(&SettlementTerrainFeature::Harbor);
    tag_foreign_quarter(state, rep, s, &wt.arch, harbor, aw, &w);
}

/// Adds the wards of a town: upper, market, artisans and outer, then park, college and sacred
/// precinct where warranted.
fn add_town_wards(
    state: &WorldState,
    s: &Settlement,
    wt: &SettlementOntologiesAddWardWallTopology,
    is_scholarly_hub: bool,
    aw: &mut SettlementOntologiesAddWardAddWard,
) -> TownWards {
    let capital = s.administrative_tier == AdministrativeTier::Capital;
    let max_enclosure: u32 = match wt.wall_topology {
        WallTopology::ConcentricRings => 3,
        WallTopology::WardWalls => 2,
        WallTopology::RingWall => 1,
        WallTopology::Unwalled => 0,
    };
    let high_use = if capital { WardLandUse::Civic } else { WardLandUse::Residential };
    let high = aw.add_ward("Upper Ward", high_use, WealthStratum::Elite, UrbanDensity::Sparse, max_enclosure);
    let sub_ward_enclosure = if max_enclosure > 0 { std::cmp::max(1, max_enclosure - 1) } else { 0 };
    let market = aw.add_ward("Trades & Market Ward", WardLandUse::Commercial, WealthStratum::Affluent, UrbanDensity::Moderate, sub_ward_enclosure);
    let craft_enclosure = if max_enclosure > 0 { 1 } else { 0 };
    let craft = aw.add_ward("Artisans Quarter", WardLandUse::Artisanal, WealthStratum::Modest, UrbanDensity::Dense, craft_enclosure);
    let harbor = wt.features.contains(&SettlementTerrainFeature::Harbor);
    let outer_use = if harbor { WardLandUse::Maritime } else { WardLandUse::Industrial };
    let outer = aw.add_ward("Outer Sprawl", outer_use, WealthStratum::Poor, UrbanDensity::Dense, 0);
    let park_wealth = if capital { WealthStratum::Affluent } else { WealthStratum::Modest };
    let park = wt
        .parkland_name
        .map(|name| aw.add_ward(name, WardLandUse::Parkland, park_wealth, UrbanDensity::Sparse, max_enclosure.saturating_sub(1)));
    let academic = is_scholarly_hub.then(|| {
        aw.add_ward("Collegiate Precinct", WardLandUse::Academic, WealthStratum::Affluent, UrbanDensity::Moderate, sub_ward_enclosure)
    });
    let regime = wt.polity.map(|p| state.polities[p].regime);
    let needs_sacred_ward = wt.is_major_holy_site || regime == Some(PolityRegime::Theocracy) || s.population > 12_000.0;
    let sacred_name = sacred_ward_name(state, wt);
    let sacred = needs_sacred_ward
        .then(|| aw.add_ward(&sacred_name, WardLandUse::Sacred, WealthStratum::Affluent, UrbanDensity::Moderate, max_enclosure));
    TownWards { high, market, craft, outer, park, academic, sacred }
}

/// The sacred precinct's name: after the hearth religion (or its patron deity), else the
/// primary faith.
fn sacred_ward_name(state: &WorldState, wt: &SettlementOntologiesAddWardWallTopology) -> String {
    if let Some(h) = wt.hearth_rel {
        let h = &state.religions[h];
        match h.deities.first() {
            Some(d) if h.form == ReligionForm::Patron => format!("{} Sanctuary", d.name),
            _ => format!("{} Precinct", h.name),
        }
    } else if let Some(p) = wt.primary_faith {
        format!("{} Precinct", state.religions[p].name)
    } else {
        "Temple Precinct".to_string()
    }
}

/// Whether institutions of `kind` are workshops of the artisans' quarter.
fn is_craft_kind(kind: InstitutionKind) -> bool {
    use InstitutionKind as K;
    matches!(
        kind,
        K::Mill | K::Granary
            | K::Smithy
            | K::Bakery
            | K::Brewery
            | K::Distillery
            | K::Tannery
            | K::Kiln
            | K::Carpenter
            | K::Tailor
            | K::Glassworks
            | K::Stonemason
            | K::PaperMill
            | K::Manufactory
    )
}

/// The town ward `inst` is anchored in; the market ward when no other fits.
fn town_ward_for(inst: &Institution, primary_religious_inst_ids: &[String], w: &TownWards) -> usize {
    use InstitutionKind as K;
    if let (true, Some(p)) = (inst.kind == K::Park || inst.kind == K::Garden, w.park) {
        return p;
    }
    if is_craft_kind(inst.kind) {
        return w.craft;
    }
    if inst.kind == K::GeneralStore || inst.kind == K::Jeweler {
        return w.market;
    }
    if inst.domain == InstitutionDomain::Civic || (inst.domain == InstitutionDomain::Military && inst.kind == K::Barracks) {
        return w.high;
    }
    if let (true, Some(a)) = (inst.domain == InstitutionDomain::Education, w.academic) {
        return a;
    }
    let primary_temple = inst.domain == InstitutionDomain::Religious
        && primary_religious_inst_ids.contains(&inst.id)
        && (inst.kind == K::Temple || inst.kind == K::Monastery || inst.kind == K::Necropolis);
    if let (true, Some(sw)) = (primary_temple, w.sacred) {
        return sw;
    }
    if (inst.kind == K::Skyport || inst.kind == K::TeleportationCircle) && inst.distribution == InstitutionDistribution::Landmark {
        return w.high;
    }
    if inst.distribution == InstitutionDistribution::Portal || inst.kind == K::Harbor {
        return w.outer;
    }
    if inst.distribution == InstitutionDistribution::Dispersed {
        return w.craft;
    }
    w.market
}

/// The largest qualifying minority culture of a cosmopolitan town, preferring another building
/// style: `(culture id, share)`.
fn leading_minority(
    state: &WorldState,
    rep: &SettlementOntologiesRegisterEndpoint,
    s: &Settlement,
    arch: &SettlementArchitecture,
    harbor: bool,
) -> Option<f64> {
    let is_cosmopolitan_hub = harbor || s.economy.trade_throughput > rep.median_trade;
    let culture_shares = s.culture_shares.as_ref().filter(|_| is_cosmopolitan_hub)?;
    let mut minority_entries: Vec<(f64, f64)> = Vec::new();
    for (k, &v) in culture_shares.iter() {
        let cid = crate::parse_num(&k);
        let known = cid >= 0.0 && cid < 4294967296.0 && cid.trunc() == cid && rep.culture_by_id.contains_key(&(cid as u32));
        if cid != s.culture_id as f64
            && (arch.layering_mode != ArchitectureLayeringMode::ConquestOverlay
                || Some(cid) != arch.substrate_culture_id.map(|c| c as f64))
            && v >= 0.08
            && known
        {
            minority_entries.push((cid, v));
        }
    }
    let style_of = |cid: f64| state.cultures[rep.culture_by_id[&(cid as u32)]].architectural_style;
    // Minorities of another building style first, then the larger share, then the lower id.
    let other_style = |cid: f64| style_of(cid) != arch.primary_style;
    minority_entries.sort_by(|a, b| other_style(b.0).cmp(&other_style(a.0)).then(b.1.total_cmp(&a.1)).then(a.0.total_cmp(&b.0)));
    minority_entries.first().map(|&(cid, _)| cid)
}

/// Names a free maritime, market or outer ward of a cosmopolitan town after its leading minority.
fn tag_foreign_quarter(
    state: &WorldState,
    rep: &SettlementOntologiesRegisterEndpoint,
    s: &Settlement,
    arch: &SettlementArchitecture,
    harbor: bool,
    aw: &mut SettlementOntologiesAddWardAddWard,
    w: &TownWards,
) {
    let Some(min_cid) = leading_minority(state, rep, s, arch, harbor) else { return };
    let min_cult = &state.cultures[rep.culture_by_id[&(min_cid as u32)]];
    let (outer, market) = (&aw.wards[w.outer], &aw.wards[w.market]);
    let fq_target = if outer.land_use == WardLandUse::Maritime && outer.culture_tag.is_none() {
        Some(w.outer)
    } else if market.culture_tag.is_none() {
        Some(w.market)
    } else if outer.culture_tag.is_none() {
        Some(w.outer)
    } else {
        None
    };
    if let Some(t) = fq_target {
        aw.wards[t].culture_tag = Some(WardCultureTag::ForeignQuarter);
        aw.wards[t].culture_id = Some(min_cid as u32);
        aw.wards[t].name = format!("{} Quarter", min_cult.name);
    }
}
