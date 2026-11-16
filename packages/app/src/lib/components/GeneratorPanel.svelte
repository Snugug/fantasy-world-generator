<script lang="ts">
  import {
    MAP_ASPECT_PRESETS,
    MAP_FORMAT_IDS,
    type ClimateBandId,
    type MapFormatId,
  } from '@fantasy-maps/core';
  import { formatMapWidth, formatTemperatureOffsetOption } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import TemplatePicker from './TemplatePicker.svelte';

  let { store }: { store: WorldStudioStore } = $props();

  const CANONICAL_TEMP_OFFSETS = [-5, 0, 5] as const;

  let tempOffsetChoices = $derived.by(() => {
    const base: number[] = [...CANONICAL_TEMP_OFFSETS];
    if (!base.includes(store.temperatureOffsetC)) {
      base.push(store.temperatureOffsetC);
      base.sort((a, b) => a - b);
    }
    return base;
  });

  function formatCardMeta(fmt: MapFormatId) {
    const preset =
      MAP_ASPECT_PRESETS.find((p) => p.format === fmt && p.orientation === store.orientation) ??
      MAP_ASPECT_PRESETS[0]!;
    const maxW = 36;
    const maxH = 24;
    const scale = Math.min(maxW / preset.ratio, maxH);
    const w = Math.max(12, Math.round(preset.ratio * scale));
    const h = Math.max(12, Math.round(scale));

    let badge = '';
    if (fmt === '16:9') badge = store.orientation === 'landscape' ? '16:9' : '9:16';
    else if (fmt === '4:3') badge = store.orientation === 'landscape' ? '4:3' : '3:4';
    else if (fmt === 'a4') badge = 'A4';
    else badge = 'Letter';

    return { preset, w, h, badge };
  }

  // What the user has typed but not committed (blur/Enter). Kept out of the store so an
  // uncommitted seed is never persisted or used for generation.
  let seedDraft = $state<string | null>(null);

  function commitSeedDraft() {
    if (seedDraft === null) return;
    store.worldSeed = Number(seedDraft);
    seedDraft = null;
    store.commitSeed();
  }

  function onSeedKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !store.seedLocked) {
      e.preventDefault();
      commitSeedDraft();
    }
  }
</script>

{#if store.atlasExpanded}
  <section class="studio-panel generator-panel" aria-labelledby="generator-heading">
    <button
      type="button"
      data-testid="toggle-generator-panel"
      class="disclosure-header"
      aria-expanded="true"
      aria-controls="generator-panel-body"
      title="Collapse World Atlas"
      onclick={() => (store.atlasExpanded = false)}
    >
      <span id="generator-heading" class="panel-title">World Atlas</span>
      <span class="header-right">
        <span class="material-symbols-outlined chevron" aria-hidden="true">chevron_left</span>
      </span>
    </button>

    <div id="generator-panel-body" class="panel-body">
      <div class="seed-cluster">
        <div class="seed-bar">
          <label for="world-seed-input" class="field-label">Seed</label>
          <div class="seed-input-group">
            <input
              id="world-seed-input"
              name="worldSeed"
              data-testid="seed-input"
              type="number"
              class="field-input seed-input tabular"
              disabled={store.seedLocked}
              value={seedDraft ?? store.worldSeed}
              oninput={(e) => (seedDraft = e.currentTarget.value)}
              onkeydown={onSeedKeydown}
              onchange={commitSeedDraft}
            />
            <button
              type="button"
              data-testid="seed-lock-button"
              class="icon-btn"
              class:locked={store.seedLocked}
              aria-pressed={store.seedLocked}
              aria-label={store.seedLocked ? 'Unlock seed' : 'Lock seed'}
              title={store.seedLocked ? 'Unlock seed' : 'Lock seed'}
              onclick={() => store.toggleSeedLock()}
            >
              <span class="material-symbols-outlined" aria-hidden="true">
                {store.seedLocked ? 'lock' : 'lock_open'}
              </span>
            </button>
          </div>
        </div>

        <button
          type="button"
          data-testid="new-map-button"
          class="primary-cta"
          disabled={store.isGenerating}
          onclick={() => store.randomizeAndGenerate()}
        >
          <span class="material-symbols-outlined" aria-hidden="true">casino</span>
          <span>{store.isGenerating ? 'Forging…' : 'New Map'}</span>
        </button>
      </div>

      <TemplatePicker {store} />

      <div class="dimensions-block">
        <div class="dimensions-header">
          <span class="field-label">Dimensions</span>
          <button
            type="button"
            data-testid="rotate-map-button"
            class="rotate-btn"
            disabled={store.isGenerating}
            title="Rotate map 90° clockwise"
            onclick={() => store.rotateMap()}
          >
            <span class="material-symbols-outlined" aria-hidden="true">rotate_90_degrees_cw</span>
            <span>Rotate</span>
          </button>
        </div>

        <div class="format-grid" role="group" aria-label="Sheet Format">
          {#each MAP_FORMAT_IDS as fmt (fmt)}
            {@const meta = formatCardMeta(fmt)}
            {@const active = store.formatId === fmt}
            <button
              type="button"
              data-testid="format-card-{fmt}"
              class="format-card"
              class:active
              aria-pressed={active}
              title="{meta.preset.label} ({meta.preset.sizeLabel})"
              onclick={() => store.setFormatId(fmt)}
            >
              <span class="sheet-stage" aria-hidden="true">
                <span
                  class="sheet-outline"
                  style:width="{meta.w}px"
                  style:height="{meta.h}px"
                ></span>
              </span>
              <span class="format-badge tabular">{meta.badge}</span>
              <span class="format-sub tabular">{meta.preset.sizeLabel.replaceAll(' × ', '×')}</span>
            </button>
          {/each}
        </div>
      </div>

      <div class="slider-group">
        <div class="slider-header">
          <label for="map-width-slider" class="field-label">Map Width</label>
          <span data-testid="map-width-readout" class="metric-readout tabular">
            {formatMapWidth(store.mapWidthKm, store.distanceUnit)}
          </span>
        </div>
        <input
          id="map-width-slider"
          name="mapWidthKm"
          data-testid="map-width-slider"
          type="range"
          min="500"
          max="12000"
          step="100"
          class="studio-range"
          bind:value={store.mapWidthKm}
          onchange={() => store.setMapWidthKm(store.mapWidthKm)}
        />
      </div>

      <div class="climate-row">
        <div class="climate-field">
          <label for="climate-band-select" class="field-label">Latitude Band</label>
          <select
            id="climate-band-select"
            name="climateBand"
            data-testid="climate-band-select"
            class="field-select"
            value={store.climateBand}
            onchange={(e) =>
              store.setClimateBand((e.currentTarget as HTMLSelectElement).value as ClimateBandId)}
          >
            {#each store.climatePresets as band (band.id)}
              <option value={band.id}>{band.label}</option>
            {/each}
          </select>
        </div>

        <div class="climate-field">
          <label for="temp-offset-select" class="field-label">Regime</label>
          <select
            id="temp-offset-select"
            name="temperatureOffsetC"
            data-testid="temp-offset-select"
            class="field-select tabular"
            value={String(store.temperatureOffsetC)}
            onchange={(e) =>
              store.setTemperatureOffsetC(Number((e.currentTarget as HTMLSelectElement).value))}
          >
            {#each tempOffsetChoices as offset (offset)}
              <option value={String(offset)}>
                {formatTemperatureOffsetOption(offset, store.tempUnit)}
              </option>
            {/each}
          </select>
        </div>
      </div>

      <!-- The loading overlay shows the error while it is up; one alert at a time. -->
      {#if store.errorMessage && !store.progress?.error}
        <div class="error-banner" role="alert">{store.errorMessage}</div>
      {/if}

      {#if store.summary}
        <div
          data-testid="world-summary"
          data-seed={store.summary.meta.worldSeed}
          data-template={store.summary.meta.params.template}
          data-aspect={store.summary.meta.params.aspectPreset ?? store.aspectPreset}
          data-rotation={store.summary.meta.params.rotationQuarterTurns ?? store.rotationQuarterTurns}
          data-climate={store.summary.meta.params.climateBand ?? store.climateBand}
          data-width-km={store.summary.meta.params.mapWidthKm ?? store.mapWidthKm}
          data-cells={store.summary.meta.params.targetCellCount}
          data-bounds="{store.summary.meta.bounds.minLon},{store.summary.meta.bounds.minLat},{store.summary.meta.bounds.maxLon},{store.summary.meta.bounds.maxLat}"
          class="summary-footer tabular"
        >
          {store.summary.polities.length} realms · {store.summary.settlements.length} settlements · {store.summary.riverCount} rivers
        </div>
      {/if}
    </div>
  </section>
{:else}
  <button
    type="button"
    data-testid="toggle-generator-panel"
    class="studio-panel atlas-collapsed-btn"
    aria-expanded="false"
    aria-label="Open World Atlas"
    title="Open World Atlas"
    onclick={() => (store.atlasExpanded = true)}
  >
    <span class="material-symbols-outlined" aria-hidden="true">explore</span>
  </button>
  {#if store.summary}
    <div
      hidden
      data-testid="world-summary"
      data-seed={store.summary.meta.worldSeed}
      data-template={store.summary.meta.params.template}
      data-aspect={store.summary.meta.params.aspectPreset ?? store.aspectPreset}
      data-rotation={store.summary.meta.params.rotationQuarterTurns ?? store.rotationQuarterTurns}
      data-climate={store.summary.meta.params.climateBand ?? store.climateBand}
      data-width-km={store.summary.meta.params.mapWidthKm ?? store.mapWidthKm}
      data-cells={store.summary.meta.params.targetCellCount}
      data-bounds="{store.summary.meta.bounds.minLon},{store.summary.meta.bounds.minLat},{store.summary.meta.bounds.maxLon},{store.summary.meta.bounds.maxLat}"
    >
      {store.summary.polities.length} realms · {store.summary.settlements.length} settlements · {store.summary.riverCount} rivers
    </div>
  {/if}
{/if}

<style>
  .generator-panel {
    width: 312px;
    padding: 10px 12px;
    display: grid;
    gap: 9px;
  }

  .atlas-collapsed-btn {
    width: 38px;
    height: 38px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-primary);
    cursor: pointer;
    transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
  }

  .atlas-collapsed-btn:hover {
    border-color: var(--accent-brass);
    color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .atlas-collapsed-btn .material-symbols-outlined {
    font-size: 20px;
  }

  .disclosure-header {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    background: transparent;
    border: none;
    padding: 2px 0;
    cursor: pointer;
    text-align: left;
  }

  .panel-title {
    font-family: var(--font-display);
    font-size: 15.5px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--text-primary);
  }

  .header-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .chevron {
    color: var(--text-secondary);
    font-size: 18px;
  }

  .panel-body {
    display: grid;
    gap: 9px;
    font-size: 12px;
  }

  .seed-cluster {
    display: grid;
    gap: 6px;
  }

  .seed-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }

  .field-label {
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
  }

  .seed-input-group {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .field-input,
  .field-select {
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    padding: 4px 7px;
    font-size: 12px;
  }

  .seed-input {
    width: 112px;
    font-family: var(--font-mono);
    font-size: 12px;
  }

  .seed-input:disabled {
    opacity: 0.68;
    cursor: not-allowed;
    background: rgba(17, 22, 30, 0.55);
  }

  .icon-btn {
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--panel-elevated);
    color: var(--text-secondary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    cursor: pointer;
    transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
  }

  .icon-btn:hover {
    border-color: var(--accent-brass);
    color: var(--text-primary);
  }

  .icon-btn.locked {
    color: var(--accent-brass);
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
  }

  .primary-cta {
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
    border: 1px solid var(--accent-brass-strong);
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 12.5px;
    font-weight: 650;
    cursor: pointer;
    transition: background-color 120ms ease;
  }

  .primary-cta:hover:not(:disabled) {
    background: var(--accent-brass-strong);
  }

  .primary-cta:disabled {
    opacity: 0.65;
    cursor: progress;
  }

  .dimensions-block {
    display: grid;
    gap: 6px;
    border-top: 1px solid var(--border-subtle);
    padding-top: 8px;
  }

  .dimensions-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }

  .rotate-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--panel-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 3px 9px;
    font-size: 11.5px;
    font-weight: 580;
    cursor: pointer;
    transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
  }

  .rotate-btn .material-symbols-outlined {
    font-size: 15px;
    color: var(--accent-brass);
  }

  .rotate-btn:hover:not(:disabled) {
    border-color: var(--accent-brass);
    background: #232b39;
  }

  .rotate-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .format-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 5px;
  }

  .format-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    padding: 5px 3px 4px;
    background: var(--panel-inset);
    color: var(--text-secondary);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    cursor: pointer;
    transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
  }

  .format-card:hover {
    border-color: var(--border-strong);
    color: var(--text-primary);
    background: var(--panel-elevated);
  }

  .format-card.active {
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.13);
    color: var(--text-primary);
  }

  .sheet-stage {
    width: 40px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .sheet-outline {
    display: block;
    border: 1.5px dashed var(--text-muted);
    border-radius: 2px;
    background: rgba(239, 233, 220, 0.05);
    transition: width 140ms ease, height 140ms ease, border-color 120ms ease;
  }

  .format-card.active .sheet-outline {
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.18);
  }

  .format-badge {
    font-size: 11px;
    font-weight: 650;
    line-height: 1.1;
  }

  .format-sub {
    font-size: 9.5px;
    color: var(--text-muted);
    line-height: 1.1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }

  .slider-group {
    display: grid;
    gap: 2px;
    border-top: 1px solid var(--border-subtle);
    padding-top: 8px;
  }

  .slider-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }

  .metric-readout {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--accent-brass);
    font-weight: 600;
  }

  .climate-row {
    display: grid;
    grid-template-columns: 1.25fr 1fr;
    gap: 6px;
  }

  .climate-field {
    display: grid;
    gap: 3px;
  }

  .climate-field .field-select {
    width: 100%;
    cursor: pointer;
  }

  .error-banner {
    background: var(--danger-bg);
    border: 1px solid var(--danger-border);
    color: var(--danger-text);
    border-radius: 6px;
    padding: 5px 8px;
    font-size: 11.5px;
  }

  .summary-footer {
    border-top: 1px solid var(--border-subtle);
    padding-top: 7px;
    font-size: 11.5px;
    color: var(--accent-sage);
  }
</style>
