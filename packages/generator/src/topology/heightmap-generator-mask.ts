// `heightmapGeneratorPreserveStraitAndIslands`, `heightmapGeneratorApplyCoastalDetail`, `heightmapGeneratorSmooth`, `heightmapGeneratorMask`, `heightmapGeneratorMaskDirectional`.
import { BOUNDARY_OPEN_TEMPLATES, clamp } from './get-blob-power.js';
import type { HeightmapGenerator } from './heightmap-generator.js';

/** `HeightmapGenerator.preserveStraitAndIslands`. */
export function heightmapGeneratorPreserveStraitAndIslands(self: HeightmapGenerator): void {
  for (const c of self.straitChannelCells) {
    self.h[c] = Math.min(self.h[c]!, 11);
  }
  for (const m of self.islandMoatCells) {
    self.h[m] = Math.min(self.h[m]!, 11);
  }
  const moatLookup = new Set<number>([...self.islandMoatCells, ...self.straitChannelCells]);
  for (const c of self.islandLandCells) {
    if (!moatLookup.has(c)) {
      self.h[c] = Math.max(self.h[c]!, 26);
    }
  }
}

/** `HeightmapGenerator.applyCoastalDetail`. */
export function heightmapGeneratorApplyCoastalDetail(self: HeightmapGenerator, amplitude: number): void {
  self.hasData = true;
  for (let c = 0; c < self.mesh.cellCount; c++) {
    const x = self.rawNx[c]!;
    const y = self.rawNy[c]!;
    const wx = x + 0.085 * self.warpNoise.fbm(x * 3.0 + 5.2, y * 3.0 - 2.4, 3);
    const wy = y + 0.085 * self.warpNoise.fbm(x * 3.0 - 4.7, y * 3.0 + 6.8, 3);
    const macro = self.warpNoise.fbm(wx * 4.4, wy * 4.4, 3);
    const medFine = self.warpNoise.fbm(wx * 7.4 + 11.1, wy * 7.4 - 8.3, 3);

    // Multi-cell bays & peninsulas near sea level (h ≈ 20) without ultra-high-frequency 1-cell sawteeth
    const distFromCoast = Math.abs(self.h[c]! - 20);
    const coastalBand = Math.exp(-(distFromCoast * distFromCoast) / 230);
    const interiorMicro = 0.22;
    const fineWeight = 0.15 * (1 - 0.55 * coastalBand);
    const delta =
      (macro * 0.8 + medFine * fineWeight) * amplitude * (interiorMicro + coastalBand * 0.9);
    self.h[c] = clamp(self.h[c]! + delta, 0, 100);
  }
}

/** `HeightmapGenerator.smooth`. */
export function heightmapGeneratorSmooth(self: HeightmapGenerator, fr: number): void {
  const f = Math.max(1.05, fr);
  const n = self.mesh.cellCount;
  const next = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const s = self.mesh.cellNeighborOffsets[c]!;
    const e = self.mesh.cellNeighborOffsets[c + 1]!;
    if (e <= s) {
      next[c] = self.h[c]!;
      continue;
    }
    let sum = 0;
    for (let i = s; i < e; i++) {
      sum += self.h[self.mesh.cellNeighborIds[i]!]!;
    }
    const meanNb = sum / (e - s);
    next[c] = (self.h[c]! * (f - 1) + meanNb) / f;
  }
  self.h.set(next);
}

/**
 * Authentic Azgaar FMG signed `mask(power)` (`fr = (1 - nx^2)*(1 - ny^2)`, `if (power < 0) fr = 1 - fr`,
 * `h = (h * (|power| - 1) + h * fr) / |power|`) enhanced with low-frequency 2D FBM domain warping
 * so positive-power coastlines curve organically near map margins and negative powers (`mask(-2)`)
 * preserve elevated mountain perimeters while depressing central marine basins.
 */
export function heightmapGeneratorMask(self: HeightmapGenerator, power: number): void {
  if (power === 0) return;
  self.hasData = true;
  const boundaryOpen = BOUNDARY_OPEN_TEMPLATES.has(self.meta.params.template);
  const divisor = Math.abs(power) || 1;
  const smooth01 = (t: number): number => {
    const c = clamp(t, 0, 1);
    return c * c * (3 - 2 * c);
  };

  for (let c = 0; c < self.mesh.cellCount; c++) {
    if (power > 0 && !boundaryOpen && self.mesh.cellBoundaryFlags[c] === 1) {
      self.h[c] = Math.min(self.h[c]!, 1.0);
      continue;
    }

    const rx = self.rawNx[c]!;
    const ry = self.rawNy[c]!;

    let nx: number;
    let ny: number;
    if (power > 0) {
      // Strictly positive FBM-driven coastal margin insets [0.025 .. 0.235] on each side so
      // coastlines curve & indent deeply near map borders while staying strictly inside [0, 1]^2
      const westInset =
        0.025 +
        0.21 * smooth01(0.5 + 2.7 * self.warpNoise.fbm(ry * 3.2 + 1.7, rx * 2.3 - 3.1, 3));
      const eastInset =
        0.025 +
        0.21 * smooth01(0.5 + 2.7 * self.warpNoise.fbm(ry * 3.2 - 4.3, rx * 2.3 + 2.9, 3));
      const southInset =
        0.025 +
        0.21 * smooth01(0.5 + 2.7 * self.warpNoise.fbm(rx * 3.2 + 5.3, ry * 2.3 - 1.9, 3));
      const northInset =
        0.025 +
        0.21 * smooth01(0.5 + 2.7 * self.warpNoise.fbm(rx * 3.2 - 2.7, ry * 2.3 + 6.1, 3));

      const spanX = Math.max(0.25, 1 - westInset - eastInset);
      const spanY = Math.max(0.25, 1 - southInset - northInset);
      nx = clamp(((rx - westInset) / spanX) * 2 - 1, -1, 1);
      ny = clamp(((ry - southInset) / spanY) * 2 - 1, -1, 1);
    } else {
      const fbmX = clamp(self.warpNoise.fbm(rx * 2.7 + 1.9, ry * 3.3 - 2.7, 3) * 2.4, -1, 1);
      const fbmY = clamp(self.warpNoise.fbm(rx * 3.3 - 4.1, ry * 2.7 + 3.3, 3) * 2.4, -1, 1);
      nx = clamp(2 * (rx + fbmX * 0.085) - 1, -1, 1);
      ny = clamp(2 * (ry + fbmY * 0.085) - 1, -1, 1);
    }

    let fr = (1 - nx * nx) * (1 - ny * ny);
    if (power < 0) fr = 1 - fr;

    let nextH = (self.h[c]! * (divisor - 1) + self.h[c]! * fr) / divisor;

    if (power > 0 && !boundaryOpen && fr < 0.08) {
      const tShelf = smooth01(fr / 0.08);
      nextH = nextH * tShelf + Math.min(nextH, 1.0) * (1 - tShelf);
    }

    self.h[c] = clamp(nextH, 0, 100);
  }
}

/** `HeightmapGenerator.maskDirectional`. */
export function heightmapGeneratorMaskDirectional(self: HeightmapGenerator, anchorEdge: 'W' | 'E' | 'N' | 'S', power: number): void {
  self.hasData = true;
  const invPower = 1 / Math.max(0.5, power);
  for (let c = 0; c < self.mesh.cellCount; c++) {
    const x = clamp(
      self.cellNx(c) + 0.04 * self.warpNoise.fbm(self.rawNx[c]! * 3.2, self.rawNy[c]! * 3.2, 3),
      0,
      1,
    );
    const y = clamp(
      self.cellNy(c) +
        0.04 * self.warpNoise.fbm(self.rawNx[c]! * 3.2 + 7.1, self.rawNy[c]! * 3.2 - 5.3, 3),
      0,
      1,
    );
    const fx =
      anchorEdge === 'W'
        ? Math.min(1, (1 - x) * 2.25)
        : anchorEdge === 'E'
          ? Math.min(1, x * 2.25)
          : Math.min(1, x * (1 - x) * 4.2);
    const fy =
      anchorEdge === 'S'
        ? Math.min(1, (1 - y) * 2.25)
        : anchorEdge === 'N'
          ? Math.min(1, y * 2.25)
          : Math.min(1, y * (1 - y) * 4.2);
    const raw = clamp(fx * fy, 0, 1);
    self.h[c] = self.h[c]! * Math.pow(raw, invPower);
  }
}
