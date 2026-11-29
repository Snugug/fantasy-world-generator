<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { createCornerPanelTransition } from '../panelTransition.js';
  import type { AtlasTab } from '../persistence/slices/ui-panels.js';
  import { WORLD_NAME_MAX } from '../persistence/slices/world-name.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import AtlasFooter from './atlas/AtlasFooter.svelte';
  import AtlasGeographyTab from './atlas/AtlasGeographyTab.svelte';
  import AtlasRealmsTab from './atlas/AtlasRealmsTab.svelte';
  import AtlasUnitsTab from './atlas/AtlasUnitsTab.svelte';
  import SavesDialog from './SavesDialog.svelte';

  let { store }: { store: WorldStudioStore } = $props();

  const ATLAS_TAB_DEFS: readonly { id: AtlasTab; label: string; icon: string }[] = [
    { id: 'geography', label: 'Geography', icon: 'public' },
    { id: 'realms', label: 'Realms', icon: 'castle' },
    { id: 'units', label: 'Units', icon: 'straighten' },
  ];

  let showContent = $state(untrack(() => store.atlasExpanded));

  let shellEl: HTMLElement | undefined = $state();
  let surfaceEl: HTMLElement | undefined = $state();
  let clipEl: HTMLElement | undefined = $state();
  let toggleBtnEl: HTMLButtonElement | undefined = $state();
  let titleEl: HTMLElement | undefined = $state();
  let bodyEl: HTMLElement | undefined = $state();
  let savesDialog: SavesDialog | undefined = $state();
  let nameInputEl: HTMLInputElement | undefined = $state();
  let nameBtnEl: HTMLButtonElement | undefined = $state();

  /**
   * The title is being edited (it is the world's name); `namingThen` is the save that waits for
   * the name when Save or + is pressed while the world has none. Kept as separate primitives so
   * `bind:value={nameDraft}` never dereferences a nulled object during Svelte teardown.
   */
  let isNaming = $state(false);
  let nameDraft = $state('');
  let namingThen = $state<'save' | 'copy' | null>(null);
  let nameInvalid = $state(false);

  $effect(() => {
    if (!isNaming || !nameInputEl) return;
    nameInputEl.focus();
    nameInputEl.select();
  });

  function startNaming(then: 'save' | 'copy' | null = null): void {
    nameDraft = store.worldName ?? '';
    namingThen = then;
    nameInvalid = false;
    isNaming = true;
  }

  /** Ends editing the title; focus goes back to it unless it moved on to another control. */
  async function endNaming(refocus: boolean): Promise<void> {
    isNaming = false;
    namingThen = null;
    nameInvalid = false;
    if (!refocus) return;
    await tick();
    nameBtnEl?.focus();
  }

  function commitName(refocus: boolean, triggerPendingSave: boolean): void {
    if (!isNaming) return;
    const then = namingThen;
    const trimmed = nameDraft.trim();
    if (triggerPendingSave && then && trimmed === '') {
      nameInvalid = true;
      nameInputEl?.focus();
      return;
    }
    store.setWorldName(nameDraft);
    // Start the save before ending edit mode so a Save click that blurred the input sees
    // `store.saving` and does not start a second save.
    if (triggerPendingSave && then && store.worldName !== null) runSave(then);
    void endNaming(refocus);
  }

  function onNameKeydown(e: KeyboardEvent): void {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitName(true, true);
    } else if (e.key === 'Escape') {
      // Cancels the edit, and any save waiting for it.
      e.preventDefault();
      e.stopPropagation();
      void endNaming(true);
    }
  }

  function onNameBlur(e: FocusEvent): void {
    const nextTarget = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null;
    const nextTestId = nextTarget?.getAttribute('data-testid');
    const clickedSave = nextTestId === 'save-world' || nextTestId === 'save-copy';
    commitName(nextTarget === null, clickedSave);
  }

  function runSave(kind: 'save' | 'copy'): void {
    (kind === 'save' ? store.saveWorld() : store.saveWorldCopy()).catch((e: unknown) => {
      store.errorMessage = e instanceof Error ? e.message : String(e);
    });
  }

  /** Saving needs the world's name: with none, the title asks for it, and the save follows. */
  function save(kind: 'save' | 'copy'): void {
    // One press, one save: ignored while a save is being written or waits for the name.
    if (store.saving || namingThen !== null) return;
    if (store.worldName === null) startNaming(kind);
    else runSave(kind);
  }

  const panelTx = createCornerPanelTransition('top-left');

  $effect(() => {
    if (store.atlasExpanded && !showContent) showContent = true;
    else if (!store.atlasExpanded && showContent && !panelTx.isClosing) showContent = false;
  });

  function toggleAtlas() {
    panelTx.toggle(
      !store.atlasExpanded,
      {
        shellEl,
        surfaceEl,
        clipEl,
        toggleBtnEl,
        fadeEls: () => [titleEl, bodyEl],
      },
      (v) => (store.atlasExpanded = v),
      (v) => (showContent = v),
    );
  }

  function onTabKeydown(e: KeyboardEvent) {
    const i = ATLAS_TAB_DEFS.findIndex((t) => t.id === store.atlasTab);
    const n = ATLAS_TAB_DEFS.length;
    let next: number;
    switch (e.key) {
      case 'ArrowRight':
        next = (i + 1) % n;
        break;
      case 'ArrowLeft':
        next = (i - 1 + n) % n;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = n - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    const id = ATLAS_TAB_DEFS[next]!.id;
    store.atlasTab = id;
    document.getElementById(`atlas-tab-${id}`)?.focus();
  }
</script>

<section
  bind:this={shellEl}
  class="generator-shell"
  class:collapsed={!showContent}
  aria-label="Atlas"
>
  <div bind:this={surfaceEl} class="panel-surface studio-panel" aria-hidden="true"></div>

  <div bind:this={clipEl} class="panel-clip">
    <div class="panel-bar">
      <button
        bind:this={toggleBtnEl}
        id="studio-controls-start"
        type="button"
        data-testid="toggle-generator-panel"
        class="corner-toggle"
        class:active={store.atlasExpanded}
        aria-expanded={store.atlasExpanded}
        aria-controls={showContent ? 'generator-panel-body' : undefined}
        aria-label={store.atlasExpanded ? 'Collapse Atlas' : 'Open Atlas'}
        title={store.atlasExpanded ? 'Collapse Atlas' : 'Open Atlas'}
        onclick={toggleAtlas}
      >
        <span class="material-symbols-outlined" aria-hidden="true">explore</span>
        {#if store.needsRegenerate}
          <span class="regen-dot" data-testid="regenerate-dot" aria-hidden="true"></span>
        {/if}
      </button>
      {#if showContent}
        <!-- The title is the world's name ("Atlas" until it has one), edited in place. -->
        <h2 bind:this={titleEl} id="generator-heading" class="panel-title">
          {#if isNaming}
            <input
              bind:this={nameInputEl}
              bind:value={nameDraft}
              id="world-name-input"
              name="worldName"
              class="title-input"
              class:invalid={nameInvalid}
              data-testid="world-name-input"
              aria-label="World name"
              aria-invalid={nameInvalid || undefined}
              placeholder="Name this world"
              autocomplete="off"
              spellcheck="false"
              maxlength={WORLD_NAME_MAX}
              oninput={() => (nameInvalid = false)}
              onkeydown={onNameKeydown}
              onblur={onNameBlur}
            />
          {:else}
            <button
              bind:this={nameBtnEl}
              type="button"
              class="title-btn"
              class:unnamed={store.worldName === null}
              data-testid="world-name"
              aria-label={store.worldName === null ? 'Name this world' : `Rename world: ${store.worldName}`}
              title={store.worldName === null ? 'Name this world' : 'Rename this world'}
              onclick={() => startNaming()}
            ><span class="title-text">{store.worldName ?? 'Atlas'}</span></button>
          {/if}
        </h2>
      {/if}
    </div>

    {#if showContent}
      <div bind:this={bodyEl} id="generator-panel-body" class="atlas-body">
        <div class="atlas-tabs" role="tablist" aria-label="Atlas sections">
          {#each ATLAS_TAB_DEFS as t (t.id)}
            <button
              type="button"
              role="tab"
              id="atlas-tab-{t.id}"
              data-testid="atlas-tab-{t.id}"
              class="atlas-tab"
              aria-selected={store.atlasTab === t.id}
              aria-controls="atlas-tabpanel"
              tabindex={store.atlasTab === t.id ? 0 : -1}
              onclick={() => (store.atlasTab = t.id)}
              onkeydown={onTabKeydown}
            >
              <span class="material-symbols-outlined" aria-hidden="true">{t.icon}</span>{t.label}
            </button>
          {/each}
        </div>

        <div
          id="atlas-tabpanel"
          role="tabpanel"
          aria-labelledby="atlas-tab-{store.atlasTab}"
          class="panel-sections"
        >
          {#if store.atlasTab === 'geography'}
            <AtlasGeographyTab {store} />
          {:else if store.atlasTab === 'realms'}
            <AtlasRealmsTab {store} />
          {:else}
            <AtlasUnitsTab {store} />
          {/if}
        </div>

        {#if store.versionNotice}
          <div class="version-notice" role="status" data-testid="version-notice">
            <span class="material-symbols-outlined notice-icon" aria-hidden="true">history</span>
            <span class="notice-text">{store.versionNotice}</span>
            <button
              type="button"
              class="icon-btn"
              data-testid="dismiss-version-notice"
              aria-label="Dismiss"
              title="Dismiss"
              onclick={() => (store.versionNotice = null)}
            >
              <span class="material-symbols-outlined" aria-hidden="true">close</span>
            </button>
          </div>
        {/if}

        <!-- The loading overlay shows the error while it is up; one alert at a time. -->
        {#if store.errorMessage && !store.progress?.error}
          <div class="error-banner" role="alert">{store.errorMessage}</div>
        {/if}

        <AtlasFooter {store} onSave={save} onOpenSaves={() => savesDialog?.open()} />
      </div>
    {/if}
  </div>
</section>

<SavesDialog bind:this={savesDialog} {store} />

<!-- Machine-readable world facts for E2E; rendered once, never visible. -->
{#if store.summary}
  <div
    hidden
    data-testid="world-summary"
    data-seed={store.summary.meta.worldSeed}
    data-template={store.summary.meta.params.template}
    data-aspect={store.summary.meta.params.aspectPreset ?? store.aspectPreset}
    data-rotation={store.summary.meta.params.rotationQuarterTurns ?? store.rotationQuarterTurns}
    data-climate={store.summary.meta.params.climateBand ?? store.climateBand}
    data-width-km={store.summary.meta.params.mapWidthKm ?? store.mapWidthKm}
    data-cells={store.summary.meta.params.targetCellCount}
    data-bounds="{store.summary.meta.bounds.minLon},{store.summary.meta.bounds.minLat},{store.summary.meta.bounds.maxLon},{store.summary.meta.bounds.maxLat}"
    data-polities={store.summary.polities.length}
    data-map-shown="true"
    data-settlements={store.worldComplete ? store.summary.settlements.length : undefined}
    data-rivers={store.summary.riverCount}
  ></div>
{/if}

<style>
  .generator-shell {
    position: relative;
    isolation: isolate;
    width: 20rem;
    max-width: 100%;
  }

  .generator-shell.collapsed {
    width: auto;
  }

  .panel-surface {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    z-index: -1;
    pointer-events: none;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .generator-shell.collapsed:hover .panel-surface {
    border-color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .panel-clip {
    display: flex;
    flex-direction: column;
  }

  .panel-bar {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .corner-toggle {
    padding: 0.5rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 0.5rem;
    color: var(--text-primary);
    cursor: pointer;
    flex-shrink: 0;
    transition: color 120ms ease;
  }

  .corner-toggle.active,
  .corner-toggle:hover {
    color: var(--accent-brass);
  }

  .corner-toggle {
    position: relative;
  }

  /* Settings changed and not yet applied: a dot on the Atlas icon. */
  .regen-dot {
    position: absolute;
    top: 0.25rem;
    right: 0.25rem;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--danger-text);
    box-shadow: 0 0 0 2px var(--panel-bg);
  }

  .panel-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    line-height: 1.25;
    color: var(--text-primary);
    padding-right: 0.75rem;
    user-select: none;
    flex: 1;
    min-width: 0;
  }

  /* The world's name: reads as the title, edits in place with zero box-model shift. */
  .title-btn,
  .title-input {
    display: flex;
    align-items: center;
    width: 100%;
    height: 1.75rem;
    margin: 0;
    padding: 0 0.25rem;
    font: inherit;
    line-height: 1.25;
    color: inherit;
    text-align: left;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
  }

  .title-btn {
    justify-content: space-between;
    gap: 0.25rem;
    cursor: text;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .title-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title-btn::after {
    content: 'edit';
    font-family: 'Material Symbols Outlined';
    font-weight: 200;
    font-style: normal;
    font-size: 1rem;
    font-variation-settings:
      'FILL' 0,
      'wght' 200,
      'GRAD' 200,
      'opsz' 20;
    width: 1rem;
    height: 1rem;
    line-height: 1;
    flex-shrink: 0;
    color: var(--text-muted);
    opacity: 0.4;
    transition: opacity 120ms ease, color 120ms ease;
  }

  @media (hover: hover) {
    .title-btn:hover {
      border-color: var(--border-subtle);
      background: rgba(17, 22, 30, 0.55);
    }

    .title-btn:hover::after {
      opacity: 1;
      color: var(--accent-brass);
    }
  }

  .title-btn:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
  }

  .title-btn:focus-visible::after {
    opacity: 1;
    color: var(--accent-brass);
  }

  .title-input {
    display: block;
    background: var(--panel-inset);
    border-color: var(--accent-brass);
    user-select: text;
  }

  .title-input.invalid {
    border-color: var(--danger-border);
  }

  .title-input::placeholder {
    color: var(--text-muted);
  }

  .title-input:focus-visible {
    outline: none;
  }

  .atlas-body {
    border-top: 1px solid var(--border-subtle);
    padding: 0.75rem;
    display: grid;
    gap: 0.75rem;
    font-size: 0.75rem;
  }

  .atlas-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.25rem;
    padding: 0.25rem;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    border-radius: 0.5rem;
  }

  .atlas-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    min-width: 0;
    padding: 0.25rem;
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 4px;
    font-size: 0.75rem;
    font-weight: 400;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .atlas-tab:hover {
    color: var(--text-primary);
    background: var(--panel-elevated);
  }

  .atlas-tab[aria-selected='true'] {
    background: rgba(212, 180, 117, 0.16);
    color: var(--text-primary);
    font-weight: 500;
    box-shadow: inset 0 0 0 1px var(--accent-brass);
  }

  .atlas-tab[aria-selected='true'] .material-symbols-outlined {
    color: var(--accent-brass);
  }

  .atlas-tab:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: -2px;
    box-shadow: inset 0 0 0 2px var(--studio-bg);
  }

  .panel-sections {
    display: grid;
    gap: 0;
  }

  .version-notice {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    padding: 0.5rem 0.25rem 0.5rem 0.75rem;
    background: rgba(212, 180, 117, 0.1);
    border: 1px solid rgba(212, 180, 117, 0.42);
    border-radius: 4px;
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1.35;
  }

  .notice-icon {
    flex-shrink: 0;
    font-size: 1rem;
    color: var(--accent-brass);
  }

  .notice-text {
    flex: 1;
    min-width: 0;
  }

  .error-banner {
    background: var(--danger-bg);
    border: 1px solid var(--danger-border);
    color: var(--danger-text);
    border-radius: 4px;
    padding: 0.5rem 0.75rem;
    font-size: 0.75rem;
  }

  /* Shared control styles used by every tab body (atlas/*.svelte). */
  .generator-shell :global(.section-group) {
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 0;
  }

  .generator-shell :global(.section-group:first-child) {
    padding-top: 0;
  }

  .generator-shell :global(.section-group:last-child) {
    padding-bottom: 0;
  }

  .generator-shell :global(.section-group + .section-group) {
    border-top: 1px solid var(--border-subtle);
  }

  .generator-shell :global(.field-label) {
    color: var(--text-secondary);
    font-size: 0.75rem;
    font-weight: 400;
  }

  .generator-shell :global(.metric-readout) {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    font-weight: 400;
    color: var(--accent-brass);
  }

  .generator-shell :global(:where(.field-input, .field-select)) {
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1.25;
  }

  .generator-shell :global(.icon-btn) {
    padding: 0.25rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 4px;
    cursor: pointer;
    transition: color 120ms ease;
  }

  .generator-shell :global(.icon-btn:hover:not(:disabled)) {
    color: var(--accent-brass);
  }

  .generator-shell :global(.icon-btn:focus-visible) {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
    color: var(--accent-brass-strong);
  }

  .generator-shell :global(.icon-btn:disabled) {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .generator-shell :global(.segmented) {
    display: inline-flex;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    border-radius: 0.5rem;
    padding: 0.25rem;
    gap: 0.25rem;
  }

  .generator-shell :global(.seg-btn) {
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    font-size: 0.75rem;
    font-weight: 400;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .generator-shell :global(.seg-btn:hover) {
    color: var(--text-primary);
  }

  .generator-shell :global(.seg-btn.active) {
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
    font-weight: 500;
  }

  /* A label row with a trailing on/off switch (input[type=checkbox][role=switch].switch). */
  .generator-shell :global(.switch-row) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.25rem 0;
    font-size: 0.75rem;
    font-weight: 400;
    color: var(--text-primary);
    cursor: pointer;
  }

  .generator-shell :global(.switch) {
    appearance: none;
    flex-shrink: 0;
    position: relative;
    width: 2.25rem;
    height: 1.25rem;
    margin: 0;
    border-radius: 99rem;
    background: var(--panel-inset);
    border: none;
    box-shadow: inset 0 0 0 1px var(--border-strong);
    cursor: pointer;
    transition: background-color 120ms ease, box-shadow 120ms ease;
  }

  .generator-shell :global(.switch::after) {
    content: '';
    position: absolute;
    top: 0.25rem;
    left: 0.25rem;
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 50%;
    background: var(--text-muted);
    transition: transform 120ms ease, background-color 120ms ease;
  }

  .generator-shell :global(.switch:checked) {
    background: var(--accent-brass);
    box-shadow: inset 0 0 0 1px var(--accent-brass-strong);
  }

  .generator-shell :global(.switch:checked::after) {
    transform: translateX(1rem);
    background: var(--accent-brass-ink);
  }

  .generator-shell :global(.switch:focus-visible) {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
  }

  .generator-shell :global(.switch:disabled) {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
