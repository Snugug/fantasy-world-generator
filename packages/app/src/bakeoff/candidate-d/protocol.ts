import type {
  BakeoffCamera,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStepResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
} from '../types.js';

export type CandidateDPayload =
  | {
      type: 'init';
      canvas: OffscreenCanvas;
      widthCssPx: number;
      heightCssPx: number;
      dpr: number;
      world: BakeoffWorldConfig;
      styleId: BakeoffStyleId;
    }
  | { type: 'setStyle'; styleId: BakeoffStyleId }
  | { type: 'setCamera'; cam: BakeoffCamera }
  | { type: 'waitForSettled' }
  | { type: 'stepFrame'; cam: BakeoffCamera; waitGpuDone: boolean }
  | { type: 'captureRgba' }
  | { type: 'getStats' }
  | { type: 'dispose' };

export type CandidateDRequest = CandidateDPayload & { id: number };

export type CandidateDResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

export interface CandidateDResultMap {
  init: BakeoffInitResult;
  setStyle: void;
  setCamera: void;
  waitForSettled: { settleMs: number; frameCount: number };
  stepFrame: BakeoffStepResult;
  captureRgba: { width: number; height: number; rgba: Uint8Array };
  getStats: BakeoffFrameStats;
  dispose: void;
}
