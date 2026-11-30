<script lang="ts">
  import { onMount } from 'svelte';
  import {
    getDefaultFinderList,
    searchA11yFeatures,
    type MapA11yFeature,
    type MapNavLayer,
    type RealmA11yGroup,
  } from '../map-a11y/model.js';

  let {
    open,
    groups,
    activeLayer = null,
    focusSeq = 0,
    onPreviewFeature,
    onSelectFeature,
    onClose,
  }: {
    open: boolean;
    groups: readonly RealmA11yGroup[];
    activeLayer?: MapNavLayer | null;
    focusSeq?: number;
    onPreviewFeature: (feature: MapA11yFeature) => void;
    onSelectFeature: (feature: MapA11yFeature) => void;
    onClose: () => void;
  } = $props();

  let dialogEl: HTMLDialogElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();
  let optionEls: Array<HTMLElement | undefined> = $state([]);
  let query = $state('');
  let activeIndex = $state(0);
  let handledSelectClose = false;
  let lastPreviewedId: string | null = null;

  const isSearching = $derived(query.trim().length > 0);
  const defaultList = $derived(getDefaultFinderList(groups, activeLayer));
  const matches = $derived(
    isSearching ? searchA11yFeatures(groups, query, 24) : defaultList.items,
  );
  const listHeading = $derived(isSearching ? 'Matches' : defaultList.label);
  const activeMatch = $derived(matches[activeIndex] ?? null);

  function optionId(idx: number): string {
    return `map-location-option-${idx}`;
  }

  function optionKindLabel(kind: MapA11yFeature['kind']): string {
    return kind === 'rural-site' ? 'rural site' : kind;
  }

  $effect(() => {
    if (matches.length === 0 || activeIndex >= matches.length) {
      activeIndex = 0;
    }
  });

  $effect(() => {
    const dialog = dialogEl;
    if (!dialog) return;
    if (open && !dialog.open) {
      query = '';
      activeIndex = 0;
      handledSelectClose = false;
      lastPreviewedId = null;
      dialog.showModal();
      inputEl?.focus({ preventScroll: true });
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  // Re-focus and select query text when Ctrl+F / Cmd+F is pressed while already open.
  $effect(() => {
    void focusSeq;
    if (!open || !inputEl) return;
    inputEl.focus({ preventScroll: true });
    inputEl.select();
  });

  // Live-preview the top matching location on the map as the user types a query (briefly debounced).
  $effect(() => {
    if (!open || !isSearching) return;
    const match = activeMatch;
    if (!match || match.id === lastPreviewedId) return;
    const timer = setTimeout(() => {
      if (!open || match.id === lastPreviewedId) return;
      lastPreviewedId = match.id;
      onPreviewFeature(match);
    }, 100);
    return () => clearTimeout(timer);
  });

  onMount(() => {
    const dialog = dialogEl;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    // Fallback for browsers without native <dialog closedby="any"> light-dismiss support.
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  });

  function moveActive(delta: number) {
    if (matches.length === 0) return;
    const nextIdx = (activeIndex + delta + matches.length) % matches.length;
    activeIndex = nextIdx;
    const match = matches[nextIdx];
    if (match) {
      lastPreviewedId = match.id;
      onPreviewFeature(match);
    }
    optionEls[nextIdx]?.scrollIntoView({ block: 'nearest' });
  }

  function chooseFeature(feature: MapA11yFeature) {
    handledSelectClose = true;
    query = '';
    lastPreviewedId = null;
    if (dialogEl?.open) {
      dialogEl.close('select');
    }
    onSelectFeature(feature);
  }

  function onDialogClose() {
    if (dialogEl?.open) return;
    const returnValue = dialogEl?.returnValue ?? '';
    if (dialogEl) {
      dialogEl.returnValue = '';
    }
    const wasSelect = handledSelectClose || returnValue === 'select';
    handledSelectClose = false;
    query = '';
    lastPreviewedId = null;
    if (!wasSelect) {
      onClose();
    }
  }

  function onInputKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveActive(1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveActive(-1);
      return;
    }
    if (e.key === 'Enter') {
      if (e.isComposing || e.keyCode === 229) return;
      if (activeMatch) {
        e.preventDefault();
        chooseFeature(activeMatch);
      }
    }
  }
</script>

<dialog
  bind:this={dialogEl}
  id="map-location-finder-dialog"
  class="finder-dialog studio-panel"
  data-testid="map-location-finder"
  closedby="any"
  aria-labelledby="map-location-finder-title"
  onclose={onDialogClose}
>
  <div class="finder-header">
    <h1 id="map-location-finder-title" class="finder-title">Find location</h1>
    <form method="dialog" class="finder-close-form">
      <button
        type="submit"
        value="cancel"
        class="finder-close"
        data-testid="map-location-close"
        aria-label="Close location finder"
      >
        ×
      </button>
    </form>
  </div>

  <input
    bind:this={inputEl}
    id="map-location-search"
    name="mapLocationSearch"
    data-testid="map-location-search"
    class="finder-input"
    type="text"
    inputmode="search"
    enterkeyhint="search"
    placeholder="Search realms, cities, mines, quarries, wards…"
    autocomplete="off"
    spellcheck="false"
    autofocus
    role="combobox"
    aria-labelledby="map-location-finder-title"
    aria-autocomplete="list"
    aria-expanded="true"
    aria-controls="map-location-listbox"
    aria-activedescendant={activeMatch ? optionId(activeIndex) : undefined}
    bind:value={query}
    oninput={() => (activeIndex = 0)}
    onkeydown={onInputKeyDown}
  />

  <div class="finder-section-header" data-testid="map-location-section">
    <span class="finder-section-label">{listHeading}</span>
    <span class="finder-section-count">{matches.length}</span>
  </div>

  <ul
    id="map-location-listbox"
    data-testid="map-location-listbox"
    class="finder-listbox studio-scroller"
    role="listbox"
    aria-label={listHeading}
    tabindex="-1"
  >
    {#if matches.length === 0}
      <li class="finder-empty" role="presentation">No matching locations</li>
    {:else}
      {#each matches as match, idx (match.id)}
        {@const isActive = idx === activeIndex}
        <li
          bind:this={optionEls[idx]}
          id={optionId(idx)}
          data-testid="map-location-option-{match.id}"
          class="finder-option"
          class:is-active={isActive}
          role="option"
          aria-selected={isActive}
          tabindex="-1"
          onmouseenter={() => (activeIndex = idx)}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => chooseFeature(match)}
          onkeydown={(e) => {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              chooseFeature(match);
            }
          }}
        >
          <span class="option-main">
            <span class="option-name">{match.name}</span>
            <span class="option-subtitle">{match.subtitle}</span>
          </span>
          <span class="option-kind">{optionKindLabel(match.kind)}</span>
        </li>
      {/each}
    {/if}
  </ul>
</dialog>

<style>
  .finder-dialog {
    margin: 0.75rem auto auto;
    width: 24rem;
    max-width: calc(100% - 2rem);
    padding: 0.75rem;
    color: var(--text-primary);
    border-color: var(--border-strong);
  }

  .finder-dialog[open] {
    display: grid;
    gap: 0.5rem;
  }

  .finder-dialog:modal {
    overscroll-behavior: contain;
  }

  .finder-dialog::backdrop {
    overflow: hidden;
    overscroll-behavior: contain;
    background: rgba(10, 13, 18, 0.18);
  }

  .finder-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .finder-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--accent-brass);
    white-space: nowrap;
  }

  .finder-close-form {
    margin: 0;
    display: inline-flex;
  }

  .finder-close {
    flex-shrink: 0;
    min-width: 1.5rem;
    min-height: 1.5rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0 0.25rem;
    background: transparent;
    color: var(--text-secondary);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    font-size: 1rem;
    line-height: 1;
    cursor: pointer;
  }

  .finder-close:hover {
    color: var(--text-primary);
    border-color: var(--accent-brass);
  }

  .finder-input {
    width: 100%;
    min-height: 2rem;
    padding: 0.25rem 0.5rem;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    font-size: 0.75rem;
    line-height: 1.25;
  }

  .finder-input::placeholder {
    color: var(--text-muted);
  }

  .finder-section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0 0.25rem;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .finder-section-label {
    font-weight: 600;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .finder-section-count {
    flex-shrink: 0;
    font-family: var(--font-mono);
    color: var(--text-muted);
  }

  .finder-listbox {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 16rem;
    overflow-y: auto;
    display: grid;
    gap: 0.25rem;
  }

  .finder-empty {
    padding: 0.5rem;
    font-size: 0.75rem;
    color: var(--text-muted);
    text-align: center;
  }

  .finder-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.5rem;
    border: 1px solid transparent;
    border-radius: 4px;
    background: var(--panel-inset);
    cursor: pointer;
  }

  .finder-option:hover,
  .finder-option.is-active {
    background: rgba(212, 180, 117, 0.16);
    border-color: var(--accent-brass);
  }

  .option-main {
    min-width: 0;
    display: grid;
    gap: 0.25rem;
  }

  .option-name {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .option-subtitle {
    font-size: 0.75rem;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .option-kind {
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--accent-brass);
    text-transform: uppercase;
  }
</style>
