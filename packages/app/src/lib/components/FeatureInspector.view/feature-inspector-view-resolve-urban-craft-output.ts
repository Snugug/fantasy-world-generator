// `featureInspectorViewResolveUrbanCraftOutput`, `featureInspectorViewPeriUrbanIcon`, `featureInspectorViewSortedSettlementFaiths`, `featureInspectorViewSortedSettlementLanguages`, `featureInspectorViewSortedSettlementCultures`, `featureInspectorViewHolyStatusFor` and what goes with them.
import { formatSlugLabel, isOverlayChecked } from '../../studioHelpers.js';
import { type FeatureInspectorProps } from './active-drag.js';
import type { FeatureInspectorView } from './feature-inspector-view.svelte.js';
import {
  type Culture,
  type Institution,
  isLivingCulture,
  type Language,
  type Religion,
  type Route,
  type Settlement,
} from '@fantasy-maps/core';

/** `FeatureInspectorView.resolveUrbanCraftOutput`. */
export function featureInspectorViewResolveUrbanCraftOutput(self: FeatureInspectorView, kind: string | null, s: Settlement): { verb: 'Makes' | 'Sells' | 'Stores'; wares: string } | null {
  if (!kind) return null;
  const prod = s.economy.production;
  switch (kind) {
    case 'mill':
      return { verb: 'Makes', wares: 'Flour, Meal' };
    case 'bakery':
      return { verb: 'Makes', wares: 'Bread, Pastries' };
    case 'brewery':
      if ((prod.wine ?? 0) > 0.14 && (prod.wine ?? 0) >= (prod.cider ?? 0)) {
        return { verb: 'Makes', wares: 'Wine' };
      }
      if ((prod.cider ?? 0) > 0.14) {
        return { verb: 'Makes', wares: 'Cider, Ale' };
      }
      return { verb: 'Makes', wares: 'Ale, Beer' };
    case 'distillery':
      return { verb: 'Makes', wares: 'Spirits, Liquor' };
    case 'smithy':
      return { verb: 'Makes', wares: 'Tools, Ironwork' };
    case 'tannery':
      return { verb: 'Makes', wares: 'Leather, Hides' };
    case 'kiln':
      return { verb: 'Makes', wares: 'Pottery, Bricks' };
    case 'carpenter':
      return { verb: 'Makes', wares: 'Furniture, Woodwork' };
    case 'tailor':
      return {
        verb: 'Makes',
        wares: (prod.textiles ?? 0) > 0.25 ? 'Fine Cloth, Clothing' : 'Cloth, Clothing',
      };
    case 'jeweler':
      return { verb: 'Makes', wares: 'Jewelry, Cut Gems' };
    case 'general-store':
      return { verb: 'Sells', wares: 'Provisions, Everyday Goods' };
    case 'glassworks':
      return { verb: 'Makes', wares: 'Glassware, Bottles' };
    case 'stonemason':
      return { verb: 'Makes', wares: 'Cut Stone, Masonry' };
    case 'paper-mill':
      return { verb: 'Makes', wares: 'Paper, Parchment' };
    case 'scriptorium':
      return { verb: 'Makes', wares: 'Books, Manuscripts' };
    case 'manufactory': {
      const goods: string[] = [];
      if ((prod.ore ?? 0) > 0.1 || (prod.metalware ?? 0) > 0.1) goods.push('Metalwork');
      if ((prod.wool ?? 0) > 0.1 || (prod.textiles ?? 0) > 0.1) goods.push('Textiles');
      if ((prod.timber ?? 0) > 0.1) goods.push('Woodwork');
      if (goods.length < 2) goods.push('Tools', 'Hardware');
      return { verb: 'Makes', wares: goods.slice(0, 2).join(', ') };
    }
    case 'granary':
      return { verb: 'Stores', wares: 'Grain, Flour' };
    case 'warehouse': {
      const top = self.topSettlementGoods(s, 2);
      return { verb: 'Stores', wares: top.length > 0 ? top.join(', ') : 'Trade Goods' };
    }
    case 'dock': {
      const top = self.topSettlementGoods(s, 2);
      return { verb: 'Stores', wares: top.length > 0 ? `${top.join(', ')}, Cargo` : 'Maritime Cargo' };
    }
    case 'market': {
      const top = self.topSettlementGoods(s, 3);
      return { verb: 'Sells', wares: top.length > 0 ? top.join(', ') : 'Local Goods' };
    }
    case 'smelter':
      return { verb: 'Makes', wares: 'Metal Ingots' };
    case 'sawmill':
      return { verb: 'Makes', wares: 'Lumber, Planks' };
    case 'workshop': {
      const goods: string[] = [];
      if ((prod.wool ?? 0) > 0.12 || (prod.textiles ?? 0) > 0.12) goods.push('Cloth');
      if ((prod.timber ?? 0) > 0.12) goods.push('Woodwork');
      if ((prod.ore ?? 0) > 0.12 || (prod.metalware ?? 0) > 0.12) goods.push('Hardware');
      if ((prod.livestock ?? 0) > 0.12 || (prod.leatherwork ?? 0) > 0.12) goods.push('Leatherwork');
      if (goods.length === 0) goods.push('Tools', 'Crafts');
      return { verb: 'Makes', wares: goods.slice(0, 2).join(', ') };
    }
    case 'commercial':
      return { verb: 'Sells', wares: 'Local Goods, Provisions' };
    default:
      return null;
  }
}

/** `FeatureInspectorView.periUrbanIcon`. */
export function featureInspectorViewPeriUrbanIcon(self: FeatureInspectorView, kind: string, form?: string | null): string {
  const f = form?.toLowerCase() ?? '';
  if (kind === 'quarry-pit' || kind === 'salt-pan' || f.includes('mine') || f.includes('quarry') || f.includes('salt')) {
    return self.RURAL_CATEGORY_ICON.mining.icon;
  }
  if (kind === 'orchard') return self.RURAL_CATEGORY_ICON.orchard.icon;
  if (kind === 'pasture') return self.RURAL_CATEGORY_ICON.livestock.icon;
  if (kind === 'industrial-yard') return self.RURAL_CATEGORY_ICON.industry.icon;
  return self.RURAL_CATEGORY_ICON.agriculture.icon;
}

/** `FeatureInspectorView.sortedSettlementFaiths`. */
export function featureInspectorViewSortedSettlementFaiths(self: FeatureInspectorView, s: Settlement): Array<{ religion: Religion; share: number }> {
  const list = self.props.store.summary?.religions ?? [];
  if (list.length === 0) return [];
  const byId = new Map(list.map((r) => [r.id, r]));
  return Object.entries(s.religionShares)
    .map(([k, share]) => ({ religion: byId.get(Number(k)), share }))
    .filter((x): x is { religion: Religion; share: number } => Boolean(x.religion && x.share > 0))
    .sort((a, b) => b.share - a.share || a.religion.id - b.religion.id);
}

/** `FeatureInspectorView.sortedSettlementLanguages`. */
export function featureInspectorViewSortedSettlementLanguages(self: FeatureInspectorView, s: Settlement): Array<{ language: Language; share: number }> {
  const list = self.props.store.summary?.languages ?? [];
  if (list.length === 0 || !s.languageShares) return [];
  const byId = new Map(list.map((l) => [l.id, l]));
  return Object.entries(s.languageShares)
    .map(([k, share]) => ({ language: byId.get(Number(k)), share }))
    .filter((x): x is { language: Language; share: number } => Boolean(x.language && x.share > 0))
    .sort((a, b) => b.share - a.share || a.language.id - b.language.id);
}

/** `FeatureInspectorView.sortedSettlementCultures`. */
export function featureInspectorViewSortedSettlementCultures(self: FeatureInspectorView, s: Settlement): Array<{ culture: Culture; share: number }> {
  const list = self.props.store.summary?.cultures ?? [];
  if (list.length === 0) return [];
  const byId = new Map(list.map((c) => [c.id, c]));
  const entries = Object.entries(s.cultureShares ?? {})
    .map(([k, share]) => ({ culture: byId.get(Number(k)), share }))
    .filter(
      (x): x is { culture: Culture; share: number } =>
        Boolean(x.culture && isLivingCulture(x.culture) && x.share > 0),
    )
    .sort((a, b) => b.share - a.share || a.culture.id - b.culture.id);
  if (entries.length > 0) return entries;
  const primary = byId.get(s.cultureId);
  return primary && isLivingCulture(primary) ? [{ culture: primary, share: 1 }] : [];
}

/** `FeatureInspectorView.holyStatusFor`. */
export function featureInspectorViewHolyStatusFor(self: FeatureInspectorView, s: Settlement): { role: string; religion: Religion } | null {
  const list = self.props.store.summary?.religions ?? [];
  for (const r of list) {
    if (r.centerSettlementId === s.id) {
      return {
        role: r.form === 'patron' ? "Patron's Seat" : r.form === 'mystery' ? 'Covenant Seat' : 'Holy Hearth',
        religion: r,
      };
    }
  }
  for (const r of list) {
    if (r.holySiteSettlementIds?.includes(s.id)) {
      return { role: 'Holy See', religion: r };
    }
  }
  return null;
}

/** `FeatureInspectorView.prioritizeInstitutions`. */
export function featureInspectorViewPrioritizeInstitutions(self: FeatureInspectorView, list: readonly Institution[]): Institution[] {
  const scaleRank: Record<string, number> = {
    monumental: 4,
    major: 3,
    standard: 2,
    minor: 1,
  };
  return [...list].sort((a, b) => {
    const aFeat = self.FEATURED_INSTITUTION_KINDS.has(a.kind) ? 1 : 0;
    const bFeat = self.FEATURED_INSTITUTION_KINDS.has(b.kind) ? 1 : 0;
    if (aFeat !== bFeat) return bFeat - aFeat;
    return (scaleRank[b.scale] ?? 0) - (scaleRank[a.scale] ?? 0);
  });
}

/** `FeatureInspectorView.formatPhysicalForm`. */
export function featureInspectorViewFormatPhysicalForm(self: FeatureInspectorView, s: Settlement): string {
  const parts: string[] = [formatSlugLabel(s.physicalForm.wallTopology)];
  if (s.physicalForm.terrainFeatures.length > 0) {
    parts.push(s.physicalForm.terrainFeatures.map(formatSlugLabel).join(', '));
  }
  const water = s.physicalForm.waterFeatures ?? [];
  if (water.length > 0) {
    parts.push(water.map(formatSlugLabel).join(', '));
  }
  return parts.join(' · ');
}

/**
 * `serviceKinds`: what the trains over a railway carry; a railway only goods trains use is a goods
 * line. `express`: an express runs over it (an express line).
 */
export function featureInspectorViewFormatRouteSummary(self: FeatureInspectorView, route: Route, serviceKinds?: readonly string[], express?: boolean): { icon: string | null; label: string } {
  const settlements = self.props.store.summary?.settlements ?? [];
  const ruralSites = self.props.store.summary?.ruralSites ?? [];
  const fromName = settlements.find((s) => s.id === route.fromSettlementId)?.name;
  const toName =
    route.toRuralSiteId !== undefined
      ? ruralSites.find((rs) => rs.id === route.toRuralSiteId)?.name
      : settlements.find((s) => s.id === route.toSettlementId)?.name;
  const endpoints = fromName && toName ? ` (${fromName} – ${toName})` : toName ? ` (${toName})` : '';

  switch (route.medium) {
    case 'rail':
      return {
        icon: 'train',
        label: `${express ? 'Express Railway' : serviceKinds?.length && serviceKinds.every((k) => k === 'goods') ? 'Goods Railway' : 'Railway'}${endpoints}`,
      };
    case 'airship':
      return { icon: null, label: `Airship Skyway${endpoints}` };
    case 'teleportation':
      return { icon: 'blur_circular', label: `Teleportation Link${endpoints}` };
    case 'sea':
      return { icon: 'sailing', label: `Sea Lane${endpoints}` };
    case 'river':
      return { icon: 'kayaking', label: `River Route${endpoints}` };
    default: {
      const surf = route.surface ? formatSlugLabel(route.surface) : 'Road';
      return { icon: 'route', label: `${surf}${endpoints}` };
    }
  }
}

/** `FeatureInspectorView.isRouteOverlayActive`. */
export function featureInspectorViewIsRouteOverlayActive(self: FeatureInspectorView, route: Route): boolean {
  switch (route.medium) {
    case 'rail':
      return self.props.store.builtTransportTech.rail && isOverlayChecked(self.props.store.activeStyle, 'trains');
    case 'airship':
      return self.props.store.builtTransportTech.airship && isOverlayChecked(self.props.store.activeStyle, 'airships');
    case 'teleportation':
      return (
        self.props.store.builtTransportTech.teleportation && isOverlayChecked(self.props.store.activeStyle, 'teleportation')
      );
    default:
      return isOverlayChecked(self.props.store.activeStyle, 'routes');
  }
}

/** `FeatureInspectorView.formatLandformHint`. */
export function featureInspectorViewFormatLandformHint(self: FeatureInspectorView, biome: string, elevationMeters: number): string {
  if (biome === 'lake') return 'Inland Waters';
  if (biome === 'ocean') {
    return elevationMeters > -250 ? 'Continental Shelf' : 'Deep Ocean Basin';
  }
  if (elevationMeters >= 2400) return 'Alpine Highland';
  if (elevationMeters >= 900) return 'Upland Hills';
  if (elevationMeters < 140) return 'Coastal Lowland';
  return 'Interior Plains';
}
