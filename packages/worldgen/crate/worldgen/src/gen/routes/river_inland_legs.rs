//! Inland-to-inland river trade legs between consecutive settlements on a navigable reach.

use super::emit_sea_route::{pair_key_for, RoutesEmitSeaRoute};
use super::resolve_settlement_harbor::resolve_settlement_harbor;
use super::river_graph::RiverNavigation;
use super::river_graph_snap::SnappedSettlement;
use super::river_mouth_link::{append_mouth_to_harbor_connector, append_river_span_thalweg, push_dedup_f32, MouthDock};
use crate::core::{RouteMedium, RouteTraffic, Settlement};
use crate::core::geo::haversine_meters;

impl<'s> RiverNavigation<'s, '_> {
    /// Walks downstream from a snapped settlement (across confluences into parent stems) to the
    /// next settlement on an unblocked navigable reach, appending the thalweg to `coords`.
    /// Returns that settlement with its river index and vertex.
    fn walk_to_next_settlement(
        &self,
        sn: &SnappedSettlement<'s>,
        coords: &mut Vec<f32>,
    ) -> Option<(&'s Settlement, usize, usize)> {
        let s = sn.settlement;
        let mut cur_ri = sn.river_idx;
        let mut cur_vi = sn.vertex_idx;
        let mut hops = 0usize;

        while hops < 6 {
            hops += 1;
            let rv = &self.state.rivers[cur_ri];
            let v_count = rv.coordinates.len() / 2;
            if let Some(list) = self.settlements_on_river.get(&cur_ri) {
                if let Some(&(next_vi, next_s)) = list.iter().find(|&&(vi, other)| vi > cur_vi && other.id != s.id) {
                    if !self.is_blocked_between(rv.id, cur_vi, next_vi) && self.is_span_navigable(rv, cur_vi, next_vi) {
                        append_river_span_thalweg(rv, cur_vi, next_vi, self.r, coords);
                        return Some((next_s, cur_ri, next_vi));
                    } else {
                        break;
                    }
                }
            }
            if rv.mouth_waterbody_id == -1 {
                if let (Some(pid), Some(p_vi)) = (rv.parent_river_id, rv.confluence_vertex_index) {
                    let end_vi = v_count.saturating_sub(1);
                    if self.is_blocked_between(rv.id, cur_vi, end_vi) || !self.is_span_navigable(rv, cur_vi, end_vi) {
                        break;
                    }
                    append_river_span_thalweg(rv, cur_vi, end_vi, self.r, coords);
                    let Some((parent_ri, parent_vi)) = self.confluence_on_parent(pid, p_vi) else { break };
                    cur_ri = parent_ri;
                    cur_vi = parent_vi;
                    continue;
                }
            }
            break;
        }
        None
    }

    /// If the destination sits on a tributary just upstream of a coastal trunk, follows it to the
    /// ocean-draining stem (collecting the tributary thalweg in `trib_tail`) so the route stitches
    /// cleanly into the destination's harbor sea point. Returns the stem's river index and vertex.
    fn follow_tributary_to_ocean_stem(&self, dst_ri: usize, dst_vi: usize, trib_tail: &mut Vec<f32>) -> (usize, usize) {
        let state = self.state;
        let mut stitch_ri = dst_ri;
        let mut stitch_vi = dst_vi;
        let mut thops = 0usize;
        while state.rivers[stitch_ri].mouth_waterbody_id == -1 && thops < 4 {
            thops += 1;
            let trv = &state.rivers[stitch_ri];
            let tend = (trv.coordinates.len() / 2).saturating_sub(1);
            if self.is_blocked_between(trv.id, stitch_vi, tend) {
                break;
            }
            if let (Some(pid), Some(p_vi)) = (trv.parent_river_id, trv.confluence_vertex_index) {
                let Some((pri, pri_vi)) = self.confluence_on_parent(pid, p_vi) else { break };
                append_river_span_thalweg(trv, stitch_vi, tend, self.r, trib_tail);
                stitch_ri = pri;
                stitch_vi = pri_vi;
            } else {
                break;
            }
        }
        (stitch_ri, stitch_vi)
    }

    /// Whether harbor `dst` is the last settlement before the mouth of ocean-draining river
    /// `stitch_ri` (or within 20 km of that mouth).
    fn is_last_harbor_on_ocean_river(
        &self,
        part: &RoutesEmitSeaRoute<'s>,
        dst: &Settlement,
        stitch_ri: usize,
        stitch_vi: usize,
    ) -> bool {
        let dst_rv = &self.state.rivers[stitch_ri];
        let mouth_end_vi = (dst_rv.coordinates.len() / 2).saturating_sub(1);
        let dist_to_mouth_m = if dst_rv.mouth_waterbody_id == 0 && dst_rv.coordinates.len() >= 4 {
            haversine_meters(
                dst.lon,
                dst.lat,
                dst_rv.coordinates[mouth_end_vi * 2] as f64,
                dst_rv.coordinates[mouth_end_vi * 2 + 1] as f64,
                self.r,
            )
        } else {
            f64::INFINITY
        };
        dst_rv.mouth_waterbody_id == 0
            && part.harbor_id_set.contains(&dst.id)
            && (dist_to_mouth_m <= 20_000.0
                || self
                    .settlements_on_river
                    .get(&stitch_ri)
                    .is_none_or(|list| !list.iter().any(|&(vi, o)| vi > stitch_vi && o.id != dst.id)))
    }
}

/// Emits the river trade leg from one snapped settlement to the next settlement downstream,
/// continued to that settlement's sea harbor when it is the last port on an ocean river.
pub(super) fn emit_inland_river_leg<'s>(
    nav: &mut RiverNavigation<'s, '_>,
    part: &mut RoutesEmitSeaRoute<'s>,
    sn: &SnappedSettlement<'s>,
) {
    let state = nav.state;
    let s = sn.settlement;
    let mut coords: Vec<f32> = Vec::new();
    let Some((dst, dst_ri, dst_vi)) = nav.walk_to_next_settlement(sn, &mut coords) else { return };
    let r_key = pair_key_for(RouteMedium::River, s.id as i64, dst.id as i64);
    if part.connected_pairs.contains(&r_key) || coords.len() < 4 {
        return;
    }
    let mut trib_tail: Vec<f32> = Vec::new();
    let (stitch_ri, stitch_vi) = if part.harbor_id_set.contains(&dst.id) {
        nav.follow_tributary_to_ocean_stem(dst_ri, dst_vi, &mut trib_tail)
    } else {
        (dst_ri, dst_vi)
    };
    let dst_rv = &state.rivers[stitch_ri];
    let mouth_end_vi = (dst_rv.coordinates.len() / 2).saturating_sub(1);
    let is_last_on_ocean_river = nav.is_last_harbor_on_ocean_river(part, dst, stitch_ri, stitch_vi);
    if is_last_on_ocean_river && !nav.is_blocked_between(dst_rv.id, stitch_vi, mouth_end_vi) {
        if let (Some(mouth_exit), Some(dst_harbor)) = (
            nav.mouth_exit(stitch_ri, dst.cell_id as usize),
            resolve_settlement_harbor(state, dst, Some(&mut part.harbor_cache)),
        ) {
            for k in (0..trib_tail.len()).step_by(2) {
                push_dedup_f32(&mut coords, [trib_tail[k] as f64, trib_tail[k + 1] as f64]);
            }
            append_mouth_to_harbor_connector(
                state,
                part,
                MouthDock { river: dst_rv, dock_vi: stitch_vi, exit: &mouth_exit },
                dst,
                &dst_harbor,
                &mut coords,
            );
        }
    }
    let traffic = RouteTraffic { trade: 0.72, administrative: 0.25, pilgrimage: 0.18, military: 0.2 };
    part.push_river_route(s, dst, coords, traffic);
}
