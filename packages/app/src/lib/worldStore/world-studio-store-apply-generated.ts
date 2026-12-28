// `worldStudioStoreApplyGenerated`.
import type { WorkerResponse } from '../../worker/protocol.js';
import { keepsCameraInPlace } from '../loading-progress.js';
import { markLoad } from '../perf-marks.js';
import { renderedWorldFingerprint } from '../persistence/camera-restore.js';
import { worldSettingsOf } from '../persistence/studio-session.svelte.js';
import { routePipelineReply } from '../pipeline-replies.js';
import type { WorldStudioStore } from './world-studio-store.js';
import { clampLat, type GeoBounds } from '@fantasy-maps/core';

type Generated = Extract<WorkerResponse, { type: 'generated' }>;

/** A `generated` reply: the world of the request the studio waits on is shown. */
export function worldStudioStoreApplyGenerated(self: WorldStudioStore, msg: Generated): void {
  if (routePipelineReply(msg, self.pipelineRouting()) === 'ignore') return;
  if (!self.renderer) {
    // Before the canvas exists only the newest reply matters.
    self.generatedBeforeCanvas = msg;
    return;
  }
  markLoad('generated');
  self.worldSeq++;
  const prevBounds = self.summary ? { ...self.summary.meta.bounds } : null;
  self.isGenerating = false;
  self.summary = msg.summary;

  // The world's own rotation, unless a rotation not yet applied is waiting.
  if (self.builtSettings?.rotationQuarterTurns === self.rotationQuarterTurns) {
    if (msg.summary.meta.params.rotationQuarterTurns !== undefined) {
      self.rotationQuarterTurns = msg.summary.meta.params.rotationQuarterTurns;
    }
    if (msg.summary.meta.params.orientation !== undefined) {
      self.orientation = msg.summary.meta.params.orientation;
    }
  }
  if (
    self.builtSettings?.landmassOrientation === self.landmassOrientation &&
    msg.summary.meta.params.landmassOrientation !== undefined
  ) {
    self.landmassOrientation = msg.summary.meta.params.landmassOrientation;
  }
  if (self.builtSettings?.flipHorizontal === self.flipHorizontal) {
    self.flipHorizontal = msg.summary.meta.params.flipHorizontal ?? false;
  }
  if (self.builtSettings?.flipVertical === self.flipVertical) {
    self.flipVertical = msg.summary.meta.params.flipVertical ?? false;
  }
  if (
    self.builtSettings?.worldTone === self.worldTone &&
    msg.summary.meta.params.worldTone !== undefined
  ) {
    self.worldTone = msg.summary.meta.params.worldTone;
  }

  frameWorld(self, msg, prevBounds);
  afterWorldShown(self, msg);
}

/**
 * Syncs planet radius and frames the camera: kept across a Width or climate change, else
 * where the request asked, else fitted to the world.
 */
function frameWorld(self: WorldStudioStore, msg: Generated, prevBounds: GeoBounds | null): void {
  const renderer = self.renderer!;
  self.syncRendererTransportLayers();
  self.prewarmedSettlementIds.clear();
  renderer.setPlanetRadiusMeters(msg.summary.meta.planetRadiusMeters);

  const isNonDestructiveReframe =
    keepsCameraInPlace(msg.mode) && prevBounds !== null &&
    !self.frameNextWorldAfresh;
  self.frameNextWorldAfresh = false;

  if (isNonDestructiveReframe && prevBounds) {
    self.remapCameraAcrossBounds(prevBounds, msg.summary.meta.bounds);
  } else if (self.pendingInitialCamera) {
    const cam = self.pendingInitialCamera;
    self.pendingInitialCamera = null;
    renderer.camera.centerLon = cam.lon;
    renderer.camera.centerLat = clampLat(cam.lat);
    renderer.camera.zoom = cam.zoom;
  } else {
    renderer.camera.fitBoundsInInsets(msg.summary.meta.bounds, self.computeVisibleInsets());
  }
  self.syncCameraFromRenderer();
}

/** Inspects where the cursor stands, dispatches the first render frame, and starts first-tiles tracking. */
function afterWorldShown(self: WorldStudioStore, msg: Generated): void {
  const hoverTarget = self.pendingHitCoords ?? {
    lon: self.centerLon,
    lat: self.centerLat,
  };
  self.pendingHitCoords = null;
  self.cursorLon = hoverTarget.lon;
  self.cursorLat = hoverTarget.lat;

  // The frame is asked for before anything else is asked of the worker: a question put first
  // (what lies under the cursor, a town's accessible outline) would be answered first, and the
  // map would wait behind it.
  if (self.renderer) {
    self.pendingTileCount = 1;
    self.awaitingFirstPaint = true;
    const targetSeq = self.renderer.renderFirstFrameOfWorld();
    self.firstTilesTargetSeq = typeof targetSeq === 'number' && targetSeq > 0 ? targetSeq : null;
    self.startFirstTiles();
    if (self.renderScheduler) {
      self.renderScheduler();
    }
    self.ensureVisibleCityA11y();
    self.hoverAfterFirstTiles = hoverTarget;
  } else {
    self.firstTilesTargetSeq = null;
    self.startFirstTiles();
    self.inspectAt(hoverTarget.lon, hoverTarget.lat);
  }

  self.renderedFingerprint = renderedWorldFingerprint(
    msg.summary.meta,
    self.builtSettings ?? worldSettingsOf(self),
  );
  self.saveCamera();
}
