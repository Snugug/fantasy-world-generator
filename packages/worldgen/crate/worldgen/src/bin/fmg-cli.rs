//! Native command line for the port: decode/encode checks now, stage entry points later.
//!
//! ```text
//! fmg-cli roundtrip <in.jsb> <out.jsb> <world|cities|rural-sites|params>
//! fmg-cli stage <stage> <in.jsb> <out.jsb>
//! fmg-cli city <world.jsb> <out.jsb> [--every N] [--only i,j]
//! fmg-cli rural-sites <world.jsb> <out.jsb> [--only i,j]
//! ```
//!
//! `stage` decodes a `WorldState` checkpoint, runs one generator stage on it and encodes the result.
//! Stages: see `run_stage`.

use fmg_js::jsb;
use fmg_js::js_ordered_struct;
use fmg_worldgen::core::{
    ClimateBandId, GeoBounds, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, RealizedRuralSiteGeometry,
    RealizedSettlementGeometry, SettlementCountParam, TransportTechOverrides, WorldGenerationOverrides,
    WorldGenerationOverridesKey, WorldState, WorldTone,
};
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

const USAGE: &str = "usage: fmg-cli <command> ...
  roundtrip <in.jsb> <out.jsb> <world|cities|rural-sites|params>
  init <params.jsb> <out.jsb>
  stage <stage> <in.jsb> <out.jsb>
  op rescale <km> <in.jsb> <out.jsb>
  op climate <band> <offsetC> <in.jsb> <out.jsb>
  op rotate <quarterTurns> <in.jsb> <out.jsb>
  city <world.jsb> <out.jsb> [--every N] [--only i,j] [--upto ctx|wards|streets|walls|landmarks|connect|buildings|canopy|pad|all]
  rural-sites <world.jsb> <out.jsb> [--only i,j]
  generate <params.jsb> <out.jsb> [--stop-before-transport]";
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

impl WorldSpecParams {
    /// `const { worldSeed, ...overrides } = params`: the overrides keep their key order.
    fn overrides(&self) -> WorldGenerationOverrides {
        use WorldGenerationOverridesKey as O;
        use WorldSpecParamsKey as P;
        let key_order = self
            .keys()
            .into_iter()
            .filter_map(|k| {
                Some(match k {
                    P::world_seed => return None,
                    P::target_cell_count => O::target_cell_count,
                    P::template => O::template,
                    P::aspect_preset => O::aspect_preset,
                    P::format_id => O::format_id,
                    P::orientation => O::orientation,
                    P::rotation_quarter_turns => O::rotation_quarter_turns,
                    P::map_width_km => O::map_width_km,
                    P::climate_band => O::climate_band,
                    P::temperature_offset_c => O::temperature_offset_c,
                    P::bounds => O::bounds,
                    P::polity_count => O::polity_count,
                    P::settlement_count => O::settlement_count,
                    P::world_tone => O::world_tone,
                    P::transport_tech => O::transport_tech,
                    P::sea_level_offset_meters => O::sea_level_offset_meters,
                    P::rainfall_multiplier => O::rainfall_multiplier,
                })
            })
            .collect();
        WorldGenerationOverrides {
            target_cell_count: self.target_cell_count,
            template: self.template,
            aspect_preset: self.aspect_preset,
            format_id: self.format_id,
            orientation: self.orientation,
            rotation_quarter_turns: self.rotation_quarter_turns,
            map_width_km: self.map_width_km,
            climate_band: self.climate_band,
            temperature_offset_c: self.temperature_offset_c,
            bounds: self.bounds.clone(),
            polity_count: self.polity_count,
            settlement_count: self.settlement_count,
            world_tone: self.world_tone,
            transport_tech: self.transport_tech.clone(),
            sea_level_offset_meters: self.sea_level_offset_meters,
            rainfall_multiplier: self.rainfall_multiplier,
            key_order,
        }
    }
}

fn read_world(path: &str) -> Result<WorldState, String> {
    let bytes = read(path)?;
    jsb::from_bytes(&bytes).map_err(|e| format!("{path}: decode: {e}"))
}

fn write_world(path: &str, state: &WorldState) -> Result<(), String> {
    let out = jsb::to_bytes(state).map_err(|e| format!("{path}: encode: {e}"))?;
    write(path, &out)
}

/// Runs `f`, printing its wall time to stderr when `FMG_TIME` is set.
fn timed<T>(label: &str, f: impl FnOnce() -> T) -> T {
    let t0 = std::time::Instant::now();
    let r = f();
    if std::env::var_os("FMG_TIME").is_some() {
        eprintln!("{label}: {:.1} ms", t0.elapsed().as_secs_f64() * 1000.0);
    }
    r
}

/// `generate <params.jsb> <out.jsb> [--stop-before-transport]`: the whole `generateWorld`.
fn generate(args: &[String]) -> Result<(), String> {
    let stop = args.iter().any(|a| a == "--stop-before-transport");
    let files: Vec<&String> = args.iter().filter(|a| !a.starts_with("--")).collect();
    let [input, output] = files[..] else {
        return Err("usage: fmg-cli generate <params.jsb> <out.jsb> [--stop-before-transport]".into());
    };
    let bytes = read(input)?;
    let t0 = std::time::Instant::now();
    let mut marks: Vec<(usize, bool, f64)> = Vec::new();
    let out = fmg_worldgen::pipeline::generate_world_jsb(&bytes, stop, &mut |i, end| marks.push((i, end, t0.elapsed().as_secs_f64() * 1000.0)))?;
    let total = t0.elapsed().as_secs_f64() * 1000.0;
    for w in marks.chunks(2) {
        if let [(i, _, a), (_, _, b)] = w {
            eprintln!("  {:<22} {:>8.1} ms", fmg_worldgen::pipeline::GENERATION_STAGES[*i], b - a);
        }
    }
    eprintln!("generate: {total:.1} ms (incl. encode)");
    write(output, &out)
}

fn init(args: &[String]) -> Result<(), String> {
    let [input, output] = args else {
        return Err("usage: fmg-cli init <params.jsb> <out.jsb>".into());
    };
    let bytes = read(input)?;
    let params: WorldSpecParams = jsb::from_bytes(&bytes).map_err(|e| format!("{input}: decode: {e}"))?;
    let state = timed("init", || initial_world_state(params.world_seed as f64, &params.overrides()));
    write_world(output, &state)
}

fn stage(args: &[String]) -> Result<(), String> {
    let [name, input, output] = args else {
        return Err("usage: fmg-cli stage <stage> <in.jsb> <out.jsb>".into());
    };
    let mut state = read_world(input)?;
    let started = std::time::Instant::now();
    match name.as_str() {
        "topology" => timed("topology", || fmg_worldgen::gen::topology::generate_topology(&mut state)),
        "climate-hydrology" => {
            timed("climate", || fmg_worldgen::gen::climate::generate_climate(&mut state));
            timed("hydrology", || fmg_worldgen::gen::hydrology::generate_hydrology(&mut state));
        }
        "biomes" => timed("biomes", || fmg_worldgen::gen::biomes::generate_biomes(&mut state)),
        "settlements-polities" => {
            timed("settlements-polities", || fmg_worldgen::gen::polities::generate_settlements_and_polities(&mut state))
        }
        "routes" => timed("routes", || {
            fmg_worldgen::gen::routes::generate_routes(&mut state, fmg_worldgen::gen::routes::GenerateRoutesOpts { transport: Some(false) })
        }),
        "cultures-spread" => timed("cultures-spread", || fmg_worldgen::gen::cultures::generate_cultures_spread(&mut state)),
        "religions" => timed("religions", || fmg_worldgen::gen::religions::generate_religions(&mut state)),
        "languages-spread" => timed("languages-spread", || fmg_worldgen::gen::languages::generate_languages_spread(&mut state)),
        "settlement-ontologies" => {
            timed("settlement-ontologies", || fmg_worldgen::gen::settlement_ontology::synthesize_settlement_ontologies(&mut state))
        }
        "rural-economy" => timed("rural-economy", || fmg_worldgen::gen::rural_economy::generate_rural_economy(&mut state)),
        "transport" => timed("transport", || fmg_worldgen::gen::settlement_ontology::complete_transport_networks(&mut state)),
        other => return Err(format!("unknown stage {other:?}")),
    }
    // Always printed (scripts/check-*.sh read it): the stage's own run time, decode/encode excluded.
    eprintln!("stage {name}: {:.1} ms", started.elapsed().as_secs_f64() * 1000.0);
    write_world(output, &state)
}

fn parse_num(s: &str) -> Result<f64, String> {
    s.parse::<f64>().map_err(|_| format!("not a number: {s:?}"))
}

/// `fmg-cli op rescale <km> | climate <band> <offsetC> | rotate <quarterTurns> <in> <out>`.
fn op(args: &[String]) -> Result<(), String> {
    use fmg_worldgen::gen::world::recompute_world_climate as w;
    let (name, rest) = args.split_first().ok_or(USAGE)?;
    let (op_args, files) = match name.as_str() {
        "rescale" | "rotate" if rest.len() == 3 => rest.split_at(1),
        "climate" if rest.len() == 4 => rest.split_at(2),
        _ => return Err(USAGE.into()),
    };
    let [input, output] = files else { return Err(USAGE.into()) };
    let mut state = read_world(input)?;
    match name.as_str() {
        "rescale" => {
            let km = parse_num(&op_args[0])?;
            timed("op rescale", || w::rescale_world_state(&mut state, km));
        }
        "climate" => {
            let band = fmg_worldgen::core::ClimateBandId::from_js(&op_args[0]).ok_or_else(|| format!("unknown climate band {:?}", op_args[0]))?;
            let offset = parse_num(&op_args[1])?;
            timed("op climate", || w::recompute_world_climate(&mut state, Some(band), Some(offset)));
        }
        _ => {
            let turns = parse_num(&op_args[0])? as i32;
            timed("op rotate", || w::rotate_world_state(&mut state, turns));
        }
    }
    write_world(output, &state)
}

/// Parses `--every N` / `--only i,j,...` (settlement positions) out of `args`.
fn take_flag(args: &mut Vec<String>, flag: &str) -> Result<Option<String>, String> {
    match args.iter().position(|a| a == flag) {
        Some(i) => {
            if i + 1 >= args.len() {
                return Err(format!("{flag} needs a value"));
            }
            let v = args.remove(i + 1);
            args.remove(i);
            Ok(Some(v))
        }
        None => Ok(None),
    }
}

/// `city <world.jsb> <out.jsb> [--every N] [--only i,j,...]`: `[{ id, geometry }]` for every N-th
/// settlement (harness/city-checkpoints.ts), or the given settlement positions.
fn city(args: &[String]) -> Result<(), String> {
    let mut args = args.to_vec();
    let every = match take_flag(&mut args, "--every")? {
        Some(v) => v.parse::<usize>().map_err(|e| format!("--every: {e}"))?.max(1),
        None => 1,
    };
    let only: Option<Vec<usize>> = match take_flag(&mut args, "--only")? {
        Some(v) => Some(v.split(',').map(|s| s.trim().parse::<usize>().map_err(|e| format!("--only: {e}"))).collect::<Result<_, _>>()?),
        None => None,
    };
    let upto = match take_flag(&mut args, "--upto")? {
        Some(v) => fmg_worldgen::gen::city::synthesize_city::CityStage::parse(&v).ok_or(format!("--upto: unknown step {v}"))?,
        None => fmg_worldgen::gen::city::synthesize_city::CityStage::All,
    };
    let [input, output] = args.as_slice() else {
        return Err("usage: fmg-cli city <world.jsb> <out.jsb> [--every N] [--only i,j] [--upto step]".into());
    };
    let state = read_world(input)?;
    let caches = fmg_worldgen::gen::city::CityCaches::new();
    let t0 = std::time::Instant::now();
    let mut cities: Vec<CityEntry> = Vec::new();
    for (i, s) in state.settlements.iter().enumerate() {
        let wanted = match &only {
            Some(list) => list.contains(&i),
            None => i % every == 0,
        };
        if !wanted {
            continue;
        }
        if std::env::var_os("FMG_TRACE").is_some() {
            eprintln!("city {i} (id {})", s.id);
        }
        let geometry = fmg_worldgen::gen::city::synthesize_city::synthesize_settlement_geometry_upto(&state, s, &caches, upto);
        cities.push(CityEntry { id: s.id, geometry });
    }
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    let n = cities.len();
    eprintln!("city: {ms:.1} ms ({n} cities, {:.2} ms/city)", if n > 0 { ms / n as f64 } else { 0.0 });
    let out = jsb::to_bytes(&cities).map_err(|e| format!("{output}: encode: {e}"))?;
    write(output, &out)
}

/// `rural-sites <world.jsb> <out.jsb> [--only i,j,...]`: `[{ id, geometry }]` for `state.ruralSites`.
fn rural_sites(args: &[String]) -> Result<(), String> {
    let mut args = args.to_vec();
    let only: Option<Vec<usize>> = match take_flag(&mut args, "--only")? {
        Some(v) => Some(v.split(',').map(|s| s.trim().parse::<usize>().map_err(|e| format!("--only: {e}"))).collect::<Result<_, _>>()?),
        None => None,
    };
    let [input, output] = args.as_slice() else {
        return Err("usage: fmg-cli rural-sites <world.jsb> <out.jsb> [--only i,j]".into());
    };
    let state = read_world(input)?;
    let t0 = std::time::Instant::now();
    let mut sites: Vec<RuralSiteEntry> = Vec::new();
    for (i, site) in state.rural_sites.as_deref().unwrap_or(&[]).iter().enumerate() {
        if let Some(list) = &only {
            if !list.contains(&i) {
                continue;
            }
        }
        if std::env::var_os("FMG_TRACE").is_some() {
            eprintln!("rural site {i} (id {})", site.id);
        }
        let geometry = fmg_worldgen::gen::rural_site_geometry::synthesize_rural_site_geometry(&state, site);
        sites.push(RuralSiteEntry { id: site.id, geometry });
    }
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    let n = sites.len();
    eprintln!("rural-sites: {ms:.1} ms ({n} sites, {:.2} ms/site)", if n > 0 { ms / n as f64 } else { 0.0 });
    let out = jsb::to_bytes(&sites).map_err(|e| format!("{output}: encode: {e}"))?;
    write(output, &out)
}

fn main() -> ExitCode {
    // The CLI is the differential tool: TS-identical output unless FMG_FIXES=1 (crate::compat).
    fmg_worldgen::compat::set_ts_compat(std::env::var_os("FMG_FIXES").is_none_or(|v| v != "1"));
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("roundtrip") => roundtrip(&args[1..]),
        Some("init") => init(&args[1..]),
        Some("stage") => stage(&args[1..]),
        Some("op") => op(&args[1..]),
        Some("city") => city(&args[1..]),
        Some("rural-sites") => rural_sites(&args[1..]),
        Some("generate") => generate(&args[1..]),
        _ => Err(USAGE.into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("fmg-cli: {e}");
            ExitCode::FAILURE
        }
    }
}
