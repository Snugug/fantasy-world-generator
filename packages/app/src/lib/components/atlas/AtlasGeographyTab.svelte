<script lang="ts">
  import {
    MAP_ASPECT_PRESETS,
    MAP_FORMAT_IDS,
    type ClimateBandId,
    type MapFormatId,
  } from '@fantasy-maps/core';
  import { formatMapWidth, formatTemperatureOffsetOption } from '../../studioHelpers.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import TemplatePicker from '../TemplatePicker.svelte';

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
    const stageRatio = 2.75 / 1.75;
    const wPct =
      preset.ratio >= stageRatio ? 100 : Math.max(30, Math.round((preset.ratio / stageRatio) * 100));
    const hPct =
      preset.ratio >= stageRatio ? Math.max(30, Math.round((stageRatio / preset.ratio) * 100)) : 100;

    let badge = '';
    if (fmt === '16:9') badge = store.orientation === 'landscape' ? '16:9' : '9:16';
    else if (fmt === '4:3') badge = store.orientation === 'landscape' ? '4:3' : '3:4';
    else if (fmt === 'a4') badge = 'A4';
    else badge = 'Letter';

    return { preset, wPct, hPct, badge };
  }

  // What the user has typed when not yet a valid non-negative integer; valid integers sync to the
  // store immediately so Regenerate lights up live while typing, without clobbering on empty input.
  let seedDraft = $state<string | null>(null);

  function onSeedInput(raw: string) {
    seedDraft = raw;
    if (raw.trim() === '') return;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) {
      store.worldSeed = Math.trunc(n) >>> 0;
    }
  }

  function commitSeedDraft() {
    if (seedDraft === null) return;
    store.worldSeed = Number(seedDraft);
    seedDraft = null;
    store.commitSeed();
  }

  function onSeedKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitSeedDraft();
    }
  }

  function onRandomizeSeedClick() {
    seedDraft = null;
    store.randomizeSeed();
  }
</script>

<div class="section-group">
  <div class="seed-bar">
    <label for="world-seed-input" class="field-label">Seed</label>
    <div class="seed-input-group">
      <input
        id="world-seed-input"
        name="worldSeed"
        data-testid="seed-input"
        type="number"
        class="field-input seed-input tabular"
        value={seedDraft ?? store.worldSeed}
        oninput={(e) => onSeedInput(e.currentTarget.value)}
        onkeydown={onSeedKeydown}
        onchange={commitSeedDraft}
      />
      <button
        type="button"
        data-testid="randomize-seed"
        class="icon-btn"
        aria-label="Randomize seed"
        title="Randomize seed"
        onclick={onRandomizeSeedClick}
      >
        <span class="material-symbols-outlined" aria-hidden="true">casino</span>
      </button>
    </div>
  </div>

  <TemplatePicker {store} />
</div>

<div class="section-group">
  <div class="dimensions-header">
    <span class="field-label">Dimensions</span>
    <div class="dimensions-meta">
      <span data-testid="map-width-readout" class="metric-readout tabular">
        {formatMapWidth(store.mapWidthKm, store.distanceUnit)}
      </span>
      <button
        type="button"
        data-testid="rotate-map-button"
        class="icon-btn"
        aria-label="Rotate map 90° clockwise"
        title="Rotate map 90° clockwise"
        onclick={() => store.rotateMap()}
      >
        <span class="material-symbols-outlined" aria-hidden="true">rotate_90_degrees_cw</span>
      </button>
      <button
        type="button"
        data-testid="lock-landmass-button"
        class="icon-btn lock-btn"
        class:locked={store.landmassLocked}
        aria-pressed={store.landmassLocked}
        aria-label="Lock landmass on rotation"
        title={store.landmassLocked
          ? 'Landmass locked (rotates current landmass) — click to unlock'
          : 'Lock landmass on rotation (currently regenerates for orientation)'}
        onclick={() => store.toggleLandmassLock()}
      >
        <span class="material-symbols-outlined" aria-hidden="true">
          {store.landmassLocked ? 'lock' : 'lock_open'}
        </span>
      </button>
    </div>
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
        aria-label={meta.preset.label}
        title={meta.preset.label}
        onclick={() => store.setFormatId(fmt)}
      >
        <span class="sheet-stage" aria-hidden="true">
          <span
            class="sheet-outline"
            style:width="{meta.wPct}%"
            style:height="{meta.hPct}%"
          ></span>
        </span>
        <span class="format-badge tabular">{meta.badge}</span>
      </button>
    {/each}
  </div>
</div>

<div class="section-group">
  <div class="climate-row">
    <div class="climate-field">
      <label for="climate-band-select" class="field-label">Latitude</label>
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
</div>

<style>
  .seed-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  .seed-input-group {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }

  .seed-input {
    width: 7rem;
    font-family: var(--font-mono);
  }

  .seed-input:disabled {
    opacity: 0.65;
    cursor: progress;
  }

  .dimensions-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  .dimensions-meta {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }

  .dimensions-meta .metric-readout {
    margin-inline-end: 0.25rem;
  }

  .dimensions-meta .icon-btn {
    min-inline-size: 1.75rem;
    min-block-size: 1.75rem;
    border: 1px solid transparent;
    border-radius: 4px;
    box-sizing: border-box;
    transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease;
  }

  .icon-btn.lock-btn.locked {
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.13);
    color: var(--accent-brass);
  }

  .format-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.5rem;
  }

  .format-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    padding: 0.5rem 0.25rem;
    background: var(--panel-inset);
    color: var(--text-secondary);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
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
    width: 2.75rem;
    height: 1.75rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .sheet-outline {
    display: block;
    border: 1.5px dashed var(--text-muted);
    border-radius: 2px;
    background: rgba(239, 233, 220, 0.05);
    transition: border-color 120ms ease;
  }

  .format-card.active .sheet-outline {
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.18);
  }

  .format-badge {
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1.1;
  }

  .format-card.active .format-badge {
    font-weight: 500;
  }

  .climate-row {
    display: grid;
    grid-template-columns: 3fr 2fr;
    gap: 0.5rem;
  }

  .climate-field {
    min-width: 0;
    display: grid;
    gap: 0.25rem;
  }

  .climate-field .field-select {
    width: 100%;
    cursor: pointer;
  }
</style>
