export { type RailServiceKind, type RailEraParams, VICTORIAN_RAIL_PARAMS } from './rail-stations/rail-era-params.js';
export {
  type StationCall, stationsAlongService, type StationPlan, MAX_GOODS_SIDINGS, NO_GOODS_TONNES_PER_DAY,
} from './rail-stations/max-goods-sidings.js';
export {
  stretchIsSingleTrack, engineLengthFor,
  headshuntLengthFor, tripTrainLengthFor, goodsTrainLengthFor, type StretchTraffic, type StretchCapacity, MAX_HOLDING_POINTS,
  stretchCapacity, stationBuildingSize, platformFaces,
} from './rail-stations/stretch-capacity.js';
export { type RailStretchCapacity, railMainLineServiceIds, railStretchCapacities } from './rail-stations/plan-station.js';
export {
  HOLDING_POINT_TURNOUT_M, holdingPointSpanM, holdingPointStandM, holdingPointsAlong, stationApproachM,
} from './rail-stations/holding-points.js';
