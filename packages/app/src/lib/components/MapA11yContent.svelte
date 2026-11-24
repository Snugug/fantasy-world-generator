<script lang="ts">
  import type { MapA11yFeature, RealmA11yGroup } from '../map-a11y/model.js';

  let {
    groups,
    focusedFeature,
    htmlInCanvas,
    onFocusFeature,
    onActivateFeature,
    onBadgeElChange,
    onNavElChange,
  }: {
    groups: readonly RealmA11yGroup[];
    focusedFeature: MapA11yFeature | null;
    htmlInCanvas: boolean;
    onFocusFeature: (feature: MapA11yFeature) => void;
    onActivateFeature: (feature: MapA11yFeature) => void;
    onBadgeElChange?: (el: HTMLElement | null) => void;
    onNavElChange?: (el: HTMLElement | null) => void;
  } = $props();

  let badgeEl: HTMLDivElement | undefined = $state();
  let navEl: HTMLElement | undefined = $state();

  $effect(() => {
    onBadgeElChange?.(badgeEl ?? null);
  });

  $effect(() => {
    onNavElChange?.(navEl ?? null);
  });

  const drawableAttr = $derived(htmlInCanvas ? '' : undefined);
</script>

{#snippet featureButton(feature: MapA11yFeature)}
  <!-- ARIA 1.3 allows aria-description globally; Svelte's bundled aria-query flags it on button. -->
  <!-- svelte-ignore a11y_role_supports_aria_props_implicit -->
  <button
    type="button"
    class="map-a11y-btn map-a11y-{feature.kind}-btn"
    class:is-focused={focusedFeature?.id === feature.id}
    data-testid="map-feature-{feature.id}"
    data-map-feature-id={feature.id}
    data-map-feature-kind={feature.kind}
    aria-description={feature.description}
    drawable={drawableAttr}
    onfocus={() => onFocusFeature(feature)}
    onclick={() => onActivateFeature(feature)}
  >
    {feature.name}
  </button>
{/snippet}

<h1 class="visually-hidden">Fantasy World Map</h1>

<a
  href="#studio-controls-start"
  class="map-skip-link visually-hidden"
  data-testid="map-skip-link"
  drawable={drawableAttr}
>
  Skip map locations to studio controls
</a>

<nav
  bind:this={navEl}
  class="map-a11y-nav"
  aria-label="Map locations"
  data-testid="map-a11y-nav"
>
  <ul role="list" class="map-a11y-list">
    {#each groups as group (group.key)}
      <li class="map-a11y-realm-item">
        {#if group.realm}
          {@render featureButton(group.realm)}
        {:else}
          <span class="map-a11y-group-label">{group.label}</span>
        {/if}

        {#if group.cities.length > 0}
          <ul role="list" class="map-a11y-list">
            {#each group.cities as cityNode (cityNode.feature.id)}
              {@const city = cityNode.feature}
              <li class="map-a11y-city-item">
                {@render featureButton(city)}

                {#if cityNode.wards.length > 0 || cityNode.landmarks.length > 0}
                  <ul role="list" class="map-a11y-list" aria-label="{city.name} districts and landmarks">
                    {#each cityNode.wards as ward (ward.id)}
                      <li>{@render featureButton(ward)}</li>
                    {/each}
                    {#each cityNode.landmarks as lm (lm.id)}
                      <li>{@render featureButton(lm)}</li>
                    {/each}
                  </ul>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </li>
    {/each}
  </ul>
</nav>

{#if focusedFeature}
  <div
    bind:this={badgeEl}
    class="map-focus-badge"
    data-testid="map-focus-badge"
    data-feature-id={focusedFeature.id}
    data-feature-kind={focusedFeature.kind}
    aria-hidden="true"
    drawable={drawableAttr}
  >
    <span class="focus-reticle"></span>
    <span class="focus-pill">
      <span class="focus-title">{focusedFeature.name}</span>
      <span class="focus-subtitle">{focusedFeature.subtitle}</span>
    </span>
  </div>
{/if}

<style>
  .map-skip-link:focus,
  .map-skip-link:focus-visible {
    position: fixed;
    top: 0.75rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 60;
    padding: 0.5rem 1rem;
    border-radius: 4px;
    border: 2px solid var(--accent-brass);
    background: var(--panel-elevated);
    color: var(--text-primary);
    font-size: 0.75rem;
    font-weight: 600;
    text-decoration: none;
    pointer-events: auto;
    box-shadow: 0 2px 5px rgba(0, 0, 0, 0.55);
  }

  .map-a11y-nav {
    position: absolute;
    top: 0;
    left: 0;
    margin: 0;
    padding: 0;
    pointer-events: none;
  }

  .map-a11y-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .map-a11y-group-label {
    position: absolute;
    clip-path: inset(50%);
    overflow: hidden;
    width: 0.25rem;
    height: 0.25rem;
    white-space: nowrap;
  }

  .map-a11y-btn {
    display: inline-block;
    min-width: 1.5rem;
    min-height: 1.5rem;
    padding: 0.25rem 0.5rem;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
  }

  .map-a11y-btn:focus-visible {
    outline: 3px solid var(--accent-brass);
    outline-offset: 2px;
  }

  .map-focus-badge {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;
    padding: 0.25rem;
    pointer-events: none;
    user-select: none;
    width: max-content;
  }

  .focus-reticle {
    display: block;
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 99rem;
    border: 3px solid var(--accent-brass-strong);
    box-shadow: 0 0 0 2px rgba(18, 22, 29, 0.92);
    background: rgba(212, 180, 117, 0.16);
  }

  .focus-pill {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    padding: 0.25rem 0.5rem;
    border-radius: 4px;
    border: 1px solid var(--accent-brass);
    background: rgba(18, 22, 29, 0.94);
    color: var(--text-primary);
    box-shadow: 0 2px 5px rgba(0, 0, 0, 0.6);
    white-space: nowrap;
  }

  .focus-title {
    font-family: var(--font-display);
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1.2;
    color: var(--text-primary);
  }

  .focus-subtitle {
    font-family: var(--font-sans);
    font-size: 0.75rem;
    line-height: 1.2;
    color: var(--accent-brass);
  }

  @media (prefers-reduced-motion: reduce) {
    .map-focus-badge,
    .focus-reticle {
      transition: none;
      animation: none;
    }
  }
</style>
