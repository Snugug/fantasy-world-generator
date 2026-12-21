<script lang="ts">
  import type { Religion, Settlement } from '@fantasy-maps/core';
  import type { HitTestResult } from '../../renderer/hit-types.js';
  import {
    buildBreadcrumbs,
    formatChannelWidth,
    formatDistanceKm,
    resolvePeriUrbanProduces,
  } from '../../inspector/inspector-model.js';
  import type { MapA11yFeature } from '../../map-a11y/model.js';
  import { formatElevation, formatSlugLabel } from '../../studioHelpers.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import type { FeatureInspectorView } from '../FeatureInspector.view.svelte.js';
  import InspectorBreadcrumbs from './InspectorBreadcrumbs.svelte';
  import InspectorTerrainFooter from './InspectorTerrainFooter.svelte';

  let {
    view,
    store,
    hit: shownHit,
    feature = null,
  }: {
    view: FeatureInspectorView;
    store: WorldStudioStore;
    hit: HitTestResult | null;
    feature?: MapA11yFeature | null;
  } = $props();
</script>

{#snippet sacredReligionsBlock(rels: Religion[])}
  {#if rels.length > 0}
    <div class="street-religion-section" data-testid="inspector-natural-sacred">
      {#each rels as rel (rel.id)}
        <div class="street-religion-row">
          <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
          <span class="faith-dot" style:background={rel.colorHex} aria-hidden="true"></span>
          <span class="faith-name">{rel.name}</span>
          <span class="holy-role">Sacred Site</span>
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

{#if view.subject.kind === 'volcano' && view.inspectedVolcano}
  {@const v = view.inspectedVolcano}
  {@const isActive = v.activity === 'active'}
  {@const crumbs = shownHit ? buildBreadcrumbs(view.resolveParents(shownHit, null)) : []}
  {@const act = isActive ? 'Active' : 'Dormant'}
  {@const sacredRels = view.resolveSacredReligions(store.summary?.volcanoSacredReligionIds?.[v.id])}
  {#if shownHit}
    <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} unclaimedFallback={true} />
  {/if}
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
    {@render sacredReligionsBlock(sacredRels)}
  </div>
  {#if shownHit}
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
  {/if}
{:else if view.subject.kind === 'natural-landmark' && view.inspectedNaturalLandmark}
  {@const nl = view.inspectedNaturalLandmark}
  {@const sacredRels = view.resolveSacredReligions(nl.sacredReligionIds, nl.sacredReligionId)}
  {@const crumbs = shownHit ? buildBreadcrumbs(view.resolveParents(shownHit, null)) : []}
  {#if shownHit}
    <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} unclaimedFallback={true} />
  {/if}
  {#if nl.elevationMeters != null || nl.areaKm2 != null || sacredRels.length > 0}
    <div class="volcano-body tabular" data-testid="inspector-natural-landmark">
      {#if nl.elevationMeters != null || nl.areaKm2 != null}
        <div class="fact-row">
          {#if nl.elevationMeters != null}
            <span class="metric-item" title="Summit elevation">
              <span class="material-symbols-outlined metric-icon" aria-hidden="true">elevation</span>
              <span class="visually-hidden">Summit: </span>
              <span>{formatElevation(nl.elevationMeters, store.distanceUnit)}</span>
            </span>
          {/if}
          {#if nl.areaKm2 != null}
            {@const areaVal = Math.round(nl.areaKm2 * (store.distanceUnit === 'imperial' ? 0.386102 : 1))}
            <span class="metric-item" title="Area" data-testid="inspector-natural-area">
              <span class="material-symbols-outlined metric-icon" aria-hidden="true">grid_view</span>
              <span class="visually-hidden">Area: </span>
              <span>~{areaVal.toLocaleString('en-US')} {store.distanceUnit === 'imperial' ? 'sq mi' : 'km²'}</span>
            </span>
          {/if}
        </div>
      {/if}
      {@render sacredReligionsBlock(sacredRels)}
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
{:else if view.subject.kind === 'water'}
  {@const nl = view.inspectedNaturalLandmark}
  {@const sacredRels = view.resolveSacredReligions(nl?.sacredReligionIds, nl?.sacredReligionId)}
  {#if shownHit && (shownHit.biome === 'lake' || nl?.kind === 'lake')}
    {@const crumbs = buildBreadcrumbs(view.resolveParents(shownHit, null))}
    {#if crumbs.length > 0}
      <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} unclaimedFallback={false} />
    {/if}
  {/if}
  {#if nl?.areaKm2 != null || sacredRels.length > 0}
    <div class="volcano-body tabular" data-testid="inspector-natural-area">
      {#if nl?.areaKm2 != null}
        {@const lakeAreaVal = Math.round(
          nl.areaKm2 * (store.distanceUnit === 'imperial' ? 0.386102 : 1),
        )}
        <div class="fact-row">
          <span class="metric-item" title="Area">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">grid_view</span>
            <span class="visually-hidden">Area: </span>
            <span>~{lakeAreaVal.toLocaleString('en-US')} {store.distanceUnit === 'imperial' ? 'sq mi' : 'km²'}</span>
          </span>
        </div>
      {/if}
      {@render sacredReligionsBlock(sacredRels)}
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
{:else if shownHit && view.subject.kind === 'rural-site'}
  {@const rs = feature?.kind === 'rural-site'
    ? ((store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ?? shownHit.ruralSite)
    : shownHit.ruralSite}
  {@const crumbs = buildBreadcrumbs(view.resolveParents(shownHit, null))}
  {#if crumbs.length > 0}
    <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} />
  {/if}
  {#if rs}
    <div class="rural-site-card" data-testid="inspector-rural-site">
      {#if shownHit.building}
        <div class="fact-row">
          <span class="metric-item" title="Structure">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">home</span>
            <span>{view.buildingKindLabel(shownHit.building.kind)}</span>
          </span>
        </div>
      {/if}
      <dl class="fact-list">
        {#if shownHit.periUrbanLabel}
          <div>
            <dt>Parcel</dt>
            <dd>{shownHit.periUrbanLabel}</dd>
          </div>
        {/if}
        <div>
          <dt>Produces</dt>
          <dd>{rs.specialty}</dd>
        </div>
      </dl>
    </div>
  {/if}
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
{:else if shownHit && view.subject.kind === 'peri-urban'}
  {@const crumbs = buildBreadcrumbs(view.resolveParents(shownHit, shownHit.settlement ?? null))}
  {@const periUrbanProduces = resolvePeriUrbanProduces(shownHit)}
  {#if crumbs.length > 0}
    <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} />
  {/if}
  {#if periUrbanProduces}
    <div class="rural-site-card">
      <dl class="fact-list">
        <div>
          <dt>Produces</dt>
          <dd>{periUrbanProduces}</dd>
        </div>
      </dl>
    </div>
  {/if}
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
{:else if shownHit && view.subject.kind === 'river' && shownHit.river}
  {@const meta = shownHit.riverMeta}
  {@const riverSettlements = (meta?.settlementIds ?? [])
    .map((id) => (store.summary?.settlements ?? []).find((st) => st.id === id))
    .filter((st): st is Settlement => Boolean(st))}
  {#if meta || riverSettlements.length > 0}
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
            <dd>{view.formatRiverMouth(meta)}</dd>
          </div>
          <div>
            <dt>Tributaries</dt>
            <dd>{meta.tributaryCount}</dd>
          </div>
          {#if (meta.channelCount ?? 0) > 0}
            <div>
              <dt>Channels</dt>
              <dd>{(meta.channelCount ?? 0) + 1}</dd>
            </div>
          {/if}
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
  {/if}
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
{:else if shownHit && view.subject.kind === 'open-ground'}
  {@const crumbs = buildBreadcrumbs(view.resolveParents(shownHit, null))}
  <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} unclaimedFallback={true} />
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
{/if}

<style>
  @import './NaturalAndRuralInspectorBody.css';
</style>
