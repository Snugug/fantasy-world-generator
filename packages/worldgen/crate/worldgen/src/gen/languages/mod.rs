//! Port of packages/generator/src/languages.ts (barrel) and the languages/ directory.
//!
//! Ported so far: `seedLanguages` and `resolveCultureLanguageNamebase`. The projection and
//! recompute passes belong to later stages.

pub mod resolve_culture_language_namebase;
pub mod retain_with_ancestors;
pub mod seed_languages;
pub mod step3;

pub use resolve_culture_language_namebase::resolve_culture_language_namebase;
pub use seed_languages::seed_languages;
