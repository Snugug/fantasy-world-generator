import { describe, expect, it, vi } from 'vitest';
import { createSessionOwner, createSessionTabId } from '../src/lib/persistence/session-owner';
import type { BroadcastChannelLike, SessionMessage } from '../src/lib/persistence/session-channel';

type Fn = (ev: MessageEvent<SessionMessage>) => void;

function bus() {
  const channels = new Set<{ fns: Set<Fn> }>();
  return () => {
    const me = { fns: new Set<Fn>() };
    channels.add(me);
    const ch: BroadcastChannelLike = {
      postMessage(m) {
        for (const other of channels)
          if (other !== me) for (const f of other.fns) f({ data: m } as MessageEvent<SessionMessage>);
      },
      addEventListener: (_t, f) => void me.fns.add(f),
      removeEventListener: (_t, f) => void me.fns.delete(f),
      close: () => void channels.delete(me),
    };
    return ch;
  };
}

function tab(id: string, channel: BroadcastChannelLike, visibility = 'visible') {
  const docL: Record<string, () => void> = {};
  const winL: Record<string, () => void> = {};
  const doc = {
    visibilityState: visibility,
    addEventListener: (t: string, f: () => void) => void (docL[t] = f),
  };
  const win = { addEventListener: (t: string, f: () => void) => void (winL[t] = f) };
  // A hydrated registry is writable until something turns it off.
  let writable = true;
  const registry = {
    setWritable: vi.fn((on: boolean) => void (writable = on)),
    writeAll: vi.fn(async () => {}),
  };
  const owner = createSessionOwner({ registry, channel, tabId: id, doc, win });
  return {
    owner,
    registry,
    doc,
    focus: () => winL.focus?.(),
    visible: () => docL.visibilitychange?.(),
    get writable() {
      return writable;
    },
  };
}

describe('createSessionOwner', () => {
  it('a new tab claims and the old tab stops writing', () => {
    const open = bus();
    const a = tab('a', open());
    a.owner.claim();
    expect(a.writable).toBe(true);
    const b = tab('b', open());
    b.owner.claim();
    expect(b.writable).toBe(true);
    expect(a.writable).toBe(false);
    expect(a.owner.owner).toBe(false);
    expect(b.owner.owner).toBe(true);
  });

  it('focusing the old tab takes ownership back and writes its whole state', () => {
    const open = bus();
    const a = tab('a', open());
    a.owner.claim();
    const b = tab('b', open());
    b.owner.claim();
    a.registry.writeAll.mockClear();
    a.focus();
    expect(a.writable).toBe(true);
    expect(a.registry.writeAll).toHaveBeenCalledTimes(1);
    expect(b.writable).toBe(false);
  });

  it('a tab claims ownership on focus after the owner closes', () => {
    const open = bus();
    const chA = open();
    const a = tab('a', chA);
    a.owner.claim();
    const b = tab('b', open());
    b.owner.claim();
    const c = tab('c', open());
    c.owner.claim();
    expect(b.writable).toBe(false);
    a.owner.dispose();
    chA.close();
    c.owner.dispose();
    b.focus();
    expect(b.writable).toBe(true);
    expect(b.registry.writeAll).toHaveBeenCalledTimes(2);
  });

  it('becoming visible claims, becoming hidden does not', () => {
    const open = bus();
    const a = tab('a', open());
    a.owner.claim();
    const b = tab('b', open());
    b.owner.claim();
    a.registry.writeAll.mockClear();
    a.doc.visibilityState = 'hidden';
    a.visible();
    expect(a.registry.writeAll).not.toHaveBeenCalled();
    a.doc.visibilityState = 'visible';
    a.visible();
    expect(a.registry.writeAll).toHaveBeenCalledTimes(1);
  });

  it('a tab started in the background does not claim until it is shown', () => {
    const open = bus();
    const a = tab('a', open());
    a.owner.claim();
    const b = tab('b', open(), 'hidden');
    b.owner.start();
    expect(b.registry.writeAll).not.toHaveBeenCalled();
    expect(b.writable).toBe(false);
    expect(a.writable).toBe(true);
    b.doc.visibilityState = 'visible';
    b.visible();
    expect(b.writable).toBe(true);
    expect(a.writable).toBe(false);
  });

  it('a tab started while visible claims', () => {
    const open = bus();
    const a = tab('a', open());
    a.owner.start();
    expect(a.writable).toBe(true);
    expect(a.owner.owner).toBe(true);
    expect(a.registry.writeAll).toHaveBeenCalledTimes(1);
  });

  it('repeated focus while already owner does not rewrite', () => {
    const open = bus();
    const a = tab('a', open());
    a.owner.start();
    a.focus();
    a.visible();
    a.focus();
    expect(a.registry.writeAll).toHaveBeenCalledTimes(1);
  });

  it('ignores unrelated messages and its own id', () => {
    const open = bus();
    const a = tab('a', open());
    a.owner.claim();
    const other = open();
    other.postMessage({ type: 'savesChanged' });
    expect(a.writable).toBe(true);
    other.postMessage({ type: 'claim', tabId: 'a' });
    expect(a.writable).toBe(true);
  });

  it('dispose stops reacting to other tabs and to focus', () => {
    const open = bus();
    const a = tab('a', open());
    a.owner.claim();
    const other = open();
    a.owner.dispose();
    other.postMessage({ type: 'claim', tabId: 'z' });
    expect(a.writable).toBe(true);
    const b = tab('b', open());
    b.owner.claim();
    const c = tab('c', open());
    c.owner.claim();
    b.owner.dispose();
    b.registry.writeAll.mockClear();
    c.owner.claim();
    b.focus();
    expect(b.registry.writeAll).not.toHaveBeenCalled();
  });
});

describe('createSessionTabId', () => {
  it('uses crypto.randomUUID when available', () => {
    const id = createSessionTabId({
      randomUUID: () => '12345678-1234-4123-8123-123456789abc',
      getRandomValues: (arr) => arr,
    });
    expect(id).toBe('12345678-1234-4123-8123-123456789abc');
  });

  it('falls back to getRandomValues when randomUUID is unavailable (e.g. non-secure LAN HTTP)', () => {
    const id = createSessionTabId({
      getRandomValues: (<T extends ArrayBufferView>(arr: T): T => {
        const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
        for (let i = 0; i < bytes.length; i++) bytes[i] = i + 1;
        return arr;
      }),
    });
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
