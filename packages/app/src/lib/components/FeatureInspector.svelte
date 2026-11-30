<script lang="ts">
  import {
    isLivingCulture,
    resolveLandmarkPalimpsestStyle,
    resolveSettlementScaleBand,
    type AdministrativeTier,
    type Culture,
    type Institution,
    type Language,
    type Religion,
    type Route,
    type SacredFigureKind,
    type Settlement,
  } from '@fantasy-maps/core';
  import type { HitTestResult } from '@fantasy-maps/tiles';
  import {
    BIOME_SWATCH_HEX,
    STRATA_ORDER,
    buildBreadcrumbs,
    buildTerritoryViewModel,
    formatBuildingHeightClass,
    formatChannelWidth,
    formatDistanceKm,
    formatInstitutionDisplayName,
    formatRuinDisplayName,
    type BreadcrumbItem,
  } from '../inspector/inspector-model.js';
  import type { MapA11yFeature } from '../map-a11y/model.js';
  import {
    formatArchitectureHeritage,
    formatElevation,
    formatLanguageMeta,
    formatSlugLabel,
    formatStyleLabel,
    formatWardCultureTag,
    isOverlayChecked,
    resolveStreetBuildingReligion,
  } from '../studioHelpers.js';
  import { townCharacter, townSummary, townTrade, wealthBucket } from '../town-standing.js';
  import type { InspectedTerritory, WorldStudioStore } from '../worldStore.svelte.js';
  import AirshipIcon from './AirshipIcon.svelte';
  import InspectorBreadcrumbs from './inspector/InspectorBreadcrumbs.svelte';
  import InspectorTerrainFooter from './inspector/InspectorTerrainFooter.svelte';
  import RouteInspectorBody from './inspector/RouteInspectorBody.svelte';
  import TerritoryInspectorBody from './inspector/TerritoryInspectorBody.svelte';

  let {
    store,
    hit: shownHit,
    feature = null,
    territory = null,
    forcedVolcanoId = null,
    forcedNaturalLandmarkId = null,
    onclose,
    onkeydown,
    clearBadge = false,
    el = $bindable(),
  }: {
    store: WorldStudioStore;
    hit: HitTestResult | null;
    feature?: MapA11yFeature | null;
    territory?: InspectedTerritory | null;
    forcedVolcanoId?: number | null;
    forcedNaturalLandmarkId?: string | null;
    onclose: () => void;
    onkeydown?: (e: KeyboardEvent) => void;
    clearBadge?: boolean;
    el?: HTMLElement;
  } = $props();

  const TIER: Record<AdministrativeTier, { label: string; icon: string }> = {
    capital: { label: 'Capital', icon: 'castle' },
    provincial: { label: 'Provincial seat', icon: 'fort' },
    municipal: { label: 'Municipal seat', icon: 'gate' },
    none: { label: 'Village', icon: 'camping' },
  };

  const TERRITORY_HEADER: Record<'realm' | 'province' | 'municipality', { label: string; icon: string }> = {
    realm: { label: 'Realm', icon: 'flag' },
    province: { label: 'Province', icon: 'grid_view' },
    municipality: { label: 'Municipality', icon: 'gate' },
  };

  const WATER_ICON = { icon: 'waves' } as const;
  const GROUND_ICON = { icon: 'landscape' } as const;

  function routeTitleAndIcon(route: Route, serviceKinds?: readonly string[], express?: boolean): { icon: string | null; label: string; isAirship: boolean } {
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

  function isRouteOverlayActive(route: Route): boolean {
    switch (route.medium) {
      case 'rail':
        return store.builtTransportTech.rail && isOverlayChecked(store.activeStyle, 'trains');
      case 'airship':
        return store.builtTransportTech.airship && isOverlayChecked(store.activeStyle, 'airships');
      case 'teleportation':
        return (
          store.builtTransportTech.teleportation && isOverlayChecked(store.activeStyle, 'teleportation')
        );
      default:
        return isOverlayChecked(store.activeStyle, 'routes');
    }
  }

  type SubjectKind =
    | 'realm'
    | 'province'
    | 'municipality'
    | 'settlement'
    | 'ward'
    | 'landmark'
    | 'building'
    | 'river'
    | 'route'
    | 'volcano'
    | 'natural-landmark'
    | 'open-ground'
    | 'water'
    | 'loading';

  type Subject = {
    kind: SubjectKind;
    icon: string | null;
    isAirship?: boolean;
    swatchHex?: string;
    title: string;
    kicker: string | null;
  };

  function settlementDominantFaithName(s: Settlement): string | null {
    const faiths = sortedSettlementFaiths(s);
    return faiths[0]?.religion.name ?? null;
  }

  function territoryNameForSeat(s: Settlement): string | null {
    const polity = s.polityId >= 0 ? (store.summary?.polities ?? []).find((p) => p.id === s.polityId) : null;
    if (polity && polity.capitalSettlementId === s.id) return polity.name;
    const prov =
      s.provinceId !== undefined ? (store.summary?.provinces ?? []).find((p) => p.id === s.provinceId) : null;
    if (prov && prov.seatSettlementId === s.id) return prov.name;
    return polity?.name ?? null;
  }

  function institutionChipLabel(inst: Institution, s: Settlement): string {
    return formatInstitutionDisplayName(inst, s, {
      religionName: settlementDominantFaithName(s),
      territoryName: territoryNameForSeat(s),
    });
  }

  function ruinChipLabel(s: Settlement): string {
    const subId = s.architecture?.substrateCultureId;
    const precursor = subId !== undefined ? (store.summary?.cultures ?? []).find((c) => c.id === subId) : undefined;
    return formatRuinDisplayName(s, precursor?.name ?? null);
  }

  const activeTerritory = $derived.by((): InspectedTerritory | null => {
    if (territory) return territory;
    if (feature?.kind === 'realm') return { kind: 'realm', id: feature.polityId };
    return null;
  });

  const territoryModel = $derived.by(() => {
    if (!activeTerritory || !store.summary) return null;
    return buildTerritoryViewModel(activeTerritory.kind, activeTerritory.id, store.summary);
  });

  const inspectedVolcano = $derived.by(() => {
    const hit = shownHit;
    if (forcedVolcanoId != null) {
      if (hit?.volcano?.id === forcedVolcanoId) return hit.volcano;
      return store.summary?.volcanoes.find((v) => v.id === forcedVolcanoId) ?? hit?.volcano ?? null;
    }
    if (hit?.volcano && isOverlayChecked(store.activeStyle, 'volcanoes')) {
      return hit.volcano;
    }
    return null;
  });

  const inspectedNaturalLandmark = $derived.by(() => {
    const hit = shownHit;
    if (forcedNaturalLandmarkId != null) {
      const found = (store.summary?.naturalLandmarks ?? []).find((n) => n.id === forcedNaturalLandmarkId);
      if (found) return found;
    }
    if (hit?.biome === 'lake' && hit.waterbodyId != null) {
      return (
        (store.summary?.naturalLandmarks ?? []).find(
          (n) => n.kind === 'lake' && n.waterbodyId === hit.waterbodyId,
        ) ?? null
      );
    }
    return null;
  });

  const subject = $derived.by((): Subject => {
    if (activeTerritory && territoryModel) {
      const meta = TERRITORY_HEADER[activeTerritory.kind];
      return {
        kind: activeTerritory.kind,
        icon: meta.icon,
        title: territoryModel.name,
        kicker: meta.label,
      };
    }
    const hit = shownHit;
    if (!hit) {
      if (inspectedNaturalLandmark) {
        const nl = inspectedNaturalLandmark;
        return {
          kind: nl.kind === 'lake' ? 'water' : 'natural-landmark',
          icon: nl.kind === 'lake' ? WATER_ICON.icon : nl.kind === 'peak' ? 'landscape' : 'forest',
          swatchHex: nl.kind === 'lake' ? '#4971a4' : nl.kind === 'forest' ? '#5d985d' : undefined,
          title: nl.name,
          kicker:
            nl.kind === 'lake'
              ? nl.waterbodyKind === 'saltwater-lake'
                ? 'Saltwater Lake'
                : 'Freshwater Lake'
              : nl.kind === 'peak'
                ? 'Mountain Peak'
                : nl.sacredReligionId != null
                  ? 'Sacred Grove'
                  : 'Forest',
        };
      }
      return { kind: 'loading', icon: 'explore', title: 'Location details', kicker: null };
    }
    if (feature?.kind === 'realm') {
      return {
        kind: 'realm',
        icon: TERRITORY_HEADER.realm.icon,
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
          landmarkTitle = ruinChipLabel(s);
        } else {
          const inst = s.institutions.find((i) => i.id === feature.institutionId);
          if (inst) landmarkTitle = institutionChipLabel(inst, s);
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
      const tier = TIER[hit.settlement.administrativeTier];
      return {
        kind: 'settlement',
        icon: tier.icon,
        title: hit.settlement.name,
        kicker: tier.label,
      };
    }
    if (hit.landmark) {
      const s = hit.settlement;
      let landmarkTitle = hit.landmark.localizedLabel;
      if (s) {
        if (hit.landmark.institutionId === 'ruin-1') {
          landmarkTitle = ruinChipLabel(s);
        } else {
          const inst = s.institutions.find((i) => i.id === hit.landmark?.institutionId);
          if (inst) landmarkTitle = institutionChipLabel(inst, s);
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
        title: formatSlugLabel(hit.building.kind),
        kicker: 'Building',
      };
    }
    if (hit.ward && store.zoom >= 14.5) {
      return {
        kind: 'ward',
        icon: 'holiday_village',
        title: hit.ward.name,
        kicker: 'Ward',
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
    if (forcedNaturalLandmarkId != null && inspectedNaturalLandmark) {
      const nl = inspectedNaturalLandmark;
      if (nl.kind === 'lake') {
        return {
          kind: 'water',
          icon: WATER_ICON.icon,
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
        kicker: nl.kind === 'peak' ? 'Mountain Peak' : nl.sacredReligionId != null ? 'Sacred Grove' : 'Forest',
      };
    }
    if (inspectedNaturalLandmark && inspectedNaturalLandmark.kind !== 'lake') {
      const nl = inspectedNaturalLandmark;
      return {
        kind: 'natural-landmark',
        icon: nl.kind === 'peak' ? 'landscape' : 'forest',
        swatchHex: nl.kind === 'forest' ? (BIOME_SWATCH_HEX[hit.biome] ?? '#5d985d') : undefined,
        title: nl.name,
        kicker: nl.kind === 'peak' ? 'Mountain Peak' : nl.sacredReligionId != null ? 'Sacred Grove' : 'Forest',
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
    if (hit.route && isRouteOverlayActive(hit.route)) {
      const rt = routeTitleAndIcon(hit.route, hit.routeServiceKinds, hit.routeHasExpress);
      return {
        kind: 'route',
        icon: rt.icon,
        isAirship: rt.isAirship,
        title: rt.label,
        kicker: 'Route',
      };
    }
    if (hit.settlement) {
      const tier = TIER[hit.settlement.administrativeTier];
      return {
        kind: 'settlement',
        icon: tier.icon,
        title: hit.settlement.name,
        kicker: tier.label,
      };
    }
    if (hit.biome === 'ocean' || hit.biome === 'lake' || inspectedNaturalLandmark?.kind === 'lake') {
      const waterKindLabel =
        hit.waterbodyKind === 'saltwater-lake'
          ? 'Saltwater Lake'
          : hit.waterbodyKind === 'freshwater-lake' || hit.biome === 'lake' || inspectedNaturalLandmark?.kind === 'lake'
            ? 'Freshwater Lake'
            : 'Ocean';
      const lakeName =
        inspectedNaturalLandmark?.kind === 'lake'
          ? inspectedNaturalLandmark.name
          : hit.waterbodyId != null
            ? store.summary?.lakeNames?.[hit.waterbodyId] ?? null
            : null;
      return {
        kind: 'water',
        icon: WATER_ICON.icon,
        swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#4971a4',
        title: lakeName ?? waterKindLabel,
        kicker: waterKindLabel,
      };
    }
    const biomeLabel = formatSlugLabel(hit.biome);
    return {
      kind: 'open-ground',
      icon: GROUND_ICON.icon,
      swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#888888',
      title: biomeLabel,
      kicker: biomeLabel,
    };
  });

  let bodyEl: HTMLElement | undefined = $state();
  $effect(() => {
    void subject.title;
    void subject.kind;
    if (bodyEl) bodyEl.scrollTop = 0;
  });

  function navigateBreadcrumb(target: BreadcrumbItem['target']): void {
    switch (target.kind) {
      case 'realm':
      case 'province':
      case 'municipality':
        store.inspectTerritory(target.kind, target.id);
        break;
      case 'settlement':
        store.goToSettlement(target.settlementId);
        break;
      case 'ward':
        store.goToCityItem(target.settlementId, { kind: 'ward', wardId: target.wardId });
        break;
    }
  }

  const worldProsperity = $derived((store.summary?.settlements ?? []).map((t) => t.economy.prosperity));

  function resolveParents(hit: HitTestResult, settlement: Settlement | null) {
    const summary = store.summary;
    const polities = summary?.polities ?? [];
    const provinces = summary?.provinces ?? [];
    const municipalities = summary?.municipalities ?? [];
    const pid = settlement?.polityId ?? hit.polity?.id ?? null;
    const provId = settlement?.provinceId ?? hit.province?.id ?? null;
    const muniId = settlement?.municipalityId ?? hit.municipality?.id ?? null;
    return {
      polity: pid != null ? (polities.find((p) => p.id === pid) ?? hit.polity) : hit.polity,
      province:
        provId != null ? (provinces.find((p) => p.id === provId) ?? hit.province) : hit.province,
      municipality:
        muniId != null
          ? (municipalities.find((m) => m.id === muniId) ?? hit.municipality)
          : hit.municipality,
    };
  }

  const resolvedWard = $derived.by(() => {
    const hit = shownHit;
    if (!hit) return null;
    if (hit.ward) return hit.ward;
    if (feature?.kind === 'ward' && hit.settlement) {
      const sw = hit.settlement.wards.find((w) => w.id === feature.wardId);
      if (sw) {
        return {
          id: sw.id,
          name: sw.name,
          landUse: sw.landUse,
          wealth: sw.wealth,
          density: sw.density,
          cultureTag: sw.cultureTag,
          cultureId: sw.cultureId,
        };
      }
    }
    if (hit.building && hit.settlement) {
      const sw = hit.settlement.wards.find((w) => w.id === hit.building!.wardId);
      if (sw) {
        return {
          id: sw.id,
          name: sw.name,
          landUse: sw.landUse,
          wealth: sw.wealth,
          density: sw.density,
          cultureTag: sw.cultureTag,
          cultureId: sw.cultureId,
        };
      }
    }
    return null;
  });

  const resolvedLandmark = $derived.by(() => {
    const hit = shownHit;
    if (!hit) return null;
    if (hit.landmark) return hit.landmark;
    if (feature?.kind === 'landmark' && hit.settlement) {
      const inst = hit.settlement.institutions.find((i) => i.id === feature.institutionId);
      if (inst) {
        return {
          institutionId: inst.id,
          kind: inst.kind,
          localizedLabel: feature.name,
          scale: inst.scale,
          ruined: false,
        };
      }
      if (feature.institutionId === 'ruin-1') {
        return {
          institutionId: 'ruin-1',
          kind: feature.landmarkKind,
          localizedLabel: feature.name,
          scale: 'major' as const,
          ruined: true,
        };
      }
    }
    return null;
  });

  const streetReligion = $derived.by(() => {
    const hit = shownHit;
    if (!hit?.settlement || (subject.kind !== 'landmark' && subject.kind !== 'building')) {
      return null;
    }
    const institutionId =
      feature?.kind === 'landmark' ? feature.institutionId : (hit.landmark?.institutionId ?? null);
    const landmarkKind =
      feature?.kind === 'landmark' ? feature.landmarkKind : (hit.landmark?.kind ?? null);
    return resolveStreetBuildingReligion(hit.settlement, store.summary?.religions ?? [], {
      institutionId,
      landmarkKind,
      buildingKind: !institutionId ? (hit.building?.kind ?? null) : null,
      wardId: hit.building?.wardId ?? resolvedWard?.id ?? null,
    });
  });

  function sortedSettlementFaiths(s: Settlement): Array<{ religion: Religion; share: number }> {
    const list = store.summary?.religions ?? [];
    if (list.length === 0) return [];
    const byId = new Map(list.map((r) => [r.id, r]));
    return Object.entries(s.religionShares)
      .map(([k, share]) => ({ religion: byId.get(Number(k)), share }))
      .filter((x): x is { religion: Religion; share: number } => Boolean(x.religion && x.share > 0))
      .sort((a, b) => b.share - a.share || a.religion.id - b.religion.id);
  }

  function sortedSettlementLanguages(s: Settlement): Array<{ language: Language; share: number }> {
    const list = store.summary?.languages ?? [];
    if (list.length === 0 || !s.languageShares) return [];
    const byId = new Map(list.map((l) => [l.id, l]));
    return Object.entries(s.languageShares)
      .map(([k, share]) => ({ language: byId.get(Number(k)), share }))
      .filter((x): x is { language: Language; share: number } => Boolean(x.language && x.share > 0))
      .sort((a, b) => b.share - a.share || a.language.id - b.language.id);
  }

  function sortedSettlementCultures(s: Settlement): Array<{ culture: Culture; share: number }> {
    const list = store.summary?.cultures ?? [];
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

  const FIGURE_LABEL: Record<SacredFigureKind, string> = {
    deity: 'Deity',
    patron: 'Patron',
    spirit: 'Spirit',
    ancestor: 'Ancestor',
    master: 'Founder',
    chorus: 'Chorus',
    covenant: 'Covenant',
  };

  function liturgicalLanguageFor(r: Religion): Language | null {
    if (r.liturgicalLanguageId == null) return null;
    return (store.summary?.languages ?? []).find((l) => l.id === r.liturgicalLanguageId) ?? null;
  }

  function holyStatusFor(s: Settlement): { role: string; religion: Religion } | null {
    const list = store.summary?.religions ?? [];
    for (const r of list) {
      if (r.centerSettlementId === s.id) {
        return {
          role: r.form === 'patron' ? "Patron's Seat" : r.form === 'mystery' ? 'Covenant Seat' : 'Founding Seat',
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

  function streetHolyRole(rel: Religion, s: Settlement): string | null {
    if (rel.centerSettlementId === s.id) {
      return rel.form === 'patron' ? "Patron's Seat" : rel.form === 'mystery' ? 'Covenant Seat' : 'Founding Seat';
    }
    if (rel.holySiteSettlementIds?.includes(s.id)) {
      return 'Holy See';
    }
    return null;
  }

  const FEATURED_INSTITUTION_KINDS = new Set<string>([
    'palace',
    'parliament',
    'rail-station',
    'skyport',
    'harbor',
    'park',
    'garden',
    'tavern',
    'inn',
    'university',
    'arcane-spire',
    'temple',
    'market',
    'guildhall',
  ]);

  function prioritizeInstitutions(list: readonly Institution[]): Institution[] {
    const scaleRank: Record<string, number> = {
      monumental: 4,
      major: 3,
      standard: 2,
      minor: 1,
    };
    return [...list].sort((a, b) => {
      const aFeat = FEATURED_INSTITUTION_KINDS.has(a.kind) ? 1 : 0;
      const bFeat = FEATURED_INSTITUTION_KINDS.has(b.kind) ? 1 : 0;
      if (aFeat !== bFeat) return bFeat - aFeat;
      return (scaleRank[b.scale] ?? 0) - (scaleRank[a.scale] ?? 0);
    });
  }

  function formatPhysicalForm(s: Settlement): string {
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

  function formatRiverMouth(meta: NonNullable<HitTestResult['riverMeta']>): string {
    switch (meta.mouthKind) {
      case 'freshwater-lake':
        return 'Freshwater Lake';
      case 'saltwater-lake':
        return 'Saltwater Lake';
      case 'confluence':
        return meta.confluenceRiverName ? `Confluence (${meta.confluenceRiverName})` : 'Confluence';
      default:
        return 'Ocean';
    }
  }
</script>

<aside
  bind:this={el}
  popover="manual"
  class="studio-panel inspector-card"
  class:clear-badge={clearBadge}
  data-testid="feature-inspector"
  aria-labelledby="inspector-title"
  {onkeydown}
>
{#snippet streetReligionBlock(rel: { label: string; religion: Religion | null }, s: Settlement)}
  {@const religion = rel.religion}
  {@const role = religion ? streetHolyRole(religion, s) : null}
  {@const supreme = religion?.deities[0]}
  {@const litLang = religion ? liturgicalLanguageFor(religion) : null}
  <div class="street-religion-section" data-testid="inspector-building-religion" aria-label="Religion">
    <div class="street-religion-row">
      <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
      {#if religion}
        <span class="faith-dot" style:background={religion.colorHex} aria-hidden="true"></span>
      {/if}
      <span class="faith-name">{rel.label}</span>
      {#if role}
        <span class="holy-role">{role}</span>
      {/if}
    </div>
    {#if religion && (supreme || religion.tenets.length > 0 || (litLang && !s.languageShares?.[litLang.id]))}
      <dl class="religion-facts" data-testid="inspector-building-religion-details">
        {#if supreme}
          <div>
            <dt>{FIGURE_LABEL[supreme.kind]}</dt>
            <dd>{supreme.name}{supreme.epithet ? `, ${supreme.epithet}` : ''}</dd>
          </div>
        {/if}
        {#if religion.tenets.length > 0}
          <div>
            <dt>Tenets</dt>
            <dd>{religion.tenets.join(', ')}</dd>
          </div>
        {/if}
        {#if litLang && !s.languageShares?.[litLang.id]}
          <div data-testid="inspector-liturgical-language">
            <dt>Liturgical</dt>
            <dd>{litLang.name}</dd>
          </div>
        {/if}
      </dl>
    {/if}
  </div>
{/snippet}
  <header class="inspector-head">
    {#if subject.isAirship}
      <span data-testid="inspector-kind" data-kind={subject.kicker} title={subject.kicker}>
        <AirshipIcon class="head-icon" />
      </span>
    {:else if subject.icon}
      <span
        class="material-symbols-outlined head-icon"
        title={subject.kicker}
        aria-hidden="true"
        data-testid="inspector-kind"
        data-kind={subject.kicker}
      >
        {subject.icon}
      </span>
    {/if}
    <h2 id="inspector-title" class="head-title">
      {#if subject.swatchHex}
        <span class="terrain-dot" style:background={subject.swatchHex} aria-hidden="true"></span>
      {/if}
      <span data-testid="inspector-title">{subject.title}</span>{#if subject.kicker && subject.kicker !== subject.title}<span class="visually-hidden">, {subject.kicker}</span>{/if}
    </h2>
    <button
      type="button"
      class="close-btn"
      data-testid="inspector-close"
      aria-label="Close"
      title="Close"
      onclick={onclose}
    >
      <span class="material-symbols-outlined" aria-hidden="true">close</span>
    </button>
  </header>

  <div
    bind:this={bodyEl}
    class="inspector-body studio-scroller"
    data-testid="inspector-body"
    role="region"
    aria-labelledby="inspector-title"
    tabindex="0"
  >
    {#if (subject.kind === 'realm' || subject.kind === 'province' || subject.kind === 'municipality') && territoryModel}
      <TerritoryInspectorBody {store} model={territoryModel} onNavigateBreadcrumb={navigateBreadcrumb} />
    {:else if !shownHit}
      <div class="loading-telemetry" role="status">Loading…</div>
    {:else if subject.kind === 'settlement' && shownHit.settlement}
      {@const s = shownHit.settlement}
      {@const parents = resolveParents(shownHit, s)}
      {@const crumbs = buildBreadcrumbs(parents)}
      {@const faiths = sortedSettlementFaiths(s)}
      {@const langs = sortedSettlementLanguages(s)}
      {@const townCultures = sortedSettlementCultures(s)}
      {@const scale = resolveSettlementScaleBand(s.population)}
      {@const bucket = wealthBucket(s.economy.prosperity, worldProsperity)}
      {@const character = townCharacter(s.economy.sectors, scale)}
      {@const trade = townTrade(s.economy.surplusDeficit)}
      {@const maxShare = Math.max(0.01, ...STRATA_ORDER.map((st) => s.economy.wealthShares[st.id] ?? 0))}
      {@const holyStatus = holyStatusFor(s)}
      {@const institutions = prioritizeInstitutions(s.institutions)}
      <div class="settlement-card tabular" data-testid="inspector-settlement">
        {#if crumbs.length > 0}
          <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
        {/if}

        <div class="fact-row">
          <span class="metric-item" title="Population">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">groups</span>
            <span class="visually-hidden">Population: </span>
            <span>{s.population.toLocaleString('en-US')}</span>
          </span>
          <span class="metric-item" data-testid="settlement-culture-style" title="Architectural style">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">architecture</span>
            <span class="visually-hidden">Architecture: </span>
            <span data-testid="settlement-architecture">
              {s.architecture
                ? formatArchitectureHeritage(s.architecture, store.summary?.cultures ?? [])
                : 'Vernacular'}
            </span>
          </span>
        </div>

        <section class="figure-block" data-testid="inspector-wealth" aria-labelledby="inspector-wealth-label">
          <h3 class="figure-title" id="inspector-wealth-label">
            <span data-testid="inspector-character">{townSummary(bucket, character)}</span>
          </h3>
          <ol class="strata">
            {#each STRATA_ORDER as stratum (stratum.id)}
              {@const share = s.economy.wealthShares[stratum.id] ?? 0}
              <li>
                <span class="stratum-plot">
                  <span class="stratum-share">{Math.round(share * 100)}%</span>
                  <span
                    class="stratum-bar ws-{stratum.id}"
                    style:height="{Math.max(0.25, (share / maxShare) * 3.5).toFixed(3)}rem"
                  ></span>
                </span>
                <span class="stratum-label">{stratum.label}</span>
              </li>
            {/each}
          </ol>
          {#if trade.sells.length > 0 || trade.buys.length > 0}
            <dl class="trade-lines" data-testid="inspector-trade">
              {#if trade.sells.length > 0}
                <div><dt>Sells</dt><dd>{trade.sells.map(formatSlugLabel).join(', ')}</dd></div>
              {/if}
              {#if trade.buys.length > 0}
                <div><dt>Buys</dt><dd>{trade.buys.map(formatSlugLabel).join(', ')}</dd></div>
              {/if}
            </dl>
          {/if}
        </section>

        {#if faiths.length > 0}
          <section class="faith-block" data-testid="inspector-religions" aria-labelledby="inspector-religions-heading">
            <h3 class="block-heading" id="inspector-religions-heading">
              <span class="material-symbols-outlined" aria-hidden="true">flare</span>
              <span>Religions</span>
            </h3>
            {#if holyStatus}
              {@const supreme = holyStatus.religion.deities[0]}
              {@const litLang = liturgicalLanguageFor(holyStatus.religion)}
              <div class="holy-callout" data-testid="inspector-holy-site">
                <div class="holy-head">
                  <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
                  <span class="holy-role">{holyStatus.role}</span>
                  <span class="faith-dot" style:background={holyStatus.religion.colorHex} aria-hidden="true"></span>
                  <span class="faith-name">{holyStatus.religion.name}</span>
                </div>
                <dl class="religion-facts">
                  {#if supreme}
                    <div>
                      <dt>{FIGURE_LABEL[supreme.kind]}</dt>
                      <dd>{supreme.name}{supreme.epithet ? `, ${supreme.epithet}` : ''}</dd>
                    </div>
                  {/if}
                  {#if holyStatus.religion.tenets.length > 0}
                    <div>
                      <dt>Tenets</dt>
                      <dd>{holyStatus.religion.tenets.join(', ')}</dd>
                    </div>
                  {/if}
                  {#if litLang}
                    <div data-testid="inspector-liturgical-language">
                      <dt>Liturgical</dt>
                      <dd>{litLang.name}</dd>
                    </div>
                  {/if}
                </dl>
              </div>
            {/if}
            <div class="faith-bar" aria-hidden="true">
              {#each faiths as f (f.religion.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={f.share}
                  style:background={f.religion.colorHex}
                  title="{f.religion.name}: {Math.round(f.share * 100)}%"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each faiths as f (f.religion.id)}
                {@const pct = Math.round(f.share * 100)}
                {#if pct >= 1}
                  <li class="faith-row">
                    <span class="faith-dot" style:background={f.religion.colorHex} aria-hidden="true"></span>
                    <span class="faith-name">{f.religion.name}</span>
                    <span class="faith-share">{pct}%</span>
                  </li>
                {/if}
              {/each}
            </ul>
          </section>
        {/if}

        {#if langs.length > 0}
          <section class="faith-block" data-testid="inspector-languages" aria-labelledby="inspector-languages-heading">
            <h3 class="block-heading" id="inspector-languages-heading">
              <span class="material-symbols-outlined" aria-hidden="true">translate</span>
              <span>Languages</span>
            </h3>
            <div class="faith-bar" aria-hidden="true">
              {#each langs as entry (entry.language.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={entry.share}
                  style:background={entry.language.colorHex}
                  title="{entry.language.name}: {Math.round(entry.share * 100)}%"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each langs as entry (entry.language.id)}
                {@const pct = Math.round(entry.share * 100)}
                {@const langMeta = formatLanguageMeta(entry.language, store.summary?.languages ?? [])}
                {#if pct >= 1}
                  <li class="faith-row">
                    <span class="faith-dot" style:background={entry.language.colorHex} aria-hidden="true"></span>
                    <span class="faith-name">{entry.language.name}</span>
                    {#if langMeta}
                      <span class="faith-meta">{langMeta}</span>
                    {/if}
                    <span class="faith-share">{pct}%</span>
                  </li>
                {/if}
              {/each}
            </ul>
          </section>
        {/if}

        {#if townCultures.length > 0}
          <section class="faith-block" data-testid="inspector-cultures" aria-labelledby="inspector-cultures-heading">
            <h3 class="block-heading" id="inspector-cultures-heading">
              <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
              <span>Cultures</span>
            </h3>
            <div class="faith-bar" aria-hidden="true">
              {#each townCultures as entry (entry.culture.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={entry.share}
                  style:background={entry.culture.colorHex}
                  title="{entry.culture.name}: {Math.round(entry.share * 100)}%"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each townCultures as entry (entry.culture.id)}
                {@const pct = Math.round(entry.share * 100)}
                {#if pct >= 1}
                  <li class="faith-row">
                    <span class="faith-swatch" style:background={entry.culture.colorHex} aria-hidden="true"></span>
                    <span class="faith-name">{entry.culture.name}</span>
                    <span class="faith-share">{pct}%</span>
                  </li>
                {/if}
              {/each}
            </ul>
          </section>
        {/if}

        <div class="form-line" data-testid="settlement-physical-form">{formatPhysicalForm(s)}</div>

        {#if s.wards.length > 0}
          <div class="compact-group">
            <span id="inspector-wards-label" class="material-symbols-outlined group-label" title="Wards" aria-label="Wards">
              holiday_village
            </span>
            <ul class="item-chips" aria-labelledby="inspector-wards-label" data-testid="inspector-wards">
              {#each s.wards as ward (ward.id)}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    onclick={() => store.goToCityItem(s.id, { kind: 'ward', wardId: ward.id })}
                  >
                    {ward.name} <span class="chip-note">· {formatSlugLabel(ward.landUse)}</span>
                  </button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}

        {#if institutions.length > 0 || s.architecture?.layeringMode === 'reoccupied-ruin'}
          <div class="compact-group">
            <span
              id="inspector-institutions-label"
              class="material-symbols-outlined group-label"
              title="Institutions"
              aria-label="Institutions"
            >
              account_balance
            </span>
            <ul class="item-chips" aria-labelledby="inspector-institutions-label" data-testid="inspector-institutions">
              {#each institutions as inst (inst.id)}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    onclick={() =>
                      store.goToCityItem(s.id, {
                        kind: 'landmark',
                        institutionId: inst.id,
                        wardId: inst.anchoredWardId,
                      })}
                  >
                    {institutionChipLabel(inst, s)}
                  </button>
                </li>
              {/each}
              {#if s.architecture?.layeringMode === 'reoccupied-ruin'}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    data-testid="settlement-ruin-jump"
                    onclick={() =>
                      store.goToCityItem(s.id, { kind: 'landmark', institutionId: 'ruin-1' })}
                  >
                    {ruinChipLabel(s)}
                  </button>
                </li>
              {/if}
            </ul>
          </div>
        {/if}
      </div>
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={true}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {:else if subject.kind === 'ward' && shownHit.settlement && resolvedWard}
      {@const s = shownHit.settlement}
      {@const parents = resolveParents(shownHit, s)}
      {@const crumbs = buildBreadcrumbs({ ...parents, settlement: { id: s.id, name: s.name } })}
      {@const wardInsts = prioritizeInstitutions(
        s.institutions.filter((i) => i.anchoredWardId === resolvedWard.id),
      )}
      <div class="street-focus-block" data-testid="inspector-street-focus">
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
        <div class="fact-row">
          <span class="metric-item" title="Land use">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">category</span>
            <span class="visually-hidden">Land use: </span>
            <span>{formatSlugLabel(resolvedWard.landUse)}</span>
          </span>
          <span class="metric-item" title="Wealth">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">payments</span>
            <span class="visually-hidden">Wealth: </span>
            <span>{formatSlugLabel(resolvedWard.wealth)}</span>
          </span>
          <span class="metric-item" title="Density">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">groups</span>
            <span class="visually-hidden">Density: </span>
            <span>{formatSlugLabel(resolvedWard.density)}</span>
          </span>
          {#if resolvedWard.cultureTag}
            <span
              class="metric-item"
              data-testid="inspector-ward-culture-tag"
              title="Cultural heritage"
            >
              <span class="material-symbols-outlined metric-icon" aria-hidden="true">diversity_2</span>
              <span class="visually-hidden">Heritage: </span>
              <span>
                {formatWardCultureTag(
                  resolvedWard.cultureTag,
                  resolvedWard.cultureId,
                  store.summary?.cultures ?? [],
                )}
              </span>
            </span>
          {/if}
        </div>
        {#if wardInsts.length > 0}
          <div class="compact-group">
            <span
              id="inspector-institutions-label"
              class="material-symbols-outlined group-label"
              title="Institutions"
              aria-label="Institutions"
            >
              account_balance
            </span>
            <ul class="item-chips" aria-labelledby="inspector-institutions-label" data-testid="inspector-institutions">
              {#each wardInsts as inst (inst.id)}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    onclick={() =>
                      store.goToCityItem(s.id, {
                        kind: 'landmark',
                        institutionId: inst.id,
                        wardId: inst.anchoredWardId,
                      })}
                  >
                    {institutionChipLabel(inst, s)}
                  </button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>
    {:else if subject.kind === 'landmark' && shownHit.settlement && resolvedLandmark}
      {@const s = shownHit.settlement}
      {@const arch = s.architecture}
      {@const parents = resolveParents(shownHit, s)}
      {@const crumbs = buildBreadcrumbs({
        ...parents,
        settlement: { id: s.id, name: s.name },
        ward: resolvedWard ? { id: resolvedWard.id, name: resolvedWard.name } : null,
      })}
      {@const precursor =
        arch?.substrateCultureId !== undefined
          ? (store.summary?.cultures ?? []).find((c) => c.id === arch.substrateCultureId)
          : undefined}
      {@const rawWardObj = resolvedWard ? s.wards.find((w) => w.id === resolvedWard.id) : undefined}
      {@const archLabel = !arch
        ? 'Vernacular'
        : resolvedLandmark.ruined
          ? (arch.substrateStyle ? formatStyleLabel(arch.substrateStyle) : formatArchitectureHeritage(arch, store.summary?.cultures ?? []))
          : formatStyleLabel(resolveLandmarkPalimpsestStyle(arch, resolvedLandmark.kind, rawWardObj))}
      <div class="street-focus-block" data-testid="inspector-street-focus">
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
        {#if resolvedLandmark.ruined}
          <div class="ruin-pill" data-testid="inspector-ruin-badge">
            Ancient Ruin{precursor ? ` · ${precursor.name}` : ''}
          </div>
        {/if}
        <dl class="kv-grid">
          <div>
            <dt>Scale</dt>
            <dd>{formatSlugLabel(resolvedLandmark.scale)}</dd>
          </div>
          <div>
            <dt>Architecture</dt>
            <dd>{archLabel}</dd>
          </div>
        </dl>
        {#if streetReligion}
          {@render streetReligionBlock(streetReligion, s)}
        {/if}
      </div>
    {:else if subject.kind === 'building' && shownHit.settlement && shownHit.building}
      {@const s = shownHit.settlement}
      {@const b = shownHit.building}
      {@const parents = resolveParents(shownHit, s)}
      {@const crumbs = buildBreadcrumbs({
        ...parents,
        settlement: { id: s.id, name: s.name },
        ward: resolvedWard ? { id: resolvedWard.id, name: resolvedWard.name } : null,
      })}
      <div class="street-focus-block" data-testid="inspector-street-focus">
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
        <dl class="kv-grid">
          <div>
            <dt>Height</dt>
            <dd>{formatBuildingHeightClass(b.heightClass)}</dd>
          </div>
          <div>
            <dt>Architecture</dt>
            <dd>{s.architecture ? formatArchitectureHeritage(s.architecture, store.summary?.cultures ?? []) : 'Vernacular'}</dd>
          </div>
          {#if resolvedWard}
            <div>
              <dt>Land use</dt>
              <dd>{formatSlugLabel(resolvedWard.landUse)}</dd>
            </div>
          {/if}
        </dl>
        {#if streetReligion}
          {@render streetReligionBlock(streetReligion, s)}
        {/if}
      </div>
    {:else if subject.kind === 'river' && shownHit.river}
      {@const meta = shownHit.riverMeta}
      {@const riverSettlements = (meta?.settlementIds ?? [])
        .map((id) => (store.summary?.settlements ?? []).find((st) => st.id === id))
        .filter((st): st is Settlement => Boolean(st))}
      <div class="river-body tabular" data-testid="inspector-river">
        {#if meta}
          <div class="fact-row">
            <span class="metric-item" title="Length">
              <span class="material-symbols-outlined metric-icon" aria-hidden="true">straighten</span>
              <span class="visually-hidden">Length: </span>
              <span>{formatDistanceKm(meta.lengthKm, store.distanceUnit)}</span>
            </span>
          </div>
          <dl class="kv-grid">
            <div>
              <dt>Width</dt>
              <dd>{formatChannelWidth(meta.approxWidthM, store.distanceUnit)}</dd>
            </div>
            <div>
              <dt>Mouth</dt>
              <dd>{formatRiverMouth(meta)}</dd>
            </div>
            <div>
              <dt>Tributaries</dt>
              <dd>{meta.tributaryCount}</dd>
            </div>
          </dl>
        {/if}
        {#if riverSettlements.length > 0}
          <div class="compact-group">
            <span
              class="material-symbols-outlined group-label"
              title="Cities along river"
              aria-label="Cities along river"
            >
              holiday_village
            </span>
            <ul class="item-chips" aria-label="Cities along river">
              {#each riverSettlements as st (st.id)}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    onclick={() => store.goToSettlement(st.id)}
                  >
                    {st.name}
                  </button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={true}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {:else if subject.kind === 'route' && shownHit.route}
      <RouteInspectorBody {store} hit={shownHit} route={shownHit.route} />
    {:else if subject.kind === 'volcano' && inspectedVolcano}
      {@const v = inspectedVolcano}
      {@const isActive = v.activity === 'active'}
      {@const crumbs = buildBreadcrumbs(resolveParents(shownHit, null))}
      {@const act = isActive ? 'Active' : 'Dormant'}
      <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} unclaimedFallback={true} />
      <div class="volcano-body tabular" data-testid="inspector-volcano">
        <div class="fact-row">
          <span class="metric-item">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">volcano</span>
            <span>{act} {formatSlugLabel(v.kind)}</span>
          </span>
          <span class="metric-item" title="Summit elevation">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">elevation</span>
            <span class="visually-hidden">Summit: </span>
            <span>{formatElevation(v.elevationMeters, store.distanceUnit)}</span>
          </span>
        </div>
      </div>
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={true}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {:else if subject.kind === 'natural-landmark' && inspectedNaturalLandmark}
      {@const nl = inspectedNaturalLandmark}
      {@const sacredRel = nl.sacredReligionId != null
        ? (store.summary?.religions ?? []).find((r) => r.id === nl.sacredReligionId) ?? null
        : null}
      {@const crumbs = shownHit ? buildBreadcrumbs(resolveParents(shownHit, null)) : []}
      {#if shownHit}
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} unclaimedFallback={true} />
      {/if}
      {#if nl.elevationMeters != null || sacredRel}
        <div class="volcano-body tabular" data-testid="inspector-natural-landmark">
          {#if nl.elevationMeters != null}
            <div class="fact-row">
              <span class="metric-item" title="Summit elevation">
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">elevation</span>
                <span class="visually-hidden">Summit: </span>
                <span>{formatElevation(nl.elevationMeters, store.distanceUnit)}</span>
              </span>
            </div>
          {/if}
          {#if sacredRel}
            <div class="street-religion-section" data-testid="inspector-natural-sacred">
              <div class="street-religion-row">
                <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
                <span class="faith-dot" style:background={sacredRel.colorHex} aria-hidden="true"></span>
                <span class="faith-name">{sacredRel.name}</span>
                <span class="holy-role">Sacred Site</span>
              </div>
            </div>
          {/if}
        </div>
      {/if}
      {#if shownHit}
        <InspectorTerrainFooter
          biome={shownHit.biome}
          showBiomeRow={nl.kind === 'peak'}
          elevationMeters={shownHit.elevationMeters}
          tempMeanC={shownHit.tempMeanC}
          precipMm={shownHit.precipMm}
          seismicHazard={shownHit.seismicHazard}
          distanceUnit={store.distanceUnit}
          tempUnit={store.tempUnit}
        />
      {/if}
    {:else if subject.kind === 'open-ground'}
      {@const crumbs = buildBreadcrumbs(resolveParents(shownHit, null))}
      <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} unclaimedFallback={true} />
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={false}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {:else if subject.kind === 'water'}
      {@const sacredRel =
        inspectedNaturalLandmark?.sacredReligionId != null
          ? (store.summary?.religions ?? []).find((r) => r.id === inspectedNaturalLandmark.sacredReligionId) ?? null
          : null}
      {#if shownHit && (shownHit.biome === 'lake' || inspectedNaturalLandmark?.kind === 'lake')}
        {@const crumbs = buildBreadcrumbs(resolveParents(shownHit, null))}
        {#if crumbs.length > 0}
          <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} unclaimedFallback={false} />
        {/if}
      {/if}
      {#if sacredRel}
        <div class="volcano-body tabular" data-testid="inspector-natural-sacred">
          <div class="street-religion-section">
            <div class="street-religion-row">
              <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
              <span class="faith-dot" style:background={sacredRel.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{sacredRel.name}</span>
              <span class="holy-role">Sacred Site</span>
            </div>
          </div>
        </div>
      {/if}
      {#if shownHit}
        <InspectorTerrainFooter
          biome={shownHit.biome}
          showBiomeRow={false}
          isDepth={shownHit.biome === 'ocean'}
          elevationMeters={shownHit.elevationMeters}
          tempMeanC={shownHit.tempMeanC}
          precipMm={shownHit.precipMm}
          seismicHazard={shownHit.seismicHazard}
          distanceUnit={store.distanceUnit}
          tempUnit={store.tempUnit}
        />
      {/if}
    {/if}
  </div>
</aside>

<style>
  .inspector-card {
    width: 22.5rem;
    max-width: calc(100% - 1.5rem);
    max-height: min(17.5rem, calc(100% - 1.5rem));
    padding: 0;
    overflow: hidden;
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1.35;
    position-anchor: --map-inspected;
    position-visibility: anchor-visible;
  }

  .inspector-card:popover-open {
    display: flex;
    flex-direction: column;
  }

  @supports (position-area: block-end) {
    .inspector-card {
      inset: auto;
      margin: 1rem;
      position-area: block-end;
      position-try-fallbacks: flip-block, inline-end, inline-start;
    }

    .inspector-card.clear-badge {
      margin: 1.75rem;
    }
  }

  .inspector-head {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2.75rem;
    padding: 0.5rem 0.75rem;
    border-bottom: 1px solid var(--border-subtle);
  }

  .head-icon {
    flex-shrink: 0;
    color: var(--accent-brass);
  }

  .head-title {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    overflow: hidden;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .head-title > [data-testid='inspector-title'] {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .terrain-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .close-btn {
    flex-shrink: 0;
    align-self: center;
    margin-left: auto;
    padding: 0.25rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: 0;
    border-radius: 0.5rem;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .close-btn:hover {
    color: var(--accent-brass);
  }

  .inspector-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 0.75rem;
    display: flex;
    flex-direction: column;
  }

  .inspector-body:focus-visible {
    outline: none;
  }

  .inspector-card:has(.inspector-body:focus-visible) {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 0;
  }

  .inspector-body > * {
    flex-shrink: 0;
  }

  .settlement-card {
    display: grid;
    gap: 0.5rem;
    padding-bottom: 0.75rem;
  }

  .river-body,
  .volcano-body {
    display: grid;
    gap: 0.5rem;
    padding-bottom: 0.75rem;
  }

  .street-focus-block {
    display: grid;
    gap: 0.5rem;
  }

  .fact-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1rem;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .metric-item {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .metric-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  [data-testid='settlement-culture-style'] {
    font-family: var(--font-ui);
    color: var(--accent-brass);
    font-weight: 500;
    white-space: normal;
  }

  .figure-block {
    display: grid;
    gap: 0.25rem;
  }

  .figure-title {
    margin: 0;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .strata {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 0.25rem;
  }

  .strata li {
    display: grid;
    justify-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .stratum-plot {
    width: 100%;
    height: 5.25rem;
    padding: 0 0.25rem;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    gap: 0.25rem;
    border-bottom: 1px solid var(--text-secondary);
  }

  .stratum-share {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1.1;
    color: var(--text-primary);
  }

  .stratum-bar {
    width: 100%;
    max-height: 3.5rem;
    flex: 0 0 auto;
    border-radius: 2px 2px 0 0;
  }

  .stratum-label {
    color: var(--text-secondary);
    font-size: 0.75rem;
    white-space: nowrap;
  }

  .ws-elite { background: #e5c67b; }
  .ws-affluent { background: #9fc08e; }
  .ws-modest { background: #6c93b8; }
  .ws-poor { background: #8e7968; }
  .ws-destitute { background: #594b47; }

  .trade-lines {
    margin: 0.25rem 0 0;
    display: grid;
    gap: 0.25rem;
  }

  .trade-lines > div {
    display: flex;
    gap: 0.5rem;
  }

  .trade-lines dt {
    flex: 0 0 2.5rem;
    color: var(--text-secondary);
  }

  .trade-lines dd {
    margin: 0;
    color: var(--text-primary);
  }

  .faith-block {
    display: grid;
    gap: 0.5rem;
    padding: 0.5rem;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 0.25rem;
  }

  .block-heading {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-secondary);
  }

  .block-heading .material-symbols-outlined {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .faith-bar {
    width: 100%;
    height: 0.5rem;
    display: flex;
    border-radius: 3px;
    overflow: hidden;
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
  }

  .faith-bar-seg {
    flex-basis: 0;
    min-width: 0;
  }

  .faith-bar-seg + .faith-bar-seg {
    box-shadow: inset 1px 0 0 rgba(0, 0, 0, 0.35);
  }

  .holy-callout {
    display: grid;
    gap: 0.25rem;
    padding-bottom: 0.5rem;
    border-bottom: 1px solid var(--border-subtle);
  }

  .holy-head {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .holy-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .holy-role {
    color: var(--accent-brass);
    font-weight: 500;
  }

  .faith-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.25rem;
  }

  .faith-row {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .faith-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .faith-swatch {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 2px;
    border: 1px solid rgba(255, 255, 255, 0.28);
    flex-shrink: 0;
  }

  .faith-name {
    color: var(--text-primary);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .faith-meta {
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .faith-share {
    margin-left: auto;
    font-family: var(--font-mono);
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .form-line {
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .ruin-pill {
    display: inline-flex;
    align-items: center;
    justify-self: start;
    padding: 0.25rem 0.5rem;
    border-radius: 99rem;
    font-size: 0.75rem;
    color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
    border: 1px solid rgba(212, 180, 117, 0.35);
  }

  .kv-grid {
    margin: 0;
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: 1rem;
    row-gap: 0.25rem;
    align-items: baseline;
    font-size: 0.75rem;
  }

  .kv-grid > div {
    display: contents;
  }

  .kv-grid dt {
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .kv-grid dd {
    margin: 0;
    color: var(--text-primary);
    min-width: 0;
  }

  .street-religion-section {
    display: grid;
    gap: 0.25rem;
    padding: 0.5rem;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 0.25rem;
  }

  .street-religion-row {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.75rem;
    min-width: 0;
  }

  .religion-facts {
    margin: 0;
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: 0.75rem;
    row-gap: 0.25rem;
    align-items: baseline;
    font-size: 0.75rem;
  }

  .religion-facts > div {
    display: contents;
  }

  .religion-facts dt {
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .religion-facts dd {
    margin: 0;
    color: var(--text-primary);
    min-width: 0;
  }

  .compact-group {
    font-size: 0.75rem;
    color: var(--text-secondary);
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: start;
    gap: 0.5rem;
  }

  .group-label {
    padding-top: 0.25rem;
    color: var(--accent-brass);
  }

  .item-chips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .item-chip {
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    font: inherit;
    font-size: 0.75rem;
    text-align: start;
    cursor: pointer;
  }

  .item-chip:hover {
    border-color: var(--accent-brass);
  }

  .item-chip:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 1px;
  }

  .chip-note {
    color: var(--text-secondary);
  }

  .loading-telemetry {
    padding: 1.75rem 0;
    display: flex;
    align-items: center;
    color: var(--text-secondary);
    font-size: 0.75rem;
  }
</style>
