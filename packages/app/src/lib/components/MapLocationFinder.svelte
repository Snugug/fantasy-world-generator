<script lang="ts">
  import { onMount } from 'svelte';
  import {
    searchA11yFeatures,
    type MapA11yFeature,
    type RealmA11yGroup,
  } from '../map-a11y/model.js';

  let {
    groups,
    onPreviewFeature,
    onSelectFeature,
    onClose,
  }: {
    groups: readonly RealmA11yGroup[];
    onPreviewFeature: (feature: MapA11yFeature) => void;
    onSelectFeature: (feature: MapA11yFeature) => void;
    onClose: () => void;
  } = $props();

  let query = $state('');
  let activeIndex = $state(0);
  let inputEl: HTMLInputElement | undefined = $state();
  let closeBtnEl: HTMLButtonElement | undefined = $state();
  let optionEls: Array<HTMLElement | undefined> = $state([]);

  const matches = $derived(searchA11yFeatures(groups, query, 12));
  const activeMatch = $derived(matches[activeIndex] ?? null);

  function optionId(idx: number): string {
    return `map-location-option-${idx}`;
  }

  $effect(() => {
    if (matches.length === 0) {
      activeIndex = 0;
    } else if (activeIndex >= matches.length) {
      activeIndex = 0;
    }
  });

  onMount(() => {
    inputEl?.focus({ preventScroll: true });
  });

  function moveActive(delta: number) {
    if (matches.length === 0) return;
    const nextIdx = (activeIndex + delta + matches.length) % matches.length;
    activeIndex = nextIdx;
    const match = matches[nextIdx];
    if (match) {
      onPreviewFeature(match);
    }
    optionEls[nextIdx]?.scrollIntoView({ block: 'nearest' });
  }

  function onInputChange() {
    activeIndex = 0;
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
        e.stopPropagation();
        onSelectFeature(activeMatch);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  function onDialogKeyDown(e: KeyboardEvent) {
    if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      const target = document.activeElement === inputEl ? closeBtnEl : inputEl;
      target?.focus({ preventScroll: true });
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }
</script>

<div
  id="map-location-finder-dialog"
  class="finder-dialog studio-panel"
  data-testid="map-location-finder"
  role="dialog"
  aria-label="Find map location"
  tabindex="-1"
  onkeydown={onDialogKeyDown}
>
  <div class="finder-header">
    <label for="map-location-search" class="finder-label">Find location</label>
    <span class="finder-hint">Up/Down preview · Enter jump · Esc close</span>
    <button
      bind:this={closeBtnEl}
      type="button"
      class="finder-close"
      data-testid="map-location-close"
      aria-label="Close location finder"
      onclick={onClose}
    >
      ×
    </button>
  </div>

  <input
    bind:this={inputEl}
    id="map-location-search"
    name="mapLocationSearch"
    data-testid="map-location-search"
    class="finder-input"
    type="text"
    placeholder="Search realms, cities, wards, landmarks…"
    autocomplete="off"
    spellcheck="false"
    role="combobox"
    aria-autocomplete="list"
    aria-expanded="true"
    aria-controls="map-location-listbox"
    aria-activedescendant={activeMatch ? optionId(activeIndex) : undefined}
    bind:value={query}
    oninput={onInputChange}
    onkeydown={onInputKeyDown}
  />

  <ul
    id="map-location-listbox"
    data-testid="map-location-listbox"
    class="finder-listbox studio-scroller"
    role="listbox"
    aria-label="Matching map locations"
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
          onclick={() => onSelectFeature(match)}
          onkeydown={(e) => {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              onSelectFeature(match);
            }
          }}
        >
          <span class="option-main">
            <span class="option-name">{match.name}</span>
            <span class="option-subtitle">{match.subtitle}</span>
          </span>
          <span class="option-kind">{match.kind}</span>
        </li>
      {/each}
    {/if}
  </ul>
</div>

<style>
  .finder-dialog {
    position: absolute;
    top: 3.5rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 40;
    width: 24rem;
    max-width: calc(100% - 2rem);
    padding: 0.75rem;
    display: grid;
    gap: 0.5rem;
    pointer-events: auto;
    border-color: var(--border-strong);
  }

  .finder-header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .finder-label {
    font-family: var(--font-display);
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--accent-brass);
    white-space: nowrap;
  }

  .finder-hint {
    flex: 1;
    min-width: 0;
    font-size: 0.75rem;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
