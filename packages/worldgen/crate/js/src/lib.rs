//! JavaScript semantics, exactly as V8 14.6 (Node 26) gives them, for the byte-identical port of the
//! TypeScript world generator. Every ported module reaches JS behaviour through this crate and never
//! through the platform: `f64::sin` and friends differ between x86_64 and wasm32 and from V8.
//!
//! See `../../PORTING.md` for the rules that map each TypeScript construct onto these items.

pub mod collections;
pub mod macros;
pub mod conv;
pub mod jsb;
pub mod math;
pub mod num;
pub mod sort;
pub mod unicode;

pub use collections::{JsMap, JsObject, JsSet, NumKey};
pub use conv::*;
