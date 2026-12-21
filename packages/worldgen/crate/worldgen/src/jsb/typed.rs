//! TypedArray (`Typed<T>`) and `Undefined` wrappers for JSB.

use serde::de::{self, Deserialize, Deserializer, Visitor};
use serde::ser::{Serialize, Serializer};
use std::fmt;
use std::ops::{Deref, DerefMut};

/// Element types of JS typed arrays.
pub trait Elem: Copy + Default + 'static {
    const KIND: u8;
    const SIZE: usize;
    const NAME: &'static str;
    #[cfg(feature = "ts-export")]
    const TS_NAME: &'static str;
    fn write_le(self, out: &mut Vec<u8>);
    fn read_le(b: &[u8]) -> Self;
}

macro_rules! elem {
    ($t:ty, $kind:expr, $name:expr, $ts_name:expr) => {
        impl Elem for $t {
            const KIND: u8 = $kind;
            const SIZE: usize = std::mem::size_of::<$t>();
            const NAME: &'static str = $name;
            #[cfg(feature = "ts-export")]
            const TS_NAME: &'static str = $ts_name;
            #[inline]
            fn write_le(self, out: &mut Vec<u8>) {
                out.extend_from_slice(&self.to_le_bytes());
            }
            #[inline]
            fn read_le(b: &[u8]) -> Self {
                <$t>::from_le_bytes(b.try_into().unwrap())
            }
        }
    };
}
elem!(i8, 1, "\0jsb:Int8Array", "Int8Array");
elem!(u8, 2, "\0jsb:Uint8Array", "Uint8Array");
elem!(i16, 4, "\0jsb:Int16Array", "Int16Array");
elem!(u16, 5, "\0jsb:Uint16Array", "Uint16Array");
elem!(i32, 6, "\0jsb:Int32Array", "Int32Array");
elem!(u32, 7, "\0jsb:Uint32Array", "Uint32Array");
elem!(f32, 8, "\0jsb:Float32Array", "Float32Array");
elem!(f64, 9, "\0jsb:Float64Array", "Float64Array");

/// A JS typed array (`Float32Array`, `Uint16Array`, ...) of element type `T`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Typed<T: Elem>(pub Vec<T>);

#[cfg(feature = "ts-export")]
impl<T: Elem> ts_rs::TS for Typed<T> {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;
    fn ident(_cfg: &ts_rs::Config) -> String {
        T::TS_NAME.to_owned()
    }
    fn name(_cfg: &ts_rs::Config) -> String {
        T::TS_NAME.to_owned()
    }
    fn inline(cfg: &ts_rs::Config) -> String {
        Self::name(cfg)
    }
}

pub type Int8Array = Typed<i8>;
pub type Uint8Array = Typed<u8>;
pub type Int16Array = Typed<i16>;
pub type Uint16Array = Typed<u16>;
pub type Int32Array = Typed<i32>;
pub type Uint32Array = Typed<u32>;
pub type Float32Array = Typed<f32>;
pub type Float64Array = Typed<f64>;

impl<T: Elem> Typed<T> {
    /// `new XArray(n)`: `n` zeros.
    pub fn zeros(n: usize) -> Self {
        Typed(vec![T::default(); n])
    }
}

impl<T: Elem> Deref for Typed<T> {
    type Target = Vec<T>;
    fn deref(&self) -> &Vec<T> {
        &self.0
    }
}
impl<T: Elem> DerefMut for Typed<T> {
    fn deref_mut(&mut self) -> &mut Vec<T> {
        &mut self.0
    }
}
impl<T: Elem> From<Vec<T>> for Typed<T> {
    fn from(v: Vec<T>) -> Self {
        Typed(v)
    }
}

/// Raw payload of a typed array as it crosses serde: kind byte, then LE elements.
pub(super) struct TypedBytes(pub(super) Vec<u8>);

impl Serialize for TypedBytes {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_bytes(&self.0)
    }
}

impl<T: Elem> Serialize for Typed<T> {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        let byte_len = self.0.len() * T::SIZE;
        let mut b = Vec::with_capacity(1 + byte_len);
        b.push(T::KIND);
        #[cfg(target_endian = "little")]
        {
            if byte_len > 0 {
                // SAFETY: `Elem` is only implemented for primitive little-endian integer/float types
                // with no padding bytes (`i8`, `u8`, `i16`, `u16`, `i32`, `u32`, `f32`, `f64`).
                let raw = unsafe { std::slice::from_raw_parts(self.0.as_ptr() as *const u8, byte_len) };
                b.extend_from_slice(raw);
            }
        }
        #[cfg(not(target_endian = "little"))]
        {
            for &x in &self.0 {
                x.write_le(&mut b);
            }
        }
        s.serialize_newtype_struct(T::NAME, &TypedBytes(b))
    }
}

impl<'de, T: Elem> Deserialize<'de> for Typed<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct V<T>(std::marker::PhantomData<T>);
        impl<'de, T: Elem> Visitor<'de> for V<T> {
            type Value = Typed<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                write!(f, "a {}", &T::NAME[5..])
            }
            fn visit_newtype_struct<D: Deserializer<'de>>(self, d: D) -> std::result::Result<Self::Value, D::Error> {
                d.deserialize_bytes(self)
            }
            fn visit_bytes<E: de::Error>(self, b: &[u8]) -> std::result::Result<Self::Value, E> {
                if b.first() != Some(&T::KIND) {
                    return Err(E::custom(format!("expected {}, got typed kind {:?}", &T::NAME[5..], b.first())));
                }
                let body = &b[1..];
                Ok(Typed(body.chunks_exact(T::SIZE).map(T::read_le).collect()))
            }
            fn visit_byte_buf<E: de::Error>(self, b: Vec<u8>) -> std::result::Result<Self::Value, E> {
                self.visit_bytes(&b)
            }
        }
        d.deserialize_newtype_struct(T::NAME, V(std::marker::PhantomData))
    }
}

/// An explicit JS `undefined` value (for the rare field that holds `undefined` under a present key).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Undefined;

impl Serialize for Undefined {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_unit()
    }
}
impl<'de> Deserialize<'de> for Undefined {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Undefined;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("undefined")
            }
            fn visit_unit<E>(self) -> std::result::Result<Undefined, E> {
                Ok(Undefined)
            }
        }
        d.deserialize_unit(V)
    }
}

// -------------------------------------------------------------------------------------------------
// Dynamic values

