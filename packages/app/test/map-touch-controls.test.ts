import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  mapViewportViewOnCanvasClick,
  mapViewportViewOnLostPointerCapture,
  mapViewportViewOnPointerCancel,
  mapViewportViewOnPointerDown,
  mapViewportViewOnPointerMove,
  mapViewportViewOnPointerUp,
  TOUCH_SYMBOL_EXTRA_PAD_PX,
} from '../src/lib/components/MapViewport.view/map-viewport-view-pointer.js';
import type { MapViewportView } from '../src/lib/components/MapViewport.view/map-viewport-view.svelte.js';
import { computeInspectorAnchor } from '../src/lib/inspector/inspector-anchor.js';

function createHarnessViewport(
  store: Record<string, unknown>,
  canvasEl: HTMLCanvasElement,
  symbolQueries: Array<[number, number, number | undefined]>,
  hoveredSymbols: unknown[],
): MapViewportView {
  const activePointers = new Map<number, { x: number; y: number; pointerType: string }>();
  const self = {
    props: { store },
    canvasEl,
    activePointers,
    capturedPointers: new Set<number>(),
    isInteracting: false,
    activeLayer: { kind: 'realms' } as unknown,
    lastMatchedSelectionKey: 'prev',
    downClientX: 0,
    downClientY: 0,
    downPointerType: 'mouse',
    maxMoveDist: 0,
    hasPanned: false,
    hadMultiTouch: false,
    lastPointerGestureEndMs: 0,
    prevPinchMid: null as { x: number; y: number } | null,
    prevPinchDist: 0,
    schedulePaint: vi.fn(),
    findClickableSymbolAt: vi.fn((sx: number, sy: number, extraPadPx?: number) => {
      symbolQueries.push([sx, sy, extraPadPx]);
      return null;
    }),
    applyHoveredSymbol: vi.fn((sym: unknown) => hoveredSymbols.push(sym)),
    releasePointerIfCaptured: (pointerId: number) => {
      if (!self.capturedPointers.has(pointerId)) return;
      self.capturedPointers.delete(pointerId);
      canvasEl.releasePointerCapture(pointerId);
    },
    capturePinchBaseline: () => {
      const pts = Array.from(activePointers.values());
      if (pts.length >= 2) {
        self.prevPinchMid = { x: (pts[0]!.x + pts[1]!.x) * 0.5, y: (pts[0]!.y + pts[1]!.y) * 0.5 };
        self.prevPinchDist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
      } else {
        self.prevPinchMid = null;
        self.prevPinchDist = 0;
      }
    },
  } as unknown as MapViewportView;
  return self;
}

function makeTouchEventFactory(canvasEl: HTMLCanvasElement) {
  const makePointerEvent = (overrides: Partial<PointerEvent> = {}): PointerEvent =>
    ({
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      clientX: 110,
      clientY: 220,
      target: canvasEl,
      ...overrides,
    }) as PointerEvent;

  const makeClickEvent = (overrides: Partial<MouseEvent & { pointerType?: string }> = {}): MouseEvent =>
    ({
      detail: 1,
      button: 0,
      clientX: 110,
      clientY: 220,
      target: canvasEl,
      ...overrides,
    }) as MouseEvent;

  return { makePointerEvent, makeClickEvent };
}

function createHarness() {
  const panCalls: Array<[number, number]> = [];
  const zoomCalls: Array<[number, number, number]> = [];
  const inspectPlaceCalls: Array<[number, number, unknown, unknown]> = [];
  const inspectAtCalls: Array<[number, number]> = [];
  const symbolQueries: Array<[number, number, number | undefined]> = [];
  const hoveredSymbols: unknown[] = [];
  const capturedIds = new Set<number>();

  const canvasEl = {
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 390, height: 844 }),
    contains: (node: unknown) => node === canvasEl,
    setPointerCapture: vi.fn((id: number) => capturedIds.add(id)),
    releasePointerCapture: vi.fn((id: number) => capturedIds.delete(id)),
  } as unknown as HTMLCanvasElement;

  const renderer = {
    camera: {
      screenToLonLat: (sx: number, sy: number): [number, number] => [sx * 0.1, sy * 0.1],
      panPixels: (dx: number, dy: number) => panCalls.push([dx, dy]),
      zoomAtScreenPoint: (delta: number, sx: number, sy: number) => zoomCalls.push([delta, sx, sy]),
    },
  };

  const store = {
    cursorLon: 0,
    cursorLat: 0,
    getRenderer: () => renderer,
    onCameraMoved: vi.fn(),
    clearFocusedFeature: vi.fn(),
    inspectAt: vi.fn((lon: number, lat: number) => inspectAtCalls.push([lon, lat])),
    inspectPlace: vi.fn((lon: number, lat: number, feature?: unknown, opts?: unknown) =>
      inspectPlaceCalls.push([lon, lat, feature, opts]),
    ),
  };

  const self = createHarnessViewport(store, canvasEl, symbolQueries, hoveredSymbols);
  const { makePointerEvent, makeClickEvent } = makeTouchEventFactory(canvasEl);

  return {
    self,
    canvasEl,
    store,
    panCalls,
    zoomCalls,
    inspectPlaceCalls,
    inspectAtCalls,
    symbolQueries,
    hoveredSymbols,
    makePointerEvent,
    makeClickEvent,
  };
}

describe('MapViewport touch and pointer controls', () => {
  it('opens inspector on touch tap with realistic finger roll without panning the camera, anchored at touch-down', () => {
    const h = createHarness();
    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 2, clientX: 110, clientY: 220 }));
    // Finger rolls +7px, +6px (9.22px, exceeding old 6px mouse cutoff but under touch slop)
    mapViewportViewOnPointerMove(h.self, h.makePointerEvent({ pointerId: 2, clientX: 117, clientY: 226 }));
    // Lift-off shifts slightly more (+9px, +9px = 12.73px < 14px tap limit)
    mapViewportViewOnPointerUp(h.self, h.makePointerEvent({ pointerId: 2, clientX: 119, clientY: 229 }));

    expect(h.panCalls).toEqual([]);
    expect(h.store.onCameraMoved).not.toHaveBeenCalled();
    expect(h.inspectPlaceCalls).toHaveLength(1);
    // Evaluated at initial touch-down (110 - 10 = 100, 220 - 20 = 200 -> lon 10, lat 20)
    expect(h.inspectPlaceCalls[0]![0]).toBeCloseTo(10, 5);
    expect(h.inspectPlaceCalls[0]![1]).toBeCloseTo(20, 5);
    expect(h.symbolQueries[0]).toEqual([100, 200, TOUCH_SYMBOL_EXTRA_PAD_PX]);
  });

  it('pans smoothly on single-finger touch drag past threshold and suppresses trailing click', () => {
    const h = createHarness();
    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 3, clientX: 110, clientY: 220 }));
    mapViewportViewOnPointerMove(h.self, h.makePointerEvent({ pointerId: 3, clientX: 140, clientY: 240 }));
    mapViewportViewOnPointerUp(h.self, h.makePointerEvent({ pointerId: 3, clientX: 140, clientY: 240 }));
    mapViewportViewOnCanvasClick(h.self, h.makeClickEvent({ clientX: 140, clientY: 240, pointerType: 'touch' }));

    expect(h.panCalls.length).toBeGreaterThan(0);
    expect(h.store.onCameraMoved).toHaveBeenCalled();
    expect(h.inspectPlaceCalls).toEqual([]);
  });

  it('zooms and pans on two-finger pinch without opening inspector when fingers lift', () => {
    const h = createHarness();
    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 1, isPrimary: true, clientX: 100, clientY: 200 }));
    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 2, isPrimary: false, clientX: 200, clientY: 200 }));
    mapViewportViewOnPointerMove(h.self, h.makePointerEvent({ pointerId: 2, isPrimary: false, clientX: 260, clientY: 200 }));
    mapViewportViewOnPointerUp(h.self, h.makePointerEvent({ pointerId: 2, isPrimary: false, clientX: 260, clientY: 200 }));
    mapViewportViewOnPointerUp(h.self, h.makePointerEvent({ pointerId: 1, isPrimary: true, clientX: 100, clientY: 200 }));

    expect(h.zoomCalls.length).toBeGreaterThan(0);
    expect(h.inspectPlaceCalls).toEqual([]);
  });

  it('purges leaked zombie touch pointers when a new primary touch begins', () => {
    const h = createHarness();
    // Simulate a previous touch that never received pointerup/pointercancel
    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 10, isPrimary: true, clientX: 50, clientY: 50 }));

    // New primary touch tap should clear stale touch pointer 10 and still open inspector
    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 11, isPrimary: true, clientX: 160, clientY: 260 }));
    mapViewportViewOnPointerUp(h.self, h.makePointerEvent({ pointerId: 11, isPrimary: true, clientX: 160, clientY: 260 }));

    expect(h.self.activePointers.size).toBe(0);
    expect(h.self.hadMultiTouch).toBe(false);
    expect(h.inspectPlaceCalls).toHaveLength(1);
    expect(h.inspectPlaceCalls[0]![0]).toBeCloseTo(15, 5);
    expect(h.inspectPlaceCalls[0]![1]).toBeCloseTo(24, 5);
  });

  it('cleans up activePointers and interaction state on lostpointercapture and pointercancel', () => {
    const h = createHarness();
    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 7, clientX: 110, clientY: 220 }));
    h.self.capturedPointers.add(7);
    mapViewportViewOnLostPointerCapture(h.self, h.makePointerEvent({ pointerId: 7 }));

    expect(h.self.activePointers.size).toBe(0);
    expect(h.self.capturedPointers.size).toBe(0);
    expect(h.self.isInteracting).toBe(false);

    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 8, clientX: 110, clientY: 220 }));
    mapViewportViewOnPointerCancel(h.self, h.makePointerEvent({ pointerId: 8 }));
    expect(h.self.activePointers.size).toBe(0);
    expect(h.self.isInteracting).toBe(false);
  });

  it('opens inspector on fallback canvas click when no recent pointerup ran, and avoids double-inspecting after pointerup', () => {
    const h = createHarness();
    // Direct click without preceding pointerup (e.g. WebView/AT synthesized tap)
    mapViewportViewOnCanvasClick(h.self, h.makeClickEvent({ clientX: 130, clientY: 250, pointerType: 'touch' }));
    expect(h.inspectPlaceCalls).toHaveLength(1);
    expect(h.symbolQueries[0]).toEqual([120, 230, TOUCH_SYMBOL_EXTRA_PAD_PX]);

    // Normal pointer tap followed immediately by click only inspects once
    mapViewportViewOnPointerDown(h.self, h.makePointerEvent({ pointerId: 20, clientX: 150, clientY: 270 }));
    mapViewportViewOnPointerUp(h.self, h.makePointerEvent({ pointerId: 20, clientX: 150, clientY: 270 }));
    mapViewportViewOnCanvasClick(h.self, h.makeClickEvent({ clientX: 150, clientY: 270, pointerType: 'touch' }));
    expect(h.inspectPlaceCalls).toHaveLength(2);
  });

  it('preserves desktop mouse click precision, drag behavior, button filtering, and ignores stray touch hover moves', () => {
    const h = createHarness();

    // Non-primary mouse button is ignored
    mapViewportViewOnPointerDown(
      h.self,
      h.makePointerEvent({ pointerId: 1, pointerType: 'mouse', button: 2, clientX: 110, clientY: 220 }),
    );
    expect(h.self.activePointers.size).toBe(0);

    // Stray touch pointermove with no active pointer does not hover/inspect
    mapViewportViewOnPointerMove(
      h.self,
      h.makePointerEvent({ pointerId: 99, pointerType: 'touch', clientX: 120, clientY: 230 }),
    );
    expect(h.inspectAtCalls).toEqual([]);
    expect(h.hoveredSymbols).toEqual([]);

    // Mouse click (< 3px move) inspects with extraPadPx = 0
    mapViewportViewOnPointerDown(
      h.self,
      h.makePointerEvent({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 110, clientY: 220 }),
    );
    mapViewportViewOnPointerUp(
      h.self,
      h.makePointerEvent({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 111, clientY: 221 }),
    );
    expect(h.inspectPlaceCalls).toHaveLength(1);
    expect(h.symbolQueries[0]).toEqual([101, 201, 0]);

    // Mouse drag of 8px pans and does not inspect
    mapViewportViewOnPointerDown(
      h.self,
      h.makePointerEvent({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 110, clientY: 220 }),
    );
    mapViewportViewOnPointerMove(
      h.self,
      h.makePointerEvent({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 118, clientY: 220 }),
    );
    mapViewportViewOnPointerUp(
      h.self,
      h.makePointerEvent({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 118, clientY: 220 }),
    );
    expect(h.panCalls.length).toBeGreaterThan(0);
    expect(h.inspectPlaceCalls).toHaveLength(1);
  });
});

describe('FeatureInspector anchor placement and WebKit visibility invariants', () => {
  it('computes centered, viewport-clamped anchor coordinates and hides off-screen anchors', () => {
    expect(computeInspectorAnchor(null, 393, 695)).toBeNull();
    expect(computeInspectorAnchor([Number.NaN, 100], 393, 695)).toBeNull();

    // Centered 4x4 (0.25rem) anchor box on an in-viewport tap
    expect(computeInspectorAnchor([186, 318], 393, 695)).toEqual({
      left: 184,
      top: 316,
      visible: true,
    });

    // Near-edge label anchor (within 64px margin) stays visible and clamps inside [0..vw-4]
    expect(computeInspectorAnchor([-24, 318], 393, 695)).toEqual({
      left: 0,
      top: 316,
      visible: true,
    });
    expect(computeInspectorAnchor([420, 720], 393, 695)).toEqual({
      left: 389,
      top: 691,
      visible: true,
    });

    // Anchors panned beyond 64px off-screen hide the tethered popover
    expect(computeInspectorAnchor([-120, 318], 393, 695)?.visible).toBe(false);
    expect(computeInspectorAnchor([500, 318], 393, 695)?.visible).toBe(false);
    expect(computeInspectorAnchor([186, 800], 393, 695)?.visible).toBe(false);

    // Uninitialized/zero viewport keeps anchor visible at raw centered offset
    expect(computeInspectorAnchor([186, 318], 0, 0)).toEqual({
      left: 184,
      top: 316,
      visible: true,
    });
  });

  it('prevents WebKit anchor-visible strong hiding while keeping @supports fallback intact', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const inspectorCss = fs.readFileSync(
      path.resolve(testDir, '../src/lib/components/FeatureInspector.styles.css'),
      'utf8',
    );
    const mapInspectorCss = fs.readFileSync(
      path.resolve(testDir, '../src/lib/components/MapInspector.css'),
      'utf8',
    );

    expect(inspectorCss).not.toMatch(/position-visibility\s*:\s*anchors?-visible/);
    expect(inspectorCss).toMatch(/\.inspector-card\s*\{[^}]*position-visibility\s*:\s*always\s*;/s);
    expect(inspectorCss).toMatch(
      /@supports\s*\(position-area:\s*block-end\)\s*\{[^}]*\.inspector-card\s*\{[^}]*inset\s*:\s*auto\s*;/s,
    );
    expect(mapInspectorCss).toMatch(
      /\.inspect-anchor\s*\{[^}]*width\s*:\s*0\.25rem\s*;[^}]*height\s*:\s*0\.25rem\s*;/s,
    );
  });
});
