import type {
  ArchitecturalSphere,
  Culture,
  GeoBounds,
  LandmassTemplate,
  Language,
  MapFormatId,
  MapOrientation,
  Municipality,
  Polity,
  Province,
  Religion,
  RuralSite,
  Settlement,
  Volcano,
  WorldEdit,
  WorldGenerationParams,
  WorldMeta,
} from '@fantasy-maps/core';
import type {
  CityA11yLandmark,
  CityA11yWard,
  GenerationStage,
  GlyphAtlasMetrics,
  NaturalLandmarkSummary,
  PolityGeoSummary,
  TerritoryGeographySummary,
} from '@fantasy-maps/worldgen';
import type { HitTestResult } from '../lib/renderer/hit-types.js';

export type LoadStage =
  | GenerationStage
  | 'remap'
  | 'climate'
  | 'tile-pipeline'
  | 'spatial-index'
  | 'first-tiles';

/**
 * What a pipeline request is shown as in progress. Every pipeline request carries the whole target
 * settings, so the label never changes which world is built.
 */
export type WorkerGenerationMode = 'generate' | 'rescale' | 'recomputeClimate' | 'edit';

/** The settings a pipeline request builds its world from (with its `worldSeed`). */
export type GenerateParams = Partial<WorldGenerationParams>;

/** Active sheet settings that determine the landmass geometry and framing of template previews. */
export interface TemplatePreviewSheetSpec {
  seed: number;
  formatId: MapFormatId;
  orientation: MapOrientation;
  landmassOrientation: MapOrientation;
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  flipHorizontal: boolean;
  flipVertical: boolean;
  targetCellCount: number;
}

interface KeptUnder {
  /**
   * The recipe of the world this request builds (`generationKey`): the worker opens the world kept
   * under it if there is one, and keeps the world it builds under it. Unset: the world is not kept.
   */
  cacheKey?: string;
}

export type WorkerRequest =
  /** Build the world of `worldSeed` and `params`; `type` only labels progress. */
  | ({
      type: WorkerGenerationMode;
      requestId: number;
      worldSeed: number;
      params: GenerateParams;
      /** The recipe's hand edits (a canonical list); absent means none. */
      edits?: WorldEdit[];
    } & KeptUnder)
  /**
   * Open the finished world kept under `cacheKey`, the world of `worldSeed` and `params`: replies
   * `generated`, or `cacheMiss` when it is not kept.
   */
  | {
      type: 'restore';
      requestId: number;
      cacheKey: string;
      worldSeed: number;
      params: GenerateParams;
      /** The recipe's hand edits (a canonical list); absent means none. */
      edits?: WorldEdit[];
    }
  /**
   * Show the world on screen with the hand edits `edits`, without building it again: answered
   * `edited`, or `editRefused` when the world shown is not the one generated under `cacheKey`
   * (`generationKey`) or cannot be changed where it is.
   */
  | { type: 'editInPlace'; requestId: number; cacheKey: string; edits: WorldEdit[] }
  | {
      type: 'attachCanvas';
      canvas: OffscreenCanvas;
      widthCssPx: number;
      heightCssPx: number;
      dpr: number;
      styleId: string;
      visibilityMaskLo: number;
      visibilityMaskHi: number;
    }
  | {
      type: 'renderFrame';
      frameSeq: number;
      centerLon: number;
      centerLat: number;
      zoom: number;
      widthCssPx: number;
      heightCssPx: number;
      dpr: number;
      /** Set on the frame the page asks for on being given a new world, at that world's camera. */
      firstOfWorld?: true;
    }
  | { type: 'resize'; widthCssPx: number; heightCssPx: number; dpr: number; frameSeq?: number }
  | {
      type: 'setStyle';
      styleId: string;
      visibilityMaskLo: number;
      visibilityMaskHi: number;
      frameSeq?: number;
    }
  | { type: 'setLayerVisibility'; layerId: string; visible: boolean; frameSeq?: number }
  | { type: 'setVisibilityMask'; lo: number; hi: number; frameSeq?: number }
  | { type: 'setLayerOpacity'; layerId: string; opacity: number; frameSeq?: number }
  | { type: 'setPlanetRadiusMeters'; radiusMeters: number }
  | { type: 'setHighlightRing'; coords: Float64Array | null; frameSeq?: number }
  | { type: 'captureRgba'; requestId: number }
  | { type: 'hitTest'; requestId: number; lon: number; lat: number; zoom: number }
  | { type: 'requestCityA11y'; requestId: number; epoch: number; settlementId: number }
  | { type: 'invalidateRegion'; bounds: GeoBounds }
  | { type: 'invalidateSettlement'; settlementId: number; bounds?: GeoBounds }
  | { type: 'prewarmSettlement'; epoch: number; settlementId: number }
  | {
      type: 'renderTemplatePreviews';
      requestId: number;
      templates: readonly LandmassTemplate[];
      width: number;
      height: number;
      spec: TemplatePreviewSheetSpec;
      priority?: 'idle' | 'eager';
    };

export type {
  CityA11yLandmark,
  CityA11yWard,
  NaturalLandmarkKind,
  NaturalLandmarkSummary,
  PolityGeoSummary,
  TerritoryGeographySummary,
} from '@fantasy-maps/worldgen';

export interface WorldSummary {
  /** The world's meta; `finishEdits` are the renames it carries. */
  meta: WorldMeta;
  /** Indexes in the request's `edits` of the renames the world does not carry (absent: none asked). */
  orphanedEdits?: number[];
  polities: Polity[];
  provinces: Province[];
  municipalities: Municipality[];
  polityGeo: Record<number, PolityGeoSummary>;
  territoryGeography?: Record<string, TerritoryGeographySummary>;
  cultures: Culture[];
  architecturalSpheres: ArchitecturalSphere[];
  religions: Religion[];
  languages: Language[];
  /** Lookup of namebase id -> human-readable sound preset label (e.g. "Germanic"). */
  namebaseNames: Record<string, string>;
  hasTectonics: boolean;
  volcanoes: Volcano[];
  volcanoSacredReligionIds?: Record<number, number[]>;
  naturalLandmarks?: NaturalLandmarkSummary[];
  lakeNames?: Record<number, string>;
  lakeOutlines?: Record<number, number[][]>;
  ruralSites: RuralSite[];
  settlements: Settlement[];
  riverCount: number;
  routeCount: number;
  glyphAtlas: GlyphAtlasMetrics;
}

export type WorkerResponse =
  /** A world is built for display, with its rail, airships and teleportation. */
  | { type: 'generated'; requestId: number; summary: WorldSummary; mode?: WorkerGenerationMode }
  /** The world on screen now carries the names of an `editInPlace` request; nothing else changed. */
  | {
      type: 'edited';
      requestId: number;
      summary: Pick<WorldSummary, 'meta' | 'polities' | 'glyphAtlas' | 'orphanedEdits'>;
    }
  /** An `editInPlace` request was not carried out: the world must be built with its edits. */
  | { type: 'editRefused'; requestId: number }
  /** No world is kept under a `restore` request's key: it must be built. */
  | { type: 'cacheMiss'; requestId: number }
  /** The world asked for was kept from before and is being opened, not made. */
  | { type: 'madeBefore'; requestId: number }
  | { type: 'hitResult'; requestId: number; result: HitTestResult | null }
  | {
      type: 'cityA11y';
      requestId: number;
      epoch: number;
      settlementId: number;
      wards: CityA11yWard[];
      landmarks: CityA11yLandmark[];
    }
  | {
      type: 'progress';
      requestId: number;
      stage: LoadStage;
      phase: 'start' | 'end';
      elapsedMs: number;
    }
  | {
      type: 'frameRendered';
      frameSeq: number;
      pendingTiles: number;
      /** Remaining terrain RTT tiles (0 once the base map is drawn, even while lazy cities stream). */
      pendingTerrainTiles?: number;
      visibleSymbols?: Float32Array;
      /** Monotonic `frameSeq` whose camera produced `visibleSymbols` (even while fence is in flight). */
      symbolsFrameSeq?: number;
    }
  | { type: 'capturedRgba'; requestId: number; width: number; height: number; rgba: Uint8Array }
  | {
      type: 'templatePreviews';
      requestId: number;
      templates: readonly LandmassTemplate[];
      width: number;
      height: number;
      rgba: Uint8Array;
    }
  | { type: 'error'; requestId: number; message: string };
