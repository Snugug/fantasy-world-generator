<script lang="ts">
  import type { CityA11yNode, MapA11yFeature, RealmA11yGroup } from '../map-a11y/model.js';

  let {
    groups,
    focusedFeature,
    focusFrame = null,
    htmlInCanvas,
    onFocusFeature,
    onActivateFeature,
    onFeatureKeyDown,
    onBadgeElChange,
    onNavElChange,
  }: {
    groups: readonly RealmA11yGroup[];
    focusedFeature: MapA11yFeature | null;
    /** Size of the focused item's name as the map draws it, and whether the map is drawing it. */
    focusFrame?: { width: number; height: number; labelDrawn: boolean } | null;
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
    onkeyup={(e) => {
      // Space shows or hides the item's details (MapViewport.svelte); it must not also press the button.
      if (e.key === ' ') e.preventDefault();
    }}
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
  <!-- Where the map item with keyboard focus is: a ring on a town's marker, a frame round the name
       the map itself draws for a realm, ward or landmark. No second name: the map has it, and the
       inspector's header says what it is (owner, 2026-11-25). -->
  <div
    bind:this={badgeEl}
    class="map-focus-badge"
    class:is-realm={focusedFeature.kind === 'realm'}
    class:is-ward={focusedFeature.kind === 'ward'}
    data-testid="map-focus-badge"
    data-feature-id={focusedFeature.id}
    data-feature-kind={focusedFeature.kind}
    data-feature-name={focusedFeature.name}
    aria-hidden="true"
    drawable={drawableAttr}
  >
    {#if focusedFeature.kind === 'city' || focusedFeature.kind === 'rural-site'}
      <span class="focus-reticle"></span>
    {:else}
      {#if focusFrame?.labelDrawn}
        <span class="focus-frame" style:width="{focusFrame.width.toFixed(1)}px" style:height="{focusFrame.height.toFixed(1)}px"></span>
      {:else}
        <span class="focus-frame named">{focusedFeature.name}</span>
      {/if}
    {/if}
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

  /* The frame is the size of the name as the map draws it (map-label-box.ts), with room round it. */
  .focus-frame {
    display: block;
    box-sizing: content-box;
    padding: 0.25rem 0.5rem;
    border: 3px solid var(--accent-brass-strong);
    border-radius: 0.5rem;
    box-shadow: 0 0 0 2px rgba(18, 22, 29, 0.94);
    background: rgba(212, 180, 117, 0.12);
  }

  /* Where the map draws no name for the item (its labels are off, or not shown at this zoom), the frame carries it. */
  .focus-frame.named {
    background: rgba(18, 22, 29, 0.95);
    color: var(--text-primary);
    font-family: var(--font-display);
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
  }

  .is-realm .focus-frame.named {
    font-size: 1rem;
  }

  @media (prefers-reduced-motion: reduce) {
    .map-focus-badge,
    .focus-reticle {
      transition: none;
      animation: none;
    }
  }
</style>
