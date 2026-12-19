//! Port of packages/generator/src/city/street-networks/encode-new-raw-lines.ts.
//!
//! The running line's crossings are in `running_line_crossings.rs`, the precinct cuts in `precinct_street_cuts.rs`.

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::RAIL_BRIDGE_PARAPET_M;
use crate::core::{encode_meter_polyline, CityRailCrossing, CityStreetSegment, CityStreetTier, InstitutionKind};
use crate::gen::city::geom_helpers::polyline_length;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::STATION_TRACK_DRAW_WIDTH_M;

/// `minZoomOf`.
#[inline]
fn min_zoom_of(tier: CityStreetTier) -> u32 {
    if tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway || tier == CityStreetTier::Bridge || tier == CityStreetTier::RailSpur {
        7
    } else {
        10
    }
}

/// `TRANSIT_KINDS`.
pub(crate) fn is_transit_kind(kind: InstitutionKind) -> bool {
    matches!(
        kind,
        InstitutionKind::TeleportationCircle
            | InstitutionKind::Skyport
            | InstitutionKind::RailStation
            | InstitutionKind::Harbor
            | InstitutionKind::NavalYard
    )
}

impl StreetNetworkState {
    /// Takes rail spurs off the water, and encodes each river bridge deck (a freight branch's or a sanitized
    /// track's) first, so it is drawn beneath the track it carries.
    fn sanitize_spurs_and_encode_bridge_decks(&mut self, ctx: &CitySiteContext) {
        let station = ctx.station.as_ref();
        let (sanitized, mut bridge_decks) =
            super::sanitize_rail_spurs::sanitize_rail_spurs_over_water(ctx, std::mem::take(&mut self.raw_lines));
        self.raw_lines = sanitized;

        if let Some(st) = station {
            for t in &st.tracks {
                for span in t.bridges.iter().flatten() {
                    if span.len() < 2 || polyline_length(span) < 1.0 {
                        continue;
                    }
                    bridge_decks.push((span.clone(), Some(true)));
                }
            }
        }
        for (span, freight) in bridge_decks {
            let id = self.id_seq;
            self.id_seq += 1;
            self.streets.push(CityStreetSegment {
                id,
                tier: CityStreetTier::RailSpur,
                coords: encode_meter_polyline(&span),
                width_meters: STATION_TRACK_DRAW_WIDTH_M + 2.0 * RAIL_BRIDGE_PARAPET_M,
                min_zoom: min_zoom_of(CityStreetTier::RailSpur),
                rail_crossing: None,
                freight,
                rail_bridge: Some(true),
            });
        }
    }

    /// Part of `generateStreetNetwork`: `branchLines`, `minZoomOf`, `streets`, `idSeq`,
    /// `encodedRawCount`, `encodeNewRawLines` and what goes with them (the running line's crossings,
    /// the precinct cuts, the freight branch bridges and the first encoding pass).
    pub(crate) fn encode_new_raw_lines_part(&mut self, ctx: &CitySiteContext) {
        self.add_running_line_crossings(ctx);
        let crossings = std::mem::take(&mut self.crossings);
        self.raw_lines.extend(crossings.iter().cloned());
        self.crossings = crossings;
        self.cut_streets_at_precincts(ctx);
        self.connect_all_bridgeheads_to_streets(ctx);
        self.sanitize_spurs_and_encode_bridge_decks(ctx);
        // Lines are encoded as they are laid: streets joining key landmarks are added after the first pass.
        self.encode_new_raw_lines();
    }

    /// `encodeNewRawLines`.
    pub(crate) fn encode_new_raw_lines(&mut self) {
        while self.encoded_raw_count < self.raw_lines.len() {
            let item = &self.raw_lines[self.encoded_raw_count];
            self.encoded_raw_count += 1;
            if item.pts.len() < 2 {
                continue;
            }
            // A crossing's rails are as long as the street is wide.
            if polyline_length(&item.pts) < (if item.rail_crossing == Some(CityRailCrossing::Rails) { 1.0 } else { 4.0 }) {
                continue;
            }
            let id = self.id_seq;
            self.id_seq += 1;
            self.streets.push(CityStreetSegment {
                id,
                tier: item.tier,
                coords: encode_meter_polyline(&item.pts),
                width_meters: item.width_m,
                min_zoom: min_zoom_of(item.carries.unwrap_or(item.tier)),
                rail_crossing: item.rail_crossing,
                freight: if item.freight == Some(true) { Some(true) } else { None },
                rail_bridge: None,
            });
        }
    }
}
