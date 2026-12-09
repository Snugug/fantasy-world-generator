//! Deliberate departures from the TypeScript reference, and the switch that turns them off.
//!
//! The port reproduces the TS generator exactly, except for fixes listed here. With
//! [`ts_compat`] on, every fix is off and the output is byte-identical to the TS (what the
//! differential checks compare); off (the default, what the app ships) the fixes apply.
//!
//! Fixes:
//! * **Road junctions** (`gen/land_routes/road_components.rs`, `gen/rural_economy/push_rural_route.rs`):
//!   a road that branches off another ends exactly on it. The TS cuts the corner of the through
//!   road at a junction cell, and registers rural spur cells at their cell centres, so a branch
//!   ends at a point the road it joins does not pass through (it stops short or runs across it).

use std::cell::Cell;

thread_local! {
    static TS_COMPAT: Cell<bool> = const { Cell::new(false) };
}

/// Whether the TS-compatible output is wanted (all fixes off).
pub fn ts_compat() -> bool {
    TS_COMPAT.with(Cell::get)
}

/// Turns TS compatibility on or off for this thread (the WASM instance, or the CLI process).
pub fn set_ts_compat(on: bool) {
    TS_COMPAT.with(|c| c.set(on));
}
