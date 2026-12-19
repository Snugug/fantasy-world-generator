// Subject header resolution for FeatureInspectorView.
import { ruralSiteTypeLabel } from '@fantasy-maps/core';
import { BIOME_SWATCH_HEX } from '../../inspector/inspector-model.js';
import { formatSlugLabel } from '../../studioHelpers.js';
import type { Subject } from './active-drag.js';
import type { FeatureInspectorView } from './feature-inspector-view.svelte.js';

type NaturalLandmark = NonNullable<FeatureInspectorView['inspectedNaturalLandmark']>;
type InspectHit = NonNullable<FeatureInspectorView['props']['hit']>;
type MapFeature = NonNullable<FeatureInspectorView['props']['feature']>;

function volcanoSubject(name: string): Subject {
  return { kind: 'volcano', icon: 'volcano', title: name, kicker: 'Volcano' };
}

function naturalLandmarkKicker(nl: NaturalLandmark): string {
  if (nl.kind === 'lake') {
    return nl.waterbodyKind === 'saltwater-lake' ? 'Saltwater Lake' : 'Freshwater Lake';
  }
  if (nl.kind === 'peak') return 'Mountain Peak';
  return (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null
    ? 'Sacred Grove'
    : 'Forest';
}

function naturalLandmarkSubject(
  self: FeatureInspectorView,
  nl: NaturalLandmark,
  hitBiome?: InspectHit['biome'],
): Subject {
  const biomeHex = hitBiome ? BIOME_SWATCH_HEX[hitBiome] : undefined;
  if (nl.kind === 'lake') {
    return {
      kind: 'water',
      icon: self.WATER_ICON.icon,
      swatchHex: biomeHex ?? '#4971a4',
      title: nl.name,
      kicker: naturalLandmarkKicker(nl),
    };
  }
  return {
    kind: 'natural-landmark',
    icon: nl.kind === 'peak' ? 'landscape' : 'forest',
    swatchHex: nl.kind === 'forest' ? (biomeHex ?? '#5d985d') : undefined,
    title: nl.name,
    kicker: naturalLandmarkKicker(nl),
  };
}

function resolveLandmarkSubject(
  self: FeatureInspectorView,
  settlement: InspectHit['settlement'],
  institutionId: string | undefined,
  fallbackName: string,
): Subject {
  let title = fallbackName;
  if (settlement) {
    if (institutionId === 'ruin-1') {
      title = self.ruinChipLabel(settlement);
    } else {
      const inst = settlement.institutions.find((i) => i.id === institutionId);
      if (inst) title = self.institutionChipLabel(inst, settlement);
    }
  }
  return { kind: 'landmark', icon: 'account_balance', title, kicker: 'Landmark' };
}

function settlementSubject(
  self: FeatureInspectorView,
  settlement: NonNullable<InspectHit['settlement']>,
): Subject {
  const tier = self.TIER[settlement.administrativeTier];
  return {
    kind: 'settlement',
    icon: tier.icon,
    title: settlement.name,
    kicker: tier.label,
  };
}

function resolveNoHitSubject(self: FeatureInspectorView): Subject {
  if (self.inspectedVolcano) return volcanoSubject(self.inspectedVolcano.name);
  if (self.inspectedNaturalLandmark) {
    return naturalLandmarkSubject(self, self.inspectedNaturalLandmark);
  }
  return { kind: 'loading', icon: 'explore', title: 'Location details', kicker: null };
}

function resolveFeatureSubject(
  self: FeatureInspectorView,
  hit: InspectHit,
  feature: MapFeature,
): Subject | null {
  if (feature.kind === 'realm') {
    return {
      kind: 'realm',
      icon: self.TERRITORY_HEADER.realm.icon,
      title: feature.name,
      kicker: 'Realm',
    };
  }
  if (feature.kind === 'ward') {
    return { kind: 'ward', icon: 'holiday_village', title: feature.name, kicker: 'Ward' };
  }
  if (feature.kind === 'landmark') {
    return resolveLandmarkSubject(self, hit.settlement, feature.institutionId, feature.name);
  }
  if (feature.kind === 'city' && hit.settlement) {
    return settlementSubject(self, hit.settlement);
  }
  if (feature.kind === 'rural-site') {
    const rs =
      (self.props.store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ??
      hit.ruralSite;
    if (rs) {
      return {
        kind: 'rural-site',
        icon: self.RURAL_CATEGORY_ICON[rs.category].icon,
        title: rs.name,
        kicker: ruralSiteTypeLabel(rs),
      };
    }
  }
  return null;
}

function resolveWaterSubject(self: FeatureInspectorView, hit: InspectHit): Subject {
  const nl = self.inspectedNaturalLandmark;
  const waterKindLabel =
    hit.waterbodyKind === 'saltwater-lake'
      ? 'Saltwater Lake'
      : hit.waterbodyKind === 'freshwater-lake' || hit.biome === 'lake' || nl?.kind === 'lake'
        ? 'Freshwater Lake'
        : 'Ocean';
  const lakeName =
    nl?.kind === 'lake'
      ? nl.name
      : hit.waterbodyId != null
        ? (self.props.store.summary?.lakeNames?.[hit.waterbodyId] ?? null)
        : null;
  return {
    kind: 'water',
    icon: self.WATER_ICON.icon,
    swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#4971a4',
    title: lakeName ?? waterKindLabel,
    kicker: waterKindLabel,
  };
}

function resolveHitPrioritySubject(self: FeatureInspectorView, hit: InspectHit): Subject | null {
  const { inspectedVolcano, inspectedNaturalLandmark } = self;
  const { forcedVolcanoId, forcedNaturalLandmarkId } = self.props;

  if (forcedVolcanoId != null && inspectedVolcano) return volcanoSubject(inspectedVolcano.name);
  if (forcedNaturalLandmarkId != null && inspectedNaturalLandmark) {
    return naturalLandmarkSubject(self, inspectedNaturalLandmark, hit.biome);
  }
  if (hit.ruralSite) {
    return {
      kind: 'rural-site',
      icon: self.RURAL_CATEGORY_ICON[hit.ruralSite.category].icon,
      title: hit.ruralSite.name,
      kicker: ruralSiteTypeLabel(hit.ruralSite),
    };
  }
  if (hit.landmark) {
    return resolveLandmarkSubject(
      self,
      hit.settlement,
      hit.landmark.institutionId,
      hit.landmark.localizedLabel,
    );
  }
  if (hit.building) {
    return {
      kind: 'building',
      icon: 'home',
      title: self.buildingKindLabel(hit.building.kind),
      kicker: hit.periUrbanKind ? 'Peri-urban building' : 'Building',
    };
  }
  if (inspectedVolcano) return volcanoSubject(inspectedVolcano.name);
  if (inspectedNaturalLandmark && inspectedNaturalLandmark.kind !== 'lake') {
    return naturalLandmarkSubject(self, inspectedNaturalLandmark, hit.biome);
  }
  return null;
}

function resolveHitTerrainSubject(self: FeatureInspectorView, hit: InspectHit): Subject {
  if (hit.waterfall) {
    return {
      kind: 'waterfall',
      icon: 'water',
      title: hit.waterfall.name,
      kicker: formatSlugLabel(hit.waterfall.kind),
    };
  }
  if (hit.river) {
    return { kind: 'river', icon: 'water', title: hit.river.name, kicker: 'River' };
  }
  if (hit.periUrbanKind) {
    return {
      kind: 'peri-urban',
      icon: self.periUrbanIcon(hit.periUrbanKind, hit.periUrbanForm),
      title: hit.periUrbanLabel ?? formatSlugLabel(hit.periUrbanKind),
      kicker: hit.periUrbanForm ?? formatSlugLabel(hit.periUrbanKind),
    };
  }
  if (hit.route && self.isRouteOverlayActive(hit.route)) {
    const rt = self.routeTitleAndIcon(hit.route, hit.routeServiceKinds, hit.routeHasExpress);
    return { kind: 'route', icon: rt.icon, isAirship: rt.isAirship, title: rt.label, kicker: 'Route' };
  }
  if (hit.settlement) return settlementSubject(self, hit.settlement);
  if (
    hit.biome === 'ocean' ||
    hit.biome === 'lake' ||
    self.inspectedNaturalLandmark?.kind === 'lake'
  ) {
    return resolveWaterSubject(self, hit);
  }
  const biomeLabel = formatSlugLabel(hit.biome);
  return {
    kind: 'open-ground',
    icon: self.GROUND_ICON.icon,
    swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#888888',
    title: biomeLabel,
    kicker: biomeLabel,
  };
}

export function computeFeatureInspectorSubject(self: FeatureInspectorView): Subject {
  const { activeTerritory, territoryModel } = self;
  const { hit, feature } = self.props;

  if (activeTerritory && territoryModel) {
    const meta = self.TERRITORY_HEADER[activeTerritory.kind];
    return {
      kind: activeTerritory.kind,
      icon: meta.icon,
      title: territoryModel.name,
      kicker: meta.label,
    };
  }
  if (!hit) return resolveNoHitSubject(self);
  if (feature) {
    const featureSubject = resolveFeatureSubject(self, hit, feature);
    if (featureSubject) return featureSubject;
  }
  return resolveHitPrioritySubject(self, hit) ?? resolveHitTerrainSubject(self, hit);
}
