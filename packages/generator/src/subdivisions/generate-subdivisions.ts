// `generateSubdivisions`.
import type { GenerateSubdivisionsArgs } from './generate-subdivisions-args.js';
import { subdivisionsMuniAdjacency } from './muni-adjacency.js';
import { subdivisionsPreservedMunicipalities } from './preserved-municipalities.js';
import { subdivisionsPreservedProvinces } from './preserved-provinces.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Deterministically partitions every polity into nested `Province` (capital + provincial seats)
 * and `Municipality` (province seat + municipal seats) subdivisions, populating
 * `WorldCells.provinceId`, `WorldCells.municipalityId`, `WorldState.provinces`,
 * `WorldState.municipalities`, and settlement back-references.
 *
 * Uses two unified single-pass multi-source Dijkstras (`O(N log N)` total), engine-independent
 * `det-geo`/`det-math`, precomputed per-cell terrain/cosLat tables, and a dedicated
 * `stage:subdivisions` PRNG without perturbing prior stages.
 */
export function generateSubdivisions(state: WorldState): void {
  const args: GenerateSubdivisionsArgs = { state };
  const preservedProvincesPart = subdivisionsPreservedProvinces(args);
  const preservedMunicipalitiesPart = subdivisionsPreservedMunicipalities(args, preservedProvincesPart);
  const muniAdjacencyPart = subdivisionsMuniAdjacency(args, preservedProvincesPart, preservedMunicipalitiesPart);
}
