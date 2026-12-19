//! Port of packages/generator/src/topology/template-script-part1.ts: the template a script runs for.

use crate::core::{LandmassTemplate, WorldMeta};

/// Part of `runTemplateScript`: `tpl`.
pub fn script_template(meta: &WorldMeta) -> LandmassTemplate {
    meta.params.template
}
