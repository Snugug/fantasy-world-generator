    use super::*;
    use serde::{Deserialize, Serialize};
    use std::collections::BTreeMap;

    #[derive(Serialize, Deserialize, Debug, PartialEq)]
    #[serde(rename_all = "camelCase")]
    struct Demo {
        id: u32,
        name: String,
        lon: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        province_id: Option<u32>,
        realized: Option<f64>,
        coords: Float32Array,
        ids: Uint16Array,
        kind: Kind,
        pair: (f64, f64),
        #[serde(with = "crate::id_map")]
        shares: BTreeMap<u32, f64>,
    }

    #[derive(Serialize, Deserialize, Debug, PartialEq)]
    #[serde(rename_all = "kebab-case")]
    enum Kind {
        FreshwaterLake,
        Ocean,
    }

    #[test]
    fn round_trip_struct() {
        let mut shares = BTreeMap::new();
        shares.insert(3, 0.5);
        shares.insert(1, 0.25);
        let d = Demo {
            id: 7,
            name: "Ærø".into(),
            lon: -0.0,
            province_id: None,
            realized: None,
            coords: Typed(vec![1.5, -2.25]),
            ids: Typed(vec![1, 65535]),
            kind: Kind::FreshwaterLake,
            pair: (1.0, f64::NAN),
            shares,
        };
        let b = to_bytes(&d).unwrap();
        let back: Demo = from_bytes(&b).unwrap();
        assert_eq!(back.id, 7);
        assert!(back.lon.is_sign_negative());
        assert!(back.pair.1.is_nan());
        assert_eq!(back.coords, d.coords);
        assert_eq!(back.kind, Kind::FreshwaterLake);
        // Through the dynamic Value, the key order is the JS order and province_id is absent.
        let v: Value = from_bytes(&b).unwrap();
        let keys: Vec<&str> = match &v {
            Value::Object(kv) => kv.iter().map(|(k, _)| k.as_str()).collect(),
            _ => panic!(),
        };
        assert_eq!(keys, ["id", "name", "lon", "realized", "coords", "ids", "kind", "pair", "shares"]);
        assert_eq!(v.get("realized"), Some(&Value::Null));
        let b2 = to_bytes(&v).unwrap();
        assert_eq!(b, b2);
    }
