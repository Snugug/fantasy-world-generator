<script lang="ts">
  import { STAGE_LABELS } from '../loading-progress.js';
  import type { LoadStage } from '../../worker/protocol.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  const TICK_MS = 100;

  const progress = $derived(store.progress);
  const isFull = $derived(progress?.mode === 'generate');
  const percent = $derived(progress ? Math.floor(progress.percent) : 0);
  const currentLabel = $derived(
    progress?.current ? `${STAGE_LABELS[progress.current]}…` : 'Preparing…',
  );
  const etaLabel = $derived(
    progress && progress.etaMs !== null && progress.error === null
      ? `~${Math.max(1, Math.ceil(progress.etaMs / 1000))}s left`
      : null,
  );
  const title = $derived(
    progress?.error
      ? 'The world could not be drawn'
      : isFull
        ? 'Forging your world'
        : 'Redrawing the map',
  );

  // Advance the bar with the clock between worker events, only while loading.
  $effect(() => {
    if (!store.loadingVisible) return;
    const id = setInterval(() => store.tickProgress(), TICK_MS);
    return () => clearInterval(id);
  });

  // Move focus to Retry when the error state appears; runs once per appearance of the button.
  let retryEl: HTMLButtonElement | undefined = $state();
  $effect(() => {
    retryEl?.focus();
  });

  function stageStatus(stage: LoadStage): keyof typeof STATUS_ICON {
    if (!progress) return 'pending';
    if (progress.done.has(stage)) return 'done';
    if (progress.current === stage) return 'current';
    return 'pending';
  }

  const STATUS_ICON = {
    done: 'check_circle',
    current: 'progress_activity',
    pending: 'radio_button_unchecked',
  } as const;
</script>

{#if progress}
  {#if isFull}
    <div class="loading-backdrop" data-testid="loading-backdrop" aria-hidden="true"></div>
  {/if}
  <div class="loading-anchor" class:full={isFull} class:compact={!isFull}>
    <section
      class="studio-panel loading-card"
      class:has-error={progress.error !== null}
      data-testid="loading-overlay"
      data-mode={progress.mode}
      data-stage={progress.current ?? ''}
      aria-labelledby="loading-title"
    >
      <header class="loading-head">
        {#if progress.error}
          <span class="material-symbols-outlined error-icon" aria-hidden="true">error</span>
        {:else}
          <span class="spinner" aria-hidden="true">
            <span class="spinner-ring"></span>
            <span class="material-symbols-outlined spinner-glyph">explore</span>
          </span>
        {/if}
        <div class="head-text">
          <h2 id="loading-title" class="loading-title">{title}</h2>
          {#if progress.error}
            <p class="error-message" role="alert">{progress.error}</p>
          {:else}
            <p class="current-stage" role="status" aria-live="polite">{currentLabel}</p>
          {/if}
        </div>
      </header>

      <ol class="stage-list" aria-label="Loading stages">
        {#each progress.stages as stage (stage)}
          {@const status = stageStatus(stage)}
          <li class="stage {status}" aria-current={status === 'current' ? 'step' : undefined}>
            <span class="material-symbols-outlined stage-icon" aria-hidden="true">
              {STATUS_ICON[status]}
            </span>
            <span class="stage-label">{STAGE_LABELS[stage]}</span>
          </li>
        {/each}
      </ol>

      {#if progress.error}
        <div class="error-actions">
          <button type="button" class="ghost-btn" onclick={() => store.dismissProgress()}>
            Dismiss
          </button>
          <button
            type="button"
            class="retry-btn"
            data-testid="loading-retry"
            bind:this={retryEl}
            onclick={() => store.retryGeneration()}
          >
            <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
            <span>Retry</span>
          </button>
        </div>
      {:else}
        <div class="progress-row">
          <progress
            class="progress-bar"
            max="100"
            value={percent}
            aria-label="Generation progress"
          ></progress>
          <span class="percent tabular">{percent}%</span>
          {#if etaLabel}
            <span class="eta tabular">{etaLabel}</span>
          {/if}
        </div>
      {/if}
    </section>
  </div>
{/if}

<style>
  @import './LoadingOverlay.1.css';
  @import './LoadingOverlay.2.css';
</style>
