<script lang="ts">
  import { onMount } from 'svelte';
  import { uiPanelsSlice } from '../persistence/slices/index.js';
  import { LANDMASS_TEMPLATE_OPTIONS, type CanonicalLandmassTemplate } from '../studioHelpers.js';
  import { loadTemplatePreviews, PREVIEW_HEIGHT, PREVIEW_WIDTH } from '../template-previews.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  // Rendered in idle time once the world worker is running, so they neither block
  // first paint nor delay the worker's start (see template-previews.ts).
  let previewUrls = $state<Partial<Record<CanonicalLandmassTemplate, string>>>({});
  onMount(() => {
    let stop: (() => void) | null = null;
    let unmounted = false;
    void store.workerStarted.then(() => {
      if (unmounted) return;
      stop = loadTemplatePreviews(
        [activeOption.id, ...LANDMASS_TEMPLATE_OPTIONS.map((o) => o.id)],
        (id, url) => (previewUrls[id] = url),
      );
    });
    return () => {
      unmounted = true;
      stop?.();
    };
  });

  let open = $state(false);
  let focusedIndex = $state(0);
  let triggerEl: HTMLButtonElement | undefined = $state();
  let popoverEl: HTMLDivElement | undefined = $state();
  let optionEls: Array<HTMLButtonElement | undefined> = $state([]);

  let activeIndex = $derived(
    Math.max(
      0,
      LANDMASS_TEMPLATE_OPTIONS.findIndex((o) => o.id === store.template),
    ),
  );

  let activeOption = $derived(
    LANDMASS_TEMPLATE_OPTIONS[activeIndex] ?? LANDMASS_TEMPLATE_OPTIONS[0]!,
  );

  function focusOptionAt(idx: number) {
    const clamped = Math.max(0, Math.min(LANDMASS_TEMPLATE_OPTIONS.length - 1, idx));
    focusedIndex = clamped;
    const btn = optionEls[clamped];
    btn?.focus();
    btn?.scrollIntoView({ block: 'nearest' });
  }

  function openPicker() {
    if (!popoverEl) return;
    focusedIndex = activeIndex;
    if (!open) {
      popoverEl.showPopover();
    }
    requestAnimationFrame(() => focusOptionAt(activeIndex));
  }

  function closePicker(restoreFocus: boolean = false) {
    if (popoverEl && open) {
      popoverEl.hidePopover();
    }
    open = false;
    if (restoreFocus) {
      triggerEl?.focus();
    }
  }

  function onTriggerClick() {
    if (open) {
      closePicker(false);
    } else {
      openPicker();
    }
  }

  function onTriggerKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openPicker();
    }
  }

  // Restore a saved-open picker once loading is over: popovers sit in the top layer, above
  // the loading backdrop. Both popovers are popover="auto", so only one can be open; this
  // restores after BiomeInfoPopover's (microtask) and so wins if both were saved open.
  // A restore does not move focus.
  let restorePending = uiPanelsSlice.value.templatePickerOpen;
  let restoring = false;
  $effect(() => {
    if (!restorePending || store.progress !== null || !popoverEl) return;
    restorePending = false;
    const el = popoverEl;
    queueMicrotask(() => {
      if (el.matches(':popover-open')) return;
      restoring = true;
      el.showPopover();
    });
  });

  function onPopoverToggle(e: Event) {
    const nextOpen = (e as ToggleEvent).newState === 'open';
    const restored = restoring;
    restoring = false;
    open = nextOpen;
    if (uiPanelsSlice.value.templatePickerOpen !== nextOpen) {
      uiPanelsSlice.update((p) => {
        p.templatePickerOpen = nextOpen;
      });
    }
    if (nextOpen && !restored) {
      focusedIndex = activeIndex;
      requestAnimationFrame(() => focusOptionAt(activeIndex));
    }
  }

  function selectOption(id: CanonicalLandmassTemplate) {
    closePicker(true);
    store.setTemplate(id);
  }

  function onGalleryKeydown(e: KeyboardEvent) {
    const total = LANDMASS_TEMPLATE_OPTIONS.length;
    switch (e.key) {
      case 'ArrowRight':
        e.preventDefault();
        focusOptionAt((focusedIndex + 1) % total);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        focusOptionAt((focusedIndex - 1 + total) % total);
        break;
      case 'ArrowDown':
        e.preventDefault();
        focusOptionAt(Math.min(total - 1, focusedIndex + 2));
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusOptionAt(Math.max(0, focusedIndex - 2));
        break;
      case 'Home':
        e.preventDefault();
        focusOptionAt(0);
        break;
      case 'End':
        e.preventDefault();
        focusOptionAt(total - 1);
        break;
      case 'Escape':
        e.preventDefault();
        closePicker(true);
        break;
    }
  }
</script>

<div class="template-picker">
  <div class="picker-row">
    <span id="template-picker-label" class="field-label">Template</span>
    <button
      bind:this={triggerEl}
      type="button"
      data-testid="template-picker-trigger"
      class="picker-trigger"
      aria-labelledby="template-picker-label template-picker-value"
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls="template-picker-listbox"
      onclick={onTriggerClick}
      onkeydown={onTriggerKeydown}
    >
      <img
        class="tpl-thumb"
        src={previewUrls[activeOption.id]}
        alt=""
        width={PREVIEW_WIDTH}
        height={PREVIEW_HEIGHT}
        decoding="sync"
      />
      <span id="template-picker-value" class="trigger-name">{activeOption.label}</span>
      <span class="material-symbols-outlined trigger-chevron" aria-hidden="true">
        {open ? 'expand_less' : 'expand_more'}
      </span>
    </button>
  </div>

  <div
    bind:this={popoverEl}
    id="template-picker-listbox"
    data-testid="template-picker-listbox"
    popover="auto"
    role="listbox"
    aria-labelledby="template-picker-label"
    tabindex="-1"
    class="picker-popover studio-panel studio-scroller"
    ontoggle={onPopoverToggle}
    onkeydown={onGalleryKeydown}
  >
    {#each LANDMASS_TEMPLATE_OPTIONS as opt, idx (opt.id)}
      {@const active = store.template === opt.id}
      <button
        bind:this={optionEls[idx]}
        type="button"
        role="option"
        aria-selected={active}
        tabindex={focusedIndex === idx ? 0 : -1}
        data-testid="template-option-{opt.id}"
        class="gallery-card"
        class:active
        onfocus={() => (focusedIndex = idx)}
        onclick={() => selectOption(opt.id)}
      >
        <img
          class="tpl-thumb"
          data-testid="template-preview-{opt.id}"
          src={previewUrls[opt.id]}
          alt=""
          width={PREVIEW_WIDTH}
          height={PREVIEW_HEIGHT}
          decoding="sync"
        />
        <span class="card-footer">
          <span class="card-label">{opt.label}</span>
          {#if active}
            <span class="material-symbols-outlined active-check" aria-hidden="true">check</span>
          {/if}
        </span>
      </button>
    {/each}
  </div>
</div>

<style>
  .picker-row {
    anchor-name: --template-picker-anchor;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  .field-label {
    color: var(--text-secondary);
    font-size: 1rem;
    font-weight: 500;
  }

  .picker-trigger {
    flex: 1;
    max-width: 13.5rem;
    min-height: 2.25rem;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    cursor: pointer;
    text-align: left;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .picker-trigger:hover {
    border-color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .picker-trigger .tpl-thumb {
    width: 3rem;
    height: 1.75rem;
    display: block;
    object-fit: cover;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    flex-shrink: 0;
  }

  .trigger-name {
    flex: 1;
    font-size: 1rem;
    font-weight: 550;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .trigger-chevron {
    color: var(--text-secondary);
  }

  .picker-popover {
    position: fixed;
    inset: auto;
    margin: 0.5rem 0 0 0;
    position-anchor: --template-picker-anchor;
    position-area: block-end span-inline-end;
    position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    width: 22rem;
    max-width: calc(100% - 1.5rem);
    max-height: min(32rem, calc(100% - 9rem));
    padding: 0.5rem;
    border: 1px solid var(--border-strong);
    border-radius: 0.5rem;
    overflow-y: auto;
    color: var(--text-primary);
  }

  .picker-popover:popover-open {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
  }

  .gallery-card {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.25rem;
    padding: 0.5rem;
    background: var(--panel-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    cursor: pointer;
    text-align: left;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .gallery-card:hover {
    border-color: var(--accent-brass);
    background: #232c3b;
  }

  .gallery-card.active {
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.18);
  }

  .gallery-card .tpl-thumb {
    width: 100%;
    height: auto;
    aspect-ratio: 16 / 9;
    display: block;
    object-fit: cover;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.16);
  }

  .card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.25rem;
  }

  .card-label {
    font-size: 0.75rem;
    font-weight: 560;
    line-height: 1.15;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .gallery-card.active .card-label {
    font-weight: 700;
    color: var(--accent-brass);
  }

  .active-check {
    font-size: 1.25rem;
    color: var(--accent-brass);
    flex-shrink: 0;
  }
</style>
