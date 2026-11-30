// `searchA11yFeatures`, `computeScreenSpaceCanvasTransform`, `VisibleTreeNode`, `appendCityStreetNodes`, `buildVisibleTreeNodes`, `findNextTypeAheadNode` and what goes with them.
import { featurePriorityRank, featureScaleMagnitude } from './build-realm-a11y-groups.js';
import type { CityA11yNode, MapA11yFeature, RealmA11yGroup } from './city-item-feature.js';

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
