<script lang="ts">
  import type { WorldStudioStore } from '../../worldStore.svelte.js';

  let {
    store,
    onSave,
    onOpenSaves,
  }: {
    store: WorldStudioStore;
    /** Save (`save`) or + (`copy`); the panel asks for the world's name first when it has none. */
    onSave: (kind: 'save' | 'copy') => void;
    onOpenSaves: () => void;
  } = $props();

  const SAVE_LABEL = 'Save this world';
  const COPY_LABEL = 'Save a new copy';
  const OPEN_LABEL = 'Open a saved world';

  /** Once the world has a save, Save overwrites it and + makes a new copy. */
  const hasSave = $derived(store.currentSaveId !== null);
</script>

<!-- Regenerate, Save and Open carry text (owner's design, 2026-11-27); every other control is an icon. -->
<div class="atlas-footer" data-testid="atlas-footer">
  <button
    type="button"
    class="regenerate-btn"
    data-testid="regenerate"
    data-needed={store.needsRegenerate}
    disabled={store.worldBusy}
    aria-label={store.needsRegenerate ? 'Regenerate (settings changed)' : 'Regenerate'}
    title={store.needsRegenerate ? 'Settings changed: regenerate to apply them' : 'Regenerate'}
    onclick={() => store.regenerate()}
  >
    Regenerate
  </button>
  <div class="save-group" class:split={hasSave}>
    <button
      type="button"
      class="gold-btn"
      data-testid="save-world"
      disabled={!store.canSave}
      aria-label={SAVE_LABEL}
      title={store.saveBlockedReason ?? SAVE_LABEL}
      onclick={() => onSave('save')}
    >
      <span class="material-symbols-outlined" aria-hidden="true">save</span>Save
    </button>
    {#if hasSave}
      <button
        type="button"
        class="gold-btn copy-btn"
        data-testid="save-copy"
        disabled={!store.canSave}
        aria-label={COPY_LABEL}
        title={store.saveBlockedReason ?? COPY_LABEL}
        onclick={() => onSave('copy')}
      >
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
      </button>
    {/if}
  </div>
  <button
    type="button"
    class="gold-btn open-btn"
    data-testid="open-saves"
    aria-label={OPEN_LABEL}
    title={OPEN_LABEL}
    onclick={onOpenSaves}
  >
    <span class="material-symbols-outlined" aria-hidden="true">folder_open</span>Open
  </button>
</div>

<style>
  /* Pinned to the bottom of the Atlas while the dock scrolls, on every tab. */
  .atlas-footer {
    position: sticky;
    bottom: 0;
    z-index: 1;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: stretch;
    gap: 0.5rem;
    margin: 0 -0.75rem -0.75rem;
    padding: 0.75rem;
    background: var(--panel-bg);
    border-top: 1px solid var(--border-subtle);
    border-radius: 0 0 0.5rem 0.5rem;
  }

  /*
   * One height and corner for the whole row (owner's mock: Save and Open are 0.5rem-round): each
   * of Regenerate, the Save group and Open is 2.5rem tall, its border included.
   */
  .regenerate-btn,
  .save-group,
  .open-btn {
    box-sizing: border-box;
    height: 2.5rem;
  }

  .regenerate-btn {
    padding: 0.25rem 0.5rem;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 0.5rem;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  .regenerate-btn:hover:not(:disabled) {
    border-color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  /* Settings are waiting: the accent fill, as the dot on the collapsed Atlas toggle says too. */
  .regenerate-btn[data-needed='true'] {
    background: var(--accent-brass);
    border-color: var(--accent-brass-strong);
    color: var(--accent-brass-ink);
  }

  .regenerate-btn[data-needed='true']:hover:not(:disabled) {
    background: var(--accent-brass-strong);
  }

  .regenerate-btn:disabled {
    opacity: 0.5;
    cursor: progress;
  }

  /*
   * Save and Open, as the owner's mock draws them: gold outline, gold filled icon and gold text
   * on a dark fill, 0.5rem corners. The mock's proportions (60px tall, 24px icon) at the Atlas's
   * 20rem width.
   */
  .save-group,
  .gold-btn.open-btn {
    border: 1px solid var(--accent-gold);
    border-radius: 0.5rem;
    background: var(--panel-inset);
  }

  .save-group {
    display: inline-flex;
    align-items: stretch;
    overflow: hidden;
  }

  /* Save and + fill the group's height, inside its border. */
  .save-group .gold-btn {
    height: 100%;
  }

  .gold-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    padding: 0.25rem 0.75rem;
    background: transparent;
    color: var(--accent-gold);
    border: none;
    border-radius: 0;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .gold-btn .material-symbols-outlined {
    font-size: 1.25rem;
    font-variation-settings:
      'FILL' 1,
      'wght' 400,
      'GRAD' 200,
      'opsz' 20;
  }

  /* The split: a rule in the same gold between Save and +. */
  .copy-btn {
    width: 2.25rem;
    padding: 0.25rem;
    border-left: 1px solid var(--accent-gold);
  }

  .gold-btn:hover:not(:disabled) {
    background: var(--panel-elevated);
    color: var(--accent-gold-strong);
  }

  .gold-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .regenerate-btn:focus-visible,
  .gold-btn:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
  }

  .save-group:has(:focus-visible) {
    overflow: visible;
  }
</style>
