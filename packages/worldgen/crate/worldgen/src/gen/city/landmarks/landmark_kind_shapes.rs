//! Port of packages/generator/src/city/landmarks/landmark-parts-part2.ts: the footprint parts of
//! each kind of landmark, by kind and architectural style.

use super::build_landmark_parts_args::BuildLandmarkPartsArgs;
use super::push_part::LandmarkPartsPushPart;
use super::station_canopies::push_station_parts;
use super::street_segment_index::StreetSegmentIndex;
use crate::core::{ArchitecturalStyle as St, CityLandmarkPartRole as Role, InstitutionKind as K};
use crate::gen::city::geom_helpers::{
    cross_poly, ellipse_poly, gear_poly, inset_poly, rect_poly, regular_poly, rotate_translate, u_shape_poly, Pt,
};
use std::f64::consts::PI;

/// A landmark being drawn: its kind and style, its size `s`, where it stands and how it is turned,
/// and the parts pushed so far.
pub(super) struct LandmarkDraft<'p> {
    pub(super) kind: K,
    pub(super) style: St,
    pub(super) s: f64,
    pub(super) cx: f64,
    pub(super) cy: f64,
    pub(super) angle_rad: f64,
    pub(super) pp: &'p mut LandmarkPartsPushPart,
}

/// Part of `buildLandmarkParts`: pushes the parts of the landmark's kind (a plain hall if the kind
/// drew nothing).
pub fn push_landmark_kind_parts(
    args: &BuildLandmarkPartsArgs,
    streets: Option<&mut StreetSegmentIndex>,
    push_part_part: &mut LandmarkPartsPushPart,
) {
    let (kind, ctx) = (args.kind, args.ctx);
    let (s, style) = (push_part_part.s, push_part_part.style);
    let (cx, cy, angle_rad) = (args.cx, args.cy, args.angle_rad);
    let mut d = LandmarkDraft { kind, style, s, cx, cy, angle_rad, pp: push_part_part };
    if kind == K::Temple || kind == K::Shrine || kind == K::Monastery || kind == K::Necropolis {
        d.push_sanctuary();
    } else if kind == K::Arena || kind == K::Racecourse || kind == K::Theater {
        d.push_spectacle_venue();
    } else if kind == K::Observatory || kind == K::TeleportationCircle || kind == K::Skyport {
        d.push_ringed_precinct();
    } else if kind == K::RailStation {
        push_station_parts(args, streets, d.pp);
    } else if kind == K::Harbor || kind == K::NavalYard {
        d.push_harbor();
    } else if kind == K::Palace || kind == K::Parliament || kind == K::Citadel || kind == K::Barracks {
        d.push_seat_of_power();
    } else if kind == K::Park || kind == K::Garden {
        d.pp.push_part(&ellipse_poly(s * 0.9, s * 0.68, 14.0, angle_rad, cx, cy), Role::Courtyard, 1, 0, None);
    } else if kind == K::Mill || kind == K::PaperMill {
        d.push_mill(ctx);
    } else if matches!(kind, K::Bakery | K::Brewery | K::Smithy | K::Tannery | K::Kiln) {
        d.push_workshop();
    } else if kind == K::Bathhouse || kind == K::Waterworks {
        d.pp.push_part(&rect_poly(s * 1.05, s * 0.85, angle_rad, cx, cy), Role::Main, 2, 1, None);
        d.pp.push_part(&rect_poly(s * 0.55, s * 0.4, angle_rad, cx, cy), Role::Water, 1, 0, None);
    } else if kind == K::ArcaneSpire {
        d.pp.push_part(&regular_poly(8.0, s * 0.58, angle_rad, cx, cy), Role::Plinth, 2, 1, None);
        d.pp.push_part(&regular_poly(8.0, s * 0.3, angle_rad, cx, cy), Role::Tower, 4, 3, None);
    } else if style == St::SubterraneanHold && (kind == K::Manufactory || kind == K::Armory || kind == K::Treasury) {
        d.pp.push_part(&rect_poly(s * 0.95, s * 0.72, angle_rad, cx, cy), Role::Subterranean, 2, 2, None);
    } else {
        d.push_hall();
    }
    if d.pp.parts.is_empty() {
        d.pp.push_part(&rect_poly(s * 0.85, s * 0.65, angle_rad, cx, cy), Role::Main, 2, 1, None);
    }
}

impl LandmarkDraft<'_> {
    /// A point given in the landmark's own frame, turned and moved into the city's.
    pub(super) fn at(&self, x: f64, y: f64) -> Pt {
        rotate_translate(&[[x, y]], self.angle_rad, self.cx, self.cy)[0]
    }


    /// Temple, shrine, monastery or necropolis, in the form the style worships in.
    fn push_sanctuary(&mut self) {
        let (style, s, cx, cy, angle_rad) = (self.style, self.s, self.cx, self.cy, self.angle_rad);
        if style == St::EgyptianMesopotamian
            || style == St::CentralMexican
            || style == St::Maya
            || style == St::SoutheastAsian
            || style == St::Mississippian
        {
            // Stepped pyramid / ziggurat / platform mound / temple-mountain
            self.pp.push_part(&rect_poly(s * 1.35, s * 1.35, angle_rad, cx, cy), Role::Precinct, 1, 0, None);
            self.pp.push_part(&rect_poly(s * 1.0, s * 1.0, angle_rad, cx, cy), Role::Plinth, 2, 1, None);
            self.pp.push_part(&rect_poly(s * 0.65, s * 0.65, angle_rad, cx, cy), Role::Main, 3, 2, None);
            self.pp.push_part(&rect_poly(s * 0.32, s * 0.32, angle_rad, cx, cy), Role::Tower, 4, 3, None);
        } else if style == St::Puebloan {
            // Sunken subterranean Kiva circle
            self.pp.push_part(&regular_poly(16.0, s * 0.72, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            self.pp.push_part(&regular_poly(16.0, s * 0.5, angle_rad, cx, cy), Role::Subterranean, 2, 2, None);
        } else if style == St::MedievalEuropean || style == St::EasternSlavic {
            // Cruciform cathedral / onion-dome sobor
            self.pp.push_part(&cross_poly(s * 1.3, s * 0.45, angle_rad, cx, cy), Role::Main, 3, 1, None);
            self.pp.push_part(&regular_poly(10.0, s * 0.24, angle_rad, cx, cy), Role::Dome, 4, 2, None);
        } else if style == St::IslamicPersianate || style == St::WestAfrican || style == St::EastAsian {
            // Walled courtyard sanctuary / pagoda
            let outer = rect_poly(s * 1.25, s * 1.05, angle_rad, cx, cy);
            let inner = inset_poly(&outer, 0.52, Some([cx, cy]));
            self.pp.push_part(&outer, Role::Main, 2, 1, Some(&inner));
            self.pp.push_part(&regular_poly(8.0, s * 0.24, angle_rad, cx, cy), Role::Dome, 4, 3, None);
        } else if style == St::ClockworkAutomaton || style == St::InsectoidHive {
            let outer = if style == St::ClockworkAutomaton {
                gear_poly(10.0, s * 0.72, s * 0.54, angle_rad, cx, cy)
            } else {
                regular_poly(6.0, s * 0.72, angle_rad, cx, cy)
            };
            self.pp.push_part(&outer, Role::Main, 3, 1, None);
            self.pp.push_part(&regular_poly(8.0, s * 0.28, angle_rad, cx, cy), Role::Tower, 4, 3, None);
        } else if style == St::SylvanCanopy || style == St::LivingFlora {
            // Elevated octagonal bough-sanctuary / living grove pavilion
            self.pp.push_part(&regular_poly(8.0, s * 0.82, angle_rad + PI / 8.0, cx, cy), Role::Plinth, 1, 0, None);
            self.pp.push_part(&regular_poly(8.0, s * 0.56, angle_rad, cx, cy), Role::Main, 3, 1, None);
            self.pp.push_part(&regular_poly(8.0, s * 0.24, angle_rad + PI / 8.0, cx, cy), Role::Dome, 4, 3, None);
        } else {
            self.pp.push_part(&rect_poly(s * 1.2, s * 0.8, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            self.pp.push_part(&rect_poly(s * 0.9, s * 0.56, angle_rad, cx, cy), Role::Main, 3, 2, None);
        }
    }

    /// Racecourse, arena or theater.
    fn push_spectacle_venue(&mut self) {
        let (kind, style, s, cx, cy, angle_rad) = (self.kind, self.style, self.s, self.cx, self.cy, self.angle_rad);
        if kind == K::Racecourse {
            let outer = ellipse_poly(s * 1.35, s * 0.62, 20.0, angle_rad, cx, cy);
            let inner = ellipse_poly(s * 0.92, s * 0.34, 16.0, angle_rad, cx, cy);
            self.pp.push_part(&outer, Role::Track, 2, 1, Some(&inner));
        } else if kind == K::Arena {
            if style == St::CentralMexican || style == St::Maya {
                // I-shaped Tlachtli / Pitz ball-court
                self.pp.push_part(&rect_poly(s * 1.25, s * 0.65, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
                self.pp.push_part(&rect_poly(s * 0.95, s * 0.32, angle_rad, cx, cy), Role::Courtyard, 1, 2, None);
            } else {
                let outer = ellipse_poly(s * 0.85, s * 0.68, 18.0, angle_rad, cx, cy);
                let inner = ellipse_poly(s * 0.45, s * 0.34, 14.0, angle_rad, cx, cy);
                self.pp.push_part(&outer, Role::Main, 3, 1, Some(&inner));
            }
        } else {
            // Semicircular theater wedge
            let mut pts: Vec<Pt> = vec![[0.0, 0.0]];
            for i in 0..=8 {
                let a = (i as f64 / 8.0) * PI;
                pts.push([f64::cos(a) * s * 0.68, f64::sin(a) * s * 0.68]);
            }
            self.pp.push_part(&rotate_translate(&pts, angle_rad, cx, cy), Role::Main, 2, 1, None);
        }
    }

    /// Observatory, teleportation circle or skyport: a ringed precinct around a dome or tower.
    fn push_ringed_precinct(&mut self) {
        let (kind, s, cx, cy, angle_rad) = (self.kind, self.s, self.cx, self.cy, self.angle_rad);
        let outer = regular_poly(16.0, s * 0.72, angle_rad, cx, cy);
        let inner = regular_poly(16.0, s * 0.46, angle_rad, cx, cy);
        self.pp.push_part(&outer, Role::Precinct, 1, 0, Some(&inner));
        self.pp.push_part(
            &regular_poly(8.0, s * 0.28, angle_rad, cx, cy),
            if kind == K::Skyport { Role::Tower } else { Role::Dome },
            4,
            3,
            None,
        );
    }

    /// Palace, parliament, citadel or barracks.
    fn push_seat_of_power(&mut self) {
        let (kind, s, cx, cy, angle_rad) = (self.kind, self.s, self.cx, self.cy, self.angle_rad);
        let outer = if kind == K::Citadel {
            regular_poly(6.0, s * 0.82, angle_rad, cx, cy)
        } else {
            u_shape_poly(s * 1.28, s * 1.02, 0.28, 0.34, angle_rad, cx, cy)
        };
        self.pp.push_part(&outer, Role::Main, 3, 2, None);
        if kind == K::Palace || kind == K::Citadel {
            self.pp.push_part(&rect_poly(s * 0.42, s * 0.42, angle_rad, cx, cy), Role::Tower, 4, 3, None);
        }
    }

    /// Market, caravanserai, guildhall, town-hall, bank, university, warehouse, etc.: a hall, or a
    /// courtyard block for the kinds that trade or teach in the open.
    fn push_hall(&mut self) {
        let (kind, style, s, cx, cy, angle_rad) = (self.kind, self.style, self.s, self.cx, self.cy, self.angle_rad);
        if style == St::SylvanCanopy || style == St::LivingFlora {
            // Octagonal canopy-deck hall / open-air bough market
            let use_courtyard = kind == K::Caravanserai || kind == K::Market || kind == K::University;
            let outer = regular_poly(8.0, s * 0.72, angle_rad + PI / 8.0, cx, cy);
            if use_courtyard {
                let inner = inset_poly(&outer, 0.48, Some([cx, cy]));
                self.pp.push_part(&outer, Role::Main, 2, 1, Some(&inner));
            } else {
                self.pp.push_part(&outer, Role::Main, 2, 1, None);
                self.pp.push_part(&regular_poly(8.0, s * 0.28, angle_rad, cx, cy), Role::Dome, 3, 2, None);
            }
        } else {
            // Market, caravanserai, guildhall, town-hall, bank, university, warehouse, etc.
            let use_courtyard = kind == K::Caravanserai || kind == K::Market || kind == K::University;
            if use_courtyard {
                let outer = rect_poly(s * 1.15, s * 0.92, angle_rad, cx, cy);
                let inner = inset_poly(&outer, 0.48, Some([cx, cy]));
                self.pp.push_part(&outer, Role::Main, 2, 1, Some(&inner));
            } else {
                self.pp.push_part(&rect_poly(s * 0.95, s * 0.68, angle_rad, cx, cy), Role::Main, 2, 1, None);
            }
        }
    }
}
