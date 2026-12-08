//! Port of packages/generator/src/city/street-networks/add-line.ts.

use super::generate_street_network::StreetNetworkState;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;

impl StreetNetworkState {
    /// `addLine` (defaults `checkDry = true`, `clipToCity = true`, `allowStation = false`): clips a
    /// polyline strictly to dry land and emits exact bank-snapped bridges only when an actual dry road
    /// crosses a river cleanly from dry bank A to dry bank B inside the city.
    #[allow(clippy::too_many_arguments)]
    #[inline]
    pub(crate) fn add_line(
        &mut self,
        ctx: &CitySiteContext,
        tier: CityStreetTier,
        pts: Vec<Pt>,
        width_m: f64,
        check_dry: bool,
        clip_to_city: bool,
        allow_station: bool,
    ) {
        self.add_line_body(ctx, tier, pts, width_m, check_dry, clip_to_city, allow_station);
    }
}
