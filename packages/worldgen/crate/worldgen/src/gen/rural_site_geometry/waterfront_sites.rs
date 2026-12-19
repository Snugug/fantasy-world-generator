//! Canonical waterfront geometry synthesizers for `Watermill`, `TanneryDyeworks`, and
//! `Saltworks`.
//!
//! Orientation invariant: local `+y` ALWAYS points waterward (toward river / sea / salt lake),
//! and local `-y` ALWAYS points landward. All dry facilities (yards, buildings, lanes, meadows)
//! live strictly on the landward side while millraces, rinsing channels, and brine intake canals
//! connect directly into the measured local water bank `bank_y` on `+y`.

use super::build_estate_voronoi::BuildingShape as Sh;
use super::fence_material_for_style::to_world;
use super::synthesize_rural_site_geometry_args::RuralSiteGeometry;
use crate::core::{CityBuildingKind as BK, CityGroundKind as GK, CityWaterKind, TradeGood};
use crate::gen::city::geom_helpers::{rect_poly, regular_poly};

impl<'a> RuralSiteGeometry<'a> {
    pub(crate) fn synthesize_watermill(&mut self) {
        let (r, ang, cos_a, sin_a) = (self.r, self.ang, self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);

        // Measure exact local bank distance at lx=0 AND independently at each millrace arm station
        // (`-span_x` / `+span_x`) so outer bends never leave 15-20 m gaps (`Lunsburg`/`Hluts`) and
        // narrow 8 m streams never overshoot onto the opposite dry bank (`Luglich`)!
        let (center_enter, center_exit) = self.measure_water_bank_span_at_x(0.0, 220.0).unwrap_or((44.0, 68.0));
        let bank_y = center_enter.clamp(24.0, 120.0);
        let race_y = (bank_y - 16.0).clamp(10.0, 96.0);
        let base_span_x = (r * 0.62).clamp(72.0, 132.0);
        let (arm_lx, arm_ly) = self.millrace_arm(-1.0, base_span_x, center_enter, center_exit);
        let (arm_rx, arm_ry) = self.millrace_arm(1.0, base_span_x, center_enter, center_exit);

        // Connected headrace + tailrace diverting from and returning directly to the real curved river bank!
        self.push_water_line(
            &[
                w(arm_lx, arm_ly),
                w(arm_lx * 0.55, race_y),
                w(0.0, race_y - 2.0),
                w(arm_rx * 0.55, race_y),
                w(arm_rx, arm_ry),
            ],
            CityWaterKind::Canal,
            7.0,
            10.0,
        );

        // Dry-bank millpond tucked beside the headrace (only if on dry bank).
        let pond_y = (race_y - 14.0).min(8.0);
        let [mpx, mpy] = w(-44.0, pond_y);
        let pond_poly = regular_poly(12.0, 16.0, ang, mpx, mpy);
        if self.is_poly_dry(&pond_poly, true) {
            self.push_water_area(&pond_poly, CityWaterKind::Pond, 10.0);
        }

        self.push_mill_compound(race_y);
    }

    /// Where one millrace arm meets the river: the widest station (stepping in from `base_span_x`)
    /// with a measurable bank, anchored a little way into the water.
    fn millrace_arm(&self, sgn: f64, base_span_x: f64, center_enter: f64, center_exit: f64) -> (f64, f64) {
        let mut sx = base_span_x;
        while sx >= 36.0 {
            if let Some((ey, xy)) = self.measure_water_bank_span_at_x(sgn * sx, 220.0) {
                let w_span = (xy - ey).max(2.0);
                // Anchor into water (45% of channel width, clamped to [2.5 m, 7.0 m], strictly < exit_y!).
                let y_in = (ey + (w_span * 0.45).clamp(2.5, 7.0)).min(xy - 0.5).max(ey + 1.0);
                return (sgn * sx, y_in);
            }
            sx -= 12.0;
        }
        let fallback_in = (center_enter + ((center_exit - center_enter) * 0.45).clamp(2.5, 7.0))
            .min(center_exit - 0.5)
            .max(center_enter + 1.0);
        (sgn * base_span_x, fallback_in)
    }

    /// The mill yard, meadow, lane, mill, store and miller's house on the dry bank.
    fn push_mill_compound(&mut self, race_y: f64) {
        let (r, cos_a, sin_a) = (self.r, self.cos_a, self.sin_a);
        let primary_good = self.primary_good;
        let site_type_label = self.site_type_label;
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        // All dry facilities strictly LANDWARD (-y <= race_y - 12):
        let mill_y = (race_y - 16.0).min(-2.0);
        self.push_parcel(
            4.0,
            -30.0,
            74.0,
            46.0,
            GK::IndustrialYard,
            0.0,
            true,
            0.0,
            Some("Mill Yard"),
            primary_good,
            Some(site_type_label),
        );
        // Mill Meadow sits strictly LANDWARD (never plunging +y into the river!).
        self.push_parcel(
            0.0,
            -88.0,
            122.0,
            54.0,
            GK::Pasture,
            1.0,
            true,
            0.0,
            Some("Mill Meadow"),
            Some(TradeGood::Livestock),
            Some("Water-meadow"),
        );
        self.push_lane(&[w(-r * 0.68, -54.0), w(r * 0.68, -54.0)], 3.5, 11.0);
        self.push_building(
            0.0,
            mill_y,
            24.0,
            15.0,
            if site_type_label == "Sawmill" { BK::Sawmill } else { BK::Mill },
            Sh::L,
            3,
            1.0,
            0.0,
        );
        self.push_building(
            26.0,
            -30.0,
            18.0,
            12.0,
            if site_type_label == "Watermill" { BK::Granary } else { BK::Barn },
            Sh::Rect,
            2,
            2.0,
            0.0,
        );
        self.push_building(-20.0, -32.0, 15.0, 11.0, BK::Residential, Sh::Rect, 2, 0.0, 0.0);
    }

    pub(crate) fn synthesize_tannery_dyeworks(&mut self) {
        let (r, ang, cos_a, sin_a) = (self.r, self.ang, self.cos_a, self.sin_a);
        let primary_good = self.primary_good;
        let site_type_label = self.site_type_label;
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);

        let (center_enter, center_exit) = self.measure_water_bank_span_at_x(0.0, 220.0).unwrap_or((48.0, 72.0));
        let bank_y = center_enter.clamp(26.0, 120.0);
        let chan_y = (bank_y - 16.0).clamp(12.0, 96.0);
        let base_half_x = (r * 0.56).clamp(64.0, 118.0);
        let resolve_tan_arm = |sgn: f64| -> (f64, f64) {
            let mut sx = base_half_x;
            while sx >= 32.0 {
                if let Some((ey, xy)) = self.measure_water_bank_span_at_x(sgn * sx, 220.0) {
                    let y_in = (ey + ((xy - ey) * 0.45).clamp(2.5, 7.0)).min(xy - 0.5).max(ey + 1.0);
                    return (sgn * sx, y_in);
                }
                sx -= 12.0;
            }
            let fallback_in = (center_enter + ((center_exit - center_enter) * 0.45).clamp(2.5, 7.0))
                .min(center_exit - 0.5)
                .max(center_enter + 1.0);
            (sgn * base_half_x, fallback_in)
        };
        let (arm_lx, arm_ly) = resolve_tan_arm(-1.0);
        let (arm_rx, arm_ry) = resolve_tan_arm(1.0);

        // River-connected rinsing channel (intake & outfall anchored into real curved river bank on +y).
        self.push_water_line(
            &[
                w(arm_lx, arm_ly),
                w(arm_lx * 0.72, chan_y),
                w(arm_rx * 0.72, chan_y),
                w(arm_rx, arm_ry),
            ],
            CityWaterKind::Canal,
            6.0,
            10.0,
        );

        // Tanning / Dye Yard, soaking vats, buildings & access lane strictly LANDWARD on dry ground!
        let vat_y = (chan_y - 18.0).min(0.0);
        self.push_parcel(
            0.0,
            -34.0,
            116.0,
            60.0,
            GK::IndustrialYard,
            1.0,
            true,
            0.0,
            Some(if site_type_label == "Dyeworks" { "Dye Yard" } else { "Tanning Yard" }),
            primary_good,
            Some(site_type_label),
        );
        for i in -2i32..=2 {
            let [vx, vy] = w(i as f64 * 18.0, vat_y);
            let vat = rect_poly(12.0, 9.0, ang, vx, vy);
            if self.is_poly_dry(&vat, true) && self.is_poly_clear_of_road_corridors(&vat, 2.0) {
                self.push_water_area(&vat, CityWaterKind::Pond, 11.0);
            }
        }
        self.push_lane(&[w(-r * 0.68, -68.0), w(r * 0.68, -68.0)], 3.6, 11.0);
        self.push_building(-24.0, -38.0, 28.0, 14.0, BK::Tannery, Sh::Rect, 2, 2.0, 0.0);
        self.push_building(16.0, -36.0, 26.0, 14.0, BK::Tannery, Sh::L, 3, 1.0, 0.0);
        self.push_building(44.0, -40.0, 14.0, 11.0, BK::Warehouse, Sh::Rect, 1, 0.0, 0.0);
    }

    pub(crate) fn synthesize_saltworks(&mut self) {
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        let pan_label = if self.site.site_context.on_coast { "Sea Salt Pans" } else { "Brine Salt Pans" };

        // 4 x 3 evaporation pan grid: x spans [-119, +83], y spans [-61, +53].
        let cols = 4;
        let rows = 3;
        let pan_w = 46.0;
        let pan_h = 34.0;
        for rr in 0..rows {
            for c in 0..cols {
                let lx = -96.0 + c as f64 * (pan_w + 6.0);
                let ly = -44.0 + rr as f64 * (pan_h + 6.0);
                self.push_parcel(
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

        // Feeder canals strictly terminate at pan_max_x = +83.0 m (leaving >= 12 m clear gap
        // before the Salt Yard at x ∈ [95, 151] and Warehouse/Kiln at x ∈ [110, 134]!).
        let pan_min_x = -124.0;
        let pan_max_x = 83.0;
        self.push_water_line(&[w(pan_min_x, -24.0), w(pan_max_x, -24.0)], CityWaterKind::Canal, 4.0, 10.0);
        self.push_water_line(&[w(pan_min_x, 16.0), w(pan_max_x, 16.0)], CityWaterKind::Canal, 4.0, 10.0);

        // Brine intake collector channel along the western edge reaching toward the +y shoreline.
        let intake_y = self
            .measure_water_bank_y(210.0)
            .map(|by| (by + 4.0).min(170.0))
            .unwrap_or(58.0);
        self.push_water_line(&[w(pan_min_x, -24.0), w(pan_min_x, intake_y)], CityWaterKind::Canal, 4.5, 10.0);

        // Salt Yard, Warehouse, and Boiling Kiln strictly clear of all feeder canals (x >= +95 m).
        self.push_parcel(
            123.0,
            0.0,
            56.0,
            68.0,
            GK::IndustrialYard,
            0.0,
            true,
            0.0,
            Some("Salt Yard"),
            Some(TradeGood::Salt),
            Some("Saltworks"),
        );
        self.push_building(122.0, 14.0, 24.0, 14.0, BK::Warehouse, Sh::Rect, 2, 0.0, 0.0);
        self.push_building(122.0, -14.0, 18.0, 12.0, BK::Kiln, Sh::Rect, 2, 2.0, 0.0);
    }
}
