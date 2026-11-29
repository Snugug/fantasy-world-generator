import {
  ARCHITECTURAL_STYLES,
  resolveLandmarkPalimpsestStyle,
  type ArchitecturalStyle,
  type ArchitectureLayeringMode,
  type InstitutionKind,
  type Settlement,
  type Ward,
  type WorldState,
} from '@fantasy-maps/core';
import { getArchitecturalStyleSpec, type ArchitecturalStyleSpec } from '../architectural-styles.js';
import { CITY_STYLE_PROFILES, type CityStyleProfile } from './style-profiles.js';

export interface ResolvedBuildingStyle {
  style: ArchitecturalStyle;
  styleIndex: number;
  profile: CityStyleProfile;
}

export interface CityPalimpsest {
  primaryStyle: ArchitecturalStyle;
  primaryStyleIndex: number;
  primaryStyleSpec: ArchitecturalStyleSpec;
  primaryProfile: CityStyleProfile;
  substrateStyle?: ArchitecturalStyle;
  substrateStyleIndex?: number;
  substrateStyleSpec?: ArchitecturalStyleSpec;
  substrateProfile?: CityStyleProfile;
  layeringMode: ArchitectureLayeringMode;
  maxEnclosureRank: number;
  foreignStyleByWardId: ReadonlyMap<string, ArchitecturalStyle>;
  streetStyle(): ArchitecturalStyle;
  streetStyleIndex(): number;
  streetStyleSpec(): ArchitecturalStyleSpec;
  streetProfile(): CityStyleProfile;
  wallStyle(): ArchitecturalStyle;
  wallStyleIndex(): number;
  wallStyleSpec(): ArchitecturalStyleSpec;
  wallProfile(): CityStyleProfile;
  wardStyle(ward: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>, wardIndex: number): ArchitecturalStyle;
  wardStyleIndex(ward: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>, wardIndex: number): number;
  wardStyleSpec(ward: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>, wardIndex: number): ArchitecturalStyleSpec;
  wardProfile(ward: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>, wardIndex: number): CityStyleProfile;
  buildingStyle(
    ward: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'> | undefined,
    wardIndex: number,
    xMeters: number,
    yMeters: number,
    buildingSeq: number,
  ): ResolvedBuildingStyle;
  landmarkStyle(kind: InstitutionKind, ward?: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>): ArchitecturalStyle;
  landmarkStyleIndex(kind: InstitutionKind, ward?: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>): number;
  landmarkStyleSpec(kind: InstitutionKind, ward?: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>): ArchitecturalStyleSpec;
}

function styleIndexOf(style: ArchitecturalStyle): number {
  return Math.max(0, ARCHITECTURAL_STYLES.indexOf(style));
}

/**
 * Resolves per-layer architectural style/profile/spec routing for street-level city synthesis.
 * Honors outside-in `enclosureRank` (0 = Outer Sprawl, maxEnclosureRank = Upper Ward) and
 * `foreign-quarter` ward overrides.
 */
export function resolveCityPalimpsest(
  state: WorldState,
  settlement: Settlement,
  primaryStyle: ArchitecturalStyle,
): CityPalimpsest {
  const arch = settlement.architecture ?? {
    primaryStyle,
    layeringMode: 'native' as const,
  };
  const resolvedPrimary = arch.primaryStyle ?? primaryStyle;
  const primaryStyleIndex = styleIndexOf(resolvedPrimary);
  const primaryStyleSpec = getArchitecturalStyleSpec(resolvedPrimary);
  const primaryProfile = CITY_STYLE_PROFILES[resolvedPrimary];

  const hasValidSubstrate =
    arch.layeringMode !== 'native' &&
    arch.substrateStyle !== undefined &&
    arch.substrateStyle !== resolvedPrimary;

  const substrateStyle = hasValidSubstrate ? arch.substrateStyle : undefined;
  const substrateStyleIndex = substrateStyle !== undefined ? styleIndexOf(substrateStyle) : undefined;
  const substrateStyleSpec =
    substrateStyle !== undefined ? getArchitecturalStyleSpec(substrateStyle) : undefined;
  const substrateProfile =
    substrateStyle !== undefined ? CITY_STYLE_PROFILES[substrateStyle] : undefined;

  const layeringMode: ArchitectureLayeringMode = hasValidSubstrate ? arch.layeringMode : 'native';
  const maxEnclosureRank = settlement.wards.reduce(
    (max, w) => (w.enclosureRank > max ? w.enclosureRank : max),
    0,
  );

  const foreignStyleByWardId = new Map<string, ArchitecturalStyle>();
  if (settlement.wards.length > 0 && state.cultures.length > 0) {
    const cultureById = new Map(state.cultures.map((c) => [c.id, c]));
    for (const w of settlement.wards) {
      if (w.cultureTag === 'foreign-quarter' && w.cultureId !== undefined) {
        const cult = cultureById.get(w.cultureId);
        if (cult?.architecturalStyle) {
          foreignStyleByWardId.set(w.id, cult.architecturalStyle);
        }
      }
    }
  }

  const useSubForStreets =
    substrateStyle !== undefined &&
    (layeringMode === 'conquest-overlay' ||
      layeringMode === 'dual-city' ||
      layeringMode === 'reoccupied-ruin');
  const useSubForWalls =
    substrateStyle !== undefined &&
    (layeringMode === 'conquest-overlay' || layeringMode === 'reoccupied-ruin');

  const streetStyleVal = useSubForStreets ? substrateStyle! : resolvedPrimary;
  const streetStyleIdx = useSubForStreets ? substrateStyleIndex! : primaryStyleIndex;
  const streetStyleSpecVal = useSubForStreets ? substrateStyleSpec! : primaryStyleSpec;
  const streetProfileVal = useSubForStreets ? substrateProfile! : primaryProfile;

  const wallStyleVal = useSubForWalls ? substrateStyle! : resolvedPrimary;
  const wallStyleIdx = useSubForWalls ? substrateStyleIndex! : primaryStyleIndex;
  const wallStyleSpecVal = useSubForWalls ? substrateStyleSpec! : primaryStyleSpec;
  const wallProfileVal = useSubForWalls ? substrateProfile! : primaryProfile;

  const wardStyle = (
    ward: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>,
    wardIndex: number,
  ): ArchitecturalStyle => {
    const foreign = foreignStyleByWardId.get(ward.id);
    if (foreign) return foreign;
    if (!substrateStyle || layeringMode === 'native' || layeringMode === 'reoccupied-ruin') {
      return resolvedPrimary;
    }
    if (layeringMode === 'conquest-overlay') {
      const isInnerCore =
        ward.cultureTag === 'old-town' ||
        (maxEnclosureRank > 0 ? ward.enclosureRank > 0 : wardIndex === 0);
      return isInnerCore ? substrateStyle : resolvedPrimary;
    }
    if (layeringMode === 'dual-city') {
      const isCitadel =
        ward.cultureTag === 'citadel-enclave' ||
        (maxEnclosureRank > 0 &&
          ward.enclosureRank === maxEnclosureRank &&
          (ward.landUse === 'civic' || ward.landUse === 'military'));
      return isCitadel ? resolvedPrimary : substrateStyle;
    }
    // syncretic: ~65% primaryStyle, ~35% substrateStyle deterministically across wards
    return wardIndex % 3 === 1 ? substrateStyle : resolvedPrimary;
  };

  const rawSyncreticShare =
    arch.substrateCultureId !== undefined && settlement.cultureShares
      ? (settlement.cultureShares[arch.substrateCultureId] ?? 0.4)
      : 0.4;
  const syncreticBaseShare = Math.max(0.32, Math.min(0.5, rawSyncreticShare));
  const seedMix = (settlement.citySeed >>> 0) || 1;

  const buildingStyle = (
    ward: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'> | undefined,
    wardIndex: number,
    xMeters: number,
    yMeters: number,
    buildingSeq: number,
  ): ResolvedBuildingStyle => {
    if (ward) {
      const foreign = foreignStyleByWardId.get(ward.id);
      if (foreign) {
        return {
          style: foreign,
          styleIndex: styleIndexOf(foreign),
          profile: CITY_STYLE_PROFILES[foreign],
        };
      }
    }
    if (layeringMode === 'syncretic' && substrateStyle && substrateProfile && substrateStyleIndex !== undefined) {
      // Interweave both traditions across every ward (including 1-ward & 2-ward settlements) in
      // organic ~52 m neighborhood pockets, leaning slightly more substrate in secondary wards.
      const gx = Math.floor(xMeters / 52);
      const gy = Math.floor(yMeters / 52);
      let pocket = Math.imul(gx ^ 0x9e3779b1, 0x85ebca6b) ^ Math.imul(gy ^ 0xc2b2ae35, 0x27d4eb2d) ^ seedMix;
      pocket = Math.imul(pocket ^ (pocket >>> 15), 0x735a2d97);
      const pocketVal = ((pocket ^ (pocket >>> 16)) >>> 0) / 0x100000000;

      let local = Math.imul((buildingSeq + 1) ^ seedMix, 0x9e3779b1);
      local = Math.imul(local ^ (local >>> 13), 0x85ebca6b);
      const localVal = ((local ^ (local >>> 16)) >>> 0) / 0x100000000;

      // 65% spatial pocket coherence + 35% per-plot blend => natural 2-4 building cultural clusters
      const score = pocketVal * 0.65 + localVal * 0.35;
      const threshold = wardIndex % 3 === 1 ? Math.min(0.68, syncreticBaseShare + 0.18) : syncreticBaseShare;
      if (score < threshold) {
        return {
          style: substrateStyle,
          styleIndex: substrateStyleIndex,
          profile: substrateProfile,
        };
      }
      return {
        style: resolvedPrimary,
        styleIndex: primaryStyleIndex,
        profile: primaryProfile,
      };
    }
    const resolved = ward ? wardStyle(ward, wardIndex) : resolvedPrimary;
    return {
      style: resolved,
      styleIndex: styleIndexOf(resolved),
      profile: CITY_STYLE_PROFILES[resolved],
    };
  };

  const normalizedArch = {
    primaryStyle: resolvedPrimary,
    ...(substrateStyle ? { substrateStyle } : {}),
    ...(arch.substrateCultureId !== undefined ? { substrateCultureId: arch.substrateCultureId } : {}),
    layeringMode,
  };

  const landmarkStyle = (
    kind: InstitutionKind,
    ward?: Pick<Ward, 'id' | 'enclosureRank' | 'landUse' | 'cultureTag'>,
  ): ArchitecturalStyle => resolveLandmarkPalimpsestStyle(normalizedArch, kind, ward);

  return {
    primaryStyle: resolvedPrimary,
    primaryStyleIndex,
    primaryStyleSpec,
    primaryProfile,
    substrateStyle,
    substrateStyleIndex,
    substrateStyleSpec,
    substrateProfile,
    layeringMode,
    maxEnclosureRank,
    foreignStyleByWardId,
    streetStyle: () => streetStyleVal,
    streetStyleIndex: () => streetStyleIdx,
    streetStyleSpec: () => streetStyleSpecVal,
    streetProfile: () => streetProfileVal,
    wallStyle: () => wallStyleVal,
    wallStyleIndex: () => wallStyleIdx,
    wallStyleSpec: () => wallStyleSpecVal,
    wallProfile: () => wallProfileVal,
    wardStyle,
    wardStyleIndex: (ward, idx) => styleIndexOf(wardStyle(ward, idx)),
    wardStyleSpec: (ward, idx) => getArchitecturalStyleSpec(wardStyle(ward, idx)),
    wardProfile: (ward, idx) => CITY_STYLE_PROFILES[wardStyle(ward, idx)],
    buildingStyle,
    landmarkStyle,
    landmarkStyleIndex: (kind, ward) => styleIndexOf(landmarkStyle(kind, ward)),
    landmarkStyleSpec: (kind, ward) => getArchitecturalStyleSpec(landmarkStyle(kind, ward)),
  };
}
