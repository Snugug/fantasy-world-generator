//! Port of packages/generator/src/rural-site-geometry/synthesize-rural-site-geometry.ts.

use super::build_estate_voronoi::BuildingShape;
use super::fence_material_for_style::to_world;
use super::push_ground::rural_site_geometry_push_ground;
use super::synthesize_rural_site_geometry_args::SynthesizeRuralSiteGeometryArgs;
use crate::core::{
    ArchitecturalStyle, CityBuildingKind as BK, CityGroundKind as GK, CityWaterKind, RealizedRuralSiteGeometry, RuralSite,
    RuralSiteKind, TradeGood, WorldState,
};
use crate::gen::city::cadastral_fields::resolve_parcel_produce;
use crate::gen::city::geom_helpers::{rect_poly, regular_poly};
use fmg_js::math;
use std::f64::consts::PI;

/// Lazily and deterministically synthesizes detailed vector geometry (`z9..z20`) for a countryside
/// `RuralSite` in quantized local meters (`Int16Array` at `0.25 m` resolution).
pub fn synthesize_rural_site_geometry(state: &WorldState, site: &RuralSite) -> RealizedRuralSiteGeometry {
    let args = SynthesizeRuralSiteGeometryArgs { state, site };
    let mut g = rural_site_geometry_push_ground(args);
    g.rural_site_geometry_build_estate_voronoi();
    let (r, ang, cos_a, sin_a) = (g.r, g.ang, g.cos_a, g.sin_a);
    let primary_good = g.primary_good;
    let site_type_label = g.site_type_label;
    let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
    use BuildingShape as Sh;
    match site.kind {
        RuralSiteKind::Farmstead => {
            g.rural_site_geometry_farmstead();
        }

        RuralSiteKind::OrchardEstate => {
            g.rural_site_geometry_orchard_estate();
        }

        RuralSiteKind::PastoralRanch => {
            let lane_a = w(-r * 1.15, -14.0);
            let lane_b = w(r * 1.15, -14.0);
            g.push_lane(&[lane_a, lane_b], 3.2, 11.0);
            let cells = g.build_estate_voronoi(44.0, r * 1.12, lane_a, lane_b, 2.5);
            let sp_lower = site.specialty.to_lowercase();
            let has = |s: &str| sp_lower.contains(s);
            let ranch_pasture_label = if has("horse") {
                "Horse Pasture"
            } else if has("alpaca") {
                "Alpaca Pasture"
            } else if has("sheep") || has("wool") || has("mutton") {
                "Sheep Pasture"
            } else if has("dairy") || has("milk") || has("cheese") {
                "Dairy Pasture"
            } else if has("reindeer") || has("venison") {
                "Reindeer Range"
            } else {
                "Cattle Pasture"
            };
            for (idx, poly) in cells.iter().enumerate() {
                let is_hay = idx % 5 == 4;
                g.push_ground(
                    poly,
                    GK::Pasture,
                    (idx % 4) as f64,
                    9.0,
                    Some(if is_hay { "Hay Meadow" } else { ranch_pasture_label }),
                    Some(if is_hay { TradeGood::Livestock } else { primary_good.unwrap_or(TradeGood::Livestock) }),
                    Some(if is_hay { "Meadow" } else { "Pasture" }),
                );
                g.push_enclosure(poly, 1.3, 12.0);
            }
            let [px, py] = w(-12.0, 42.0);
            g.push_water_area(&regular_poly(10.0, 14.0, 0.0, px, py), CityWaterKind::Pond, 11.0);
            // Stockyard pen, hay barn, shearing/dairy shed, steading house
            g.push_parcel(0.0, -14.0, 62.0, 40.0, GK::IndustrialYard, 1.0, true, 0.0, Some("Stockyard"), primary_good, Some("Stockyard"));
            g.push_building(-16.0, -10.0, 24.0, 13.0, BK::Barn, Sh::Rect, 2, 1.0, 0.0);
            g.push_building(15.0, -8.0, 18.0, 12.0, BK::Barn, Sh::L, 2, 2.0, 0.0);
            g.push_building(
                2.0,
                -26.0,
                16.0,
                11.0,
                BK::Residential,
                if site.style == ArchitecturalStyle::Nomadic { Sh::Round } else { Sh::Rect },
                1,
                0.0,
                0.0,
            );
        }

        RuralSiteKind::Mine => {
            // Stepped open excavation / adit apron + tailings yard + ore-washing sluice + headframe & smelter
            let mine_pit_label = format!("{} Workings", site.specialty);
            g.push_parcel(-38.0, 16.0, 128.0, 96.0, GK::QuarryPit, 1.0, false, 0.0, Some(&mine_pit_label), primary_good, Some(site_type_label));
            g.push_parcel(-46.0, 20.0, 74.0, 54.0, GK::QuarryPit, 2.0, false, 0.0, Some(&mine_pit_label), primary_good, Some(site_type_label));
            g.push_parcel(58.0, 0.0, 108.0, 86.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Mine Yard"), primary_good, Some(site_type_label));
            g.push_lane(&[w(-30.0, 0.0), w(r * 0.85, 0.0)], 4.0, 10.0);
            g.push_water_line(&[w(20.0, -48.0), w(96.0, -48.0)], CityWaterKind::Canal, 3.6, 11.0);
            g.push_building(18.0, 10.0, 20.0, 16.0, BK::MineHead, Sh::Rect, 3, 2.0, 0.0);
            g.push_building(56.0, 14.0, 24.0, 16.0, BK::Smelter, Sh::L, 2, 3.0, 0.0);
            g.push_building(56.0, -16.0, 20.0, 12.0, BK::Warehouse, Sh::Rect, 2, 1.0, 0.0);
            g.push_building(86.0, 8.0, 13.0, 10.0, BK::Residential, Sh::Rect, 1, 0.0, 0.0);
            g.push_building(86.0, -12.0, 13.0, 10.0, BK::Residential, Sh::Rect, 1, 0.0, 0.0);
        }

        RuralSiteKind::Quarry => {
            // Concentric stepped quarry benches + stone-cutting yard + haul track
            let q_label = format!("{} Quarry", site.specialty);
            let stone = Some(TradeGood::Stone);
            g.push_parcel(-22.0, 12.0, 152.0, 114.0, GK::QuarryPit, 0.0, false, 0.0, Some(&q_label), stone, Some("Quarry"));
            g.push_parcel(-26.0, 14.0, 106.0, 76.0, GK::QuarryPit, 1.0, false, 0.0, Some(&q_label), stone, Some("Quarry"));
            g.push_parcel(-30.0, 16.0, 60.0, 42.0, GK::QuarryPit, 2.0, false, 0.0, Some(&q_label), stone, Some("Quarry"));
            g.push_parcel(82.0, -10.0, 82.0, 68.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Cutting Yard"), stone, Some("Quarry"));
            g.push_lane(&[w(35.0, -10.0), w(r * 0.88, -10.0)], 4.2, 10.0);
            g.push_building(72.0, 6.0, 24.0, 13.0, BK::Workshop, Sh::Rect, 2, 1.0, 0.0);
            g.push_building(74.0, -20.0, 18.0, 12.0, BK::Warehouse, Sh::Rect, 2, 2.0, 0.0);
            g.push_building(102.0, -6.0, 13.0, 10.0, BK::Residential, Sh::Rect, 1, 0.0, 0.0);
        }

        RuralSiteKind::Saltworks => {
            // Geometric grid of rectangular brine evaporation pans + feeder canals + salt storehouse
            let cols = 4;
            let rows = 3;
            let pan_w = 46.0;
            let pan_h = 34.0;
            let pan_label = if site.site_context.on_coast { "Sea Salt Pans" } else { "Brine Salt Pans" };
            for rr in 0..rows {
                for c in 0..cols {
                    let lx = -96.0 + c as f64 * (pan_w + 6.0);
                    let ly = -44.0 + rr as f64 * (pan_h + 6.0);
                    g.push_parcel(
                        lx,
                        ly,
                        pan_w,
                        pan_h,
                        GK::SaltPan,
                        ((rr + c) % 4) as f64,
                        false,
                        0.0,
                        Some(pan_label),
                        Some(TradeGood::Salt),
                        Some("Saltworks"),
                    );
                }
            }
            g.push_water_line(&[w(-130.0, -24.0), w(120.0, -24.0)], CityWaterKind::Canal, 4.0, 10.0);
            g.push_water_line(&[w(-130.0, 16.0), w(120.0, 16.0)], CityWaterKind::Canal, 4.0, 10.0);
            g.push_parcel(112.0, 0.0, 56.0, 68.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Salt Yard"), Some(TradeGood::Salt), Some("Saltworks"));
            g.push_building(110.0, 14.0, 24.0, 14.0, BK::Warehouse, Sh::Rect, 2, 0.0, 0.0);
            g.push_building(110.0, -14.0, 18.0, 12.0, BK::Kiln, Sh::Rect, 2, 2.0, 0.0);
        }

        RuralSiteKind::LoggingCamp => {
            let is_charcoal = site.specialty.to_lowercase().contains("charcoal");
            g.push_parcel(
                0.0,
                0.0,
                118.0,
                76.0,
                GK::IndustrialYard,
                1.0,
                true,
                0.0,
                Some(if is_charcoal { "Charcoal Yard" } else { "Timber Yard" }),
                Some(TradeGood::Timber),
                Some(site_type_label),
            );
            g.push_lane(&[w(-r * 0.8, 0.0), w(r * 0.8, 0.0)], 3.8, 11.0);
            // Surrounding managed woodland & circular charcoal clamps
            for i in 0..10 {
                let ta = (i as f64 / 10.0) * PI * 2.0 + 0.15;
                let dist = r * (0.58 + (i % 2) as f64 * 0.16);
                let [wx, wy] = w(math::cos(ta) * dist, math::sin(ta) * dist * 0.78);
                let radius = g.rng.range(16.0, 24.0);
                g.push_ground(&regular_poly(8.0, radius, ta, wx, wy), GK::CanopyZone, 3.0, 10.0, None, None, None);
            }
            if !is_charcoal {
                g.push_building(-24.0, 8.0, 28.0, 13.0, BK::Sawmill, Sh::Rect, 2, 1.0, 0.0);
            } else {
                g.push_building(-24.0, 8.0, 14.0, 14.0, BK::Kiln, Sh::Round, 2, 3.0, 0.0);
            }
            g.push_building(16.0, 12.0, 22.0, 12.0, BK::Warehouse, Sh::Rect, 2, 2.0, 0.0);
            g.push_building(24.0, -14.0, 12.0, 12.0, BK::Kiln, Sh::Round, 1, 3.0, 0.0);
            g.push_building(4.0, -16.0, 12.0, 12.0, BK::Kiln, Sh::Round, 1, 3.0, 0.0);
            g.push_building(-26.0, -16.0, 16.0, 11.0, BK::Residential, Sh::Rect, 1, 0.0, 0.0);
        }

        RuralSiteKind::Watermill => {
            // Millrace diversion + millpond + wheelhouse straddling the leat + adjacent yard/meadow
            g.push_water_line(
                &[w(-r * 0.85, -8.0), w(-36.0, 12.0), w(36.0, 12.0), w(r * 0.85, -8.0)],
                CityWaterKind::Canal,
                7.5,
                10.0,
            );
            let [mpx, mpy] = w(-58.0, 14.0);
            g.push_water_area(&regular_poly(12.0, 22.0, ang, mpx, mpy), CityWaterKind::Pond, 10.0);
            g.push_parcel(10.0, -24.0, 72.0, 48.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Mill Yard"), primary_good, Some(site_type_label));
            g.push_parcel(10.0, 62.0, 124.0, 56.0, GK::Pasture, 1.0, true, 0.0, Some("Mill Meadow"), Some(TradeGood::Livestock), Some("Water-meadow"));
            g.push_lane(&[w(-30.0, -28.0), w(r * 0.82, -28.0)], 3.5, 11.0);
            g.push_building(0.0, 4.0, 24.0, 15.0, if site_type_label == "Sawmill" { BK::Sawmill } else { BK::Mill }, Sh::L, 3, 1.0, 0.0);
            g.push_building(28.0, -22.0, 18.0, 12.0, if site_type_label == "Watermill" { BK::Granary } else { BK::Barn }, Sh::Rect, 2, 2.0, 0.0);
            g.push_building(-12.0, -24.0, 15.0, 11.0, BK::Residential, Sh::Rect, 2, 0.0, 0.0);
        }

        RuralSiteKind::Windmill => {
            // Flanking grain strips + circular mound + tower/post windmill + miller's cottage & granary
            let mill_crop = resolve_parcel_produce(GK::Field, site.regime, site.style, g.biome, g.temp_c, g.precip, 0.25, None);
            for i in -2i32..=2 {
                if i == 0 {
                    continue;
                }
                let fi = i as f64;
                let grain = Some(TradeGood::Grain);
                g.push_parcel(fi * 48.0, 66.0, 40.0, 88.0, GK::Field, ((i + 3) % 4) as f64, false, 0.0, Some(mill_crop.label), grain, Some(mill_crop.form));
                g.push_parcel(fi * 48.0, -66.0, 40.0, 88.0, GK::Field, ((i + 4) % 4) as f64, false, 0.0, Some(mill_crop.label), grain, Some(mill_crop.form));
            }
            let [mx, my] = w(0.0, 0.0);
            g.push_ground(&regular_poly(12.0, 24.0, ang, mx, my), GK::Terrace, 1.0, 10.0, Some("Mill Mound"), Some(TradeGood::Grain), Some("Windmill"));
            g.push_lane(&[w(0.0, -18.0), w(r * 0.78, -18.0)], 3.4, 11.0);
            g.push_building(0.0, 0.0, 17.0, 17.0, BK::Mill, Sh::Oct, 3, 2.0, 0.0);
            g.push_building(36.0, -12.0, 16.0, 11.0, BK::Residential, Sh::Rect, 2, 0.0, 0.0);
            g.push_building(38.0, 10.0, 20.0, 12.0, BK::Granary, Sh::Rect, 2, 1.0, 0.0);
        }

        RuralSiteKind::Smelter => {
            g.push_parcel(0.0, 0.0, 126.0, 86.0, GK::IndustrialYard, 2.0, true, 0.0, Some("Foundry Yard"), Some(TradeGood::Metalware), Some("Smelter"));
            g.push_lane(&[w(-r * 0.8, -24.0), w(r * 0.8, -24.0)], 4.0, 11.0);
            g.push_building(-26.0, 12.0, 26.0, 18.0, BK::Smelter, Sh::U, 3, 3.0, 0.0);
            g.push_building(16.0, 14.0, 22.0, 14.0, BK::Smithy, Sh::Rect, 2, 2.0, 0.0);
            g.push_building(-24.0, -18.0, 22.0, 12.0, BK::Warehouse, Sh::Rect, 2, 1.0, 0.0);
            g.push_building(22.0, -16.0, 14.0, 14.0, BK::Kiln, Sh::Round, 2, 3.0, 0.0);
            g.push_building(44.0, -16.0, 14.0, 14.0, BK::Kiln, Sh::Round, 2, 3.0, 0.0);
        }

        RuralSiteKind::KilnWorks => {
            g.push_parcel(-68.0, 8.0, 88.0, 72.0, GK::QuarryPit, 1.0, false, 0.0, Some("Clay Pit"), primary_good, Some(site_type_label));
            g.push_parcel(34.0, 0.0, 114.0, 84.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Kiln Yard"), primary_good, Some(site_type_label));
            g.push_lane(&[w(-10.0, -34.0), w(r * 0.82, -34.0)], 3.8, 11.0);
            // Updraft bottle kilns or climbing dragon kiln
            if site.style == ArchitecturalStyle::EastAsian {
                g.push_building(16.0, 16.0, 46.0, 12.0, BK::Kiln, Sh::Rect, 3, 3.0, 0.0);
            } else {
                g.push_building(8.0, 16.0, 15.0, 15.0, BK::Kiln, Sh::Round, 3, 3.0, 0.0);
                g.push_building(32.0, 16.0, 15.0, 15.0, BK::Kiln, Sh::Round, 3, 3.0, 0.0);
                g.push_building(56.0, 16.0, 15.0, 15.0, BK::Kiln, Sh::Round, 2, 3.0, 0.0);
            }
            g.push_building(26.0, -14.0, 34.0, 13.0, BK::Workshop, Sh::Rect, 2, 1.0, 0.0);
            g.push_building(64.0, -12.0, 18.0, 12.0, BK::Warehouse, Sh::Rect, 1, 2.0, 0.0);
        }

        RuralSiteKind::BreweryWinery => {
            let sp_lower = site.specialty.to_lowercase();
            if sp_lower.contains("wine") {
                let wine = Some(TradeGood::Wine);
                g.push_parcel(-76.0, 46.0, 98.0, 74.0, GK::Orchard, 1.0, true, 0.0, Some("Wine Vineyard"), wine, Some("Vineyard"));
                g.push_parcel(76.0, 46.0, 98.0, 74.0, GK::Orchard, 0.0, true, 0.0, Some("Wine Vineyard"), wine, Some("Vineyard"));
            } else if sp_lower.contains("cider") {
                let cider = Some(TradeGood::Cider);
                g.push_parcel(-76.0, 46.0, 98.0, 74.0, GK::Orchard, 1.0, true, 0.0, Some("Apple Orchard"), cider, Some("Orchard"));
                g.push_parcel(76.0, 46.0, 98.0, 74.0, GK::Orchard, 0.0, true, 0.0, Some("Apple Orchard"), cider, Some("Orchard"));
            } else {
                g.push_parcel(-76.0, 46.0, 98.0, 74.0, GK::Orchard, 1.0, true, 0.0, Some("Hop Yard"), Some(TradeGood::Spirits), Some("Hop yard"));
                g.push_parcel(76.0, 46.0, 98.0, 74.0, GK::Field, 0.0, true, 0.0, Some("Barley"), Some(TradeGood::Grain), Some("Open-field strip"));
            }
            g.push_parcel(0.0, -18.0, 88.0, 56.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Brewhouse Court"), primary_good, Some(site_type_label));
            g.push_lane(&[w(-r * 0.78, -42.0), w(r * 0.78, -42.0)], 3.8, 11.0);
            g.push_building(-16.0, -14.0, 28.0, 16.0, BK::Brewery, Sh::L, 3, 1.0, 0.0);
            g.push_building(20.0, -12.0, 24.0, 14.0, BK::Warehouse, Sh::Rect, 2, 2.0, 0.0);
            g.push_building(0.0, -34.0, 16.0, 11.0, BK::Residential, Sh::Rect, 2, 0.0, 0.0);
        }

        RuralSiteKind::TanneryDyeworks => {
            // Riverfront channel + vat rows + beam-house & slatted drying loft
            g.push_water_line(&[w(-r * 0.82, 26.0), w(r * 0.82, 26.0)], CityWaterKind::Canal, 6.5, 10.0);
            g.push_parcel(
                0.0,
                -16.0,
                118.0,
                68.0,
                GK::IndustrialYard,
                1.0,
                true,
                0.0,
                Some(if site_type_label == "Dyeworks" { "Dye Yard" } else { "Tanning Yard" }),
                primary_good,
                Some(site_type_label),
            );
            // Rows of sunken lime/bark soaking vats
            for i in -2i32..=2 {
                let [vx, vy] = w(i as f64 * 18.0, 6.0);
                g.push_water_area(&rect_poly(12.0, 9.0, ang, vx, vy), CityWaterKind::Pond, 11.0);
            }
            g.push_lane(&[w(-r * 0.75, -48.0), w(r * 0.75, -48.0)], 3.6, 11.0);
            g.push_building(-22.0, -24.0, 28.0, 14.0, BK::Tannery, Sh::Rect, 2, 2.0, 0.0);
            g.push_building(18.0, -22.0, 26.0, 14.0, BK::Tannery, Sh::L, 3, 1.0, 0.0);
            g.push_building(44.0, -24.0, 14.0, 11.0, BK::Warehouse, Sh::Rect, 1, 0.0, 0.0);
        }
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
