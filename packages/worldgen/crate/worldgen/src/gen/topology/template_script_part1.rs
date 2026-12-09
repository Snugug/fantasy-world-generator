//! Port of packages/generator/src/topology/template-script-part1.ts.

use crate::core::{LandmassTemplate, WorldMeta};

/// Part of `runTemplateScript`: `tpl`.
pub fn template_script_template_script_part1(meta: &WorldMeta) -> LandmassTemplate {
    meta.params.template
}
