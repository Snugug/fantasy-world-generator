//! Skyline rectangle packer for the glyph atlas.

/// One flat run of the skyline: `w` columns from `x`, filled up to row `y`.
#[derive(Clone, Copy)]
struct Span {
    x: usize,
    y: usize,
    w: usize,
}

/// Where every box landed, in the order the boxes were given, and the area they cover.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Packing {
    pub width: usize,
    pub height: usize,
    /// Top-left corner `(x, y)` of each box.
    pub origins: Vec<(usize, usize)>,
}

/// The row a `box_w`-wide box would rest on if its left edge sat at span `start`, or `None`
/// where it would stick out past `target_w`.
fn resting_row(skyline: &[Span], start: usize, box_w: usize, target_w: usize) -> Option<usize> {
    if skyline[start].x + box_w > target_w {
        return None;
    }
    let mut covered = 0;
    let mut row = 0;
    for span in &skyline[start..] {
        if covered >= box_w {
            break;
        }
        row = row.max(span.y);
        covered += span.w;
    }
    (covered >= box_w).then_some(row)
}

/// The span to place a box on: the one leaving the lowest top edge, then the lowest resting row,
/// then the leftmost.
fn choose_slot(skyline: &[Span], box_w: usize, box_h: usize, target_w: usize) -> (usize, usize) {
    let mut best: Option<(usize, usize)> = None;
    for index in 0..skyline.len() {
        let Some(row) = resting_row(skyline, index, box_w, target_w) else { continue };
        let better = best.is_none_or(|(_, best_row)| (row + box_h, row) < (best_row + box_h, best_row));
        if better {
            best = Some((index, row));
        }
    }
    best.unwrap_or((0, 0))
}

/// Raises the skyline to `top` under a `box_w`-wide box whose left edge is at span `start`.
fn raise(skyline: &mut Vec<Span>, start: usize, box_w: usize, top: usize) {
    let left = skyline[start].x;
    let right = left + box_w;
    let mut end = start;
    while end < skyline.len() && skyline[end].x + skyline[end].w <= right {
        end += 1;
    }
    let mut inserted = vec![Span { x: left, y: top, w: box_w }];
    if let Some(tail) = skyline.get(end).filter(|tail| tail.x < right) {
        inserted.push(Span { x: right, y: tail.y, w: tail.x + tail.w - right });
        end += 1;
    }
    skyline.splice(start..end, inserted);
    let mut i = start.saturating_sub(1);
    while i + 1 < skyline.len() {
        if skyline[i].y == skyline[i + 1].y {
            skyline[i].w += skyline[i + 1].w;
            skyline.remove(i + 1);
        } else {
            i += 1;
        }
    }
}

/// Packs `(width, height)` boxes without overlap into a roughly square area, tallest first.
pub fn pack_boxes(sizes: &[(usize, usize)]) -> Packing {
    if sizes.is_empty() {
        return Packing::default();
    }
    let total_area: f64 = sizes.iter().map(|&(w, h)| (w * h) as f64).sum();
    let widest = sizes.iter().map(|&(w, _)| w).max().unwrap_or(0);
    let target_w = ((total_area / 0.92).sqrt().ceil() as usize).max(widest);
    let mut order: Vec<usize> = (0..sizes.len()).collect();
    order.sort_by(|&a, &b| sizes[b].1.cmp(&sizes[a].1).then(sizes[b].0.cmp(&sizes[a].0)));
    let mut skyline = vec![Span { x: 0, y: 0, w: target_w }];
    let mut packing = Packing { width: 0, height: 0, origins: vec![(0, 0); sizes.len()] };
    for index in order {
        let (w, h) = sizes[index];
        let (slot, y) = choose_slot(&skyline, w, h, target_w);
        let x = skyline[slot].x;
        packing.origins[index] = (x, y);
        raise(&mut skyline, slot, w, y + h);
        packing.width = packing.width.max(x + w);
        packing.height = packing.height.max(y + h);
    }
    packing
}
