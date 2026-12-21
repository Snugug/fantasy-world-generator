//! Declaration macros for wire string-union enums across the WASM boundary.

/// A TypeScript string union (`'a' | 'b-c'`) as a Rust enum: every variant carries its wire string via
/// `#[serde(rename = "...")]`, and the enum gets `ALL` (declaration order), `as_str()`, and `from_js()`.
///
/// ```ignore
/// string_enum! {
///     /// Doc.
///     pub enum RouteMedium { Land = "land", Sea = "sea" }
/// }
/// ```
#[macro_export]
macro_rules! string_enum {
    (
        $(#[$meta:meta])*
        $vis:vis enum $name:ident {
            $( $(#[$vmeta:meta])* $variant:ident = $js:literal ),* $(,)?
        }
    ) => {
        $(#[$meta])*
        #[derive(serde::Serialize, serde::Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
        #[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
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

#[cfg(test)]
mod tests {
    use crate::jsb::{from_bytes, to_bytes, Value};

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
