// Tectonic-plate-driven sculptor for realistic Earth-like supercontinents (`pangea`):
// Sculpts continental crust inside the welded continental cratonic plates so hills cross
// continental–continental sutures freely into a single centered supercontinent while
// tapering naturally into resolution-independent continental shelves along oceanic plate margins.
import { clamp } from './build-warp-grid.js';
import type { TectonicTopologyFindNearestCell } from './find-nearest-cell.js';
import type { TectonicTopologySculptPlateHill } from './sculpt-plate-hill.js';

export function sculptPangeaSupercontinent(
  f: TectonicTopologyFindNearestCell,
  s: TectonicTopologySculptPlateHill,
): void {
  const {
    R,
    blobPower,
    cellU,
    cellV,
    contBlobPower,
    findNearestCell,
    islandBlobPower,
    plateCells,
    plates,
    rng,
    shelfBlobPower,
  } = f;
  const { sculptPit, sculptPlateHill } = s;

  const contPlates = plates.filter((p) => p.crustKind === 'continental');
  if (contPlates.length === 0) return;

  // 1. Sculpt broad cratonic interiors inside each welded continental plate.
  //    Passing `plate.id` lets hills fuse seamlessly across continental sutures into one
  //    monolithic supercontinent while dropping off cleanly into shelves at oceanic plates.
  const totalHills = 18;
  const primaryCount = contPlates.filter((p) => p.tier === 'primary').length;
  for (const plate of contPlates) {
    const interior = plateCells[plate.id]!.filter((c) => {
      const u = cellU[c]!;
      const v = cellV[c]!;
      return u > 0.15 && u < 0.85 && v > 0.14 && v < 0.86;
    });
    if (interior.length === 0) continue;

    const share =
      plate.tier === 'primary'
        ? Math.max(4, Math.round((totalHills * 0.65) / Math.max(1, primaryCount)))
        : Math.max(3, Math.round((totalHills * 0.35) / Math.max(1, contPlates.length - primaryCount)));
    for (let k = 0; k < share; k++) {
      const seed = interior[rng.int(0, interior.length - 1)]!;
      const peak = plate.tier === 'primary' ? rng.range(42, 54) : rng.range(38, 48);
      const pow = plate.tier === 'primary' ? blobPower : contBlobPower;
      sculptPlateHill(seed, peak, plate.id, 0, pow);
    }
  }

  // 2. Stitch adjacent continental cratons across their shared midpoint so every continental
  //    block welds solidly into ONE supercontinent (no accidental split across a thin waist).
  for (let i = 0; i < contPlates.length; i++) {
    const a = contPlates[i]!;
    const b = contPlates[(i + 1) % contPlates.length]!;
    const mx = clamp((a.cx + b.cx) * 0.5 + rng.range(-0.03, 0.03) * R, 0.24 * R, 0.76 * R);
    const my = clamp((a.cy + b.cy) * 0.5 + rng.range(-0.03, 0.03), 0.22, 0.78);
    sculptPlateHill(findNearestCell(mx, my), rng.range(42, 52), a.id, 0, contBlobPower);
  }

  // 3. Carve 1–2 subtle coastal/shelf embayments (Zechstein-style shelf sea or deeper bay)
  //    strictly inside oceanic-adjacent margins so coastlines stay organically varied.
  const oceanPlates = plates.filter((p) => p.crustKind === 'oceanic');
  const eastOcean = oceanPlates[0];
  if (eastOcean) {
    for (let i = 0; i < 2; i++) {
      const tx = clamp(eastOcean.cx + rng.range(-0.10, 0.06) * R, 0.56 * R, 0.88 * R);
      const ty = clamp(eastOcean.cy + rng.range(-0.06, 0.06), 0.34, 0.66);
      sculptPit(findNearestCell(tx, ty), rng.range(16, 26), islandBlobPower);
    }
  }
  if (rng.next() < 0.7) {
    const bayX = rng.range(0.32, 0.68) * R;
    const bayY = rng.next() < 0.5 ? rng.range(0.79, 0.86) : rng.range(0.14, 0.21);
    sculptPit(findNearestCell(bayX, bayY), rng.range(14, 22), islandBlobPower);
  }

  // 4. Optional small offshore microcontinent / terrane island (Cimmeria / Cathaysia style)
  //    in the eastern embayment or outer flank, kept compact so main supercontinent stays >= 82%.
  if (eastOcean && rng.next() < 0.75) {
    const isoX = clamp(eastOcean.cx + rng.range(-0.04, 0.04) * R, 0.66 * R, 0.84 * R);
    const isoY = clamp(eastOcean.cy + rng.range(-0.07, 0.07), 0.36, 0.64);
    sculptPlateHill(findNearestCell(isoX, isoY), rng.range(22, 27), 0, 0, Math.min(shelfBlobPower, islandBlobPower));
  }
}
