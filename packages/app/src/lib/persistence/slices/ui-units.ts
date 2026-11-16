import {
  DISTANCE_UNITS,
  TEMPERATURE_UNITS,
  type DistanceUnit,
  type TemperatureUnit,
} from '../../studioHelpers';
import { defineSlice } from '../registry';

export interface UiUnits {
  distanceUnit: DistanceUnit;
  tempUnit: TemperatureUnit;
}

export function isUiUnits(v: unknown): v is UiUnits {
  if (typeof v !== 'object' || v === null) return false;
  const u = v as Record<string, unknown>;
  return (
    (DISTANCE_UNITS as readonly unknown[]).includes(u.distanceUnit) &&
    (TEMPERATURE_UNITS as readonly unknown[]).includes(u.tempUnit)
  );
}

export const uiUnitsSlice = defineSlice<UiUnits>({
  key: 'ui.units',
  version: 1,
  defaults: () => ({ distanceUnit: 'metric', tempUnit: 'celsius' }),
  validate: isUiUnits,
});
