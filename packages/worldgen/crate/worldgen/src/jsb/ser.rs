//! JSB binary serializer (`to_bytes`, `Writer`, `SeqWriter`).

use super::ser_map::{MapProbe, MapWriter, SetProbe};
use super::{tag, Error, Result, MAGIC};
use serde::ser::{self, Serialize};

pub(super) fn put_varint(out: &mut Vec<u8>, mut n: u64) {
    loop {
        let b = (n & 0x7f) as u8;
        n >>= 7;
        if n == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

pub(super) fn put_str(out: &mut Vec<u8>, s: &str) {
    put_varint(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}

/// Encodes `value` as a JSB file (with the magic header).
pub fn to_bytes<T: Serialize + ?Sized>(value: &T) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(1 << 20);
    out.extend_from_slice(MAGIC);
    value.serialize(&mut Writer { out: &mut out })?;
    Ok(out)
}

pub struct Writer<'a> {
    pub(super) out: &'a mut Vec<u8>,
}

impl Writer<'_> {
    fn num(&mut self, n: f64) {
        self.out.push(tag::NUMBER);
        self.out.extend_from_slice(&n.to_le_bytes());
    }
}

/// Collects a sequence whose length is not known up front (patched afterwards).
pub struct SeqWriter<'a, 'b> {
    pub(super) w: &'b mut Writer<'a>,
    pub(super) count: u64,
    count_at: usize,
    /// Bytes reserved for the count at `count_at`.
    count_len: usize,
    /// Map entries are written as key/value pairs; this counts entries, not items.
    pairs: bool,
}

fn varint_len(mut n: u64) -> usize {
    let mut len = 1;
    while n >= 0x80 {
        n >>= 7;
        len += 1;
    }
    len
}

/// Starts a counted container. The count is written as a minimal varint, matching `packages/worldgen/src/jsb.ts`:
/// room is reserved for the expected count (`hint`, in items), and `finish` patches the real count
/// in, moving the body when its varint is longer or shorter than the room reserved.
pub(super) fn begin_counted<'a, 'b>(w: &'b mut Writer<'a>, t: u8, pairs: bool, hint: Option<usize>) -> SeqWriter<'a, 'b> {
    w.out.push(t);
    let count_at = w.out.len();
    let expected = hint.map_or(0, |h| if pairs { h / 2 } else { h }) as u64;
    let count_len = varint_len(expected);
    w.out.resize(count_at + count_len, 0);
    SeqWriter { w, count: 0, count_at, count_len, pairs }
}

impl SeqWriter<'_, '_> {
    pub(super) fn finish(self) {
        let n = if self.pairs { self.count / 2 } else { self.count };
        let mut buf = Vec::with_capacity(10);
        put_varint(&mut buf, n);
        let at = self.count_at;
        if buf.len() != self.count_len {
            self.w.out.splice(at..at + self.count_len, buf.iter().copied());
        } else {
            self.w.out[at..at + buf.len()].copy_from_slice(&buf);
        }
    }
}

impl<'a, 'b> ser::Serializer for &'b mut Writer<'a> {
    type Ok = ();
    type Error = Error;
    type SerializeSeq = SeqWriter<'a, 'b>;
    type SerializeTuple = SeqWriter<'a, 'b>;
    type SerializeTupleStruct = SeqWriter<'a, 'b>;
    type SerializeTupleVariant = ser::Impossible<(), Error>;
    type SerializeMap = MapWriter<'a, 'b>;
    type SerializeStruct = MapWriter<'a, 'b>;
    type SerializeStructVariant = ser::Impossible<(), Error>;

    fn serialize_bool(self, v: bool) -> Result<()> {
        self.out.push(if v { tag::TRUE } else { tag::FALSE });
        Ok(())
    }
    fn serialize_i8(self, v: i8) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_i16(self, v: i16) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_i32(self, v: i32) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_i64(self, v: i64) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_u8(self, v: u8) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_u16(self, v: u16) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_u32(self, v: u32) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_u64(self, v: u64) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_f32(self, v: f32) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_f64(self, v: f64) -> Result<()> {
        self.num(v);
        Ok(())
    }
    fn serialize_char(self, v: char) -> Result<()> {
        self.serialize_str(v.encode_utf8(&mut [0u8; 4]))
    }
    fn serialize_str(self, v: &str) -> Result<()> {
        self.out.push(tag::STRING);
        put_str(self.out, v);
        Ok(())
    }
    fn serialize_bytes(self, v: &[u8]) -> Result<()> {
        // Only typed arrays reach here (kind byte + LE payload).
        let kind = v[0];
        let size = match kind {
            1..=3 => 1,
            4 | 5 => 2,
            6..=8 => 4,
            9 => 8,
            _ => return Err(Error(format!("bad typed-array kind {kind}"))),
        };
        self.out.push(tag::TYPED);
        self.out.push(kind);
        put_varint(self.out, ((v.len() - 1) / size) as u64);
        self.out.extend_from_slice(&v[1..]);
        Ok(())
    }
    fn serialize_none(self) -> Result<()> {
        self.out.push(tag::NULL);
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, v: &T) -> Result<()> {
        v.serialize(self)
    }
    fn serialize_unit(self) -> Result<()> {
        self.out.push(tag::UNDEFINED);
        Ok(())
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<()> {
        self.serialize_unit()
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, variant: &'static str) -> Result<()> {
        self.serialize_str(variant)
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(self, name: &'static str, v: &T) -> Result<()> {
        match name {
            "\0jsb:Map" => {
                let mut sub = Writer { out: self.out };
                let mut probe = MapProbe { w: &mut sub };
                v.serialize(&mut probe)
            }
            "\0jsb:Set" => {
                let mut sub = Writer { out: self.out };
                let mut probe = SetProbe { w: &mut sub };
                v.serialize(&mut probe)
            }
            _ => v.serialize(self),
        }
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
        _: &T,
    ) -> Result<()> {
        Err(Error(format!("JSB cannot encode newtype variant {variant}; use an untagged/internally tagged enum")))
    }
    fn serialize_seq(self, n: Option<usize>) -> Result<SeqWriter<'a, 'b>> {
        Ok(begin_counted(self, tag::ARRAY, false, n))
    }
    fn serialize_tuple(self, n: usize) -> Result<SeqWriter<'a, 'b>> {
        self.serialize_seq(Some(n))
    }
    fn serialize_tuple_struct(self, _: &'static str, n: usize) -> Result<SeqWriter<'a, 'b>> {
        self.serialize_seq(Some(n))
    }
    fn serialize_tuple_variant(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
        _: usize,
    ) -> Result<Self::SerializeTupleVariant> {
        Err(Error(format!("JSB cannot encode tuple variant {variant}")))
    }
    fn serialize_map(self, n: Option<usize>) -> Result<MapWriter<'a, 'b>> {
        Ok(MapWriter { s: begin_counted(self, tag::OBJECT, false, n) })
    }
    fn serialize_struct(self, _: &'static str, n: usize) -> Result<MapWriter<'a, 'b>> {
        Ok(MapWriter { s: begin_counted(self, tag::OBJECT, false, Some(n)) })
    }
    fn serialize_struct_variant(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
        _: usize,
    ) -> Result<Self::SerializeStructVariant> {
        Err(Error(format!("JSB cannot encode struct variant {variant}; use #[serde(tag = ...)]")))
    }
}

impl ser::SerializeSeq for SeqWriter<'_, '_> {
    type Ok = ();
    type Error = Error;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<()> {
        self.count += 1;
        v.serialize(&mut *self.w)
    }
    fn end(self) -> Result<()> {
        self.finish();
        Ok(())
    }
}
impl ser::SerializeTuple for SeqWriter<'_, '_> {
    type Ok = ();
    type Error = Error;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<()> {
        ser::SerializeSeq::serialize_element(self, v)
    }
    fn end(self) -> Result<()> {
        self.finish();
        Ok(())
    }
}
impl ser::SerializeTupleStruct for SeqWriter<'_, '_> {
    type Ok = ();
    type Error = Error;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<()> {
        ser::SerializeSeq::serialize_element(self, v)
    }
    fn end(self) -> Result<()> {
        self.finish();
        Ok(())
    }
}

