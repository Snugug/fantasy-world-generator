<script lang="ts">
  import type { SettlementCountParam, WorldTone } from '@fantasy-maps/core';
  import { parseCountDraft } from '../../studioHelpers.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import AirshipIcon from '../AirshipIcon.svelte';

  let { store }: { store: WorldStudioStore } = $props();

  const WORLD_TONE_OPTIONS: readonly { id: WorldTone; label: string }[] = [
    { id: 'high-fantasy', label: 'High Fantasy' },
    { id: 'low-fantasy', label: 'Low Fantasy' },
    { id: 'historical', label: 'Historical' },
  ];

  const TECH = [
    { key: 'rail', label: 'Rail', icon: 'train' },
    { key: 'airship', label: 'Airships', icon: null },
    { key: 'teleportation', label: 'Teleportation', icon: 'blur_circular' },
  ] as const;

  const MAX_POLITIES = 64;
  const AUTO_BURGS_SLIDER_MAX = 1000;

  // Uncommitted typing; committed on Enter/change, invalid drafts revert to the stored value.
  let polityDraft = $state<string | null>(null);
  let burgSliderDraft = $state<number | null>(null);

  const committedBurgSlider = $derived(
    store.settlementCount === 'auto'
      ? AUTO_BURGS_SLIDER_MAX
      : Math.min(AUTO_BURGS_SLIDER_MAX - 1, Math.max(1, store.settlementCount)),
  );
  const activeBurgSlider = $derived(burgSliderDraft ?? committedBurgSlider);
  const burgReadout = $derived(
    activeBurgSlider >= AUTO_BURGS_SLIDER_MAX ? 'Auto' : String(activeBurgSlider),
  );

  function commitPolity() {
    if (polityDraft === null) return;
    const n = parseCountDraft(polityDraft, 1, MAX_POLITIES);
    polityDraft = null;
    if (n !== null) store.setPolityCount(n);
  }

  function commitBurgSlider(rawVal: number) {
    burgSliderDraft = null;
    const next: SettlementCountParam =
      rawVal >= AUTO_BURGS_SLIDER_MAX ? 'auto' : Math.max(1, Math.round(rawVal));
    store.setSettlementCount(next);
  }

  const enterCommits = (commit: () => void) => (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    }
  };
</script>

<div class="section-group">
  <div class="field-row">
    <label for="world-tone-select" class="field-label">Tone</label>
    <select
      id="world-tone-select"
      name="worldTone"
      data-testid="world-tone-select"
      class="field-select tone-select"
      value={store.worldTone}
      disabled={store.worldBusy}
      onchange={(e) => store.setWorldTone(e.currentTarget.value as WorldTone)}
    >
      {#each WORLD_TONE_OPTIONS as opt (opt.id)}
        <option value={opt.id}>{opt.label}</option>
      {/each}
    </select>
  </div>

  <div class="field-row">
    <label for="polity-count-input" class="field-label">States</label>
    <input
      id="polity-count-input"
      name="polityCount"
      data-testid="polity-count-input"
      type="number"
      min="1"
      max={MAX_POLITIES}
      step="1"
      class="field-input count-input tabular"
      value={polityDraft ?? store.polityCount}
      disabled={store.worldBusy}
      oninput={(e) => (polityDraft = e.currentTarget.value)}
      onkeydown={enterCommits(commitPolity)}
      onchange={commitPolity}
    />
  </div>

  <div class="slider-group">
    <div class="slider-header">
      <label for="settlement-count-input" class="field-label">Burgs</label>
      <span data-testid="settlement-count-readout" class="metric-readout tabular">
        {burgReadout}
      </span>
    </div>
    <input
      id="settlement-count-input"
      name="settlementCount"
      data-testid="settlement-count-input"
      type="range"
      min="1"
      max={AUTO_BURGS_SLIDER_MAX}
      step="1"
      aria-valuetext={burgReadout}
      class="studio-range"
      disabled={store.worldBusy}
      value={activeBurgSlider}
      oninput={(e) => (burgSliderDraft = Number(e.currentTarget.value))}
      onchange={(e) => commitBurgSlider(Number(e.currentTarget.value))}
    />
  </div>
</div>

<div class="section-group" role="group" aria-label="Transport">
  <span class="field-label" aria-hidden="true">Transport</span>
  <div class="tech-list">
    {#each TECH as t (t.key)}
      <label class="switch-row" for="transport-tech-{t.key}">
        <span class="tech-label">
          {#if t.icon === null}
            <AirshipIcon class="tech-icon" />
          {:else}
            <span class="material-symbols-outlined tech-icon" aria-hidden="true">{t.icon}</span>
          {/if}
          {t.label}
        </span>
        <input
          id="transport-tech-{t.key}"
          name="transportTech-{t.key}"
          data-testid="transport-tech-{t.key}"
          type="checkbox"
          role="switch"
          class="switch"
          checked={store.transportTech[t.key]}
          disabled={store.worldBusy}
          onchange={(e) => store.setTransportTech(t.key, e.currentTarget.checked)}
        />
      </label>
    {/each}
  </div>
</div>

<style>
  .field-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .count-input {
    width: 4.5rem;
    font-family: var(--font-mono);
  }

  .tone-select {
    width: auto;
    min-width: 8.25rem;
  }

  .tone-select:disabled,
  .count-input:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .slider-group {
    display: grid;
    gap: 0.25rem;
  }

  .slider-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.5rem;
  }

  .tech-list {
    display: grid;
    gap: 0.25rem;
  }

  .tech-label {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  .tech-icon,
  .tech-label :global(.airship-icon) {
    color: var(--accent-brass);
  }
</style>
