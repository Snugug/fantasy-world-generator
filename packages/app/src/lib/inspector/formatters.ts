// Formatting, route travel estimation, SVG ring projection, and breadcrumb helpers for the inspector.
import {
  resolveInstitutionLabel,
  type Institution,
  type InstitutionKind,
  type Route,
  type Settlement,
  type TravelSpeedsKmh,
} from '@fantasy-maps/core';
import type { HitRailServiceSummary, HitTestResult } from '../renderer/hit-types.js';
import { formatSlugLabel, type DistanceUnit } from '../studioHelpers.js';
import type { BreadcrumbItem } from './types.js';

/** Honest qualitative height classification for `CityBuilding.heightClass` (`1 | 2 | 3`). */
export function formatBuildingHeightClass(heightClass: 1 | 2 | 3): 'Low' | 'Medium' | 'Tall' {
  switch (heightClass) {
    case 3:
      return 'Tall';
    case 2:
      return 'Medium';
    default:
      return 'Low';
  }
}

export function formatDistanceKm(km: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const mi = km * 0.621371;
    return mi >= 100
      ? `${Math.round(mi).toLocaleString('en-US')} mi`
      : `${(Math.round(mi * 10) / 10).toLocaleString('en-US')} mi`;
  }
  return km >= 100
    ? `${Math.round(km).toLocaleString('en-US')} km`
    : `${(Math.round(km * 10) / 10).toLocaleString('en-US')} km`;
}

export function formatChannelWidth(meters: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const ft = Math.round(meters * 3.28084);
    return `${ft.toLocaleString('en-US')} ft`;
  }
  return `${Math.round(meters).toLocaleString('en-US')} m`;
}

export function routeLengthKm(
  route: Pick<Route, 'lengthMeters' | 'coordinates'>,
  radiusM: number,
): number {
  if (typeof route.lengthMeters === 'number' && route.lengthMeters > 0) {
    return route.lengthMeters / 1000;
  }
  const coords = route.coordinates;
  let totalM = 0;
  const toRad = Math.PI / 180;
  for (let i = 0; i + 3 < coords.length; i += 2) {
    const phi1 = coords[i + 1]! * toRad;
    const phi2 = coords[i + 3]! * toRad;
    const dPhi = phi2 - phi1;
    const dLam = (coords[i + 2]! - coords[i]!) * toRad;
    const a =
      Math.sin(dPhi * 0.5) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLam * 0.5) ** 2;
    totalM += 2 * radiusM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }
  return totalM / 1000;
}

/** Concise service label matching owner UI copy rules (`Express Passenger` | `Passenger` | `Goods`). */
export function formatRailServiceName(
  service: Pick<HitRailServiceSummary, 'kind' | 'pattern'>,
): 'Express Passenger' | 'Passenger' | 'Goods' {
  if (service.kind === 'goods') return 'Goods';
  return service.pattern === 'express' ? 'Express Passenger' : 'Passenger';
}

/**
 * Estimates point-to-point route travel time in minutes using configured `TravelSpeedsKmh`.
 * Returns `null` for `teleportation` (instantaneous).
 */
export function estimateRouteTravelMinutes(
  route: Pick<Route, 'medium' | 'surface' | 'lengthMeters' | 'coordinates'>,
  speeds: TravelSpeedsKmh,
  planetRadiusMeters: number,
): number | null {
  if (route.medium === 'teleportation') return null;
  const km = routeLengthKm(route, planetRadiusMeters);
  let speedKmh: number;
  switch (route.medium) {
    case 'rail':
      speedKmh = speeds.rail;
      break;
    case 'airship':
      speedKmh = speeds.airship;
      break;
    case 'sea':
      speedKmh = speeds.sea;
      break;
    case 'river':
      speedKmh = speeds.river;
      break;
    default: {
      const key = route.surface ?? 'unpaved-road';
      speedKmh = speeds[key] ?? speeds['unpaved-road'];
      break;
    }
  }
  const safeSpeed = Math.max(1, speedKmh);
  return Math.max(5, Math.round((km / safeSpeed) * 60));
}

/**
 * Estimates end-to-end journey time (minutes) for a `RailService`, accounting for distance,
 * service operating speed, acceleration/deceleration, and intermediate station dwell/loading.
 */
export function estimateRailServiceDurationMinutes(
  service: Pick<HitRailServiceSummary, 'kind' | 'pattern' | 'stationIds' | 'totalDistanceKm'>,
  railSpeedKmh: number,
): number {
  const baseSpeed = Math.max(10, railSpeedKmh);
  const speedMultiplier =
    service.kind === 'goods' ? 0.62 : service.pattern === 'express' ? 1.24 : 0.94;
  const runningHours = service.totalDistanceKm / (baseSpeed * speedMultiplier);
  const intermediateStops = Math.max(0, service.stationIds.length - 2);
  const minutesPerStop = service.kind === 'goods' ? 22 : service.pattern === 'express' ? 9 : 6;
  const terminalHandlingMinutes = service.kind === 'goods' ? 18 : 6;
  return Math.max(
    12,
    Math.round(runningHours * 60 + intermediateStops * minutesPerStop + terminalHandlingMinutes),
  );
}

export function formatDuration(minutes: number): string {
  const mins = Math.max(1, Math.round(minutes));
  if (mins < 60) return `~${mins}m`;
  const totalHours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (totalHours >= 48) {
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    return remHours > 0 ? `~${days}d ${remHours}h` : `~${days}d`;
  }
  return remMins >= 5 ? `~${totalHours}h ${remMins}m` : `~${totalHours}h`;
}

/** Builds hierarchical breadcrumbs (broad -> narrow) up to the inspected subject's parent container. */
export function buildBreadcrumbs(params: {
  polity?: { id: number; name: string } | null;
  province?: { id: number; name: string } | null;
  municipality?: { id: number; name: string } | null;
  settlement?: { id: number; name: string } | null;
  ward?: { id: string; name: string } | null;
}): BreadcrumbItem[] {
  const items: BreadcrumbItem[] = [];
  if (params.polity) {
    items.push({
      id: `realm-${params.polity.id}`,
      label: params.polity.name,
      target: { kind: 'realm', id: params.polity.id },
    });
  }
  if (params.province) {
    items.push({
      id: `province-${params.province.id}`,
      label: params.province.name,
      target: { kind: 'province', id: params.province.id },
    });
  }
  if (params.municipality) {
    items.push({
      id: `municipality-${params.municipality.id}`,
      label: params.municipality.name,
      target: { kind: 'municipality', id: params.municipality.id },
    });
  }
  if (params.settlement) {
    items.push({
      id: `settlement-${params.settlement.id}`,
      label: params.settlement.name,
      target: { kind: 'settlement', settlementId: params.settlement.id },
    });
  }
  if (params.ward && params.settlement) {
    items.push({
      id: `ward-${params.settlement.id}-${params.ward.id}`,
      label: params.ward.name,
      target: { kind: 'ward', settlementId: params.settlement.id, wardId: params.ward.id },
    });
  }
  return items;
}

/** Converts flattened `[lon0, lat0, ...]` closed rings into a single SVG path string in screen px. */
export function ringsToSvgPath(
  outlines: readonly number[][],
  project: (lon: number, lat: number) => [number, number],
): string | null {
  let path = '';
  for (const ring of outlines) {
    if (ring.length < 6) continue;
    let sub = '';
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const [x, y] = project(ring[i]!, ring[i + 1]!);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        sub = '';
        break;
      }
      sub += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    if (sub) path += `${sub}Z`;
  }
  return path.length > 0 ? path : null;
}

export const SACRED_INSTITUTION_KINDS = new Set<InstitutionKind>(['temple', 'monastery', 'shrine']);
export const SEAT_INSTITUTION_KINDS = new Set<InstitutionKind>(['palace', 'parliament']);
const CITY_PREFIXED_KINDS = new Set<InstitutionKind>([
  'citadel',
  'university',
  'library',
  'archive',
  'academy',
  'observatory',
  'theater',
  'arena',
  'racecourse',
  'bathhouse',
  'waterworks',
  'garden',
  'park',
  'arcane-spire',
  'skyport',
  'rail-station',
  'harbor',
  'teleportation-circle',
  'caravanserai',
  'manufactory',
  'naval-yard',
  'armory',
  'mint',
  'guildhall',
  'bank',
  'courthouse',
  'embassy',
  'treasury',
]);

function cleanDedicationTag(tag?: string): string | null {
  if (!tag) return null;
  const trimmed = tag.trim();
  if (!trimmed) return null;
  const parenIdx = trimmed.indexOf(' (');
  return parenIdx > 0 ? trimmed.slice(0, parenIdx).trim() : trimmed;
}

/**
 * Formats an institution label with descriptive dedication or place context so landmarks and city
 * buildings are distinguishable across a realm (e.g. `Sobor Cathedral of Kalyug`, `Yaroslav University`).
 */
export function formatInstitutionDisplayName(
  inst: Pick<Institution, 'kind' | 'scale' | 'domain' | 'tag'>,
  settlement: Pick<Settlement, 'name' | 'architecture'>,
  ctx?: { territoryName?: string | null; religionName?: string | null },
): string {
  const archStyle = settlement.architecture?.primaryStyle ?? 'medieval-european';
  const baseLabel = resolveInstitutionLabel(inst.kind, archStyle, inst.scale);
  const dedication = cleanDedicationTag(inst.tag) ?? ctx?.religionName ?? null;

  if (SACRED_INSTITUTION_KINDS.has(inst.kind) || inst.domain === 'religious') {
    if (dedication && !baseLabel.toLowerCase().includes(dedication.toLowerCase())) {
      return `${baseLabel} of ${dedication}`;
    }
    if (!baseLabel.toLowerCase().includes(settlement.name.toLowerCase())) {
      return `${settlement.name} ${baseLabel}`;
    }
    return baseLabel;
  }

  if (SEAT_INSTITUTION_KINDS.has(inst.kind)) {
    const place = ctx?.territoryName?.trim() || settlement.name;
    if (!baseLabel.toLowerCase().includes(place.toLowerCase())) {
      return `${baseLabel} of ${place}`;
    }
    return baseLabel;
  }

  if (CITY_PREFIXED_KINDS.has(inst.kind) || inst.scale === 'monumental' || inst.scale === 'major') {
    if (!baseLabel.toLowerCase().includes(settlement.name.toLowerCase())) {
      return `${settlement.name} ${baseLabel}`;
    }
  }

  return baseLabel;
}

/**
 * Formats a reoccupied ruin anchor distinctly using its precursor culture when available.
 */
export function formatRuinDisplayName(
  settlement: Pick<Settlement, 'name'>,
  substrateCultureName?: string | null,
): string {
  const cleanSubstrate = substrateCultureName?.trim();
  if (cleanSubstrate && !cleanSubstrate.toLowerCase().includes('sanctuary')) {
    return `${cleanSubstrate} Sanctuary Ruins`;
  }
  return `${settlement.name} Sanctuary Ruins`;
}

/**
 * Resolves the concrete `Produces` label for an inspected peri-urban parcel.
 * Prefers the authoritative `periUrbanProduces` string emitted by spatial hit-testing,
 * suppresses `Produces` for resting fallow fields, and falls back to `periUrbanGood`
 * only when no concrete output label is available.
 */
export function resolvePeriUrbanProduces(
  hit: Pick<HitTestResult, 'periUrbanLabel' | 'periUrbanGood' | 'periUrbanProduces'>,
): string | null {
  if (hit.periUrbanProduces != null) return hit.periUrbanProduces;
  if (hit.periUrbanLabel?.trim().toLowerCase() === 'fallow') return null;
  return hit.periUrbanGood ? formatSlugLabel(hit.periUrbanGood) : null;
}
