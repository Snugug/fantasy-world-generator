//! Rail grade, tunnel, and terrain cost tables/curves split from `rail_economics`.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TerrainCost {
    pub level: f64,
    pub foothill: f64,
    pub mountain: f64,
}

/// The type of `RAIL_ECONOMICS` (fields in TS order).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RailEconomics {
    /// Main-line rail a polity may have, as a share of its paved road length, by `railMaturity`.
    pub share_by_maturity: &'static [(f64, f64)],
    /// Cost per tonne per km by rail, in the trail-km equivalents of MODE_COST_PER_TONNE_KM.
    pub cost_per_tonne_km: f64,
    /// Per tonne, loading or unloading at a station.
    pub station_transfer_cost: f64,
    /// How sharply traffic chooses between rail and the way it goes today.
    pub mode_choice_exponent: f64,
    /// Cost of a kilometre of line by ground, in kilometres of level line.
    pub terrain_cost: TerrainCost,
    /// A step at or over this grade is foothill ground; at or over the next, mountain ground.
    pub foothill_grade: f64,
    pub mountain_grade: f64,
    /// A kilometre of tunnel costs this many kilometres of level line, times the ground factor.
    pub tunnel_cost_factor: f64,
    /// Upkeep of tunnel against surface line, and the surface line's upkeep capitalised as a share of its cost.
    pub tunnel_upkeep_factor: f64,
    pub surface_upkeep_share: f64,
    /// Grade inside a tunnel, as a share of the ruling gradient.
    pub tunnel_grade_share: f64,
    /// A cap is "about" its length: a tunnel this share over it is still built.
    pub tunnel_cap_tolerance: f64,
    /// Longest single tunnel, km, by `railMaturity`.
    pub tunnel_cap_km_by_maturity: &'static [(f64, f64)],
    /// A tunnelling people's tunnels cost this share and may be this many times longer.
    pub tunneller_cost_factor: f64,
    pub tunneller_cap_factor: f64,
    /// Ground with more yearly rain than this is wet ground for a tunnel.
    pub wet_ground_precip_mm: f64,
    /// Culture architectural styles that mark a tunnelling people.
    pub tunneller_styles: &'static [&'static str],
}

pub const RAIL_ECONOMICS: RailEconomics = RailEconomics {
    share_by_maturity: &[(0.0, 0.05), (0.5, 0.5), (1.0, 1.0)],
    cost_per_tonne_km: 0.04,
    station_transfer_cost: 8.0,
    mode_choice_exponent: 4.0,
    terrain_cost: TerrainCost { level: 1.0, foothill: 2.0, mountain: 3.0 },
    foothill_grade: 0.006,
    mountain_grade: 0.015,
    tunnel_cost_factor: 4.0,
    tunnel_upkeep_factor: 3.0,
    surface_upkeep_share: 0.5,
    tunnel_grade_share: 0.8,
    tunnel_cap_tolerance: 0.05,
    tunnel_cap_km_by_maturity: &[(0.0, 1.0), (0.5, 5.0), (1.0, 15.0)],
    tunneller_cost_factor: 0.5,
    tunneller_cap_factor: 2.0,
    wet_ground_precip_mm: 1400.0,
    tunneller_styles: &["subterranean-hold"],
};

fn interpolate(table: &[(f64, f64)], x: f64) -> f64 {
    let last = table[table.len() - 1];
    let first = table[0];
    let v = fmg_js::min(last.0, fmg_js::max(first.0, if x.is_finite() { x } else { first.0 }));
    for i in 0..table.len() - 1 {
        let (x0, y0) = table[i];
        let (x1, y1) = table[i + 1];
        if v <= x1 {
            return y0 + ((y1 - y0) * (v - x0)) / (x1 - x0);
        }
    }
    last.1
}

/// Main-line rail length a polity may have per unit of its paved road length, at `maturity` (0..1).
pub fn rail_share(maturity: f64) -> f64 {
    interpolate(RAIL_ECONOMICS.share_by_maturity, maturity)
}

/// Longest single tunnel, metres, at `maturity` (0..1), for a tunnelling people or not.
pub fn tunnel_cap_meters(maturity: f64, tunneller: bool) -> f64 {
    interpolate(RAIL_ECONOMICS.tunnel_cap_km_by_maturity, maturity)
        * 1000.0
        * (if tunneller { RAIL_ECONOMICS.tunneller_cap_factor } else { 1.0 })
}

/// Metres of a step that run underground when the step is too steep to climb in the open.
pub fn tunnel_meters_of_step(rise_meters: f64, run_meters: f64, tunnel_grade: f64) -> f64 {
    let rise = rise_meters.abs();
    if !(run_meters > 0.0) || !(rise > 0.0) {
        return 0.0;
    }
    let slope = rise / run_meters;
    if slope <= tunnel_grade {
        return 0.0;
    }
    run_meters * (1.0 - tunnel_grade / slope)
}

/// How much dearer a metre of open line is on ground of sustained grade `slope` than on the level.
#[inline]
pub fn stage1_grade_penalty(slope: f64, onset: f64) -> f64 {
    let over = (slope - onset).max(0.0);
    let base = if slope > 0.0 { (slope / 0.013).powf(2.1) } else { 0.0 };
    let extra = if over > 0.0 { (over / 0.007).powf(3.2) * 0.65 } else { 0.0 };
    1.0 + base + extra
}

/// Cost of a kilometre of surface line on a step of this grade, in kilometres of level line.
pub fn terrain_cost_factor(grade: f64) -> f64 {
    if grade >= RAIL_ECONOMICS.mountain_grade {
        return RAIL_ECONOMICS.terrain_cost.mountain;
    }
    if grade >= RAIL_ECONOMICS.foothill_grade {
        return RAIL_ECONOMICS.terrain_cost.foothill;
    }
    RAIL_ECONOMICS.terrain_cost.level
}

/// Cost of a kilometre of tunnel, in kilometres of level line.
pub fn tunnel_cost_factor(ground_factor: f64, tunneller: bool) -> f64 {
    let drive = RAIL_ECONOMICS.tunnel_cost_factor
        * ground_factor
        * (if tunneller { RAIL_ECONOMICS.tunneller_cost_factor } else { 1.0 });
    drive + (RAIL_ECONOMICS.tunnel_upkeep_factor - 1.0) * RAIL_ECONOMICS.surface_upkeep_share
}

/// Tonnes a year per kilometre-of-level-line of cost.
pub fn line_score(tonnes: f64, cost_km: f64) -> f64 {
    if cost_km > 0.0 {
        tonnes / cost_km
    } else {
        0.0
    }
}

/// Share of a pair's traffic that goes by rail.
pub fn share_by_rail(rail_cost: f64, present_cost: f64) -> f64 {
    if !(present_cost > 0.0) {
        return 0.0;
    }
    if !present_cost.is_finite() {
        return 1.0;
    }
    let ratio = rail_cost / present_cost;
    let squared = ratio * ratio;
    1.0 / (1.0 + squared * squared)
}

/// Per-tonne cost of a journey of `rail_km` by rail, station to station.
pub fn rail_journey_cost(rail_km: f64) -> f64 {
    2.0 * RAIL_ECONOMICS.station_transfer_cost + RAIL_ECONOMICS.cost_per_tonne_km * rail_km
}
