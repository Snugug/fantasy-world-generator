//! Stage 7 of station layout: assigns services to tracks, footprints added crossovers, and computes `local_box`.

use super::building_and_turntable::{SegPart, SegStreet};
use super::layout_context::StationLayoutContext;
use super::service_assignment_state::{assign_station_services, AssignInput, AssignLane};
use super::station_layout::{StationDir, StationGoodsLayout, StationPlatformKind, AB, TRACK_HALF_WIDTH_M};
use crate::core::trip_service_id_for;
use crate::gen::city::geom_helpers::Pt;

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    /// Builds `AssignLane` descriptors for service assignment from the laid-out lanes and throat fans.
    fn assign_lanes(&self) -> Vec<AssignLane> {
        self
            .lanes
            .iter()
            .enumerate()
            .map(|(i, ln)| AssignLane {
                y: ln.y,
                role: ln.role,
                conn_a: ln.conn_a,
                conn_b: ln.conn_b,
                track: self.throats.lane_index_to_track.get(i).copied().unwrap_or(-1),
                pts: self.throats.lane_local.get(i).cloned().unwrap_or_default(),
                run_y: AB {
                    a: self.throats.fan_a.toe.get(&i).map_or(ln.y, |t| t.run_y),
                    b: self.throats.fan_b.as_ref().and_then(|fb| fb.toe.get(&i)).map_or(ln.y, |t| t.run_y),
                },
            })
            .collect()
    }

    /// Tracks the goods depot's loading bank and cattle dock serve.
    fn goods_platform_tracks(&self) -> Vec<usize> {
        self
            .features
            .platforms
            .iter()
            .filter(|p| p.kind == StationPlatformKind::LoadingBank || p.kind == StationPlatformKind::CattleDock)
            .flat_map(|p| p.tracks.iter().copied())
            .collect()
    }

    /// The way along the axis the exchange lead trails (from its heel towards its toe).
    fn exchange_trailing(&self) -> Option<StationDir> {
        self.goods_choice.exchange_choice.map(|ex| {
            if (if ex.outward { -ex.yard.s_e } else { ex.yard.s_e }) > 0.0 {
                StationDir::AToB
            } else {
                StationDir::BToA
            }
        })
    }

    /// Facing crossovers added by `assign_station_services` are part of the station's core track footprint.
    fn add_assigned_track_footprints(&mut self) {
        for ti in self.tracks_before_assign..self.tracks_out.len() {
            let tp = self.tracks_out[ti].pts.clone();
            let mut k = 0;
            while k + 1 < tp.len() {
                self.add_seg(tp[k], tp[k + 1], TRACK_HALF_WIDTH_M, SegPart::Core, SegStreet::Track);
                k += 1;
            }
        }
    }

    /// The footprint's bounds in station coordinates: [s min, s max, y min, y max].
    fn footprint_local_box(&self) -> [f64; 4] {
        let (hub, u, l) = (self.hub, self.u, self.l);
        let mut local_box: [f64; 4] = [f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY];
        for sg in &self.ground.footprint_segs {
            for [px, py] in [[sg[0], sg[1]], [sg[2], sg[3]]] {
                let dx = px - hub[0];
                let dy = py - hub[1];
                let ss = dx * u[0] + dy * u[1];
                let cc = dx * l[0] + dy * l[1];
                local_box[0] = f64::min(local_box[0], ss - sg[4]);
                local_box[1] = f64::max(local_box[1], ss + sg[4]);
                local_box[2] = f64::min(local_box[2], cc - sg[4]);
                local_box[3] = f64::max(local_box[3], cc + sg[4]);
            }
        }
        local_box
    }

    /// Stage 7: assigns services to station tracks, records footprints of added crossovers, and computes `local_box`.
    pub(super) fn assign_services_and_bounds(&mut self) {
        let (hub, u, l) = (self.hub, self.u, self.l);
        let to_world = move |s: f64, y: f64| -> Pt { [hub[0] + u[0] * s + l[0] * y, hub[1] + u[1] * s + l[1] * y] };
        let lanes = self.assign_lanes();
        let goods_platform_tracks = self.goods_platform_tracks();
        let goods_side = if self.goods_choice.goods_layout == StationGoodsLayout::Yard && self.goods_choice.yard_choice.is_some() {
            Some(self.goods_choice.yard_choice.unwrap().side)
        } else {
            self.goods_choice.exchange_choice.map(|ex| ex.yard.side)
        };
        let exchange_trailing = self.exchange_trailing();
        let crossover_m = AB {
            a: self.zone_a + self.throats.fan_a.fan + 6.0,
            b: match self.throats.fan_b.as_ref() {
                Some(fb) => self.zone_b + fb.fan + 6.0,
                None => 0.0,
            },
        };
        let freight_tracks = self.freight.branch_tracks.clone();
        let exchange_sidings = self.freight.exchange_siding_tracks.clone();
        let mut tracks = std::mem::take(&mut self.tracks_out);
        let service_paths = assign_station_services(AssignInput {
            calls: &self.calls,
            params: &self.params,
            terminus: self.terminus,
            lanes,
            tracks: &mut tracks,
            freight_tracks,
            goods_platform_tracks: Some(goods_platform_tracks),
            double_at: self.double_at,
            track_spacing_m: self.d,
            turnout_n: self.n_turn,
            throat_ends_m: AB { a: self.throats.throat_a, b: if self.terminus { 0.0 } else { self.throats.throat_b } },
            zone_m: AB { a: self.zone_a, b: self.zone_b },
            crossover_m,
            platform_ends_m: AB { a: self.plat_end_a, b: self.plat_end_b },
            platform_half_m: self.half_l,
            goods_side,
            exchange_sidings: Some(exchange_sidings),
            trip_service_id: Some(trip_service_id_for(self.input.settlement.id)),
            exchange_trailing,
            building_side: self.features.building_side,
            to_world: &to_world,
        });
        self.tracks_out = tracks;
        self.service_paths = service_paths;
        self.add_assigned_track_footprints();
        self.local_box = self.footprint_local_box();
    }
}
