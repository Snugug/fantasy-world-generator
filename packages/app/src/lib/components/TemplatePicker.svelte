<script lang="ts">
  import {
    LANDMASS_TEMPLATE_OPTIONS,
    type CanonicalLandmassTemplate,
  } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  let open = $state(false);
  let triggerEl: HTMLButtonElement | undefined = $state();

  let activeOption = $derived(
    LANDMASS_TEMPLATE_OPTIONS.find((o) => o.id === store.template) ?? LANDMASS_TEMPLATE_OPTIONS[0]!,
  );

  function selectOption(id: CanonicalLandmassTemplate) {
    open = false;
    store.setTemplate(id);
  }

  function onGalleryKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      open = false;
      triggerEl?.focus();
    }
  }
</script>

{#snippet templateThumb(id: CanonicalLandmassTemplate)}
  <svg class="tpl-thumb" viewBox="0 0 48 28" aria-hidden="true">
    {#if id === 'taklamakan'}
      <rect width="48" height="28" rx="3" fill="#c7b083" />
      <path d="M0 0 H48 V8 Q36 11 24 9 Q12 7 0 10 Z" fill="#e2dac5" />
      <path d="M0 28 H48 V20 Q35 17 23 19 Q11 21 0 18 Z" fill="#e2dac5" />
      <path
        d="M5 5 L9 2 L13 6 M19 6 L24 2 L29 6 M34 6 L39 2 L43 6 M6 25 L11 21 L16 25 M26 25 L31 21 L36 25"
        fill="none"
        stroke="#7b715e"
        stroke-width="1.2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <ellipse cx="24" cy="14" rx="11" ry="3.4" fill="#b3945e" opacity="0.65" />
      <ellipse cx="26" cy="14" rx="2.6" ry="1.2" fill="#3a6b88" />
    {:else}
      <rect width="48" height="28" rx="3" fill="#21364d" />
      {#if id === 'continents'}
        <path
          d="M5 9 Q10 4 17 7 Q21 11 18 18 Q13 23 6 20 Q3 15 5 9 Z"
          fill="#dfd6be"
          stroke="#8ea885"
          stroke-width="0.8"
        />
        <path
          d="M28 6 Q36 4 43 9 Q44 16 39 22 Q31 24 27 18 Q25 11 28 6 Z"
          fill="#dfd6be"
          stroke="#8ea885"
          stroke-width="0.8"
        />
        <circle cx="22.5" cy="22.5" r="1.8" fill="#dfd6be" />
      {:else if id === 'old-world'}
        <path
          d="M15 5 Q27 3 42 6 Q45 12 43 21 Q37 24 32 19 Q27 24 22 21 Q18 17 13 18 Q10 13 15 5 Z"
          fill="#dfd6be"
          stroke="#8ea885"
          stroke-width="0.8"
        />
        <path d="M6 10 Q9 8 10 12 Q8 15 5 13 Z" fill="#dfd6be" />
      {:else if id === 'pangea'}
        <path
          d="M9 12 Q14 4 26 5 Q38 6 41 14 Q40 22 29 24 Q18 25 11 20 Q7 16 9 12 Z"
          fill="#dfd6be"
          stroke="#8ea885"
          stroke-width="0.8"
        />
        <path d="M16 14 Q24 9 33 15" fill="none" stroke="#8c9e7a" stroke-width="1.6" stroke-linecap="round" />
      {:else if id === 'archipelago'}
        <path d="M6 19 Q9 16 12 18 Q11 22 7 21 Z" fill="#dfd6be" />
        <path d="M14 14 Q18 11 21 14 Q19 18 15 17 Z" fill="#dfd6be" />
        <path d="M23 10 Q27 8 30 11 Q28 15 24 13 Z" fill="#dfd6be" />
        <path d="M32 12 Q36 10 38 14 Q35 17 32 15 Z" fill="#dfd6be" />
        <path d="M38 18 Q41 17 43 20 Q40 23 38 21 Z" fill="#dfd6be" />
        <circle cx="25" cy="19" r="1.8" fill="#dfd6be" />
      {:else if id === 'shattered'}
        <path d="M5 6 L12 5 L14 10 L7 11 Z" fill="#dfd6be" />
        <path d="M17 4 L25 6 L23 11 L16 9 Z" fill="#dfd6be" />
        <path d="M29 5 L38 4 L40 9 L31 10 Z" fill="#dfd6be" />
        <path d="M8 14 L15 13 L17 19 L9 20 Z" fill="#dfd6be" />
        <path d="M20 13 L28 12 L29 18 L22 19 Z" fill="#dfd6be" />
        <path d="M33 13 L42 12 L43 18 L35 19 Z" fill="#dfd6be" />
        <path d="M13 22 L21 21 L22 25 L14 25 Z" fill="#dfd6be" />
        <path d="M27 21 L36 21 L35 25 L26 25 Z" fill="#dfd6be" />
      {:else if id === 'fractious'}
        <path d="M4 5 Q13 3 21 7 Q22 13 15 15 Q7 16 4 11 Z" fill="#dfd6be" />
        <path d="M26 6 Q36 3 44 8 Q43 15 35 15 Q27 14 26 6 Z" fill="#dfd6be" />
        <path d="M13 18 Q24 16 35 18 Q36 24 24 25 Q13 24 13 18 Z" fill="#dfd6be" />
      {:else if id === 'mediterranean'}
        <path
          d="M0 0 H48 V28 H0 V18 H7 Q12 22 25 22 Q39 21 41 14 Q39 7 25 7 Q12 7 7 11 H0 Z"
          fill="#dfd6be"
        />
        <path d="M21 12 Q24 11 26 14 Q23 16 21 14 Z" fill="#dfd6be" />
      {:else if id === 'peninsula'}
        <path
          d="M0 2 H18 Q22 8 31 13 Q39 17 37 22 Q32 24 24 19 Q16 14 10 19 L0 21 Z"
          fill="#dfd6be"
          stroke="#8ea885"
          stroke-width="0.8"
        />
        <circle cx="41" cy="22" r="2" fill="#dfd6be" />
      {:else if id === 'isthmus'}
        <path
          d="M0 2 H18 Q21 8 18 12 Q24 14 30 16 Q33 13 48 14 V26 H29 Q26 21 27 18 Q21 16 15 14 Q11 16 0 15 Z"
          fill="#dfd6be"
          stroke="#8ea885"
          stroke-width="0.7"
        />
      {:else if id === 'high-island'}
        <ellipse cx="24" cy="14" rx="14" ry="9.5" fill="#2d4d68" />
        <path
          d="M12 15 Q15 6 24 6 Q34 6 36 14 Q35 22 24 22 Q14 22 12 15 Z"
          fill="#dfd6be"
        />
        <path
          d="M18 16 L22 9 L25 13 L28 9 L31 16"
          fill="none"
          stroke="#6b7a5e"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      {:else if id === 'low-island'}
        <ellipse cx="24" cy="14" rx="15" ry="8.5" fill="#35687e" opacity="0.7" />
        <path
          d="M14 15 Q18 10 25 10 Q32 11 34 15 Q31 19 23 19 Q16 19 14 15 Z"
          fill="#e5dec8"
        />
      {:else if id === 'volcano'}
        <path
          d="M14 16 Q18 6 24 6 Q30 6 34 16 Q32 22 24 22 Q16 22 14 16 Z"
          fill="#dfd6be"
        />
        <circle cx="24" cy="13.5" r="3.2" fill="#7d6752" />
        <circle cx="24" cy="13.5" r="1.5" fill="#c96a3b" />
      {:else if id === 'atoll'}
        <ellipse cx="24" cy="14" rx="12" ry="7.8" fill="#357086" />
        <ellipse
          cx="24"
          cy="14"
          rx="10.5"
          ry="6.5"
          fill="none"
          stroke="#e5dec8"
          stroke-width="2.4"
          stroke-dasharray="7 2.6 5 2.4 8 3"
          stroke-linecap="round"
        />
        <ellipse cx="24" cy="14" rx="8" ry="4.5" fill="#2d5f78" />
      {/if}
    {/if}
  </svg>
{/snippet}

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
      onclick={() => (open = !open)}
    >
      {@render templateThumb(activeOption.id)}
      <span id="template-picker-value" class="trigger-name">{activeOption.label}</span>
      <span class="material-symbols-outlined trigger-chevron" aria-hidden="true">
        {open ? 'expand_less' : 'expand_more'}
      </span>
    </button>
  </div>

  {#if open}
    <div
      id="template-picker-listbox"
      data-testid="template-picker-listbox"
      role="listbox"
      aria-labelledby="template-picker-label"
      tabindex="-1"
      class="picker-gallery studio-scroller"
      onkeydown={onGalleryKeydown}
    >
      {#each LANDMASS_TEMPLATE_OPTIONS as opt (opt.id)}
        {@const active = store.template === opt.id}
        <button
          type="button"
          role="option"
          aria-selected={active}
          data-testid="template-option-{opt.id}"
          class="gallery-card"
          class:active
          onclick={() => selectOption(opt.id)}
        >
          {@render templateThumb(opt.id)}
          <span class="card-label">{opt.label}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .template-picker {
    display: grid;
    gap: 6px;
  }

  .picker-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }

  .field-label {
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
  }

  .picker-trigger {
    flex: 1;
    max-width: 204px;
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 4px 7px 4px 5px;
    cursor: pointer;
    text-align: left;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .picker-trigger:hover {
    border-color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .picker-trigger :global(.tpl-thumb) {
    width: 38px;
    height: 22px;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    flex-shrink: 0;
  }

  .trigger-name {
    flex: 1;
    font-size: 12.5px;
    font-weight: 550;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .trigger-chevron {
    color: var(--text-secondary);
  }

  .picker-gallery {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
    padding: 6px;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    border-radius: 7px;
    max-height: 274px;
    overflow-y: auto;
  }

  .gallery-card {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 5px 5px;
    background: var(--panel-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-subtle);
    border-radius: 5px;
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
    background: rgba(212, 180, 117, 0.16);
  }

  .gallery-card :global(.tpl-thumb) {
    width: 34px;
    height: 20px;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    flex-shrink: 0;
  }

  .card-label {
    font-size: 10.75px;
    font-weight: 550;
    line-height: 1.15;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
