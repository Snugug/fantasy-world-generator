// `RealmA11yFeature`, `CityA11yFeature`, `WardA11yFeature`, `LandmarkA11yFeature`, `RuralSiteA11yFeature`, `MapA11yFeature` and what goes with them.
import type { CityA11yLandmark, CityA11yWard } from '../../../worker/protocol.js';
import { formatSlugLabel } from '../../studioHelpers.js';
import type { AdministrativeTier, GeoBounds, InstitutionKind, RuralSiteKind } from '@fantasy-maps/core';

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
  landmarkKind: InstitutionKind;
  name: string;
  cityName: string;
  scaleLabel: string;
  lon: number;
  lat: number;
  subtitle: string;
  description: string;
}

export interface RuralSiteA11yFeature {
  kind: 'rural-site';
  id: string;
  siteId: number;
  polityId: number | null;
  siteKind: RuralSiteKind;
  specialty: string;
  name: string;
  realmName: string | null;
  lon: number;
  lat: number;
  subtitle: string;
  description: string;
}

export type MapA11yFeature =
  | RealmA11yFeature
  | CityA11yFeature
  | WardA11yFeature
  | LandmarkA11yFeature
  | RuralSiteA11yFeature;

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
  ruralSites?: RuralSiteA11yFeature[];
}

export interface CityA11yCacheEntry {
  wards: CityA11yWard[];
  landmarks: CityA11yLandmark[];
}

export const TIER_RANK: Record<AdministrativeTier, number> = {
  capital: 4,
  provincial: 3,
  municipal: 2,
  none: 1,
};

export function formatTierLabel(tier: AdministrativeTier): string {
  return tier === 'none' ? 'Village' : formatSlugLabel(tier);
}

export function buildCityWards(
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

export function buildCityLandmarks(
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
        landmarkKind: lm.kind,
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

/** One ward or one institution of a city, named by its id (the inspector's ward and institution buttons). */
export type CityItemRef = { kind: 'ward'; wardId: string } | { kind: 'landmark'; institutionId: string; wardId?: string };

/**
 * The map feature for a ward or an institution's landmark of a city, from the city's street-level
 * details. An institution with no building of its own on the map gives the ward it stands in.
 */
export function cityItemFeature(
  settlementId: number,
  cityName: string,
  cached: CityA11yCacheEntry | undefined,
  item: CityItemRef,
): WardA11yFeature | LandmarkA11yFeature | null {
  const wardOf = (wardId: string | undefined) =>
    wardId === undefined ? null : (buildCityWards(settlementId, cityName, cached).find((w) => w.wardId === wardId) ?? null);
  if (item.kind === 'ward') return wardOf(item.wardId);
  return (
    buildCityLandmarks(settlementId, cityName, cached).find((l) => l.institutionId === item.institutionId) ??
    wardOf(item.wardId)
  );
}
