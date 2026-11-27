import {
  ARCHITECTURAL_STYLES,
  resolveStyleDefaultWallTopology,
  type ArchitecturalStyle,
  type Culture,
  type Settlement,
  type SettlementScaleBand,
  type WorldState,
} from '@fantasy-maps/core';

/** `baseSettlement` as a settlement of `scaleBand` built in `style`, in a copy of `baseWorld` that holds it. */
export function makeScaledTestState(
  baseWorld: WorldState,
  baseSettlement: Settlement,
  style: ArchitecturalStyle,
  scaleBand: SettlementScaleBand,
  options: {
    administrativeTier?: Settlement['administrativeTier'];
    terrainFeatures?: Settlement['physicalForm']['terrainFeatures'];
    waterFeatures?: Settlement['physicalForm']['waterFeatures'];
  } = {},
): { state: WorldState; settlement: Settlement } {
  const popByBand: Record<SettlementScaleBand, number> = {
    village: 900,
    town: 5_200,
    city: 16_000,
    metropolis: 36_000,
  };
  const tier =
    options.administrativeTier ??
    (scaleBand === 'metropolis'
      ? 'capital'
      : scaleBand === 'city'
        ? 'provincial'
        : scaleBand === 'town'
          ? 'municipal'
          : 'none');
  const pop = popByBand[scaleBand];
  const terrainFeatures = options.terrainFeatures ?? baseSettlement.physicalForm.terrainFeatures;
  const waterFeatures = options.waterFeatures ?? baseSettlement.physicalForm.waterFeatures;
  const wallTopology = resolveStyleDefaultWallTopology(style, scaleBand, {
    administrativeTier: tier,
    inequality: 0.45,
    hasBluffs: terrainFeatures.includes('bluffs'),
  });

  // Scale base boundaryPolygon smoothly by expected population radius vs base population
  const radiusFactor = Math.sqrt(Math.max(500, pop) / Math.max(500, baseSettlement.population));
  const scaledBoundary: Array<[number, number]> = baseSettlement.boundaryPolygon.map(([lon, lat]) => [
    baseSettlement.lon + (lon - baseSettlement.lon) * Math.max(0.25, Math.min(2.4, radiusFactor)),
    baseSettlement.lat + (lat - baseSettlement.lat) * Math.max(0.25, Math.min(2.4, radiusFactor)),
  ]);

  const cultureId = 900 + ARCHITECTURAL_STYLES.indexOf(style);
  const testCulture: Culture = {
    id: cultureId,
    name: `Test ${style}`,
    primaryLanguageId: 0,
    namebaseId: 'classical-latin',
    architecturalStyle: style,
    cultureType: 'generic',
    expansionism: 1.0,
    colorHex: '#886644',
    originCellId: baseSettlement.cellId,
    pinned: false,
  };

  const scaledInstitutions =
    scaleBand === 'village'
      ? baseSettlement.institutions.slice(0, 8)
      : scaleBand === 'town'
        ? baseSettlement.institutions.slice(0, 14)
        : baseSettlement.institutions;

  const settlement: Settlement = {
    ...baseSettlement,
    cultureId,
    cultureShares: { [cultureId]: 1 },
    architecture: { primaryStyle: style, layeringMode: 'native' },
    institutions: scaledInstitutions,
    wards: baseSettlement.wards.map((w) => ({
      ...w,
      cultureTag: undefined,
      cultureId: undefined,
    })),
    population: pop,
    administrativeTier: tier,
    boundaryPolygon: scaledBoundary,
    physicalForm: {
      wallTopology,
      terrainFeatures: [...terrainFeatures],
      waterFeatures: [...waterFeatures],
    },
    realizedGeometry: null,
  };

  const state: WorldState = {
    ...baseWorld,
    cultures: [...baseWorld.cultures, testCulture],
    settlements: baseWorld.settlements.map((s) => (s.id === settlement.id ? settlement : s)),
  };

  return { state, settlement };
}
