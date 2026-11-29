import type {
  BroadcastChannelLike,
  SessionMessage,
} from '../persistence/session-channel';
import { WORLD_SETTINGS_VERSION } from '../persistence/slices/world-settings';
import {
  freeSaveId,
  parseSave,
  saveIdentity,
  serializeSave,
  UUID_PATTERN,
  withSaveIdentity,
  worldSlug,
  type ParseResult,
} from './format';

/**
 * Which save is meant: its file (`id`) and its identity (`uuid`, kept for its whole life; null
 * only for a save stored before saves had one, until it is next written). A file now at `id`
 * whose identity is not `uuid` is another save.
 */
export interface SaveRef {
  id: string;
  uuid: string | null;
}

export interface SaveEntry extends SaveRef {
  name: string;
  savedAt: string;
  differentGenerator: boolean;
}

/**
 * The save meant is not where it was looked for: its file is gone, or another save is there now.
 * Nothing was written.
 */
export class NoSuchSaveError extends Error {
  constructor() {
    super('No such save');
    this.name = 'NoSuchSaveError';
  }
}

export interface SaveStore {
  available: boolean;
  list(): Promise<SaveEntry[]>;
  read(id: string): Promise<{ text: string; parsed: ParseResult; uuid: string | null }>;
  /**
   * Stores a new save under its name's slug (the next free suffix on a clash), with a new
   * identity of its own (any identity `text` carries is replaced). Returns where it is.
   */
  create(text: string): Promise<SaveRef>;
  /**
   * Replaces the save `ref` (its identity kept); under a new name it moves to that name's slug.
   * Refuses (`NoSuchSaveError`) when the file at `ref.id` is not that save. Returns where it is now.
   */
  overwrite(ref: SaveRef, text: string): Promise<SaveRef>;
  /** Renames the save `ref`, moving it to the new name's slug; refuses as `overwrite` does. */
  rename(ref: SaveRef, name: string): Promise<SaveRef>;
  /** Removes the save `ref`; refuses as `overwrite` does. */
  remove(ref: SaveRef): Promise<void>;
  onChange(fn: () => void): () => void;
}

// lib.dom omits the async-iterable members of FileSystemDirectoryHandle.
type IterableDirectory = FileSystemDirectoryHandle & {
  entries(): AsyncIterable<[string, FileSystemHandle]>;
};

const DIR = 'saves';
const SUFFIX = '.fantasymap.json';
// A save's id is its file name stem: its name's slug (`elan-vital`, `elan-vital-2`), or the uuid
// saves were stored under before they were named by slug.
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The part of the Web Locks API the store uses: `run` holds the lock `name` until it settles. */
export interface SaveLocks {
  request<T>(name: string, run: () => Promise<T>): Promise<T>;
}

/** The lock every tab takes to choose a save's file and write it, as one step. */
const LOCK = 'fantasy-maps-saves';

function browserLocks(): SaveLocks | undefined {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks) return undefined;
  return {
    // The lock is held until `run`'s promise settles; the request resolves with its result.
    request: <T>(name: string, run: () => Promise<T>) => locks.request(name, run) as Promise<T>,
  };
}

/** The browser offers what saves need: OPFS and Web Locks (shared by every tab). */
export function browserHasSaves(): boolean {
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  return typeof nav?.storage?.getDirectory === 'function' && nav.locks !== undefined;
}

export function createSaveStore(opts: {
  root: Promise<FileSystemDirectoryHandle> | null;
  runningFingerprint: string;
  channel?: BroadcastChannelLike;
  /**
   * Shared by every tab (`navigator.locks` by default), so two tabs never pick one file. Without
   * it saves are unavailable: nothing would stop two tabs writing one file.
   */
  locks?: SaveLocks;
}): SaveStore {
  const { root, runningFingerprint, channel } = opts;
  const locks = opts.locks ?? browserLocks();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((fn) => fn());

  const onMessage = (ev: MessageEvent<SessionMessage>) => {
    if (ev.data?.type === 'savesChanged') notify();
  };
  let subscribed = false;

  const unavailable = () => new Error('Saved worlds are not available in this browser.');
  const dir = async (): Promise<FileSystemDirectoryHandle> => {
    if (!root || !locks) throw unavailable();
    return (await root).getDirectoryHandle(DIR, { create: true });
  };
  /** Runs `run` holding the saves lock: no other tab or call picks a file or writes meanwhile. */
  const locked = <T>(run: () => Promise<T>): Promise<T> => {
    if (!locks) return Promise.reject(unavailable());
    return locks.request(LOCK, run);
  };
  const noSuchSave = () => new NoSuchSaveError();
  const fileName = (id: string) => {
    if (!ID_PATTERN.test(id)) throw noSuchSave();
    return `${id}${SUFFIX}`;
  };
  // Existing files only: a missing file (or invalid id) is "No such save", never created.
  const open = async (d: FileSystemDirectoryHandle, id: string, create = false) => {
    const name = fileName(id);
    try {
      return await d.getFileHandle(name, { create });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') throw noSuchSave();
      throw e;
    }
  };

  const readText = async (d: FileSystemDirectoryHandle, id: string): Promise<string> =>
    (await (await open(d, id)).getFile()).text();

  const write = async (
    d: FileSystemDirectoryHandle,
    id: string,
    text: string,
    create = false,
  ) => {
    const w = await (await open(d, id, create)).createWritable();
    await w.write(text);
    await w.close();
  };

  const changed = () => {
    notify();
    channel?.postMessage({ type: 'savesChanged' });
  };

  /** The ids of every save file in `d`. */
  const ids = async (d: FileSystemDirectoryHandle): Promise<Set<string>> => {
    const found = new Set<string>();
    for await (const [name, handle] of (d as IterableDirectory).entries()) {
      if (handle.kind === 'file' && name.endsWith(SUFFIX)) found.add(name.slice(0, -SUFFIX.length));
    }
    return found;
  };

  /** The save's name, from its text; a text that is not a save is refused. */
  const nameIn = (text: string): string => {
    const parsed = parseSave(text, runningFingerprint);
    if (!parsed.ok) throw new Error(parsed.message);
    return parsed.save.name;
  };

  /**
   * The identity of the save stored at `id` as `text`: its `uuid` field, else (a save stored
   * before saves had one, under a uuid) its uuid file name, else null.
   */
  const identityOf = (id: string, text: string): string | null =>
    saveIdentity(text) ?? (UUID_PATTERN.test(id) ? id : null);

  /** The text of the save `ref`; refuses when its file is gone or holds another save. */
  const readRef = async (d: FileSystemDirectoryHandle, ref: SaveRef): Promise<string> => {
    const text = await readText(d, ref.id);
    if (identityOf(ref.id, text) !== ref.uuid) throw noSuchSave();
    return text;
  };

  /**
   * Writes `text` as the save `ref` (which must be at `ref.id`), keeping its identity (a save
   * without one gets one now), at its name's slug: in place, or moved to the slug's first free
   * place, the new file written before the old one is removed.
   */
  const writeAt = async (d: FileSystemDirectoryHandle, ref: SaveRef, text: string): Promise<SaveRef> => {
    await readRef(d, ref);
    const uuid = ref.uuid ?? crypto.randomUUID();
    const target = freeSaveId(worldSlug(nameIn(text)), await ids(d), ref.id);
    await write(d, target, withSaveIdentity(text, uuid), target !== ref.id);
    if (target !== ref.id) await d.removeEntry(fileName(ref.id));
    changed();
    return { id: target, uuid };
  };

  const renameIn = async (d: FileSystemDirectoryHandle, ref: SaveRef, name: string): Promise<SaveRef> => {
    const parsed = parseSave(await readRef(d, ref), runningFingerprint);
    if (!parsed.ok) throw new Error(parsed.message);
    const { save } = parsed;
    // parseSave migrated the settings to the current shape; the file now says so.
    const generator = { ...save.generator, settingsVersion: WORLD_SETTINGS_VERSION };
    return writeAt(d, ref, serializeSave({ ...save, name, generator }));
  };

  const removeIn = async (d: FileSystemDirectoryHandle, ref: SaveRef): Promise<void> => {
    await readRef(d, ref);
    try {
      await d.removeEntry(fileName(ref.id));
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') throw noSuchSave();
      throw e;
    }
    changed();
  };

  /** Every save in `d` that can be read as a save, newest first. */
  const listIn = async (d: FileSystemDirectoryHandle): Promise<SaveEntry[]> => {
    const entries: SaveEntry[] = [];
    for await (const [name, handle] of (d as IterableDirectory).entries()) {
      if (handle.kind !== 'file' || !name.endsWith(SUFFIX)) continue;
      const id = name.slice(0, -SUFFIX.length);
      try {
        const text = await readText(d, id);
        const parsed = parseSave(text, runningFingerprint);
        if (!parsed.ok) continue;
        entries.push({
          id,
          uuid: identityOf(id, text),
          name: parsed.save.name,
          savedAt: parsed.save.savedAt,
          differentGenerator: parsed.differentGenerator,
        });
      } catch {
        // unreadable file: skipped
      }
    }
    return entries.sort((a, b) => {
      const ta = Date.parse(a.savedAt);
      const tb = Date.parse(b.savedAt);
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta;
      return a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0;
    });
  };

  return {
    available: root !== null && locks !== undefined,

    // Reads hold the lock too: a file read while another call (or tab) writes it can fail
    // mid-write, and a save skipped as unreadable would look deleted.
    async list() {
      const d = await dir();
      return locked(() => listIn(d));
    },

    async read(id) {
      const d = await dir();
      return locked(async () => {
        const text = await readText(d, id);
        return { text, parsed: parseSave(text, runningFingerprint), uuid: identityOf(id, text) };
      });
    },

    async create(text) {
      const d = await dir();
      const slug = worldSlug(nameIn(text));
      const uuid = crypto.randomUUID();
      const stored = withSaveIdentity(text, uuid);
      return locked(async () => {
        const id = freeSaveId(slug, await ids(d));
        await write(d, id, stored, true);
        changed();
        return { id, uuid };
      });
    },

    async overwrite(ref, text) {
      const d = await dir();
      return locked(() => writeAt(d, ref, text));
    },

    async rename(ref, name) {
      const d = await dir();
      return locked(() => renameIn(d, ref, name));
    },

    async remove(ref) {
      const d = await dir();
      return locked(() => removeIn(d, ref));
    },

    onChange(fn) {
      listeners.add(fn);
      if (channel && !subscribed) {
        channel.addEventListener('message', onMessage);
        subscribed = true;
      }
      return () => {
        listeners.delete(fn);
        if (channel && subscribed && listeners.size === 0) {
          channel.removeEventListener('message', onMessage);
          subscribed = false;
        }
      };
    },
  };
}
