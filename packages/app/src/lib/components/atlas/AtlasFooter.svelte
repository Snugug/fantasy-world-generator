<script lang="ts">
  import type { WorldStudioStore } from '../../worldStore.svelte.js';

  let {
    store,
    onOpenSaves,
  }: { store: WorldStudioStore; onOpenSaves: (askName: boolean) => void } = $props();

  const saveLabel = $derived(
    store.currentSaveName ? `Save “${store.currentSaveName}”` : 'Save this world',
  );

  function save(): void {
    // With no current save, Save asks for a name in the Saves dialog; with one it is overwritten
    // (its name may not be known yet, before the saves are listed).
    if (store.currentSaveId === null) {
      onOpenSaves(true);
      return;
    }
    store.saveWorld().catch((e: unknown) => {
      store.errorMessage = e instanceof Error ? e.message : String(e);
    });
  }
</script>

<div class="atlas-footer" data-testid="atlas-footer">
  <!-- The one control with visible text (owner, 2026-11-27): Regenerate is the Atlas's main action. -->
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
  <button
    type="button"
    class="icon-btn footer-icon"
    data-testid="save-world"
    disabled={!store.canSave}
    aria-label={saveLabel}
    title={store.saveBlockedReason ?? saveLabel}
    onclick={save}
  >
    <span class="material-symbols-outlined" aria-hidden="true">save</span>
  </button>
  <button
    type="button"
    class="icon-btn footer-icon"
    data-testid="open-saves"
    aria-label="Saved worlds"
    title="Saved worlds"
    onclick={() => onOpenSaves(false)}
  >
    <span class="material-symbols-outlined" aria-hidden="true">folder_open</span>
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
    align-items: center;
    gap: 0.25rem;
    margin: 0 -0.75rem -0.75rem;
    padding: 0.75rem;
    background: var(--panel-bg);
    border-top: 1px solid var(--border-subtle);
    border-radius: 0 0 0.5rem 0.5rem;
  }

  .regenerate-btn {
    min-height: 2rem;
    padding: 0.25rem 0.75rem;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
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

  .regenerate-btn:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
  }

  .regenerate-btn:disabled {
    opacity: 0.5;
    cursor: progress;
  }

  .footer-icon {
    min-width: 2rem;
    min-height: 2rem;
  }
</style>
