//! A world as a snapshot: the world `to_jsb` gives, packed, without the parts that are rebuilt
//! exactly from the rest when it is reopened.
//!
//! The mesh is a function of the world's settings and the coastline polygons of the mesh and the
//! waterbody ids, and both take milliseconds to build. A snapshot leaves each out only after
//! checking, as it is written, that the rebuilt part encodes to the same bytes as the world's own,
//! and records a hash of those bytes; a world where one differs (an edited mesh, say) is stored
//! whole. On reopening, a rebuilt part whose hash differs (a generator that builds it differently)
//! refuses the snapshot rather than open a different world.
//!
//! Layout: a flags byte, one 8-byte hash per part left out (mesh first), then the packed world.

use super::{pack, unpack};
use crate::core::{MeshGraph, WorldMeta, WorldState};
use crate::gen::hydrology::extract_contour_polygons::landmass_polygons;
use crate::gen::mesh::build_mesh;
use crate::jsb::{self, Value};
use crate::loaded_world::LoadedWorld;
use serde::{de::DeserializeOwned, Serialize};

/// Flags in a world snapshot's first byte: which parts were left out to be rebuilt.
const REBUILD_MESH: u8 = 1;
const REBUILD_LANDMASS: u8 = 2;

const MESH: &str = "mesh";
const LANDMASS: &str = "landmassPolygons";
const HASH_BYTES: usize = 8;
/// The most cells a mesh is rebuilt for: several times what the settings allow.
const MAX_REBUILT_CELLS: u32 = 1_000_000;

fn text<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn refuse<T>(why: &str) -> Result<T, String> {
    Err(format!("snapshot: {why}"))
}

fn bytes_of<T: Serialize>(value: &T) -> Result<Vec<u8>, String> {
    jsb::to_bytes(value).map_err(text)
}

/// `value` as another type of the same JSB shape.
fn recode<T: Serialize, U: DeserializeOwned>(value: &T) -> Result<U, String> {
    jsb::from_bytes(&bytes_of(value)?).map_err(text)
}

/// FNV-1a (64-bit) of `bytes`.
fn hash(bytes: &[u8]) -> [u8; HASH_BYTES] {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, &b| (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3)).to_le_bytes()
}

/// Puts `with` in place of the world's field `key`; false when the world has no such field.
fn replace(world: &mut Value, key: &str, with: Value) -> bool {
    let Value::Object(fields) = world else { return false };
    let Some(field) = fields.iter_mut().find(|(k, _)| k == key) else { return false };
    field.1 = with;
    true
}

/// Whether the mesh's own lists agree with its counts, and `per_cell` values cover its cells: what
/// rebuilding the coastlines reads.
fn mesh_is_sound(mesh: &MeshGraph, per_cell: usize) -> bool {
    let (cells, vertices) = (mesh.cell_count as usize, mesh.vertex_count as usize);
    let listed = |offsets: &[u32], ids: &[u32], below: usize| {
        offsets.len() == cells + 1
            && offsets.first() == Some(&0)
            && offsets.last().is_some_and(|&end| end as usize == ids.len())
            && offsets.windows(2).all(|w| w[0] <= w[1])
            && ids.iter().all(|&id| (id as usize) < below)
    };
    per_cell == cells
        && [mesh.cell_lon.len(), mesh.cell_lat.len(), mesh.cell_boundary_flags.len()] == [cells; 3]
        && [mesh.vertex_lon.len(), mesh.vertex_lat.len()] == [vertices; 2]
        && listed(&mesh.cell_vertex_offsets, &mesh.cell_vertex_ids, vertices)
        && listed(&mesh.cell_neighbor_offsets, &mesh.cell_neighbor_ids, cells)
}

/// The mesh of the world whose settings `world` holds, as its JSB bytes.
fn rebuilt_mesh(world: &Value) -> Result<Vec<u8>, String> {
    let Some(meta) = world.get("meta") else { return refuse("a world without settings") };
    let meta: WorldMeta = recode(meta)?;
    if meta.params.target_cell_count > MAX_REBUILT_CELLS {
        return refuse("a world of more cells than any world has");
    }
    bytes_of(&build_mesh(&meta))
}

/// The header's hashes, in order, and the packed world after them.
fn split_header(flags: u8, rest: &[u8]) -> Result<(Vec<&[u8]>, &[u8]), String> {
    let count = flags.count_ones() as usize;
    if flags & !(REBUILD_MESH | REBUILD_LANDMASS) != 0 || rest.len() < count * HASH_BYTES {
        return refuse("not a world snapshot this version reads");
    }
    let (hashes, packed) = rest.split_at(count * HASH_BYTES);
    Ok((hashes.chunks(HASH_BYTES).collect(), packed))
}

impl LoadedWorld {
    /// This world as a snapshot; `from_snapshot` gives back the same world.
    pub fn to_snapshot(&self) -> Result<Vec<u8>, String> {
        let mut world: Value = jsb::from_bytes(&self.to_jsb()?).map_err(text)?;
        let mut out = vec![0];
        let mesh = bytes_of(&self.state.mesh)?;
        let sound = mesh_is_sound(&self.state.mesh, self.state.cells.waterbody_id.len());
        if rebuilt_mesh(&world).is_ok_and(|rebuilt| rebuilt == mesh) && replace(&mut world, MESH, Value::Undefined) {
            out[0] |= REBUILD_MESH;
            out.extend_from_slice(&hash(&mesh));
        }
        let coast = bytes_of(&self.state.landmass_polygons)?;
        if sound && bytes_of(&landmass_polygons(&self.state))? == coast && replace(&mut world, LANDMASS, Value::Array(Vec::new())) {
            out[0] |= REBUILD_LANDMASS;
            out.extend_from_slice(&hash(&coast));
        }
        out.extend_from_slice(&pack(&world));
        Ok(out)
    }

    /// Reopens a world from its snapshot.
    pub fn from_snapshot(snapshot: &[u8]) -> Result<Self, String> {
        let Some((&flags, rest)) = snapshot.split_first() else { return refuse("no bytes") };
        let (hashes, packed) = split_header(flags, rest)?;
        let mut hashes = hashes.into_iter();
        let mut world = unpack(packed).map_err(text)?;
        if flags & REBUILD_MESH != 0 {
            let mesh = rebuilt_mesh(&world)?;
            if hashes.next() != Some(&hash(&mesh)) || !replace(&mut world, MESH, jsb::from_bytes(&mesh).map_err(text)?) {
                return refuse("its mesh is not the one this version builds");
            }
        }
        let mut state: WorldState = recode(&world)?;
        if flags & REBUILD_LANDMASS != 0 {
            if !mesh_is_sound(&state.mesh, state.cells.waterbody_id.len()) {
                return refuse("a mesh that does not agree with itself");
            }
            state.landmass_polygons = landmass_polygons(&state);
            if hashes.next() != Some(&hash(&bytes_of(&state.landmass_polygons)?)) {
                return refuse("its coastlines are not the ones this version builds");
            }
        }
        Ok(Self::from_state(state))
    }

    /// The JSB bytes of the world a snapshot holds.
    pub fn snapshot_to_jsb(snapshot: &[u8]) -> Result<Vec<u8>, String> {
        Self::from_snapshot(snapshot)?.to_jsb()
    }
}
