use jsmath::{arity, check, NAMES};

fn load(path: &str) -> Option<Vec<f64>> {
    let bytes = std::fs::read(path).ok()?;
    Some(bytes.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect())
}

#[test]
fn vectors() {
    let dir = std::env::var("VEC_DIR").unwrap_or_else(|_| "vec".into());
    let mut total = 0;
    for (fid, name) in NAMES.iter().enumerate() {
        let Some(data) = load(&format!("{dir}/v_{name}.bin")) else {
            println!("{name:>7}: (no vector file)");
            continue;
        };
        let rec = arity(fid) + 1;
        let (bad, first) = check(fid, &data);
        let n = data.len() / rec;
        if bad > 0 {
            let r = &data[first as usize * rec..(first as usize + 1) * rec];
            println!("{name:>7}: {bad} / {n} mismatches; first args={:?}", r);
        } else {
            println!("{name:>7}: 0 / {n} mismatches");
        }
        total += bad;
    }
    assert_eq!(total, 0);
}
