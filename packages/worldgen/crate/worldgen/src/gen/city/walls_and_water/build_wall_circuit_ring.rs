//! Port of packages/generator/src/city/walls-and-water/build-wall-circuit-ring.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD: `WaterAreaMask` and `WallsAndWaterResult`.

use crate::core::{CityFortNode, CityWallSegment, CityWaterArea, CityWaterLine};
use crate::gen::city::geom_helpers::Pt;

#[derive(Clone, Debug, PartialEq)]
pub struct WaterAreaMask {
    pub ring: Vec<Pt>,
    pub hole: Option<Vec<Pt>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WallsAndWaterResult {
    pub walls: Vec<CityWallSegment>,
    pub fort_nodes: Vec<CityFortNode>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub wall_radii: Vec<f64>,
    pub water_area_rings: Vec<WaterAreaMask>,
}
