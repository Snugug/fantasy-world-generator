//! Port of packages/generator/src/topology/run-template-script.ts.
//!
//! The TS passes `rng` beside `gen`; it is the generator's own `Prng`, reached here as `gen.rng`.

use super::get_blob_power::clamp;
use super::heightmap_generator::{AnchorEdge, HeightmapGenerator, InvertAxes, StraitDirection};
use super::inland_sea::template_script_inland_sea;
use super::template_script_part1::template_script_template_script_part1;
use crate::core::LandmassTemplate as T;
use fmg_js::math::{cos, sin};
use std::f64::consts::PI;

pub fn run_template_script(gen: &mut HeightmapGenerator<'_>) -> [f64; 2] {
    let tpl = template_script_template_script_part1(gen.meta);
    match tpl {
        T::Continents | T::Continent => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(4, [42.0, 58.0], [0.15, 0.43], [0.22, 0.78], false);
            gen.add_hill(4, [42.0, 58.0], [0.57, 0.85], [0.20, 0.78], false);
            gen.add_hill(5, [30.0, 48.0], [0.16, 0.84], [0.18, 0.82], false);
            let w = gen.rng.range(0.042, 0.062);
            let dir = if gen.rng.next() < 0.75 { StraitDirection::Vertical } else { StraitDirection::Horizontal };
            gen.add_strait(w, dir);
            gen.add_pit(5, [24.0, 42.0], [0.15, 0.85], [0.18, 0.82]);
            gen.add_trough(2, [14.0, 24.0], [0.18, 0.82], [0.18, 0.82]);
            gen.add_range(4, [50.0, 68.0], [0.16, 0.84], [0.18, 0.82], true);
            gen.apply_coastal_detail(10.5);
            gen.smooth(2.4);
            gen.mask(1.3);
            [0.24, 0.54]
        }

        T::OldWorld => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(6, [44.0, 60.0], [0.46, 0.96], [0.10, 0.90], false);
            gen.add_hill(4, [40.0, 56.0], [0.24, 0.70], [0.58, 0.94], false);
            gen.add_hill(4, [38.0, 54.0], [0.26, 0.74], [0.06, 0.36], false);
            gen.add_hill(5, [28.0, 46.0], [0.14, 0.52], [0.18, 0.82], false);
            gen.add_pit(6, [38.0, 60.0], [0.01, 0.20], [0.06, 0.94]);
            gen.add_pit(5, [34.0, 54.0], [0.24, 0.64], [0.34, 0.64]);
            gen.add_trough(3, [18.0, 30.0], [0.18, 0.76], [0.24, 0.74]);
            gen.apply_coastal_detail(10.0);
            gen.smooth(2.4);
            gen.add_range(3, [50.0, 68.0], [0.24, 0.90], [0.18, 0.84], true);
            [0.36, 0.72]
        }

        T::Pangea => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(7, [44.0, 60.0], [0.16, 0.54], [0.16, 0.84], false);
            gen.add_hill(7, [44.0, 60.0], [0.46, 0.84], [0.16, 0.84], false);
            gen.add_hill(6, [32.0, 50.0], [0.12, 0.88], [0.14, 0.86], false);
            gen.add_pit(3, [30.0, 48.0], [0.58, 0.88], [0.36, 0.64]);
            gen.add_pit(4, [20.0, 36.0], [0.14, 0.86], [0.16, 0.84]);
            gen.add_trough(2, [16.0, 26.0], [0.20, 0.80], [0.22, 0.78]);
            gen.add_range(4, [50.0, 68.0], [0.18, 0.82], [0.20, 0.80], true);
            gen.apply_coastal_detail(10.5);
            gen.smooth(2.5);
            gen.mask(1.6);
            [0.42, 0.66]
        }

        T::Archipelago => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_range(3, [30.0, 46.0], [0.16, 0.84], [0.18, 0.82], false);
            gen.add_hill(24, [20.0, 40.0], [0.12, 0.88], [0.14, 0.86], false);
            gen.add_pit(9, [20.0, 36.0], [0.10, 0.90], [0.12, 0.88]);
            let dir = if gen.rng.next() < 0.5 { StraitDirection::Vertical } else { StraitDirection::Horizontal };
            gen.add_strait(0.05, dir);
            gen.apply_coastal_detail(11.5);
            gen.smooth(2.0);
            gen.mask(1.15);
            [0.09, 0.30]
        }

        T::Shattered => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(18, [30.0, 52.0], [0.12, 0.88], [0.14, 0.86], false);
            gen.add_strait(0.045, StraitDirection::Vertical);
            gen.add_strait(0.042, StraitDirection::Horizontal);
            gen.add_trough(4, [18.0, 30.0], [0.14, 0.86], [0.16, 0.84]);
            gen.add_pit(7, [24.0, 42.0], [0.12, 0.88], [0.14, 0.86]);
            gen.add_range(3, [46.0, 62.0], [0.16, 0.84], [0.18, 0.82], true);
            gen.apply_coastal_detail(11.0);
            gen.smooth(2.0);
            gen.mask(1.25);
            [0.18, 0.44]
        }

        T::Fractious => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(18, [34.0, 56.0], [0.06, 0.94], [0.08, 0.92], false);
            gen.add_trough(5, [22.0, 36.0], [0.08, 0.92], [0.10, 0.90]);
            gen.add_pit(7, [28.0, 48.0], [0.10, 0.90], [0.12, 0.88]);
            let dir = if gen.rng.next() < 0.5 { StraitDirection::Vertical } else { StraitDirection::Horizontal };
            gen.add_strait(0.038, dir);
            gen.apply_coastal_detail(10.5);
            gen.smooth(2.2);
            gen.add_range(4, [46.0, 64.0], [0.10, 0.90], [0.12, 0.88], true);
            [0.28, 0.58]
        }

        T::Mediterranean | T::InlandSea => template_script_inland_sea(gen),

        T::Peninsula => {
            gen.invert(0.5, InvertAxes::XY);
            let vertical_axis = gen.rng.next() < 0.35;
            if !vertical_axis {
                gen.add_hill(5, [48.0, 64.0], [0.02, 0.22], [0.14, 0.86], false);
                gen.add_hill(6, [36.0, 52.0], [0.18, 0.72], [0.24, 0.76], false);
                gen.add_hill(5, [20.0, 36.0], [0.38, 0.86], [0.18, 0.82], false);
                gen.add_pit(7, [24.0, 42.0], [0.16, 0.86], [0.14, 0.86]);
                gen.add_trough(2, [14.0, 24.0], [0.18, 0.82], [0.18, 0.82]);
                gen.apply_coastal_detail(10.2);
                gen.smooth(2.2);
                gen.mask_directional(AnchorEdge::W, 1.95);
                gen.add_range(2, [44.0, 60.0], [0.08, 0.74], [0.22, 0.78], true);
            } else {
                gen.add_hill(5, [48.0, 64.0], [0.14, 0.86], [0.02, 0.22], false);
                gen.add_hill(6, [36.0, 52.0], [0.24, 0.76], [0.18, 0.72], false);
                gen.add_hill(5, [20.0, 36.0], [0.18, 0.82], [0.38, 0.86], false);
                gen.add_pit(7, [24.0, 42.0], [0.14, 0.86], [0.16, 0.86]);
                gen.add_trough(2, [14.0, 24.0], [0.18, 0.82], [0.18, 0.82]);
                gen.apply_coastal_detail(10.2);
                gen.smooth(2.2);
                gen.mask_directional(AnchorEdge::S, 1.95);
                gen.add_range(2, [44.0, 60.0], [0.22, 0.78], [0.08, 0.74], true);
            }
            [0.18, 0.56]
        }

        T::Isthmus => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(7, [48.0, 64.0], [0.03, 0.36], [0.60, 0.96], false);
            gen.add_hill(7, [48.0, 64.0], [0.64, 0.97], [0.04, 0.40], false);
            for i in 0..8 {
                let t = (i as f64 + 0.5) / 8.0;
                let bx = clamp(0.18 + t * 0.64 + 0.07 * sin(t * PI * 2.0), 0.12, 0.88);
                let by = clamp(0.82 - t * 0.64 + 0.07 * cos(t * PI * 2.0), 0.12, 0.88);
                let c = gen.find_cell_at_norm(bx, by);
                let peak = gen.rng.range(36.0, 52.0);
                gen.add_one_hill_at_cell(c, peak, false);
            }
            gen.add_pit(4, [20.0, 36.0], [0.06, 0.40], [0.06, 0.40]);
            gen.add_pit(4, [20.0, 36.0], [0.60, 0.94], [0.60, 0.94]);
            gen.apply_coastal_detail(9.5);
            gen.smooth(2.2);
            gen.add_range(2, [42.0, 60.0], [0.12, 0.88], [0.12, 0.88], true);
            [0.18, 0.52]
        }

        T::HighIsland => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(5, [38.0, 56.0], [0.24, 0.54], [0.26, 0.72], false);
            gen.add_hill(5, [34.0, 52.0], [0.46, 0.76], [0.28, 0.74], false);
            gen.add_hill(6, [20.0, 36.0], [0.16, 0.84], [0.18, 0.82], false);
            gen.add_pit(6, [22.0, 40.0], [0.16, 0.84], [0.18, 0.82]);
            gen.add_trough(2, [14.0, 24.0], [0.20, 0.80], [0.20, 0.80]);
            gen.add_range(2, [54.0, 70.0], [0.24, 0.76], [0.26, 0.74], true);
            gen.apply_coastal_detail(10.8);
            gen.smooth(2.2);
            gen.mask(1.2);
            [0.17, 0.40]
        }

        T::LowIsland => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(5, [36.0, 52.0], [0.22, 0.54], [0.24, 0.74], false);
            gen.add_hill(5, [34.0, 50.0], [0.46, 0.78], [0.26, 0.76], false);
            gen.add_hill(6, [20.0, 34.0], [0.16, 0.84], [0.18, 0.82], false);
            gen.add_pit(7, [22.0, 38.0], [0.18, 0.82], [0.20, 0.80]);
            gen.add_trough(2, [12.0, 22.0], [0.20, 0.80], [0.22, 0.78]);
            gen.add_range(1, [36.0, 48.0], [0.26, 0.74], [0.28, 0.72], true);
            gen.apply_coastal_detail(10.5);
            gen.smooth(2.4);
            gen.mask(1.2);
            [0.17, 0.40]
        }

        T::Volcano => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(4, [38.0, 54.0], [0.28, 0.52], [0.34, 0.66], false);
            gen.add_hill(4, [30.0, 46.0], [0.54, 0.76], [0.26, 0.64], false);
            gen.add_hill(5, [20.0, 34.0], [0.18, 0.82], [0.20, 0.80], false);
            gen.add_pit(2, [38.0, 58.0], [0.42, 0.58], [0.38, 0.62]);
            gen.add_pit(5, [24.0, 42.0], [0.20, 0.80], [0.20, 0.80]);
            gen.add_trough(2, [16.0, 28.0], [0.24, 0.76], [0.24, 0.76]);
            gen.add_range(2, [58.0, 74.0], [0.28, 0.72], [0.30, 0.70], true);
            gen.apply_coastal_detail(11.2);
            gen.smooth(1.9);
            gen.mask(1.15);
            [0.10, 0.30]
        }

        T::Atoll => {
            gen.invert(0.5, InvertAxes::XY);
            gen.sculpt_atoll_ring();
            gen.apply_coastal_detail(6.5);
            gen.smooth(1.2);
            [0.08, 0.22]
        }

        T::Taklamakan => {
            gen.invert(0.5, InvertAxes::XY);
            gen.add_hill(1, [20.0, 28.0], [0.30, 0.70], [0.30, 0.70], false);

            gen.add_hill(5, [42.0, 60.0], [0.0, 0.12], [0.04, 0.96], false);
            gen.add_hill(5, [42.0, 60.0], [0.88, 1.0], [0.04, 0.96], false);
            gen.add_hill(6, [42.0, 60.0], [0.04, 0.96], [0.0, 0.14], false);
            gen.add_hill(6, [42.0, 60.0], [0.04, 0.96], [0.86, 1.0], false);

            gen.add_range(3, [58.0, 86.0], [0.0, 0.12], [0.06, 0.94], false);
            gen.add_range(3, [58.0, 86.0], [0.88, 1.0], [0.06, 0.94], false);
            gen.add_range(3, [58.0, 86.0], [0.06, 0.94], [0.0, 0.14], false);
            gen.add_range(3, [58.0, 86.0], [0.06, 0.94], [0.86, 1.0], false);

            gen.mask(-1.0);
            let k = gen.rng.int(2.0, 3.0) as u32;
            gen.add_pit(k, [8.0, 14.0], [0.44, 0.66], [0.36, 0.64]);
            gen.smooth(2.2);
            for h in gen.h.iter_mut() {
                if (*h as f64) < 21.2 {
                    *h = (21.2 + *h as f64 * 0.12) as f32;
                }
            }
            [0.85, 1.0]
        }
    }
}
