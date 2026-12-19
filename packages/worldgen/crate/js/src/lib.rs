//! What the world generator shares with JavaScript across the WASM boundary: the JSB codec,
//! string-union enum macros, and integer-keyed map adapters.

pub mod collections;
pub mod id_map;
pub mod jsb;
pub mod macros;

pub use collections::{JsObject, JsRecord};
