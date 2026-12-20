import type { RailService, Route } from '@fantasy-maps/core';

/**
 * The ten-colour palette as rendered in `default-shaders.ts` (`isService`).
 * No blue (it reads as water) and one dark colour only.
 */
export const RAIL_SERVICE_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.85, 0.11, 0.11],
  [0.96, 0.52, 0.04],
  [0.85, 0.72, 0.0],
  [0.13, 0.59, 0.2],
  [0.62, 0.85, 0.1],
  [0.89, 0.13, 0.62],
  [0.58, 0.29, 0.84],
  [0.08, 0.08, 0.08],
  [0.99, 0.6, 0.72],
  [0.0, 0.8, 0.8],
];

function toHexChannel(unit: number): string {
  return Math.max(0, Math.min(255, Math.round(unit * 255)))
    .toString(16)
    .padStart(2, '0');
}

export const RAIL_SERVICE_PALETTE_HEX: ReadonlyArray<string> = RAIL_SERVICE_PALETTE.map(
  ([r, g, b]) => `#${toHexChannel(r)}${toHexChannel(g)}${toHexChannel(b)}`,
);

/** All station/route paths belonging to a service (its main run plus any short workings). */
export function railServicePaths(
  sv: RailService,
): Array<{ stationIds: number[]; routeIds: number[] }> {
  return [sv, ...(sv.shortWorkings ?? [])];
}

function buildServiceConflictGraph(
  services: readonly RailService[],
  routes: readonly Route[],
): Map<number, Set<number>> {
  const byRoute = new Map<number, number[]>();
  for (const sv of services) {
    for (const id of new Set(railServicePaths(sv).flatMap((p) => p.routeIds))) {
      (byRoute.get(id) ?? byRoute.set(id, []).get(id)!).push(sv.id);
    }
  }

  const meets = new Map<number, Set<number>>(services.map((sv) => [sv.id, new Set<number>()]));
  const atStation = new Map<number, number[]>();
  for (const sv of services) {
    for (const st of new Set(railServicePaths(sv).flatMap((p) => p.stationIds))) {
      (atStation.get(st) ?? atStation.set(st, []).get(st)!).push(sv.id);
    }
  }
  for (const r of routes) {
    if (r.medium !== 'rail') continue;
    for (const st of [r.fromSettlementId, r.toSettlementId]) {
      const list = atStation.get(st);
      if (list) {
        for (const id of byRoute.get(r.id) ?? []) {
          if (!list.includes(id)) list.push(id);
        }
      }
    }
  }

  const groups: number[][] = [...atStation.values(), ...byRoute.values()];
  for (const r of routes) {
    if (r.medium !== 'rail') continue;
    groups.push([
      ...new Set([
        ...(atStation.get(r.fromSettlementId) ?? []),
        ...(atStation.get(r.toSettlementId) ?? []),
      ]),
    ]);
  }
  for (const group of groups) {
    for (const a of group) {
      for (const b of group) {
        if (a !== b) meets.get(a)?.add(b);
      }
    }
  }
  return meets;
}

function paletteColorDistance(a: number, b: number): number {
  return Math.hypot(
    RAIL_SERVICE_PALETTE[a]![0] - RAIL_SERVICE_PALETTE[b]![0],
    RAIL_SERVICE_PALETTE[a]![1] - RAIL_SERVICE_PALETTE[b]![1],
    RAIL_SERVICE_PALETTE[a]![2] - RAIL_SERVICE_PALETTE[b]![2],
  );
}

function pickBestServicePaletteIndex(near: ReadonlyArray<number>, used: ReadonlyArray<number>): number {
  let best = -1;
  let bestKey: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < RAIL_SERVICE_PALETTE.length; k++) {
    const free = near.includes(k) ? 0 : 1;
    const gap = near.length > 0 ? Math.min(...near.map((c) => paletteColorDistance(k, c))) : 1;
    const key: [number, number, number] = [free, gap, -used[k]!];
    if (
      best === -1 ||
      key[0] > bestKey[0] ||
      (key[0] === bestKey[0] &&
        (key[1] > bestKey[1] + 1e-9 ||
          (Math.abs(key[1] - bestKey[1]) <= 1e-9 && key[2] > bestKey[2])))
    ) {
      best = k;
      bestKey = key;
    }
  }
  return best;
}

/**
 * Assigns each `RailService` an index `0..9` into `RAIL_SERVICE_PALETTE` using the exact greedy
 * graph-colouring algorithm shared between tile rendering (`world-geojson.ts`) and spatial
 * inspection (`spatial-index.ts`) so inspector swatches always match rendered map lines.
 */
export function assignRailServiceColors(
  services: readonly RailService[],
  routes: readonly Route[],
): Map<number, number> {
  const meets = buildServiceConflictGraph(services, routes);
  const colour = new Map<number, number>();
  const isGoods = (sv: RailService): boolean => sv.kind === 'goods';
  const goodsIds = new Set(services.filter(isGoods).map((sv) => sv.id));
  const isExpress = (sv: RailService): boolean => sv.pattern === 'express';
  const rank = (sv: RailService): number => (isGoods(sv) ? 2 : isExpress(sv) ? 1 : 0);
  const tangle = (sv: RailService): number =>
    isGoods(sv)
      ? meets.get(sv.id)!.size
      : [...meets.get(sv.id)!].filter((o) => !goodsIds.has(o)).length;

  const colourOrder = [...services].sort(
    (x, y) => rank(x) - rank(y) || tangle(y) - tangle(x) || x.id - y.id,
  );

  for (const sv of colourOrder) {
    const near = [...meets.get(sv.id)!]
      .map((o) => colour.get(o))
      .filter((c): c is number => c !== undefined);
    const used = new Array<number>(RAIL_SERVICE_PALETTE.length).fill(0);
    for (const c of colour.values()) used[c]!++;
    colour.set(sv.id, pickBestServicePaletteIndex(near, used));
  }

  return colour;
}
