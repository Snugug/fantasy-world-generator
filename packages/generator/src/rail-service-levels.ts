// How many trains a day each service runs (the modules are in ./rail/service-levels-*.ts).
export { DEMAND_CALIBRATION, DEMAND_MIN_KM, calibratedDemandK, demandK, gravityTripsPerDay, passengersPerTrain, type ServiceLevelContext, serviceLevelContext, kmAlong, isMainLine, busiestSectionPassengers, passengerTrainsPerDay, expressTrainsPerDay } from './rail/service-levels-passengers.js';
export { busiestSectionGoodsTonnes, goodsTrainsPerDay, deriveGoodsServices } from './rail/service-levels-goods.js';
export { withServiceLevels } from './rail/service-levels.js';
