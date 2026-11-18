<script lang="ts">
  import { uiPanelsSlice } from '../persistence/slices/index.js';
  import { BIOME_GUIDE_ENTRIES } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  let open = $state(false);
  let popoverEl: HTMLDivElement | undefined = $state();

  // Restore a saved-open guide once loading is over: popovers sit in the top layer,
  // above the loading backdrop.
  let restorePending = uiPanelsSlice.value.biomeGuideOpen;
  $effect(() => {
    if (!restorePending || store.progress !== null || !popoverEl) return;
    restorePending = false;
    if (!popoverEl.matches(':popover-open')) popoverEl.showPopover();
  });

  function onPopoverToggle(e: Event) {
    open = (e as ToggleEvent).newState === 'open';
    if (uiPanelsSlice.value.biomeGuideOpen !== open) {
      uiPanelsSlice.update((p) => {
        p.biomeGuideOpen = open;
      });
    }
  }

  function closePopover() {
    popoverEl?.hidePopover();
  }
</script>

<button
  type="button"
  data-testid="biome-info-button"
  class="studio-panel info-fab"
  class:active={open}
  popovertarget="biome-info-popover"
  aria-expanded={open}
  aria-controls="biome-info-popover"
  aria-label="Biome Guide"
  title="Biome Guide"
>
  <span class="material-symbols-outlined" aria-hidden="true">info</span>
</button>

<div
  bind:this={popoverEl}
  id="biome-info-popover"
  data-testid="biome-info-popover"
  popover="auto"
  role="region"
  aria-labelledby="biome-guide-heading"
  class="studio-panel studio-scroller biome-popover"
  ontoggle={onPopoverToggle}
>
  <header class="popover-header">
    <h2 id="biome-guide-heading" class="popover-title">Biome Guide</h2>
    <button
      type="button"
      data-testid="close-biome-info"
      class="close-btn"
      aria-label="Close Biome Guide"
      onclick={closePopover}
    >
      <span class="material-symbols-outlined" aria-hidden="true">close</span>
    </button>
  </header>

  <dl class="biome-list">
    {#each BIOME_GUIDE_ENTRIES as biome (biome.id)}
      <div class="biome-item" data-testid="biome-guide-item-{biome.id}">
        <dt class="biome-term">
          <span
            class="biome-swatch"
            style:background-color={biome.swatchHex}
            aria-hidden="true"
          ></span>
          <span class="biome-name">{biome.label}</span>
        </dt>
        <dd class="biome-desc">{biome.description}</dd>
      </div>
    {/each}
  </dl>
</div>

<style>
  .info-fab {
    anchor-name: --biome-info-anchor;
    pointer-events: auto;
    width: 2.5rem;
    height: 2.5rem;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-primary);
    cursor: pointer;
    transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
  }

  .info-fab:hover,
  .info-fab.active {
    border-color: var(--accent-brass);
    color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .biome-popover {
    pointer-events: auto;
    position: fixed;
    inset: auto;
    margin: 0.5rem 0 0 0;
    position-anchor: --biome-info-anchor;
    position-area: block-end span-inline-start;
    position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    width: 24rem;
    max-width: calc(100% - 1.5rem);
    max-height: min(35rem, calc(100% - 7.25rem));
    padding: 0.75rem 1rem;
    border: 1px solid var(--border-strong);
    border-radius: 0.5rem;
    overflow-y: auto;
    color: var(--text-primary);
  }

  .biome-popover:popover-open {
    display: grid;
    gap: 0.75rem;
  }

  .popover-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding-bottom: 0.5rem;
    border-bottom: 1px solid var(--border-subtle);
  }

  .popover-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.25rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .close-btn {
    width: 1.75rem;
    height: 1.75rem;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: 4px;
    color: var(--text-secondary);
    cursor: pointer;
    transition: color 120ms ease;
  }

  .close-btn:hover {
    color: var(--accent-brass);
  }

  .close-btn:focus-visible {
    outline: 2px solid var(--accent-brass);
    outline-offset: 2px;
    color: var(--accent-brass);
  }

  .biome-list {
    margin: 0;
    display: grid;
    gap: 0.5rem;
  }

  .biome-item {
    display: grid;
    gap: 0.25rem;
    padding-bottom: 0.5rem;
    border-bottom: 1px solid rgba(255, 255, 255, 0.055);
  }

  .biome-item:last-child {
    padding-bottom: 0;
    border-bottom: none;
  }

  .biome-term {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .biome-swatch {
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.24);
    flex-shrink: 0;
  }

  .biome-name {
    font-size: 1rem;
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .biome-desc {
    margin: 0;
    padding-left: 1.25rem;
    font-size: 0.75rem;
    line-height: 1.42;
    color: var(--text-secondary);
  }
</style>
