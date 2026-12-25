//! Building footprint geometry by architectural archetype, ward land-use building kind
//! resolution, scale-band density targets, and ward bounding-box lookup.

use crate::core::{CityBuildingKind, EconomicSector as Sec, Prng, SettlementEconomy, SettlementScaleBand, TradeGood as G, WardLandUse};
use crate::gen::city::geom_helpers::{
    ellipse_poly, inset_poly, l_shape_poly, point_in_poly, rect_poly, regular_poly, teardrop_poly, u_shape_poly, Pt,
};
use crate::gen::city::style_profiles::{BuildingArchetype, CityStyleProfile};

/// Building target counts `[min, max, ideal]` for a settlement scale band.
pub fn target_range_by_band(band: SettlementScaleBand) -> [f64; 3] {
    match band {
        SettlementScaleBand::Village => [30.0, 80.0, 58.0],
        SettlementScaleBand::Town => [120.0, 350.0, 310.0],
        SettlementScaleBand::City => [400.0, 900.0, 780.0],
        SettlementScaleBand::Metropolis => [900.0, 1800.0, 1050.0],
    }
}

pub struct WardEntryWithBbox {
    pub id: String,
    pub ring: Vec<Pt>,
    pub bbox: [f64; 4],
}

pub fn find_ward_id_at(x: f64, y: f64, ward_entries: &[WardEntryWithBbox]) -> &str {
    for entry in ward_entries {
        let [min_x, min_y, max_x, max_y] = entry.bbox;
        if x < min_x || x > max_x || y < min_y || y > max_y {
            continue;
        }
        if point_in_poly(x, y, &entry.ring) {
            return &entry.id;
        }
    }
    ward_entries.first().map(|e| e.id.as_str()).unwrap_or("ward-0")
}

/// Geometry and classification produced for a single building footprint.
pub struct FootprintGeometry {
    pub ring: Vec<Pt>,
    pub hole: Option<Vec<Pt>>,
    pub kind: CityBuildingKind,
    /// `1 | 2 | 3`.
    pub height_class: u8,
}

fn fg(ring: Vec<Pt>, hole: Option<Vec<Pt>>, kind: CityBuildingKind, height_class: u8) -> FootprintGeometry {
    FootprintGeometry { ring, hole, kind, height_class }
}

/// A building plot: its center, width, depth and turn.
#[derive(Clone, Copy)]
struct Plot {
    cx: f64,
    cy: f64,
    w: f64,
    d: f64,
    angle_rad: f64,
}

/// The footprint of the fantasy archetypes that always take their own shape, or `None` for the
/// courtyard, burgage, longhouse, patio and compound styles.
fn distinctive_footprint(profile: &CityStyleProfile, plot: Plot, height_class: u8, rng: &mut Prng) -> Option<FootprintGeometry> {
    use BuildingArchetype as A;
    use CityBuildingKind as K;
    let Plot { cx, cy, w, d, angle_rad } = plot;
    let arch = profile.archetype;
    if arch == A::GerTent {
        let r = f64::max(4.5, f64::min(w, d) * 0.48);
        return Some(fg(regular_poly(10.0, r, angle_rad, cx, cy), None, K::Tent, 1));
    }
    if arch == A::TurfSmial {
        return Some(fg(ellipse_poly(w * 0.52, d * 0.48, 10.0, angle_rad, cx, cy), None, K::Burrow, 1));
    }
    if arch == A::CanopyDeck {
        let r = f64::max(5.5, f64::min(w, d) * 0.52);
        return Some(fg(regular_poly(8.0, r, angle_rad, cx, cy), None, K::CanopyDeck, 2));
    }
    if arch == A::HiveHex {
        let r = f64::max(5.5, f64::min(w, d) * 0.52);
        let outer = regular_poly(6.0, r, angle_rad, cx, cy);
        let hole = if rng.next_unit() < profile.courtyard_prob { Some(inset_poly(&outer, 0.42, Some([cx, cy]))) } else { None };
        return Some(fg(outer, hole, K::HiveCell, height_class));
    }
    if arch == A::FloraPod {
        return Some(fg(teardrop_poly(w * 1.1, d * 0.9, angle_rad, cx, cy), None, K::FloraPod, height_class));
    }
    if arch == A::ClockworkGear {
        let roll = rng.next_unit();
        if roll < 0.28 {
            return Some(fg(regular_poly(8.0, f64::min(w, d) * 0.5, angle_rad, cx, cy), None, K::ClockworkModule, 2));
        }
        return Some(fg(rect_poly(w, d, angle_rad, cx, cy), None, K::ClockworkModule, height_class));
    }
    if arch == A::CyclopeanMonolith {
        let outer =
            if rng.next_unit() < 0.35 { regular_poly(8.0, w * 0.52, angle_rad, cx, cy) } else { rect_poly(w, d, angle_rad, cx, cy) };
        let hole = if rng.next_unit() < 0.3 { Some(inset_poly(&outer, 0.4, Some([cx, cy]))) } else { None };
        return Some(fg(outer, hole, K::Residential, 3));
    }
    if arch == A::LotusCourt {
        return Some(lotus_court_footprint(plot, height_class, rng));
    }
    if arch == A::TerracedRoomblock {
        return Some(terraced_roomblock_footprint(plot, height_class, rng));
    }
    None
}

/// A lotus court: an octagonal pool house, a broad hall or an L-shaped dock.
fn lotus_court_footprint(plot: Plot, height_class: u8, rng: &mut Prng) -> FootprintGeometry {
    use CityBuildingKind as K;
    let Plot { cx, cy, w, d, angle_rad } = plot;
    let roll = rng.next_unit();
    if roll < 0.38 {
        let outer = regular_poly(8.0, f64::max(w, d) * 0.52, angle_rad, cx, cy);
        let hole = if rng.next_unit() < 0.45 { Some(inset_poly(&outer, 0.42, Some([cx, cy]))) } else { None };
        return fg(outer, hole, K::Dock, 2);
    }
    if roll < 0.72 {
        return fg(rect_poly(w * 1.15, d * 0.85, angle_rad, cx, cy), None, K::Residential, height_class);
    }
    fg(l_shape_poly(w * 1.08, d * 1.02, 0.50, 0.50, angle_rad, cx, cy), None, K::Dock, height_class)
}

/// A terraced roomblock: a round shrine now and then, otherwise a U- or L-shaped block.
fn terraced_roomblock_footprint(plot: Plot, height_class: u8, rng: &mut Prng) -> FootprintGeometry {
    use CityBuildingKind as K;
    let Plot { cx, cy, w, d, angle_rad } = plot;
    if rng.next_unit() < 0.14 {
        return fg(regular_poly(10.0, f64::min(w, d) * 0.44, angle_rad, cx, cy), None, K::Shrine, 1);
    }
    let ring = if rng.next_unit() < 0.4 {
        u_shape_poly(w, d, 0.32, 0.36, angle_rad, cx, cy)
    } else {
        l_shape_poly(w, d, 0.55, 0.55, angle_rad, cx, cy)
    };
    fg(ring, None, K::Residential, height_class)
}

pub fn build_footprint_geometry(
    profile: &CityStyleProfile,
    cx: f64,
    cy: f64,
    w: f64,
    d: f64,
    angle_rad: f64,
    rng: &mut Prng,
) -> FootprintGeometry {
    use BuildingArchetype as A;
    use CityBuildingKind as K;
    let arch = profile.archetype;
    let mut kind = profile.building_kind;
    let height_class: u8 = if rng.next_unit() < 0.18 {
        3
    } else if rng.next_unit() < 0.55 {
        2
    } else {
        1
    };

    if let Some(geom) = distinctive_footprint(profile, Plot { cx, cy, w, d, angle_rad }, height_class, rng) {
        return geom;
    }

    // Courtyard, burgage, longhouse, patio, compound styles
    let roll = rng.next_unit();
    if roll < profile.courtyard_prob {
        let outer = rect_poly(w, d, angle_rad, cx, cy);
        let hole = inset_poly(&outer, 0.42, Some([cx, cy]));
        return fg(outer, Some(hole), kind, height_class);
    }
    if arch == A::BurgageRibbon && roll < 0.42 {
        return fg(l_shape_poly(w, d, 0.52, 0.52, angle_rad, cx, cy), None, kind, height_class);
    }
    if (arch == A::SiheyuanWard || arch == A::KanchaCompound) && roll < 0.88 {
        return fg(u_shape_poly(w, d, 0.28, 0.32, angle_rad, cx, cy), None, kind, height_class);
    }
    if rng.next_unit() < 0.1 {
        kind = K::Commercial;
    } else if rng.next_unit() < 0.08 {
        kind = K::Workshop;
    }
    fg(rect_poly(w, d, angle_rad, cx, cy), None, kind, height_class)
}

pub fn resolve_ward_building_kind(
    base_kind: CityBuildingKind,
    land_use: Option<WardLandUse>,
    economy: &SettlementEconomy,
    rng: &mut Prng,
) -> CityBuildingKind {
    use CityBuildingKind as K;
    // Preserve distinctive fantasy / vernacular residential forms except in explicit craft/industrial/commercial wards
    if base_kind != K::Residential && base_kind != K::Commercial && base_kind != K::Workshop {
        return base_kind;
    }
    let Some(land_use) = land_use else { return base_kind };
    let prod = &economy.production;
    let sectors = &economy.sectors;
    let has_ore = prod.get_or0(G::Ore) > 5.0 || sectors.get_or0(Sec::Mining) >= 0.08 || sectors.get_or0(Sec::Metallurgy) >= 0.08;
    let has_timber = prod.get_or0(G::Timber) > 15.0 || sectors.get_or0(Sec::Forestry) >= 0.08;
    let has_livestock =
        prod.get_or0(G::Livestock) > 5.0 || prod.get_or0(G::Leatherwork) > 1.0 || sectors.get_or0(Sec::Livestock) >= 0.08;
    let r = rng.next_unit();

    match land_use {
        WardLandUse::Artisanal => artisanal_kind(r),
        WardLandUse::Industrial => industrial_kind(r, has_livestock, has_ore, has_timber),
        WardLandUse::Commercial => commercial_kind(r),
        WardLandUse::Maritime => maritime_kind(r),
        _ => base_kind,
    }
}

/// Genuine craft quarter: artisan workshops, forges, bakeries, brewhouses, kilns, and guild storefronts
fn artisanal_kind(r: f64) -> CityBuildingKind {
    use CityBuildingKind as K;
    if r < 0.34 {
        return K::Workshop;
    }
    if r < 0.44 {
        return K::Smithy;
    }
    if r < 0.51 {
        return K::Bakery;
    }
    if r < 0.57 {
        return K::Brewery;
    }
    if r < 0.63 {
        return K::Kiln;
    }
    if r < 0.74 {
        return K::Commercial;
    }
    K::Residential
}

/// Heavy outer industry & storage: warehouses, workshops, kilns, tanneries, forges/smelters, sawmills (economy-gated!)
fn industrial_kind(r: f64, has_livestock: bool, has_ore: bool, has_timber: bool) -> CityBuildingKind {
    use CityBuildingKind as K;
    if r < 0.24 {
        return K::Warehouse;
    }
    if r < 0.40 {
        return K::Workshop;
    }
    if r < 0.48 {
        return K::Kiln;
    }
    if r < 0.55 && has_livestock {
        return K::Tannery;
    }
    if r < 0.61 && has_ore {
        return K::Smelter;
    }
    if r < 0.66 && has_timber {
        return K::Sawmill;
    }
    if r < 0.72 {
        return K::Smithy;
    }
    K::Residential
}

/// A commercial ward: shops, warehouses, bakeries and workshops among the houses.
fn commercial_kind(r: f64) -> CityBuildingKind {
    use CityBuildingKind as K;
    if r < 0.38 {
        return K::Commercial;
    }
    if r < 0.50 {
        return K::Warehouse;
    }
    if r < 0.57 {
        return K::Bakery;
    }
    if r < 0.63 {
        return K::Workshop;
    }
    K::Residential
}

/// A maritime ward: warehouses, chandlers and workshops among the houses.
fn maritime_kind(r: f64) -> CityBuildingKind {
    use CityBuildingKind as K;
    if r < 0.30 {
        return K::Warehouse;
    }
    if r < 0.42 {
        return K::Commercial;
    }
    if r < 0.50 {
        return K::Workshop;
    }
    K::Residential
}
