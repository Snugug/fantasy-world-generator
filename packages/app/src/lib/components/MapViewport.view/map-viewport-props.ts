// `FallbackComponent`, `MapViewportProps`, `pendingMapViewportProps`.
import type { WorldStudioStore } from '../../worldStore.svelte.js';

export type FallbackComponent = typeof import('../MapA11yFallbackOverlay.svelte').default;

/** What MapViewport.svelte is given. */
export type MapViewportProps = { store: WorldStudioStore };

/** The props of the MapViewport being made: set by `createMapViewportView` just before it makes one, read by the class as its first field. */
export const pendingMapViewportProps: { now: MapViewportProps | undefined } = { now: undefined };
