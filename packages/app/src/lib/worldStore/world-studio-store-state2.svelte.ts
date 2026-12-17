// `WorldStudioStoreState2`.
import type { WorkerGenerationMode, WorkerRequest, WorkerResponse } from '../../worker/protocol.js';
import type { CityA11yCacheEntry, CityItemRef } from '../map-a11y/model.js';
import { mirrorStudioToSlices } from '../persistence/studio-session.svelte.js';
import { WorkerHost } from '../worker-host.js';
import { takeOrCreateWorldWorker } from '../world-worker-preload.js';
import { WorldStudioStoreState1 } from './world-studio-store-state1.svelte.js';
import type { TileCoord } from '@fantasy-maps/core';

/** The state of `WorldStudioStore` (2 of 2): its fields, as they were declared. */
export class WorldStudioStoreState2 extends WorldStudioStoreState1 {
  tileEpoch = 1;

  worldSeq = 0;

  religionsOverlayRequestedWorldSeq = 0;

  languagesOverlayRequestedWorldSeq = 0;

  culturesOverlayRequestedWorldSeq = 0;

  provincesOverlayRequestedWorldSeq = 0;

  municipalitiesOverlayRequestedWorldSeq = 0;

  seismicOverlayRequestedWorldSeq = 0;

  cellsOverlayRequestedWorldSeq = 0;

  landUseOverlayRequestedWorldSeq = 0;

  pendingInitialCamera: { lon: number; lat: number; zoom: number } | null = null;

  /** Fingerprint of the world currently on screen; null until the first world arrives. */
  renderedFingerprint: string | null = null;

  /** Viewport-derived atlas default, used until the user toggles the atlas panel. */
  atlasViewportDefault = true;

  hitTestInFlight = false;

  minValidHitRequestId = 0;

  pendingHitCoords: { lon: number; lat: number } | null = null;

  tileRequestQueue: TileCoord[] = [];

  queuedTileKeys = new Set<string>();

  inFlightVisibleCoords = new Map<string, TileCoord>();

  inFlightTileRequestIds = new Map<number, string>();

  inFlightTiles = 0;

  pendingTileCount = $state(0);

  /**
   * The middle of `inspectableCapital`'s name where the map draws it (above, below or beside its
   * marker), once a tile on screen draws it; null while no name is drawn for it.
   */
  inspectableCapitalNameScreen = $derived.by((): [number, number] | null => {
    void [this.pendingTileCount, this.activeStyle, this.inspectableCapitalScreen];
    const target = this.inspectableCapital;
    const box = target ? this.renderer?.drawnNameBoxAt(target.lon, target.lat) : null;
    return box ? [(box.left + box.right) / 2, (box.top + box.bottom) / 2] : null;
  });

  static readonly MAX_CONCURRENT_TILE_REQUESTS = 8;

  prefetchQueue: TileCoord[] = [];

  queuedPrefetchKeys = new Set<string>();

  inFlightPrefetchKeys = new Set<string>();

  static readonly MAX_CONCURRENT_PREFETCH_REQUESTS = 2;

  prefetchTimer: ReturnType<typeof setTimeout> | null = null;

  overviewTileKeys = new Set<string>();

  hasStalePlaceholderTiles = false;

  prewarmedSettlementIds = new Set<number>();

  tileRenderRafId: number | null = null;

  cityA11yCache = new Map<number, CityA11yCacheEntry>();

  cityA11yInFlight = new Set<number>();

  renderScheduler: (() => void) | null = null;

  /** requestId of the latest generate/rescale/climate; older pipeline replies are ignored. */
  activePipelineRequestId = 0;

  lastPipelineRequest: Extract<WorkerRequest, { type: WorkerGenerationMode }> | null = null;

  firstTilesTimer: ReturnType<typeof setTimeout> | null = null;

  /** The last run rebuilt the world from its recipe (restore or replay) rather than a recorded request. */
  lastRunWasReplay = false;

  /** The message of the worker's last crash, for a restart that fails without a new report. */
  lastCrashMessage: string | null = null;

  static readonly FIRST_TILES_TIMEOUT_MS = 10_000;

  awaitingFirstPaint = false;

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
