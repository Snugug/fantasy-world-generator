// `getLayerForFeature`, `DefaultFinderList`, `getDefaultFinderList`.
import type { MapA11yFeature, RealmA11yGroup } from './city-item-feature.js';
import type { MapNavLayer } from './search-a11y-features.js';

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
