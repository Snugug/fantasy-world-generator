//! Rust/WASM world generator for fantasy-maps.

pub mod core;
pub mod dense;
pub mod earcut;
pub mod gen;
pub mod indexed_heap;
pub mod loaded_world;
pub mod memo;
pub mod pipeline;
pub mod terrain_tile;
pub mod vector_tile;

/// Active Rayon worker thread count (`1` when built without the `parallel` feature).
pub fn parallel_thread_count() -> usize {
    #[cfg(feature = "parallel")]
    {
        rayon::current_num_threads()
    }
    #[cfg(not(feature = "parallel"))]
    {
        1
    }
}
