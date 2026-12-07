//! TEMPORARY (fork R2): stand-ins for R1's road-graph API until port/rr-routes-graph lands it.
//! Deleted on merge; never part of the port.
#![allow(unused_variables)]

use crate::core::WorldState;
use fmg_js::JsSet;

pub fn compute_dry_land_components(state: &WorldState) -> Vec<i32> {
    todo!()
}

pub fn collect_settlement_hinterland(state: &WorldState, land_comp: &[i32], c0: u32) -> (JsSet<u32>, u32) {
    todo!()
}
