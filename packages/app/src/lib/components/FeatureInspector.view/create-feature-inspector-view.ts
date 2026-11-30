// Makes the logic for one FeatureInspector. Apart from everything the class itself loads, so the class chain is whole before this runs.
import { pendingFeatureInspectorProps } from './active-drag.js';
import type { FeatureInspectorProps } from './active-drag.js';
import { FeatureInspectorView } from './feature-inspector-view.svelte.js';

/** The logic for one FeatureInspector, reading its props as they are now. */
export function createFeatureInspectorView(props: FeatureInspectorProps): FeatureInspectorView {
  pendingFeatureInspectorProps.now = props;
  return new FeatureInspectorView();
}
