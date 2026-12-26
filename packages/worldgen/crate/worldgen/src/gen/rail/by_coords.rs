//! Something kept for each line by its coordinates, bit for bit: what is kept must be a pure
//! function of them.

use rustc_hash::FxHashMap;

/// A line's coordinates and what is kept for them.
type Kept<T> = (Box<[f32]>, T);

/// One `T` for each line asked about. A line is looked for by a few of its coordinates and told
/// apart by all of them, so asking costs one comparison of the line, not a hash of it.
#[derive(Debug)]
pub struct ByCoords<T> {
    kept: FxHashMap<[u32; 6], Vec<Kept<T>>>,
}

impl<T> Default for ByCoords<T> {
    fn default() -> Self {
        Self { kept: FxHashMap::default() }
    }
}

/// Where coordinates `c` are looked for: their count and the bits of five of them, spread from
/// first to last. Lines laid differently between the same places differ here nearly always.
fn sampled(c: &[f32]) -> [u32; 6] {
    let mut key = [c.len() as u32; 6];
    if let Some(last) = c.len().checked_sub(1) {
        for (k, slot) in key[1..].iter_mut().enumerate() {
            *slot = c[last * k / 4].to_bits();
        }
    }
    key
}

/// Whether `a` and `b` are the same coordinates bit for bit.
fn same_bits(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits())
}

impl<T: Default> ByCoords<T> {
    /// What is kept for coordinates `c` (the default the first time they are asked about).
    pub fn of(&mut self, c: &[f32]) -> &mut T {
        let kept = self.kept.entry(sampled(c)).or_default();
        let at = kept.iter().position(|(coords, _)| same_bits(coords, c)).unwrap_or_else(|| {
            kept.push((c.into(), T::default()));
            kept.len() - 1
        });
        &mut kept[at].1
    }
}

#[cfg(test)]
mod tests {
    use super::ByCoords;

    #[test]
    fn lines_alike_at_the_sampled_places_are_still_kept_apart() {
        let a: Vec<f32> = (0..40).map(|k| k as f32).collect();
        let mut b = a.clone();
        b[7] = -1.0;
        let mut kept: ByCoords<Option<u32>> = ByCoords::default();
        *kept.of(&a) = Some(1);
        assert_eq!(*kept.of(&b), None);
        *kept.of(&b) = Some(2);
        assert_eq!((*kept.of(&a), *kept.of(&b)), (Some(1), Some(2)));
    }

    #[test]
    fn a_zero_and_a_negative_zero_are_different_coordinates() {
        let mut kept: ByCoords<Option<u32>> = ByCoords::default();
        *kept.of(&[0.0, 1.0]) = Some(1);
        assert_eq!(*kept.of(&[-0.0, 1.0]), None);
        assert_eq!(*kept.of(&[]), None);
    }
}
