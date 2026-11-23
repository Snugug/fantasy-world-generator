<script lang="ts">
  import { onMount } from 'svelte';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();
  let canvasEl: HTMLCanvasElement;

  const activePointers = new Map<number, { x: number; y: number }>();
  let isInteracting = $state(false);
  let downClientX = 0;
  let downClientY = 0;
  let maxMoveDist = 0;
  let hadMultiTouch = false;
  let prevPinchMid: { x: number; y: number } | null = null;
  let prevPinchDist = 0;

  function syncCanvasSize() {
    if (!canvasEl) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvasEl.clientWidth || window.innerWidth;
    const h = canvasEl.clientHeight || window.innerHeight;
    canvasEl.width = Math.max(1, Math.floor(w * dpr));
    canvasEl.height = Math.max(1, Math.floor(h * dpr));
    const r = store.getRenderer();
    if (r) {
      r.camera.resize(w, h);
      store.syncCameraFromRenderer();
      r.renderFrame(performance.now());
    }
  }

  onMount(() => {
    syncCanvasSize();
    // WebGL setup is a main-thread long task, and Chrome starts the world worker only
    // once the main thread is idle, so attach after the worker is running (or 1s).
    let attached = false;
    const attach = () => {
      if (attached) return;
      attached = true;
      store.attachCanvas(canvasEl);
    };
    void store.workerStarted.then(attach);
    const fallback = setTimeout(attach, 1000);
    window.addEventListener('resize', syncCanvasSize);
    return () => {
      attached = true;
      clearTimeout(fallback);
      window.removeEventListener('resize', syncCanvasSize);
    };
  });

  $effect(() => {
    if (!store.hasAnimatedShader) return;
    let rafId = 0;
    const tick = (nowMs: number) => {
      const r = store.getRenderer();
      if (r) {
        r.renderFrame(nowMs);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  });

  function capturePinchBaseline() {
    const pts = Array.from(activePointers.values());
    if (pts.length >= 2) {
      const p1 = pts[0]!;
      const p2 = pts[1]!;
      prevPinchMid = {
        x: (p1.x + p2.x) * 0.5,
        y: (p1.y + p2.y) * 0.5,
      };
      prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    } else {
      prevPinchMid = null;
      prevPinchDist = 0;
    }
  }

  function onPointerDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      canvasEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointerId
    }

    if (activePointers.size === 1) {
      isInteracting = true;
      downClientX = e.clientX;
      downClientY = e.clientY;
      maxMoveDist = 0;
      hadMultiTouch = false;
      prevPinchMid = null;
      prevPinchDist = 0;
    } else if (activePointers.size >= 2) {
      isInteracting = true;
      hadMultiTouch = true;
      capturePinchBaseline();
    }
  }

  function onPointerMove(e: PointerEvent) {
    const r = store.getRenderer();
    if (!r) return;
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    // Hover path (mouse moving with 0 buttons pressed)
    if (!activePointers.has(e.pointerId)) {
      const [lon, lat] = r.camera.screenToLonLat(sx, sy);
      store.cursorLon = lon;
      store.cursorLat = lat;
      store.inspectAt(lon, lat);
      return;
    }

    const prev = activePointers.get(e.pointerId)!;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 1) {
      const moveFromDown = Math.hypot(e.clientX - downClientX, e.clientY - downClientY);
      if (moveFromDown > maxMoveDist) maxMoveDist = moveFromDown;

      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      if (dx !== 0 || dy !== 0) {
        r.camera.panPixels(dx, dy);
        store.onCameraMoved();
        r.renderFrame(performance.now());
      }
      const [lon, lat] = r.camera.screenToLonLat(sx, sy);
      store.cursorLon = lon;
      store.cursorLat = lat;
      store.inspectAt(lon, lat);
      return;
    }

    if (activePointers.size === 2) {
      hadMultiTouch = true;
      const pts = Array.from(activePointers.values());
      const p1 = pts[0]!;
      const p2 = pts[1]!;
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);

      if (prevPinchMid !== null && prevPinchDist > 4 && dist > 4) {
        const dx = midX - prevPinchMid.x;
        const dy = midY - prevPinchMid.y;
        if (dx !== 0 || dy !== 0) {
          r.camera.panPixels(dx, dy);
        }
        const zoomDelta = Math.log2(dist / prevPinchDist);
        if (Math.abs(zoomDelta) > 1e-5) {
          r.camera.zoomAtScreenPoint(zoomDelta, midX - rect.left, midY - rect.top);
        }
        store.onCameraMoved();
        r.renderFrame(performance.now());
      }

      prevPinchMid = { x: midX, y: midY };
      prevPinchDist = dist;
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);
    try {
      canvasEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }

    capturePinchBaseline();

    if (activePointers.size === 0) {
      isInteracting = false;
      const totalDist = Math.max(
        maxMoveDist,
        Math.hypot(e.clientX - downClientX, e.clientY - downClientY),
      );
      const r = store.getRenderer();
      if (r) {
        const rect = canvasEl.getBoundingClientRect();
        const [lon, lat] = r.camera.screenToLonLat(e.clientX - rect.left, e.clientY - rect.top);
        if (!hadMultiTouch && totalDist < 6) {
          store.centerAndBookmarkAt(lon, lat);
        } else {
          store.cursorLon = lon;
          store.cursorLat = lat;
          store.inspectAt(lon, lat);
        }
      }
    }
  }

  function onPointerCancel(e: PointerEvent) {
    activePointers.delete(e.pointerId);
    try {
      canvasEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    capturePinchBaseline();
    if (activePointers.size === 0) {
      isInteracting = false;
    }
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const r = store.getRenderer();
    if (!r) return;
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const delta = -e.deltaY * 0.0022;
    r.camera.zoomAtScreenPoint(delta, sx, sy);
    store.onCameraMoved();
    const [lon, lat] = r.camera.screenToLonLat(sx, sy);
    store.cursorLon = lon;
    store.cursorLat = lat;
    store.inspectAt(lon, lat);
    r.renderFrame(performance.now());
  }
</script>

<canvas
  bind:this={canvasEl}
  class="map-canvas"
  data-testid="map-canvas"
  aria-label="Interactive fantasy world map"
  data-center-lon={store.centerLon.toFixed(4)}
  data-center-lat={store.centerLat.toFixed(4)}
  data-zoom={store.zoom.toFixed(3)}
  data-pending-tiles={store.pendingTileCount}
  data-capital-screen-x={store.inspectableCapitalScreen
    ? store.inspectableCapitalScreen[0].toFixed(2)
    : undefined}
  data-capital-screen-y={store.inspectableCapitalScreen
    ? store.inspectableCapitalScreen[1].toFixed(2)
    : undefined}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointercancel={onPointerCancel}
  onwheel={onWheel}
  style:cursor={isInteracting ? 'grabbing' : 'grab'}
></canvas>

<style>
  .map-canvas {
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }
</style>
