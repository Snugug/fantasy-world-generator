<script lang="ts">
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  let { store }: { store: WorldStudioStore } = $props();
</script>

<section style="background: rgba(20, 23, 28, 0.92); border: 1px solid #2e3440; border-radius: 8px; padding: 12px; width: 290px;">
  <h2 style="margin: 0 0 8px; font-size: 14px; letter-spacing: 0.04em; text-transform: uppercase; color: #88c0d0;">World Generator</h2>

  <div style="display: grid; gap: 8px; font-size: 13px;">
    <label style="display: flex; justify-content: space-between; align-items: center;">
      <span>Seed</span>
      <input type="number" bind:value={store.worldSeed} style="width: 110px; background: #1e222a; color: #eceff4; border: 1px solid #434c5e; border-radius: 4px; padding: 3px 6px;" />
    </label>

    <label style="display: flex; justify-content: space-between; align-items: center;">
      <span>Template</span>
      <select bind:value={store.template} style="background: #1e222a; color: #eceff4; border: 1px solid #434c5e; border-radius: 4px; padding: 3px 6px;">
        <option value="continent">Continent</option>
        <option value="archipelago">Archipelago</option>
        <option value="inland-sea">Inland Sea</option>
        <option value="peninsula">Peninsula</option>
        <option value="isthmus">Isthmus</option>
      </select>
    </label>

    <label style="display: flex; justify-content: space-between; align-items: center;">
      <span>Cells ({store.targetCellCount})</span>
      <input type="range" min="2000" max="25000" step="1000" bind:value={store.targetCellCount} />
    </label>

    <div style="display: flex; gap: 6px;">
      <button
        type="button"
        disabled={store.isGenerating}
        onclick={() => store.generate()}
        style="flex: 1; background: #5e81ac; color: white; border: none; border-radius: 4px; padding: 6px 10px; cursor: pointer; font-weight: 600;"
      >
        {store.isGenerating ? 'Generating...' : 'Generate'}
      </button>
      <button
        type="button"
        onclick={() => { store.worldSeed = Math.floor(Math.random() * 999999); store.generate(); }}
        style="background: #3b4252; color: #eceff4; border: none; border-radius: 4px; padding: 6px 10px; cursor: pointer;"
      >
        Random
      </button>
    </div>

    {#if store.summary}
      <div data-testid="world-summary" style="font-size: 12px; color: #a3be8c; padding-top: 4px; border-top: 1px solid #2e3440;">
        {store.summary.polities.length} polities · {store.summary.settlements.length} settlements · {store.summary.riverCount} rivers
        <div style="margin-top: 6px;">
          <button
            type="button"
            data-testid="inspect-first-capital"
            onclick={() => store.inspectFirstCapital()}
            style="width: 100%; background: #2e3440; color: #d8dee9; border: 1px solid #4c566a; border-radius: 4px; padding: 4px 8px; font-size: 12px; cursor: pointer;"
          >
            Jump & Inspect Capital
          </button>
        </div>
      </div>
    {/if}
  </div>
</section>
