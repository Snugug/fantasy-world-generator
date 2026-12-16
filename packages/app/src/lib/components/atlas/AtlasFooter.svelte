<script lang="ts">
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import ConfirmDialog from '../ConfirmDialog.svelte';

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
  const RESET_LABEL = 'Reset to a new world';

  /** Once the world has a save, Save overwrites it and + makes a new copy inside the same slot. */
  const hasSave = $derived(store.currentSaveId !== null);
  const showUnsaved = $derived(store.unsaved && store.canSave);

  let confirmDialog: ConfirmDialog | undefined = $state();

  async function askReset(): Promise<void> {
    if (store.isGenerating) return;
    if (store.unsaved) {
      const ok = await confirmDialog?.ask({
        title: 'Discard unsaved changes?',
        confirmLabel: 'Reset',
        danger: true,
        confirmTestId: 'confirm-reset',
      });
      if (!ok || store.isGenerating) return;
    }
    store.newWorld();
  }
</script>

<div class="atlas-footer" data-testid="atlas-footer">
  <button
    type="button"
    class="regenerate-btn"
    data-testid="regenerate"
    data-needed={store.needsRegenerate}
    disabled={store.isGenerating}
    aria-label={store.needsRegenerate ? 'Regenerate (settings changed)' : 'Regenerate'}
    title={store.needsRegenerate ? 'Settings changed: regenerate to apply them' : 'Regenerate'}
    onclick={() => store.regenerate()}
  >
    Regenerate
  </button>

  <div class="file-row">
    <div class="save-group" data-unsaved={showUnsaved}>
      <button
        type="button"
        class="brass-btn save-btn"
        data-testid="save-world"
        data-unsaved={store.unsaved}
        disabled={!store.canSave}
        aria-label={store.unsaved ? `${SAVE_LABEL} (unsaved changes)` : SAVE_LABEL}
        title={store.saveBlockedReason ?? (store.unsaved ? 'Unsaved changes — save this world' : SAVE_LABEL)}
        onclick={() => onSave('save')}
      >
        <span class="material-symbols-outlined footer-icon" aria-hidden="true">history_edu</span>Save
      </button>
      {#if hasSave}
        <button
          type="button"
          class="brass-btn copy-btn"
          data-testid="save-copy"
          disabled={!store.canSave}
          aria-label={COPY_LABEL}
          title={store.saveBlockedReason ?? COPY_LABEL}
          onclick={() => onSave('copy')}
        >
          <span class="material-symbols-outlined footer-icon" aria-hidden="true">add</span>
        </button>
      {/if}
    </div>

    <button
      type="button"
      class="open-btn"
      data-testid="open-saves"
      aria-label={OPEN_LABEL}
      title={OPEN_LABEL}
      onclick={onOpenSaves}
    >
      <span class="material-symbols-outlined footer-icon open-icon" aria-hidden="true">travel_explore</span>Open
    </button>

    <button
      type="button"
      class="reset-btn"
      data-testid="new-world"
      disabled={store.isGenerating}
      aria-label={RESET_LABEL}
      title={RESET_LABEL}
      onclick={askReset}
    >
      <span class="material-symbols-outlined footer-icon" aria-hidden="true">restart_alt</span>Reset
    </button>
  </div>
</div>

<ConfirmDialog bind:this={confirmDialog} />

<style>
  /* Pinned to the bottom of the Atlas while the dock scrolls, on every tab. */
  .atlas-footer {
    position: sticky;
    bottom: 0;
    z-index: 1;
    display: grid;
    gap: 0.5rem;
    margin: 0 -0.75rem -0.75rem;
    padding: 0.5rem 0.75rem 0.75rem;
    background: var(--panel-bg-opaque);
    border-top: 1px solid var(--border-subtle);
    border-radius: 0 0 0.5rem 0.5rem;
  }

  /* Save and Open evenly proportioned, with Reset slightly narrower on the far right. */
  .file-row {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr) minmax(0, 0.85fr);
    gap: 0.25rem;
    align-items: stretch;
  }

  .regenerate-btn,
  .save-group,
  .open-btn,
  .reset-btn {
    box-sizing: border-box;
    height: 2rem;
  }

  .footer-icon {
    font-size: 1rem;
    width: 1rem;
    height: 1rem;
  }

  .regenerate-btn {
    width: 100%;
    padding: 0 0.5rem;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  @media (hover: hover) {
    .regenerate-btn:hover:not(:disabled) {
      border-color: var(--accent-brass);
      background: var(--panel-elevated);
    }

    .regenerate-btn[data-needed='true']:hover:not(:disabled) {
      background: var(--accent-brass-strong);
    }
  }

  .regenerate-btn[data-needed='true'] {
    background: var(--accent-brass);
    border-color: var(--accent-brass-strong);
    color: var(--accent-brass-ink);
  }

  .regenerate-btn:disabled {
    opacity: 0.5;
    cursor: progress;
  }

  /* Save group: progressive split (+) expands inside the same fixed grid column (0px shift). */
  .save-group {
    display: flex;
    align-items: stretch;
    border: 1px solid rgba(212, 180, 117, 0.55);
    border-radius: 4px;
    background: var(--panel-inset);
    overflow: hidden;
    transition: background-color 120ms ease, border-color 120ms ease, box-shadow 120ms ease;
  }

  .save-group[data-unsaved='true'] {
    background: rgba(212, 180, 117, 0.1);
    border-color: var(--accent-brass);
    box-shadow: inset 0 -2px 0 0 var(--accent-brass-strong);
  }

  .save-group:has(:focus-visible) {
    overflow: visible;
  }

  .brass-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    height: 100%;
    min-width: 0;
    flex: 1;
    padding: 0 0.25rem;
    background: transparent;
    color: var(--accent-brass);
    border: none;
    border-radius: 0;
    font-size: 0.75rem;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .save-group[data-unsaved='true'] .brass-btn {
    color: var(--accent-brass-strong);
  }

  .copy-btn {
    flex: 0 0 1.5rem;
    padding: 0;
    border-left: 1px solid rgba(212, 180, 117, 0.35);
  }

  .save-group[data-unsaved='true'] .copy-btn {
    border-left-color: rgba(212, 180, 117, 0.45);
  }

  .open-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    padding: 0 0.5rem;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    font-size: 0.75rem;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  .open-icon {
    color: var(--accent-brass);
  }

  /* Reset: WCAG AA/AAA text (>10:1) and border (>4:1) contrast in default and hover states. */
  .reset-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    padding: 0 0.25rem;
    background: var(--panel-inset);
    color: var(--danger-text);
    border: 1px solid var(--danger-border);
    border-radius: 4px;
    font-size: 0.75rem;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  @media (hover: hover) {
    .brass-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.06);
      color: var(--accent-brass-strong);
    }

    .open-btn:hover:not(:disabled) {
      background: var(--panel-elevated);
      border-color: var(--accent-brass);
    }

    .reset-btn:hover:not(:disabled) {
      background: var(--danger-bg);
      border-color: var(--danger-text);
      color: var(--danger-text);
    }
  }

  .brass-btn:disabled,
  .reset-btn:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }

  .regenerate-btn:focus-visible,
  .brass-btn:focus-visible,
  .open-btn:focus-visible,
  .reset-btn:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
  }
</style>
