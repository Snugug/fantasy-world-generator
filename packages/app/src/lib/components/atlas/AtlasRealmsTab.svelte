<script lang="ts">
  import { parseCountDraft } from '../../studioHelpers.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  const TECH = [
    { key: 'rail', label: 'Rail', icon: 'train' },
    { key: 'airship', label: 'Airships', icon: 'flight' },
    { key: 'teleportation', label: 'Teleportation Circles', icon: 'blur_circular' },
  ] as const;

  const MAX_POLITIES = 64;
  const MAX_BURGS = 500;

  // Uncommitted typing; committed on Enter/change, invalid drafts revert to the stored value.
  let polityDraft = $state<string | null>(null);
  let burgDraft = $state<string | null>(null);

  function commitPolity() {
    if (polityDraft === null) return;
    const n = parseCountDraft(polityDraft, 1, MAX_POLITIES);
    polityDraft = null;
    if (n !== null) store.setPolityCount(n);
  }

  function commitBurgs() {
    if (burgDraft === null) return;
    const n = parseCountDraft(burgDraft, 1, MAX_BURGS);
    burgDraft = null;
    if (n !== null) store.setSettlementCount(n);
  }

  function toggleAuto(on: boolean) {
    burgDraft = null;
    store.setSettlementCount(
      on
        ? 'auto'
        : Math.min(MAX_BURGS, Math.max(1, store.summary?.settlements.length ?? 80)),
    );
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
    <label for="polity-count-input" class="field-label">Number of states</label>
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
      disabled={store.isGenerating}
      oninput={(e) => (polityDraft = e.currentTarget.value)}
      onkeydown={enterCommits(commitPolity)}
      onchange={commitPolity}
    />
  </div>

  <div class="field-row">
    <span id="burgs-label" class="field-label">Burgs</span>
    <span class="burgs-controls">
      {#if store.settlementCount !== 'auto'}
        <input
          id="settlement-count-input"
          name="settlementCount"
          data-testid="settlement-count-input"
          type="number"
          min="1"
          max={MAX_BURGS}
          step="1"
          aria-labelledby="burgs-label"
          class="field-input count-input tabular"
          value={burgDraft ?? store.settlementCount}
          disabled={store.isGenerating}
          oninput={(e) => (burgDraft = e.currentTarget.value)}
          onkeydown={enterCommits(commitBurgs)}
          onchange={commitBurgs}
        />
      {/if}
      <label class="auto-switch" for="settlement-count-auto">
        <input
          id="settlement-count-auto"
          name="settlementCountAuto"
          data-testid="settlement-count-auto"
          aria-label="Auto burg count"
          type="checkbox"
          role="switch"
          class="switch"
          checked={store.settlementCount === 'auto'}
          disabled={store.isGenerating}
          onchange={(e) => toggleAuto(e.currentTarget.checked)}
        />
        <span>Auto</span>
      </label>
    </span>
  </div>
</div>

<div class="section-group" role="group" aria-label="Transport technology">
  <span class="field-label" aria-hidden="true">Transport technology</span>
  <div class="tech-list">
    {#each TECH as t (t.key)}
      <label class="switch-row" for="transport-tech-{t.key}">
        <span class="tech-label">
          <span class="material-symbols-outlined tech-icon" aria-hidden="true">{t.icon}</span>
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
          disabled={store.isGenerating}
          onchange={(e) => store.setTransportTech(t.key, e.currentTarget.checked)}
        />
      </label>
    {/each}
  </div>
</div>

<p class="hint">Changing these regenerates the map with the current seed.</p>

<style>
  .field-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 28px;
  }

  .count-input {
    width: 72px;
    font-family: var(--font-mono);
  }

  .count-input:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .burgs-controls {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .auto-switch {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .tech-list {
    display: grid;
    gap: 1px;
  }

  .tech-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .tech-icon {
    font-size: 16px;
    color: var(--accent-brass);
  }

  .hint {
    margin: 0;
    font-size: 11px;
    color: var(--text-muted);
    line-height: 1.35;
  }
</style>
