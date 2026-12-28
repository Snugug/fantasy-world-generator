import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import { host, recordFrameSeq, scheduleIfReady } from './renderer-host.js';
import { updateCachedMaskBit } from './renderer-host-state.js';

const EMPTY_RING = new Float64Array(0);

export function handleResize(msg: Extract<WorkerRequest, { type: 'resize' }>): void {
  recordFrameSeq(msg.frameSeq);
  host.lastViewport = { widthCssPx: msg.widthCssPx, heightCssPx: msg.heightCssPx, dpr: msg.dpr };
  if (host.lastCamera) {
    host.lastCamera.widthCssPx = msg.widthCssPx;
    host.lastCamera.heightCssPx = msg.heightCssPx;
    host.lastCamera.dpr = msg.dpr;
  }
  host.engine?.resize(msg.widthCssPx, msg.heightCssPx, msg.dpr);
  scheduleIfReady();
}

export function handleSetStyle(msg: Extract<WorkerRequest, { type: 'setStyle' }>): void {
  recordFrameSeq(msg.frameSeq);
  host.currentStyleId = msg.styleId;
  host.currentMaskLo = msg.visibilityMaskLo >>> 0;
  host.currentMaskHi = msg.visibilityMaskHi >>> 0;
  host.pendingLayerOverrides.clear();
  host.pendingLayerOpacities.clear();
  if (!host.engine) return;
  host.engine.set_style(msg.styleId);
  host.engine.set_visibility_mask(host.currentMaskLo, host.currentMaskHi);
  scheduleIfReady();
}

export function handleSetLayerVisibility(
  msg: Extract<WorkerRequest, { type: 'setLayerVisibility' }>,
): void {
  recordFrameSeq(msg.frameSeq);
  updateCachedMaskBit(host, msg.layerId, msg.visible);
  if (host.engine) {
    host.engine.set_layer_visibility(msg.layerId, msg.visible);
    scheduleIfReady();
  } else {
    host.pendingLayerOverrides.set(msg.layerId, msg.visible);
  }
}

export function handleSetVisibilityMask(
  msg: Extract<WorkerRequest, { type: 'setVisibilityMask' }>,
): void {
  recordFrameSeq(msg.frameSeq);
  host.currentMaskLo = msg.lo >>> 0;
  host.currentMaskHi = msg.hi >>> 0;
  host.pendingLayerOverrides.clear();
  if (!host.engine) return;
  host.engine.set_visibility_mask(host.currentMaskLo, host.currentMaskHi);
  scheduleIfReady();
}

export function handleSetLayerOpacity(
  msg: Extract<WorkerRequest, { type: 'setLayerOpacity' }>,
): void {
  recordFrameSeq(msg.frameSeq);
  host.pendingLayerOpacities.set(msg.layerId, msg.opacity);
  if (!host.engine) return;
  host.engine.set_layer_opacity(msg.layerId, msg.opacity);
  scheduleIfReady();
}

export function handleSetPlanetRadiusMeters(
  msg: Extract<WorkerRequest, { type: 'setPlanetRadiusMeters' }>,
): void {
  host.pendingPlanetRadiusMeters = msg.radiusMeters;
  host.engine?.set_planet_radius_meters(msg.radiusMeters);
}

export function handleSetHighlightRing(
  msg: Extract<WorkerRequest, { type: 'setHighlightRing' }>,
): void {
  recordFrameSeq(msg.frameSeq);
  host.pendingHighlightRing = msg.coords;
  if (!host.engine) return;
  host.engine.set_highlight_ring(msg.coords ?? EMPTY_RING);
  scheduleIfReady();
}

export function handleInvalidateRegion(
  msg: Extract<WorkerRequest, { type: 'invalidateRegion' }>,
): void {
  if (!host.engine || !host.attachedState) return;
  const { minLon, minLat, maxLon, maxLat } = msg.bounds;
  host.engine.invalidate_region(minLon, minLat, maxLon, maxLat);
  scheduleIfReady();
}

export function handleInvalidateSettlement(
  msg: Extract<WorkerRequest, { type: 'invalidateSettlement' }>,
  settlementIdx: number,
): void {
  if (!host.engine || !host.attachedState) return;
  if (settlementIdx >= 0) host.engine.invalidate_settlement(settlementIdx);
  if (msg.bounds) {
    const { minLon, minLat, maxLon, maxLat } = msg.bounds;
    host.engine.invalidate_region(minLon, minLat, maxLon, maxLat);
  }
  scheduleIfReady();
}

export function handleCaptureRgba(msg: Extract<WorkerRequest, { type: 'captureRgba' }>): void {
  if (!host.engine || !host.attachedState) {
    const err: WorkerResponse = {
      type: 'error',
      requestId: msg.requestId,
      message: 'Renderer not ready for capture',
    };
    self.postMessage(err);
    return;
  }
  const { width, height, rgba } = host.engine.capture_rgba();
  const response: WorkerResponse = {
    type: 'capturedRgba',
    requestId: msg.requestId,
    width,
    height,
    rgba,
  };
  if (rgba.buffer instanceof ArrayBuffer) {
    self.postMessage(response, [rgba.buffer]);
  } else {
    self.postMessage(response);
  }
}
