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
    data-landmass-orientation={store.summary.meta.params.landmassOrientation ??
      store.landmassOrientation}
    data-landmass-locked={String(store.landmassLocked)}
    data-flip-horizontal={String(store.summary.meta.params.flipHorizontal ?? store.flipHorizontal)}
    data-flip-vertical={String(store.summary.meta.params.flipVertical ?? store.flipVertical)}
    data-climate={store.summary.meta.params.climateBand ?? store.climateBand}
    data-width-km={store.summary.meta.params.mapWidthKm ?? store.mapWidthKm}
    data-cells={store.summary.meta.params.targetCellCount}
    data-bounds="{store.summary.meta.bounds.minLon},{store.summary.meta.bounds.minLat},{store.summary.meta.bounds.maxLon},{store.summary.meta.bounds.maxLat}"
    data-polities={store.summary.polities.length}
    data-map-shown="true"
    data-settlements={store.summary.settlements.length}
    data-rivers={store.summary.riverCount}
  ></div>
{/if}

<style>
  @import './GeneratorPanel.1.css';
  @import './GeneratorPanel.2.css';
</style>
