//! A world as a snapshot: the world `to_jsb` gives, packed, without the parts that are rebuilt
//! exactly from the rest when it is reopened.
//!
//! The mesh is a function of the world's settings and the coastline polygons of the mesh and the
//! waterbody ids, and both take milliseconds to build. A snapshot leaves each out only after
//! checking, as it is written, that the rebuilt part equals the world's own; a world where one
//! differs (an edited mesh, say) is stored whole.

use super::{pack, unpack};
use crate::core::{WorldMeta, WorldState};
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

fn text<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// `value` as another type of the same JSB shape.
fn recode<T: Serialize, U: DeserializeOwned>(value: &T) -> Result<U, String> {
    jsb::from_bytes(&jsb::to_bytes(value).map_err(text)?).map_err(text)
}

/// Puts `with` in place of the world's field `key`; false when the world has no such field.
fn replace(world: &mut Value, key: &str, with: Value) -> bool {
    let Value::Object(fields) = world else { return false };
    let Some(field) = fields.iter_mut().find(|(k, _)| k == key) else { return false };
    field.1 = with;
    true
}

impl LoadedWorld {
    /// This world as a snapshot; `from_snapshot` gives back the same world.
    pub fn to_snapshot(&self) -> Result<Vec<u8>, String> {
        let mut world: Value = jsb::from_bytes(&self.to_jsb()?).map_err(text)?;
        let mut flags = 0;
        if build_mesh(&self.state.meta) == self.state.mesh && replace(&mut world, MESH, Value::Undefined) {
            flags |= REBUILD_MESH;
        }
        if landmass_polygons(&self.state) == self.state.landmass_polygons && replace(&mut world, LANDMASS, Value::Array(Vec::new())) {
            flags |= REBUILD_LANDMASS;
        }
        let mut out = vec![flags];
        out.extend_from_slice(&pack(&world));
        Ok(out)
    }

    /// Reopens a world from its snapshot.
    pub fn from_snapshot(snapshot: &[u8]) -> Result<Self, String> {
        let Some((&flags, packed)) = snapshot.split_first() else { return Err("snapshot: no bytes".to_owned()) };
        if flags & !(REBUILD_MESH | REBUILD_LANDMASS) != 0 {
            return Err("snapshot: not a world snapshot this version reads".to_owned());
        }
        let mut world = unpack(packed).map_err(text)?;
        if flags & REBUILD_MESH != 0 {
            let meta: WorldMeta = recode(world.get("meta").ok_or("snapshot: a world without settings")?)?;
            if !replace(&mut world, MESH, recode(&build_mesh(&meta))?) {
                return Err("snapshot: a world without a place for its mesh".to_owned());
            }
        }
        let mut state: WorldState = recode(&world)?;
        if flags & REBUILD_LANDMASS != 0 {
            state.landmass_polygons = landmass_polygons(&state);
        }
        Ok(Self::from_state(state))
    }

    /// The JSB bytes of the world a snapshot holds.
    pub fn snapshot_to_jsb(snapshot: &[u8]) -> Result<Vec<u8>, String> {
        Self::from_snapshot(snapshot)?.to_jsb()
    }
}
