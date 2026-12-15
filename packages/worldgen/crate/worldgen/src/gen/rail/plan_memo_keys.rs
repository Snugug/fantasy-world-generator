//! Structured memo keys (`GoalsKey`, `LegMemoKey`, `LaidKey`) and reusable `PlanLegsScratch`.

/// Inline single-or-multi goal key for `LegMemoKey` (avoids heap `Vec` allocation for 99% single-goal legs).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum GoalsKey {
    One(u32, u64),
    Many(Vec<(u32, u64)>),
}

/// Structured key for `memo.legs` (avoids per-query `String` + `ryu_js` formatting).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct LegMemoKey {
    pub from: u32,
    pub after: i32,
    pub land: i32,
    pub max_states_bits: u64,
    pub start_cos_bits: u64,
    pub junctions_allowed: bool,
    pub in_dir_bits: Option<[u64; 2]>,
    pub goals: GoalsKey,
}

/// Reusable per-plan scratch arrays for `PlanLegs` (avoids ~110 MB of zero-init churn across replans).
#[derive(Default)]
pub struct PlanLegsScratch {
    pub leg_scratch_g: Vec<f64>,
    pub leg_scratch_prev: Vec<i32>,
    pub leg_scratch_stamp: Vec<u32>,
    pub he_dir_x: Vec<f64>,
    pub he_dir_y: Vec<f64>,
    pub dry_flag: Vec<u8>,
    pub heur_of: Vec<f64>,
    pub heur_stamp: Vec<u32>,
    pub leg_touch_stamp: Vec<u32>,
    pub goal_stamp: Vec<u32>,
    pub goal_extra: Vec<f64>,
    pub junction_stamp: Vec<u32>,
    pub end_zone_stamp: Vec<u32>,
    pub leg_heap: crate::indexed_heap::IndexedHeap,
    pub leg_distinct_stamp: Vec<u32>,
}

impl PlanLegsScratch {
    pub fn take_or_init(slot: &mut Option<Self>, state: &crate::core::WorldState, total: usize, cell_count: usize) -> Self {
        let mut sc = slot
            .take()
            .filter(|s| s.leg_scratch_g.len() == total && s.dry_flag.len() == cell_count)
            .unwrap_or_else(|| {
                let dry_flag = (0..cell_count)
                    .map(|c| u8::from(super::dry_land::is_dry_land_cell(state, c as u32)))
                    .collect();
                Self {
                    leg_scratch_g: vec![0.0; total],
                    leg_scratch_prev: vec![0; total],
                    leg_scratch_stamp: vec![0; total],
                    he_dir_x: vec![f64::NAN; total],
                    he_dir_y: vec![0.0; total],
                    dry_flag,
                    heur_of: vec![0.0; cell_count],
                    heur_stamp: vec![0; cell_count],
                    leg_touch_stamp: vec![0; cell_count],
                    goal_stamp: vec![0; cell_count],
                    goal_extra: vec![0.0; cell_count],
                    junction_stamp: vec![0; cell_count],
                    end_zone_stamp: vec![0; cell_count],
                    leg_heap: crate::indexed_heap::IndexedHeap::new(),
                    leg_distinct_stamp: vec![0; cell_count],
                }
            });
        sc.leg_scratch_stamp.fill(0);
        sc.heur_stamp.fill(0);
        sc.leg_touch_stamp.fill(0);
        sc.goal_stamp.fill(0);
        sc.junction_stamp.fill(0);
        sc.end_zone_stamp.fill(0);
        sc.leg_distinct_stamp.fill(0);
        sc
    }
}

#[inline]
fn f64_key_bits(x: f64) -> u64 {
    if x == 0.0 { 0 } else { x.to_bits() }
}

/// Structured key for `memo.laid` (avoids ~35 `String` allocations per `lay_key` lookup).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct LaidKey {
    pub cells: Vec<u32>,
    pub start: [u64; 2],
    pub end: [u64; 2],
    pub start_out: Option<[u64; 2]>,
    pub end_out: Option<[u64; 2]>,
    pub flags: u8,
    pub throat_bits: u64,
}

impl LaidKey {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        cells_in: &[u32],
        start: [f64; 2],
        end: [f64; 2],
        start_out: Option<[f64; 2]>,
        end_out: Option<[f64; 2]>,
        h: bool,
        t: bool,
        throat_meters: f64,
        smooth: bool,
    ) -> Self {
        Self {
            cells: cells_in.to_vec(),
            start: [f64_key_bits(start[0]), f64_key_bits(start[1])],
            end: [f64_key_bits(end[0]), f64_key_bits(end[1])],
            start_out: start_out.map(|d| [f64_key_bits(d[0]), f64_key_bits(d[1])]),
            end_out: end_out.map(|d| [f64_key_bits(d[0]), f64_key_bits(d[1])]),
            flags: u8::from(h) | (u8::from(t) << 1) | (u8::from(smooth) << 2),
            throat_bits: f64_key_bits(throat_meters),
        }
    }
}
