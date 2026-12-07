//! Native command line for the port: decode/encode checks now, stage entry points later.
//!
//! ```text
//! fmg-cli roundtrip <in.jsb> <out.jsb> <world|cities|rural-sites|params>
//! ```

use fmg_js::jsb;
use fmg_js::js_ordered_struct;
use fmg_worldgen::core::{
    ClimateBandId, GeoBounds, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, RealizedRuralSiteGeometry,
    RealizedSettlementGeometry, SettlementCountParam, TransportTechOverrides, WorldState, WorldTone,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::process::ExitCode;

/// One entry of `cities.jsb` (harness/city-checkpoints.ts).
#[derive(Serialize, Deserialize, Clone, Debug)]
struct CityEntry {
    id: u32,
    geometry: RealizedSettlementGeometry,
}

/// One entry of `rural-sites.jsb` (harness/city-checkpoints.ts).
#[derive(Serialize, Deserialize, Clone, Debug)]
struct RuralSiteEntry {
    id: u32,
    geometry: RealizedRuralSiteGeometry,
}

js_ordered_struct! {
    /// `params.jsb`: `WorldGenerationOverrides & { worldSeed: number }` (harness/worlds.ts), keys in
    /// the world spec's order.
    #[derive(Clone, Debug)]
    struct WorldSpecParams keys WorldSpecParamsKey {
        "worldSeed" req world_seed: u32,
        "targetCellCount" opt target_cell_count: u32,
        "template" opt template: LandmassTemplate,
        "aspectPreset" opt aspect_preset: MapAspectId,
        "formatId" opt format_id: MapFormatId,
        "orientation" opt orientation: MapOrientation,
        "rotationQuarterTurns" opt rotation_quarter_turns: f64,
        "mapWidthKm" opt map_width_km: f64,
        "climateBand" opt climate_band: ClimateBandId,
        "temperatureOffsetC" opt temperature_offset_c: f64,
        "bounds" opt bounds: GeoBounds,
        "polityCount" opt polity_count: u32,
        "settlementCount" opt settlement_count: SettlementCountParam,
        "worldTone" opt world_tone: WorldTone,
        "transportTech" opt transport_tech: TransportTechOverrides,
        "seaLevelOffsetMeters" opt sea_level_offset_meters: f64,
        "rainfallMultiplier" opt rainfall_multiplier: f64,
    }
}

fn read(path: &str) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("{path}: {e}"))
}

fn write(path: &str, bytes: &[u8]) -> Result<(), String> {
    std::fs::write(path, bytes).map_err(|e| format!("{path}: {e}"))
}

/// Decodes `input` as `T` and encodes it again into `output`.
fn roundtrip_as<T: DeserializeOwned + Serialize>(input: &str, output: &str) -> Result<(), String> {
    let bytes = read(input)?;
    let value: T = jsb::from_bytes(&bytes).map_err(|e| format!("{input}: decode: {e}"))?;
    let out = jsb::to_bytes(&value).map_err(|e| format!("{input}: encode: {e}"))?;
    write(output, &out)
}

fn roundtrip(args: &[String]) -> Result<(), String> {
    let [input, output, kind] = args else {
        return Err("usage: fmg-cli roundtrip <in.jsb> <out.jsb> <world|cities|rural-sites|params>".into());
    };
    match kind.as_str() {
        "world" => roundtrip_as::<WorldState>(input, output),
        "cities" => roundtrip_as::<Vec<CityEntry>>(input, output),
        "rural-sites" => roundtrip_as::<Vec<RuralSiteEntry>>(input, output),
        "params" => roundtrip_as::<WorldSpecParams>(input, output),
        other => Err(format!("unknown roundtrip type {other:?} (world, cities, rural-sites, params)")),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("roundtrip") => roundtrip(&args[1..]),
        _ => Err("usage: fmg-cli <command> ...\n  roundtrip <in.jsb> <out.jsb> <world|cities|rural-sites|params>".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("fmg-cli: {e}");
            ExitCode::FAILURE
        }
    }
}
