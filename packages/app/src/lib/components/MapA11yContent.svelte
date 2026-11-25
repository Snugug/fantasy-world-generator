<script lang="ts">
  import type { Action } from 'svelte/action';
  import type { CityA11yNode, MapA11yFeature, RealmA11yGroup } from '../map-a11y/model.js';

  let {
    groups,
    focusedFeature,
    activeTreeItemId,
    collapsedRealmIds,
    htmlInCanvas,
    onFocusFeature,
    onActivateFeature,
    onTreeKeyDown,
    onRealmBeforeMatch,
    onBadgeElChange,
    onNavElChange,
  }: {
    groups: readonly RealmA11yGroup[];
    focusedFeature: MapA11yFeature | null;
    activeTreeItemId: string | null;
    collapsedRealmIds: ReadonlySet<string>;
    htmlInCanvas: boolean;
    onFocusFeature: (feature: MapA11yFeature) => void;
    onActivateFeature: (feature: MapA11yFeature) => void;
    onTreeKeyDown: (e: KeyboardEvent, feature: MapA11yFeature) => void;
    onRealmBeforeMatch: (realmId: string) => void;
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

  const rootOffsets = $derived.by(() => {
    const map = new Map<string, number>();
    let offset = 0;
    for (const group of groups) {
      map.set(group.key, offset);
      offset += group.realm ? 1 : group.cities.length;
    }
    return { map, total: offset };
  });

  interface UntilFoundParams {
    hidden: boolean;
    onBeforeMatch: () => void;
  }

  const untilFound: Action<HTMLElement, UntilFoundParams> = (node, params) => {
    let current = params;
    const sync = (isHidden: boolean) => {
      if (isHidden) {
        node.setAttribute('hidden', 'until-found');
      } else {
        node.removeAttribute('hidden');
      }
    };
    const handleBeforeMatch = () => {
      current.onBeforeMatch();
    };
    sync(current.hidden);
    node.addEventListener('beforematch', handleBeforeMatch);
    return {
      update(next) {
        current = next;
        sync(current.hidden);
      },
      destroy() {
        node.removeEventListener('beforematch', handleBeforeMatch);
      },
    };
  };
</script>

{#snippet featureButton(
  feature: MapA11yFeature,
  level: 1 | 2 | 3,
  posInSet: number,
  setSize: number,
  expandable: boolean,
  isExpanded: boolean,
)}
  <!-- ARIA 1.3 allows aria-description globally; Svelte's bundled aria-query flags it on treeitem. -->
  <!-- svelte-ignore a11y_role_supports_aria_props -->
  <button
    type="button"
    role="treeitem"
    class="map-a11y-btn map-a11y-{feature.kind}-btn"
    class:is-focused={focusedFeature?.id === feature.id}
    tabindex={activeTreeItemId === feature.id ? 0 : -1}
    aria-level={level}
    aria-posinset={posInSet}
    aria-setsize={setSize}
    aria-selected={focusedFeature?.id === feature.id}
    aria-expanded={expandable ? isExpanded : undefined}
    data-testid="map-feature-{feature.id}"
    data-map-feature-id={feature.id}
    data-map-feature-kind={feature.kind}
    aria-description={feature.description}
    drawable={drawableAttr}
    onfocus={() => onFocusFeature(feature)}
    onclick={() => onActivateFeature(feature)}
    onkeydown={(e) => onTreeKeyDown(e, feature)}
  >
    {feature.name}
  </button>
{/snippet}

{#snippet streetList(cityNode: CityA11yNode, streetLevel: 2 | 3)}
  {@const streetCount = cityNode.wards.length + cityNode.landmarks.length}
  <ul role="group" class="map-a11y-list" aria-label="{cityNode.feature.name} districts and landmarks">
    {#each cityNode.wards as ward, wardIdx (ward.id)}
      <li role="none">
        {@render featureButton(ward, streetLevel, wardIdx + 1, streetCount, false, false)}
      </li>
    {/each}
    {#each cityNode.landmarks as lm, lmIdx (lm.id)}
      <li role="none">
        {@render featureButton(
          lm,
          streetLevel,
          cityNode.wards.length + lmIdx + 1,
          streetCount,
          false,
          false,
        )}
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
  <ul
    role="tree"
    aria-label="Map locations"
    aria-describedby="map-tree-help"
    class="map-a11y-list"
    data-testid="map-a11y-tree"
  >
    {#each groups as group (group.key)}
      {@const groupRootOffset = rootOffsets.map.get(group.key) ?? 0}
      {#if group.realm}
        {@const realm = group.realm}
        {@const hasCities = group.cities.length > 0}
        {@const isRealmCollapsed = hasCities && collapsedRealmIds.has(realm.id)}
        <li role="none" class="map-a11y-realm-item">
          {@render featureButton(
            realm,
            1,
            groupRootOffset + 1,
            rootOffsets.total,
            hasCities,
            hasCities && !isRealmCollapsed,
          )}

          {#if hasCities}
            <ul
              role="group"
              class="map-a11y-list"
              aria-label="{realm.name} settlements"
              use:untilFound={{
                hidden: isRealmCollapsed,
                onBeforeMatch: () => onRealmBeforeMatch(realm.id),
              }}
            >
              {#each group.cities as cityNode, cityIdx (cityNode.feature.id)}
                {@const city = cityNode.feature}
                {@const cityExpanded =
                  cityNode.wards.length > 0 || cityNode.landmarks.length > 0}
                <li role="none" class="map-a11y-city-item">
                  {@render featureButton(
                    city,
                    2,
                    cityIdx + 1,
                    group.cities.length,
                    true,
                    cityExpanded,
                  )}

                  {#if cityExpanded}
                    {@render streetList(cityNode, 3)}
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </li>
      {:else}
        {#each group.cities as cityNode, cityIdx (cityNode.feature.id)}
          {@const city = cityNode.feature}
          {@const cityExpanded = cityNode.wards.length > 0 || cityNode.landmarks.length > 0}
          <li role="none" class="map-a11y-city-item">
            {@render featureButton(
              city,
              1,
              groupRootOffset + cityIdx + 1,
              rootOffsets.total,
              true,
              cityExpanded,
            )}

            {#if cityExpanded}
              {@render streetList(cityNode, 2)}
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
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    user-select: text;
    -webkit-user-select: text;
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
