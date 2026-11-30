// `createEmptyWorldCells`, `createEmptyWorldState`, `validateSettlementInvariants`.
import type { Settlement } from '../ontology.js';
import type { MeshGraph, WorldCells, WorldMeta, WorldState } from './create-default-generation-params.js';

export function createEmptyWorldCells(cellCount: number): WorldCells {
  const waterbodyId = new Int32Array(cellCount);
  waterbodyId.fill(-1);
  return {
    elevationMeters: new Float32Array(cellCount),
    waterbodyId,
    tempMeanC: new Float32Array(cellCount),
    tempSeasonalityC: new Float32Array(cellCount),
    precipMm: new Float32Array(cellCount),
    runoffFlux: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    polityId: new Uint16Array(cellCount),
    provinceId: new Uint16Array(cellCount),
    municipalityId: new Uint16Array(cellCount),
    cultureId: new Uint16Array(cellCount),
    cultureShareOffsets: new Uint32Array(cellCount + 1),
    cultureShareIds: new Uint16Array(0),
    cultureShareWeights: new Uint8Array(0),
    substrateCultureId: new Uint16Array(cellCount),
    substrateStrength: new Uint8Array(cellCount),
    religionId: new Uint16Array(cellCount),
    religionShareOffsets: new Uint32Array(cellCount + 1),
    religionShareIds: new Uint16Array(0),
    religionShareWeights: new Uint8Array(0),
    plateId: new Uint8Array(cellCount),
    crustType: new Uint8Array(cellCount),
    seismicHazard: new Uint8Array(cellCount),
    languageId: new Uint16Array(cellCount),
    languageShareOffsets: new Uint32Array(cellCount + 1),
    languageShareIds: new Uint16Array(0),
    languageShareWeights: new Uint8Array(0),
    ruralLandUse: new Uint8Array(cellCount),
    pinnedMask: new Uint16Array(cellCount),
  };
}

export function createEmptyWorldState(meta: WorldMeta, mesh: MeshGraph): WorldState {
  return {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    architecturalSpheres: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: [],
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
    ruralSites: [],
    ruralRoutes: [],
  };
}

export function validateSettlementInvariants(
  settlement: Settlement,
  options: {
    requireReligionShares?: boolean;
    requireLanguageShares?: boolean;
    requireCultureShares?: boolean;
  } = {},
): string[] {
  const errors: string[] = [];
  if (settlement.population <= 0) {
    errors.push(`Settlement ${settlement.id} has non-positive population`);
  }
  if (settlement.boundaryPolygon.length < 4) {
    errors.push(`Settlement ${settlement.id} boundaryPolygon requires >= 4 points (closed ring)`);
  }
  const shares = Object.values(settlement.economy.wealthShares);
  const sum = shares.reduce((acc, v) => acc + v, 0);
  if (!(Math.abs(sum - 1.0) <= 1e-3)) {
    errors.push(`Settlement ${settlement.id} wealthShares sum to ${sum}, expected 1.0`);
  }

  const relEntries = Object.entries(settlement.religionShares);
  if (options.requireReligionShares && relEntries.length === 0) {
    errors.push(`Settlement ${settlement.id} has empty religionShares`);
  } else if (relEntries.length > 0) {
    let relSum = 0;
    for (const [rid, val] of relEntries) {
      if (!(Number.isFinite(val) && val >= 0)) {
        errors.push(`Settlement ${settlement.id} has invalid religion share for religion ${rid}: ${val}`);
      }
      relSum += val;
    }
    if (!(Math.abs(relSum - 1.0) <= 1e-3)) {
      errors.push(`Settlement ${settlement.id} religionShares sum to ${relSum}, expected 1.0`);
    }
  }

  const langEntries = Object.entries(settlement.languageShares ?? {});
  if (options.requireLanguageShares && langEntries.length === 0) {
    errors.push(`Settlement ${settlement.id} has empty languageShares`);
  } else if (langEntries.length > 0) {
    let langSum = 0;
    for (const [lid, val] of langEntries) {
      if (!(Number.isFinite(val) && val >= 0)) {
        errors.push(`Settlement ${settlement.id} has invalid language share for language ${lid}: ${val}`);
      }
      langSum += val;
    }
    if (!(Math.abs(langSum - 1.0) <= 1e-3)) {
      errors.push(`Settlement ${settlement.id} languageShares sum to ${langSum}, expected 1.0`);
    }
  }

  const cultEntries = Object.entries(settlement.cultureShares ?? {});
  if (options.requireCultureShares && cultEntries.length === 0) {
    errors.push(`Settlement ${settlement.id} has empty cultureShares`);
  } else if (cultEntries.length > 0) {
    let cultSum = 0;
    for (const [cid, val] of cultEntries) {
      if (!(Number.isFinite(val) && val >= 0 && val <= 1)) {
        errors.push(`Settlement ${settlement.id} has invalid culture share for culture ${cid}: ${val}`);
      }
      cultSum += val;
    }
    if (!(Math.abs(cultSum - 1.0) <= 2e-3)) {
      errors.push(`Settlement ${settlement.id} cultureShares sum to ${cultSum}, expected 1.0`);
    }
  }

  if (settlement.architecture) {
    const { primaryStyle, substrateStyle, layeringMode } = settlement.architecture;
    if (layeringMode === 'native') {
      if (substrateStyle !== undefined) {
        errors.push(
          `Settlement ${settlement.id} has native architecture with unexpected substrateStyle ${substrateStyle}`,
        );
      }
    } else if (substrateStyle === undefined || substrateStyle === primaryStyle) {
      errors.push(
        `Settlement ${settlement.id} has ${layeringMode} architecture requiring substrateStyle !== ${primaryStyle}`,
      );
    }
  }

  const { tradeThroughput, production, demand, surplusDeficit } = settlement.economy;
  if (!(Number.isFinite(tradeThroughput) && tradeThroughput >= 0)) {
    errors.push(`Settlement ${settlement.id} has invalid tradeThroughput: ${tradeThroughput}`);
  }
  for (const [good, val] of Object.entries(production)) {
    if (val !== undefined && !(Number.isFinite(val) && val >= 0)) {
      errors.push(`Settlement ${settlement.id} has invalid production for ${good}: ${val}`);
    }
  }
  for (const [good, val] of Object.entries(demand)) {
    if (val !== undefined && !(Number.isFinite(val) && val >= 0)) {
      errors.push(`Settlement ${settlement.id} has invalid demand for ${good}: ${val}`);
    }
  }
  for (const [good, bal] of Object.entries(surplusDeficit)) {
    if (bal === undefined) continue;
    if (!Number.isFinite(bal)) {
      errors.push(`Settlement ${settlement.id} has invalid surplusDeficit for ${good}: ${bal}`);
      continue;
    }
    const prod = (production as Record<string, number | undefined>)[good];
    const dem = (demand as Record<string, number | undefined>)[good];
    if (prod !== undefined && dem !== undefined) {
      const expected = prod - dem;
      if (Math.abs(bal - expected) > 1e-3) {
        errors.push(
          `Settlement ${settlement.id} surplusDeficit for ${good} is ${bal}, expected ${expected}`,
        );
      }
    }
  }

  const instIds = new Set(settlement.institutions.map((i) => i.id));
  const wardIds = new Set(settlement.wards.map((w) => w.id));
  for (const inst of settlement.institutions) {
    if (inst.anchoredWardId && !wardIds.has(inst.anchoredWardId)) {
      errors.push(`Institution ${inst.id} references unknown ward ${inst.anchoredWardId}`);
    }
  }
  for (const ward of settlement.wards) {
    for (const id of ward.institutionIds) {
      if (!instIds.has(id)) {
        errors.push(`Ward ${ward.id} references unknown institution ${id}`);
      }
    }
  }
  return errors;
}
