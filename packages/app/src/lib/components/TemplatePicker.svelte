<script module lang="ts">
  import { generatorFingerprint } from '../saves/generator-version.js';
  import { createIndexedDbPreviewStore } from '../template-preview-cache.js';

  const browserPreviewStore = createIndexedDbPreviewStore(generatorFingerprint);
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import type { TemplatePreviewSheetSpec } from '../../worker/protocol.js';
  import { uiPanelsSlice } from '../persistence/slices/index.js';
  import { LANDMASS_TEMPLATE_OPTIONS, type CanonicalLandmassTemplate } from '../studioHelpers.js';
  import {
    getCachedTemplatePreviews,
    loadTemplatePreviewsForSpec,
    previewDimensionsFor,
    previewSpecKey,
    templatePreviewSpecFor,
    type PreviewLoadHandle,
  } from '../template-previews.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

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

  // Decoupled from `store.worldSeed` and `store.targetCellCount`: thumbnails always use the fixed
  // canonical preview seed at full production resolution, generated once per worldgen fingerprint.
  let previewSpec = $derived<TemplatePreviewSheetSpec>(
    templatePreviewSpecFor({
      formatId: store.formatId,
      orientation: store.orientation,
      landmassOrientation: store.landmassOrientation,
      rotationQuarterTurns: store.rotationQuarterTurns,
      flipHorizontal: store.flipHorizontal,
      flipVertical: store.flipVertical,
    }),
  );

  let previewDims = $derived(previewDimensionsFor(store.formatId, store.orientation));
  let specKey = $derived(previewSpecKey(previewSpec));
  const ALL_TEMPLATE_IDS = LANDMASS_TEMPLATE_OPTIONS.map((o) => o.id);

  let previewUrls = $state<Partial<Record<CanonicalLandmassTemplate, string>>>({});
  let loadedSpecKey = '';
  let activeLoader: PreviewLoadHandle | null = null;

  function orderedIds(): CanonicalLandmassTemplate[] {
    return [activeOption.id, ...ALL_TEMPLATE_IDS];
  }

  function allPreviewsReady(): boolean {
    return ALL_TEMPLATE_IDS.every((id) => previewUrls[id] !== undefined);
  }

  function startPreviewsFor(spec: TemplatePreviewSheetSpec, key: string, eager: boolean) {
    activeLoader?.cancel();
    activeLoader = loadTemplatePreviewsForSpec(
      orderedIds(),
      spec,
      (id, url) => {
        if (loadedSpecKey === key) previewUrls[id] = url;
      },
      {
        renderBatch: (templates, width, height, s, priority) =>
          store.renderTemplatePreviews(templates, width, height, s, priority),
        persistentStore: browserPreviewStore,
        priority: eager ? 'eager' : 'idle',
      },
    );
  }

  // Generate thumbnails once per (worldgen fingerprint, sheet framing) and reuse them across all
  // seed changes and reloads. Never compete with active world generation.
  $effect(() => {
    const spec = previewSpec;
    const key = specKey;
    const isOpen = open;

    if (loadedSpecKey !== key) {
      loadedSpecKey = key;
      previewUrls = getCachedTemplatePreviews(ALL_TEMPLATE_IDS, spec);
      activeLoader?.cancel();
      activeLoader = null;
    }

    if (allPreviewsReady()) {
      activeLoader?.cancel();
      activeLoader = null;
      return;
    }

    const ready = store.progress === null && store.summary !== null;
    if (!ready) {
      activeLoader?.cancel();
      activeLoader = null;
      return;
    }

    if (!activeLoader) {
      startPreviewsFor(spec, key, isOpen);
    } else if (isOpen) {
      activeLoader.promoteToEager();
    }
  });

  function prewarmOnIntent() {
    if (store.progress !== null || store.summary === null) return;
    activeLoader?.promoteToEager();
  }

  onMount(() => {
    return () => {
      activeLoader?.cancel();
    };
  });

  function focusOptionAt(idx: number) {
    const clamped = Math.max(0, Math.min(LANDMASS_TEMPLATE_OPTIONS.length - 1, idx));
    focusedIndex = clamped;
    const btn = optionEls[clamped];
    btn?.focus();
    btn?.scrollIntoView({ block: 'nearest' });
  }

  function openPicker() {
    prewarmOnIntent();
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
      onpointerenter={prewarmOnIntent}
      onfocus={prewarmOnIntent}
      onclick={onTriggerClick}
      onkeydown={onTriggerKeydown}
    >
      <span class="thumb-stage trigger-stage" aria-hidden="true">
        <span class="thumb-sheet" style:--sheet-ratio="{previewDims.width} / {previewDims.height}">
          {#if previewUrls[activeOption.id]}
            <img
              class="tpl-thumb"
              src={previewUrls[activeOption.id]}
              alt=""
              width={previewDims.width}
              height={previewDims.height}
              decoding="sync"
            />
          {/if}
        </span>
      </span>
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
        <span class="thumb-stage card-stage" aria-hidden="true">
          <span
            class="thumb-sheet"
            style:--sheet-ratio="{previewDims.width} / {previewDims.height}"
          >
            {#if previewUrls[opt.id]}
              <img
                class="tpl-thumb"
                data-testid="template-preview-{opt.id}"
                src={previewUrls[opt.id]}
                alt=""
                width={previewDims.width}
                height={previewDims.height}
                decoding="sync"
              />
            {/if}
          </span>
        </span>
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
