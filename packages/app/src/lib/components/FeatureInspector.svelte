<script lang="ts">
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  let { store }: { store: WorldStudioStore } = $props();
</script>

{#if store.selectedHit}
  {@const hit = store.selectedHit}
  <aside
    data-testid="feature-inspector"
    style="position: absolute; top: 12px; right: 12px; width: 340px; max-height: calc(100vh - 24px); overflow-y: auto; background: rgba(20, 23, 28, 0.94); border: 1px solid #2e3440; border-radius: 8px; padding: 14px; font-size: 12.5px;"
  >
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
      <strong style="font-size: 14px; color: #88c0d0;">Inspector</strong>
      <button type="button" onclick={() => (store.selectedHit = null)} style="background: transparent; color: #d8dee9; border: none; cursor: pointer;">✕</button>
    </div>

    <div style="color: #d8dee9; margin-bottom: 8px;">
      Cell #{hit.cellId} · {hit.biome} · {Math.round(hit.elevationMeters)}m · {hit.tempMeanC.toFixed(1)}°C · {Math.round(hit.precipMm)}mm/yr
    </div>

    {#if hit.polity}
      <div style="padding: 6px 8px; background: #1e222a; border-radius: 4px; margin-bottom: 8px;">
        <strong>{hit.polity.name}</strong> ({hit.polity.sovereignty} {hit.polity.regime})
      </div>
    {/if}

    {#if hit.settlement}
      {@const s = hit.settlement}
      <div style="border-top: 1px solid #2e3440; padding-top: 8px;">
        <h3 style="margin: 0 0 4px; font-size: 15px; color: #eceff4;">{s.name}</h3>
        <div>Population: <strong>{s.population.toLocaleString()}</strong></div>
        <div>Administrative Tier: {s.administrativeTier}</div>
        <div>Enclosure: {s.physicalForm.wallTopology} {s.physicalForm.terrainFeatures.length ? `(${s.physicalForm.terrainFeatures.join(', ')})` : ''}</div>
        <div>Prosperity: {(s.economy.prosperity * 100).toFixed(0)}% · Inequality: {(s.economy.inequality * 100).toFixed(0)}%</div>

        <h4 style="margin: 10px 0 4px; color: #81a1c1;">Economy Sectors</h4>
        <div style="display: flex; flex-wrap: wrap; gap: 4px;">
          {#each Object.entries(s.economy.sectors) as [sec, weight]}
            <span style="background: #2e3440; padding: 2px 6px; border-radius: 3px; font-size: 11px;">
              {sec}: {((weight ?? 0) * 100).toFixed(0)}%
            </span>
          {/each}
        </div>

        <h4 style="margin: 10px 0 4px; color: #81a1c1;">Institutions ({s.institutions.length})</h4>
        <ul style="margin: 0; padding-left: 16px; display: grid; gap: 2px;">
          {#each s.institutions as inst}
            <li>
              <strong>{inst.kind}</strong> ({inst.scale}, {inst.distribution}{inst.fortified ? ', fortified' : ''}){inst.tag ? ` — ${inst.tag}` : ''}
            </li>
          {/each}
        </ul>

        <h4 style="margin: 10px 0 4px; color: #81a1c1;">Wards ({s.wards.length})</h4>
        <ul style="margin: 0; padding-left: 16px; display: grid; gap: 2px;">
          {#each s.wards as w}
            <li>
              <strong>{w.name}</strong> — {w.landUse}, {w.wealth}, {w.density} (ring {w.enclosureRank})
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  </aside>
{/if}
