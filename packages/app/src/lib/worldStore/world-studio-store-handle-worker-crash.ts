// `worldStudioStoreHandleWorkerCrash`.
import { crashProgress } from '../pipeline-replies.js';
import type { WorldStudioStore } from './world-studio-store.js';

/** The worker died mid-request: show the error state (Retry restarts it) instead of hanging. */
export function worldStudioStoreHandleWorkerCrash(self: WorldStudioStore, message: string): void {
  self.resolveWorkerStarted();
  self.awaitingFirstPaint = false;
  self.clearFirstTilesTimer();
  self.lastCrashMessage = message;
  // A crash while idle still offers Retry: the world shown is gone with the worker.
  self.progress = crashProgress(self.progress, message, () => self.idleCrashProgress());
  self.isGenerating = false;
  // A world being finished is lost with the worker: the studio is free to build one again.
  self.incompleteRequestId = null;
  self.heldRequest = null;
  self.hitTestInFlight = false;
  self.resetTileQueues();
  self.cityA11yInFlight.clear();
  self.worldSeq++;
  self.religionsOverlayRequestedWorldSeq = 0;
  self.languagesOverlayRequestedWorldSeq = 0;
  self.culturesOverlayRequestedWorldSeq = 0;
  self.provincesOverlayRequestedWorldSeq = 0;
  self.municipalitiesOverlayRequestedWorldSeq = 0;
  self.volcanoesOverlayRequestedWorldSeq = 0;
  self.seismicOverlayRequestedWorldSeq = 0;
  self.cellsOverlayRequestedWorldSeq = 0;
  self.landUseOverlayRequestedWorldSeq = 0;
  self.errorMessage = message;
}
