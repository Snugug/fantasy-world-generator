<script lang="ts">
  import type { Waterfall } from '@fantasy-maps/core';
  import type { HitTestResult } from '../../renderer/hit-types.js';
  import { buildBreadcrumbs, formatChannelWidth } from '../../inspector/inspector-model.js';
  import { formatElevation, formatSlugLabel } from '../../studioHelpers.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import type { FeatureInspectorView } from '../FeatureInspector.view.svelte.js';
  import InspectorBreadcrumbs from './InspectorBreadcrumbs.svelte';
  import InspectorTerrainFooter from './InspectorTerrainFooter.svelte';

  let {
    view,
    store,
    hit,
    waterfall,
  }: {
    view: FeatureInspectorView;
    store: WorldStudioStore;
    hit: HitTestResult;
    waterfall: Waterfall;
  } = $props();

  const crumbs = $derived(buildBreadcrumbs(view.resolveParents(hit, null)));
</script>

{#if crumbs.length > 0}
  <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} unclaimedFallback={true} />
{/if}

<div class="waterfall-body tabular" data-testid="inspector-waterfall">
  <div class="fact-row">
    <span class="metric-item" title="Vertical drop">
      <span class="material-symbols-outlined metric-icon" aria-hidden="true">elevation</span>
      <span class="visually-hidden">Drop: </span>
      <span>{formatElevation(waterfall.dropMeters, store.distanceUnit)}</span>
    </span>
    {#if waterfall.blocksNavigation}
      <span class="nav-barrier-badge" data-testid="waterfall-nav-barrier">Head of navigation</span>
    {/if}
  </div>
  <dl class="kv-grid">
    <div>
      <dt>Form</dt>
      <dd>{formatSlugLabel(waterfall.kind)}</dd>
    </div>
    {#if hit.river}
      <div>
        <dt>River</dt>
        <dd>{hit.river.name}</dd>
      </div>
    {/if}
    <div>
      <dt>Width</dt>
      <dd>{formatChannelWidth(waterfall.widthMeters, store.distanceUnit)}</dd>
    </div>
  </dl>
</div>

<InspectorTerrainFooter
  biome={hit.biome}
  showBiomeRow={true}
  elevationMeters={hit.elevationMeters}
  tempMeanC={hit.tempMeanC}
  precipMm={hit.precipMm}
  seismicHazard={hit.seismicHazard}
  distanceUnit={store.distanceUnit}
  tempUnit={store.tempUnit}
/>

<style>
  .waterfall-body {
    display: grid;
    gap: var(--inspector-gap);
  }

  .fact-row {
    display: flex;
    flex-wrap: wrap;
    align-items: safe center;
    gap: var(--inspector-gap) var(--space-lg);
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .metric-item {
    display: inline-flex;
    align-items: center;
    gap: var(--inspector-row-gap);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .metric-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .nav-barrier-badge {
    display: inline-flex;
    align-items: center;
    padding-block: 0.25rem;
    padding-inline: 0.5rem;
    border-radius: 4px;
    border: 1px solid var(--border-subtle);
    background: var(--panel-inset);
    color: var(--accent-brass);
    font-size: 0.75rem;
    font-weight: 500;
    line-height: 1.25;
    white-space: nowrap;
  }

  .kv-grid {
    margin: 0;
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: var(--space-lg);
    row-gap: var(--inspector-row-gap);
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
    min-inline-size: 0;
  }
</style>
