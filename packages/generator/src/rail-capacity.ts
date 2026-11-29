/**
 * Re-exports line capacity per stretch of track and holding-point calculations from `@fantasy-maps/core`
 * so both `@fantasy-maps/generator` (station refuge loops) and `@fantasy-maps/tiles` (open-line
 * passing loops and intermediate refuges) share one source of truth.
 */
export {
  railMainLineServiceIds,
  railStretchCapacities,
  type RailStretchCapacity,
} from '@fantasy-maps/core';
