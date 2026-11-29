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
  .loading-backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    background:
      radial-gradient(ellipse at center, rgba(18, 22, 29, 0.55) 0%, rgba(8, 10, 14, 0.88) 75%),
      rgba(10, 13, 18, 0.5);
    backdrop-filter: blur(0.25rem);
  }

  .loading-anchor {
    position: fixed;
    z-index: 101;
    left: 50%;
    transform: translateX(-50%);
    width: 24rem;
    max-width: calc(100% - 2rem);
    pointer-events: none;
  }

  .loading-anchor.full {
    top: 50%;
    transform: translate(-50%, -50%);
  }

  .loading-anchor.compact {
    top: 0.75rem;
    width: 20rem;
    max-width: calc(100% - 2rem);
  }

  .loading-card {
    pointer-events: auto;
    position: relative;
    display: grid;
    gap: 1rem;
    padding: 1.25rem 1.5rem;
    border-color: rgba(212, 180, 117, 0.42);
    box-shadow:
      0 1rem 3rem rgba(3, 5, 9, 0.62),
      inset 0 0 0 1px rgba(212, 180, 117, 0.08);
  }

  /* Thin brass rule along the top edge, like a map's neatline. */
  .loading-card::before {
    content: '';
    position: absolute;
    top: 0;
    left: 1rem;
    right: 1rem;
    height: 0;
    border-top: 2px solid transparent;
    border-image: linear-gradient(90deg, transparent, var(--accent-brass), transparent) 1;
    opacity: 0.8;
  }

  .loading-card.has-error {
    border-color: var(--danger-border);
  }

  .loading-card.has-error::before {
    border-image: linear-gradient(90deg, transparent, var(--danger-border), transparent) 1;
  }

  .compact .loading-card {
    gap: 0.75rem;
    padding: 1rem;
  }

  .loading-head {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .head-text {
    min-width: 0;
    display: grid;
    gap: 0.25rem;
  }

  .loading-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.25rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .compact .loading-title {
    font-size: 1rem;
  }

  .current-stage {
    margin: 0;
    font-size: 0.75rem;
    color: var(--accent-brass);
  }

  .error-message {
    margin: 0;
    font-size: 0.75rem;
    color: var(--danger-text);
    overflow-wrap: anywhere;
  }

  .spinner {
    position: relative;
    flex-shrink: 0;
    width: 2.75rem;
    height: 2.75rem;
    display: grid;
    place-items: center;
  }

  .compact .spinner {
    width: 2.25rem;
    height: 2.25rem;
  }

  .spinner-ring {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2px solid rgba(212, 180, 117, 0.18);
    border-top-color: var(--accent-brass);
    border-right-color: var(--accent-brass-strong);
    animation: spin 1.1s linear infinite;
    will-change: transform;
  }

  .spinner-glyph {
    font-size: 1.25rem;
    color: var(--accent-brass);
  }

  .compact .spinner-glyph {
    font-size: 1.25rem;
  }

  .error-icon {
    font-size: 2.25rem;
    width: 2.25rem;
    height: 2.25rem;
    color: var(--danger-border);
  }

  .stage-list {
    list-style: none;
    margin: 0;
    padding: 0.75rem;
    display: grid;
    gap: 0.5rem;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 0.5rem;
  }

  .compact .stage-list {
    padding: 0.5rem 0.75rem;
    gap: 0.25rem;
  }

  .stage {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.75rem;
    color: var(--text-muted);
    transition: color 160ms ease;
  }

  .stage-icon {
    font-size: 1.25rem;
  }

  .stage.done {
    color: var(--text-secondary);
  }

  .stage.done .stage-icon {
    color: var(--accent-sage);
  }

  .stage.current {
    color: var(--text-primary);
    font-weight: 500;
  }

  .stage.current .stage-icon {
    color: var(--accent-brass);
    animation: spin 1s linear infinite;
    will-change: transform;
  }

  .progress-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    font-size: 0.75rem;
  }

  .progress-bar {
    flex: 1;
    min-width: 0;
    height: 0.5rem;
    appearance: none;
    -webkit-appearance: none;
    border: 1px solid var(--border-strong);
    border-radius: 99rem;
    background: var(--panel-inset);
    overflow: hidden;
  }

  .progress-bar::-webkit-progress-bar {
    background: var(--panel-inset);
    border-radius: 99rem;
  }

  .progress-bar::-webkit-progress-value {
    background: linear-gradient(90deg, #a98a52, var(--accent-brass) 60%, var(--accent-brass-strong));
    border-radius: 99rem;
  }

  .progress-bar::-moz-progress-bar {
    background: linear-gradient(90deg, #a98a52, var(--accent-brass) 60%, var(--accent-brass-strong));
    border-radius: 99rem;
  }

  .percent {
    min-width: 2.5rem;
    text-align: right;
    font-weight: 500;
    color: var(--text-primary);
  }

  .eta {
    color: var(--text-muted);
    white-space: nowrap;
  }

  .error-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  .retry-btn,
  .ghost-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 1rem;
    border-radius: 0.5rem;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
  }

  .retry-btn {
    border: 1px solid var(--accent-brass);
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
  }

  .retry-btn:hover {
    background: var(--accent-brass-strong);
  }

  .ghost-btn {
    border: 1px solid var(--border-strong);
    background: transparent;
    color: var(--text-secondary);
  }

  .ghost-btn:hover {
    color: var(--text-primary);
    border-color: var(--text-muted);
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .spinner-ring,
    .stage.current .stage-icon {
      animation: none;
    }
  }
</style>
