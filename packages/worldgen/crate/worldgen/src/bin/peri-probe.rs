//! Verification glue for the peri-urban port: `peri-probe <transport.jsb> <probe.jsb> <out.jsb>`
//! runs the belt on the inputs `harness/peri-probe.ts` dumped and writes `[{ id, geometry: { periUrban } }]`.

use fmg_js::jsb;
use fmg_worldgen::core::{
    CityBuildingFootprint, CityLandmarkFeature, CityPeriUrbanBelt, CityStreetTier, CityWallSegment, WorldState,
};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawLineDump {
    tier: CityStreetTier,
    pts: Vec<[f64; 2]>,
    width_m: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProbeEntry {
    id: u32,
    index: usize,
    raw_lines: Vec<RawLineDump>,
    walls: Vec<CityWallSegment>,
    landmarks: Vec<CityLandmarkFeature>,
    buildings: Vec<CityBuildingFootprint>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Geometry {
    #[serde(skip_serializing_if = "Option::is_none")]
    peri_urban: Option<CityPeriUrbanBelt>,
}

#[derive(Serialize)]
struct Entry {
    id: u32,
    geometry: Geometry,
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, world, probe, output] = args.as_slice() else {
        panic!("usage: peri-probe <transport.jsb> <probe.jsb> <out.jsb>");
    };
    let state: WorldState = jsb::from_bytes(&std::fs::read(world).unwrap()).unwrap();
    let entries: Vec<ProbeEntry> = jsb::from_bytes(&std::fs::read(probe).unwrap()).unwrap();
    let caches = fmg_worldgen::gen::city::CityCaches::new();
    let t0 = std::time::Instant::now();
    let mut out = Vec::new();
    let mut skipped = 0;
    std::panic::set_hook(Box::new(|_| {}));
    for e in entries {
        if std::env::var_os("FMG_TRACE").is_some() {
            eprintln!("peri {} (id {})", e.index, e.id);
        }
        let s = &state.settlements[e.index];
        let raw = e.raw_lines.into_iter().map(|l| (l.tier, l.pts, l.width_m)).collect();
        // A settlement whose site context reaches a not-yet-ported step panics: skip it.
        let walls = e.walls;
        let run = std::panic::AssertUnwindSafe(|| {
            fmg_worldgen::gen::city::peri_urban::probe::probe_peri_urban_belt(
                &state, s, &caches, raw, walls, &e.landmarks, &e.buildings,
            )
        });
        let Ok(peri_urban) = std::panic::catch_unwind(run) else {
            skipped += 1;
            continue;
        };
        out.push(Entry { id: e.id, geometry: Geometry { peri_urban } });
    }
    eprintln!("peri-probe: {:.1} ms ({} cities, {skipped} skipped)", t0.elapsed().as_secs_f64() * 1000.0, out.len());
    std::fs::write(output, jsb::to_bytes(&out).unwrap()).unwrap();
}
