import type { RunTemplateScriptArgs } from './run-template-script-args.js';

/** Part of `runTemplateScript`: the case inland sea */
export function templateScriptInlandSea(args: RunTemplateScriptArgs): [number, number] {
  const { gen, meta, rng } = args;
  gen.invert(0.5, 'xy');
  // 1. Azgaar FMG authentic perimeter Ranges & Hills cradling the Mediterranean basin
  gen.addRange(rng.int(4, 6), [34, 76], [0.0, 1.0], [0.86, 1.0], false);
  gen.addRange(rng.int(4, 6), [34, 76], [0.0, 1.0], [0.0, 0.14], false);
  gen.addHill(rng.int(6, 8), [30, 50], [0.0, 1.0], [0.86, 1.0]);
  gen.addHill(rng.int(6, 8), [30, 50], [0.0, 1.0], [0.0, 0.14]);
  gen.addHill(rng.int(3, 4), [32, 50], [0.88, 1.0], [0.16, 0.84]);
  gen.addHill(rng.int(3, 4), [30, 48], [0.0, 0.14], [0.16, 0.84]);
  // Continental hinterland shelves so N/S/E landmasses have irregular breadth
  gen.addHill(4, [24, 38], [0.10, 0.92], [0.74, 0.88]);
  gen.addHill(4, [24, 38], [0.10, 0.92], [0.12, 0.26]);
  // 2. Jutting diagonal peninsulas (Iberian, Italian/Apennine, Balkan/Hellenic, Anatolian, Tunisian lobes)
  gen.addPeninsulaSpine(
    rng.range(0.36, 0.44),
    0.84,
    rng.range(0.49, 0.56),
    rng.range(0.54, 0.61),
    rng.range(38, 50),
    11,
  );
  gen.addPeninsulaSpine(
    rng.range(0.66, 0.74),
    0.84,
    rng.range(0.59, 0.66),
    rng.range(0.56, 0.63),
    rng.range(36, 48),
    12,
  );
  gen.addPeninsulaSpine(
    0.92,
    rng.range(0.62, 0.72),
    rng.range(0.72, 0.79),
    rng.range(0.52, 0.60),
    rng.range(36, 48),
    13,
  );
  gen.addPeninsulaSpine(
    rng.range(0.30, 0.40),
    0.14,
    rng.range(0.40, 0.48),
    rng.range(0.32, 0.38),
    rng.range(32, 44),
    14,
  );
  gen.addHill(2, [26, 38], [0.14, 0.28], [0.60, 0.78]);
  // 3. FMG `Multiply 0.9 land` + `Mask -2` + `Smooth 1.5` to depress central basin while preserving mountain rim
  gen.modify('land', 0, 0.9);
  gen.mask(-2);
  gen.smooth(1.5);
  // 4. Carve coastal Troughs & diagonal embayments (Adriatic, Aegean, Sidra, Balearic gulfs)
  gen.addTrough(2, [20, 34], [0.20, 0.82], [0.54, 0.82]);
  gen.addTrough(2, [20, 34], [0.20, 0.82], [0.18, 0.46]);
  gen.addTrough(1, [22, 36], [0.28, 0.74], [0.34, 0.66]);
  gen.addPit(3, [16, 28], [0.35, 0.65], [0.38, 0.62]);
  gen.applyCoastalDetail(10.5);
  gen.smooth(1.6);
  // 5. Carve one crooked, bent FBM-warped natural strait to open boundary ocean + irregular island chains
  gen.carveCrookedMediterraneanStrait();
  const cellScale = Math.max(4, Math.round(6 * Math.sqrt(meta.params.targetCellCount / 3200)));
  const islandCount = Math.min(9, Math.max(5, cellScale));
  const islandSites: Array<[number, number]> = [
    [0.33 + rng.range(-0.02, 0.02), 0.48 + rng.range(-0.03, 0.03)],
    [0.43 + rng.range(-0.02, 0.02), 0.44 + rng.range(-0.03, 0.03)],
    [0.54 + rng.range(-0.02, 0.02), 0.42 + rng.range(-0.03, 0.03)],
    [0.66 + rng.range(-0.02, 0.02), 0.40 + rng.range(-0.03, 0.03)],
    [0.77 + rng.range(-0.02, 0.02), 0.43 + rng.range(-0.03, 0.03)],
  ];
  for (const [ix, iy] of islandSites) {
    gen.stampIslandCluster(ix, iy, rng.range(30, 44), islandCount);
  }
  return [0.48, 0.68];
}
