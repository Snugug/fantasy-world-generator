// `FeatureInspectorViewState2`: derived inspection models (territory, volcano, natural landmark, ward, landmark, street religion, subject).
import { buildTerritoryViewModel } from '../../inspector/inspector-model.js';
import { resolveStreetBuildingReligion } from '../../studioHelpers.js';
import type { InspectedTerritory } from '../../worldStore.svelte.js';
import type { Subject } from './active-drag.js';
import { FeatureInspectorViewState1 } from './feature-inspector-view-state1.svelte.js';
import { computeFeatureInspectorSubject } from './feature-inspector-view-subject.js';

/** The state of `FeatureInspectorView` (2 of 3): derived subject and resolved items. */
export class FeatureInspectorViewState2 extends FeatureInspectorViewState1 {
  activeTerritory = $derived.by((): InspectedTerritory | null => {
    if (this.self.props.territory) return this.self.props.territory;
    if (this.self.props.feature?.kind === 'realm') {
      return { kind: 'realm', id: this.self.props.feature.polityId };
    }
    return null;
  });

  territoryModel = $derived.by(() => {
    const active = this.self.activeTerritory;
    const summary = this.self.props.store.summary;
    if (!active || !summary) return null;
    return buildTerritoryViewModel(active.kind, active.id, summary);
  });

  inspectedVolcano = $derived.by(() => {
    const hit = this.self.props.hit;
    const forcedVolcanoId = this.self.props.forcedVolcanoId;
    if (forcedVolcanoId != null) {
      if (hit?.volcano?.id === forcedVolcanoId) return hit.volcano;
      return (
        this.self.props.store.summary?.volcanoes.find((v) => v.id === forcedVolcanoId) ??
        hit?.volcano ??
        null
      );
    }
    if (hit?.volcano) return hit.volcano;
    return null;
  });

  inspectedNaturalLandmark = $derived.by(() => {
    const hit = this.self.props.hit;
    const forcedNaturalLandmarkId = this.self.props.forcedNaturalLandmarkId;
    const list = this.self.props.store.summary?.naturalLandmarks ?? [];
    if (forcedNaturalLandmarkId != null) {
      const found = list.find((n) => n.id === forcedNaturalLandmarkId);
      if (found) return found;
    }
    if (hit?.biome === 'lake' && hit.waterbodyId != null) {
      return list.find((n) => n.kind === 'lake' && n.waterbodyId === hit.waterbodyId) ?? null;
    }
    return null;
  });

  subject = $derived.by((): Subject => computeFeatureInspectorSubject(this.self));

  bodyEl: HTMLElement | undefined = $state();

  resolvedWard = $derived.by(() => {
    const hit = this.self.props.hit;
    const feature = this.self.props.feature;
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

  resolvedLandmark = $derived.by(() => {
    const hit = this.self.props.hit;
    const feature = this.self.props.feature;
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

  streetReligion = $derived.by(() => {
    const hit = this.self.props.hit;
    const feature = this.self.props.feature;
    if (!hit?.settlement || (this.self.subject.kind !== 'landmark' && this.self.subject.kind !== 'building')) {
      return null;
    }
    const institutionId =
      feature?.kind === 'landmark' ? feature.institutionId : (hit.landmark?.institutionId ?? null);
    const landmarkKind =
      feature?.kind === 'landmark' ? feature.landmarkKind : (hit.landmark?.kind ?? null);
    return resolveStreetBuildingReligion(hit.settlement, this.self.props.store.summary?.religions ?? [], {
      institutionId,
      landmarkKind,
      buildingKind: !institutionId ? (hit.building?.kind ?? null) : null,
      wardId: hit.building?.wardId ?? this.self.resolvedWard?.id ?? null,
    });
  });
}
