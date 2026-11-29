<script lang="ts">
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();
</script>

{#if !store.worldComplete}
  <!-- The map is shown before rail is planned; this stays, just above the scale bar, until the
       world is finished (owner, 2026-11-25: a toast here, not a card over the map). -->
  <div
    class="studio-panel transport-toast"
    data-testid="transport-pending"
    role="status"
    aria-label="Planning railways"
  >
    <span class="material-symbols-outlined toast-icon" aria-hidden="true">train</span>
    <span class="toast-text">Planning railways…</span>
    <span class="material-symbols-outlined toast-spinner" aria-hidden="true">progress_activity</span>
  </div>
{/if}

<style>
  .transport-toast {
    align-self: flex-start;
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    font-size: 0.75rem;
    line-height: 1.2;
    color: var(--text-primary);
    border-color: rgba(212, 180, 117, 0.42);
    user-select: none;
  }

  .toast-icon,
  .toast-spinner {
    font-size: 1.25rem;
    color: var(--accent-brass);
  }

  .toast-spinner {
    animation: toast-spin 1s linear infinite;
    will-change: transform;
  }

  @keyframes toast-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .toast-spinner {
      animation: none;
    }
  }
</style>
