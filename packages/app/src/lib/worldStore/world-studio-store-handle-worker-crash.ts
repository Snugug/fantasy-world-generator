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
  self.hitTestInFlight = false;
  self.pendingTileCount = 0;
  self.prewarmedSettlementIds.clear();
  self.cityA11yInFlight.clear();
  for (const pending of self.pendingCaptures.values()) {
    pending.reject(new Error(message));
  }
  self.pendingCaptures.clear();
  for (const pending of self.pendingTemplatePreviews.values()) {
    pending.reject(new Error(message));
  }
  self.pendingTemplatePreviews.clear();
  self.worldSeq++;
  self.errorMessage = message;
}
