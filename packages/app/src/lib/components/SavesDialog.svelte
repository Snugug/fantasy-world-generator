<script lang="ts">
  import { saveFileName } from '../saves/format.js';
  import {
    SAVES_UNAVAILABLE,
    VERSION_NOTICE,
    type WorldStudioStore,
  } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  let dialogEl: HTMLDialogElement | undefined = $state();
  let nameInputEl: HTMLInputElement | undefined = $state();
  let uploadEl: HTMLInputElement | undefined = $state();

  let nameDraft = $state('');
  /** A load, upload or delete waiting for the user's yes, shown inline where it was asked. */
  let confirming = $state<
    { kind: 'load'; id: string } | { kind: 'delete'; id: string } | { kind: 'upload'; file: File } | null
  >(null);
  let renaming = $state<{ id: string; name: string } | null>(null);
  let failure = $state<string | null>(null);
  let working = $state(false);

  const unavailable = $derived(store.savesAvailable ? null : SAVES_UNAVAILABLE);
  const loadBlocker = $derived(
    unavailable ?? (store.worldBusy ? 'Wait for the world to finish before loading another.' : null),
  );
  const saveAsBlocker = $derived(
    store.saveBlockedReason ?? (nameDraft.trim() === '' ? 'Name the world to save it' : null),
  );

  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  /** A save date as shown; one that is not a date (format.ts rejects those) is shown as stored. */
  function shownDate(savedAt: string): string {
    const t = Date.parse(savedAt);
    return Number.isNaN(t) ? savedAt : dateFormat.format(t);
  }
  const saveOverLabel = $derived(
    store.currentSaveName === null ? 'Save over the current save' : `Save over “${store.currentSaveName}”`,
  );

  /** Opens the dialog; `askName` focuses the name field (Save with no current save). */
  export function open(askName = false): void {
    if (!dialogEl) return;
    nameDraft = store.currentSaveName ?? `World ${store.worldSeed}`;
    confirming = null;
    renaming = null;
    failure = null;
    if (!dialogEl.open) dialogEl.showModal();
    if (askName) {
      nameInputEl?.focus();
      nameInputEl?.select();
    }
  }

  function close(): void {
    dialogEl?.close();
  }

  async function attempt(run: () => Promise<unknown>): Promise<boolean> {
    failure = null;
    working = true;
    try {
      await run();
      return true;
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
      return false;
    } finally {
      working = false;
    }
  }

  function saveAs(e: SubmitEvent): void {
    e.preventDefault();
    if (saveAsBlocker) return;
    void attempt(() => store.saveWorldAs(nameDraft.trim()));
  }

  function askLoad(id: string): void {
    if (store.unsaved) confirming = { kind: 'load', id };
    else load(id);
  }

  function load(id: string): void {
    confirming = null;
    close();
    // An unreadable save is shown as the studio's error (loadSave sets it).
    store.loadSave(id).catch(() => {});
  }

  function onUploadChosen(): void {
    const file = uploadEl?.files?.[0];
    if (uploadEl) uploadEl.value = '';
    if (!file) return;
    if (store.unsaved) confirming = { kind: 'upload', file };
    else void upload(file);
  }

  async function upload(file: File): Promise<void> {
    confirming = null;
    failure = null;
    working = true;
    const result = await store.importSaveFile(file);
    working = false;
    if (result.ok) close();
    else failure = result.message;
  }

  function startRename(id: string, name: string): void {
    confirming = null;
    renaming = { id, name };
  }

  function commitRename(): void {
    const r = renaming;
    renaming = null;
    if (!r || r.name.trim() === '') return;
    void attempt(() => store.renameSave(r.id, r.name.trim()));
  }

  function onRenameKeydown(e: KeyboardEvent): void {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitRename();
    } else if (e.key === 'Escape') {
      // Cancels the rename only; the dialog stays open.
      e.preventDefault();
      e.stopPropagation();
      renaming = null;
    }
  }

  function remove(id: string): void {
    confirming = null;
    void attempt(() => store.saves.remove(id));
  }

  function onDialogClose(): void {
    confirming = null;
    renaming = null;
  }
</script>

<dialog
  bind:this={dialogEl}
  class="saves-dialog studio-panel"
  data-testid="saves-dialog"
  aria-labelledby="saves-dialog-title"
  onclose={onDialogClose}
>
  <header class="saves-header">
    <h2 id="saves-dialog-title" class="saves-title">Saved worlds</h2>
    <button
      type="button"
      class="icon-btn"
      data-testid="close-saves"
      aria-label="Close"
      title="Close"
      onclick={close}
    >
      <span class="material-symbols-outlined" aria-hidden="true">close</span>
    </button>
  </header>

  <form class="save-bar" onsubmit={saveAs}>
    <input
      bind:this={nameInputEl}
      bind:value={nameDraft}
      id="save-as-name"
      name="saveName"
      class="name-input"
      data-testid="save-as-name"
      aria-label="World name"
      placeholder="World name"
      autocomplete="off"
      spellcheck="false"
      maxlength="120"
      disabled={unavailable !== null}
    />
    <button
      type="submit"
      class="icon-btn"
      data-testid="save-as"
      disabled={saveAsBlocker !== null || working}
      aria-label="Save as a new world"
      title={saveAsBlocker ?? 'Save as a new world'}
    >
      <span class="material-symbols-outlined" aria-hidden="true">save_as</span>
    </button>
    {#if store.currentSaveId !== null}
      <button
        type="button"
        class="icon-btn"
        data-testid="save-current"
        disabled={!store.canSave || working}
        aria-label={saveOverLabel}
        title={store.saveBlockedReason ?? saveOverLabel}
        onclick={() => attempt(() => store.saveWorld())}
      >
        <span class="material-symbols-outlined" aria-hidden="true">save</span>
      </button>
    {/if}
    <span class="bar-rule" aria-hidden="true"></span>
    <button
      type="button"
      class="icon-btn"
      data-testid="upload-save-button"
      disabled={loadBlocker !== null || working}
      aria-label="Upload a world file"
      title={loadBlocker ?? 'Upload a world file'}
      onclick={() => uploadEl?.click()}
    >
      <span class="material-symbols-outlined" aria-hidden="true">upload</span>
    </button>
    <input
      bind:this={uploadEl}
      type="file"
      id="upload-save"
      name="uploadSave"
      accept=".json,.fantasymap.json"
      hidden
      data-testid="upload-save"
      disabled={loadBlocker !== null || working}
      onchange={onUploadChosen}
    />
    <button
      type="button"
      class="icon-btn"
      data-testid="download-current"
      disabled={!store.canDownload}
      aria-label="Download this world"
      title={store.canDownload ? 'Download this world' : store.saveBlockedReason}
      onclick={() =>
        store.downloadCurrentWorld(store.currentSaveName ?? `World ${store.worldSeed}`)}
    >
      <span class="material-symbols-outlined" aria-hidden="true">download</span>
    </button>
  </form>

  {#if confirming?.kind === 'upload'}
    <div class="confirm-bar" role="group" aria-label="Confirm upload">
      <span class="confirm-text">Discard the current world?</span>
      <button
        type="button"
        class="icon-btn confirm-yes"
        data-testid="confirm-upload"
        aria-label="Discard and open {confirming.file.name}"
        title="Discard and open {confirming.file.name}"
        onclick={() => confirming?.kind === 'upload' && upload(confirming.file)}
      >
        <span class="material-symbols-outlined" aria-hidden="true">check</span>
      </button>
      <button
        type="button"
        class="icon-btn"
        data-testid="cancel-confirm"
        aria-label="Keep the current world"
        title="Keep the current world"
        onclick={() => (confirming = null)}
      >
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </div>
  {/if}

  {#if failure}
    <p class="saves-error" role="alert">{failure}</p>
  {/if}

  {#if unavailable}
    <p class="saves-empty">{unavailable}</p>
  {:else if store.saveEntries.length === 0}
    <p class="saves-empty">No saved worlds yet</p>
  {:else}
    <ul class="save-list studio-scroller" aria-label="Saved worlds">
      {#each store.saveEntries as entry (entry.id)}
        {@const isCurrent = store.currentSaveId === entry.id}
        <li class="save-row" class:current={isCurrent} data-testid="save-row-{entry.id}">
          <div class="save-main">
            {#if renaming?.id === entry.id}
              <!-- svelte-ignore a11y_autofocus -->
              <input
                id="rename-save-{entry.id}"
                name="renameSave"
                class="name-input rename-input"
                aria-label="New name for {entry.name}"
                bind:value={renaming.name}
                maxlength="120"
                autofocus
                onkeydown={onRenameKeydown}
                onblur={commitRename}
              />
            {:else}
              <span class="save-name" aria-current={isCurrent ? 'true' : undefined}>{entry.name}</span>
            {/if}
            <span class="save-meta">
              <time datetime={entry.savedAt}>{shownDate(entry.savedAt)}</time>
              {#if entry.differentGenerator}
                <span class="version-mark" role="img" aria-label={VERSION_NOTICE} title={VERSION_NOTICE}>
                  <span class="material-symbols-outlined" aria-hidden="true">history</span>
                </span>
              {/if}
            </span>
          </div>

          {#if confirming && confirming.kind !== 'upload' && confirming.id === entry.id}
            <div class="row-confirm" role="group" aria-label="Confirm">
              <span class="confirm-text">
                {confirming.kind === 'load' ? 'Discard the current world?' : 'Delete this save?'}
              </span>
              {#if confirming.kind === 'load'}
                <button
                  type="button"
                  class="icon-btn confirm-yes"
                  data-testid="confirm-load"
                  disabled={loadBlocker !== null}
                  aria-label="Discard and load {entry.name}"
                  title={loadBlocker ?? `Discard and load ${entry.name}`}
                  onclick={() => load(entry.id)}
                >
                  <span class="material-symbols-outlined" aria-hidden="true">check</span>
                </button>
              {:else}
                <button
                  type="button"
                  class="icon-btn confirm-danger"
                  data-testid="confirm-delete"
                  aria-label="Delete {entry.name}"
                  title="Delete {entry.name}"
                  onclick={() => remove(entry.id)}
                >
                  <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                </button>
              {/if}
              <button
                type="button"
                class="icon-btn"
                data-testid="cancel-confirm"
                aria-label="Cancel"
                title="Cancel"
                onclick={() => (confirming = null)}
              >
                <span class="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </div>
          {:else}
            <div class="row-actions">
              <button
                type="button"
                class="icon-btn"
                data-testid="load-save"
                disabled={loadBlocker !== null}
                aria-label="Load {entry.name}"
                title={loadBlocker ?? `Load ${entry.name}`}
                onclick={() => askLoad(entry.id)}
              >
                <span class="material-symbols-outlined" aria-hidden="true">file_open</span>
              </button>
              <button
                type="button"
                class="icon-btn"
                data-testid="rename-save"
                aria-label="Rename {entry.name}"
                title="Rename {entry.name}"
                onclick={() => startRename(entry.id, entry.name)}
              >
                <span class="material-symbols-outlined" aria-hidden="true">edit</span>
              </button>
              <button
                type="button"
                class="icon-btn"
                data-testid="download-save"
                aria-label="Download {saveFileName(entry.name)}"
                title="Download {saveFileName(entry.name)}"
                onclick={() => attempt(() => store.downloadSave(entry.id))}
              >
                <span class="material-symbols-outlined" aria-hidden="true">download</span>
              </button>
              <button
                type="button"
                class="icon-btn"
                data-testid="delete-save"
                aria-label="Delete {entry.name}"
                title="Delete {entry.name}"
                onclick={() => (confirming = { kind: 'delete', id: entry.id })}
              >
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</dialog>

<style>
  .saves-dialog {
    margin: 4rem auto auto;
    width: 26rem;
    max-width: calc(100% - 2rem);
    max-height: calc(100% - 6rem);
    padding: 0.75rem;
    color: var(--text-primary);
    border-color: var(--border-strong);
    font-size: 0.75rem;
  }

  .saves-dialog[open] {
    display: grid;
    grid-template-rows: auto auto auto 1fr;
    gap: 0.5rem;
  }

  .saves-dialog::backdrop {
    background: rgba(10, 13, 18, 0.32);
  }

  .saves-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .saves-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    line-height: 1.25;
    color: var(--text-primary);
  }

  .save-bar,
  .confirm-bar {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    margin: 0;
  }

  .bar-rule {
    align-self: stretch;
    margin: 0.25rem;
    border-left: 1px solid var(--border-subtle);
  }

  .name-input {
    flex: 1;
    min-width: 0;
    min-height: 2rem;
    padding: 0.25rem 0.5rem;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    font-size: 0.75rem;
    line-height: 1.25;
  }

  .name-input::placeholder {
    color: var(--text-muted);
  }

  .name-input:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .confirm-bar {
    padding: 0.25rem 0.25rem 0.25rem 0.5rem;
    background: rgba(212, 180, 117, 0.1);
    border: 1px solid rgba(212, 180, 117, 0.42);
    border-radius: 4px;
  }

  .confirm-text {
    flex: 1;
    min-width: 0;
    color: var(--text-primary);
  }

  .saves-error {
    margin: 0;
    background: var(--danger-bg);
    border: 1px solid var(--danger-border);
    color: var(--danger-text);
    border-radius: 4px;
    padding: 0.5rem 0.75rem;
  }

  .saves-empty {
    margin: 0;
    padding: 1rem 0.5rem;
    color: var(--text-muted);
    text-align: center;
  }

  .save-list {
    list-style: none;
    margin: 0;
    padding: 0;
    min-height: 0;
    overflow-y: auto;
    display: grid;
    align-content: start;
    gap: 0.25rem;
  }

  .save-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2.75rem;
    padding: 0.25rem 0.25rem 0.25rem 0.5rem;
    background: var(--panel-inset);
    border: 1px solid transparent;
    border-radius: 4px;
    transition: border-color 120ms ease;
  }

  .save-row:hover,
  .save-row:focus-within {
    border-color: var(--border-strong);
  }

  .save-row.current {
    border-color: rgba(212, 180, 117, 0.42);
  }

  .save-main {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 0;
  }

  .save-name {
    font-weight: 600;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .save-row.current .save-name {
    color: var(--accent-brass);
  }

  .rename-input {
    min-height: 1.5rem;
    padding: 0 0.25rem;
  }

  .save-meta {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }

  .version-mark {
    display: inline-flex;
    color: var(--accent-brass);
    cursor: help;
  }

  .version-mark .material-symbols-outlined {
    font-size: 1rem;
  }

  .row-actions,
  .row-confirm {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    gap: 0;
  }

  .row-confirm {
    gap: 0.25rem;
  }

  .row-confirm .confirm-text {
    flex: none;
  }

  .icon-btn {
    padding: 0.25rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 4px;
    cursor: pointer;
    transition: color 120ms ease, background-color 120ms ease;
  }

  .icon-btn:hover:not(:disabled) {
    color: var(--accent-brass);
  }

  .icon-btn:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
    color: var(--accent-brass-strong);
  }

  .icon-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .confirm-yes:not(:disabled) {
    color: var(--accent-brass);
  }

  .confirm-danger,
  .confirm-danger:hover:not(:disabled) {
    color: var(--danger-text);
  }
</style>
