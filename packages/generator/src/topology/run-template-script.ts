// `runTemplateScript`.
import { clamp } from './get-blob-power.js';
import type { HeightmapGenerator } from './heightmap-generator.js';
import { templateScriptInlandSea } from './inland-sea.js';
import type { RunTemplateScriptArgs } from './run-template-script-args.js';
import { templateScriptTemplateScriptPart1 } from './template-script-part1.js';
import type { Prng, WorldMeta } from '@fantasy-maps/core';

export function runTemplateScript(gen: HeightmapGenerator, meta: WorldMeta, rng: Prng): [number, number] {
  const args: RunTemplateScriptArgs = { gen, meta, rng };
  const templateScriptPart1Part = templateScriptTemplateScriptPart1(args);
  const { tpl } = templateScriptPart1Part;
  switch (tpl) {
    case 'continents':
    case 'continent': {
      gen.invert(0.5, 'xy');
      // Two distinct offset continental cores + secondary subcontinents (never a single center blob!)
      gen.addHill(4, [42, 58], [0.15, 0.43], [0.22, 0.78]);
      gen.addHill(4, [42, 58], [0.57, 0.85], [0.20, 0.78]);
      gen.addHill(5, [30, 48], [0.16, 0.84], [0.18, 0.82]);
      gen.addStrait(rng.range(0.042, 0.062), rng.next() < 0.75 ? 'vertical' : 'horizontal');
      gen.addPit(5, [24, 42], [0.15, 0.85], [0.18, 0.82]);
      gen.addTrough(2, [14, 24], [0.18, 0.82], [0.18, 0.82]);
      gen.addRange(4, [50, 68], [0.16, 0.84], [0.18, 0.82], true);
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.4);
      gen.mask(1.3);
      return [0.24, 0.54];
    }

    case 'old-world': {
      gen.invert(0.5, 'xy');
      // Broad Eurasian/Mediterranean-style continental mass spanning E/N/S borders with western ocean & peninsulas
      gen.addHill(6, [44, 60], [0.46, 0.96], [0.10, 0.90]);
      gen.addHill(4, [40, 56], [0.24, 0.70], [0.58, 0.94]);
      gen.addHill(4, [38, 54], [0.26, 0.74], [0.06, 0.36]);
      gen.addHill(5, [28, 46], [0.14, 0.52], [0.18, 0.82]);
      // Western ocean & deep interior Mediterranean/Black seas
      gen.addPit(6, [38, 60], [0.01, 0.20], [0.06, 0.94]);
      gen.addPit(5, [34, 54], [0.24, 0.64], [0.34, 0.64]);
      gen.addTrough(3, [18, 30], [0.18, 0.76], [0.24, 0.74]);
      gen.applyCoastalDetail(10.0);
      gen.smooth(2.4);
      gen.addRange(3, [50, 68], [0.24, 0.90], [0.18, 0.84], true);
      return [0.36, 0.72];
    }

    case 'pangea': {
      gen.invert(0.5, 'xy');
      gen.addHill(7, [44, 60], [0.16, 0.54], [0.16, 0.84]);
      gen.addHill(7, [44, 60], [0.46, 0.84], [0.16, 0.84]);
      gen.addHill(6, [32, 50], [0.12, 0.88], [0.14, 0.86]);
      // Deep Tethys gulf on one flank + coastal embayments
      gen.addPit(3, [30, 48], [0.58, 0.88], [0.36, 0.64]);
      gen.addPit(4, [20, 36], [0.14, 0.86], [0.16, 0.84]);
      gen.addTrough(2, [16, 26], [0.20, 0.80], [0.22, 0.78]);
      gen.addRange(4, [50, 68], [0.18, 0.82], [0.20, 0.80], true);
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.5);
      gen.mask(1.6);
      return [0.42, 0.66];
    }

    case 'archipelago': {
      gen.invert(0.5, 'xy');
      gen.addRange(3, [30, 46], [0.16, 0.84], [0.18, 0.82], false);
      gen.addHill(24, [20, 40], [0.12, 0.88], [0.14, 0.86]);
      gen.addPit(9, [20, 36], [0.10, 0.90], [0.12, 0.88]);
      gen.addStrait(0.05, rng.next() < 0.5 ? 'vertical' : 'horizontal');
      gen.applyCoastalDetail(11.5);
      gen.smooth(2.0);
      gen.mask(1.15);
      return [0.09, 0.30];
    }

    case 'shattered': {
      gen.invert(0.5, 'xy');
      gen.addHill(18, [30, 52], [0.12, 0.88], [0.14, 0.86]);
      gen.addStrait(0.045, 'vertical');
      gen.addStrait(0.042, 'horizontal');
      gen.addTrough(4, [18, 30], [0.14, 0.86], [0.16, 0.84]);
      gen.addPit(7, [24, 42], [0.12, 0.88], [0.14, 0.86]);
      gen.addRange(3, [46, 62], [0.16, 0.84], [0.18, 0.82], true);
      gen.applyCoastalDetail(11.0);
      gen.smooth(2.0);
      gen.mask(1.25);
      return [0.18, 0.44];
    }

    case 'fractious': {
      gen.invert(0.5, 'xy');
      gen.addHill(18, [34, 56], [0.06, 0.94], [0.08, 0.92]);
      gen.addTrough(5, [22, 36], [0.08, 0.92], [0.10, 0.90]);
      gen.addPit(7, [28, 48], [0.10, 0.90], [0.12, 0.88]);
      gen.addStrait(0.038, rng.next() < 0.5 ? 'vertical' : 'horizontal');
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.2);
      gen.addRange(4, [46, 64], [0.10, 0.90], [0.12, 0.88], true);
      return [0.28, 0.58];
    }

    case 'mediterranean':
    case 'inland-sea': {
      return templateScriptInlandSea(args);
    }

    case 'peninsula': {
      gen.invert(0.5, 'xy');
      const verticalAxis = rng.next() < 0.35;
      if (!verticalAxis) {
        gen.addHill(5, [48, 64], [0.02, 0.22], [0.14, 0.86]);
        gen.addHill(6, [36, 52], [0.18, 0.72], [0.24, 0.76]);
        gen.addHill(5, [20, 36], [0.38, 0.86], [0.18, 0.82]);
        gen.addPit(7, [24, 42], [0.16, 0.86], [0.14, 0.86]);
        gen.addTrough(2, [14, 24], [0.18, 0.82], [0.18, 0.82]);
        gen.applyCoastalDetail(10.2);
        gen.smooth(2.2);
        gen.maskDirectional('W', 1.95);
        gen.addRange(2, [44, 60], [0.08, 0.74], [0.22, 0.78], true);
      } else {
        gen.addHill(5, [48, 64], [0.14, 0.86], [0.02, 0.22]);
        gen.addHill(6, [36, 52], [0.24, 0.76], [0.18, 0.72]);
        gen.addHill(5, [20, 36], [0.18, 0.82], [0.38, 0.86]);
        gen.addPit(7, [24, 42], [0.14, 0.86], [0.16, 0.86]);
        gen.addTrough(2, [14, 24], [0.18, 0.82], [0.18, 0.82]);
        gen.applyCoastalDetail(10.2);
        gen.smooth(2.2);
        gen.maskDirectional('S', 1.95);
        gen.addRange(2, [44, 60], [0.22, 0.78], [0.08, 0.74], true);
      }
      return [0.18, 0.56];
    }

    case 'isthmus': {
      gen.invert(0.5, 'xy');
      // Continental anchors in NW and SE corners connected by a winding S-curved land bridge
      gen.addHill(7, [48, 64], [0.03, 0.36], [0.60, 0.96]);
      gen.addHill(7, [48, 64], [0.64, 0.97], [0.04, 0.40]);
      for (let i = 0; i < 8; i++) {
        const t = (i + 0.5) / 8;
        const bx = clamp(0.18 + t * 0.64 + 0.07 * Math.sin(t * Math.PI * 2), 0.12, 0.88);
        const by = clamp(0.82 - t * 0.64 + 0.07 * Math.cos(t * Math.PI * 2), 0.12, 0.88);
        const c = gen.findCellAtNorm(bx, by);
        gen.addOneHillAtCell(c, rng.range(36, 52), false);
      }
      // Sculpt irregular bays along SW and NE flanking oceans
      gen.addPit(4, [20, 36], [0.06, 0.40], [0.06, 0.40]);
      gen.addPit(4, [20, 36], [0.60, 0.94], [0.60, 0.94]);
      gen.applyCoastalDetail(9.5);
      gen.smooth(2.2);
      gen.addRange(2, [42, 60], [0.12, 0.88], [0.12, 0.88], true);
      return [0.18, 0.52];
    }

    case 'high-island': {
      gen.invert(0.5, 'xy');
      // Rugged asymmetric island with flanking peninsulas, satellite islets, and highland cordillera
      gen.addHill(5, [38, 56], [0.24, 0.54], [0.26, 0.72]);
      gen.addHill(5, [34, 52], [0.46, 0.76], [0.28, 0.74]);
      gen.addHill(6, [20, 36], [0.16, 0.84], [0.18, 0.82]);
      gen.addPit(6, [22, 40], [0.16, 0.84], [0.18, 0.82]);
      gen.addTrough(2, [14, 24], [0.20, 0.80], [0.20, 0.80]);
      gen.addRange(2, [54, 70], [0.24, 0.76], [0.26, 0.74], true);
      gen.applyCoastalDetail(10.8);
      gen.smooth(2.2);
      gen.mask(1.2);
      return [0.17, 0.40];
    }

    case 'low-island': {
      gen.invert(0.5, 'xy');
      gen.addHill(5, [36, 52], [0.22, 0.54], [0.24, 0.74]);
      gen.addHill(5, [34, 50], [0.46, 0.78], [0.26, 0.76]);
      gen.addHill(6, [20, 34], [0.16, 0.84], [0.18, 0.82]);
      gen.addPit(7, [22, 38], [0.18, 0.82], [0.20, 0.80]);
      gen.addTrough(2, [12, 22], [0.20, 0.80], [0.22, 0.78]);
      gen.addRange(1, [36, 48], [0.26, 0.74], [0.28, 0.72], true);
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.4);
      gen.mask(1.2);
      return [0.17, 0.40];
    }

    case 'volcano': {
      gen.invert(0.5, 'xy');
      // Asymmetric volcanic island group: main rift massif + secondary island cone + lava-delta peninsulas + collapsed caldera bay
      gen.addHill(4, [38, 54], [0.28, 0.52], [0.34, 0.66]);
      gen.addHill(4, [30, 46], [0.54, 0.76], [0.26, 0.64]);
      gen.addHill(5, [20, 34], [0.18, 0.82], [0.20, 0.80]);
      // Deep Santorini/Krakatoa-style collapsed flank caldera bay & inter-island channels
      gen.addPit(2, [38, 58], [0.42, 0.58], [0.38, 0.62]);
      gen.addPit(5, [24, 42], [0.20, 0.80], [0.20, 0.80]);
      gen.addTrough(2, [16, 28], [0.24, 0.76], [0.24, 0.76]);
      // Towering stratovolcano summit ridge along the main volcanic massif
      gen.addRange(2, [58, 74], [0.28, 0.72], [0.30, 0.70], true);
      gen.applyCoastalDetail(11.2);
      gen.smooth(1.9);
      gen.mask(1.15);
      return [0.10, 0.30];
    }

    case 'atoll': {
      gen.invert(0.5, 'xy');
      gen.sculptAtollRing();
      gen.applyCoastalDetail(6.5);
      gen.smooth(1.2);
      return [0.08, 0.22];
    }

    case 'taklamakan': {
      gen.invert(0.5, 'xy');
      // Authentic Azgaar FMG Taklamakan / Tarim Basin: low-lying arid interior plain (100-550m)
      // encircled by towering Kunlun, Tian Shan, Pamir, and Altun perimeter mountain belts!
      gen.addHill(1, [20, 28], [0.30, 0.70], [0.30, 0.70]);

      // Towering perimeter mountain massifs & alpine ranges wrapping all 4 sides
      gen.addHill(5, [42, 60], [0.0, 0.12], [0.04, 0.96]);
      gen.addHill(5, [42, 60], [0.88, 1.0], [0.04, 0.96]);
      gen.addHill(6, [42, 60], [0.04, 0.96], [0.0, 0.14]);
      gen.addHill(6, [42, 60], [0.04, 0.96], [0.86, 1.0]);

      gen.addRange(3, [58, 86], [0.0, 0.12], [0.06, 0.94], false);
      gen.addRange(3, [58, 86], [0.88, 1.0], [0.06, 0.94], false);
      gen.addRange(3, [58, 86], [0.06, 0.94], [0.0, 0.14], false);
      gen.addRange(3, [58, 86], [0.06, 0.94], [0.86, 1.0], false);

      // Inverted paraboloid bowl keeps the central Tarim Basin low (h = 21.5..32 -> 25..240m green lowland)
      // while preserving towering perimeter cordilleras (2,200..3,900m), strictly above sea level!
      gen.mask(-1.0);
      gen.addPit(rng.int(2, 3), [8, 14], [0.44, 0.66], [0.36, 0.64]);
      gen.smooth(2.2);
      for (let c = 0; c < gen.h.length; c++) {
        if (gen.h[c]! < 21.2) {
          gen.h[c] = 21.2 + gen.h[c]! * 0.12;
        }
      }
      return [0.85, 1.0];
    }
  }
}
