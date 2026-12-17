//! The order water drains in, from the highest filled surface down, and what it carries with it.

use super::major_basins::HydrologyMajorBasins;
use crate::core::WorldCells;
use rustc_hash::FxHashMap;

/// `DrainItem`: a dry-land cell or a lake (by index into `lakeRecords`), with its sort key.
#[derive(Clone, Copy, Debug)]
pub enum DrainItem {
    Cell { id: usize, key: f64 },
    Lake { lake: usize, key: f64 },
}

impl DrainItem {
    #[inline]
    fn key(&self) -> f64 {
        match *self {
            DrainItem::Cell { key, .. } | DrainItem::Lake { key, .. } => key,
        }
    }
}

/// Every dry cell and lake, highest filled surface first: each one drains only into items after it.
pub fn drain_order(cells: &WorldCells, mb: &HydrologyMajorBasins) -> Vec<DrainItem> {
    let mut order: Vec<DrainItem> = Vec::new();
    for c in 0..mb.n {
        if cells.waterbody_id[c] == -1 {
            order.push(DrainItem::Cell { id: c, key: mb.filled[c] });
        }
    }
    for (li, lake) in mb.lake_records.iter().enumerate() {
        order.push(DrainItem::Lake { lake: li, key: lake.min_filled });
    }
    order.sort_by(|a, b| b.key().total_cmp(&a.key()));
    order
}

/// The highest ground (m) draining to each dry cell, along the steepest-descent routing
/// `downhill` and through lakes that spill to a dry outlet. A river mouth's sediment supply
/// follows its basin's maximum elevation (Milliman & Syvitski 1992, J. Geol. 100:525), so a
/// mouth's relief is measured from this, not from wherever its drawn channel happens to start.
pub fn catchment_top_elevation(
    cells: &WorldCells,
    mb: &HydrologyMajorBasins,
    downhill: &[i32],
    lake_outlet_wid: &FxHashMap<usize, i32>,
) -> Vec<f32> {
    let mut top = vec![f32::NEG_INFINITY; mb.n];
    let mut lake_top = vec![f32::NEG_INFINITY; mb.lake_records.len() + 1];
    for item in drain_order(cells, mb) {
        match item {
            DrainItem::Cell { id: c, .. } => {
                let t = top[c].max(cells.elevation_meters[c]);
                top[c] = t;
                let Ok(dst) = usize::try_from(downhill[c]) else { continue };
                match cells.waterbody_id[dst] {
                    -1 => top[dst] = top[dst].max(t),
                    w if w >= 1 => lake_top[w as usize] = lake_top[w as usize].max(t),
                    _ => {}
                }
            }
            DrainItem::Lake { lake: li, .. } => {
                let lake = &mb.lake_records[li];
                let t = lake.cell_ids.iter().fold(lake_top[lake.wid as usize], |t, &lc| t.max(cells.elevation_meters[lc]));
                let Ok(out) = usize::try_from(lake.pour_exterior_cell) else { continue };
                if lake_outlet_wid.get(&out) == Some(&lake.wid) {
                    top[out] = top[out].max(t);
                }
            }
        }
    }
    top
}
