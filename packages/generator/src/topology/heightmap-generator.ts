// `HeightmapGenerator`.
import { invertSheetUvRotation } from '../mesh.js';
import { createNoise2D } from '../noise.js';
import { clamp, getBlobPower, getLinePower, GRID_DIM } from './get-blob-power.js';
import {
  heightmapGeneratorAddOneHillAtCell,
  heightmapGeneratorAddPit,
  heightmapGeneratorFindCanonicalCell,
  heightmapGeneratorInvert,
  heightmapGeneratorModify,
  heightmapGeneratorSculptAtollRing,
  heightmapGeneratorWalkCellSegment,
} from './heightmap-generator-add-one-hill-at-cell.js';
import {
  heightmapGeneratorAddPeninsulaSpine,
  heightmapGeneratorAddRange,
  heightmapGeneratorAddTrough,
  heightmapGeneratorExpandRidgeAlongSpine,
  heightmapGeneratorTraceJitteredSpine,
} from './heightmap-generator-expand-ridge-along-spine.js';
import {
  heightmapGeneratorApplyCoastalDetail,
  heightmapGeneratorMask,
  heightmapGeneratorMaskDirectional,
  heightmapGeneratorPreserveStraitAndIslands,
  heightmapGeneratorSmooth,
} from './heightmap-generator-mask.js';
import {
  heightmapGeneratorAddStrait,
  heightmapGeneratorCarveCrookedMediterraneanStrait,
  heightmapGeneratorStampIslandCluster,
} from './heightmap-generator-stamp-island-cluster.js';
import {
  decomposeAspectId,
  deriveSeed,
  getFormatLandscapeRatio,
  lonLatToMercatorNormalized,
  type MeshGraph,
  type Prng,
  type WorldMeta,
} from '@fantasy-maps/core';

export class HeightmapGenerator {
  readonly h: Float32Array;
  readonly rawNx: Float32Array;
  readonly rawNy: Float32Array;
  readonly mesh: MeshGraph;
  readonly meta: WorldMeta;
  readonly rng: Prng;
  readonly blobPower: number;
  readonly linePower: number;
  readonly landscapeRatio: number;
  readonly gridHints: Int32Array;
  readonly change: Float32Array;
  readonly stamp: Uint32Array;
  private runId: number = 0;
  flipX: boolean = false;
  flipY: boolean = false;
  hasData: boolean = false;
  readonly warpNoise: ReturnType<typeof createNoise2D>;
  readonly islandLandCells: number[] = [];
  readonly islandMoatCells: number[] = [];
  readonly straitChannelCells: number[] = [];

  constructor(mesh: MeshGraph, meta: WorldMeta, rng: Prng) {
    this.mesh = mesh;
    this.meta = meta;
    this.rng = rng;
    const n = mesh.cellCount;
    this.h = new Float32Array(n);
    this.change = new Float32Array(n);
    this.stamp = new Uint32Array(n);
    this.blobPower = getBlobPower(n);
    this.linePower = getLinePower(n);
    this.warpNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-coastal'));

    const formatId =
      meta.params.formatId ?? decomposeAspectId(meta.params.aspectPreset ?? '16:9').format;
    this.landscapeRatio = getFormatLandscapeRatio(formatId);

    this.rawNx = new Float32Array(n);
    this.rawNy = new Float32Array(n);

    if (
      mesh.canonicalCellU &&
      mesh.canonicalCellV &&
      mesh.canonicalCellU.length === n &&
      mesh.canonicalCellV.length === n
    ) {
      this.rawNx.set(mesh.canonicalCellU);
      this.rawNy.set(mesh.canonicalCellV);
    } else {
      const { minLon, minLat, maxLon, maxLat } = meta.bounds;
      const [nxMin, nySouth] = lonLatToMercatorNormalized(minLon, minLat);
      const [nxMax, nyNorth] = lonLatToMercatorNormalized(maxLon, maxLat);
      const spanNx = Math.abs(nxMax - nxMin) > 1e-9 ? nxMax - nxMin : 1e-9;
      const spanNy = Math.abs(nyNorth - nySouth) > 1e-9 ? nyNorth - nySouth : -1e-9;
      const rawRot =
        meta.params.rotationQuarterTurns ?? (meta.params.orientation === 'portrait' ? 1 : 0);
      const rot = (((rawRot % 4) + 4) % 4) as 0 | 1 | 2 | 3;

      for (let c = 0; c < n; c++) {
        const [nx, ny] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
        const su = clamp((nx - nxMin) / spanNx, 0, 1);
        const sv = clamp((ny - nySouth) / spanNy, 0, 1);
        const [u, v] = invertSheetUvRotation(su, sv, rot);
        this.rawNx[c] = u;
        this.rawNy[c] = v;
      }
    }

    this.gridHints = new Int32Array(GRID_DIM * GRID_DIM);
    this.gridHints.fill(-1);

    for (let c = 0; c < n; c++) {
      const x = this.rawNx[c]!;
      const y = this.rawNy[c]!;
      const gx = Math.min(GRID_DIM - 1, Math.floor(x * GRID_DIM));
      const gy = Math.min(GRID_DIM - 1, Math.floor(y * GRID_DIM));
      const gIdx = gy * GRID_DIM + gx;
      if (this.gridHints[gIdx] === -1) {
        this.gridHints[gIdx] = c;
      }
    }

    // Ensure every bucket has a valid O(1) starting cell hint
    let lastValid = 0;
    for (let i = 0; i < this.gridHints.length; i++) {
      if (this.gridHints[i]! >= 0) {
        lastValid = this.gridHints[i]!;
      } else {
        this.gridHints[i] = lastValid;
      }
    }
  }

  cellNx(c: number): number {
    const x = this.rawNx[c]!;
    return this.flipX ? 1 - x : x;
  }

  cellNy(c: number): number {
    const y = this.rawNy[c]!;
    return this.flipY ? 1 - y : y;
  }

  sculptAtollRing(): void {
    return heightmapGeneratorSculptAtollRing(this);
  }

  /**
   * Greedy Delaunay walk in canonical `[0, R] × [0, 1]` space so nearest-cell lookup is 100%
   * invariant to `mapWidthKm`, `climateBand`, `temperatureOffsetC`, and `rotationQuarterTurns`.
   */
  findCanonicalCell(uTarget: number, vTarget: number, hintCell: number): number {
    return heightmapGeneratorFindCanonicalCell(this, uTarget, vTarget, hintCell);
  }

  /**
   * Maps template normalized `(tx, ty)` in `[0..1]^2` (respecting `invert` axes) to nearest cell in O(1).
   */
  findCellAtNorm(tx: number, ty: number): number {
    const rx = clamp(this.flipX ? 1 - tx : tx, 0.001, 0.999);
    const ry = clamp(this.flipY ? 1 - ty : ty, 0.001, 0.999);
    const gx = Math.min(GRID_DIM - 1, Math.floor(rx * GRID_DIM));
    const gy = Math.min(GRID_DIM - 1, Math.floor(ry * GRID_DIM));
    const hint = this.gridHints[gy * GRID_DIM + gx]!;
    return this.findCanonicalCell(rx, ry, hint);
  }

  pickCellInRange(rangeX: [number, number], rangeY: [number, number]): number {
    const tx = this.rng.range(rangeX[0], rangeX[1]);
    const ty = this.rng.range(rangeY[0], rangeY[1]);
    return this.findCellAtNorm(tx, ty);
  }

  nextRunId(): number {
    this.runId += 1;
    if (this.runId >= 0xfffffff0) {
      this.stamp.fill(0);
      this.runId = 1;
    }
    return this.runId;
  }

  invert(prob: number, axes: 'x' | 'y' | 'xy' = 'xy'): void {
    return heightmapGeneratorInvert(this, prob, axes);
  }

  modify(target: 'all' | 'land' | 'ocean', add: number, mult: number): void {
    return heightmapGeneratorModify(this, target, add, mult);
  }

  addHill(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
    sharpPeak: boolean = false,
  ): void {
    this.hasData = true;
    for (let k = 0; k < count; k++) {
      const start = this.pickCellInRange(rangeX, rangeY);
      this.addOneHillAtCell(start, this.rng.range(heightRange[0], heightRange[1]), sharpPeak);
    }
  }

  addOneHillAtCell(start: number, peakH: number, sharpPeak: boolean = false): void {
    return heightmapGeneratorAddOneHillAtCell(this, start, peakH, sharpPeak);
  }

  addPit(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
  ): void {
    return heightmapGeneratorAddPit(this, count, heightRange, rangeX, rangeY);
  }

  walkCellSegment(
    from: number,
    to: number,
    used: Set<number>,
    preferLand: boolean,
  ): number[] {
    return heightmapGeneratorWalkCellSegment(this, from, to, used, preferLand);
  }

  traceJitteredSpine(
    rangeX: [number, number],
    rangeY: [number, number],
    minSpanFrac: number,
    maxSpanFrac: number,
    preferLand: boolean,
  ): number[] {
    return heightmapGeneratorTraceJitteredSpine(this, rangeX, rangeY, minSpanFrac, maxSpanFrac, preferLand);
  }

  expandRidgeAlongSpine(
    spine: number[],
    peakBase: number,
    preferLand: boolean,
    ridgeSalt: number,
  ): void {
    return heightmapGeneratorExpandRidgeAlongSpine(this, spine, peakBase, preferLand, ridgeSalt);
  }

  addRange(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
    preferLand: boolean = true,
  ): void {
    return heightmapGeneratorAddRange(this, count, heightRange, rangeX, rangeY, preferLand);
  }

  /**
   * Adds an oblique curved peninsular mountain/hill spine between `(tx0, ty0)` and `(tx1, ty1)`.
   */
  addPeninsulaSpine(
    tx0: number,
    ty0: number,
    tx1: number,
    ty1: number,
    peakH: number,
    salt: number,
  ): void {
    return heightmapGeneratorAddPeninsulaSpine(this, tx0, ty0, tx1, ty1, peakH, salt);
  }

  addTrough(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
  ): void {
    return heightmapGeneratorAddTrough(this, count, heightRange, rangeX, rangeY);
  }

  /**
   * Carves an organic S-curved, 2D-modulated oceanic sound/strait with irregular coves,
   * asymmetric bank widths, and occasional stepping-stone islets (never a parallel canal).
   */
  addStrait(widthParam: number, direction: 'vertical' | 'horizontal'): void {
    return heightmapGeneratorAddStrait(this, widthParam, direction);
  }

  /**
   * Carves an organic crooked/curved Mediterranean gateway strait using a bent FBM-warped
   * Delaunay BFS channel connecting the central marine basin out to `cellBoundaryFlags === 1` open ocean.
   */
  carveCrookedMediterraneanStrait(): void {
    return heightmapGeneratorCarveCrookedMediterraneanStrait(this);
  }

  /**
   * Stamps an irregular multi-cell Mediterranean island (`6..10` dry-land cells) where every cell
   * has `>= 2` land neighbors (surviving 1-cell spike cleanup) and a 1-ring marine moat guard.
   */
  stampIslandCluster(tx: number, ty: number, peakH: number, targetCells: number = 7): void {
    return heightmapGeneratorStampIslandCluster(this, tx, ty, peakH, targetCells);
  }

  preserveStraitAndIslands(): void {
    return heightmapGeneratorPreserveStraitAndIslands(this);
  }

  applyCoastalDetail(amplitude: number = 9.5): void {
    return heightmapGeneratorApplyCoastalDetail(this, amplitude);
  }

  smooth(fr: number = 2): void {
    return heightmapGeneratorSmooth(this, fr);
  }

  /**
   * Authentic Azgaar FMG signed `mask(power)` (`fr = (1 - nx^2)*(1 - ny^2)`, `if (power < 0) fr = 1 - fr`,
   * `h = (h * (|power| - 1) + h * fr) / |power|`) enhanced with low-frequency 2D FBM domain warping
   * so positive-power coastlines curve organically near map margins and negative powers (`mask(-2)`)
   * preserve elevated mountain perimeters while depressing central marine basins.
   */
  mask(power: number): void {
    return heightmapGeneratorMask(this, power);
  }

  maskDirectional(anchorEdge: 'W' | 'E' | 'N' | 'S', power: number = 2.0): void {
    return heightmapGeneratorMaskDirectional(this, anchorEdge, power);
  }
}
