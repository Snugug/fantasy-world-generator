<script lang="ts">
  import type { Route } from '@fantasy-maps/core';
  import type { HitTestResult } from '../../renderer/hit-types.js';
  import {
    estimateRailServiceDurationMinutes,
    estimateRouteTravelMinutes,
    formatDistanceKm,
    formatDuration,
    formatRailServiceName,
    routeLengthKm,
  } from '../../inspector/inspector-model.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import InspectorTerrainFooter from './InspectorTerrainFooter.svelte';

  let {
    store,
    hit,
    route,
  }: {
    store: WorldStudioStore;
    hit: HitTestResult;
    route: Route;
  } = $props();

  const settlements = $derived(store.summary?.settlements ?? []);
  const radiusM = $derived(store.summary?.meta.planetRadiusMeters ?? 6_371_000);
  const fromSettlement = $derived(settlements.find((s) => s.id === route.fromSettlementId) ?? null);
  const toSettlement = $derived(settlements.find((s) => s.id === route.toSettlementId) ?? null);
  const stretchKm = $derived(routeLengthKm(route, radiusM));
  const travelMinutes = $derived(
    estimateRouteTravelMinutes(route, store.travelSpeedsKmh, radiusM),
  );
  const railServices = $derived(route.medium === 'rail' ? (hit.railServices ?? []) : []);
  const showTerrainFooter = $derived(
    route.medium !== 'airship' && route.medium !== 'teleportation',
  );
</script>

<div class="route-body tabular" data-testid="inspector-route">
  {#if fromSettlement || toSettlement}
    <ul class="route-track" aria-label="Route endpoints">
      {#if fromSettlement}
        <li class="route-stop">
          <button
            type="button"
            class="stop-btn"
            onclick={() => store.goToSettlement(fromSettlement.id)}
          >
            {fromSettlement.name}
          </button>
        </li>
      {/if}
      {#if toSettlement}
        <li class="route-stop">
          <button
            type="button"
            class="stop-btn"
            onclick={() => store.goToSettlement(toSettlement.id)}
          >
            {toSettlement.name}
          </button>
        </li>
      {/if}
    </ul>
  {/if}

  <div class="route-metrics">
    {#if route.medium === 'teleportation'}
      <span class="metric-item" title="Transit time">
        <span class="material-symbols-outlined metric-icon" aria-hidden="true">schedule</span>
        <span class="visually-hidden">Transit time: </span>
        <span>Instantaneous</span>
      </span>
    {:else}
      <span class="metric-item" title="Distance">
        <span class="material-symbols-outlined metric-icon" aria-hidden="true">straighten</span>
        <span class="visually-hidden">Distance: </span>
        <span>{formatDistanceKm(stretchKm, store.distanceUnit)}</span>
      </span>
      {#if route.medium !== 'rail' && travelMinutes !== null}
        <span class="metric-item" title="Estimated travel time">
          <span class="material-symbols-outlined metric-icon" aria-hidden="true">schedule</span>
          <span class="visually-hidden">Travel time: </span>
          <span>{formatDuration(travelMinutes)}</span>
        </span>
      {/if}
    {/if}
  </div>

  {#if railServices.length > 0}
    <ul class="rail-services" aria-label="Rail services" data-testid="inspector-rail-services">
      {#each railServices as sv (sv.id)}
        {@const durationMin = estimateRailServiceDurationMinutes(sv, store.travelSpeedsKmh.rail)}
        <li class="rail-service-card">
          <div class="service-head">
            <span
              class="service-swatch swatch-{sv.kind === 'goods' ? 'goods' : sv.pattern}"
              style:--service-color={sv.colorHex}
              aria-hidden="true"
            ></span>
            <span class="service-name">{formatRailServiceName(sv)}</span>
            <span class="service-freq">
              {sv.trainsPerDay} / day · {formatDuration(durationMin)}
            </span>
          </div>
          <div class="service-stations">{sv.stationNames.join(' — ')}</div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if showTerrainFooter}
  <InspectorTerrainFooter
    biome={hit.biome}
    showBiomeRow={true}
    isDepth={route.medium === 'sea' && hit.biome === 'ocean'}
    elevationMeters={hit.elevationMeters}
    tempMeanC={hit.tempMeanC}
    precipMm={hit.precipMm}
    seismicHazard={hit.seismicHazard}
    distanceUnit={store.distanceUnit}
    tempUnit={store.tempUnit}
  />
{/if}

<style>
  .route-body {
    display: grid;
    gap: var(--inspector-gap, 0.5rem);
  }

  .route-track {
    list-style: none;
    margin: 0;
    padding: 0 0 0 1rem;
    position: relative;
    display: grid;
    gap: var(--inspector-gap, 0.5rem);
  }

  .route-track::before {
    content: '';
    position: absolute;
    left: 0.25rem;
    top: 0.5rem;
    bottom: 0.5rem;
    width: 0.25rem;
    background: var(--border-subtle);
  }

  .route-stop {
    position: relative;
  }

  .route-stop::before {
    content: '';
    position: absolute;
    left: -1rem;
    top: 50%;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    transform: translateY(-50%);
    background: var(--panel-elevated);
    border: 2px solid var(--accent-brass);
  }

  .stop-btn {
    padding: 0;
    border: 0;
    background: transparent;
    font: inherit;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-primary);
    cursor: pointer;
    text-align: left;
  }

  .stop-btn:hover {
    color: var(--accent-brass-strong);
    text-decoration: underline;
    text-underline-offset: 0.25rem;
  }

  .stop-btn:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
    border-radius: 2px;
  }

  .route-metrics {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .metric-item {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-family: var(--font-mono);
  }

  .metric-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .rail-services {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--inspector-gap, 0.5rem);
  }

  .rail-service-card {
    padding: var(--inspector-gap, 0.5rem);
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 0.25rem;
    display: grid;
    gap: var(--inspector-row-gap, 0.25rem);
  }

  .service-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    font-size: 0.75rem;
  }

  .service-swatch {
    width: 1.5rem;
    height: 0.5rem;
    flex-shrink: 0;
    border-radius: 2px;
    position: relative;
  }

  .service-swatch.swatch-stopping {
    background: var(--service-color);
    box-shadow: inset 0 0 0 1px rgba(250, 250, 245, 0.85);
  }

  .service-swatch.swatch-express {
    height: 0.5rem;
    background: linear-gradient(
      to bottom,
      var(--service-color) 0 32%,
      #fafaf5 32% 68%,
      var(--service-color) 68% 100%
    );
    box-shadow: 0 0 0 1px rgba(250, 250, 245, 0.7);
  }

  .service-swatch.swatch-goods {
    height: 0.5rem;
    background: repeating-linear-gradient(
      to right,
      var(--service-color) 0 0.25rem,
      #2b231c 0.25rem 0.5rem
    );
    border: 1px solid #2b231c;
  }

  .service-name {
    font-weight: 500;
    color: var(--text-primary);
    white-space: nowrap;
  }

  .service-freq {
    margin-left: auto;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .service-stations {
    font-size: 0.75rem;
    color: var(--text-secondary);
    line-height: 1.3;
  }
</style>
