// `buildRealmA11yGroups`, `indexA11yFeatures`, `featurePriorityRank`, `featureScaleMagnitude`.
import type { WorldSummary } from '../../../worker/protocol.js';
import {
  buildCityLandmarks,
  buildCityWards,
  type CityA11yCacheEntry,
  type CityA11yFeature,
  type CityA11yNode,
  formatTierLabel,
  type MapA11yFeature,
  type RealmA11yFeature,
  type RealmA11yGroup,
  type RuralSiteA11yFeature,
  STREET_A11Y_MIN_ZOOM,
  TIER_RANK,
} from './city-item-feature.js';
import { type AdministrativeTier, ruralSiteTypeLabel } from '@fantasy-maps/core';

function groupCitiesByPolity(
  summary: WorldSummary,
  polityById: ReadonlyMap<number, WorldSummary['polities'][number]>,
  cityA11yBySettlement: ReadonlyMap<number, CityA11yCacheEntry>,
  includeStreet: boolean,
  activeStreetSettlementId: number | null,
): { citiesByPolity: Map<number | null, CityA11yNode[]>; popByPolity: Map<number, number> } {
  const citiesByPolity = new Map<number | null, CityA11yNode[]>();
  const popByPolity = new Map<number, number>();
  const tierBySettlementId = new Map<number, AdministrativeTier>();

  for (const s of summary.settlements) {
    tierBySettlementId.set(s.id, s.administrativeTier);
    const pid = s.polityId !== null && polityById.has(s.polityId) ? s.polityId : null;
    const realmName = pid !== null ? polityById.get(pid)!.name : null;
    const tierLabel = formatTierLabel(s.administrativeTier);
    const popStr = s.population.toLocaleString('en-US');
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
      subtitle: realmName ? `${tierLabel} · ${realmName}` : `${tierLabel} · Unclaimed`,
      description: realmName
        ? `${tierLabel} of ${realmName}, population ${popStr}. Press Enter to zoom to street level.`
        : `${tierLabel} in Unclaimed Frontier, population ${popStr}. Press Enter to zoom to street level.`,
    };
    const allowStreet =
      includeStreet && (activeStreetSettlementId == null || s.id === activeStreetSettlementId);
    const cached = allowStreet ? cityA11yBySettlement.get(s.id) : undefined;
    const list = citiesByPolity.get(pid) ?? [];
    list.push({
      feature: cityFeature,
      wards: buildCityWards(s.id, s.name, cached),
      landmarks: buildCityLandmarks(s.id, s.name, cached),
    });
    citiesByPolity.set(pid, list);
    if (pid !== null) popByPolity.set(pid, (popByPolity.get(pid) ?? 0) + s.population);
  }

  for (const list of citiesByPolity.values()) {
    list.sort((a, b) => {
      const rankA = TIER_RANK[tierBySettlementId.get(a.feature.settlementId) ?? 'none'] ?? 0;
      const rankB = TIER_RANK[tierBySettlementId.get(b.feature.settlementId) ?? 'none'] ?? 0;
      if (rankB !== rankA) return rankB - rankA;
      if (b.feature.population !== a.feature.population) return b.feature.population - a.feature.population;
      return a.feature.name.localeCompare(b.feature.name);
    });
  }
  return { citiesByPolity, popByPolity };
}

function groupRuralSitesByPolity(
  summary: WorldSummary,
  polityById: ReadonlyMap<number, WorldSummary['polities'][number]>,
): Map<number | null, RuralSiteA11yFeature[]> {
  const ruralSitesByPolity = new Map<number | null, RuralSiteA11yFeature[]>();
  const settlementNameById = new Map(summary.settlements.map((s) => [s.id, s.name]));
  for (const rs of summary.ruralSites ?? []) {
    const pid = rs.polityId > 0 && polityById.has(rs.polityId) ? rs.polityId : null;
    const realmName = pid !== null ? polityById.get(pid)!.name : null;
    const nearName = settlementNameById.get(rs.nearestSettlementId) ?? null;
    const kindLabel = ruralSiteTypeLabel(rs);
    const feat: RuralSiteA11yFeature = {
      kind: 'rural-site',
      id: `rural-site-${rs.id}`,
      siteId: rs.id,
      polityId: pid,
      siteKind: rs.kind,
      specialty: rs.specialty,
      name: rs.name,
      realmName,
      lon: rs.lon,
      lat: rs.lat,
      subtitle: nearName ? `${rs.specialty} · ${kindLabel} near ${nearName}` : `${rs.specialty} · ${kindLabel}`,
      description: realmName
        ? `${rs.specialty} ${kindLabel.toLowerCase()} in ${realmName}. Press Enter to zoom closer.`
        : `${rs.specialty} ${kindLabel.toLowerCase()}. Press Enter to zoom closer.`,
    };
    const list = ruralSitesByPolity.get(pid) ?? [];
    list.push(feat);
    ruralSitesByPolity.set(pid, list);
  }
  for (const list of ruralSitesByPolity.values()) {
    list.sort((a, b) => {
      const extA = a.siteKind === 'mine' || a.siteKind === 'quarry' || a.siteKind === 'saltworks' ? 0 : 1;
      const extB = b.siteKind === 'mine' || b.siteKind === 'quarry' || b.siteKind === 'saltworks' ? 0 : 1;
      if (extA !== extB) return extA - extB;
      return a.name.localeCompare(b.name);
    });
  }
  return ruralSitesByPolity;
}

function buildPolityGroup(
  polity: WorldSummary['polities'][number],
  summary: WorldSummary,
  cities: CityA11yNode[],
  ruralSites: RuralSiteA11yFeature[],
): RealmA11yGroup {
  const geo = summary.polityGeo?.[polity.id];
  const fallbackBounds = summary.meta.bounds;
  const anchorLon = geo
    ? geo.anchorLon
    : (cities[0]?.feature.lon ?? (fallbackBounds.minLon + fallbackBounds.maxLon) * 0.5);
  const anchorLat = geo
    ? geo.anchorLat
    : (cities[0]?.feature.lat ?? (fallbackBounds.minLat + fallbackBounds.maxLat) * 0.5);
  const countLabel = `${cities.length} ${cities.length === 1 ? 'settlement' : 'settlements'}`;
  const realmFeature: RealmA11yFeature = {
    kind: 'realm',
    id: `realm-${polity.id}`,
    polityId: polity.id,
    name: polity.name,
    lon: anchorLon,
    lat: anchorLat,
    bounds: geo?.bounds ?? fallbackBounds,
    settlementCount: cities.length,
    subtitle: `Realm · ${countLabel}`,
    description: `Realm with ${countLabel}. Press Enter to fit realm on screen.`,
  };
  return { key: `realm-${polity.id}`, label: polity.name, realm: realmFeature, cities, ruralSites };
}

/** Groups world polities, settlements, and optional street-level districts/landmarks for map accessibility navigation. */
export function buildRealmA11yGroups(
  summary: WorldSummary | null,
  cityA11yBySettlement: ReadonlyMap<number, CityA11yCacheEntry>,
  zoom: number,
  activeStreetSettlementId: number | null = null,
): RealmA11yGroup[] {
  if (!summary) return [];

  const polityById = new Map(summary.polities.map((p) => [p.id, p]));
  const { citiesByPolity, popByPolity } = groupCitiesByPolity(
    summary,
    polityById,
    cityA11yBySettlement,
    zoom >= STREET_A11Y_MIN_ZOOM,
    activeStreetSettlementId,
  );
  const sortedPolities = [...summary.polities].sort((a, b) => {
    const popDiff = (popByPolity.get(b.id) ?? 0) - (popByPolity.get(a.id) ?? 0);
    return popDiff !== 0 ? popDiff : a.name.localeCompare(b.name);
  });
  const ruralSitesByPolity = groupRuralSitesByPolity(summary, polityById);

  const groups: RealmA11yGroup[] = sortedPolities.map((polity) =>
    buildPolityGroup(
      polity,
      summary,
      citiesByPolity.get(polity.id) ?? [],
      ruralSitesByPolity.get(polity.id) ?? [],
    ),
  );
  const unclaimed = citiesByPolity.get(null) ?? [];
  const unclaimedSites = ruralSitesByPolity.get(null) ?? [];
  if (unclaimed.length > 0 || unclaimedSites.length > 0) {
    groups.push({
      key: 'realm-unclaimed',
      label: 'Unclaimed Frontier',
      realm: null,
      cities: unclaimed,
      ruralSites: unclaimedSites,
    });
  }
  return groups;
}

/** Indexes all realm, city, rural site, ward, and landmark accessibility features by feature ID. */
export function indexA11yFeatures(groups: readonly RealmA11yGroup[]): Map<string, MapA11yFeature> {
  const map = new Map<string, MapA11yFeature>();
  for (const group of groups) {
    if (group.realm) map.set(group.realm.id, group.realm);
    for (const city of group.cities) {
      map.set(city.feature.id, city.feature);
      for (const ward of city.wards) map.set(ward.id, ward);
      for (const lm of city.landmarks) map.set(lm.id, lm);
    }
    for (const rs of group.ruralSites ?? []) {
      map.set(rs.id, rs);
    }
  }
  return map;
}

export function featurePriorityRank(feature: MapA11yFeature): number {
  switch (feature.kind) {
    case 'city':
      if (feature.tierLabel === 'Capital') return 0;
      if (feature.tierLabel === 'Provincial') return 2;
      if (feature.tierLabel === 'Municipal') return 3;
      return 4;
    case 'realm':
      return 1;
    case 'rural-site':
      return feature.siteKind === 'mine' || feature.siteKind === 'quarry' || feature.siteKind === 'saltworks' ? 4.5 : 5.5;
    case 'ward':
      return 5;
    case 'landmark':
      return 6;
  }
}

export function featureScaleMagnitude(feature: MapA11yFeature): number {
  if (feature.kind === 'city') return feature.population;
  if (feature.kind === 'realm') return feature.settlementCount;
  return 0;
}
