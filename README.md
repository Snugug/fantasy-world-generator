# Fantasy World Generator

A deterministic procedural fantasy world generator and WebGL2 cartography studio built with TypeScript, WebGL2, Web Workers, and Svelte 5.

**Live app:** <https://fantasy-world-builder-910ce.web.app/>

## Features

- **Deterministic world generation**: Tectonic continents, heightmap templates, hydrology and river networks, climate and Whittaker biomes, natural landmarks, and rural economy.
- **Civilizations & geography**: Multi-epoch cultures and architectural spheres, languages and namebases, religions and holy sites, countries, provinces, and municipalities.
- **Transport networks**: Road hierarchies, sea lanes, airship and teleportation networks, and terrain-aware railway planning with shared trunks, junctions, and service patterns.
- **Seamless zoom to city scale**: Zoom from continental views down into procedurally synthesized cities with walls, wards, street networks, landmarks, stations, and buildings.
- **WebGL2 tiled renderer**: Hardware-accelerated relief shading, stenciled coastlines, SDF label atlases, theme presets, toggleable map overlays, and a feature inspector.
- **Local persistence**: Worlds and compiled tiles are cached locally in IndexedDB with JSON export/import.

## Packages

This repository is a `pnpm` workspace monorepo:

| Package | Description |
| --- | --- |
| [`packages/core`](packages/core) | Authoritative `WorldState` schema, scoped deterministic PRNG, spherical/geo math, and settlement ontology. |
| [`packages/worldgen`](packages/worldgen) | Rust/WASM procedural world generator (tectonics, climate, biomes, cultures, languages, religions, polities, routes, rail, and city synthesis), multi-threaded with Rayon in the browser. |
| [`packages/tiles`](packages/tiles) | Terrain-field, vector, and city-level tile compilation, SDF glyph atlas, collision-culled labels, and spatial hit-testing. |
| [`packages/renderer`](packages/renderer) | WebGL2 tiled map renderer, float64 viewport camera, LRU GPU tile cache, shaders, and cartographic styles. |
| [`packages/app`](packages/app) | Svelte 5 + Vite cartography studio UI, Web Worker coordinator, IndexedDB persistence, and Playwright E2E suite. |

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 22+
- [pnpm](https://pnpm.io/) 12+ (`corepack enable` or install directly)
- [Rust](https://rustup.rs/) nightly with `rust-src` and the `wasm32-unknown-unknown` target (the generator is multi-threaded WASM, which rebuilds std with atomics), and `wasm-bindgen-cli` at the version pinned in `packages/worldgen/crate/wasm/Cargo.toml`. CI pins the exact nightly in `.github/workflows/test.yml`. The shipped build also runs Binaryen's `wasm-opt`; `packages/worldgen/scripts/build-wasm.sh` fetches its pinned, checksummed release on first use (needs `curl`).

### Install & Run

```bash
pnpm install
pnpm --filter @fantasy-maps/worldgen build:wasm   # compiles packages/worldgen/wasm
pnpm dev
```

The compiled WASM is not checked in; CI builds it from source. It shares memory between threads, so
the page must be cross-origin isolated (COOP `same-origin`, COEP `require-corp`): the Vite dev and
preview servers and `firebase.json` send those headers.

### World generator determinism

Generation is deterministic: the same parameters always produce the same world. The generator does
**not** try to reproduce the output of the earlier TypeScript generator or any JavaScript engine
detail, so changing the generator may change the worlds it makes; such changes are judged by how the
rendered maps look, not by byte comparison with older output. The generator ships no third-party
code beyond the crates listed in `packages/worldgen/crate/Cargo.toml`.

### Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Start the Vite development server for `@fantasy-maps/app`. |
| `pnpm build` | Type-compile all library packages and build the web app. |
| `pnpm check` | Run TypeScript checks across test configs and `svelte-check` on the app. |
| `pnpm test` | Run the Vitest unit and integration test suite. |
| `pnpm test:coverage` | Run Vitest with V8 coverage. |
| `pnpm test:e2e` | Run the Playwright WebGL2 end-to-end test suite. |
| `pnpm bench` | Run Vitest performance benchmarks. |

## License

[MIT](LICENSE) © 2026 Sam Richard
