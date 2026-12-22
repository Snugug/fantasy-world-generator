import { BUILT_IN_STYLES, type MapStyleSpec } from '../map-style/index.js';
import type { WorldStudioStore } from '../worldStore.svelte.js';
import {
  applyStyleOverrides,
  isWorldSettings,
  uiPanelsSlice,
  uiTravelSpeedsSlice,
  uiUnitsSlice,
  viewStyleSlice,
  worldSettingsSlice,
  type WorldSettings,
} from './slices/index.js';

/** The store's world settings in slice shape. */
export function worldSettingsOf(store: WorldStudioStore): WorldSettings {
  return {
    seed: store.worldSeed,
    template: store.template,
    formatId: store.formatId,
    orientation: store.orientation,
    rotationQuarterTurns: store.rotationQuarterTurns,
    landmassLocked: store.landmassLocked,
    landmassOrientation: store.landmassOrientation,
    flipHorizontal: store.flipHorizontal,
    flipVertical: store.flipVertical,
    mapWidthKm: store.mapWidthKm,
    climateBand: store.climateBand,
    temperatureOffsetC: store.temperatureOffsetC,
    targetCellCount: store.targetCellCount,
    polityCount: store.polityCount,
    settlementCount: store.settlementCount,
    transportTech: { ...store.transportTech },
    worldTone: store.worldTone,
  };
}

/**
 * Mirrors store fields into their slices for the lifetime of the store.
 * `atlasViewportDefault` is the viewport-derived atlas state; the slice keeps
 * `null` until the user moves away from it.
 */
export function mirrorStudioToSlices(store: WorldStudioStore, atlasViewportDefault: boolean): void {
  $effect.root(() => {
    $effect(() => {
      const next = worldSettingsOf(store);
      // Skip transient input states (e.g. an emptied seed field) so a reload never drops to defaults.
      if (!isWorldSettings(next)) return;
      if (JSON.stringify(next) !== JSON.stringify(worldSettingsSlice.value)) {
        worldSettingsSlice.set(next);
      }
    });
    $effect(() => {
      const { distanceUnit, tempUnit } = store;
      const cur = uiUnitsSlice.value;
      if (cur.distanceUnit !== distanceUnit || cur.tempUnit !== tempUnit) {
        uiUnitsSlice.set({ distanceUnit, tempUnit });
      }
    });
    $effect(() => {
      const { atlasExpanded, layersExpanded, atlasTab } = store;
      const cur = uiPanelsSlice.value;
      const atlas =
        cur.atlasExpanded === null && atlasExpanded === atlasViewportDefault ? null : atlasExpanded;
      if (
        cur.atlasExpanded !== atlas ||
        cur.layersExpanded !== layersExpanded ||
        cur.atlasTab !== atlasTab
      ) {
        uiPanelsSlice.update((p) => {
          p.atlasExpanded = atlas;
          p.layersExpanded = layersExpanded;
          p.atlasTab = atlasTab;
        });
      }
    });
    $effect(() => {
      const next = $state.snapshot(store.travelSpeedsKmh);
      if (JSON.stringify(next) !== JSON.stringify(uiTravelSpeedsSlice.value)) {
        uiTravelSpeedsSlice.set({ ...next });
      }
    });
  });
}

/** A built-in style with its saved layer overrides applied; prunes overrides for layers it no longer has. */
export function loadStyleWithOverrides(styleId: string): MapStyleSpec | null {
  const preset = BUILT_IN_STYLES.find((s) => s.id === styleId);
  if (!preset) return null;
  const saved = viewStyleSlice.value.layerVisibility[styleId];
  const { style, pruned } = applyStyleOverrides(preset, saved);
  if (saved && Object.keys(pruned).length !== Object.keys(saved).length) {
    viewStyleSlice.update((v) => {
      v.layerVisibility[styleId] = pruned;
    });
  }
  return style;
}

/** Records the current visibility of `layerIds` under `style`'s id. */
export function recordLayerVisibility(style: MapStyleSpec, layerIds: readonly string[]): void {
  if (layerIds.length === 0) return;
  viewStyleSlice.update((v) => {
    const perStyle = (v.layerVisibility[style.id] ??= {});
    for (const id of layerIds) {
      const layer = style.layers.find((l) => l.id === id);
      if (layer) perStyle[id] = layer.visible !== false;
    }
  });
}
