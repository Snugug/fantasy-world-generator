//! Goods demand (`append_goods_demand`): each good shipped from its sellers to its buyers,
//! cheapest delivered cost first.

use super::compute_production_and_demand::{reach_cost, DemandPair, EconSettlement, TrafficClass, MIN_SHIPMENT_TONNES};
use crate::core::{TradeGood, TRADE_GOODS, TRADE_GOOD_SPECS};
use rayon::prelude::*;

/// `f64::total_cmp`'s order as an unsigned integer: `total_order_key(x) < total_order_key(y)`
/// exactly when `x.total_cmp(&y)` is `Less` (the same bit transform, with the sign bit flipped so
/// that the signed comparison becomes an unsigned one).
#[inline]
fn total_order_key(x: f64) -> u64 {
    let bits = x.to_bits() as i64;
    ((bits ^ ((((bits >> 63) as u64) >> 1) as i64)) as u64) ^ (1 << 63)
}

/// A shipment candidate as one sort key: delivered cost (in `total_cmp` order), then the seller's
/// and the buyer's position. Positions are in id order and ids are distinct, so this is the order
/// "cheapest first, then lower seller id, then lower buyer id", and no two candidates tie.
#[inline]
fn candidate_key(cost: f64, fi: usize, ti: usize) -> u128 {
    (u128::from(total_order_key(cost)) << 64) | ((fi as u128) << 32) | ti as u128
}

/// What shipping one good after another reuses: each settlement's surplus (positive) or deficit
/// (negative) of the good by position, the buyers' positions, and the candidates' sort keys.
#[derive(Default)]
struct ShipScratch {
    remaining: Vec<Option<f64>>,
    buyers: Vec<u32>,
    candidates: Vec<u128>,
}

/// The positions of the seller and the buyer in a candidate's sort key.
#[inline]
fn candidate_ends(key: u128) -> (usize, usize) {
    (((key >> 32) & 0xffff_ffff) as usize, (key & 0xffff_ffff) as usize)
}

/// Moves the candidates that can still ship to the front and returns how many there are. A
/// seller with no more than the smallest shipment left, or a buyer wanting no more than that,
/// ships nothing again: its amount only changes when it ships.
fn retain_live(candidates: &mut [u128], remaining: &[Option<f64>]) -> usize {
    let mut live = 0;
    for k in 0..candidates.len() {
        let (fi, ti) = candidate_ends(candidates[k]);
        if remaining[fi].unwrap() <= MIN_SHIPMENT_TONNES || -remaining[ti].unwrap() <= MIN_SHIPMENT_TONNES {
            continue;
        }
        candidates[live] = candidates[k];
        live += 1;
    }
    live
}

/// The candidate shipments of one good within `reach`, as sort keys; returns the number of sellers.
fn collect_candidates(
    sorted: &[&EconSettlement<'_>],
    cost: impl Fn(usize, usize) -> f64,
    reach: f64,
    scratch: &mut ShipScratch,
) -> usize {
    let ShipScratch { remaining, buyers, candidates } = scratch;
    // `remaining` holds no NaN (only amounts above the shipment threshold are kept), so a buyer,
    // "not `>= 0`", is exactly a settlement with a negative amount.
    buyers.clear();
    buyers.extend((0..sorted.len()).filter(|&ti| remaining[ti].unwrap_or(0.0) < 0.0).map(|ti| ti as u32));
    candidates.clear();
    let mut sellers = 0;
    for (fi, left) in remaining.iter().enumerate() {
        if left.unwrap_or(0.0) <= 0.0 {
            continue;
        }
        sellers += 1;
        for &ti in buyers.iter() {
            let c = cost(fi, ti as usize);
            if c.is_finite() && c <= reach {
                candidates.push(candidate_key(c, fi, ti as usize));
            }
        }
    }
    sellers
}

/// Ships one good from the sellers to the buyers, cheapest delivered cost first, within `reach`.
///
/// The candidates are taken in sorted order a batch of the cheapest at a time, and before each
/// batch those that can no longer ship are dropped unsorted: every shipment exhausts its seller
/// or its buyer, so most candidates are never reached while both ends still have goods to move.
fn ship_good(
    sorted: &[&EconSettlement<'_>],
    cost: impl Fn(usize, usize) -> f64,
    reach: f64,
    scratch: &mut ShipScratch,
    mut ship: impl FnMut(u32, u32, f64),
) {
    let sellers = collect_candidates(sorted, cost, reach, scratch);
    let ShipScratch { remaining, buyers, candidates } = scratch;
    let mut rest: &mut [u128] = candidates.as_mut_slice();
    let mut batch = usize::max(64, 4 * (sellers + buyers.len()));
    let mut live = rest.len();
    while live > 0 {
        let (alive, _) = std::mem::take(&mut rest).split_at_mut(live);
        let k = batch.min(live);
        if k < live {
            alive.select_nth_unstable(k - 1);
        }
        let (head, tail) = alive.split_at_mut(k);
        head.sort_unstable();
        for &key in head.iter() {
            let (fi, ti) = candidate_ends(key);
            let tonnes = f64::min(remaining[fi].unwrap(), -remaining[ti].unwrap());
            if tonnes <= MIN_SHIPMENT_TONNES {
                continue;
            }
            remaining[fi] = Some(remaining[fi].unwrap() - tonnes);
            remaining[ti] = Some(remaining[ti].unwrap() + tonnes);
            ship(sorted[fi].id, sorted[ti].id, tonnes);
        }
        rest = tail;
        live = retain_live(rest, remaining);
        batch *= 4;
    }
}

/// Appends to `pairs` the shipments of `good`, cheapest delivered cost first, within its reach.
fn append_good(
    sorted: &[&EconSettlement<'_>],
    cost: impl Fn(usize, usize) -> f64,
    good: TradeGood,
    scratch: &mut ShipScratch,
    pairs: &mut Vec<DemandPair>,
) {
    // `remaining` is a Map keyed by settlement id; only lookups are made, so a dense array by
    // sorted position serves.
    let reach = reach_cost(TRADE_GOOD_SPECS[good as usize].value_to_weight);
    scratch.remaining.clear();
    scratch.remaining.resize(sorted.len(), None);
    for (i, s) in sorted.iter().enumerate() {
        let v = s.goods.surplus_deficit.get_or0(good);
        if v.abs() > MIN_SHIPMENT_TONNES {
            scratch.remaining[i] = Some(v);
        }
    }
    ship_good(sorted, cost, reach, scratch, |from_id, to_id, tonnes| {
        pairs.push(DemandPair { from_id, to_id, tonnes, cls: TrafficClass::Goods, good: Some(good) });
    });
}

/// Goods demand: every good in turn.
pub(super) fn append_goods_demand(sorted: &[&EconSettlement<'_>], cost: impl Fn(usize, usize) -> f64, pairs: &mut Vec<DemandPair>) {
    let mut scratch = ShipScratch::default();
    for &good in TRADE_GOODS {
        append_good(sorted, &cost, good, &mut scratch, pairs);
    }
}

/// `append_goods_demand` with each good's shipments worked out on the rayon pool. A good's
/// shipments depend on no other good's, and they are appended in the goods' order.
pub(super) fn append_goods_demand_in_parallel(
    sorted: &[&EconSettlement<'_>],
    cost: impl Fn(usize, usize) -> f64 + Sync,
    pairs: &mut Vec<DemandPair>,
) {
    let per_good: Vec<Vec<DemandPair>> = TRADE_GOODS
        .par_iter()
        .map_init(ShipScratch::default, |scratch, &good| {
            let mut shipped = Vec::new();
            append_good(sorted, &cost, good, scratch, &mut shipped);
            shipped
        })
        .collect();
    for shipped in per_good {
        pairs.extend(shipped);
    }
}

#[cfg(test)]
mod tests {
    use super::total_order_key;
    use crate::core::{AdministrativeTier, GoodTonnes, TradeGood};
    use crate::gen::economy_trade::{build_demand, build_demand_by_position, DemandPair, EconSettlement, SettlementGoods};

    #[test]
    fn sort_keys_order_as_total_cmp_does() {
        let xs = [f64::NEG_INFINITY, -2.5, -0.0, 0.0, 1e-300, 1.0, 1.000_000_000_000_000_2, f64::INFINITY];
        for &a in &xs {
            for &b in &xs {
                assert_eq!(total_order_key(a).cmp(&total_order_key(b)), a.total_cmp(&b), "{a} against {b}");
            }
        }
    }

    /// A delivered cost with many ties between pairs.
    fn cost(a: usize, b: usize) -> f64 {
        ((a * 37 + b * 91) % 23) as f64
    }

    /// Eighty settlements, alternately selling and buying grain in differing amounts.
    fn grain_traders() -> Vec<SettlementGoods> {
        (0..80)
            .map(|i| {
                let mut goods = SettlementGoods { production: GoodTonnes::new(), demand: GoodTonnes::new(), surplus_deficit: GoodTonnes::new() };
                let tonnes = 5.0 + ((i * 13) % 17) as f64;
                goods.surplus_deficit.set(TradeGood::Grain, if i % 2 == 0 { tonnes } else { -tonnes });
                goods
            })
            .collect()
    }

    /// The shipments made by taking every seller-buyer pair in order of cost, then seller, then buyer.
    fn shipments_in_plain_order(goods: &[SettlementGoods]) -> Vec<(u32, u32, f64)> {
        let mut left: Vec<f64> = goods.iter().map(|g| g.surplus_deficit.get_or0(TradeGood::Grain)).collect();
        let mut all: Vec<(usize, usize)> = Vec::new();
        for f in (0..left.len()).filter(|&f| left[f] > 0.0) {
            all.extend((0..left.len()).filter(|&t| left[t] < 0.0).map(|t| (f, t)));
        }
        all.sort_by(|x, y| cost(x.0, x.1).total_cmp(&cost(y.0, y.1)).then(x.cmp(y)));
        let mut shipped = Vec::new();
        for (f, t) in all {
            let tonnes = f64::min(left[f], -left[t]);
            if tonnes > 0.0 {
                left[f] -= tonnes;
                left[t] += tonnes;
                shipped.push((f as u32, t as u32, tonnes));
            }
        }
        shipped
    }

    #[test]
    fn goods_ship_in_order_of_cost_whether_asked_by_id_or_by_position() {
        let goods = grain_traders();
        let settlements: Vec<EconSettlement<'_>> = goods
            .iter()
            .enumerate()
            .map(|(i, g)| EconSettlement { id: i as u32, polity_id: 1, tier: AdministrativeTier::None, population: 100.0, goods: g })
            .collect();
        let by_id = build_demand(&settlements, |a, b| cost(a as usize, b as usize), &[], &[], |_, _| f64::INFINITY);
        let by_position = build_demand_by_position(&settlements, cost, &[], &[], |_, _| f64::INFINITY);
        assert_eq!(by_id, by_position);
        let shipped: Vec<(u32, u32, f64)> = by_position.iter().map(|p: &DemandPair| (p.from_id, p.to_id, p.tonnes)).collect();
        assert_eq!(shipped, shipments_in_plain_order(&goods));
        assert!(shipped.len() > 40, "the trade should take more than one batch of candidates");
    }
}
