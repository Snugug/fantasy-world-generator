<script lang="ts">
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();
</script>

{#if store.selectedHit}
  {@const hit = store.selectedHit}
  <aside
    data-testid="feature-inspector"
    class="studio-panel studio-scroller inspector-panel"
    aria-labelledby="inspector-heading"
  >
    <header class="inspector-header">
      <h2 id="inspector-heading" class="panel-title">Feature Inspector</h2>
      <button
        type="button"
        class="close-btn"
        aria-label="Close Feature Inspector"
        onclick={() => (store.selectedHit = null)}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </header>

    <div class="cell-telemetry tabular">
      Cell #{hit.cellId} · {hit.biome} · {Math.round(hit.elevationMeters)} m · {hit.tempMeanC.toFixed(1)} °C · {Math.round(hit.precipMm)} mm/yr
    </div>

    {#if hit.polity}
      <div class="polity-card">
        <strong class="polity-name">{hit.polity.name}</strong>
        <span class="polity-regime">({hit.polity.sovereignty} {hit.polity.regime})</span>
      </div>
    {/if}

    {#if hit.settlement}
      {@const s = hit.settlement}
      <div class="settlement-section tabular">
        <h3 class="settlement-name">{s.name}</h3>
        <div class="meta-grid">
          <div>Population: <strong>{s.population.toLocaleString()}</strong></div>
          <div>Administrative Tier: <strong>{s.administrativeTier}</strong></div>
          <div>
            Enclosure: {s.physicalForm.wallTopology}{s.physicalForm.terrainFeatures.length
              ? ` (${s.physicalForm.terrainFeatures.join(', ')})`
              : ''}
          </div>
          <div>
            Prosperity: {(s.economy.prosperity * 100).toFixed(0)}% · Inequality: {(
              s.economy.inequality * 100
            ).toFixed(0)}%
          </div>
        </div>

        <h4 class="section-subtitle">Economy Sectors</h4>
        <div class="sector-tags">
          {#each Object.entries(s.economy.sectors) as [sec, weight] (sec)}
            <span class="sector-chip">
              {sec}: {((weight ?? 0) * 100).toFixed(0)}%
            </span>
          {/each}
        </div>

        <h4 class="section-subtitle">Institutions ({s.institutions.length})</h4>
        <ul class="detail-list">
          {#each s.institutions as inst (inst.id)}
            <li>
              <strong>{inst.kind}</strong> ({inst.scale}, {inst.distribution}{inst.fortified
                ? ', fortified'
                : ''}){inst.tag ? ` — ${inst.tag}` : ''}
            </li>
          {/each}
        </ul>

        <h4 class="section-subtitle">Wards ({s.wards.length})</h4>
        <ul class="detail-list">
          {#each s.wards as w (w.id)}
            <li>
              <strong>{w.name}</strong> — {w.landUse}, {w.wealth}, {w.density} (ring {w.enclosureRank})
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  </aside>
{/if}

<style>
  .inspector-panel {
    position: absolute;
    top: 12px;
    right: 12px;
    width: 344px;
    max-height: calc(100vh - 24px);
    overflow-y: auto;
    padding: 14px 15px;
    font-size: 12.5px;
    line-height: 1.42;
    z-index: 15;
  }

  .inspector-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
  }

  .panel-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 600;
    color: var(--text-primary);
  }

  .close-btn {
    background: transparent;
    color: var(--text-secondary);
    border: 1px solid transparent;
    border-radius: 5px;
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .close-btn:hover {
    color: var(--text-primary);
    background: var(--panel-elevated);
    border-color: var(--border-subtle);
  }

  .cell-telemetry {
    color: var(--text-secondary);
    font-size: 11.5px;
    margin-bottom: 9px;
  }

  .polity-card {
    padding: 7px 9px;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    margin-bottom: 10px;
  }

  .polity-name {
    color: var(--accent-brass);
  }

  .polity-regime {
    color: var(--text-secondary);
    font-size: 12px;
    margin-left: 4px;
  }

  .settlement-section {
    border-top: 1px solid var(--border-subtle);
    padding-top: 10px;
  }

  .settlement-name {
    margin: 0 0 6px;
    font-family: var(--font-display);
    font-size: 16px;
    color: var(--text-primary);
  }

  .meta-grid {
    display: grid;
    gap: 2.5px;
    color: var(--text-secondary);
  }

  .meta-grid strong {
    color: var(--text-primary);
  }

  .section-subtitle {
    margin: 12px 0 5px;
    font-size: 12px;
    font-weight: 600;
    color: var(--accent-brass);
  }

  .sector-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .sector-chip {
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    padding: 2px 7px;
    border-radius: 4px;
    font-size: 11px;
  }

  .detail-list {
    margin: 0;
    padding-left: 16px;
    display: grid;
    gap: 3px;
    color: var(--text-secondary);
  }

  .detail-list strong {
    color: var(--text-primary);
  }
</style>
