//! Serde adapters for `BTreeMap<u32, V>` serialized as JS objects with stringified decimal keys
//! in ascending numeric order (matching JS property order for integer keys).

use serde::de::{MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::BTreeMap;
use std::fmt;

/// Serializes `BTreeMap<u32, V>` as a JS object `{ "1": v, "2": v, ... }`.
pub fn serialize<V: Serialize, S: Serializer>(map: &BTreeMap<u32, V>, s: S) -> Result<S::Ok, S::Error> {
    let mut m = s.serialize_map(Some(map.len()))?;
    for (k, v) in map {
        m.serialize_entry(&k.to_string(), v)?;
    }
    m.end()
}

/// Deserializes a JS object with decimal `u32` string keys into `BTreeMap<u32, V>`.
pub fn deserialize<'de, V: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> Result<BTreeMap<u32, V>, D::Error> {
    struct MapVisitor<V>(std::marker::PhantomData<V>);
    impl<'de, V: Deserialize<'de>> Visitor<'de> for MapVisitor<V> {
        type Value = BTreeMap<u32, V>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("a map with decimal u32 keys")
        }
        fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
            let mut out = BTreeMap::new();
            while let Some((k, v)) = a.next_entry::<String, V>()? {
                let id = k.parse::<u32>().map_err(serde::de::Error::custom)?;
                out.insert(id, v);
            }
            Ok(out)
        }
    }
    d.deserialize_map(MapVisitor(std::marker::PhantomData))
}

/// Serde adapter for `Option<BTreeMap<u32, V>>`.
pub mod opt {
    use super::*;

    #[derive(Serialize)]
    struct Wrap<'a, V: Serialize>(#[serde(with = "super")] &'a BTreeMap<u32, V>);

    #[derive(Deserialize)]
    #[serde(bound(deserialize = "V: Deserialize<'de>"))]
    struct WrapDe<V>(#[serde(with = "super")] BTreeMap<u32, V>);

    pub fn serialize<V: Serialize, S: Serializer>(opt: &Option<BTreeMap<u32, V>>, s: S) -> Result<S::Ok, S::Error> {
        match opt {
            Some(m) => s.serialize_some(&Wrap(m)),
            None => s.serialize_none(),
        }
    }

    pub fn deserialize<'de, V: Deserialize<'de>, D: Deserializer<'de>>(
        d: D,
    ) -> Result<Option<BTreeMap<u32, V>>, D::Error> {
        Option::<WrapDe<V>>::deserialize(d).map(|o| o.map(|w| w.0))
    }
}
