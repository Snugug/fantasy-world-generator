//! Port of packages/generator/src/naming/generate-deity-set.ts.

use super::animism_spirit_spheres::{
    AnimismSpiritSphere, SpiritNiche, ANIMISM_SPIRIT_SPHERES, COMMUNION_ASPECTS, DISCIPLINE_MASTER_EPITHETS,
    DISCIPLINE_SPHERES, MYSTERY_COVENANTS, PATRON_ARCHETYPES, VENERATION_ANCESTOR_SPHERES,
};
use super::build_markov_model::{
    lesser_deity_template, DUALISM_PAIRS, MONOTHEISM_EPITHETS, PANTHEISM_EPITHETS, PANTHEON_SPHERES,
    SUPREME_POLYTHEISM_EPITHETS, SUPREME_POLYTHEISM_SPHERES,
};
use super::generate_polity_name::{generate_markov_word, ReligionNamingContext};
use crate::core::{Biome, Deity, DeityRank, Namebase, Prng, ReligionForm, SacredFigureKind};
use rustc_hash::FxHashSet;

fn deity(id: String, name: String, kind: SacredFigureKind, epithet: &str, sphere: &str, rank: DeityRank) -> Deity {
    Deity { id, name, kind, epithet: Some(epithet.to_string()), sphere: sphere.to_string(), rank }
}

/// Generates a culturally grounded sacred-figure set for any of the 8 `ReligionForm` paradigms.
pub fn generate_deity_set(base: &Namebase, form: ReligionForm, rng: &mut Prng, context: &ReligionNamingContext) -> Vec<Deity> {
    let mut used: FxHashSet<String> = FxHashSet::default();

    match form {
        ReligionForm::Sovereign => {
            if rng.next() < 0.3 {
                let [first, second] = *rng.pick(DUALISM_PAIRS);
                let n1 = generate_markov_word(base, rng, Some(&mut used));
                let a = deity("deity-1".into(), n1, SacredFigureKind::Deity, first.epithet, first.sphere, DeityRank::Supreme);
                let n2 = generate_markov_word(base, rng, Some(&mut used));
                let b = deity("deity-2".into(), n2, SacredFigureKind::Deity, second.epithet, second.sphere, DeityRank::Supreme);
                return vec![a, b];
            }
            let name = generate_markov_word(base, rng, Some(&mut used));
            let epithet = *rng.pick(MONOTHEISM_EPITHETS);
            vec![deity(
                "deity-1".into(),
                name,
                SacredFigureKind::Deity,
                epithet,
                "Creation & Providence",
                DeityRank::Supreme,
            )]
        }
        ReligionForm::Animism => {
            let b = context.biome;
            let is_forest = b.is_some_and(|b| b.as_str().contains("forest"));
            let is_arid = b == Some(Biome::Desert);
            let is_tundra = b == Some(Biome::Tundra) || b == Some(Biome::Ice);
            let is_steppe = matches!(
                b,
                Some(Biome::TemperateGrassland) | Some(Biome::Savanna) | Some(Biome::MediterraneanScrub)
            );
            let is_wet = context.has_river == Some(true) || b == Some(Biome::Wetland);
            let has_harbor = context.has_harbor == Some(true);
            let is_highland = context.is_highland == Some(true);

            let allowed: Vec<AnimismSpiritSphere> = ANIMISM_SPIRIT_SPHERES
                .iter()
                .copied()
                .filter(|entry| match entry.niche {
                    SpiritNiche::Universal => true,
                    SpiritNiche::Forest => is_forest,
                    SpiritNiche::Riparian => is_wet,
                    SpiritNiche::Maritime => has_harbor,
                    SpiritNiche::Highland => is_highland || b == Some(Biome::Alpine),
                    SpiritNiche::Arid => is_arid,
                    SpiritNiche::Tundra => is_tundra,
                    SpiritNiche::Steppe => is_steppe,
                })
                .collect();
            let mut pool: Vec<AnimismSpiritSphere> =
                if !allowed.is_empty() { allowed } else { ANIMISM_SPIRIT_SPHERES.to_vec() };
            let score = |entry: &AnimismSpiritSphere| -> f64 {
                match entry.niche {
                    SpiritNiche::Universal => return 0.0,
                    SpiritNiche::Arid if is_arid => return if is_wet { 2.0 } else { 4.0 },
                    SpiritNiche::Tundra if is_tundra => return 4.0,
                    SpiritNiche::Forest if is_forest => return 3.5,
                    SpiritNiche::Riparian if is_wet => return 3.5,
                    SpiritNiche::Maritime if has_harbor => return 3.0,
                    SpiritNiche::Highland if is_highland || b == Some(Biome::Alpine) => return 3.0,
                    SpiritNiche::Steppe if is_steppe => return 3.0,
                    _ => {}
                }
                1.0
            };
            fmg_js::sort::sort_by(&mut pool, |a, b_spec| score(b_spec) - score(a));
            let supreme_spec = pool[0];
            let name = generate_markov_word(base, rng, Some(&mut used));
            let epithet = *rng.pick(PANTHEISM_EPITHETS);
            let mut out =
                vec![deity("deity-1".into(), name, SacredFigureKind::Spirit, epithet, supreme_spec.sphere, DeityRank::Supreme)];
            let lesser_count = fmg_js::min(pool.len() as f64 - 1.0, rng.int(2.0, 3.0));
            let mut i = 0usize;
            while (i as f64) < lesser_count {
                let spec = pool[(i + 1) % pool.len()];
                let name = generate_markov_word(base, rng, Some(&mut used));
                let epithet = *rng.pick(spec.epithets);
                out.push(deity(format!("deity-{}", i + 2), name, SacredFigureKind::Spirit, epithet, spec.sphere, DeityRank::Lesser));
                i += 1;
            }
            out
        }
        ReligionForm::Veneration => {
            let first = VENERATION_ANCESTOR_SPHERES[0];
            let name = generate_markov_word(base, rng, Some(&mut used));
            let epithet = *rng.pick(first.epithets);
            let mut out = vec![deity("deity-1".into(), name, SacredFigureKind::Ancestor, epithet, first.sphere, DeityRank::Supreme)];
            let lesser_count = rng.int(2.0, 3.0) as usize;
            for i in 0..lesser_count {
                let spec = VENERATION_ANCESTOR_SPHERES[(i + 1) % VENERATION_ANCESTOR_SPHERES.len()];
                let name = generate_markov_word(base, rng, Some(&mut used));
                let epithet = *rng.pick(spec.epithets);
                out.push(deity(format!("deity-{}", i + 2), name, SacredFigureKind::Ancestor, epithet, spec.sphere, DeityRank::Lesser));
            }
            out
        }
        ReligionForm::Patron => {
            let has_harbor = context.has_harbor == Some(true);
            let is_highland = context.is_highland == Some(true);
            let preferred: Vec<_> = PATRON_ARCHETYPES
                .iter()
                .copied()
                .filter(|a| (!a.coastal && !a.highland) || (has_harbor && a.coastal) || (is_highland && a.highland))
                .collect();
            let chosen = if !preferred.is_empty() { *rng.pick(&preferred) } else { *rng.pick(PATRON_ARCHETYPES) };
            let name = generate_markov_word(base, rng, Some(&mut used));
            vec![deity("deity-1".into(), name, SacredFigureKind::Patron, chosen.epithet, chosen.sphere, DeityRank::Supreme)]
        }
        ReligionForm::Discipline => {
            let count = rng.int(1.0, 2.0) as usize;
            let mut out = Vec::new();
            for i in 0..count {
                let name = generate_markov_word(base, rng, Some(&mut used));
                let e = DISCIPLINE_MASTER_EPITHETS
                    [(rng.int(0.0, DISCIPLINE_MASTER_EPITHETS.len() as f64 - 1.0) as usize + i) % DISCIPLINE_MASTER_EPITHETS.len()];
                let s = DISCIPLINE_SPHERES
                    [(rng.int(0.0, DISCIPLINE_SPHERES.len() as f64 - 1.0) as usize + i) % DISCIPLINE_SPHERES.len()];
                let rank = if i == 0 { DeityRank::Supreme } else { DeityRank::Lesser };
                out.push(deity(format!("deity-{}", i + 1), name, SacredFigureKind::Master, e, s, rank));
            }
            out
        }
        ReligionForm::Communion => {
            let name = generate_markov_word(base, rng, Some(&mut used));
            let mut out = vec![deity(
                "deity-1".into(),
                name,
                SacredFigureKind::Chorus,
                COMMUNION_ASPECTS[0].epithet,
                COMMUNION_ASPECTS[0].sphere,
                DeityRank::Supreme,
            )];
            for i in 1..=2 {
                let aspect = COMMUNION_ASPECTS[i];
                let name = generate_markov_word(base, rng, Some(&mut used));
                out.push(deity(format!("deity-{}", i + 1), name, SacredFigureKind::Chorus, aspect.epithet, aspect.sphere, DeityRank::Lesser));
            }
            out
        }
        ReligionForm::Mystery => {
            let chosen = *rng.pick(MYSTERY_COVENANTS);
            let name = generate_markov_word(base, rng, Some(&mut used));
            vec![deity("deity-1".into(), name, SacredFigureKind::Covenant, chosen.epithet, chosen.sphere, DeityRank::Supreme)]
        }
        ReligionForm::Pantheon => {
            let name = generate_markov_word(base, rng, Some(&mut used));
            let epithet = *rng.pick(SUPREME_POLYTHEISM_EPITHETS);
            let sphere = *rng.pick(SUPREME_POLYTHEISM_SPHERES);
            let mut deities = vec![deity("deity-1".into(), name, SacredFigureKind::Deity, epithet, sphere, DeityRank::Supreme)];
            let lesser_count = rng.int(3.0, 5.0) as usize;
            let mut shuffled: Vec<&str> = PANTHEON_SPHERES.to_vec();
            let mut i = shuffled.len() - 1;
            while i > 0 {
                let j = rng.int(0.0, i as f64) as usize;
                shuffled.swap(i, j);
                i -= 1;
            }
            for i in 0..lesser_count {
                let sphere = shuffled[i];
                let tpl = lesser_deity_template(sphere).unwrap();
                let name = rng.pick(tpl.names).to_string();
                let epithet = *rng.pick(tpl.epithets);
                deities.push(deity(format!("deity-{}", i + 2), name, SacredFigureKind::Deity, epithet, sphere, DeityRank::Lesser));
            }
            deities
        }
    }
}
