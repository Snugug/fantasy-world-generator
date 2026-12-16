// `worldStudioStoreApplyGenerated`.
import type { WorkerResponse } from '../../worker/protocol.js';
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
  self.updateOverviewTiles(msg.summary.meta.bounds);
  self.hasStalePlaceholderTiles = false;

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
    self.builtSettings?.worldTone === self.worldTone &&
    msg.summary.meta.params.worldTone !== undefined
  ) {
    self.worldTone = msg.summary.meta.params.worldTone;
  }

  if (self.renderer) frameWorld(self, msg, prevBounds);
  afterWorldShown(self, msg);
}

/**
 * Uploads the world's atlas and frames the camera: kept across a Width or climate change, else
 * where the request asked, else fitted to the world.
 */
function frameWorld(self: WorldStudioStore, msg: Generated, prevBounds: GeoBounds | null): void {
  const renderer = self.renderer!;
  self.syncRendererTransportLayers();
  self.resetTileQueues();
  renderer.clearTiles();
  renderer.setPlanetRadiusMeters(msg.summary.meta.planetRadiusMeters);
  renderer.uploadGlyphAtlas(msg.summary.glyphAtlas);

  const isNonDestructiveReframe =
    (msg.mode === 'rescale' || msg.mode === 'recomputeClimate') &&
    prevBounds !== null &&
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

/** Inspects where the cursor stands, loads the overlays shown, and starts the first tiles. */
function afterWorldShown(self: WorldStudioStore, msg: Generated): void {
  const hoverTarget = self.pendingHitCoords ?? {
    lon: self.centerLon,
    lat: self.centerLat,
  };
  self.pendingHitCoords = null;
  self.cursorLon = hoverTarget.lon;
  self.cursorLat = hoverTarget.lat;
  self.inspectAt(hoverTarget.lon, hoverTarget.lat);

  if (self.renderer) {
    self.ensureReligionsOverlayLoaded();
    self.ensureLanguagesOverlayLoaded();
    self.ensureCulturesOverlayLoaded();
    self.ensureProvincesOverlayLoaded();
    self.ensureMunicipalitiesOverlayLoaded();
    self.ensureLandUseOverlayLoaded();
    self.ensureVisibleCityA11y();
    // Discover and dispatch visible tiles synchronously instead of gating on async `onpaint`
    // (which can stall 10s if hidden/occluded/dropped in HTML-in-Canvas mode).
    self.awaitingFirstPaint = false;
    self.renderer.renderFrame(performance.now());
    if (self.renderScheduler) {
      self.renderScheduler();
    }
  }
  self.renderedFingerprint = renderedWorldFingerprint(msg.summary.meta, self.builtSettings ?? worldSettingsOf(self));
  self.saveCamera();
  self.startFirstTiles();
}
