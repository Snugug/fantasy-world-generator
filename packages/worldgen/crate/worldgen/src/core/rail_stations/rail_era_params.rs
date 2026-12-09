//! Port of packages/core/src/rail-stations/rail-era-params.ts.
//!
//! Train service levels and station layouts. The era's values live in one table
//! (`VICTORIAN_RAIL_PARAMS`); see the TS file for each value's source.

use fmg_js::js_string_enum;

js_string_enum! {
    /// A train service carries passengers or goods; both run over the same track.
    pub enum RailServiceKind {
        Passenger = "passenger",
        Goods = "goods",
    }
}

/// `RailEraParams.buildingTierScale`: size multiplier by the town's administrative tier.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BuildingTierScale {
    pub capital: f64,
    pub provincial: f64,
    pub municipal: f64,
    pub none: f64,
}

/// The era's values the service and station calculations read (fields in TS order).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RailEraParams {
    // ---- Passenger service
    /// Seats in one carriage. S: 24-34 seats per four-wheel carriage, Britain 1873-76.
    pub seats_per_carriage: f64,
    /// Carriages a passenger train is counted at for passenger demand (rail-service-levels.ts; every line is floor-bound, so it decides no train count today). E.
    pub carriages_per_train: f64,
    /// Carriages in a main-line or express train (a service `isMainLine` calls a main line, or an
    /// express): what the platforms it calls at must hold. S/E: c.1840–1880 four-wheeler trains ran 4–8
    /// carriages (research_notes/Train frequency and platform need/line_frequencies.md, from the cited
    /// per-coach figures); the main line takes the top of that range (the report's own default, 6, is E).
    pub carriages_per_main_train: f64,
    /// Carriages in a branch train (any other passenger service). S/E: the bottom of the same 4–8 range (the report's E default is 3).
    pub carriages_per_branch_train: f64,
    /// Share of seats filled over the day. E.
    pub load_factor: f64,
    /// Passenger trains a day each way at least, on a branch line. S: Dyke branch, 4 a day.
    pub min_passenger_trains_branch: f64,
    /// Passenger trains a day each way at least, on a main line. S: Brighton-Shoreham 1844, 9 a day.
    pub min_passenger_trains_main: f64,
    /// Most passenger trains a day each way on any one service. E.
    pub max_passenger_trains: f64,
    /// Rail trips a day between two towns = k x pop_a x pop_b / km^gamma. k calibrated: S Liverpool & Manchester 1831.
    pub demand_k: f64,
    /// Distance exponent of the gravity model. B: 1.44-1.94 fitted on modern rail (England & Wales, China); 1.7.
    pub demand_gamma: f64,
    // ---- Stopping patterns (generator rail-service-patterns.ts)
    /// All-stations trains a day each way a line keeps at least, whatever expresses run. S: Railway Regulation Act 1844, one a day each way.
    pub min_stopping_trains: f64,
    /// Stations an express must pass without calling, at least, to be run. E.
    pub express_min_skipped_stations: f64,
    /// Minutes a stop costs a train beyond its dwell: braking in and getting away again. E (Victorian steam, ~40 mph line speed).
    pub stop_penalty_minutes: f64,
    /// Minutes an express must save over the all-stations train, at least, to be run (skipped stops x (dwell + stop penalty)). E.
    pub express_min_minutes_saved: f64,
    /// Share of the trips between an express's calling towns that ride the express. S: London & Birmingham 1838, 3 limited-stop trains of 8.
    pub express_demand_share: f64,
    /// Most express trains a day each way on one express service. S: 16-29 expresses a day each way on the Anglo-Scottish routes, 1888.
    pub max_express_trains: f64,
    // ---- Goods service
    /// Tonnes one goods train carries. S: 116 t, Stockton & Darlington 1838; up to ~245 t by 1900 (B: US early 1900s).
    pub goods_tonnes_per_train: f64,
    /// Goods trains a day each way at least on a line with goods stations (the pick-up goods). S: Britain, one a day.
    pub min_goods_trains: f64,
    /// One goods train takes the track of this many passenger trains (it runs at half the speed). S: 16 vs 8 mph, 1831.
    pub goods_path_weight: f64,
    /// Goods tonnes a day handled per siding in a goods yard. E.
    pub goods_tonnes_per_siding: f64,
    /// Most sidings a goods yard beside the passenger station holds; a town whose goods need more gets a
    /// separate goods station on a freight branch. E (site limit: the strip behind a platform, L "the
    /// combined yard would overflow"; a village or small town yard is 2–4 sidings, L).
    pub max_yard_sidings: f64,
    /// A port's goods go to a goods depot at its quays on a dock branch where its station is at least
    /// this far from the quays (beyond a short cart haul) ... E.
    pub dock_branch_min_distance_m: f64,
    /// ... and its goods fill at least this many sidings (a town yard, not a halt's siding). E (L: village or small town yard 2–4 sidings).
    pub dock_branch_min_sidings: f64,
    /// Tonnes one goods wagon carries. S: S&DR 1838, 116 t in 28 wagons ≈ 4.1 t (T).
    pub wagon_tonnes: f64,
    /// Length of one goods wagon over buffers, metres. E (a Victorian four-wheel wagon, about 15–18 ft).
    pub wagon_length_m: f64,
    /// Longest river crossing a freight branch may bridge to reach its goods station (rule 9d), bank to
    /// bank with the abutments, metres. E: Victorian dock and harbour lines bridged town rivers and dock
    /// entrances on a few girder spans and a swing span (Bristol Harbour Railway's Ashton swing bridge
    /// over the New Cut, 1906); never the open sea or a lake.
    pub branch_bridge_max_span_m: f64,
    /// Wagons in a trip train working a dock branch between the station's exchange sidings and the
    /// depot (rule 9c). I: reports/Steam goods working and engine turning.md rule 5, "10–30 wagons on
    /// an open dock branch" (no period working timetable gives one).
    pub trip_train_wagons: f64,
    /// Wagons the depot's engine draws onto its headshunt at once to set them to a loading bank or quay
    /// siding (rule 9c). I: the same report, rule 16, "the length of the engine plus one quay cut (6–12
    /// wagons)".
    pub quay_cut_wagons: f64,
    /// Exchange sidings at a station whose goods go to a depot, where the main-line goods train leaves
    /// and collects the depot's wagons and the trip train meets them (rule 9c). S: the same report,
    /// rule 1 (the main-line goods "stops at the town station and sets down or collects dock wagons on
    /// sidings there"); the count is E (one road for wagons in, one for wagons out).
    pub exchange_sidings: f64,
    /// Diameter of the engine turntable at a station where trains turn back (rule 13), metres. S:
    /// reports/Steam goods working and engine turning.md rule 20 (Britain 50–55 ft 1880–1900; Swanage
    /// branch terminus 55 ft); 55 ft = 16.8 m, turning the era's engine and tender (15 m).
    pub turntable_diameter_m: f64,
    // ---- Line capacity and holding points (rule 11)
    /// Passenger train speed on the open line, km/h. S: 16 mph, Liverpool & Manchester 1831 (T). Goods run at this ÷ goodsPathWeight (8 mph, S 1831).
    pub passenger_speed_kmh: f64,
    /// Minutes one train holds a double-track line before the next may follow (block or time-interval working). E (T: h_min 10 min, Victorian block working unsourced).
    pub headway_minutes: f64,
    /// Minutes a single-track train adds to its running time for the crossing at each end (token, points). E (T: t_m 3 min).
    pub crossing_margin_minutes: f64,
    /// Highest share of the day a single-track section may be occupied. B: US NCRRP 2014, half the theoretical capacity (T).
    pub single_track_utilisation_cap: f64,
    /// Most passing loops a branch stretch is laid single with (rule 13): a branch whose traffic would
    /// need more crossing places than this between its stations is doubled instead. E (a Victorian
    /// single line had a crossing place at its stations and seldom more than one or two loops between).
    pub max_passing_loops_per_stretch: f64,
    // ---- Station building (rule 12)
    /// Building length along the platforms for a station's first face, metres: booking office, booking hall, one waiting room. E.
    pub building_base_length_m: f64,
    /// Building length added per platform face beyond it (another waiting room, porters' and parcels rooms), metres. E.
    pub building_length_per_face_m: f64,
    /// Building depth for the first face, metres. E (a two-room-deep station house).
    pub building_base_depth_m: f64,
    /// Building depth added per platform face beyond the first, metres, up to `buildingMaxDepthM`. E.
    pub building_depth_per_face_m: f64,
    /// Deepest station building, metres. E.
    pub building_max_depth_m: f64,
    /// Forecourt (cab yard) depth in front of the building for the first face, metres. E.
    pub forecourt_base_depth_m: f64,
    /// Forecourt depth added per platform face beyond the first, metres. E.
    pub forecourt_depth_per_face_m: f64,
    /// Share of its platforms a station building runs along at least (rule 12): booking hall, waiting
    /// rooms, parcels and refreshment rooms behind the platform the trains stand at. E (a Victorian
    /// through station's buildings ran about a third of the platform).
    pub building_platform_share: f64,
    /// Size multiplier by the town's administrative tier (rule 12): a capital's station is the grand
    /// building of its town, a provincial seat's a large one. E.
    pub building_tier_scale: BuildingTierScale,
    // ---- Platform occupation
    /// Hours a day trains run. E.
    pub operating_hours: f64,
    /// Minutes a stopping train stands at a platform. B: The Hague 1999, about 2.5 min.
    pub dwell_minutes: f64,
    /// Minutes a terminating train stands before it returns (with running round). E.
    pub turnback_minutes: f64,
    /// Minutes a train holds the track entering and leaving (approach and clearing). E.
    pub approach_clear_minutes: f64,
    /// Highest share of the day a platform track may be occupied. B: 0.65 modern all-day.
    pub utilisation_cap: f64,
    // ---- Geometry (metres)
    /// Track centres on the open line and between plain station tracks. S: Britain ~3.26 m (Victorian).
    pub track_spacing_m: f64,
    /// Track centres across a side platform (track to the far track past the platform). B: Germany >= 6 m.
    pub side_platform_track_spacing_m: f64,
    /// Track centres across an island platform. B: Germany >= 9 m.
    pub island_platform_track_spacing_m: f64,
    /// Width of a side platform. B: Network Rail minimum 2.5 m.
    pub side_platform_width_m: f64,
    /// Width of an island platform. B: Network Rail minimum 4.0 m.
    pub island_platform_width_m: f64,
    /// Length of one carriage. S: 9.86 m, Britain 1876.
    pub carriage_length_m: f64,
    /// Platform length beyond the longest train. B: Network Rail +5 m.
    pub platform_margin_m: f64,
    /// Length of the engine (with tender) at the head of a train. E (Train frequency report, L_engine 15 m). Optional; 15 m when absent.
    pub engine_length_m: Option<f64>,
    /// Plain track between a platform's end and the first points. B: 100-200 m by speed; E for Victorian speeds.
    pub platform_to_points_m: f64,
    /// Turnout number (1 in N) in stations and yards. B: LMS 1928, 1 in 8.
    pub station_turnout_n: f64,
    /// Turnout number (1 in N) at junctions. B: LMS 1928, 1 in 12.
    pub junction_turnout_n: f64,
}

/// Victorian (Britain first, about 1840-1900) defaults.
pub const VICTORIAN_RAIL_PARAMS: RailEraParams = RailEraParams {
    seats_per_carriage: 30.0,
    carriages_per_train: 5.0,
    carriages_per_main_train: 8.0,
    carriages_per_branch_train: 4.0,
    load_factor: 0.6,
    min_passenger_trains_branch: 4.0,
    min_passenger_trains_main: 9.0,
    max_passenger_trains: 30.0,
    demand_k: 0.0,
    demand_gamma: 1.7,
    min_stopping_trains: 1.0,
    express_min_skipped_stations: 3.0,
    stop_penalty_minutes: 3.0,
    express_min_minutes_saved: 15.0,
    express_demand_share: 0.375,
    max_express_trains: 29.0,
    goods_tonnes_per_train: 180.0,
    min_goods_trains: 1.0,
    goods_path_weight: 2.0,
    goods_tonnes_per_siding: 120.0,
    max_yard_sidings: 6.0,
    dock_branch_min_distance_m: 400.0,
    dock_branch_min_sidings: 2.0,
    wagon_tonnes: 4.1,
    wagon_length_m: 5.5,
    branch_bridge_max_span_m: 300.0,
    trip_train_wagons: 20.0,
    quay_cut_wagons: 8.0,
    exchange_sidings: 2.0,
    turntable_diameter_m: 16.8,
    passenger_speed_kmh: 25.75,
    headway_minutes: 10.0,
    crossing_margin_minutes: 3.0,
    single_track_utilisation_cap: 0.5,
    max_passing_loops_per_stretch: 2.0,
    building_base_length_m: 12.0,
    building_length_per_face_m: 6.0,
    building_base_depth_m: 8.0,
    building_depth_per_face_m: 1.0,
    building_max_depth_m: 16.0,
    forecourt_base_depth_m: 8.0,
    forecourt_depth_per_face_m: 2.0,
    building_platform_share: 0.3,
    building_tier_scale: BuildingTierScale { capital: 2.0, provincial: 1.5, municipal: 1.0, none: 1.0 },
    operating_hours: 16.0,
    dwell_minutes: 2.5,
    turnback_minutes: 20.0,
    approach_clear_minutes: 2.0,
    utilisation_cap: 0.65,
    track_spacing_m: 3.4,
    side_platform_track_spacing_m: 6.0,
    island_platform_track_spacing_m: 9.0,
    side_platform_width_m: 3.0,
    island_platform_width_m: 5.0,
    carriage_length_m: 9.86,
    platform_margin_m: 5.0,
    engine_length_m: Some(15.0),
    platform_to_points_m: 60.0,
    station_turnout_n: 8.0,
    junction_turnout_n: 12.0,
};
