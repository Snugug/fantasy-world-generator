//! River, multi-channel, bank polygon, and waterfall data structures mirroring `packages/core/src/ontology/river.ts`.

use crate::string_enum;
use crate::jsb::Float32Array;
use serde::{Deserialize, Serialize};

string_enum! {
    pub enum RiverMouthKind {
        Confluence = "confluence",
        Simple = "simple",
        Estuary = "estuary",
        Ria = "ria",
        Delta = "delta",
        Lake = "lake",
    }
}

string_enum! {
    pub enum RiverChannelKind {
        IslandSplit = "island-split",
        Anabranch = "anabranch",
        Braid = "braid",
        Delta = "delta",
    }
}

string_enum! {
    pub enum RiverIslandKind {
        Alluvial = "alluvial",
        GravelBar = "gravel-bar",
        DeltaLobe = "delta-lobe",
    }
}

string_enum! {
    pub enum WaterfallKind {
        Plunge = "plunge",
        Cataract = "cataract",
        Cascade = "cascade",
        Rapids = "rapids",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RiverChannel {
    pub kind: RiverChannelKind,
    pub coordinates: Float32Array,
    pub discharge_at_vertex: Float32Array,
    pub width_meters_at_vertex: Float32Array,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub mouth_blend_at_vertex: Option<Float32Array>,
    pub mouth_waterbody_id: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub mouth_opening_span: Option<[[f64; 2]; 2]>,
    pub navigable: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RiverWaterPolygon {
    pub outer_ring: Float32Array,
    pub outer_mouth_blend: Float32Array,
    /// Target color for mouth_blend=1: `0 = ocean`, `1 = freshwater-lake`, `2 = saltwater-lake`.
    #[cfg_attr(feature = "ts-export", ts(type = "0 | 1 | 2"))]
    pub mouth_target: u8,
    pub islands: Vec<Float32Array>,
    pub island_kinds: Vec<RiverIslandKind>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct River {
    pub id: u32,
    pub name: String,
    pub coordinates: Float32Array,
    pub discharge_at_vertex: Float32Array,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub width_meters_at_vertex: Option<Float32Array>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub mouth_blend_at_vertex: Option<Float32Array>,
    pub mouth_waterbody_id: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub mouth_kind: Option<RiverMouthKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub mouth_opening_span: Option<[[f64; 2]; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub source_lake_waterbody_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub source_opening_span: Option<[[f64; 2]; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub parent_river_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub confluence_vertex_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub channels: Option<Vec<RiverChannel>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub water_polygons: Option<Vec<RiverWaterPolygon>>,
    pub pinned: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Waterfall {
    pub id: u32,
    pub name: String,
    pub river_id: u32,
    pub vertex_index: u32,
    pub lon: f64,
    pub lat: f64,
    pub bearing_rad: f64,
    pub drop_meters: f64,
    pub discharge: f64,
    pub width_meters: f64,
    pub kind: WaterfallKind,
    pub blocks_navigation: bool,
}
