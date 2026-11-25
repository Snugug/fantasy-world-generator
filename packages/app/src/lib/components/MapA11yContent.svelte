<script lang="ts">
  import type { CityA11yNode, MapA11yFeature, RealmA11yGroup } from '../map-a11y/model.js';

  let {
    groups,
    focusedFeature,
    htmlInCanvas,
    onFocusFeature,
    onActivateFeature,
    onFeatureKeyDown,
    onBadgeElChange,
    onNavElChange,
  }: {
    groups: readonly RealmA11yGroup[];
    focusedFeature: MapA11yFeature | null;
    htmlInCanvas: boolean;
    onFocusFeature: (feature: MapA11yFeature) => void;
    onActivateFeature: (feature: MapA11yFeature) => void;
    onFeatureKeyDown: (e: KeyboardEvent, feature: MapA11yFeature) => void;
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
  <!-- ARIA 1.3 allows aria-description globally; Svelte's bundled aria-query predates it. -->
  <!-- svelte-ignore a11y_role_supports_aria_props_implicit -->
  <button
    type="button"
    class="map-a11y-btn map-a11y-{feature.kind}-btn"
    class:is-focused={focusedFeature?.id === feature.id}
    tabindex="-1"
    aria-current={focusedFeature?.id === feature.id ? 'location' : undefined}
    data-testid="map-feature-{feature.id}"
    data-map-feature-id={feature.id}
    data-map-feature-kind={feature.kind}
    aria-description={feature.description}
    drawable={drawableAttr}
    onfocus={() => onFocusFeature(feature)}
    onclick={() => onActivateFeature(feature)}
    onkeydown={(e) => onFeatureKeyDown(e, feature)}
  >
    {feature.name}
  </button>
{/snippet}

{#snippet streetList(cityNode: CityA11yNode)}
  <ul class="map-a11y-list" aria-label="{cityNode.feature.name} districts and landmarks">
    {#each cityNode.wards as ward (ward.id)}
      <li>
        {@render featureButton(ward)}
      </li>
    {/each}
    {#each cityNode.landmarks as lm (lm.id)}
      <li>
        {@render featureButton(lm)}
      </li>
    {/each}
  </ul>
{/snippet}

<h1 class="visually-hidden">Fantasy World Map</h1>

<nav
  bind:this={navEl}
  class="map-a11y-nav"
  aria-label="Map locations"
  data-testid="map-a11y-nav"
>
  <ul class="map-a11y-list" aria-label="Realms" data-testid="map-a11y-list">
    {#each groups as group (group.key)}
      {#if group.realm}
        {@const realm = group.realm}
        <li class="map-a11y-realm-item">
          {@render featureButton(realm)}

          {#if group.cities.length > 0}
            <ul class="map-a11y-list" aria-label="{realm.name} settlements">
              {#each group.cities as cityNode (cityNode.feature.id)}
                {@const city = cityNode.feature}
                {@const hasStreet = cityNode.wards.length > 0 || cityNode.landmarks.length > 0}
                <li class="map-a11y-city-item">
                  {@render featureButton(city)}

                  {#if hasStreet}
                    {@render streetList(cityNode)}
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </li>
      {:else}
        {#each group.cities as cityNode (cityNode.feature.id)}
          {@const city = cityNode.feature}
          {@const hasStreet = cityNode.wards.length > 0 || cityNode.landmarks.length > 0}
          <li class="map-a11y-city-item">
            {@render featureButton(city)}

            {#if hasStreet}
              {@render streetList(cityNode)}
            {/if}
          </li>
        {/each}
      {/if}
    {/each}
  </ul>
</nav>

{#if focusedFeature}
  <div
    bind:this={badgeEl}
    class="map-focus-badge"
    class:is-realm={focusedFeature.kind === 'realm'}
    data-testid="map-focus-badge"
    data-feature-id={focusedFeature.id}
    data-feature-kind={focusedFeature.kind}
    aria-hidden="true"
    drawable={drawableAttr}
  >
    {#if focusedFeature.kind !== 'realm'}
      <span class="focus-reticle"></span>
    {/if}
    <span class="focus-pill">
      <span class="focus-title">{focusedFeature.name}</span>
      <span class="focus-subtitle">{focusedFeature.subtitle}</span>
    </span>
  </div>
{/if}

<style>
  .map-a11y-nav {
    position: absolute;
    top: 0;
    left: 0;
    margin: 0;
    padding: 0;
    pointer-events: none;
    user-select: text;
    -webkit-user-select: text;
  }

  .map-a11y-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .map-a11y-btn {
    display: inline-block;
    min-width: 1.5rem;
    min-height: 1.5rem;
    padding: 0.25rem 0.5rem;
    border: 0;
    background: transparent;
    color: transparent;
    font-size: 0.75rem;
    line-height: 1;
    white-space: nowrap;
    pointer-events: none;
    user-select: text;
    -webkit-user-select: text;
  }

  .map-a11y-btn::search-text {
    background-color: rgba(212, 180, 117, 0.88);
    color: #12161d;
  }

  .map-a11y-btn::search-text:current {
    background-color: #ffd166;
    color: #12161d;
  }

  .map-a11y-btn::selection {
    background: #ffd166;
    color: #12161d;
  }

  .map-a11y-btn:focus-visible {
    outline: none;
    box-shadow: none;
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
    box-shadow: 0 0 0 2px rgba(18, 22, 29, 0.94);
    background: rgba(212, 180, 117, 0.18);
  }

  .focus-pill {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    padding: 0.25rem 0.5rem;
    border-radius: 4px;
    border: 1px solid var(--accent-brass);
    background: rgba(18, 22, 29, 0.95);
    color: var(--text-primary);
    box-shadow: 0 2px 5px rgba(0, 0, 0, 0.65);
    white-space: nowrap;
  }

  .map-focus-badge.is-realm .focus-pill {
    border: 2px solid var(--accent-brass-strong);
    padding: 0.25rem 0.75rem;
    box-shadow: 0 0 0 2px rgba(18, 22, 29, 0.9), 0 2px 5px rgba(0, 0, 0, 0.7);
  }

  .map-focus-badge.is-realm .focus-title {
    font-size: 1rem;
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
