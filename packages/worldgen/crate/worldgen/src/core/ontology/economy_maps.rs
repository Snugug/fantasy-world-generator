//! Fixed-size, zero-allocation economy maps (`WealthShares`, `SectorShares`, `GoodTonnes`)
//! serialized to JS objects over the WASM boundary.

use super::route::{EconomicSector, TradeGood, TRADE_GOOD_COUNT};
use serde::de::{MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;

/// Settlement wealth-stratum shares (`Record<WealthStratum, number>`).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct WealthShares {
    pub destitute: f64,
    pub poor: f64,
    pub modest: f64,
    pub affluent: f64,
    pub elite: f64,
}

/// Sparse map from `EconomicSector` to normalized weight (`Partial<Record<EconomicSector, number>>`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SectorShares {
    vals: [f64; 18],
    present: u32,
}

#[cfg(feature = "ts-export")]
impl ts_rs::TS for SectorShares {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;
    fn ident(_cfg: &ts_rs::Config) -> String {
        "Partial<Record<EconomicSector, number>>".to_owned()
    }
    fn name(_cfg: &ts_rs::Config) -> String {
        "Partial<Record<EconomicSector, number>>".to_owned()
    }
    fn inline(cfg: &ts_rs::Config) -> String {
        Self::name(cfg)
    }
}

impl SectorShares {
    pub fn new() -> Self {
        Self::default()
    }

    #[inline]
    pub fn get(&self, s: EconomicSector) -> Option<f64> {
        if self.present & (1 << s as u32) != 0 {
            Some(self.vals[s as usize])
        } else {
            None
        }
    }

    #[inline]
    pub fn get_or0(&self, s: EconomicSector) -> f64 {
        self.get(s).unwrap_or(0.0)
    }

    #[inline]
    pub fn set(&mut self, s: EconomicSector, v: f64) {
        self.present |= 1 << s as u32;
        self.vals[s as usize] = v;
    }

    pub fn iter(&self) -> impl Iterator<Item = (EconomicSector, f64)> + '_ {
        EconomicSector::ALL
            .iter()
            .copied()
            .filter(|&s| self.present & (1 << s as u32) != 0)
            .map(|s| (s, self.vals[s as usize]))
    }

    pub fn values(&self) -> impl Iterator<Item = f64> + '_ {
        self.iter().map(|(_, v)| v)
    }
}

impl Serialize for SectorShares {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(self.present.count_ones() as usize))?;
        for (sector, v) in self.iter() {
            m.serialize_entry(sector.as_str(), &v)?;
        }
        m.end()
    }
}

impl<'de> Deserialize<'de> for SectorShares {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = SectorShares;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a map of economic sectors to weights")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<SectorShares, A::Error> {
                let mut out = SectorShares::new();
                while let Some((sector, v)) = a.next_entry::<EconomicSector, f64>()? {
                    out.set(sector, v);
                }
                Ok(out)
            }
        }
        d.deserialize_map(V)
    }
}

/// Sparse map from `TradeGood` to annual tonnes (`Partial<Record<TradeGood, number>>`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GoodTonnes {
    vals: [f64; TRADE_GOOD_COUNT],
    present: u32,
}

#[cfg(feature = "ts-export")]
impl ts_rs::TS for GoodTonnes {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;
    fn ident(_cfg: &ts_rs::Config) -> String {
        "Partial<Record<TradeGood, number>>".to_owned()
    }
    fn name(_cfg: &ts_rs::Config) -> String {
        "Partial<Record<TradeGood, number>>".to_owned()
    }
    fn inline(cfg: &ts_rs::Config) -> String {
        Self::name(cfg)
    }
}

impl GoodTonnes {
    pub fn new() -> Self {
        Self::default()
    }

    #[inline]
    pub fn get(&self, g: TradeGood) -> Option<f64> {
        if self.present & (1 << g as u32) != 0 {
            Some(self.vals[g as usize])
        } else {
            None
        }
    }

    #[inline]
    pub fn get_or0(&self, g: TradeGood) -> f64 {
        self.get(g).unwrap_or(0.0)
    }

    #[inline]
    pub fn set(&mut self, g: TradeGood, v: f64) {
        self.present |= 1 << g as u32;
        self.vals[g as usize] = v;
    }

    #[inline]
    pub fn present_mask(&self) -> u32 {
        self.present
    }

    pub fn iter(&self) -> impl Iterator<Item = (TradeGood, f64)> + '_ {
        TradeGood::ALL
            .iter()
            .copied()
            .filter(|&g| self.present & (1 << g as u32) != 0)
            .map(|g| (g, self.vals[g as usize]))
    }

    pub fn values(&self) -> impl Iterator<Item = f64> + '_ {
        self.iter().map(|(_, v)| v)
    }
}

impl Serialize for GoodTonnes {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(self.present.count_ones() as usize))?;
        for (g, v) in self.iter() {
            m.serialize_entry(g.as_str(), &v)?;
        }
        m.end()
    }
}

impl<'de> Deserialize<'de> for GoodTonnes {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = GoodTonnes;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a map of trade goods to tonnes")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<GoodTonnes, A::Error> {
                let mut out = GoodTonnes::new();
                while let Some((g, v)) = a.next_entry::<TradeGood, f64>()? {
                    out.set(g, v);
                }
                Ok(out)
            }
        }
        d.deserialize_map(V)
    }
}
