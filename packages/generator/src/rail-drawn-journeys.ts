// What the planner reads off the drawn track between plans (the modules are in ./rail/drawn-*.ts).
export { type DrawnReadings, createDrawnReadings, type FarRoundLimits } from './rail/drawn-readings.js';
export { drawnFarRoundPairs, drawnStopShortEnds } from './rail/drawn-far-round.js';
export { drawnCrowded, drawnBadEnds, drawnCapitalsApart } from './rail/drawn-crowding.js';
export { drawnIdleRailStretches } from './rail/drawn-idle.js';
