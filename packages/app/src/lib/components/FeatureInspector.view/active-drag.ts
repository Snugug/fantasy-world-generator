// `ActiveDrag`, `Subject`, `FeatureInspectorProps`, `pendingFeatureInspectorProps`.
import type { Point } from '../../inspector-drag.js';
import type { MapA11yFeature } from '../../map-a11y/model.js';
import type { WorldStudioStore } from '../../worldStore.svelte.js';
import type { HitTestResult } from '@fantasy-maps/tiles';

export interface ActiveDrag {
  pointerId: number;
  captureTarget: HTMLElement;
  fromHandle: boolean;
  startX: number;
  startY: number;
  originLeft: number;
  originTop: number;
  baseLeft: number;
  baseTop: number;
  currentLeft: number;
  currentTop: number;
  width: number;
  height: number;
  vpWidth: number;
  vpHeight: number;
  moved: boolean;
}

export type Subject = {
  kind: 'realm' | 'settlement' | 'street' | 'rural-site' | 'line' | 'volcano' | 'ground';
  icon: string;
  title: string;
  kicker: string | null;
  /** The ward it stands in (a landmark or building), or its land use (a ward). */
  ward: { id: string; name: string } | null;
  landUse: string | null;
};

/** What FeatureInspector.svelte is given. */
export type FeatureInspectorProps = {
    store: WorldStudioStore;
    hit: HitTestResult | null;
    /** The map item the inspector was opened on from the keyboard, if it was. */
    feature?: MapA11yFeature | null;
    onclose: () => void;
    onkeydown?: (e: KeyboardEvent) => void;
    /** The place has the keyboard focus badge on it (a ring with a name pill below): open clear of it. */
    clearBadge?: boolean;
    customPos?: Point | null;
    onPositionChange?: (pos: Point) => void;
    onResetPosition?: () => void;
    onAnnounceMove?: (message: string) => void;
    el?: HTMLElement;
  };

/** The props of the FeatureInspector being made: set by `createFeatureInspectorView` just before it makes one, read by the class as its first field. */
export const pendingFeatureInspectorProps: { now: FeatureInspectorProps | undefined } = { now: undefined };
