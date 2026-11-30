// `FeatureInspectorViewState2`.
import { formatSlugLabel, isOverlayChecked, resolveDeFactoPolityLanguage, resolveStreetBuildingReligion } from '../../studioHelpers.js';
import type { Subject } from './active-drag.js';
import { FeatureInspectorViewState1 } from './feature-inspector-view-state1.svelte.js';
import { type Language, type Religion, ruralSiteTypeLabel, type SacredFigureKind } from '@fantasy-maps/core';

/** The state of `FeatureInspectorView` (2 of 3): its fields, as they were declared. */
export class FeatureInspectorViewState2 extends FeatureInspectorViewState1 {
  subject = $derived.by((): Subject => {
    const hit = this.self.props.hit;
    if (!hit) return { kind: 'ground', icon: 'explore', title: 'Location details', kicker: null, ward: null, landUse: null };
    if (this.self.props.feature?.kind === 'realm') {
      return { kind: 'realm', icon: 'flag', title: this.self.props.feature.name, kicker: 'Realm', ward: null, landUse: null };
    }
    if (this.self.props.feature?.kind === 'ward') {
      return { kind: 'street', icon: this.self.WARD_ICON, title: this.self.props.feature.name, kicker: 'Ward', ward: null, landUse: this.self.props.feature.landUseLabel };
    }
    if (this.self.props.feature?.kind === 'landmark') {
      return { kind: 'street', icon: 'account_balance', title: this.self.props.feature.name, kicker: 'Landmark', ward: this.self.wardOf(hit), landUse: null };
    }
    // A town focused from the keyboard is the subject, whatever building stands at its very centre.
    if (this.self.props.feature?.kind === 'city' && hit.settlement) {
      const tier = this.self.TIER[hit.settlement.administrativeTier];
      return { kind: 'settlement', icon: tier.icon, title: hit.settlement.name, kicker: tier.label, ward: null, landUse: null };
    }
    if (this.self.props.feature?.kind === 'rural-site') {
      const feature = this.self.props.feature;
      const rs = (this.self.props.store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ?? hit.ruralSite;
      if (rs) {
        return {
          kind: 'rural-site',
          icon: this.self.RURAL_CATEGORY_ICON[rs.category].icon,
          title: rs.name,
          kicker: ruralSiteTypeLabel(rs),
          ward: null,
          landUse: null,
        };
      }
    }
    if (hit.ruralSite) {
      return {
        kind: 'rural-site',
        icon: this.self.RURAL_CATEGORY_ICON[hit.ruralSite.category].icon,
        title: hit.ruralSite.name,
        kicker: ruralSiteTypeLabel(hit.ruralSite),
        ward: null,
        landUse: null,
      };
    }
    if (hit.landmark) {
      return { kind: 'street', icon: 'account_balance', title: hit.landmark.localizedLabel, kicker: 'Landmark', ward: this.self.wardOf(hit), landUse: null };
    }
    if (hit.building) {
      return {
        kind: 'street',
        icon: 'home',
        title: this.self.buildingKindLabel(hit.building.kind),
        kicker: hit.periUrbanKind ? 'Peri-urban building' : 'Building',
        ward: this.self.wardOf(hit),
        landUse: null,
      };
    }
    if (hit.volcano && isOverlayChecked(this.self.props.store.activeStyle, 'volcanoes')) {
      const act = hit.volcano.activity === 'active' ? 'Active' : 'Dormant';
      return {
        kind: 'volcano',
        icon: 'volcano',
        title: hit.volcano.name,
        kicker: `${act} ${formatSlugLabel(hit.volcano.kind)}`,
        ward: null,
        landUse: null,
      };
    }
    if (hit.river) return { kind: 'line', icon: 'water', title: hit.river.name, kicker: 'River', ward: null, landUse: null };
    // Peri-urban parcels are strictly clipped outside rendered roads and deflected rail tracks, so a click
    // squarely inside a parcel beats an undeflected world-route polyline running nearby!
    if (hit.periUrbanKind) {
      return {
        kind: 'street',
        icon: this.self.periUrbanIcon(hit.periUrbanKind, hit.periUrbanForm),
        title: hit.periUrbanLabel ?? formatSlugLabel(hit.periUrbanKind),
        kicker: hit.periUrbanForm ?? formatSlugLabel(hit.periUrbanKind),
        ward: null,
        landUse: null,
      };
    }
    if (hit.route && this.self.isRouteOverlayActive(hit.route)) {
      const rt = this.self.formatRouteSummary(hit.route, hit.routeServiceKinds, hit.routeHasExpress);
      return { kind: 'line', icon: rt.icon ?? 'route', title: rt.label, kicker: 'Route', ward: null, landUse: null };
    }
    if (hit.settlement && this.self.props.store.zoom >= 14.5) {
      const tier = this.self.TIER[hit.settlement.administrativeTier];
      return { kind: 'settlement', icon: tier.icon, title: hit.settlement.name, kicker: tier.label, ward: null, landUse: null };
    }
    return { kind: 'ground', icon: 'landscape', title: formatSlugLabel(hit.biome), kicker: 'Open ground', ward: null, landUse: null };
  });

  // A new thing inspected is read from its top.
  bodyEl: HTMLElement | undefined = $state();

  streetReligion = $derived.by(() => {
    const hit = this.self.props.hit;
    if (!hit?.settlement || this.self.subject.kind !== 'street') return null;
    const institutionId =
      this.self.props.feature?.kind === 'landmark' ? this.self.props.feature.institutionId : (hit.landmark?.institutionId ?? null);
    const landmarkKind =
      this.self.props.feature?.kind === 'landmark' ? this.self.props.feature.landmarkKind : (hit.landmark?.kind ?? null);
    return resolveStreetBuildingReligion(hit.settlement, this.self.props.store.summary?.religions ?? [], {
      institutionId,
      landmarkKind,
      buildingKind: !institutionId ? (hit.building?.kind ?? null) : null,
      wardId: hit.building?.wardId ?? hit.ward?.id ?? null,
    });
  });

  /** What the map knows of the realm inspected: settlements, population, capital, official languages & faiths. */
  realm = $derived.by(() => {
    if (this.self.props.feature?.kind !== 'realm' || !this.self.props.store.summary) return null;
    const feature = this.self.props.feature;
    const towns = this.self.props.store.summary.settlements.filter((t) => t.polityId === feature.polityId);
    const polity = this.self.props.store.summary.polities.find((p) => p.id === feature.polityId) ?? null;

    const allReligions = this.self.props.store.summary.religions ?? [];
    const religionById = new Map(allReligions.map((r) => [r.id, r]));
    const officialReligionIds =
      polity?.officialReligionIds && polity.officialReligionIds.length > 0
        ? polity.officialReligionIds
        : polity?.stateReligionId != null
          ? [polity.stateReligionId]
          : [];
    const officialReligions = officialReligionIds
      .map((id) => religionById.get(id))
      .filter((r): r is Religion => Boolean(r));

    const allLanguages = this.self.props.store.summary.languages ?? [];
    const languageById = new Map(allLanguages.map((l) => [l.id, l]));
    const officialLanguages = (polity?.officialLanguageIds ?? [])
      .map((id) => languageById.get(id))
      .filter((l): l is Language => Boolean(l));
    const deFactoLanguage =
      officialLanguages.length === 0 && polity
        ? resolveDeFactoPolityLanguage(polity, this.self.props.store.summary.settlements, allLanguages)
        : null;

    return {
      provinces: (this.self.props.store.summary.provinces ?? []).filter((p) => p.polityId === feature.polityId).length,
      settlements: towns.length,
      population: towns.reduce((sum, t) => sum + t.population, 0),
      capital: towns.find((t) => t.administrativeTier === 'capital')?.name ?? null,
      officialReligions,
      officialLanguages,
      deFactoLanguage,
    };
  });

  readonly FIGURE_LABEL: Record<SacredFigureKind, string> = {
    deity: 'Deity',
    patron: 'Patron',
    spirit: 'Spirit',
    ancestor: 'Ancestor',
    master: 'Founder',
    chorus: 'Chorus',
    covenant: 'Covenant',
  };

  readonly FEATURED_INSTITUTION_KINDS = new Set<string>([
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
}
