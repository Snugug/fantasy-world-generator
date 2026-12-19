//! The religious and educational institutions of a settlement.
//! (Port of the first half of packages/generator/src/settlement-ontology/is-scholarly-hub.ts.)

use super::detect_terrain_features::{primary_institution_kind_for, religion_tag_for};
use super::settlement_site::{institution, tag, SettlementSite};
use crate::core::{
    InstitutionDistribution as D, InstitutionDomain as Dom, InstitutionKind as K, InstitutionScale as Sc, PolityRegime,
    ReligionForm, Settlement, WorldState,
};

/// The leading faith's seat, its dispersed shrines and the minority faiths' houses; or one civic
/// sanctuary or shrine when the settlement has no faiths yet.
pub(super) fn add_religious_institutions(state: &WorldState, s: &Settlement, wt: &mut SettlementSite) {
    let pop = s.population;
    let regime = wt.regime(state);
    if !wt.sorted_faiths.is_empty() {
        add_leading_faith_institutions(state, wt, pop, regime);
        // Significant minority faiths (>= 15%, or mystery >= 8% in cities >= 6k)
        for fi in 1..wt.sorted_faiths.len() {
            add_minority_faith_institution(state, wt, pop, fi);
        }
    } else {
        add_fallback_sanctuary(wt, pop, regime);
    }
}

/// The seat of the faith with the largest share, and the local shrines of a pantheon or animism.
fn add_leading_faith_institutions(state: &WorldState, wt: &mut SettlementSite, pop: f64, regime: Option<PolityRegime>) {
    let top = &state.religions[wt.sorted_faiths[0].0];
    let primary_kind = primary_institution_kind_for(top, pop, wt.is_major_holy_site);
    let primary_scale = if wt.is_major_holy_site || regime == Some(PolityRegime::Theocracy) || pop > 35_000.0 {
        Sc::Monumental
    } else if pop >= 6_000.0 {
        Sc::Major
    } else if pop >= 1_200.0 {
        Sc::Standard
    } else {
        Sc::Minor
    };
    let primary_id = wt.next_inst_id();
    wt.primary_religious_inst_ids.push(primary_id.clone());
    let t = religion_tag_for(top, &wt.features, wt.elev, wt.land_trade, wt.sea_trade);
    wt.institutions.push(institution(
        primary_id,
        Dom::Religious,
        primary_kind,
        primary_scale,
        if primary_scale == Sc::Monumental || primary_scale == Sc::Major { D::Compound } else { D::Landmark },
        false,
        Some(Some(t)),
    ));

    // Pantheons and animist traditions also maintain dispersed local shrines in towns+
    if (top.form == ReligionForm::Pantheon || top.form == ReligionForm::Animism) && pop >= 6_000.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(id, Dom::Religious, K::Shrine, Sc::Minor, D::Dispersed, false, tag(&top.name)));
    }
}

/// The shrine, monastery or full house of the minority faith ranked `fi`, if its share earns one.
fn add_minority_faith_institution(state: &WorldState, wt: &mut SettlementSite, pop: f64, fi: usize) {
    let (ri, share) = wt.sorted_faiths[fi];
    let r = &state.religions[ri];
    if r.form == ReligionForm::Mystery {
        if pop >= 6_000.0 && share >= 0.08 {
            let id = wt.next_inst_id();
            wt.institutions.push(institution(id, Dom::Religious, K::Shrine, Sc::Minor, D::Dispersed, false, tag(&r.name)));
        }
        return;
    }
    if share < 0.15 {
        return;
    }
    let is_large_minority = share >= 0.28 && pop >= 5_000.0;
    let kind = if is_large_minority {
        primary_institution_kind_for(r, pop, false)
    } else if r.form == ReligionForm::Discipline {
        K::Monastery
    } else {
        K::Shrine
    };
    let id = wt.next_inst_id();
    let t = religion_tag_for(r, &wt.features, wt.elev, wt.land_trade, wt.sea_trade);
    wt.institutions.push(institution(
        id,
        Dom::Religious,
        kind,
        if is_large_minority { Sc::Standard } else { Sc::Minor },
        if is_large_minority { D::Landmark } else { D::Dispersed },
        false,
        Some(Some(t)),
    ));
}

/// Standalone fallback when synthesizeSettlementOntologies is called before generateReligions
fn add_fallback_sanctuary(wt: &mut SettlementSite, pop: f64, regime: Option<PolityRegime>) {
    let primary_id = wt.next_inst_id();
    wt.primary_religious_inst_ids.push(primary_id.clone());
    if pop >= 6_000.0 || regime == Some(PolityRegime::Theocracy) {
        wt.institutions.push(institution(
            primary_id,
            Dom::Religious,
            K::Temple,
            if regime == Some(PolityRegime::Theocracy) || pop > 35_000.0 { Sc::Monumental } else { Sc::Major },
            D::Compound,
            false,
            tag("Civic Sanctuary"),
        ));
    } else {
        wt.institutions.push(institution(
            primary_id,
            Dom::Religious,
            if pop >= 1_200.0 { K::Temple } else { K::Shrine },
            if pop >= 1_200.0 { Sc::Standard } else { Sc::Minor },
            D::Landmark,
            false,
            tag("Local Shrine"),
        ));
    }
}

/// Education (Schools, Libraries, Archives, Universities, Arcane Spires). Returns whether the
/// settlement is a scholarly hub (a magocracy's, or a city's on one draw of the site's `rng`).
pub(super) fn add_education_institutions(state: &WorldState, s: &Settlement, wt: &mut SettlementSite) -> bool {
    let pop = s.population;
    let regime = wt.regime(state);
    let magocracy = regime == Some(PolityRegime::Magocracy);
    let is_scholarly_hub = magocracy || (pop >= 5_000.0 && wt.rng.next() < 0.28);
    if is_scholarly_hub {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Education,
            if magocracy { K::ArcaneSpire } else { K::University },
            if pop > 20_000.0 { Sc::Monumental } else { Sc::Major },
            if magocracy { D::Compound } else { D::Clustered },
            magocracy,
            None,
        ));
        let id = wt.next_inst_id();
        let fortified = wt.rng.next() < 0.2;
        wt.institutions.push(institution(id, Dom::Education, K::Library, Sc::Major, D::Landmark, fortified, None));
    } else if pop >= 3_500.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(id, Dom::Education, K::School, Sc::Minor, D::Dispersed, false, None));
        let id = wt.next_inst_id();
        wt.institutions.push(institution(id, Dom::Education, K::Library, Sc::Standard, D::Landmark, false, None));
    }
    is_scholarly_hub
}
