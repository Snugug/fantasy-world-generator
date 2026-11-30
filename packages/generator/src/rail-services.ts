// The train services of a rail network (the modules are in ./rail/services*.ts).
export { SERVICE_LENGTH_RULES, THROUGH_RUNNING_MAX_TURN_DEG, JUNCTION_RUN_ON_MAX_TURN_DEG } from './rail/services-rules.js';
export { deriveRailServices } from './rail/services.js';
export { leavingDirection } from './rail/services-geometry.js';
