<script lang="ts">
  import { onMount } from 'svelte';
  import { uiPanelsSlice } from '../persistence/slices/index.js';
  import { LANDMASS_TEMPLATE_OPTIONS, type CanonicalLandmassTemplate } from '../studioHelpers.js';
  import { loadTemplatePreviews, PREVIEW_HEIGHT, PREVIEW_WIDTH } from '../template-previews.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  // Rendered in idle time ONLY after the initial map is visible (`store.progress === null`),
  // or immediately when the picker is opened, so the main thread never fetches/compiles WASM
  // while the first map is generating and rendering.
  let previewUrls = $state<Partial<Record<CanonicalLandmassTemplate, string>>>({});
  let previewsStarted = false;
  let stopPreviews: (() => void) | null = null;
  function ensurePreviewsStarted() {
    if (previewsStarted) return;
    previewsStarted = true;
    stopPreviews = loadTemplatePreviews(
      [activeOption.id, ...LANDMASS_TEMPLATE_OPTIONS.map((o) => o.id)],
      (id, url) => (previewUrls[id] = url),
    );
  }
  $effect(() => {
    if (!previewsStarted && store.progress === null && store.summary !== null) {
      ensurePreviewsStarted();
    }
  });
  onMount(() => {
    return () => {
      stopPreviews?.();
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
    ensurePreviewsStarted();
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
  @import './TemplatePicker.css';
</style>
