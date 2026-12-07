//! Temporary stand-ins (fork D2) for `naming::generate_burg_name` and
//! `road_graph::smooth_single_road_chain_coords` until their owners land them. Not a port: delete
//! this file and point the rural-economy uses at the real modules.

pub mod naming {
    pub fn generate_burg_name(
        _b: &crate::core::Namebase,
        _r: &mut crate::core::Prng,
        _u: Option<&mut fmg_js::JsSet<String>>,
    ) -> String {
        String::new()
    }
}

pub mod road_graph {
    pub fn smooth_single_road_chain_coords(
        _s: &crate::core::WorldState,
        _c: &[u32],
        _m: &rustc_hash::FxHashMap<u32, usize>,
    ) -> Vec<[f64; 2]> {
        Vec::new()
    }
}
