import { MANUFACTURED_TRADE_GOODS, type Settlement, type WorldState } from '@fantasy-maps/core';
import { prosperityFromIncome } from './road-economy.js';
import { polylineLengthMeters } from './routes.js';

// ---------------------------------------------------------------------------
// Constants (design §6.10; Task 10 calibrates these)
// ---------------------------------------------------------------------------

/** Added to a capital's prosperity before the final clamp. */
export const CAPITAL_PROSPERITY_BONUS = 0.25;
export const SETTLEMENT_PROSPERITY_MIN = 0.18;
export const SETTLEMENT_PROSPERITY_MAX = 0.98;
/**
 * Trade-flux units per tonne of throughput per head. `landTrade + seaTrade` = throughput per head
 * × this, so a median market town lands near the old per-route `traffic.trade` sums.
 */
export const TRADE_FLUX_PER_THROUGHPUT_PER_HEAD = 4.5;
/**
 * `market` when throughput per head (t/person/year) reaches this. Since market traffic goes by land
 * and falls with distance, throughput per head no longer differs much by tier; 0.1 keeps a market
 * in most towns while some villages, chiefly remote ones, go without.
 */
export const MARKET_MIN_THROUGHPUT_PER_HEAD = 0.1;
/** `warehouse` when throughput (t/year) reaches this. */
export const WAREHOUSE_MIN_THROUGHPUT = 10_000;
/** `customs-house` when a mode change or polity border is handled and throughput reaches this. */
export const CUSTOMS_HOUSE_MIN_THROUGHPUT = 6_000;
/** `caravanserai` when through traffic (throughput) reaches this and no water route is served. */
export const CARAVANSERAI_MIN_THROUGHPUT = 4_000;
/** `manufactory` when manufactured output (t/year, all manufactured goods) reaches this. */
export const MANUFACTORY_MIN_OUTPUT = 1_500;
/** A manufactory is `major` from this many tonnes of manufactured output a year. */
export const MANUFACTORY_MAJOR_OUTPUT = 5_000;
/** `guildhall` when at least GUILDHALL_MIN_GOODS manufactured goods each exceed GUILDHALL_GOOD_MIN_TONNES. */
export const GUILDHALL_MIN_GOODS = 3;
export const GUILDHALL_GOOD_MIN_TONNES = 400;

// ---------------------------------------------------------------------------
// Per-settlement trade context from land, sea and river routes only
// ---------------------------------------------------------------------------

/** What a settlement's surface (land, sea, river) routes say about its trade; transit is ignored. */
export interface SettlementTradeContext {
  hasLandRoute: boolean;
  hasWaterRoute: boolean;
  /** Endpoint of a land route whose other endpoint belongs to a different polity. */
  crossesPolityBorder: boolean;
  /** Share of the settlement's throughput carried by land, 0..1. */
  landShare: number;
}

/**
 * Builds the trade context of every settlement from its land, sea and river routes. Rail, airship
 * and teleportation routes are never read, so toggling or rebuilding a transit network leaves it
 * unchanged. The land/water split weights each route's `traffic.trade` by its length, so a link
 * emitted as several surface pieces counts once in total.
 */
export function computeSettlementTradeContexts(state: WorldState): Map<number, SettlementTradeContext> {
  const polityOf = new Map<number, number>(state.settlements.map((s) => [s.id, s.polityId]));
  const acc = new Map<
    number,
    { land: boolean; water: boolean; border: boolean; landW: number; waterW: number; landLen: number; waterLen: number }
  >();
  const entry = (id: number) => {
    let e = acc.get(id);
    if (!e) {
      e = { land: false, water: false, border: false, landW: 0, waterW: 0, landLen: 0, waterLen: 0 };
      acc.set(id, e);
    }
    return e;
  };
  for (const r of state.routes) {
    if (r.toRuralSiteId !== undefined) continue;
    const isLand = r.medium === 'land';
    if (!isLand && r.medium !== 'sea' && r.medium !== 'river') continue;
    const len = r.lengthMeters ?? polylineLengthMeters(r.coordinates, state.meta.planetRadiusMeters);
    const weight = Math.max(0, r.traffic.trade) * len;
    const crosses =
      isLand && polityOf.get(r.fromSettlementId) !== polityOf.get(r.toSettlementId);
    for (const id of [r.fromSettlementId, r.toSettlementId]) {
      const e = entry(id);
      if (isLand) {
        e.land = true;
        e.landW += weight;
        e.landLen += len;
        if (crosses) e.border = true;
      } else {
        e.water = true;
        e.waterW += weight;
        e.waterLen += len;
      }
    }
  }
  const out = new Map<number, SettlementTradeContext>();
  for (const s of state.settlements) {
    const e = acc.get(s.id);
    if (!e) {
      out.set(s.id, { hasLandRoute: false, hasWaterRoute: false, crossesPolityBorder: false, landShare: 1 });
      continue;
    }
    let landShare: number;
    if (!e.water) landShare = 1;
    else if (!e.land) landShare = 0;
    else if (e.landW + e.waterW > 0) landShare = e.landW / (e.landW + e.waterW);
    else landShare = e.landLen + e.waterLen > 0 ? e.landLen / (e.landLen + e.waterLen) : 1;
    out.set(s.id, {
      hasLandRoute: e.land,
      hasWaterRoute: e.water,
      crossesPolityBorder: e.border,
      landShare,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Prosperity, trade flux and commercial grants
// ---------------------------------------------------------------------------

export function throughputPerHead(s: Settlement): number {
  return s.population > 0 ? s.economy.tradeThroughput / s.population : 0;
}

/**
 * Final prosperity: the road economy's income-per-head prosperity plus the capital bonus, clamped.
 * Derived from `production`, `tradeThroughput` and `population` every time, so it is idempotent.
 */
export function settlementProsperity(s: Settlement): number {
  const base = prosperityFromIncome(s.economy.production, s.economy.tradeThroughput, s.population);
  const bonus = s.administrativeTier === 'capital' ? CAPITAL_PROSPERITY_BONUS : 0;
  return Math.min(SETTLEMENT_PROSPERITY_MAX, Math.max(SETTLEMENT_PROSPERITY_MIN, base + bonus));
}

/** `landTrade` / `seaTrade` for the sector formulas, from throughput per head split by mode. */
export function settlementTradeFlux(
  s: Settlement,
  ctx: SettlementTradeContext,
): { landTrade: number; seaTrade: number } {
  const total = throughputPerHead(s) * TRADE_FLUX_PER_THROUGHPUT_PER_HEAD;
  return { landTrade: total * ctx.landShare, seaTrade: total * (1 - ctx.landShare) };
}

export function manufacturedOutput(s: Settlement): number {
  let t = 0;
  for (const g of MANUFACTURED_TRADE_GOODS) t += s.economy.production[g] ?? 0;
  return t;
}

/** Ids of the world's top producer of each manufactured good (positive output; ties to the lowest id). */
export function topManufacturerIds(state: WorldState): Set<number> {
  const top = new Set<number>();
  for (const g of MANUFACTURED_TRADE_GOODS) {
    let best: Settlement | undefined;
    let bestT = 0;
    for (const s of state.settlements) {
      const t = s.economy.production[g] ?? 0;
      if (t > bestT || (t === bestT && t > 0 && best !== undefined && s.id < best.id)) {
        best = s;
        bestT = t;
      }
    }
    if (best) top.add(best.id);
  }
  return top;
}

export interface CommercialGrants {
  market: boolean;
  warehouse: boolean;
  customsHouse: boolean;
  caravanserai: boolean;
  manufactory: boolean;
  guildhall: boolean;
}

/** Which throughput-driven commercial institutions a settlement is granted (design §6.10). */
export function commercialGrants(
  s: Settlement,
  ctx: SettlementTradeContext,
  topManufacturers: ReadonlySet<number>,
): CommercialGrants {
  const thr = s.economy.tradeThroughput;
  const modeChange = ctx.hasLandRoute && ctx.hasWaterRoute;
  let goodsAbove = 0;
  for (const g of MANUFACTURED_TRADE_GOODS) {
    if ((s.economy.production[g] ?? 0) > GUILDHALL_GOOD_MIN_TONNES) goodsAbove++;
  }
  return {
    market: throughputPerHead(s) >= MARKET_MIN_THROUGHPUT_PER_HEAD,
    warehouse: thr >= WAREHOUSE_MIN_THROUGHPUT,
    customsHouse: (modeChange || ctx.crossesPolityBorder) && thr >= CUSTOMS_HOUSE_MIN_THROUGHPUT,
    caravanserai: thr >= CARAVANSERAI_MIN_THROUGHPUT && !ctx.hasWaterRoute,
    manufactory: manufacturedOutput(s) >= MANUFACTORY_MIN_OUTPUT,
    guildhall: topManufacturers.has(s.id) || goodsAbove >= GUILDHALL_MIN_GOODS,
  };
}
