//! Values keyed by a small dense id (polity, province, municipality, settlement): a vector slot
//! per id instead of a hash map.

/// One optional value per id.
#[derive(Clone, Debug)]
pub struct ById<T>(Vec<Option<T>>);

impl<T> Default for ById<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T> ById<T> {
    pub fn get(&self, id: u32) -> Option<&T> {
        self.0.get(id as usize)?.as_ref()
    }

    pub fn get_mut(&mut self, id: u32) -> Option<&mut T> {
        self.0.get_mut(id as usize)?.as_mut()
    }

    /// The slot of `id`, empty until filled.
    pub fn slot(&mut self, id: u32) -> &mut Option<T> {
        if self.0.len() <= id as usize {
            self.0.resize_with(id as usize + 1, || None);
        }
        &mut self.0[id as usize]
    }

    pub fn insert(&mut self, id: u32, value: T) {
        *self.slot(id) = Some(value);
    }
}

impl<T> FromIterator<(u32, T)> for ById<T> {
    fn from_iter<I: IntoIterator<Item = (u32, T)>>(iter: I) -> Self {
        let mut out = Self::default();
        for (id, value) in iter {
            out.insert(id, value);
        }
        out
    }
}
