//! The working landmarks of `buildLandmarkParts`: harbors and naval yards, mills, and the bakery,
//! brewery, smithy, tannery and kiln (part of the port of
//! packages/generator/src/city/landmarks/landmark-parts-part2.ts).

use super::landmark_kind_shapes::LandmarkDraft;
use crate::core::{
    ArchitecturalStyle as St, CityLandmarkPartRole as Role, InstitutionKind as K, SettlementTerrainFeature,
};
use crate::gen::city::geom_helpers::{rect_poly, regular_poly, u_shape_poly};
use crate::gen::city::site_context::CitySiteContext;

impl LandmarkDraft<'_> {
    /// Harbor or naval yard: a boathouse with a slipway, or a stone quay with its sea wall.
    pub(super) fn push_harbor(&mut self) {
        let (kind, style, s, cx, cy, angle_rad) = (self.kind, self.style, self.s, self.cx, self.cy, self.angle_rad);
        let is_boathouse_or_dock = kind == K::NavalYard
            || style == St::NorseScandinavian
            || style == St::Polynesian
            || style == St::LivingFlora
            || style == St::ClockworkAutomaton
            || style == St::NagaAmphibious;
        if is_boathouse_or_dock {
            // Boathouses, canoe sheds, docks & naval yards: compact landward shed with waterward slipway/jetty (+Y)
            let hall_d = f64::min(9.5, s * 0.34);
            let hall_off = self.at(0.0, -hall_d * 0.25);
            self.pp.push_part(&rect_poly(s * 1.18, hall_d, angle_rad, hall_off[0], hall_off[1]), Role::Main, 2, 1, None);
            let pier_len = f64::min(24.0, s * 0.72);
            let pier_off = self.at(0.0, hall_d * 0.25 + pier_len * 0.42);
            self.pp.push_part(
                &rect_poly(f64::min(7.0, s * 0.22), pier_len, angle_rad, pier_off[0], pier_off[1]),
                Role::Wing,
                1,
                2,
                None,
            );
        } else {
            // Stone harbor quay: long masonry embankment running parallel along the shoreline, with a heavy
            // stone sea-wall coping along the waterward edge (+Y = +waterNormal) where vessels moor broadside
            // and a low customs portico / port storehouse set on the landward side of the quay deck.
            let quay_l = f64::min(96.0, f64::max(36.0, s * 2.2));
            let quay_d = f64::min(10.5, f64::max(6.5, s * 0.32));
            let wall_d = f64::min(3.2, quay_d * 0.3);
            self.pp.push_part(&rect_poly(quay_l, quay_d, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            let sea_wall_off = self.at(0.0, quay_d * 0.5 - wall_d * 0.5);
            self.pp.push_part(&rect_poly(quay_l, wall_d, angle_rad, sea_wall_off[0], sea_wall_off[1]), Role::Wing, 1, 2, None);
            let house_d = f64::min(5.2, quay_d * 0.48);
            let house_off = self.at(0.0, -quay_d * 0.5 + house_d * 0.5 + 0.5);
            self.pp.push_part(&rect_poly(quay_l * 0.48, house_d, angle_rad, house_off[0], house_off[1]), Role::Main, 2, 1, None);
        }
    }

    /// Watermill (or paper mill) where a river runs, else a windmill.
    pub(super) fn push_mill(&mut self, ctx: &CitySiteContext) {
        let (kind, s, cx, cy, angle_rad) = (self.kind, self.s, self.cx, self.cy, self.angle_rad);
        let is_watermill = kind == K::PaperMill
            || !ctx.local_river_runs.is_empty()
            || ctx.settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::RiverCrossing);
        if is_watermill {
            // Watermill / Paper mill: stone plinth + millhouse/drying loft + narrow side millrace channel
            self.pp.push_part(&rect_poly(s * 1.08, s * 0.78, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            let race_off = self.at(0.0, s * 0.24);
            self.pp.push_part(
                &rect_poly(s * 1.15, f64::max(3.5, s * 0.18), angle_rad, race_off[0], race_off[1]),
                Role::Water,
                1,
                0,
                None,
            );
            let house_off = self.at(0.0, -s * 0.10);
            self.pp.push_part(&rect_poly(s * 0.86, s * 0.44, angle_rad, house_off[0], house_off[1]), Role::Main, 3, 1, None);
        } else {
            // Windmill: raised circular plinth + tall octagonal tower
            self.pp.push_part(&regular_poly(12.0, s * 0.56, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            self.pp.push_part(&regular_poly(8.0, s * 0.34, angle_rad, cx, cy), Role::Tower, 4, 2, None);
        }
    }

    /// Bakery, brewery, smithy, tannery or kiln.
    pub(super) fn push_workshop(&mut self) {
        match self.kind {
            K::Bakery => self.push_bakery(),
            K::Brewery => self.push_brewery(),
            K::Smithy => self.push_smithy(),
            K::Tannery => self.push_tannery(),
            _ => self.push_kiln(),
        }
    }

    /// Communal bakehouse: masonry hall with isolated domed hearth oven
    fn push_bakery(&mut self) {
        let (s, cx, cy, angle_rad) = (self.s, self.cx, self.cy, self.angle_rad);
        self.pp.push_part(&rect_poly(s * 0.96, s * 0.70, angle_rad, cx, cy), Role::Main, 2, 1, None);
        let oven_off = self.at(s * 0.22, 0.0);
        self.pp.push_part(&regular_poly(10.0, s * 0.24, angle_rad, oven_off[0], oven_off[1]), Role::Dome, 3, 3, None);
    }

    /// Brewhouse / winery / sake kura: U- or L-shaped complex around a loading court
    fn push_brewery(&mut self) {
        let (s, cx, cy, angle_rad) = (self.s, self.cx, self.cy, self.angle_rad);
        self.pp.push_part(&u_shape_poly(s * 1.14, s * 0.88, 0.30, 0.34, angle_rad, cx, cy), Role::Main, 3, 1, None);
        let vat_off = self.at(0.0, -s * 0.14);
        self.pp.push_part(&rect_poly(s * 0.42, s * 0.28, angle_rad, vat_off[0], vat_off[1]), Role::Courtyard, 1, 0, None);
    }

    /// Forge & smithy: compacted working plinth + forge hall + chimney stack
    fn push_smithy(&mut self) {
        let (s, cx, cy, angle_rad) = (self.s, self.cx, self.cy, self.angle_rad);
        self.pp.push_part(&rect_poly(s * 1.02, s * 0.78, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
        self.pp.push_part(&rect_poly(s * 0.84, s * 0.54, angle_rad, cx, cy), Role::Main, 2, 2, None);
        let stack_off = self.at(-s * 0.24, 0.0);
        self.pp.push_part(&rect_poly(s * 0.22, s * 0.22, angle_rad, stack_off[0], stack_off[1]), Role::Tower, 4, 3, None);
    }

    /// Tannery: working yard plinth + twin sunken lime/bark soaking vats + long beam-house/drying loft
    fn push_tannery(&mut self) {
        let (s, cx, cy, angle_rad) = (self.s, self.cx, self.cy, self.angle_rad);
        self.pp.push_part(&rect_poly(s * 1.16, s * 0.86, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
        let vat_a = self.at(-s * 0.22, s * 0.20);
        let vat_b = self.at(s * 0.22, s * 0.20);
        self.pp.push_part(&rect_poly(s * 0.34, s * 0.20, angle_rad, vat_a[0], vat_a[1]), Role::Water, 1, 0, None);
        self.pp.push_part(&rect_poly(s * 0.34, s * 0.20, angle_rad, vat_b[0], vat_b[1]), Role::Water, 1, 0, None);
        let loft_off = self.at(0.0, -s * 0.18);
        self.pp.push_part(&rect_poly(s * 1.02, s * 0.34, angle_rad, loft_off[0], loft_off[1]), Role::Main, 3, 2, None);
    }

    /// Pottery/brick/tile kilns: working yard + twin circular updraft kilns (or climbing dragon kiln) + drying shed
    fn push_kiln(&mut self) {
        let (style, s, cx, cy, angle_rad) = (self.style, self.s, self.cx, self.cy, self.angle_rad);
        self.pp.push_part(&rect_poly(s * 1.14, s * 0.86, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
        if style == St::EastAsian {
            let drag_off = self.at(0.0, s * 0.18);
            self.pp.push_part(&rect_poly(s * 0.96, s * 0.24, angle_rad, drag_off[0], drag_off[1]), Role::Main, 3, 3, None);
        } else {
            let k_a = self.at(-s * 0.22, s * 0.18);
            let k_b = self.at(s * 0.22, s * 0.18);
            self.pp.push_part(&regular_poly(10.0, s * 0.19, angle_rad, k_a[0], k_a[1]), Role::Dome, 3, 3, None);
            self.pp.push_part(&regular_poly(10.0, s * 0.19, angle_rad, k_b[0], k_b[1]), Role::Dome, 3, 3, None);
        }
        let shed_off = self.at(0.0, -s * 0.20);
        self.pp.push_part(&rect_poly(s * 0.92, s * 0.28, angle_rad, shed_off[0], shed_off[1]), Role::Wing, 2, 1, None);
    }
}
