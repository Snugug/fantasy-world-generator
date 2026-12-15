//! Dynamic `Value` enum for untyped JSB trees.

use super::typed::TypedBytes;
use serde::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde::ser::{self, Serialize, Serializer};
use std::fmt;

/// Any JS value, for data whose shape is not (yet) typed. Object keys keep their order.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Value>),
    Object(Vec<(String, Value)>),
    /// Typed array: kind byte and raw LE element bytes.
    Typed(u8, Vec<u8>),
    Map(Vec<(Value, Value)>),
    Set(Vec<Value>),
}

impl Value {
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Object(kv) => kv.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
}

impl Serialize for Value {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        use ser::{SerializeMap, SerializeSeq};
        match self {
            Value::Undefined => s.serialize_unit(),
            Value::Null => s.serialize_none(),
            Value::Bool(b) => s.serialize_bool(*b),
            Value::Number(n) => s.serialize_f64(*n),
            Value::String(t) => s.serialize_str(t),
            Value::Array(a) => {
                let mut q = s.serialize_seq(Some(a.len()))?;
                for v in a {
                    q.serialize_element(v)?;
                }
                q.end()
            }
            Value::Object(kv) => {
                let mut m = s.serialize_map(Some(kv.len()))?;
                for (k, v) in kv {
                    m.serialize_entry(k, v)?;
                }
                m.end()
            }
            Value::Typed(kind, bytes) => {
                let mut b = Vec::with_capacity(bytes.len() + 1);
                b.push(*kind);
                b.extend_from_slice(bytes);
                s.serialize_newtype_struct("\0jsb:TypedAny", &TypedBytes(b))
            }
            Value::Map(kv) => s.serialize_newtype_struct("\0jsb:Map", &MapPairs(kv)),
            Value::Set(items) => s.serialize_newtype_struct("\0jsb:Set", items),
        }
    }
}

struct MapPairs<'a>(&'a Vec<(Value, Value)>);
impl Serialize for MapPairs<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        use ser::SerializeSeq;
        let mut q = s.serialize_seq(Some(self.0.len()))?;
        for (k, v) in self.0 {
            q.serialize_element(k)?;
            q.serialize_element(v)?;
        }
        q.end()
    }
}

impl<'de> Deserialize<'de> for Value {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Value;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JS value")
            }
            fn visit_unit<E>(self) -> std::result::Result<Value, E> {
                Ok(Value::Undefined)
            }
            fn visit_none<E>(self) -> std::result::Result<Value, E> {
                Ok(Value::Null)
            }
            fn visit_bool<E>(self, b: bool) -> std::result::Result<Value, E> {
                Ok(Value::Bool(b))
            }
            fn visit_f64<E>(self, n: f64) -> std::result::Result<Value, E> {
                Ok(Value::Number(n))
            }
            fn visit_i64<E>(self, n: i64) -> std::result::Result<Value, E> {
                Ok(Value::Number(n as f64))
            }
            fn visit_u64<E>(self, n: u64) -> std::result::Result<Value, E> {
                Ok(Value::Number(n as f64))
            }
            fn visit_str<E>(self, s: &str) -> std::result::Result<Value, E> {
                Ok(Value::String(s.to_string()))
            }
            fn visit_string<E>(self, s: String) -> std::result::Result<Value, E> {
                Ok(Value::String(s))
            }
            fn visit_bytes<E>(self, b: &[u8]) -> std::result::Result<Value, E> {
                Ok(Value::Typed(b[0], b[1..].to_vec()))
            }
            fn visit_byte_buf<E>(self, b: Vec<u8>) -> std::result::Result<Value, E> {
                Ok(Value::Typed(b[0], b[1..].to_vec()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> std::result::Result<Value, A::Error> {
                let mut v = Vec::new();
                while let Some(x) = a.next_element()? {
                    v.push(x);
                }
                Ok(Value::Array(v))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> std::result::Result<Value, A::Error> {
                let mut v = Vec::new();
                while let Some(k) = a.next_key::<Value>()? {
                    let val = a.next_value()?;
                    match k {
                        Value::String(s) => v.push((s, val)),
                        other => return Err(de::Error::custom(format!("non-string object key {:?}", other))),
                    }
                }
                Ok(Value::Object(v))
            }
            fn visit_newtype_struct<D: Deserializer<'de>>(self, d: D) -> std::result::Result<Value, D::Error> {
                // Map / Set arrive as a newtype around a sequence (see the deserializer).
                d.deserialize_any(self)
            }
        }
        d.deserialize_any(V)
    }
}

// -------------------------------------------------------------------------------------------------
// Writer

