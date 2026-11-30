import { ruralSiteTypeLabel, type AdministrativeTier, type GeoBounds, type InstitutionKind, type RuralSiteKind } from '@fantasy-maps/core';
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

const TIER_RANK: Record<AdministrativeTier, number> = {
  capital: 4,
  provincial: 3,
  municipal: 2,
  none: 1,
};

export function formatTierLabel(tier: AdministrativeTier): string {
  return tier === 'none' ? 'Village' : formatSlugLabel(tier);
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

/** Groups world polities, settlements, and optional street-level districts/landmarks for map accessibility navigation. */
export function buildRealmA11yGroups(
  summary: WorldSummary | null,
  cityA11yBySettlement: ReadonlyMap<number, CityA11yCacheEntry>,
  zoom: number,
  activeStreetSettlementId: number | null = null,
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

    const allowSettlementStreet =
      includeStreet &&
      (activeStreetSettlementId == null || s.id === activeStreetSettlementId);
    const cached = allowSettlementStreet ? cityA11yBySettlement.get(s.id) : undefined;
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

  const ruralSitesByPolity = new Map<number | null, RuralSiteA11yFeature[]>();
  const settlementNameById = new Map(summary.settlements.map((s) => [s.id, s.name]));
  for (const rs of summary.ruralSites ?? []) {
    const pid = rs.polityId > 0 && polityById.has(rs.polityId) ? rs.polityId : null;
    const realmName = pid !== null ? polityById.get(pid)!.name : null;
    const nearName = settlementNameById.get(rs.nearestSettlementId) ?? null;
    const kindLabel = ruralSiteTypeLabel(rs);
    const subtitle = nearName
      ? `${rs.specialty} · ${kindLabel} near ${nearName}`
      : `${rs.specialty} · ${kindLabel}`;
    const description = realmName
      ? `${rs.specialty} ${kindLabel.toLowerCase()} in ${realmName}. Press Enter to zoom closer.`
      : `${rs.specialty} ${kindLabel.toLowerCase()}. Press Enter to zoom closer.`;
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
      subtitle,
      description,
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

  const groups: RealmA11yGroup[] = [];
  for (const polity of sortedPolities) {
    const cities = citiesByPolity.get(polity.id) ?? [];
    const ruralSites = ruralSitesByPolity.get(polity.id) ?? [];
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
      ruralSites,
    });
  }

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

function featurePriorityRank(feature: MapA11yFeature): number {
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

function featureScaleMagnitude(feature: MapA11yFeature): number {
  if (feature.kind === 'city') return feature.population;
  if (feature.kind === 'realm') return feature.settlementCount;
  return 0;
}

/**
 * Case-insensitive search across accessibility features in `groups`.
 * Matches feature names (and specialty/kind metadata for mines, quarries, and rural sites),
 * ranking exact matches first, then prefix matches, then substring matches.
 */
export function searchA11yFeatures(
  groups: readonly RealmA11yGroup[],
  query: string,
  limit = 12,
): MapA11yFeature[] {
  if (limit <= 0) return [];
  const q = query.trim().toLowerCase();

  interface ScoredFeature {
    feature: MapA11yFeature;
    matchRank: number;
    priorityRank: number;
    magnitude: number;
  }

  const scored: ScoredFeature[] = [];
  const pushFeature = (feature: MapA11yFeature) => {
    const nameLower = feature.name.toLowerCase();
    let matchRank = 0;
    if (q.length > 0) {
      if (nameLower === q) {
        matchRank = 0;
      } else if (nameLower.startsWith(q)) {
        matchRank = 1;
      } else if (nameLower.includes(q)) {
        matchRank = 2;
      } else if (
        feature.kind === 'rural-site' &&
        (feature.specialty.toLowerCase().includes(q) || feature.subtitle.toLowerCase().includes(q))
      ) {
        matchRank = 3;
      } else {
        return;
      }
    }
    scored.push({
      feature,
      matchRank,
      priorityRank: featurePriorityRank(feature),
      magnitude: featureScaleMagnitude(feature),
    });
  };

  for (const group of groups) {
    if (group.realm) pushFeature(group.realm);
    for (const city of group.cities) {
      pushFeature(city.feature);
      for (const ward of city.wards) pushFeature(ward);
      for (const lm of city.landmarks) pushFeature(lm);
    }
    for (const rs of group.ruralSites ?? []) {
      pushFeature(rs);
    }
  }

  scored.sort((a, b) => {
    if (a.matchRank !== b.matchRank) return a.matchRank - b.matchRank;
    if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
    if (b.magnitude !== a.magnitude) return b.magnitude - a.magnitude;
    return a.feature.name.localeCompare(b.feature.name);
  });

  return scored.slice(0, limit).map((item) => item.feature);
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

export interface VisibleTreeNode {
  feature: MapA11yFeature;
  level: 1 | 2 | 3;
  parentId: string | null;
  isExpandable: boolean;
  isExpanded: boolean;
  posInSet: number;
  setSize: number;
}

function appendCityStreetNodes(
  nodes: VisibleTreeNode[],
  cityNode: CityA11yNode,
  streetLevel: 2 | 3,
): void {
  const streetChildren: MapA11yFeature[] = [...cityNode.wards, ...cityNode.landmarks];
  const setSize = streetChildren.length;
  for (let i = 0; i < setSize; i++) {
    nodes.push({
      feature: streetChildren[i]!,
      level: streetLevel,
      parentId: cityNode.feature.id,
      isExpandable: false,
      isExpanded: false,
      posInSet: i + 1,
      setSize,
    });
  }
}

/** Flattens currently expanded tree items in visual/DOM traversal order with WAI-ARIA tree metadata. */
export function buildVisibleTreeNodes(
  groups: readonly RealmA11yGroup[],
  collapsedRealmIds: ReadonlySet<string>,
): VisibleTreeNode[] {
  const nodes: VisibleTreeNode[] = [];
  let rootSetSize = 0;
  for (const group of groups) {
    rootSetSize += group.realm ? 1 : group.cities.length;
  }

  let rootPos = 0;
  for (const group of groups) {
    if (group.realm) {
      rootPos += 1;
      const isExpandable = group.cities.length > 0;
      const isExpanded = isExpandable && !collapsedRealmIds.has(group.realm.id);
      nodes.push({
        feature: group.realm,
        level: 1,
        parentId: null,
        isExpandable,
        isExpanded,
        posInSet: rootPos,
        setSize: rootSetSize,
      });

      if (isExpanded) {
        const citySetSize = group.cities.length;
        for (let ci = 0; ci < citySetSize; ci++) {
          const cityNode = group.cities[ci]!;
          const cityExpanded = cityNode.wards.length > 0 || cityNode.landmarks.length > 0;
          nodes.push({
            feature: cityNode.feature,
            level: 2,
            parentId: group.realm.id,
            isExpandable: true,
            isExpanded: cityExpanded,
            posInSet: ci + 1,
            setSize: citySetSize,
          });
          if (cityExpanded) {
            appendCityStreetNodes(nodes, cityNode, 3);
          }
        }
      }
      continue;
    }

    for (const cityNode of group.cities) {
      rootPos += 1;
      const cityExpanded = cityNode.wards.length > 0 || cityNode.landmarks.length > 0;
      nodes.push({
        feature: cityNode.feature,
        level: 1,
        parentId: null,
        isExpandable: true,
        isExpanded: cityExpanded,
        posInSet: rootPos,
        setSize: rootSetSize,
      });
      if (cityExpanded) {
        appendCityStreetNodes(nodes, cityNode, 2);
      }
    }
  }

  return nodes;
}

/** Finds the next visible tree node matching `char` case-insensitively by prefix, wrapping once. */
export function findNextTypeAheadNode(
  nodes: readonly VisibleTreeNode[],
  currentId: string | null,
  char: string,
): VisibleTreeNode | null {
  const len = nodes.length;
  const needle = char.toLowerCase();
  if (len === 0 || needle.length === 0) return null;

  const currentIdx = currentId ? nodes.findIndex((n) => n.feature.id === currentId) : -1;
  const startIdx = currentIdx >= 0 ? (currentIdx + 1) % len : 0;

  for (let offset = 0; offset < len; offset++) {
    const candidate = nodes[(startIdx + offset) % len]!;
    if (candidate.feature.name.toLowerCase().startsWith(needle)) {
      return candidate;
    }
  }
  return null;
}

/** Finds the next (`1`) or previous (`-1`) top-level (`level === 1`) node relative to `currentId`. */
export function findAdjacentRealmNode(
  nodes: readonly VisibleTreeNode[],
  currentId: string | null,
  direction: 1 | -1,
): VisibleTreeNode | null {
  const len = nodes.length;
  if (len === 0) return null;

  const currentIdx = currentId ? nodes.findIndex((n) => n.feature.id === currentId) : -1;
  if (currentIdx === -1) {
    if (direction === 1) {
      return nodes.find((n) => n.level === 1) ?? null;
    }
    for (let i = len - 1; i >= 0; i--) {
      if (nodes[i]!.level === 1) return nodes[i]!;
    }
    return null;
  }

  for (let i = currentIdx + direction; i >= 0 && i < len; i += direction) {
    if (nodes[i]!.level === 1) return nodes[i]!;
  }
  return null;
}

export type MapNavLayer =
  | { kind: 'realms' }
  | { kind: 'cities'; realmKey: string }
  | { kind: 'streets'; settlementId: number };

/** Returns the ordered sibling features captured inside a single map navigation layer. */
export function getLayerFeatures(
  groups: readonly RealmA11yGroup[],
  layer: MapNavLayer,
): MapA11yFeature[] {
  if (layer.kind === 'realms') {
    const out: MapA11yFeature[] = [];
    for (const group of groups) {
      if (group.realm) {
        out.push(group.realm);
      } else {
        for (const city of group.cities) out.push(city.feature);
      }
    }
    return out;
  }

  if (layer.kind === 'cities') {
    const group = groups.find((g) => g.key === layer.realmKey);
    return group ? group.cities.map((c) => c.feature) : [];
  }

  for (const group of groups) {
    for (const city of group.cities) {
      if (city.feature.settlementId === layer.settlementId) {
        return [...city.wards, ...city.landmarks];
      }
    }
  }
  return [];
}

/** Resolves the containing navigation layer for any map feature (used when jumping via search or Ctrl+F). */
export function getLayerForFeature(feature: MapA11yFeature): MapNavLayer {
  if (feature.kind === 'realm') {
    return { kind: 'realms' };
  }
  if (feature.kind === 'city' || feature.kind === 'rural-site') {
    return feature.polityId !== null
      ? { kind: 'cities', realmKey: `realm-${feature.polityId}` }
      : { kind: 'realms' };
  }
  return { kind: 'streets', settlementId: feature.settlementId };
}

export interface DefaultFinderList {
  label: string;
  items: MapA11yFeature[];
}

/**
 * Returns the complete, un-truncated default list for the location finder when the
 * search query is empty, scoped cleanly to the user's current map navigation layer:
 * - inside a city (`streets`): all wards and landmarks of that city
 * - inside a realm (`cities`): all cities of that realm (capital first, then by population)
 * - world view (`null` or `realms`): all realms in the world (or unclaimed settlements if none)
 */
export function getDefaultFinderList(
  groups: readonly RealmA11yGroup[],
  activeLayer: MapNavLayer | null,
): DefaultFinderList {
  if (activeLayer?.kind === 'streets') {
    for (const group of groups) {
      for (const city of group.cities) {
        if (city.feature.settlementId === activeLayer.settlementId) {
          const streetItems: MapA11yFeature[] = [...city.wards, ...city.landmarks];
          if (streetItems.length > 0) {
            return { label: city.feature.name, items: streetItems };
          }
          if (group.cities.length > 0) {
            return { label: group.label, items: group.cities.map((c) => c.feature) };
          }
          break;
        }
      }
    }
  }

  if (activeLayer?.kind === 'cities') {
    const group = groups.find((g) => g.key === activeLayer.realmKey);
    if (group && group.cities.length > 0) {
      return { label: group.label, items: group.cities.map((c) => c.feature) };
    }
  }

  const realms: MapA11yFeature[] = [];
  for (const group of groups) {
    if (group.realm) {
      realms.push(group.realm);
    }
  }
  if (realms.length > 0) {
    return { label: 'Realms', items: realms };
  }

  const settlements: MapA11yFeature[] = [];
  for (const group of groups) {
    for (const city of group.cities) {
      settlements.push(city.feature);
    }
  }
  return { label: 'Settlements', items: settlements };
}
