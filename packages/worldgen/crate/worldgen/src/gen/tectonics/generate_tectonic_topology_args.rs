//! Port of packages/generator/src/tectonics/generate-tectonic-topology-args.ts.
//!
//! `state` is split into the fields the stage writes, so the generator can keep borrowing the mesh.

use crate::core::{TectonicBoundary, TectonicPlate, Volcano, WorldCells, WorldMeta};
use crate::gen::topology::heightmap_generator::HeightmapGenerator;

/// The arguments of `generateTectonicTopology`, as its parts take them.
pub struct GenerateTectonicTopologyArgs<'g, 'm> {
    pub cells: &'g mut WorldCells,
    pub tectonic_plates: &'g mut Vec<TectonicPlate>,
    pub tectonic_boundaries: &'g mut Vec<TectonicBoundary>,
    pub volcanoes: &'g mut Vec<Volcano>,
    pub gen: &'g mut HeightmapGenerator<'m>,
    pub meta: &'m WorldMeta,
}
