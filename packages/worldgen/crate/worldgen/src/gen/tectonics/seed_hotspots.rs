//! Port of packages/generator/src/tectonics/step3.ts: the mantle hotspots of `buildRegimePlates`.

use super::add_plate::RegimePlatesAddPlate;
use super::build_regime_plates_args::BuildRegimePlatesArgs;
use super::build_warp_grid::Hotspot;

/// Part of `buildRegimePlates`: seeds `hs_count` mantle hotspots.
pub fn regime_plates_seed_hotspots(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, hs_count: u32) {
    let r = args.r;
    let rng = &mut *args.rng;
    for _ in 0..hs_count {
        let x = rng.range(0.20, 0.80) * r;
        let y = rng.range(0.20, 0.80);
        let strength = rng.range(0.72, 1.05);
        let trail_len = rng.range(0.14, 0.25);
        ap.hotspots.push(Hotspot { x, y, strength, trail_len, plate_idx: 0 });
    }
}
