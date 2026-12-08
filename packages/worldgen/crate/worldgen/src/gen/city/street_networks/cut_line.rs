//! Port of packages/generator/src/city/street-networks/cut-line.ts.

use rustc_hash::FxHashSet;

use super::generate_street_network::StreetNetworkState;
use super::street_network_cut_line_args::CutLineState;
use crate::gen::city::site_context::CitySiteContext;

impl StreetNetworkState {
    /// Part of `generateStreetNetwork`: the block at `sb`, `blockM`, `maxStationCrossingM`, `out`,
    /// `pieces`, `isMainLine` and what goes with them (`streetNetworkCutLine`; only with a station).
    pub(crate) fn cut_line(&mut self, ctx: &CitySiteContext) {
        let station = ctx.station.as_ref().expect("cut_line needs a station");
        let lines = std::mem::take(&mut self.raw_lines);
        let is_yard: FxHashSet<usize> = self.yard_road_lines.iter().copied().collect();
        let block_m = self.profile.block_size_m;
        let mut st = CutLineState {
            net: self,
            ctx,
            station,
            sb: station.bbox,
            block_m,
            max_station_crossing_m: 240.0,
            lines,
            out: Vec::new(),
            pieces: Vec::new(),
            is_yard,
            b_s0: f64::INFINITY,
            b_s1: f64::NEG_INFINITY,
            b_y0: f64::INFINITY,
            b_y1: f64::NEG_INFINITY,
            approach: None,
            dropped: FxHashSet::default(),
            links: Vec::new(),
            targets: Vec::new(),
            approach_joined: false,
            main_tracks: Vec::new(),
        };
        st.route_main_bypass_part();
        st.cut_line_part();
        st.tail_to_junction_part();
        st.on_street_part();
    }
}
