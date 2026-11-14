<script lang="ts">
  import { onMount } from 'svelte';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();
  let canvasEl: HTMLCanvasElement;
  let dragging = $state(false);
  let lastX = 0;
  let lastY = 0;
  let downX = 0;
  let downY = 0;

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
    store.attachCanvas(canvasEl);
    window.addEventListener('resize', syncCanvasSize);
    return () => window.removeEventListener('resize', syncCanvasSize);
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

  function onPointerDown(e: PointerEvent) {
    dragging = true;
    lastX = downX = e.clientX;
    lastY = downY = e.clientY;
    canvasEl.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent) {
    const r = store.getRenderer();
    if (!r) return;
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [lon, lat] = r.camera.screenToLonLat(sx, sy);
    store.cursorLon = lon;
    store.cursorLat = lat;

    if (dragging) {
      r.camera.panPixels(e.clientX - lastX, e.clientY - lastY);
      lastX = e.clientX;
      lastY = e.clientY;
      store.syncCameraFromRenderer();
      r.renderFrame(performance.now());
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    canvasEl.releasePointerCapture(e.pointerId);
    if (Math.hypot(e.clientX - downX, e.clientY - downY) < 4) {
      const r = store.getRenderer();
      if (!r) return;
      const rect = canvasEl.getBoundingClientRect();
      const [lon, lat] = r.camera.screenToLonLat(e.clientX - rect.left, e.clientY - rect.top);
      store.inspectAt(lon, lat);
    }
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const r = store.getRenderer();
    if (!r) return;
    const rect = canvasEl.getBoundingClientRect();
    const delta = -e.deltaY * 0.0022;
    r.camera.zoomAtScreenPoint(delta, e.clientX - rect.left, e.clientY - rect.top);
    store.syncCameraFromRenderer();
    r.renderFrame(performance.now());
  }
</script>

<canvas
  bind:this={canvasEl}
  data-testid="map-canvas"
  data-center-lon={store.centerLon.toFixed(4)}
  data-center-lat={store.centerLat.toFixed(4)}
  data-zoom={store.zoom.toFixed(3)}
  data-capital-screen-x={store.inspectableCapitalScreen
    ? store.inspectableCapitalScreen[0].toFixed(2)
    : undefined}
  data-capital-screen-y={store.inspectableCapitalScreen
    ? store.inspectableCapitalScreen[1].toFixed(2)
    : undefined}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onwheel={onWheel}
  style:cursor={dragging ? 'grabbing' : 'grab'}
  style="width: 100%; height: 100%; display: block;"
></canvas>
