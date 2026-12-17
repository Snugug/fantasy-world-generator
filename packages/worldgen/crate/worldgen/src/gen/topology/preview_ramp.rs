//! The hypsometric colour ramp the template preview paints elevations with.

use super::get_blob_power::clamp;

const COL_DEEP_OCEAN: [f64; 3] = [0x1d as f64, 0x35 as f64, 0x5e as f64];
const COL_MID_OCEAN: [f64; 3] = [0x2b as f64, 0x50 as f64, 0x84 as f64];
const COL_SHALLOW_SHELF: [f64; 3] = [0x47 as f64, 0x7b as f64, 0xb0 as f64];
pub(super) const COL_INLAND_LAKE: [f64; 3] = [0x3d as f64, 0x74 as f64, 0xad as f64];
const COL_LOWLAND_LO: [f64; 3] = [0x4c as f64, 0xa6 as f64, 0x5c as f64];
const COL_LOWLAND_HI: [f64; 3] = [0x98 as f64, 0xd1 as f64, 0x66 as f64];
const COL_UPLAND_LO: [f64; 3] = [0xe4 as f64, 0xde as f64, 0x72 as f64];
const COL_UPLAND_HI: [f64; 3] = [0xf5 as f64, 0xb1 as f64, 0x58 as f64];
const COL_RIDGE_LO: [f64; 3] = [0xec as f64, 0x74 as f64, 0x42 as f64];
const COL_RIDGE_HI: [f64; 3] = [0xd1 as f64, 0x3f as f64, 0x38 as f64];
const COL_ALPINE_TOP: [f64; 3] = [0x99 as f64, 0x1b as f64, 0x28 as f64];

fn lerp_rgb(c0: [f64; 3], c1: [f64; 3], t: f64) -> [f64; 3] {
    let u = clamp(t, 0.0, 1.0);
    [c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u]
}

pub(super) fn sample_hypsometric_ramp(elev: f64) -> [f64; 3] {
    if elev < -1800.0 {
        return COL_DEEP_OCEAN;
    }
    if elev < -400.0 {
        return lerp_rgb(COL_DEEP_OCEAN, COL_MID_OCEAN, (elev + 1800.0) / 1400.0);
    }
    if elev < 0.0 {
        return lerp_rgb(COL_MID_OCEAN, COL_SHALLOW_SHELF, (elev + 400.0) / 400.0);
    }
    if elev < 320.0 {
        return lerp_rgb(COL_LOWLAND_LO, COL_LOWLAND_HI, elev / 320.0);
    }
    if elev < 950.0 {
        return lerp_rgb(COL_LOWLAND_HI, COL_UPLAND_LO, (elev - 320.0) / 630.0);
    }
    if elev < 1750.0 {
        return lerp_rgb(COL_UPLAND_LO, COL_UPLAND_HI, (elev - 950.0) / 800.0);
    }
    if elev < 2600.0 {
        return lerp_rgb(COL_UPLAND_HI, COL_RIDGE_LO, (elev - 1750.0) / 850.0);
    }
    if elev < 3400.0 {
        return lerp_rgb(COL_RIDGE_LO, COL_RIDGE_HI, (elev - 2600.0) / 800.0);
    }
    lerp_rgb(COL_RIDGE_HI, COL_ALPINE_TOP, clamp((elev - 3400.0) / 900.0, 0.0, 1.0))
}
