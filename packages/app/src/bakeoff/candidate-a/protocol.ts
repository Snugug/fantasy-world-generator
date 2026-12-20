import type {
  BakeoffCamera,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
} from '../types.js';

export type CandidateAWorkerRequest =
  | {
      type: 'init';
      requestId: number;
      canvas: OffscreenCanvas;
      widthCssPx: number;
      heightCssPx: number;
      dpr: number;
      world: BakeoffWorldConfig;
      styleId: BakeoffStyleId;
    }
  | {
      type: 'setStyle';
      requestId: number;
      styleId: BakeoffStyleId;
    }
  | {
      type: 'setCamera';
      requestId: number;
      cam: BakeoffCamera;
    }
  | {
      type: 'waitForSettled';
      requestId: number;
    }
  | {
      type: 'stepFrame';
      requestId: number;
      cam: BakeoffCamera;
      waitGpuDone: boolean;
    }
  | {
      type: 'captureRgba';
      requestId: number;
    }
  | {
      type: 'getStats';
      requestId: number;
    }
  | {
      type: 'dispose';
      requestId: number;
    };

export type CandidateAWorkerResponse =
  | { type: 'initOk'; requestId: number; result: BakeoffInitResult }
  | { type: 'ok'; requestId: number }
  | { type: 'settled'; requestId: number; settleMs: number; frameCount: number }
  | { type: 'frame'; requestId: number; cpuMs: number; gpuDoneMs: number }
  | { type: 'rgba'; requestId: number; width: number; height: number; rgba: Uint8Array }
  | { type: 'stats'; requestId: number; stats: BakeoffFrameStats }
  | { type: 'error'; requestId: number; message: string };
