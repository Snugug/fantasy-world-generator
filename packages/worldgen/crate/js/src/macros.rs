//! Declaration macros for the world-state types: JS string unions and objects whose key order
//! varies.

/// A TypeScript string union (`'a' | 'b-c'`) as a Rust enum: every variant carries its JS string via
/// `#[serde(rename = "...")]`, and the enum gets `ALL` (declaration order) and `as_str()`.
///
/// ```ignore
/// js_string_enum! {
///     /// Doc.
///     pub enum RouteMedium { Land = "land", Sea = "sea" }
/// }
/// ```
#[macro_export]
macro_rules! js_string_enum {
    (
        $(#[$meta:meta])*
        $vis:vis enum $name:ident {
            $( $(#[$vmeta:meta])* $variant:ident = $js:literal ),* $(,)?
        }
    ) => {
        $(#[$meta])*
        #[derive(serde::Serialize, serde::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
        $vis enum $name {
            $( $(#[$vmeta])* #[serde(rename = $js)] $variant, )*
        }

        impl $name {
            /// Every member of the union, in declaration order.
            pub const ALL: &'static [$name] = &[$($name::$variant),*];

            /// The JS string of this member.
            pub fn as_str(self) -> &'static str {
                match self {
                    $( $name::$variant => $js, )*
                }
            }

            /// The member with JS string `s`.
            pub fn from_js(s: &str) -> Option<Self> {
                match s {
                    $( $js => Some($name::$variant), )*
                    _ => None,
                }
            }
        }
    };
}

#[doc(hidden)]
#[macro_export]
macro_rules! __js_field_ty {
    (req $ty:ty) => { $ty };
    (opt $ty:ty) => { ::std::option::Option<$ty> };
}

#[doc(hidden)]
#[macro_export]
macro_rules! __js_field_present {
    (req $v:expr) => { true };
    (opt $v:expr) => { $v.is_some() };
}

#[doc(hidden)]
#[macro_export]
macro_rules! __js_field_ser {
    (req $m:ident, $js:literal, $v:expr) => { $m.serialize_entry($js, &$v)? };
    (opt $m:ident, $js:literal, $v:expr) => {
        if let ::std::option::Option::Some(v) = &$v {
            $m.serialize_entry($js, v)?
        }
    };
}

#[doc(hidden)]
#[macro_export]
macro_rules! __js_field_finish {
    (req $v:ident, $js:literal, $err:ty) => {
        match $v {
            ::std::option::Option::Some(v) => v,
            ::std::option::Option::None => return Err(<$err as serde::de::Error>::missing_field($js)),
        }
    };
    (opt $v:ident, $js:literal, $err:ty) => { $v };
}

/// A JS object type whose key order is not fixed: the generator adds keys after creation
/// (`route.lengthMeters = ...` appends `lengthMeters` at the end), deletes and re-adds them, or
/// builds the object by spreading another whose keys come in any order. The struct keeps the JS
/// order of its keys in `key_order` and serializes the keys in that order.
///
/// Fields are `req` (always present: a plain field) or `opt` (`?:`, an `Option`, absent when
/// `None`). An empty `key_order` means declaration order, so an object created with its keys in
/// declaration order needs nothing more. When a key is **added** to an existing object (an `opt`
/// field goes from `None` to `Some`), call `note_added(key)` so it moves to the end as in JS; when
/// one is **deleted** (`delete o.k`, the field set to `None`), call `note_deleted(key)`. Writing a
/// key that is already present keeps its place.
///
/// ```ignore
/// js_ordered_struct! {
///     #[derive(Clone, Debug, PartialEq)]
///     pub struct Route keys RouteKey {
///         "id" req id: u32,
///         "lengthMeters" opt length_meters: f64,
///     }
/// }
/// ```
#[macro_export]
macro_rules! js_ordered_struct {
    (
        $(#[$meta:meta])*
        $vis:vis struct $name:ident keys $key:ident {
            $( $(#[$fmeta:meta])* $js:literal $kind:ident $field:ident : $ty:ty ),* $(,)?
        }
    ) => {
        $(#[$meta])*
        $vis struct $name {
            $( $(#[$fmeta])* pub $field: $crate::__js_field_ty!($kind $ty), )*
            /// JS order of the keys (see `js_ordered_struct!`); empty means declaration order.
            pub key_order: ::std::vec::Vec<$key>,
        }

        #[doc = concat!("The keys of [`", stringify!($name), "`], named after its fields.")]
        #[allow(non_camel_case_types)]
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        $vis enum $key {
            $( $field, )*
        }

        impl $key {
            /// Every key, in declaration order.
            pub const ALL: &'static [$key] = &[$($key::$field),*];

            /// The JS property name.
            pub fn js_name(self) -> &'static str {
                match self {
                    $( $key::$field => $js, )*
                }
            }
        }

        impl<'de> serde::Deserialize<'de> for $key {
            fn deserialize<D: serde::Deserializer<'de>>(d: D) -> ::std::result::Result<Self, D::Error> {
                struct V;
                impl<'de> serde::de::Visitor<'de> for V {
                    type Value = $key;
                    fn expecting(&self, f: &mut ::std::fmt::Formatter) -> ::std::fmt::Result {
                        f.write_str(concat!("a key of ", stringify!($name)))
                    }
                    fn visit_str<E: serde::de::Error>(self, s: &str) -> ::std::result::Result<$key, E> {
                        match s {
                            $( $js => Ok($key::$field), )*
                            _ => Err(E::unknown_field(s, &[$($js),*])),
                        }
                    }
                }
                d.deserialize_identifier(V)
            }
        }

        impl $name {
            /// Whether key `k` is present.
            pub fn has_key(&self, k: $key) -> bool {
                match k {
                    $( $key::$field => $crate::__js_field_present!($kind self.$field), )*
                }
            }

            /// The keys present, in JS order.
            pub fn keys(&self) -> ::std::vec::Vec<$key> {
                let mut out: ::std::vec::Vec<$key> = self.key_order.iter().copied().filter(|&k| self.has_key(k)).collect();
                for &k in $key::ALL {
                    if self.has_key(k) && !out.contains(&k) {
                        out.push(k);
                    }
                }
                out
            }

            /// Records that key `k` was just added to the object (JS puts a new key last).
            pub fn note_added(&mut self, k: $key) {
                let mut order: ::std::vec::Vec<$key> = self.keys().into_iter().filter(|&x| x != k).collect();
                order.push(k);
                self.key_order = order;
            }

            /// Records that key `k` was deleted from the object.
            pub fn note_deleted(&mut self, k: $key) {
                if self.key_order.is_empty() {
                    self.key_order = self.keys();
                }
                self.key_order.retain(|&x| x != k);
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, s: S) -> ::std::result::Result<S::Ok, S::Error> {
                use serde::ser::SerializeMap;
                let keys = self.keys();
                let mut m = s.serialize_map(Some(keys.len()))?;
                for k in keys {
                    match k {
                        $( $key::$field => $crate::__js_field_ser!($kind m, $js, self.$field), )*
                    }
                }
                m.end()
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(d: D) -> ::std::result::Result<Self, D::Error> {
                struct V;
                impl<'de> serde::de::Visitor<'de> for V {
                    type Value = $name;
                    fn expecting(&self, f: &mut ::std::fmt::Formatter) -> ::std::fmt::Result {
                        f.write_str(concat!("an object ", stringify!($name)))
                    }
                    #[allow(non_snake_case)]
                    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut a: A) -> ::std::result::Result<$name, A::Error> {
                        $( let mut $field: ::std::option::Option<$ty> = None; )*
                        let mut order: ::std::vec::Vec<$key> = ::std::vec::Vec::new();
                        while let Some(k) = a.next_key::<$key>()? {
                            match k {
                                $( $key::$field => {
                                    if $field.is_some() {
                                        return Err(<A::Error as serde::de::Error>::duplicate_field($js));
                                    }
                                    $field = Some(a.next_value::<$ty>()?);
                                } )*
                            }
                            order.push(k);
                        }
                        let mut out = $name {
                            $( $field: $crate::__js_field_finish!($kind $field, $js, A::Error), )*
                            key_order: ::std::vec::Vec::new(),
                        };
                        // Keep the order only when it is not the declaration order.
                        let canonical: ::std::vec::Vec<$key> = $key::ALL.iter().copied().filter(|&k| out.has_key(k)).collect();
                        if order != canonical {
                            out.key_order = order;
                        }
                        Ok(out)
                    }
                }
                d.deserialize_map(V)
            }
        }
    };
}

#[cfg(test)]
mod tests {
    use crate::jsb::{from_bytes, to_bytes, Value};

    crate::js_ordered_struct! {
        #[derive(Clone, Debug, PartialEq)]
        struct Demo keys DemoKey {
            "id" req id: u32,
            "len" opt len: f64,
            "pinned" req pinned: bool,
        }
    }

    fn keys_of(d: &Demo) -> Vec<String> {
        match from_bytes::<Value>(&to_bytes(d).unwrap()).unwrap() {
            Value::Object(kv) => kv.into_iter().map(|(k, _)| k).collect(),
            _ => panic!(),
        }
    }

    #[test]
    fn ordered_struct_follows_js_key_order() {
        let mut d = Demo { id: 1, len: None, pinned: false, key_order: vec![] };
        assert_eq!(keys_of(&d), ["id", "pinned"]);
        d.len = Some(2.0);
        d.note_added(DemoKey::len);
        assert_eq!(keys_of(&d), ["id", "pinned", "len"]);
        let back: Demo = from_bytes(&to_bytes(&d).unwrap()).unwrap();
        assert_eq!(back, d);
        d.len = None;
        d.note_deleted(DemoKey::len);
        assert_eq!(keys_of(&d), ["id", "pinned"]);
        // Declaration order decodes to an empty key_order.
        let e = Demo { id: 1, len: Some(1.0), pinned: true, key_order: vec![] };
        let back: Demo = from_bytes(&to_bytes(&e).unwrap()).unwrap();
        assert!(back.key_order.is_empty());
        assert_eq!(keys_of(&back), ["id", "len", "pinned"]);
    }

    #[test]
    fn counts_are_minimal_varints() {
        // 200 items: a two-byte count, with and without a length hint.
        let v: Vec<u8> = vec![1; 200];
        let b = to_bytes(&v).unwrap();
        assert_eq!(&b[4..7], &[6, 0xC8, 0x01]);
        let back: Value = from_bytes(&b).unwrap();
        assert_eq!(to_bytes(&back).unwrap(), b);
    }
}
