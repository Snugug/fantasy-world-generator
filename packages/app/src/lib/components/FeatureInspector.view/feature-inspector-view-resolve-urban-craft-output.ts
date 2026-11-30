// Craft output, peri-urban icons, and route summary helpers for FeatureInspectorView.
import { type Route, type Settlement } from '@fantasy-maps/core';
import { formatSlugLabel, isOverlayChecked } from '../../studioHelpers.js';
import type { FeatureInspectorView } from './feature-inspector-view.svelte.js';

export function topSettlementGoods(s: Settlement, limit = 2): string[] {
  const entries = Object.entries(s.economy.production)
    .filter(([, v]) => (v ?? 0) > 0.08)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  return entries.slice(0, limit).map(([k]) => formatSlugLabel(k));
}

export function featureInspectorViewResolveUrbanCraftOutput(
  kind: string | null,
  s: Settlement,
): { verb: 'Makes' | 'Sells' | 'Stores'; wares: string } | null {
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
      const top = topSettlementGoods(s, 2);
      return { verb: 'Stores', wares: top.length > 0 ? top.join(', ') : 'Trade Goods' };
    }
    case 'dock': {
      const top = topSettlementGoods(s, 2);
      return { verb: 'Stores', wares: top.length > 0 ? `${top.join(', ')}, Cargo` : 'Maritime Cargo' };
    }
    case 'market': {
      const top = topSettlementGoods(s, 3);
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

export function featureInspectorViewPeriUrbanIcon(
  self: FeatureInspectorView,
  kind: string,
  form?: string | null,
): string {
  const f = form?.toLowerCase() ?? '';
  if (
    kind === 'quarry-pit' ||
    kind === 'salt-pan' ||
    f.includes('mine') ||
    f.includes('quarry') ||
    f.includes('salt')
  ) {
    return self.RURAL_CATEGORY_ICON.mining.icon;
  }
  if (kind === 'orchard') return self.RURAL_CATEGORY_ICON.orchard.icon;
  if (kind === 'pasture') return self.RURAL_CATEGORY_ICON.livestock.icon;
  if (kind === 'industrial-yard') return self.RURAL_CATEGORY_ICON.industry.icon;
  return self.RURAL_CATEGORY_ICON.agriculture.icon;
}

export function featureInspectorViewRouteTitleAndIcon(
  route: Route,
  serviceKinds?: readonly string[],
  express?: boolean,
): { icon: string | null; label: string; isAirship: boolean } {
  switch (route.medium) {
    case 'rail': {
      const goodsOnly = Boolean(serviceKinds?.length && serviceKinds.every((k) => k === 'goods'));
      return {
        icon: 'train',
        label: express ? 'Express Railway' : goodsOnly ? 'Goods Railway' : 'Railway',
        isAirship: false,
      };
    }
    case 'airship':
      return { icon: null, label: 'Airship Skyway', isAirship: true };
    case 'teleportation':
      return { icon: 'blur_circular', label: 'Teleportation Link', isAirship: false };
    case 'sea':
      return { icon: 'sailing', label: 'Sea Lane', isAirship: false };
    case 'river':
      return { icon: 'water', label: 'River Route', isAirship: false };
    default:
      return {
        icon: 'route',
        label: route.surface ? formatSlugLabel(route.surface) : 'Road',
        isAirship: false,
      };
  }
}

export function featureInspectorViewIsRouteOverlayActive(
  self: FeatureInspectorView,
  route: Route,
): boolean {
  const store = self.props.store;
  switch (route.medium) {
    case 'rail':
      return store.builtTransportTech.rail && isOverlayChecked(store.activeStyle, 'trains');
    case 'airship':
      return store.builtTransportTech.airship && isOverlayChecked(store.activeStyle, 'airships');
    case 'teleportation':
      return (
        store.builtTransportTech.teleportation &&
        isOverlayChecked(store.activeStyle, 'teleportation')
      );
    default:
      return isOverlayChecked(store.activeStyle, 'routes');
  }
}
