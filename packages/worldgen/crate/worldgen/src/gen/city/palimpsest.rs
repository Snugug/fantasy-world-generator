//! Port of packages/generator/src/city/palimpsest.ts.
//!
//! The TS returns an object of closures over the resolved values; here they are the fields of
//! `CityPalimpsest` and its methods. Ward arguments (`Pick<Ward, ...>`) are always settlement wards.

use super::style_profiles::{city_style_profiles, CityStyleProfile};
use crate::core::{
    resolve_landmark_palimpsest_style, ArchitecturalStyle, ArchitectureLayeringMode, InstitutionKind, Settlement,
    SettlementArchitecture, Ward, WardCultureTag, WorldState,
};
use crate::gen::architectural_styles::{get_architectural_style_spec, ArchitecturalStyleSpec};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug)]
pub struct ResolvedBuildingStyle {
    pub style: ArchitecturalStyle,
    pub style_index: u32,
    pub profile: &'static CityStyleProfile,
}

#[derive(Clone, Debug)]
pub struct CityPalimpsest {
    pub primary_style: ArchitecturalStyle,
    pub primary_style_index: u32,
    pub primary_style_spec: &'static ArchitecturalStyleSpec,
    pub primary_profile: &'static CityStyleProfile,
    pub substrate_style: Option<ArchitecturalStyle>,
    pub substrate_style_index: Option<u32>,
    pub substrate_style_spec: Option<&'static ArchitecturalStyleSpec>,
    pub substrate_profile: Option<&'static CityStyleProfile>,
    pub layering_mode: ArchitectureLayeringMode,
    pub max_enclosure_rank: u32,
    pub foreign_style_by_ward_id: BTreeMap<String, ArchitecturalStyle>,
    street_style_val: ArchitecturalStyle,
    street_style_idx: u32,
    street_style_spec_val: &'static ArchitecturalStyleSpec,
    street_profile_val: &'static CityStyleProfile,
    wall_style_val: ArchitecturalStyle,
    wall_style_idx: u32,
    wall_style_spec_val: &'static ArchitecturalStyleSpec,
    wall_profile_val: &'static CityStyleProfile,
    syncretic_base_share: f64,
    seed_mix: u32,
    normalized_arch: SettlementArchitecture,
}

/// `styleIndexOf(style)`: `Math.max(0, ARCHITECTURAL_STYLES.indexOf(style))`.
pub fn style_index_of(style: ArchitecturalStyle) -> u32 {
    ArchitecturalStyle::ALL.iter().position(|s| *s == style).unwrap_or(0) as u32
}

/// A style with its index, its spec and its city profile.
type StyleRouting = (ArchitecturalStyle, u32, &'static ArchitecturalStyleSpec, &'static CityStyleProfile);

/// The index, spec and city profile that go with a style.
fn style_routing(style: ArchitecturalStyle) -> StyleRouting {
    (style, style_index_of(style), get_architectural_style_spec(style), city_style_profiles(style))
}

/// The style of each foreign-quarter ward: that of the ward's own culture.
fn foreign_quarter_styles(state: &WorldState, settlement: &Settlement) -> BTreeMap<String, ArchitecturalStyle> {
    let mut foreign_style_by_ward_id: BTreeMap<String, ArchitecturalStyle> = BTreeMap::new();
    if !settlement.wards.is_empty() && !state.cultures.is_empty() {
        for w in &settlement.wards {
            if w.culture_tag == Some(WardCultureTag::ForeignQuarter) {
                if let Some(cid) = w.culture_id {
                    // `new Map(cultures.map(c => [c.id, c]))`: the last culture with the id wins.
                    if let Some(cult) = state.cultures.iter().rev().find(|c| c.id == cid) {
                        foreign_style_by_ward_id.insert(w.id.clone(), cult.architectural_style);
                    }
                }
            }
        }
    }
    foreign_style_by_ward_id
}

/// The styles the streets and the walls are drawn in: the substrate's where the layering mode
/// keeps that layer from the older city, else the primary style.
fn street_and_wall_routing(
    primary_style: ArchitecturalStyle,
    substrate_style: Option<ArchitecturalStyle>,
    layering_mode: ArchitectureLayeringMode,
) -> (StyleRouting, StyleRouting) {
    use ArchitectureLayeringMode as L;
    let use_sub_for_streets = substrate_style.is_some()
        && (layering_mode == L::ConquestOverlay || layering_mode == L::DualCity || layering_mode == L::ReoccupiedRuin);
    let use_sub_for_walls =
        substrate_style.is_some() && (layering_mode == L::ConquestOverlay || layering_mode == L::ReoccupiedRuin);
    let street = style_routing(if use_sub_for_streets { substrate_style.unwrap() } else { primary_style });
    let wall = style_routing(if use_sub_for_walls { substrate_style.unwrap() } else { primary_style });
    (street, wall)
}

/// The share of buildings in the substrate style where the two cultures have merged, from the
/// substrate culture's share of the town (0.4 when unknown), kept within 0.32..0.5.
fn syncretic_base_share_of(settlement: &Settlement, arch: &SettlementArchitecture) -> f64 {
    let raw_syncretic_share = match (arch.substrate_culture_id, &settlement.culture_shares) {
        (Some(id), Some(shares)) => shares.get_num(id as f64).copied().unwrap_or(0.4),
        _ => 0.4,
    };
    f64::max(0.32, f64::min(0.5, raw_syncretic_share))
}

/// Resolves per-layer architectural style/profile/spec routing for street-level city synthesis.
/// Honors outside-in `enclosureRank` (0 = Outer Sprawl, maxEnclosureRank = Upper Ward) and
/// `foreign-quarter` ward overrides.
pub fn resolve_city_palimpsest(
    state: &WorldState,
    settlement: &Settlement,
    primary_style: ArchitecturalStyle,
) -> CityPalimpsest {
    let arch = settlement.architecture.clone().unwrap_or(SettlementArchitecture {
        primary_style,
        substrate_style: None,
        substrate_culture_id: None,
        layering_mode: ArchitectureLayeringMode::Native,
    });
    let resolved_primary = arch.primary_style;
    let primary_style_index = style_index_of(resolved_primary);
    let primary_style_spec = get_architectural_style_spec(resolved_primary);
    let primary_profile = city_style_profiles(resolved_primary);

    let has_valid_substrate = arch.layering_mode != ArchitectureLayeringMode::Native
        && arch.substrate_style.is_some()
        && arch.substrate_style != Some(resolved_primary);

    let substrate_style = if has_valid_substrate { arch.substrate_style } else { None };
    let substrate_style_index = substrate_style.map(style_index_of);
    let substrate_style_spec = substrate_style.map(get_architectural_style_spec);
    let substrate_profile = substrate_style.map(city_style_profiles);

    let layering_mode = if has_valid_substrate { arch.layering_mode } else { ArchitectureLayeringMode::Native };
    let max_enclosure_rank =
        settlement.wards.iter().fold(0u32, |max, w| if w.enclosure_rank > max { w.enclosure_rank } else { max });

    let foreign_style_by_ward_id = foreign_quarter_styles(state, settlement);
    let ((street_style_val, street_style_idx, street_style_spec_val, street_profile_val), wall_routing) =
        street_and_wall_routing(resolved_primary, substrate_style, layering_mode);
    let (wall_style_val, wall_style_idx, wall_style_spec_val, wall_profile_val) = wall_routing;

    let syncretic_base_share = syncretic_base_share_of(settlement, &arch);
    let seed_mix = if settlement.city_seed != 0 { settlement.city_seed } else { 1 };

    let normalized_arch = SettlementArchitecture {
        primary_style: resolved_primary,
        substrate_style,
        substrate_culture_id: arch.substrate_culture_id,
        layering_mode,
    };

    CityPalimpsest {
        primary_style: resolved_primary,
        primary_style_index,
        primary_style_spec,
        primary_profile,
        substrate_style,
        substrate_style_index,
        substrate_style_spec,
        substrate_profile,
        layering_mode,
        max_enclosure_rank,
        foreign_style_by_ward_id,
        street_style_val,
        street_style_idx,
        street_style_spec_val,
        street_profile_val,
        wall_style_val,
        wall_style_idx,
        wall_style_spec_val,
        wall_profile_val,
        syncretic_base_share,
        seed_mix,
        normalized_arch,
    }
}

impl CityPalimpsest {
    pub fn street_style(&self) -> ArchitecturalStyle {
        self.street_style_val
    }
    pub fn street_style_index(&self) -> u32 {
        self.street_style_idx
    }
    pub fn street_style_spec(&self) -> &'static ArchitecturalStyleSpec {
        self.street_style_spec_val
    }
    pub fn street_profile(&self) -> &'static CityStyleProfile {
        self.street_profile_val
    }
    pub fn wall_style(&self) -> ArchitecturalStyle {
        self.wall_style_val
    }
    pub fn wall_style_index(&self) -> u32 {
        self.wall_style_idx
    }
    pub fn wall_style_spec(&self) -> &'static ArchitecturalStyleSpec {
        self.wall_style_spec_val
    }
    pub fn wall_profile(&self) -> &'static CityStyleProfile {
        self.wall_profile_val
    }

    pub fn ward_style(&self, ward: &Ward, ward_index: usize) -> ArchitecturalStyle {
        if let Some(foreign) = self.foreign_style_by_ward_id.get(&ward.id) {
            return *foreign;
        }
        let resolved_primary = self.primary_style;
        let Some(substrate) = self.substrate_style else { return resolved_primary };
        use ArchitectureLayeringMode as L;
        if self.layering_mode == L::Native || self.layering_mode == L::ReoccupiedRuin {
            return resolved_primary;
        }
        if self.layering_mode == L::ConquestOverlay {
            let is_inner_core = ward.culture_tag == Some(WardCultureTag::OldTown)
                || (if self.max_enclosure_rank > 0 { ward.enclosure_rank > 0 } else { ward_index == 0 });
            return if is_inner_core { substrate } else { resolved_primary };
        }
        if self.layering_mode == L::DualCity {
            let is_citadel = ward.culture_tag == Some(WardCultureTag::CitadelEnclave)
                || (self.max_enclosure_rank > 0
                    && ward.enclosure_rank == self.max_enclosure_rank
                    && (ward.land_use == crate::core::WardLandUse::Civic
                        || ward.land_use == crate::core::WardLandUse::Military));
            return if is_citadel { resolved_primary } else { substrate };
        }
        // syncretic: ~65% primaryStyle, ~35% substrateStyle deterministically across wards
        if ward_index % 3 == 1 {
            substrate
        } else {
            resolved_primary
        }
    }
    pub fn ward_style_index(&self, ward: &Ward, idx: usize) -> u32 {
        style_index_of(self.ward_style(ward, idx))
    }
    pub fn ward_style_spec(&self, ward: &Ward, idx: usize) -> &'static ArchitecturalStyleSpec {
        get_architectural_style_spec(self.ward_style(ward, idx))
    }

    /// `buildingStyle(ward, wardIndex, xMeters, yMeters, buildingSeq)`.
    pub fn building_style(
        &self,
        ward: Option<&Ward>,
        ward_index: f64,
        x_meters: f64,
        y_meters: f64,
        building_seq: f64,
    ) -> ResolvedBuildingStyle {
        if let Some(w) = ward {
            if let Some(&foreign) = self.foreign_style_by_ward_id.get(&w.id) {
                return ResolvedBuildingStyle {
                    style: foreign,
                    style_index: style_index_of(foreign),
                    profile: city_style_profiles(foreign),
                };
            }
        }
        if self.layering_mode == ArchitectureLayeringMode::Syncretic {
            if let (Some(substrate), Some(substrate_profile), Some(substrate_index)) =
                (self.substrate_style, self.substrate_profile, self.substrate_style_index)
            {
                
                let seed_mix = self.seed_mix as i32;
                let gx = (x_meters / 52.0).floor();
                let gy = (y_meters / 52.0).floor();
                let mut pocket = ((((gx as i64 as i32) ^ (0x9e3779b1u32 as i32)) as f64) as i64 as i32).wrapping_mul((0x85ebca6bu32 as f64) as i64 as i32)
                    ^ ((((gy as i64 as i32) ^ (0xc2b2ae35u32 as i32)) as f64) as i64 as i32).wrapping_mul((0x27d4eb2d as f64) as i64 as i32)
                    ^ seed_mix;
                pocket = (((pocket ^ ((pocket as u32 >> 15) as i32)) as f64) as i64 as i32).wrapping_mul((0x735a2d97 as f64) as i64 as i32);
                let pocket_val = ((pocket ^ ((pocket as u32 >> 16) as i32)) as u32) as f64 / 4294967296.0;

                let mut local =
                    (((((building_seq + 1.0) as i64 as i32) ^ seed_mix) as f64) as i64 as i32).wrapping_mul((0x9e3779b1u32 as f64) as i64 as i32);
                local = (((local ^ ((local as u32 >> 13) as i32)) as f64) as i64 as i32).wrapping_mul((0x85ebca6bu32 as f64) as i64 as i32);
                let local_val = ((local ^ ((local as u32 >> 16) as i32)) as u32) as f64 / 4294967296.0;

                let score = pocket_val * 0.65 + local_val * 0.35;
                let threshold = if (ward_index % 3.0) == 1.0 {
                    f64::min(0.68, self.syncretic_base_share + 0.18)
                } else {
                    self.syncretic_base_share
                };
                if score < threshold {
                    return ResolvedBuildingStyle { style: substrate, style_index: substrate_index, profile: substrate_profile };
                }
                return ResolvedBuildingStyle {
                    style: self.primary_style,
                    style_index: self.primary_style_index,
                    profile: self.primary_profile,
                };
            }
        }
        let resolved = match ward {
            Some(w) => self.ward_style(w, ward_index as usize),
            None => self.primary_style,
        };
        ResolvedBuildingStyle { style: resolved, style_index: style_index_of(resolved), profile: city_style_profiles(resolved) }
    }

    pub fn landmark_style(&self, kind: InstitutionKind, ward: Option<&Ward>) -> ArchitecturalStyle {
        resolve_landmark_palimpsest_style(&self.normalized_arch, kind, ward)
    }
    pub fn landmark_style_index(&self, kind: InstitutionKind, ward: Option<&Ward>) -> u32 {
        style_index_of(self.landmark_style(kind, ward))
    }
    pub fn landmark_style_spec(&self, kind: InstitutionKind, ward: Option<&Ward>) -> &'static ArchitecturalStyleSpec {
        get_architectural_style_spec(self.landmark_style(kind, ward))
    }
}
