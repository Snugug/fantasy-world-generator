// `WorldStudioStoreState2`.
import type { WorkerGenerationMode, WorkerRequest, WorkerResponse } from '../../worker/protocol.js';
import type { CityA11yCacheEntry, CityItemRef } from '../map-a11y/model.js';
import { mirrorStudioToSlices } from '../persistence/studio-session.svelte.js';
import { WorkerHost } from '../worker-host.js';
import { takeOrCreateWorldWorker } from '../world-worker-preload.js';
import { WorldStudioStoreState1 } from './world-studio-store-state1.svelte.js';

export interface PendingCaptureRgba {
  resolve: (value: { width: number; height: number; rgba: Uint8Array }) => void;
  reject: (err: Error) => void;
}

export interface PendingTemplatePreviews {
  resolve: (value: { width: number; height: number; rgba: Uint8Array }) => void;
  reject: (err: Error) => void;
}

/** The state of `WorldStudioStore` (2 of 2): its fields, as they were declared. */
export class WorldStudioStoreState2 extends WorldStudioStoreState1 {
  tileEpoch = 1;

  worldSeq = 0;

  pendingInitialCamera: { lon: number; lat: number; zoom: number } | null = null;

  /** Fingerprint of the world currently on screen; null until the first world arrives. */
  renderedFingerprint: string | null = null;

  /** Viewport-derived atlas default, used until the user toggles the atlas panel. */
  atlasViewportDefault = true;

  hitTestInFlight = false;

  minValidHitRequestId = 0;

  pendingHitCoords: { lon: number; lat: number } | null = null;

  pendingTileCount = $state(0);

  /** Incremented whenever the worker delivers a fresh visible-symbol snapshot. */
  visibleSymbolsVersion = $state(0);

  /**
   * The middle of `inspectableCapital`'s name where the map draws it (above, below or beside its
   * marker), once a frame on screen draws it; null while no name is drawn for it.
   */
  inspectableCapitalNameScreen = $derived.by((): [number, number] | null => {
    void [
      this.pendingTileCount,
      this.visibleSymbolsVersion,
      this.activeStyle,
      this.inspectableCapitalScreen,
    ];
    const target = this.inspectableCapital;
    const box = target ? this.renderer?.drawnNameBoxAt(target.lon, target.lat) : null;
    return box ? [(box.left + box.right) / 2, (box.top + box.bottom) / 2] : null;
  });

  prewarmedSettlementIds = new Set<number>();

  cityA11yCache = new Map<number, CityA11yCacheEntry>();

  cityA11yInFlight = new Set<number>();

  pendingCaptures = new Map<number, PendingCaptureRgba>();

  pendingTemplatePreviews = new Map<number, PendingTemplatePreviews>();

  renderScheduler: (() => void) | null = null;

  /** requestId of the latest generate/rescale/climate; older pipeline replies are ignored. */
  activePipelineRequestId = 0;
  /** The `editInPlace` request the studio waits on; -1 when none. */
  activeEditRequestId = -1;

  lastPipelineRequest: Extract<WorkerRequest, { type: WorkerGenerationMode }> | null = null;

  firstTilesTimer: ReturnType<typeof setTimeout> | null = null;

  /** Monotonic `frameSeq` of the active world's `renderFirstFrameOfWorld()` call; null when idle. */
  firstTilesTargetSeq: number | null = null;

  /** The last run rebuilt the world from its recipe (restore or replay) rather than a recorded request. */
  lastRunWasReplay = false;

  /** The message of the worker's last crash, for a restart that fails without a new report. */
  lastCrashMessage: string | null = null;

  static readonly FIRST_TILES_TIMEOUT_MS = 10_000;

  awaitingFirstPaint = false;
  /** Where to inspect once a new world's first tiles are painted (the map is shown first). */
  hoverAfterFirstTiles: { lon: number; lat: number } | null = null;

  workerReadyMarked = false;

  /** A world that finished before the canvas was attached; attachCanvas applies it. */
  generatedBeforeCanvas: Extract<WorkerResponse, { type: 'generated' }> | null = null;

  resolveWorkerStarted: () => void = () => {};

  /**
   * Resolves on the worker's first reply. Chrome needs an idle main thread to start
   * a worker, so optional main-thread work (template previews) waits for this.
   */
  readonly workerStarted = new Promise<void>((resolve) => (this.resolveWorkerStarted = resolve));

  constructor() {
    super();
    // The methods are declared further down the chain of classes: reached through the whole store.
    const store = this.self;
    store.init();
    mirrorStudioToSlices(store, this.atlasViewportDefault);
    this.worker = new WorkerHost(
      () => takeOrCreateWorldWorker(),
      {
        onMessage: (msg) => store.handleWorkerMessage(msg),
        onCrash: (message) => store.handleWorkerCrash(message),
      },
    );
    // Start now so generation overlaps mount and WebGL setup; attachCanvas applies the result.
    store.restoreWorld();
    void store.startSaves();
  }

  pendingCityItem: { settlementId: number; item: CityItemRef } | null = null;
}
