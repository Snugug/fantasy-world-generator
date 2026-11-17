<script lang="ts">
  import {
    formatSpeedUnit,
    kmhToDisplay,
    parseSpeedDraft,
    TRAVEL_MODE_LABELS,
    TRAVEL_MODES,
    type TravelMode,
  } from '../../studioHelpers.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  // Uncommitted typing per mode; committed on Enter/change, invalid input reverts.
  let drafts = $state<Partial<Record<TravelMode, string>>>({});

  function commitSpeed(mode: TravelMode) {
    const raw = drafts[mode];
    delete drafts[mode];
    if (raw === undefined) return;
    const kmh = parseSpeedDraft(raw, store.distanceUnit);
    if (kmh === null) return; // invalid or out of range → revert
    store.setTravelSpeedKmh(mode, kmh);
  }
</script>

<div class="section-group">
  <span class="field-label">Measurement units</span>
  <div class="units-row">
    <div class="segmented distance-seg" role="group" aria-label="Distance Units">
      <button
        type="button"
        data-testid="distance-unit-metric"
        class="seg-btn"
        class:active={store.distanceUnit === 'metric'}
        aria-pressed={store.distanceUnit === 'metric'}
        onclick={() => store.setDistanceUnit('metric')}
      >
        Metric (km, m)
      </button>
      <button
        type="button"
        data-testid="distance-unit-imperial"
        class="seg-btn"
        class:active={store.distanceUnit === 'imperial'}
        aria-pressed={store.distanceUnit === 'imperial'}
        onclick={() => store.setDistanceUnit('imperial')}
      >
        Imperial (mi, ft)
      </button>
    </div>

    <div class="segmented temp-seg" role="group" aria-label="Temperature Units">
      <button
        type="button"
        data-testid="temp-unit-celsius"
        class="seg-btn"
        class:active={store.tempUnit === 'celsius'}
        aria-pressed={store.tempUnit === 'celsius'}
        onclick={() => store.setTempUnit('celsius')}
      >
        °C
      </button>
      <button
        type="button"
        data-testid="temp-unit-fahrenheit"
        class="seg-btn"
        class:active={store.tempUnit === 'fahrenheit'}
        aria-pressed={store.tempUnit === 'fahrenheit'}
        onclick={() => store.setTempUnit('fahrenheit')}
      >
        °F
      </button>
    </div>
  </div>
</div>

<div class="section-group" role="group" aria-labelledby="travel-speeds-heading">
  <div class="section-header">
    <span id="travel-speeds-heading" class="field-label">Travel speeds</span>
    <button
      type="button"
      class="text-btn"
      data-testid="travel-speed-reset"
      onclick={() => {
        drafts = {};
        store.resetTravelSpeeds();
      }}
    >
      Reset to defaults
    </button>
  </div>
  <div class="speed-grid">
    {#each TRAVEL_MODES as mode (mode)}
      <label for="travel-speed-{mode}" class="speed-label">{TRAVEL_MODE_LABELS[mode]}</label>
      <span class="speed-input-group">
        <input
          id="travel-speed-{mode}"
          name="travelSpeed-{mode}"
          data-testid="travel-speed-{mode}"
          type="number"
          min="0.1"
          step="0.1"
          class="field-input speed-input tabular"
          value={drafts[mode] ?? kmhToDisplay(store.travelSpeedsKmh[mode], store.distanceUnit)}
          oninput={(e) => (drafts[mode] = e.currentTarget.value)}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitSpeed(mode);
            }
          }}
          onchange={() => commitSpeed(mode)}
        />
        <span class="speed-unit">{formatSpeedUnit(store.distanceUnit)}</span>
      </span>
    {/each}
  </div>
</div>

<style>
  .units-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5px;
  }

  .distance-seg {
    flex: 1;
  }

  .distance-seg .seg-btn {
    flex: 1;
  }

  .section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .text-btn {
    background: transparent;
    border: none;
    padding: 2px 4px;
    border-radius: 4px;
    color: var(--accent-brass);
    font-size: 11px;
    font-weight: 560;
    cursor: pointer;
  }

  .text-btn:hover {
    color: var(--accent-brass-strong);
    text-decoration: underline;
  }

  .speed-grid {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 4px 8px;
    align-items: center;
  }

  .speed-label {
    font-size: 12px;
    color: var(--text-primary);
  }

  .speed-input-group {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .speed-input {
    width: 72px;
    padding: 3px 6px;
    font-family: var(--font-mono);
    text-align: right;
  }

  .speed-unit {
    width: 30px;
    font-size: 11px;
    color: var(--text-muted);
  }
</style>
