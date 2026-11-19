import {
  DEFAULT_TRAVEL_SPEEDS_KMH,
  MAX_TRAVEL_SPEED_KMH,
  MIN_TRAVEL_SPEED_KMH,
  TRAVEL_MODES,
  type TravelSpeedsKmh,
} from '../../studioHelpers';
import { defineSlice } from '../registry';

export function isTravelSpeeds(v: unknown): v is TravelSpeedsKmh {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return TRAVEL_MODES.every((m) => {
    const s = r[m];
    return typeof s === 'number' && Number.isFinite(s) && s >= MIN_TRAVEL_SPEED_KMH && s <= MAX_TRAVEL_SPEED_KMH;
  });
}

export const uiTravelSpeedsSlice = defineSlice<TravelSpeedsKmh>({
  key: 'ui.travelSpeeds',
  version: 1,
  defaults: () => ({ ...DEFAULT_TRAVEL_SPEEDS_KMH }),
  validate: isTravelSpeeds,
});
