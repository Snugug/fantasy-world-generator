//! Port of packages/generator/src/city/site-context/is-in-river.ts.

/// What the site context's water/envelope/elevation closures capture (defined by the site-context port).
#[derive(Clone, Debug, Default)]
pub struct SiteQueries {}

impl SiteQueries {
    pub fn is_in_ocean_or_lake(&self, _x: f64, _y: f64) -> bool {
        todo!("site-context port")
    }
    pub fn is_in_river(&self, _x: f64, _y: f64, _extra_margin_m: f64) -> bool {
        todo!("site-context port")
    }
    pub fn is_inside_envelope(&self, _x: f64, _y: f64) -> bool {
        todo!("site-context port")
    }
    pub fn sample_elevation(&self, _x: f64, _y: f64) -> f64 {
        todo!("site-context port")
    }
}
