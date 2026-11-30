<script lang="ts">
  import type { BreadcrumbItem } from '../../inspector/inspector-model.js';

  let {
    items,
    onNavigate,
    unclaimedFallback = false,
  }: {
    items: readonly BreadcrumbItem[];
    onNavigate: (target: BreadcrumbItem['target']) => void;
    unclaimedFallback?: boolean;
  } = $props();

  const uid = $props.id();
  const popoverId = `crumb-popover-${uid}`;
  let popoverEl: HTMLElement | undefined = $state();
  let popoverOpen = $state(false);

  const collapsed = $derived(items.length >= 3);
  const middleItems = $derived(collapsed ? items.slice(1, -1) : []);

  function handleNavigate(target: BreadcrumbItem['target']): void {
    popoverEl?.hidePopover();
    onNavigate(target);
  }
</script>

{#if items.length > 0 || unclaimedFallback}
  <nav class="crumb-nav" aria-label="Breadcrumbs" data-testid="inspector-breadcrumbs">
    {#if items.length === 0}
      <p class="crumb-unclaimed">Unclaimed Frontier</p>
    {:else if collapsed}
      {@const first = items[0]!}
      {@const last = items[items.length - 1]!}
      <ol class="crumb-list">
        <li>
          <button type="button" class="crumb-link" onclick={() => handleNavigate(first.target)}>
            {first.label}
          </button>
        </li>
        <li>
          <button
            type="button"
            class="crumb-ellipsis"
            style:anchor-name="--crumb-ellipsis-{uid}"
            popovertarget={popoverId}
            aria-expanded={popoverOpen}
            aria-label="Show intermediate locations"
            title="Intermediate locations"
            data-testid="inspector-crumb-ellipsis"
          >
            …
          </button>
        </li>
        <li>
          <button type="button" class="crumb-link" onclick={() => handleNavigate(last.target)}>
            {last.label}
          </button>
        </li>
      </ol>
      <div
        id={popoverId}
        bind:this={popoverEl}
        popover="auto"
        class="crumb-popover"
        style:position-anchor="--crumb-ellipsis-{uid}"
        aria-label="Intermediate locations"
        data-testid="inspector-crumb-popover"
        ontoggle={(e) => {
          popoverOpen = e.newState === 'open';
        }}
      >
        <ol class="crumb-popover-list">
          {#each middleItems as item (item.id)}
            <li>
              <button
                type="button"
                class="crumb-popover-item"
                onclick={() => handleNavigate(item.target)}
              >
                {item.label}
              </button>
            </li>
          {/each}
        </ol>
      </div>
    {:else}
      <ol class="crumb-list">
        {#each items as item (item.id)}
          <li>
            <button type="button" class="crumb-link" onclick={() => handleNavigate(item.target)}>
              {item.label}
            </button>
          </li>
        {/each}
      </ol>
    {/if}
  </nav>
{/if}

<style>
  .crumb-nav {
    padding-bottom: 0.5rem;
    margin-bottom: 0.5rem;
    border-bottom: 1px solid var(--border-subtle);
  }

  .crumb-nav:has(+ :global(.terrain-foot)) {
    border-bottom: 0;
    padding-bottom: 0;
    margin-bottom: 0.75rem;
  }

  .crumb-unclaimed {
    margin: 0;
    font-size: 0.75rem;
    line-height: 1.35;
    color: var(--text-muted);
  }

  .crumb-list {
    display: block;
    margin: 0;
    padding: 0;
    list-style: none;
    line-height: 1.35;
    font-size: 0.75rem;
  }

  .crumb-list > li {
    display: inline;
  }

  .crumb-list > li + li::before {
    content: ' \203A  ' / '';
    color: var(--text-muted);
  }

  .crumb-link {
    display: inline;
    margin: 0;
    padding: 0;
    border: 0;
    min-height: 0;
    background: transparent;
    font: inherit;
    line-height: 1.35;
    color: var(--text-secondary);
    text-align: left;
    cursor: pointer;
    vertical-align: baseline;
  }

  .crumb-link:hover {
    color: var(--accent-brass-strong);
    text-decoration: underline;
    text-underline-offset: 0.25rem;
  }

  .crumb-link:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
    border-radius: 2px;
  }

  .crumb-ellipsis {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 1rem;
    min-height: 0;
    padding: 0 0.25rem;
    margin: 0;
    border: 0;
    border-radius: 3px;
    background: transparent;
    font: inherit;
    line-height: 1;
    color: var(--text-secondary);
    cursor: pointer;
    vertical-align: baseline;
  }

  .crumb-ellipsis:hover,
  .crumb-ellipsis[aria-expanded='true'] {
    background: rgba(212, 180, 117, 0.14);
    color: var(--accent-brass-strong);
  }

  .crumb-ellipsis:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 1px;
  }

  .crumb-popover {
    margin: 0;
    padding: 0.25rem;
    min-width: 9rem;
    max-width: 16rem;
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: 0.25rem;
    box-shadow: 0 0.5rem 1.5rem rgba(0, 0, 0, 0.45);
    color: var(--text-primary);
  }

  @supports (position-area: block-end) {
    .crumb-popover {
      inset: auto;
      margin: 0.25rem 0 0;
      position-area: block-end span-inline-end;
      position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    }
  }

  .crumb-popover-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 0.25rem;
  }

  .crumb-popover-item {
    width: 100%;
    padding: 0.25rem 0.5rem;
    border: 0;
    border-radius: 0.25rem;
    background: transparent;
    font: inherit;
    font-size: 0.75rem;
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
  }

  .crumb-popover-item:hover {
    background: rgba(212, 180, 117, 0.14);
    color: var(--accent-brass-strong);
  }

  .crumb-popover-item:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: -2px;
  }
</style>
