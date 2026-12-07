//! Port of packages/generator/src/rural-economy/generate-rural-economy-args.ts.

use crate::core::WorldState;

/// The arguments of `generateRuralEconomy`, as its parts take them.
pub struct GenerateRuralEconomyArgs<'a> {
    pub state: &'a mut WorldState,
}
