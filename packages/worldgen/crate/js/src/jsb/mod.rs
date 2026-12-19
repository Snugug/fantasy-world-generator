//! JSB: a lossless binary encoding of JavaScript values, shared with `packages/worldgen/src/jsb.ts`.
//!
//! It carries everything that matters for byte-identity and that JSON loses: typed arrays (by
//! kind), `undefined` vs absent keys vs `null`, `-0`, `NaN`/`Infinity`, object key order, `Map`s
//! and `Set`s. Rust values reach it through serde: structs become objects with fields in
//! declaration order, `Vec`s/tuples become arrays, unit enum variants become strings, `Option::None`
//! becomes `null` (or an absent key with `#[serde(skip_serializing_if = "Option::is_none")]`).
//!
//! Wire format (all little-endian):
//! ```text
//! file   := "JSB1" value
//! value  := 0x00                          undefined
//!         | 0x01                          null
//!         | 0x02 | 0x03                   false | true
//!         | 0x04 f64                      number
//!         | 0x05 varint utf8-bytes        string
//!         | 0x06 varint value*            array
//!         | 0x07 varint (string value)*   object   (string = varint utf8-bytes, no tag)
//!         | 0x08 kind varint bytes        typed array (varint = element count; raw LE elements)
//!         | 0x09 varint (value value)*    Map
//!         | 0x0A varint value*            Set
//! kind   := 1 Int8 | 2 Uint8 | 3 Uint8Clamped | 4 Int16 | 5 Uint16 | 6 Int32 | 7 Uint32
//!         | 8 Float32 | 9 Float64
//! varint := unsigned LEB128
//! ```

use std::fmt;

pub const MAGIC: &[u8; 4] = b"JSB1";

pub mod tag {
    pub const UNDEFINED: u8 = 0;
    pub const NULL: u8 = 1;
    pub const FALSE: u8 = 2;
    pub const TRUE: u8 = 3;
    pub const NUMBER: u8 = 4;
    pub const STRING: u8 = 5;
    pub const ARRAY: u8 = 6;
    pub const OBJECT: u8 = 7;
    pub const TYPED: u8 = 8;
    pub const MAP: u8 = 9;
    pub const SET: u8 = 10;
}

// -------------------------------------------------------------------------------------------------
// Errors

#[derive(Debug)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Error {}
impl serde::ser::Error for Error {
    fn custom<T: fmt::Display>(msg: T) -> Self {
        Error(msg.to_string())
    }
}
impl serde::de::Error for Error {
    fn custom<T: fmt::Display>(msg: T) -> Self {
        Error(msg.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

// -------------------------------------------------------------------------------------------------
// Typed arrays


mod de;
mod de_access;
mod ser;
mod ser_map;
mod typed;
mod value;

pub use de::{from_bytes, Reader};
pub use ser::{to_bytes, SeqWriter, Writer};
pub use ser_map::{as_js_map, field, MapWriter};
pub use typed::{
    Elem, Float32Array, Float64Array, Int16Array, Int32Array, Int8Array, Typed, Uint16Array, Uint32Array,
    Uint8Array, Undefined,
};
pub use value::Value;

#[cfg(test)]
mod tests;
