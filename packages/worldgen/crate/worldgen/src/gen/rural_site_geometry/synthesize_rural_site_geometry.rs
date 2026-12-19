//! Port of packages/generator/src/rural-site-geometry/synthesize-rural-site-geometry.ts.

use super::push_ground::rural_site_geometry_push_ground;
use super::synthesize_rural_site_geometry_args::SynthesizeRuralSiteGeometryArgs;
use crate::core::{RealizedRuralSiteGeometry, RuralSite, RuralSiteKind, WorldState};

/// Lazily and deterministically synthesizes detailed vector geometry (`z9..z20`) for a countryside
/// `RuralSite` in quantized local meters (`Int16Array` at `0.25 m` resolution).
pub fn synthesize_rural_site_geometry(state: &WorldState, site: &RuralSite) -> RealizedRuralSiteGeometry {
    let args = SynthesizeRuralSiteGeometryArgs { state, site };
    let mut g = rural_site_geometry_push_ground(args);
    g.rural_site_geometry_build_estate_voronoi();
    match site.kind {
        RuralSiteKind::Farmstead => g.rural_site_geometry_farmstead(),
        RuralSiteKind::OrchardEstate => g.rural_site_geometry_orchard_estate(),
        RuralSiteKind::PastoralRanch => g.synthesize_pastoral_ranch(),
        RuralSiteKind::Mine => g.synthesize_mine(),
        RuralSiteKind::Quarry => g.synthesize_quarry(),
        RuralSiteKind::Saltworks => g.synthesize_saltworks(),
        RuralSiteKind::LoggingCamp => g.synthesize_logging_camp(),
        RuralSiteKind::Watermill => g.synthesize_watermill(),
        RuralSiteKind::Windmill => g.synthesize_windmill(),
        RuralSiteKind::Smelter => g.synthesize_smelter(),
        RuralSiteKind::KilnWorks => g.synthesize_kiln_works(),
        RuralSiteKind::BreweryWinery => g.synthesize_brewery_winery(),
        RuralSiteKind::TanneryDyeworks => g.synthesize_tannery_dyeworks(),
    }
    let bounds = g.rural_site_geometry_bounds();
    RealizedRuralSiteGeometry {
        version: 1,
        site_id: site.id,
        style: site.style,
        style_index: g.style_idx,
        bounds_meters: bounds,
        ground_areas: g.ground_areas,
        water_areas: g.water_areas,
        water_lines: g.water_lines,
        streets: g.streets,
        walls: g.walls,
        buildings: g.buildings,
        labels: g.labels,
    }
}
