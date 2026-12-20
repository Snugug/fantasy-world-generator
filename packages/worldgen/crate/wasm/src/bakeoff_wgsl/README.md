# Single-Source Idiomatic WGSL Shader Suite (`bakeoff_wgsl/`)

Shared by **Candidate A** (TypeScript WebGPU via Vite `?raw`) and **Candidate B** (Rust `web-sys` WebGPU via `include_str!`).

## Composition Rule
Every standalone shader file is compiled by simple string concatenation with **`common.wgsl`** — zero regex rewriting, zero GL compatibility shims:
- **TypeScript (Candidate A):** `` `${commonWgsl}\n${shaderWgsl}` ``
- **Rust (Candidate B):** `format!("{COMMON_WGSL}\n{SHADER_WGSL}")`

## Native WebGPU Conventions (Zero GL Emulation Hacks)
- **Clip space:** Native WebGPU `x ∈ [-1, 1]`, `y ∈ [-1, 1]` (`+1` top, `-1` bottom), `z ∈ [0, 1]` (all 2D layers use `z = 0.0`).
- **Framebuffer / texture UV:** Native top-down (`uv = (0, 0)` at top-left, `uv = (1, 1)` at bottom-right). `postprocess.wgsl` renders directly to the swapchain with **no Y-flip blit pass**.
- **Color targets (Scene pass, 4x MSAA -> resolved single-sample):**
  - `@location(0) color`: `rgba8unorm` — Blend RGB: `src-alpha / one-minus-src-alpha`, Alpha: `one / one-minus-src-alpha`.
  - `@location(1) aux`: `rgba8unorm` — Same blend state (`r` = open ocean, `g` = dry land, `b` = lake salinity, `a` = map sheet). For the **land pass of `symbol.wgsl`**, set `colorTargets[1].writeMask = 0` so `dryLandMask` (`aux.g`) is preserved untouched.
  - Depth/Stencil: `depth24plus-stencil8` (depth compare `always`, `depthWriteEnabled: false`).
- **Post-process pass (Swapchain target):**
  - `@location(0)`: swapchain preferred format (`bgra8unorm` or `rgba8unorm`), blending disabled, no depth/stencil.
- **Native WGSL `smoothstep`:** No `fm_smoothstep` / `u_fmOne` polyfills.
- **No CPU provoking-vertex rotation:** Flat-interpolated attributes (`polygon`, `river_water`) are uniform across all vertices of a feature.
- **Strict WGSL uniformity:** All `fwidth()` / `textureSample()` calls execute in uniform control flow; conditional post-process and terrain reads use `textureSampleLevel(..., 0.0)` or `textureLoad(..., 0)`.

---

## Shader Inventory & Entry Points

| File | LOC | Vertex Entry | Fragment Entry Point(s) | Vertex Buffer | Bind Groups Used |
|---|---:|---|---|---|---|
| `common.wgsl` | 315 | — (prelude) | — (prelude) | — | `@group(0)`, `@group(1)` |
| `terrain_hillshade.wgsl` | 121 | `vs_main` | `fs_main` | None (`draw(6)`) | `@group(0)`, `@group(1)` (+ tex/samp) |
| `terrain_parchment.wgsl` | 121 | `vs_main` | `fs_main` | None (`draw(6)`) | `@group(0)`, `@group(1)` (+ tex/samp) |
| `polygon.wgsl` | 144 | `vs_main` | `fs_main` | 24 B stride | `@group(0)`, `@group(1)` |
| `river_water.wgsl` | 109 | `vs_main` | `fs_river_water`, `fs_river_bar` | 24 B stride | `@group(0)`, `@group(1)` |
| `line.wgsl` | 347 | `vs_main` | `fs_main` | 40 B stride | `@group(0)`, `@group(1)` |
| `city_polygon.wgsl` | 233 | `vs_main` | `fs_main` | 24 B stride | `@group(0)`, `@group(1)` |
| `city_line.wgsl` | 311 | `vs_main` | `fs_main` | 40 B stride | `@group(0)`, `@group(1)` |
| `symbol.wgsl` | 166 | `vs_main` | `fs_main` | 40 B stride | `@group(0)`, `@group(1)`, `@group(2)` (atlas) |
| `postprocess.wgsl` | 139 | `vs_fullscreen` | `fs_coastal_shelf`, `fs_parchment_grain` | None (`draw(3)`) | `@group(0)`, `@group(2)` (scene) |

---

## Exact Bind-Group & Uniform Buffer Byte Layouts

### `@group(0)` — `FrameUniforms` (128 bytes, updated ONCE per frame)
Binding: `@group(0) @binding(0) var<uniform> frame: FrameUniforms;` (visibility: `VERTEX | FRAGMENT`).

| Field | WGSL Type | Byte Offset | Size (B) | Notes |
|---|---|---:|---:|---|
| `viewport_size` | `vec2<f32>` | `0` | `8` | Viewport width, height in **CSS px** (used by `symbol.wgsl`). |
| `zoom` | `f32` | `8` | `4` | Current camera zoom level. |
| `pixel_ratio` | `f32` | `12` | `4` | Device pixel ratio (`dpr >= 1.0`). |
| `sun_dir` | `vec2<f32>` | `16` | `8` | Clean Atlas `(-0.62, -0.58)`, Parchment `(-0.65, -0.55)`. |
| `px_per_meter` | `f32` | `24` | `4` | `(512 * 2^zoom) / (2 * pi * R * max(0.15, cos(lat)))`. |
| `time` | `f32` | `28` | `4` | Seconds (`nowMs * 0.001`). |
| `theme_mode` | `u32` | `32` | `4` | `0u` = Clean Atlas, `1u` = Fantasy Parchment, `2u` = Relief, `3u` = Biomes. |
| `_pad0` | `u32` | `36` | `4` | Padding (`0u`). |
| `grain_strength` | `f32` | `40` | `4` | Parchment: `0.022` (Clean Atlas: `0.0`). |
| `vignette_strength` | `f32` | `44` | `4` | Parchment: `0.26` (Clean Atlas: `0.0`). |
| `ocean_bg_color` | `vec4<f32>` | `48` | `16` | Clean Atlas `(0.33, 0.47, 0.66, 1.0)`, Parchment `(0.835, 0.78, 0.639, 1.0)`. |
| `ocean_color` | `vec4<f32>` | `64` | `16` | River-mouth ocean blend target RGBA. |
| `lake_color` | `vec4<f32>` | `80` | `16` | River-mouth freshwater lake blend target RGBA. |
| `salt_lake_color` | `vec4<f32>` | `96` | `16` | Saltwater lake fill / river-mouth target RGBA. |
| `shallow_tint` | `vec4<f32>` | `112` | `16` | Shallow water tint RGBA. |
| **Total** | | **0..128** | **128** | 16-byte aligned (`32 × f32/u32`). |

### `@group(1)` — `TileDrawUniforms` (192 bytes, per-tile/layer UBO or 256-byte dynamic offset ring)
Binding: `@group(1) @binding(0) var<uniform> tile: TileDrawUniforms;` (visibility: `VERTEX | FRAGMENT`).
> **Dynamic Offset Alignment:** When using `hasDynamicOffset: true`, align each slot stride to `max(256, device.limits.minUniformBufferOffsetAlignment)`.

| Field | WGSL Type | Byte Offset | Size (B) | Notes |
|---|---|---:|---:|---|
| `tile_matrix` | `mat4x4<f32>` | `0` | `64` | Column-major 4×4 mapping tile `[0..4096]` → WebGPU NDC (`sy < 0`, top-down). |
| `tile_coord` | `vec4<f32>` | `64` | `16` | **`(x, y, z, layer_opacity)`** — NOTE: `.z` is tile zoom `z`, `.xy` is `(x, y)`, `.w` is `layer_opacity`! |
| `params0` | `vec4<f32>` | `80` | `16` | Per-shader numeric parameters (see table below). |
| `params1` | `vec4<f32>` | `96` | `16` | Per-shader flags/parameters (see table below). |
| `color_a` | `vec4<f32>` | `112` | `16` | Primary RGBA (`fillColor` / `strokeColor` / `textColor` / `waterColor`). |
| `color_b` | `vec4<f32>` | `128` | `16` | Secondary RGBA (`seaStrokeColor` / `haloColor` / `saltCoastColor` / `saltLakeColor`). |
| `color_c` | `vec4<f32>` | `144` | `16` | Accent RGBA (`accentColor` for borders & rail ballast). |
| `extra` | `vec4<f32>` | `160` | `16` | Terrain: `(texWidth, texHeight, 0, 0)` (defaults to `260×260` if `0`). |
| `_pad1` | `vec4<f32>` | `176` | `16` | Reserved (`0`). |
| **Total** | | **0..192** | **192** | 16-byte aligned (`48 × f32`). |

#### Additional `@group(1)` Bindings for Terrain Pipelines (`terrain_hillshade.wgsl`, `terrain_parchment.wgsl`)
- `@group(1) @binding(1) var terrain_tex: texture_2d<f32>;` (visibility: `FRAGMENT`, format `rgba32float`, `260×260` with 2-texel skirt).
- `@group(1) @binding(2) var terrain_samp: sampler;` (visibility: `FRAGMENT`, `clamp-to-edge`).
- **`float32-filterable` Fallback (`override USE_MANUAL_BILINEAR: bool = false;`):**
  - If adapter supports `float32-filterable`: request feature, set bind group layout `sampleType: 'float'` + `sampler.type: 'filtering'` (`magFilter: 'linear', minFilter: 'linear'`), leave `USE_MANUAL_BILINEAR = false` (default).
  - If adapter does **not** support `float32-filterable`: set bind group layout `sampleType: 'unfilterable-float'` + `sampler.type: 'non-filtering'` (`magFilter: 'nearest', minFilter: 'nearest'`), and set pipeline fragment constant `constants: { USE_MANUAL_BILINEAR: 1 }` (shader executes exact clamp-to-edge bilinear interpolation via `textureLoad`).

### `@group(2)` — Shared Read-Only Resources
- **Symbol Pipeline (`symbol.wgsl`):**
  - `@group(2) @binding(0) var glyph_atlas: texture_2d<f32>;` (`FRAGMENT`, `sampleType: 'float'`, `r8unorm`).
  - `@group(2) @binding(1) var glyph_samp: sampler;` (`FRAGMENT`, `type: 'filtering'`, linear + `clamp-to-edge`).
- **Post-Process Pipelines (`postprocess.wgsl`):**
  - `@group(2) @binding(0) var scene_color: texture_2d<f32>;` (`FRAGMENT`, `sampleType: 'float'`, resolved scene color).
  - `@group(2) @binding(1) var scene_aux: texture_2d<f32>;` (`FRAGMENT`, `sampleType: 'float'`, resolved scene aux).
  - `@group(2) @binding(2) var scene_samp: sampler;` (`FRAGMENT`, `type: 'filtering'`, linear + `clamp-to-edge`).
  - *Note:* `postprocess.wgsl` does not reference `tile` (`@group(1)`), so its `GPUPipelineLayout` can use `[frameBgl, emptyBgl, postprocessBgl]` (or `[frameBgl, tileBgl, postprocessBgl]`).

---

## Vertex Buffer Layouts

### 1. Terrain (`terrain_hillshade.wgsl`, `terrain_parchment.wgsl`)
No vertex buffer (`vertex.buffers: []`). Draw with `draw(6, 1, 0, 0)` (6-vertex unit quad `[0..1]` via `@builtin(vertex_index)`).

### 2. Post-Process (`postprocess.wgsl`)
No vertex buffer (`vertex.buffers: []`). Draw with `draw(3, 1, 0, 0)` (3-vertex full-screen triangle via `@builtin(vertex_index)`).

### 3. Polygon & River Water (`polygon.wgsl`, `river_water.wgsl`, `city_polygon.wgsl`) — 24 B stride
| Location | Name | Format | Offset (B) |
|---:|---|---|---:|
| `0` | `pos` | `float32x2` | `0` |
| `1` | `meta` | `float32x4` | `8` |

### 4. Line, City Line & Symbol (`line.wgsl`, `city_line.wgsl`, `symbol.wgsl`) — 40 B stride
| Location | Line / City Line Name | Symbol Name | Format | Offset (B) |
|---:|---|---|---|---:|
| `0` | `pos` | `anchor` | `float32x2` | `0` |
| `1` | `extrude` | `offset` | `float32x2` | `8` |
| `2` | `uv` | `uv` | `float32x2` | `16` |
| `3` | `meta` | `sdf_params` | `float32x4` | `24` |

---

## Per-Shader `params0` / `params1` / Color Mapping

### `polygon.wgsl`
- `params0.x` = `palette_mode`: `0` solid (`map-ocean`, `landmass`), `1` polity (`polities`), `2` lake salinity (`lakes`), `3` biomes, `4` provinces, `5` municipalities, `6` seismic.
- `params1.z` = `aux_mode`: `0` overlay/preserve (`polities`), `1` write ocean (`map-ocean`), `2` write land (`landmass`), `3` write lake salinity (`lakes`), `4` clear land.
- `color_a` = `fill_color`, `color_b` = optional `salt_lake_color` override (if `.a <= 0.01`, falls back to `frame.salt_lake_color`).

### `river_water.wgsl`
- `fs_river_water`: `color_a` = river `water_color`; mouth targets read from `frame.ocean_color`, `frame.lake_color`, `frame.salt_lake_color`.
- `fs_river_bar`: `color_a` = `gravel_bar_color`; `tile_coord.w` = `layer_opacity`.

### `line.wgsl`
- `params0` = `(line_width_px, route_mode, road_pass, border_mode)`
  - `route_mode`: `0` plain/river/border/coast, `1` routes (`road_pass` in `[1, 2]`), `2` rails (`road_pass` in `[4, 5, 6]`).
  - `border_mode`: `0` none, `1` national (`borders`), `2` provincial, `3` municipal.
- `params1` = `(taper_by_scalar_a, dash_period, protect_coast_aux, 0.0)`
  - `rivers`: `taper_by_scalar_a = 1.0`, `route_mode = 0.0`.
  - `coastlines`: `protect_coast_aux = 1.0`, `color_b = salt_coast_color`.
- `color_a` = `stroke_color`, `color_b` = `sea_stroke_color` (routes) or `salt_coast_color` (coastlines), `color_c` = `accent_color` (border halo / rail ballast light).

### `city_polygon.wgsl` & `city_line.wgsl`
- Theme harmonization reads `frame.theme_mode` (`0u` Clean Atlas, `1u` Parchment).
- `city_line.wgsl` reads `params0.z` = `road_pass`:
  - `city-streets`: 3 passes `road_pass = 1.0, 2.0, 3.0`.
  - `city-rail-tracks` (synchronized with `rails`): 3 passes `road_pass = 4.0, 5.0, 6.0`.
  - `city-walls`: single pass `road_pass = 0.0`.

### `symbol.wgsl`
- `params1.w` = `clear_ocean_aux`:
  - **Pass 1 (Ocean/Lake, stencil `EQUAL 0x00`, readMask `0x01`, `aux` writeMask `ALL`):** `params1.w = 1.0`.
  - **Pass 2 (Land, stencil `EQUAL 0x01`, readMask `0x01`, `aux` writeMask `0`):** `params1.w = 0.0`.
- `color_a` = `text_color`, `color_b` = `halo_color`.
