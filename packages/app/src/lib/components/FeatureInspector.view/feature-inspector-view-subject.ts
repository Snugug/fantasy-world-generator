// Subject header resolution for FeatureInspectorView.
import { ruralSiteTypeLabel } from '@fantasy-maps/core';
import { BIOME_SWATCH_HEX } from '../../inspector/inspector-model.js';
import { formatSlugLabel } from '../../studioHelpers.js';
import type { Subject } from './active-drag.js';
import type { FeatureInspectorView } from './feature-inspector-view.svelte.js';

export function computeFeatureInspectorSubject(self: FeatureInspectorView): Subject {
  const { activeTerritory, territoryModel, inspectedVolcano, inspectedNaturalLandmark } = self;
  const { hit, feature, forcedVolcanoId, forcedNaturalLandmarkId, store } = self.props;

  if (activeTerritory && territoryModel) {
    const meta = self.TERRITORY_HEADER[activeTerritory.kind];
    return {
      kind: activeTerritory.kind,
      icon: meta.icon,
      title: territoryModel.name,
      kicker: meta.label,
    };
  }

  if (!hit) {
    if (inspectedVolcano) {
      return {
        kind: 'volcano',
        icon: 'volcano',
        title: inspectedVolcano.name,
        kicker: 'Volcano',
      };
    }
    if (inspectedNaturalLandmark) {
      const nl = inspectedNaturalLandmark;
      return {
        kind: nl.kind === 'lake' ? 'water' : 'natural-landmark',
        icon: nl.kind === 'lake' ? self.WATER_ICON.icon : nl.kind === 'peak' ? 'landscape' : 'forest',
        swatchHex: nl.kind === 'lake' ? '#4971a4' : nl.kind === 'forest' ? '#5d985d' : undefined,
        title: nl.name,
        kicker:
          nl.kind === 'lake'
            ? nl.waterbodyKind === 'saltwater-lake'
              ? 'Saltwater Lake'
              : 'Freshwater Lake'
            : nl.kind === 'peak'
              ? 'Mountain Peak'
              : (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null
                ? 'Sacred Grove'
                : 'Forest',
      };
    }
    return { kind: 'loading', icon: 'explore', title: 'Location details', kicker: null };
  }

  if (feature?.kind === 'realm') {
    return {
      kind: 'realm',
      icon: self.TERRITORY_HEADER.realm.icon,
      title: feature.name,
      kicker: 'Realm',
    };
  }
  if (feature?.kind === 'ward') {
    return {
      kind: 'ward',
      icon: 'holiday_village',
      title: feature.name,
      kicker: 'Ward',
    };
  }
  if (feature?.kind === 'landmark') {
    const s = hit.settlement;
    let landmarkTitle = feature.name;
    if (s) {
      if (feature.institutionId === 'ruin-1') {
        landmarkTitle = self.ruinChipLabel(s);
      } else {
        const inst = s.institutions.find((i) => i.id === feature.institutionId);
        if (inst) landmarkTitle = self.institutionChipLabel(inst, s);
      }
    }
    return {
      kind: 'landmark',
      icon: 'account_balance',
      title: landmarkTitle,
      kicker: 'Landmark',
    };
  }
  if (feature?.kind === 'city' && hit.settlement) {
    const tier = self.TIER[hit.settlement.administrativeTier];
    return {
      kind: 'settlement',
      icon: tier.icon,
      title: hit.settlement.name,
      kicker: tier.label,
    };
  }
  if (feature?.kind === 'rural-site') {
    const rs =
      (store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ?? hit.ruralSite;
    if (rs) {
      return {
        kind: 'rural-site',
        icon: self.RURAL_CATEGORY_ICON[rs.category].icon,
        title: rs.name,
        kicker: ruralSiteTypeLabel(rs),
      };
    }
  }
  if (forcedVolcanoId != null && inspectedVolcano) {
    return {
      kind: 'volcano',
      icon: 'volcano',
      title: inspectedVolcano.name,
      kicker: 'Volcano',
    };
  }
  if (forcedNaturalLandmarkId != null && inspectedNaturalLandmark) {
    const nl = inspectedNaturalLandmark;
    if (nl.kind === 'lake') {
      return {
        kind: 'water',
        icon: self.WATER_ICON.icon,
        swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#4971a4',
        title: nl.name,
        kicker: nl.waterbodyKind === 'saltwater-lake' ? 'Saltwater Lake' : 'Freshwater Lake',
      };
    }
    return {
      kind: 'natural-landmark',
      icon: nl.kind === 'peak' ? 'landscape' : 'forest',
      swatchHex: nl.kind === 'forest' ? (BIOME_SWATCH_HEX[hit.biome] ?? '#5d985d') : undefined,
      title: nl.name,
      kicker:
        nl.kind === 'peak'
          ? 'Mountain Peak'
          : (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null
            ? 'Sacred Grove'
            : 'Forest',
    };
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
    const s = hit.settlement;
    let landmarkTitle = hit.landmark.localizedLabel;
    if (s) {
      if (hit.landmark.institutionId === 'ruin-1') {
        landmarkTitle = self.ruinChipLabel(s);
      } else {
        const inst = s.institutions.find((i) => i.id === hit.landmark?.institutionId);
        if (inst) landmarkTitle = self.institutionChipLabel(inst, s);
      }
    }
    return {
      kind: 'landmark',
      icon: 'account_balance',
      title: landmarkTitle,
      kicker: 'Landmark',
    };
  }
  if (hit.building) {
    return {
      kind: 'building',
      icon: 'home',
      title: self.buildingKindLabel(hit.building.kind),
      kicker: hit.periUrbanKind ? 'Peri-urban building' : 'Building',
    };
  }
  if (inspectedVolcano) {
    return {
      kind: 'volcano',
      icon: 'volcano',
      title: inspectedVolcano.name,
      kicker: 'Volcano',
    };
  }
  if (inspectedNaturalLandmark && inspectedNaturalLandmark.kind !== 'lake') {
    const nl = inspectedNaturalLandmark;
    return {
      kind: 'natural-landmark',
      icon: nl.kind === 'peak' ? 'landscape' : 'forest',
      swatchHex: nl.kind === 'forest' ? (BIOME_SWATCH_HEX[hit.biome] ?? '#5d985d') : undefined,
      title: nl.name,
      kicker:
        nl.kind === 'peak'
          ? 'Mountain Peak'
          : (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null
            ? 'Sacred Grove'
            : 'Forest',
    };
  }
  if (hit.waterfall) {
    return {
      kind: 'waterfall',
      icon: 'water',
      title: hit.waterfall.name,
      kicker: formatSlugLabel(hit.waterfall.kind),
    };
  }
  if (hit.river) {
    return {
      kind: 'river',
      icon: 'water',
      title: hit.river.name,
      kicker: 'River',
    };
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
    return {
      kind: 'route',
      icon: rt.icon,
      isAirship: rt.isAirship,
      title: rt.label,
      kicker: 'Route',
    };
  }
  if (hit.settlement) {
    const tier = self.TIER[hit.settlement.administrativeTier];
    return {
      kind: 'settlement',
      icon: tier.icon,
      title: hit.settlement.name,
      kicker: tier.label,
    };
  }
  if (
    hit.biome === 'ocean' ||
    hit.biome === 'lake' ||
    inspectedNaturalLandmark?.kind === 'lake'
  ) {
    const waterKindLabel =
      hit.waterbodyKind === 'saltwater-lake'
        ? 'Saltwater Lake'
        : hit.waterbodyKind === 'freshwater-lake' ||
            hit.biome === 'lake' ||
            inspectedNaturalLandmark?.kind === 'lake'
          ? 'Freshwater Lake'
          : 'Ocean';
    const lakeName =
      inspectedNaturalLandmark?.kind === 'lake'
        ? inspectedNaturalLandmark.name
        : hit.waterbodyId != null
          ? (store.summary?.lakeNames?.[hit.waterbodyId] ?? null)
          : null;
    return {
      kind: 'water',
      icon: self.WATER_ICON.icon,
      swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#4971a4',
      title: lakeName ?? waterKindLabel,
      kicker: waterKindLabel,
    };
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
