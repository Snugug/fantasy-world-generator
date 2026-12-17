//! What the world generator shares with JavaScript across the WASM boundary: the JSB codec, the
//! collections whose order the JS side sees (`JsMap`, `JsSet`, `JsObject`) and the JS string-union enums.

pub mod collections;
pub mod macros;
pub mod jsb;

pub use collections::{JsMap, JsObject, JsRecord, JsSet};
