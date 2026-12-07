//! Port of packages/core/src/rail-stations/rail-era-params.ts.

use fmg_js::js_string_enum;

js_string_enum! {
    /// A train service carries passengers or goods; both run over the same track.
    pub enum RailServiceKind {
        Passenger = "passenger",
        Goods = "goods",
    }
}
