//! Port of packages/generator/src/city/station-layout/assign-station-services.ts.

use super::assign_station_services_args::AssignStationServices;
use super::route_train::AssignInput;
use super::station_layout::StationServicePath;

/// Which track each service uses at the station, per direction of travel along its axis, and its way
/// through the station on that track, for drawing (see the TS doc comment for rules 1–5). Facing
/// crossovers it lays and the services it assigns are written into `inp.tracks`.
pub fn assign_station_services(inp: AssignInput) -> Vec<StationServicePath> {
    let mut st = AssignStationServices::assign(inp);
    st.add_id();
    st.paths
}
