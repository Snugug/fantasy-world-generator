//! Port of packages/generator/src/topology/inland-sea.ts.

use super::heightmap_generator::{HeightmapGenerator, InvertAxes, ModifyTarget};
use fmg_js::{max, min, round};

/// Part of `runTemplateScript`: the case inland sea. `rng` is `gen.rng`.
pub fn template_script_inland_sea(gen: &mut HeightmapGenerator<'_>) -> [f64; 2] {
    let meta = gen.meta;
    gen.invert(0.5, InvertAxes::XY);
    // 1. Azgaar FMG authentic perimeter Ranges & Hills cradling the Mediterranean basin
    let k = gen.rng.int(4.0, 6.0) as u32;
    gen.add_range(k, [34.0, 76.0], [0.0, 1.0], [0.86, 1.0], false);
    let k = gen.rng.int(4.0, 6.0) as u32;
    gen.add_range(k, [34.0, 76.0], [0.0, 1.0], [0.0, 0.14], false);
    let k = gen.rng.int(6.0, 8.0) as u32;
    gen.add_hill(k, [30.0, 50.0], [0.0, 1.0], [0.86, 1.0], false);
    let k = gen.rng.int(6.0, 8.0) as u32;
    gen.add_hill(k, [30.0, 50.0], [0.0, 1.0], [0.0, 0.14], false);
    let k = gen.rng.int(3.0, 4.0) as u32;
    gen.add_hill(k, [32.0, 50.0], [0.88, 1.0], [0.16, 0.84], false);
    let k = gen.rng.int(3.0, 4.0) as u32;
    gen.add_hill(k, [30.0, 48.0], [0.0, 0.14], [0.16, 0.84], false);
    // Continental hinterland shelves so N/S/E landmasses have irregular breadth
    gen.add_hill(4, [24.0, 38.0], [0.10, 0.92], [0.74, 0.88], false);
    gen.add_hill(4, [24.0, 38.0], [0.10, 0.92], [0.12, 0.26], false);
    // 2. Jutting diagonal peninsulas
    let a = gen.rng.range(0.36, 0.44);
    let b = gen.rng.range(0.49, 0.56);
    let c = gen.rng.range(0.54, 0.61);
    let d = gen.rng.range(38.0, 50.0);
    gen.add_peninsula_spine(a, 0.84, b, c, d, 11.0);
    let a = gen.rng.range(0.66, 0.74);
    let b = gen.rng.range(0.59, 0.66);
    let c = gen.rng.range(0.56, 0.63);
    let d = gen.rng.range(36.0, 48.0);
    gen.add_peninsula_spine(a, 0.84, b, c, d, 12.0);
    let a = gen.rng.range(0.62, 0.72);
    let b = gen.rng.range(0.72, 0.79);
    let c = gen.rng.range(0.52, 0.60);
    let d = gen.rng.range(36.0, 48.0);
    gen.add_peninsula_spine(0.92, a, b, c, d, 13.0);
    let a = gen.rng.range(0.30, 0.40);
    let b = gen.rng.range(0.40, 0.48);
    let c = gen.rng.range(0.32, 0.38);
    let d = gen.rng.range(32.0, 44.0);
    gen.add_peninsula_spine(a, 0.14, b, c, d, 14.0);
    gen.add_hill(2, [26.0, 38.0], [0.14, 0.28], [0.60, 0.78], false);
    // 3. FMG `Multiply 0.9 land` + `Mask -2` + `Smooth 1.5`
    gen.modify(ModifyTarget::Land, 0.0, 0.9);
    gen.mask(-2.0);
    gen.smooth(1.5);
    // 4. Carve coastal Troughs & diagonal embayments
    gen.add_trough(2, [20.0, 34.0], [0.20, 0.82], [0.54, 0.82]);
    gen.add_trough(2, [20.0, 34.0], [0.20, 0.82], [0.18, 0.46]);
    gen.add_trough(1, [22.0, 36.0], [0.28, 0.74], [0.34, 0.66]);
    gen.add_pit(3, [16.0, 28.0], [0.35, 0.65], [0.38, 0.62]);
    gen.apply_coastal_detail(10.5);
    gen.smooth(1.6);
    // 5. Carve one crooked, bent FBM-warped natural strait + irregular island chains
    gen.carve_crooked_mediterranean_strait();
    let cell_scale = max(4.0, round(6.0 * (meta.params.target_cell_count as f64 / 3200.0).sqrt()));
    let island_count = min(9.0, max(5.0, cell_scale));
    let mut island_sites: Vec<[f64; 2]> = Vec::with_capacity(5);
    for (bx, by) in [(0.33, 0.48), (0.43, 0.44), (0.54, 0.42), (0.66, 0.40), (0.77, 0.43)] {
        let x = bx + gen.rng.range(-0.02, 0.02);
        let y = by + gen.rng.range(-0.03, 0.03);
        island_sites.push([x, y]);
    }
    for [ix, iy] in island_sites {
        let peak = gen.rng.range(30.0, 44.0);
        gen.stamp_island_cluster(ix, iy, peak, island_count);
    }
    [0.48, 0.68]
}
