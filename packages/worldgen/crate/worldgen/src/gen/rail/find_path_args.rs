//! Port of packages/generator/src/rail/find-path-args.ts.
//!
//! The arguments of `findEngineeredRailPath`, as its parts take them. In the port the search's
//! parts take these as plain parameters (the metrics and the graph are borrowed `&mut` by the
//! search while the parts read them), so only the read-only ones are bundled here.


