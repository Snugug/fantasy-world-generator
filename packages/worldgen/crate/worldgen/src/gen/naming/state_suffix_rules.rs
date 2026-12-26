//! The state-suffix rules of a namebase: which ones a regime draws from, and the weighted pick.

use crate::core::{Namebase, PolityRegime, Prng, StateSuffixRule};

/// `pickWeightedRule`.
pub fn pick_weighted_rule<'a>(rules: &[&'a StateSuffixRule], rng: &mut Prng) -> &'a StateSuffixRule {
    let mut total = 0.0;
    for r in rules {
        total += f64::max(0.0, r.weight.unwrap_or(1.0));
    }
    if total <= 0.0 {
        let &rule = rng.pick(rules);
        return rule;
    }
    let mut roll = rng.next_unit() * total;
    for r in rules {
        roll -= f64::max(0.0, r.weight.unwrap_or(1.0));
        if roll <= 0.0 {
            return r;
        }
    }
    rules[rules.len() - 1]
}

/// The state-suffix rules a regime's names draw from.
pub(super) struct SuffixRules<'a> {
    /// The rules that hold under any regime.
    pub(super) unconditional_rules: Vec<&'a StateSuffixRule>,
    /// The rules written for the regime, else the unconditional ones, else `ia_rule` alone.
    pub(super) pool: Vec<&'a StateSuffixRule>,
}

/// Sorts the namebase's state-suffix rules for `regime`, falling back on `ia_rule`.
pub(super) fn regime_suffix_rules<'a>(base: &'a Namebase, regime: PolityRegime, ia_rule: &'a StateSuffixRule) -> SuffixRules<'a> {
    let regime_rules: Vec<&StateSuffixRule> = base
        .state_suffix_rules
        .iter()
        .filter(|r| r.regimes.as_ref().is_some_and(|g| !g.is_empty() && g.contains(&regime)))
        .collect();
    let unconditional_rules: Vec<&StateSuffixRule> =
        base.state_suffix_rules.iter().filter(|r| r.regimes.as_ref().is_none_or(|g| g.is_empty())).collect();
    let pool: Vec<&StateSuffixRule> = if !regime_rules.is_empty() {
        regime_rules
    } else if !unconditional_rules.is_empty() {
        unconditional_rules.clone()
    } else {
        vec![ia_rule]
    };
    SuffixRules { unconditional_rules, pool }
}
