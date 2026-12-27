/** Bytes for packed data: a writer that grows, and a reader that never reads past its end. */

/** Thrown for packed data that cannot be read: malformed, truncated, or larger than allowed. */
export class CodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodecError';
  }
}

export class Writer {
  private buf = new Uint8Array(1 << 12);
  private len = 0;

  private ensure(extra: number): void {
    if (this.len + extra <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  u8(value: number): void {
    this.ensure(1);
    this.buf[this.len++] = value;
  }

  /** A non-negative safe integer, seven bits to a byte, low bits first. */
  varuint(value: number): void {
    this.ensure(8);
    let rest = value;
    while (rest >= 128) {
      this.buf[this.len++] = (rest % 128) + 128;
      rest = Math.floor(rest / 128);
    }
    this.buf[this.len++] = rest;
  }

  bytes(source: Uint8Array): void {
    this.ensure(source.length);
    this.buf.set(source, this.len);
    this.len += source.length;
  }

  /** The bytes written, as a view of the writer's buffer. */
  finish(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }
}

/** How many bytes `varuint(value)` writes. */
export function varuintSize(value: number): number {
  let size = 1;
  for (let rest = value; rest >= 128; rest = Math.floor(rest / 128)) size++;
  return size;
}

export class Reader {
  private pos = 0;

  constructor(private readonly buf: Uint8Array) {}

  remaining(): number {
    return this.buf.length - this.pos;
  }

  done(): boolean {
    return this.pos === this.buf.length;
  }

  u8(): number {
    if (this.pos >= this.buf.length) throw new CodecError('unexpected end of data');
    return this.buf[this.pos++]!;
  }

  varuint(): number {
    let value = 0;
    let scale = 1;
    for (let i = 0; i < 8; i++) {
      const byte = this.u8();
      value += (byte % 128) * scale;
      if (byte < 128) {
        if (value > Number.MAX_SAFE_INTEGER) break;
        return value;
      }
      scale *= 128;
    }
    throw new CodecError('a number is too large');
  }

  /** The next `length` bytes, as a view of the input. */
  bytes(length: number): Uint8Array {
    if (length > this.remaining()) throw new CodecError('unexpected end of data');
    const view = this.buf.subarray(this.pos, this.pos + length);
    this.pos += length;
    return view;
  }
}
