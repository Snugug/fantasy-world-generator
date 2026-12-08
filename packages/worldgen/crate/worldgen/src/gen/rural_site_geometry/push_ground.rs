//! Port of packages/generator/src/rural-site-geometry/push-ground.ts.

use super::fence_material_for_style::fence_material_for_style;
use super::synthesize_rural_site_geometry_args::{style_index_of, RuralSiteGeometry, SynthesizeRuralSiteGeometryArgs};
use crate::core::{
    create_prng, derive_seed, encode_meter_polyline, encode_meter_ring, local_meters_to_lon_lat, lon_lat_to_local_meters,
    Biome, CityGroundArea, CityGroundKind, CityStreetSegment, CityStreetTier, CityWallSegment, CityWaterArea, CityWaterKind,
    CityWaterLine, LandRouteSurface, Route, RouteMedium, TradeGood, WaterbodyKind,
};
use crate::gen::city::cadastral_fields::polygon_stats;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, ensure_closed_unique_ring, Pt};
use fmg_js::math;

fn point_in_lon_lat_ring(lon: f64, lat: f64, ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = ring.len();
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        if (yi > lat) != (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// A local land/lake ring with its edges pre-filtered to a latitude band around the site, so
/// `pointInLonLatRing` only visits edges that can flip the ray-cast parity. Exact: for a query
/// latitude inside `[lo, hi]` an edge flips only when exactly one of `yi > lat`, `yj > lat` holds,
/// which every dropped edge (both above `hi`, or both at/below `lo`) fails; the parity does not
/// depend on the order edges are visited. A query outside the band (or NaN) scans the full ring.
pub struct LonLatRingIndex<'a> {
    pub ring: &'a [[f64; 2]],
    lo: f64,
    hi: f64,
    /// `[xi, yi, xj, yj]` with `j` the previous vertex, as the TS loop pairs them.
    edges: Vec<[f64; 4]>,
}

impl<'a> LonLatRingIndex<'a> {
    pub fn new(ring: &'a [[f64; 2]], lo: f64, hi: f64) -> Self {
        let n = ring.len();
        let mut edges: Vec<[f64; 4]> = Vec::new();
        let mut j = n - 1;
        for i in 0..n {
            let yi = ring[i][1];
            let yj = ring[j][1];
            let drop = (yi > hi && yj > hi) || (yi <= lo && yj <= lo);
            if !drop {
                edges.push([ring[i][0], yi, ring[j][0], yj]);
            }
            j = i;
        }
        LonLatRingIndex { ring, lo, hi, edges }
    }

    #[inline]
    pub fn contains(&self, lon: f64, lat: f64) -> bool {
        if !(lat >= self.lo && lat <= self.hi) {
            return point_in_lon_lat_ring(lon, lat, self.ring);
        }
        let mut inside = false;
        for e in &self.edges {
            let (xi, yi, xj, yj) = (e[0], e[1], e[2], e[3]);
            if (yi > lat) != (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi {
                inside = !inside;
            }
        }
        inside
    }
}

/// Part of `synthesizeRuralSiteGeometry`: `rng`, `styleIdx`, `biome`, `tempC`, `precip`, `ang` and what goes with them.
pub fn rural_site_geometry_push_ground<'a>(args: SynthesizeRuralSiteGeometryArgs<'a>) -> RuralSiteGeometry<'a> {
    let SynthesizeRuralSiteGeometryArgs { site, state } = args;
    let rng = create_prng(derive_seed(site.site_seed as f64, "rural-site:geom:v1"));
    let style_idx = style_index_of(site.style);
    let cell = site.cell_id as usize;
    let biome_id = state.cells.biome_id.get(cell).map(|&b| b as usize).unwrap_or(6);
    let biome = Biome::ALL.get(biome_id).copied().unwrap_or(Biome::TemperateDeciduousForest);
    let temp_c = state.cells.temp_mean_c.get(cell).map(|&v| v as f64).unwrap_or(12.0);
    let precip = state.cells.precip_mm.get(cell).map(|&v| v as f64).unwrap_or(700.0);
    let ang = site.orientation_rad;
    let cos_a = math::cos(ang);
    let sin_a = math::sin(ang);
    let r = fmg_js::max(140.0, fmg_js::min(520.0, site.radius_meters));
    let fence_mat = fence_material_for_style(site.style);
    let ward_id = format!("rural-{}", site.id);
    // Local dry-land & passing-corridor bounds so countryside sites never spill into ocean/lakes/rivers
    // or get bisected by passing highways or railway tracks.
    let planet_r = state.meta.planet_radius_meters;
    let scan_r = r * 1.65 + 120.0;
    let rad_to_deg_local = 180.0 / std::f64::consts::PI;
    let cos_site_lat = fmg_js::max(0.05, math::cos((site.lat * std::f64::consts::PI) / 180.0));
    let pad_lat = (scan_r / planet_r) * rad_to_deg_local;
    let pad_lon = (scan_r / (planet_r * cos_site_lat)) * rad_to_deg_local;
    let min_scan_lon = site.lon - pad_lon;
    let max_scan_lon = site.lon + pad_lon;
    let min_scan_lat = site.lat - pad_lat;
    let max_scan_lat = site.lat + pad_lat;
    let ring_overlaps_site = |ring: &[[f64; 2]]| -> bool {
        let mut r_min_lon = f64::INFINITY;
        let mut r_min_lat = f64::INFINITY;
        let mut r_max_lon = f64::NEG_INFINITY;
        let mut r_max_lat = f64::NEG_INFINITY;
        for p in ring {
            if p[0] < r_min_lon {
                r_min_lon = p[0];
            }
            if p[0] > r_max_lon {
                r_max_lon = p[0];
            }
            if p[1] < r_min_lat {
                r_min_lat = p[1];
            }
            if p[1] > r_max_lat {
                r_max_lat = p[1];
            }
        }
        !(r_max_lon < min_scan_lon || r_min_lon > max_scan_lon || r_max_lat < min_scan_lat || r_min_lat > max_scan_lat)
    };
    let band_lo = site.lat - pad_lat * 4.0;
    let band_hi = site.lat + pad_lat * 4.0;
    let mut local_land_rings: Vec<LonLatRingIndex> = Vec::new();
    for ring in &state.landmass_polygons {
        if ring.len() >= 3 && ring_overlaps_site(ring) {
            local_land_rings.push(LonLatRingIndex::new(ring, band_lo, band_hi));
        }
    }
    let mut local_lake_rings: Vec<LonLatRingIndex> = Vec::new();
    for wb in &state.waterbodies {
        if wb.kind == WaterbodyKind::Ocean {
            continue;
        }
        for ring in &wb.polygon_rings {
            if ring.len() >= 3 && ring_overlaps_site(ring) {
                local_lake_rings.push(LonLatRingIndex::new(ring, band_lo, band_hi));
            }
        }
    }
    let seg_outside_scan = |lon0: f64, lat0: f64, lon1: f64, lat1: f64| -> bool {
        (lon0 < min_scan_lon && lon1 < min_scan_lon)
            || (lon0 > max_scan_lon && lon1 > max_scan_lon)
            || (lat0 < min_scan_lat && lat1 < min_scan_lat)
            || (lat0 > max_scan_lat && lat1 > max_scan_lat)
    };
    let mut site_corridors: Vec<[f64; 5]> = Vec::new();
    let mut site_river_segs: Vec<[f64; 5]> = Vec::new();
    for riv in &state.rivers {
        let c = &riv.coordinates;
        let mut k = 0usize;
        while k + 3 < c.len() {
            let lon0 = c[k] as f64;
            let lat0 = c[k + 1] as f64;
            let lon1 = c[k + 2] as f64;
            let lat1 = c[k + 3] as f64;
            if seg_outside_scan(lon0, lat0, lon1, lat1) {
                k += 2;
                continue;
            }
            let p0 = lon_lat_to_local_meters(site.lon, site.lat, lon0, lat0, planet_r);
            let p1 = lon_lat_to_local_meters(site.lon, site.lat, lon1, lat1, planet_r);
            let q = riv.discharge_at_vertex.get(k >> 1).map(|&v| v as f64).unwrap_or(10.0);
            let half_w = fmg_js::max(10.0, fmg_js::min(48.0, 8.0 + fmg_js::max(0.0, q).sqrt() * 2.4));
            site_river_segs.push([p0[0], p0[1], p1[0], p1[1], half_w + 5.0]);
            site_corridors.push([p0[0], p0[1], p1[0], p1[1], half_w + 6.0]);
            k += 2;
        }
    }
    let rural_routes: &[Route] = match &state.rural_routes {
        Some(rr) if !rr.is_empty() => rr,
        _ => &[],
    };
    for rt in state.routes.iter().chain(rural_routes.iter()) {
        if rt.medium != RouteMedium::Land && rt.medium != RouteMedium::Rail {
            continue;
        }
        let is_own_spur = rt.to_rural_site_id == Some(site.id);
        let c = &rt.coordinates;
        let clear = if rt.medium == RouteMedium::Rail {
            15.0
        } else if rt.surface == Some(LandRouteSurface::PavedRoad) {
            13.0
        } else {
            9.5
        };
        let mut k = 0usize;
        while k + 3 < c.len() {
            let lon0 = c[k] as f64;
            let lat0 = c[k + 1] as f64;
            let lon1 = c[k + 2] as f64;
            let lat1 = c[k + 3] as f64;
            if seg_outside_scan(lon0, lat0, lon1, lat1) {
                k += 2;
                continue;
            }
            let p0 = lon_lat_to_local_meters(site.lon, site.lat, lon0, lat0, planet_r);
            let p1 = lon_lat_to_local_meters(site.lon, site.lat, lon1, lat1, planet_r);
            if is_own_spur && fmg_js::max(math::hypot2(p0[0], p0[1]), math::hypot2(p1[0], p1[1])) < 55.0 {
                k += 2;
                continue;
            }
            site_corridors.push([p0[0], p0[1], p1[0], p1[1], clear]);
            k += 2;
        }
    }
    // Offset IDs cleanly per site so tile features have stable unique IDs
    let id_base = site.id * 1000;
    RuralSiteGeometry {
        state,
        site,
        rng,
        style_idx,
        biome,
        temp_c,
        precip,
        ang,
        cos_a,
        sin_a,
        r,
        fence_mat,
        ward_id,
        ground_areas: Vec::new(),
        water_areas: Vec::new(),
        water_lines: Vec::new(),
        streets: Vec::new(),
        walls: Vec::new(),
        buildings: Vec::new(),
        labels: Vec::new(),
        planet_r,
        local_land_rings,
        local_lake_rings,
        site_corridors,
        site_river_segs,
        id_base,
        g_id: id_base + 1,
        w_id: id_base + 200,
        s_id: id_base + 300,
        wall_id: id_base + 400,
        b_id: id_base + 500,
        site_type_label: "",
        primary_good: None,
    }
}

impl<'a> RuralSiteGeometry<'a> {
    pub fn is_on_landmass(&self, x: f64, y: f64) -> bool {
        if self.local_land_rings.is_empty() && self.local_lake_rings.is_empty() {
            return true;
        }
        let [lon, lat] = local_meters_to_lon_lat(self.site.lon, self.site.lat, x, y, self.planet_r);
        if !self.local_land_rings.is_empty() {
            let mut on_land = false;
            for ring in &self.local_land_rings {
                if ring.contains(lon, lat) {
                    on_land = true;
                    break;
                }
            }
            if !on_land {
                return false;
            }
        }
        for ring in &self.local_lake_rings {
            if ring.contains(lon, lat) {
                return false;
            }
        }
        true
    }

    pub fn is_local_dry(&self, x: f64, y: f64) -> bool {
        if !self.is_on_landmass(x, y) {
            return false;
        }
        for s in &self.site_river_segs {
            if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) < s[4] * s[4] {
                return false;
            }
        }
        true
    }

    /// `isPolyDry(poly, checkRivers = true)`.
    pub fn is_poly_dry(&self, poly: &[Pt], check_rivers: bool) -> bool {
        if poly.len() < 3 {
            return false;
        }
        let check = |x: f64, y: f64| if check_rivers { self.is_local_dry(x, y) } else { self.is_on_landmass(x, y) };
        let st = polygon_stats(poly);
        if !check(st.cx, st.cy) {
            return false;
        }
        let n = poly.len();
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            if !check(a[0], a[1]) {
                return false;
            }
            if !check((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5) {
                return false;
            }
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn push_ground(
        &mut self,
        raw_pts: &[Pt],
        kind: CityGroundKind,
        tone: f64,
        _min_zoom: f64,
        detail_label: Option<&str>,
        produce_good: Option<TradeGood>,
        parcel_form: Option<&str>,
    ) {
        let Some(clean) = ensure_closed_unique_ring(raw_pts, 8.0) else {
            return;
        };
        let id = self.g_id;
        self.g_id += 1;
        self.ground_areas.push(CityGroundArea {
            id,
            kind,
            ward_id: self.ward_id.clone(),
            ring: encode_meter_ring(&clean),
            holes: None,
            tone: (fmg_js::to_int32(tone) & 3) as u32,
            min_zoom: 7,
            style_index: Some(self.style_idx),
            detail_label: Some(detail_label.map(str::to_owned)),
            parcel_form: Some(parcel_form.map(str::to_owned)),
            produce_good: Some(produce_good),
        });
    }

    pub fn push_water_area(&mut self, raw_pts: &[Pt], kind: CityWaterKind, _min_zoom: f64) {
        let Some(clean) = ensure_closed_unique_ring(raw_pts, 4.0) else {
            return;
        };
        let id = self.w_id;
        self.w_id += 1;
        self.water_areas.push(CityWaterArea { id, kind, ring: encode_meter_ring(&clean), holes: None, min_zoom: 7 });
    }

    pub fn push_water_line(&mut self, pts: &[Pt], kind: CityWaterKind, width_meters: f64, _min_zoom: f64) {
        if pts.len() < 2 {
            return;
        }
        let id = self.w_id;
        self.w_id += 1;
        self.water_lines.push(CityWaterLine { id, kind, coords: encode_meter_polyline(pts), width_meters, min_zoom: 7 });
    }

    pub fn push_lane(&mut self, pts: &[Pt], width_meters: f64, _min_zoom: f64) {
        if pts.len() < 2 {
            return;
        }
        let id = self.s_id;
        self.s_id += 1;
        self.streets.push(CityStreetSegment {
            id,
            tier: CityStreetTier::Alley,
            coords: encode_meter_polyline(pts),
            width_meters,
            min_zoom: 7,
            rail_crossing: None,
            freight: None,
            rail_bridge: None,
        });
    }

    pub fn push_enclosure(&mut self, ring_pts: &[Pt], thickness_meters: f64, _min_zoom: f64) {
        if ring_pts.len() < 3 {
            return;
        }
        let mut closed: Vec<Pt> = Vec::with_capacity(ring_pts.len() + 1);
        closed.extend_from_slice(ring_pts);
        closed.push(ring_pts[0]);
        let id = self.wall_id;
        self.wall_id += 1;
        self.walls.push(CityWallSegment {
            id,
            coords: encode_meter_polyline(&closed),
            material: self.fence_mat,
            thickness_meters,
            enclosure_rank: 0,
            min_zoom: 7,
            style_index: Some(self.style_idx),
            ruined: None,
        });
    }
}
