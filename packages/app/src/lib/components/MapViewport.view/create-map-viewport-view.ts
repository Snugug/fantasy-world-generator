// Makes the logic for one MapViewport. Kept apart from everything the class itself loads, so the class chain is whole before this runs.
import { type MapViewportProps, pendingMapViewportProps } from './map-viewport-props.js';
import { MapViewportView } from './map-viewport-view.svelte.js';

/** The logic for one MapViewport, reading its props as they are now. */
export function createMapViewportView(props: MapViewportProps): MapViewportView {
  pendingMapViewportProps.now = props;
  return new MapViewportView();
}
