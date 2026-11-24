import type { AdministrativeTier, GeoBounds } from '@fantasy-maps/core';
import type { CityA11yLandmark, CityA11yWard, WorldSummary } from '../../worker/protocol.js';
import { formatSlugLabel } from '../studioHelpers.js';

export const STREET_A11Y_MIN_ZOOM = 13.5;

export interface RealmA11yFeature {
  kind: 'realm';
  id: string;
  polityId: number;
  name: string;
  lon: number;
  lat: number;
  bounds: GeoBounds;
  settlementCount: number;
  subtitle: string;
  description: string;
}

export interface CityA11yFeature {
  kind: 'city';
  id: string;
  settlementId: number;
  polityId: number | null;
  name: string;
  realmName: string | null;
  tierLabel: string;
  population: number;
  lon: number;
  lat: number;
  subtitle: string;
  description: string;
}

export interface WardA11yFeature {
  kind: 'ward';
  id: string;
  settlementId: number;
  wardId: string;
  name: string;
  cityName: string;
  landUseLabel: string;
  lon: number;
  lat: number;
  subtitle: string;
  description: string;
}

export interface LandmarkA11yFeature {
  kind: 'landmark';
  id: string;
  settlementId: number;
  institutionId: string;
  name: string;
  cityName: string;
  scaleLabel: string;
  lon: number;
  lat: number;
  subtitle: string;
  description: string;
}

export type MapA11yFeature =
  | RealmA11yFeature
  | CityA11yFeature
  | WardA11yFeature
  | LandmarkA11yFeature;

export interface CityA11yNode {
  feature: CityA11yFeature;
  wards: WardA11yFeature[];
  landmarks: LandmarkA11yFeature[];
}

export interface RealmA11yGroup {
  key: string;
  label: string;
  realm: RealmA11yFeature | null;
  cities: CityA11yNode[];
}

export interface CityA11yCacheEntry {
  wards: CityA11yWard[];
  landmarks: CityA11yLandmark[];
}

const TIER_RANK: Record<AdministrativeTier, number> = {
  capital: 4,
  provincial: 3,
  municipal: 2,
  none: 1,
};

function formatTierLabel(tier: AdministrativeTier): string {
  return tier === 'none' ? 'Settlement' : formatSlugLabel(tier);
}

function buildCityWards(
  settlementId: number,
  cityName: string,
  cached: CityA11yCacheEntry | undefined,
): WardA11yFeature[] {
  if (!cached) return [];
  return [...cached.wards]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((w) => {
      const landUseLabel = formatSlugLabel(w.landUse);
      return {
        kind: 'ward',
        id: `ward-${settlementId}-${w.id}`,
        settlementId,
        wardId: w.id,
        name: w.name,
        cityName,
        landUseLabel,
        lon: w.lon,
        lat: w.lat,
        subtitle: `Ward · ${landUseLabel}`,
        description: `${landUseLabel} ward in ${cityName}. Press Enter to zoom closer.`,
      };
    });
}

function buildCityLandmarks(
  settlementId: number,
  cityName: string,
  cached: CityA11yCacheEntry | undefined,
): LandmarkA11yFeature[] {
  if (!cached) return [];
  return [...cached.landmarks]
    .sort((a, b) => a.localizedLabel.localeCompare(b.localizedLabel))
    .map((lm) => {
      const scaleLabel = formatSlugLabel(lm.scale);
      return {
        kind: 'landmark',
        id: `landmark-${settlementId}-${lm.institutionId}`,
        settlementId,
        institutionId: lm.institutionId,
        name: lm.localizedLabel,
        cityName,
        scaleLabel,
        lon: lm.lon,
        lat: lm.lat,
        subtitle: `Landmark · ${cityName}`,
        description: `${scaleLabel} landmark in ${cityName}. Press Enter to zoom closer.`,
      };
    });
}

/** Groups world polities, settlements, and optional street-level districts/landmarks for map accessibility navigation. */
export function buildRealmA11yGroups(
  summary: WorldSummary | null,
  cityA11yBySettlement: ReadonlyMap<number, CityA11yCacheEntry>,
  zoom: number,
): RealmA11yGroup[] {
  if (!summary) return [];

  const includeStreet = zoom >= STREET_A11Y_MIN_ZOOM;
  const polityById = new Map(summary.polities.map((p) => [p.id, p]));
  const citiesByPolity = new Map<number | null, CityA11yNode[]>();
  const popByPolity = new Map<number, number>();
  const tierBySettlementId = new Map<number, AdministrativeTier>();

  for (const s of summary.settlements) {
    tierBySettlementId.set(s.id, s.administrativeTier);
    const pid = s.polityId !== null && polityById.has(s.polityId) ? s.polityId : null;
    const realmName = pid !== null ? polityById.get(pid)!.name : null;
    const tierLabel = formatTierLabel(s.administrativeTier);
    const popStr = s.population.toLocaleString('en-US');
    const subtitle = realmName ? `${tierLabel} · ${realmName}` : `${tierLabel} · Unclaimed`;
    const description = realmName
      ? `${tierLabel} of ${realmName}, population ${popStr}. Press Enter to zoom to street level.`
      : `${tierLabel} in Unclaimed Frontier, population ${popStr}. Press Enter to zoom to street level.`;

    const cityFeature: CityA11yFeature = {
      kind: 'city',
      id: `city-${s.id}`,
      settlementId: s.id,
      polityId: pid,
      name: s.name,
      realmName,
      tierLabel,
      population: s.population,
      lon: s.lon,
      lat: s.lat,
      subtitle,
      description,
    };

    const cached = includeStreet ? cityA11yBySettlement.get(s.id) : undefined;
    const list = citiesByPolity.get(pid) ?? [];
    list.push({
      feature: cityFeature,
      wards: buildCityWards(s.id, s.name, cached),
      landmarks: buildCityLandmarks(s.id, s.name, cached),
    });
    citiesByPolity.set(pid, list);
    if (pid !== null) {
      popByPolity.set(pid, (popByPolity.get(pid) ?? 0) + s.population);
    }
  }

  for (const list of citiesByPolity.values()) {
    list.sort((a, b) => {
      const rankA = TIER_RANK[tierBySettlementId.get(a.feature.settlementId) ?? 'none'] ?? 0;
      const rankB = TIER_RANK[tierBySettlementId.get(b.feature.settlementId) ?? 'none'] ?? 0;
      if (rankB !== rankA) return rankB - rankA;
      if (b.feature.population !== a.feature.population) {
        return b.feature.population - a.feature.population;
      }
      return a.feature.name.localeCompare(b.feature.name);
    });
  }

  const sortedPolities = [...summary.polities].sort((a, b) => {
    const popDiff = (popByPolity.get(b.id) ?? 0) - (popByPolity.get(a.id) ?? 0);
    if (popDiff !== 0) return popDiff;
    return a.name.localeCompare(b.name);
  });

  const groups: RealmA11yGroup[] = [];
  for (const polity of sortedPolities) {
    const cities = citiesByPolity.get(polity.id) ?? [];
    const geo = summary.polityGeo?.[polity.id];
    const fallbackBounds = summary.meta.bounds;
    const anchorLon = geo
      ? geo.anchorLon
      : (cities[0]?.feature.lon ?? (fallbackBounds.minLon + fallbackBounds.maxLon) * 0.5);
    const anchorLat = geo
      ? geo.anchorLat
      : (cities[0]?.feature.lat ?? (fallbackBounds.minLat + fallbackBounds.maxLat) * 0.5);
    const bounds = geo?.bounds ?? fallbackBounds;
    const countLabel = `${cities.length} ${cities.length === 1 ? 'settlement' : 'settlements'}`;

    const realmFeature: RealmA11yFeature = {
      kind: 'realm',
      id: `realm-${polity.id}`,
      polityId: polity.id,
      name: polity.name,
      lon: anchorLon,
      lat: anchorLat,
      bounds,
      settlementCount: cities.length,
      subtitle: `Realm · ${countLabel}`,
      description: `Realm with ${countLabel}. Press Enter to fit realm on screen.`,
    };

    groups.push({
      key: `realm-${polity.id}`,
      label: polity.name,
      realm: realmFeature,
      cities,
    });
  }

  const unclaimed = citiesByPolity.get(null);
  if (unclaimed && unclaimed.length > 0) {
    groups.push({
      key: 'realm-unclaimed',
      label: 'Unclaimed Frontier',
      realm: null,
      cities: unclaimed,
    });
  }

  return groups;
}

/** Indexes all realm, city, ward, and landmark accessibility features by feature ID. */
export function indexA11yFeatures(groups: readonly RealmA11yGroup[]): Map<string, MapA11yFeature> {
  const map = new Map<string, MapA11yFeature>();
  for (const group of groups) {
    if (group.realm) map.set(group.realm.id, group.realm);
    for (const city of group.cities) {
      map.set(city.feature.id, city.feature);
      for (const ward of city.wards) map.set(ward.id, ward);
      for (const lm of city.landmarks) map.set(lm.id, lm);
    }
  }
  return map;
}

/** Computes screen-space translation centering an element border box on (screenX, screenY). */
export function computeScreenSpaceCanvasTransform(
  screenX: number,
  screenY: number,
  elementWidth: number,
  elementHeight: number,
  offsetY: number = 0,
): { tx: number; ty: number; toDOMMatrix: () => DOMMatrix } {
  const tx = screenX - elementWidth * 0.5;
  const ty = screenY - elementHeight * 0.5 + offsetY;
  return {
    tx,
    ty,
    toDOMMatrix: () => new DOMMatrix().translate(tx, ty),
  };
}
