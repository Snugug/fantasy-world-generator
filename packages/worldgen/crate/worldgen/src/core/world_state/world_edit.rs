//! Hand edits stored with a world's settings (`recipe.edits`): one record per target, in a fixed
//! order, so the same settings and the same edits name the same world.

use serde::ser::SerializeStruct;
use serde::{Deserialize, Serialize};

/// The most `rename` records a list may hold.
pub const MAX_RENAME_EDITS: usize = 4096;
/// The longest name a rename may give, in characters.
pub const MAX_NAME_LENGTH: usize = 64;
/// The longest generated name (`was`) a rename may record, in characters.
pub const MAX_GENERATED_NAME_LENGTH: usize = 256;
/// The most cells one paint record may paint.
pub const MAX_PAINTED_CELLS: usize = 4_194_304;

/// What a `rename` names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RenameEntity {
    Polity,
}

/// One hand edit. A list of them is canonical when the paint record (at most one) comes first and
/// the renames follow by id, each id once.
#[derive(Clone, Debug, PartialEq)]
pub enum WorldEdit {
    /// `biomes[i]` painted on `cells[i]`, for the land whose fingerprint is `land`.
    PaintBiome { land: String, cells: Vec<u32>, biomes: Vec<u8> },
    /// Country `id`, generated as `was`, is named `name`.
    Rename { entity: RenameEntity, id: u32, was: String, name: String },
}

/// What applying a list of edits found: the indexes of the records whose guard failed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EditReport {
    pub orphaned: Vec<u32>,
}

impl Serialize for WorldEdit {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            WorldEdit::PaintBiome { land, cells, biomes } => {
                let mut o = s.serialize_struct("WorldEdit", 4)?;
                o.serialize_field("kind", "paintBiome")?;
                o.serialize_field("land", land)?;
                o.serialize_field("cells", cells)?;
                o.serialize_field("biomes", biomes)?;
                o.end()
            }
            WorldEdit::Rename { entity: RenameEntity::Polity, id, was, name } => {
                let mut o = s.serialize_struct("WorldEdit", 5)?;
                o.serialize_field("kind", "rename")?;
                o.serialize_field("entity", "polity")?;
                o.serialize_field("id", id)?;
                o.serialize_field("was", was)?;
                o.serialize_field("name", name)?;
                o.end()
            }
        }
    }
}

/// Every field of every kind. serde's own tagged enums read fields through `deserialize_any`,
/// where JSB gives every number as `f64`, so the record is read flat and converted.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawEdit {
    kind: String,
    #[serde(default)]
    land: Option<String>,
    #[serde(default)]
    cells: Option<Vec<u32>>,
    #[serde(default)]
    biomes: Option<Vec<u8>>,
    #[serde(default)]
    entity: Option<String>,
    #[serde(default)]
    id: Option<u32>,
    #[serde(default)]
    was: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

impl RawEdit {
    fn into_edit(self) -> Option<WorldEdit> {
        match self.kind.as_str() {
            // A record carries only its own kind's fields.
            "paintBiome" if self.entity.is_none() && self.id.is_none() && self.was.is_none() && self.name.is_none() => {
                Some(WorldEdit::PaintBiome { land: self.land?, cells: self.cells?, biomes: self.biomes? })
            }
            "rename" if self.entity.as_deref() == Some("polity") && self.land.is_none() && self.cells.is_none() && self.biomes.is_none() => {
                Some(WorldEdit::Rename { entity: RenameEntity::Polity, id: self.id?, was: self.was?, name: self.name? })
            }
            _ => None,
        }
    }
}

impl<'de> Deserialize<'de> for WorldEdit {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let raw = RawEdit::deserialize(d)?;
        let kind = raw.kind.clone();
        raw.into_edit().ok_or_else(|| serde::de::Error::custom(format!("not a world edit of kind '{kind}'")))
    }
}

#[cfg(feature = "ts-export")]
impl ts_rs::TS for WorldEdit {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;
    fn ident(_cfg: &ts_rs::Config) -> String {
        "WorldEdit".to_owned()
    }
    fn name(_cfg: &ts_rs::Config) -> String {
        "WorldEdit".to_owned()
    }
    fn inline(_cfg: &ts_rs::Config) -> String {
        "{ kind: \"paintBiome\", land: string, cells: Array<number>, biomes: Array<number>, } \
         | { kind: \"rename\", entity: \"polity\", id: number, was: string, name: string, }"
            .to_owned()
    }
    fn decl(cfg: &ts_rs::Config) -> String {
        format!("type WorldEdit = {};", Self::inline(cfg))
    }
}

fn check_name(was: &str, name: &str) -> Result<(), String> {
    let length = name.chars().count();
    if length == 0 || length > MAX_NAME_LENGTH {
        return Err(format!("a name must have 1 to {MAX_NAME_LENGTH} characters"));
    }
    if was.chars().count() > MAX_GENERATED_NAME_LENGTH {
        return Err(format!("a generated name has at most {MAX_GENERATED_NAME_LENGTH} characters"));
    }
    // Trimmed as JavaScript trims: white space and the byte-order mark.
    let edge = |c: char| c.is_whitespace() || c == '\u{feff}';
    if name.trim_matches(edge) != name || name.chars().any(char::is_control) {
        return Err("a name must be trimmed and have no control characters".to_owned());
    }
    if name == was {
        return Err("a rename must change the name".to_owned());
    }
    Ok(())
}

fn check_paint(land: &str, cells: &[u32], biomes: &[u8]) -> Result<(), String> {
    if land.len() != 16 || !land.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("paint names its land by a 16-digit fingerprint".to_owned());
    }
    if cells.is_empty() || cells.len() > MAX_PAINTED_CELLS || cells.len() != biomes.len() {
        return Err(format!("paint needs one biome for each of its 1 to {MAX_PAINTED_CELLS} cells"));
    }
    if cells.windows(2).any(|w| w[0] >= w[1]) {
        return Err("painted cells must ascend without repeats".to_owned());
    }
    Ok(())
}

/// Whether `edits` is a valid canonical list: at most one paint record, first; then renames by
/// id, each country once, at most `MAX_RENAME_EDITS`; every record well formed.
pub fn validate_edits(edits: &[WorldEdit]) -> Result<(), String> {
    let mut renames = 0usize;
    let mut last_id: Option<u32> = None;
    for (i, edit) in edits.iter().enumerate() {
        match edit {
            WorldEdit::PaintBiome { land, cells, biomes } => {
                if i != 0 {
                    return Err("the paint record must be the only one and come first".to_owned());
                }
                check_paint(land, cells, biomes)?;
            }
            WorldEdit::Rename { id, was, name, .. } => {
                if last_id.is_some_and(|prev| prev >= *id) {
                    return Err("renames must ascend by id, each country once".to_owned());
                }
                last_id = Some(*id);
                renames += 1;
                check_name(was, name)?;
            }
        }
    }
    if renames > MAX_RENAME_EDITS {
        return Err(format!("at most {MAX_RENAME_EDITS} renames"));
    }
    Ok(())
}
