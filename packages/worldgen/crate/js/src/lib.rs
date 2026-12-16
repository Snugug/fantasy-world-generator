//! What the world generator shares with JavaScript across the WASM boundary: the JSB codec, the
//! collections whose order the JS side sees (`JsMap`, `JsSet`, `JsObject`), the JS string-union enums,
//! and the few JS number conversions the world format relies on.

pub mod collections;
pub mod macros;
pub mod conv;
pub mod jsb;

pub use collections::{JsMap, JsObject, JsSet};
pub use conv::*;
