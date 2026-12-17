<script lang="ts">
  import { onMount } from 'svelte';
  import type { SaveRef } from '../saves/opfs-store.js';
  import {
    SAVES_UNAVAILABLE,
    VERSION_NOTICE,
    type WorldStudioStore,
  } from '../worldStore.svelte.js';
  import ConfirmDialog from './ConfirmDialog.svelte';

  let { store }: { store: WorldStudioStore } = $props();

  let dialogEl: HTMLDialogElement | undefined = $state();
  let uploadEl: HTMLInputElement | undefined = $state();
  let confirmDialog: ConfirmDialog | undefined = $state();

  let failure = $state<string | null>(null);
  let working = $state(false);

  const unavailable = $derived(store.savesAvailable ? null : SAVES_UNAVAILABLE);
  const busyBlocker = $derived(
    store.isGenerating ? 'Wait for the world to finish before loading another.' : null,
  );
  const loadBlocker = $derived(unavailable ?? busyBlocker);

  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const dateWithSecondsFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

  function shownDate(savedAt: string, withSeconds = false): string {
    const t = Date.parse(savedAt);
    if (Number.isNaN(t)) return savedAt;
    return (withSeconds ? dateWithSecondsFormat : dateFormat).format(t);
  }

  /** Detect entries sharing the same name and minute-level timestamp so copies stay distinguishable. */
  const duplicateLabelKeys = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const e of store.saveEntries) {
      const k = `${e.name}\0${shownDate(e.savedAt)}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, n] of counts) {
      if (n > 1) dups.add(k);
    }
    return dups;
  });

  // Fallback for browsers without native <dialog closedby="any"> light-dismiss support (matches MapLocationFinder).
  onMount(() => {
    const dialog = dialogEl;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) dialog.close();
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  });

  /** Opens the dialog: click a saved world to open it, or upload, download, or delete. */
  export function open(): void {
    if (!dialogEl) return;
    failure = null;
    if (!dialogEl.open) dialogEl.showModal();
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

  async function askLoad(id: string): Promise<void> {
    if (working) return;
    if (store.unsaved) {
      const ok = await confirmDialog?.ask({
        title: 'Discard unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
        confirmTestId: 'confirm-load',
      });
      if (!ok) return;
    }
    load(id);
  }

  function load(id: string): void {
    close();
    // An unreadable save is shown as the studio's error (loadSave sets it).
    store.loadSave(id).catch(() => {});
  }

  async function onUploadChosen(): Promise<void> {
    const file = uploadEl?.files?.[0];
    if (uploadEl) uploadEl.value = '';
    if (!file) return;
    if (store.unsaved) {
      const ok = await confirmDialog?.ask({
        title: 'Discard unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
        confirmTestId: 'confirm-upload',
      });
      if (!ok) return;
    }
    await upload(file);
  }

  async function upload(file: File): Promise<void> {
    failure = null;
    working = true;
    const result = await store.importSaveFile(file);
    working = false;
    if (result.ok) close();
    else failure = result.message;
  }

  /** Deletes the save as listed after modal confirmation: one replaced at its file since is refused. */
  async function askDelete(entry: SaveRef & { name: string }): Promise<void> {
    if (working) return;
    const ok = await confirmDialog?.ask({
      title: `Delete "${entry.name}"?`,
      confirmLabel: 'Delete',
      danger: true,
      confirmTestId: 'confirm-delete',
    });
    if (!ok) return;
    await attempt(() => store.saves.remove({ id: entry.id, uuid: entry.uuid }));
  }
</script>

<dialog
  bind:this={dialogEl}
  class="saves-dialog studio-panel"
  data-testid="saves-dialog"
  closedby="any"
  aria-labelledby="saves-dialog-title"
>
  <header class="saves-header">
    <h2 id="saves-dialog-title" class="saves-title">Saved worlds</h2>
    <div class="header-actions">
      <button
        type="button"
        class="icon-btn"
        data-testid="upload-save-button"
        disabled={busyBlocker !== null || working}
        aria-label="Upload a world file"
        title={busyBlocker ?? 'Upload a world file'}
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
        disabled={busyBlocker !== null || working}
        onchange={onUploadChosen}
      />
      {#if !store.savesAvailable}
        <button
          type="button"
          class="icon-btn"
          data-testid="download-current"
          disabled={!store.canDownload || working}
          aria-label="Download this world"
          title={store.canDownload ? 'Download this world' : store.saveBlockedReason}
          onclick={() =>
            store.downloadCurrentWorld(store.worldName ?? `World ${store.worldSeed}`)}
        >
          <span class="material-symbols-outlined" aria-hidden="true">download</span>
        </button>
      {/if}
      <form method="dialog" class="close-form">
        <button
          type="submit"
          value="cancel"
          class="icon-btn"
          data-testid="close-saves"
          aria-label="Close"
          title="Close"
        >
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </form>
    </div>
  </header>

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
        {@const isDup = duplicateLabelKeys.has(`${entry.name}\0${shownDate(entry.savedAt)}`)}
        <li
          class="save-row"
          class:current={isCurrent}
          aria-current={isCurrent ? 'true' : undefined}
          data-testid="save-row-{entry.id}"
        >
          <button
            type="button"
            class="save-open-btn"
            data-testid="load-save"
            disabled={loadBlocker !== null || working}
            aria-label="Open {entry.name}"
            title={loadBlocker ?? `Open ${entry.name}`}
            onclick={() => askLoad(entry.id)}
          >
            <span class="save-name">{entry.name}</span>
            <span class="save-meta">
              <time datetime={entry.savedAt}>{shownDate(entry.savedAt, isDup)}</time>
              {#if isDup}
                <span class="save-slug">{entry.id}</span>
              {/if}
              {#if entry.differentGenerator}
                <span class="version-mark" title={VERSION_NOTICE}>
                  <span class="material-symbols-outlined" aria-hidden="true">history</span>
                </span>
              {/if}
            </span>
          </button>

          <div class="row-actions">
            <button
              type="button"
              class="icon-btn"
              data-testid="download-save"
              disabled={working}
              aria-label="Download {entry.id}.fantasymap.json"
              title="Download {entry.id}.fantasymap.json"
              onclick={() => void attempt(() => store.downloadSave(entry.id))}
            >
              <span class="material-symbols-outlined" aria-hidden="true">download</span>
            </button>
            <button
              type="button"
              class="icon-btn danger-btn"
              data-testid="delete-save"
              disabled={working}
              aria-label="Delete {entry.name}"
              title="Delete {entry.name}"
              onclick={() => askDelete(entry)}
            >
              <span class="material-symbols-outlined" aria-hidden="true">delete</span>
            </button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</dialog>

<ConfirmDialog bind:this={confirmDialog} />

<style>
  @import './SavesDialog.css';
</style>
