//! Building placement state (`BuildingPlacer`) and single-building validation and insertion.

use super::build_footprint_geometry::{
    build_footprint_geometry, find_ward_id_at, resolve_ward_building_kind, WardEntryWithBbox,
};
use crate::core::{
    encode_meter_ring, CityBuildingFootprint, CityBuildingKind, Prng, SettlementScaleBand, Ward, WardLandUse,
};
use crate::gen::city::geom_helpers::{point_in_poly, CircleOccupancyGrid, Pt, SegmentClearanceGrid};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::city::style_profiles::CityStyleProfile;
use rustc_hash::FxHashMap;

/// Resolved architectural style profile and palette index for a building plot.
#[derive(Clone, Copy)]
pub(super) struct PlotStyle {
    pub profile: &'static CityStyleProfile,
    pub style_index: u32,
}

pub(super) struct WaterAreaEntry<'a> {
    pub ring: &'a [Pt],
    pub hole: Option<&'a [Pt]>,
    pub bbox: [f64; 4],
}

/// Directed street segment eligible for building frontage placement.
pub(super) struct StreetSeg {
    pub ax: f64,
    pub ay: f64,
    pub ux: f64,
    pub uy: f64,
    pub seg_len: f64,
    pub seg_ang: f64,
    pub half_line_w: f64,
    pub mid_dist: f64,
}

/// Mutable state and spatial indices shared across city building placement passes.
pub(super) struct BuildingPlacer<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    pub(super) clearance_grid: SegmentClearanceGrid,
    pub(super) water_area_entries: Vec<WaterAreaEntry<'a>>,
    pub(super) check_ocean_lake: bool,
    pub(super) ward_by_id: FxHashMap<&'c str, (&'c Ward, usize)>,
    pub(super) freight_hubs: Vec<Pt>,
    pub(super) grain_hubs: Vec<Pt>,
    pub(super) craft_hubs: Vec<Pt>,
    pub band_size_mult: f64,
    pub base_radius_m: f64,
    pub bldg_id: u32,
    pub buildings: Vec<CityBuildingFootprint>,
    pub contour_angle_rad: f64,
    pub cx: f64,
    pub cy: f64,
    pub frontage_gap: f64,
    pub frontage_step_mult: f64,
    pub frontage_target: f64,
    pub ideal_target: f64,
    pub is_radial_pattern: bool,
    pub max_clamped_d: f64,
    pub max_clamped_w: f64,
    pub max_core_frontage_r: f64,
    pub max_target: f64,
    pub min_target: f64,
    pub primary_axis_rad: f64,
    pub scale_band: SettlementScaleBand,
    pub setback: f64,
    pub street_segs: Vec<StreetSeg>,
    pub ward_entries: Vec<WardEntryWithBbox>,
}

fn near_any_pt(x: f64, y: f64, pts: &[Pt], radius_m: f64) -> bool {
    let r2 = radius_m * radius_m;
    for p in pts {
        let dx = x - p[0];
        let dy = y - p[1];
        if dx * dx + dy * dy <= r2 {
            return true;
        }
    }
    false
}

/// The plot a building is tried on: its centre, width and depth, its bearing, the gap kept to its
/// neighbours, and the scale of the street it fronts.
#[derive(Clone, Copy)]
pub(super) struct BuildingPlot {
    pub(super) px: f64,
    pub(super) py: f64,
    pub(super) w: f64,
    pub(super) d: f64,
    pub(super) angle_rad: f64,
    pub(super) gap: f64,
    pub(super) street_scale: f64,
}

impl BuildingPlacer<'_, '_> {
    fn is_blocked_water_area(&self, x: f64, y: f64) -> bool {
        for e in &self.water_area_entries {
            if x < e.bbox[0] || x > e.bbox[2] || y < e.bbox[1] || y > e.bbox[3] {
                continue;
            }
            if point_in_poly(x, y, e.ring) && !e.hole.is_some_and(|h| point_in_poly(x, y, h)) {
                return true;
            }
        }
        false
    }

    /// Whether a footprint of this radius may stand at the point: inside the envelope and clear of
    /// rivers, the spring sanctuary and open water.
    fn ground_is_open(&self, px: f64, py: f64, footprint_radius: f64, river_pad: f64) -> bool {
        let ctx = self.ctx;
        if !ctx.is_inside_envelope(px, py) {
            return false;
        }
        if ctx.has_rivers() && ctx.is_in_river(px, py, river_pad) {
            return false;
        }
        if let Some(sp) = ctx.spring_sanctuary {
            if crate::math::len2(px - sp.center[0], py - sp.center[1]) < sp.exclusion_radius_m + footprint_radius {
                return false;
            }
        }
        !(self.check_ocean_lake && ctx.has_ocean_or_lake_water && ctx.is_in_ocean_or_lake(px, py))
    }

    /// `None` when the point lies in a water area; otherwise whether one is within `river_pad`.
    fn near_water_area(&self, px: f64, py: f64, river_pad: f64) -> Option<bool> {
        let mut near_water_area = false;
        for e in &self.water_area_entries {
            if px >= e.bbox[0] - river_pad && px <= e.bbox[2] + river_pad && py >= e.bbox[1] - river_pad && py <= e.bbox[3] + river_pad
            {
                near_water_area = true;
                if point_in_poly(px, py, e.ring) && !e.hole.is_some_and(|h| point_in_poly(px, py, h)) {
                    return None;
                }
            }
        }
        Some(near_water_area)
    }

    /// Whether any of the building's outline is on the station (its outline, not just its centre
    /// circle).
    fn ring_on_station(&self, clean_ring: &[Pt], px: f64, py: f64, footprint_radius: f64) -> bool {
        let ctx = self.ctx;
        if ctx.station.is_some() && on_station_footprint(ctx.station.as_ref(), px, py, footprint_radius * 2.0 + 4.0, false) {
            for vi in 0..clean_ring.len() {
                let a = clean_ring[vi];
                let b = clean_ring[(vi + 1) % clean_ring.len()];
                for t in [0.0, 0.25, 0.5, 0.75] {
                    if on_station_footprint(ctx.station.as_ref(), a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 3.0, false) {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// Whether any vertex of the outline stands in open water or a water area.
    fn ring_in_water(&self, clean_ring: &[Pt], near_water_area: bool) -> bool {
        let ctx = self.ctx;
        if (self.check_ocean_lake && ctx.has_ocean_or_lake_water) || near_water_area {
            for v in clean_ring {
                let vx = v[0];
                let vy = v[1];
                if (self.check_ocean_lake && ctx.has_ocean_or_lake_water && ctx.is_in_ocean_or_lake(vx, vy))
                    || (near_water_area && self.is_blocked_water_area(vx, vy))
                {
                    return true;
                }
            }
        }
        false
    }

    pub(super) fn resolve_plot_style(&self, ward_id: &str, px: f64, py: f64, seq: f64) -> PlotStyle {
        let entry = self.ward_by_id.get(ward_id);
        let resolved =
            self.ctx.palimpsest.building_style(entry.map(|e| e.0), entry.map_or(0, |e| e.1), px, py, seq);
        PlotStyle { profile: resolved.profile, style_index: resolved.style_index }
    }

    fn resolve_support_building_kind(
        &self,
        rng: &mut Prng,
        px: f64,
        py: f64,
        base_kind: CityBuildingKind,
        land_use: Option<WardLandUse>,
    ) -> CityBuildingKind {
        use CityBuildingKind as K;
        if base_kind == K::Residential || base_kind == K::Commercial || base_kind == K::Workshop {
            if !self.grain_hubs.is_empty() && near_any_pt(px, py, &self.grain_hubs, 95.0) {
                let gr = rng.next_unit();
                if gr < 0.36 {
                    return K::Granary;
                }
                if gr < 0.58 {
                    return K::Warehouse;
                }
                if gr < 0.72 {
                    return K::Bakery;
                }
            }
            if !self.freight_hubs.is_empty() && near_any_pt(px, py, &self.freight_hubs, 110.0) {
                let fr = rng.next_unit();
                if fr < 0.44 {
                    return K::Warehouse;
                }
                if fr < 0.56 && land_use == Some(WardLandUse::Maritime) {
                    return K::Dock;
                }
                if fr < 0.68 {
                    return K::Commercial;
                }
            }
            if !self.craft_hubs.is_empty() && near_any_pt(px, py, &self.craft_hubs, 82.0) {
                let cr = rng.next_unit();
                if cr < 0.36 {
                    return K::Workshop;
                }
                if cr < 0.54 {
                    return K::Warehouse;
                }
            }
        }
        resolve_ward_building_kind(base_kind, land_use, &self.ctx.settlement.economy, rng)
    }

    pub(super) fn try_place_building(
        &mut self,
        rng: &mut Prng,
        occupancy: &mut CircleOccupancyGrid,
        plot: BuildingPlot,
        ward_style_override: Option<PlotStyle>,
        resolved_ward_id: Option<String>,
    ) -> bool {
        let BuildingPlot { px, py, w, d, angle_rad, gap, street_scale } = plot;
        let footprint_radius = crate::math::len2(w, d) * 0.46;
        let river_pad = footprint_radius * 1.18 + 1.0;
        if !self.ground_is_open(px, py, footprint_radius, river_pad) {
            return false;
        }
        let Some(near_water_area) = self.near_water_area(px, py, river_pad) else { return false };

        if occupancy.overlaps(px, py, footprint_radius, gap) {
            return false;
        }
        if self.clearance_grid.overlaps(px, py, footprint_radius * street_scale, 0.0) {
            return false;
        }

        let ward_id: String = match resolved_ward_id {
            Some(id) => id,
            None => find_ward_id_at(px, py, &self.ward_entries).to_string(),
        };
        let ward_info = self.ward_by_id.get(ward_id.as_str()).map(|e| e.0);
        let active_ward_style = match ward_style_override {
            Some(s) => s,
            None => self.resolve_plot_style(&ward_id, px, py, self.bldg_id as f64),
        };
        let geom = build_footprint_geometry(active_ward_style.profile, px, py, w, d, angle_rad, rng);
        let resolved_kind = self.resolve_support_building_kind(rng, px, py, geom.kind, ward_info.map(|w| w.land_use));
        let clean_ring = geom.ring;
        if clean_ring.len() < 3 {
            return false;
        }
        if self.ring_on_station(&clean_ring, px, py, footprint_radius) || self.ring_in_water(&clean_ring, near_water_area) {
            return false;
        }

        let clean_hole = match geom.hole {
            Some(mut h) if h.len() >= 3 => {
                h.reverse();
                Some(h)
            }
            _ => None,
        };

        occupancy.insert(px, py, footprint_radius);
        let id = self.bldg_id;
        self.bldg_id += 1;
        self.buildings.push(CityBuildingFootprint {
            id,
            ward_id,
            kind: resolved_kind,
            ring: encode_meter_ring(&clean_ring),
            holes: Some(clean_hole.map(|h| vec![encode_meter_ring(&h)])),
            roof_tone: self.bldg_id % 4,
            height_class: geom.height_class,
            min_zoom: 10,
            style_index: Some(active_ward_style.style_index),
        });
        true
    }
}
