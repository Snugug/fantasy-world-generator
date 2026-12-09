//! Port of packages/generator/src/rural-economy/describe-rural-site-args.ts.

use crate::core::{AgrarianRegime, ArchitecturalStyle, Biome, RuralSiteKind};

/// The arguments of `describeRuralSite`, as its parts take them.
#[derive(Clone, Copy, Debug)]
pub struct DescribeRuralSiteArgs {
    pub kind: RuralSiteKind,
    pub regime: AgrarianRegime,
    pub biome: Biome,
    pub style: ArchitecturalStyle,
    pub elev: f64,
    pub temp_c: f64,
    pub seismic: f64,
    pub on_coast: bool,
    pub has_tectonics: bool,
    pub roll: f64,
}
