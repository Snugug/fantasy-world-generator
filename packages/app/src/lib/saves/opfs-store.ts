import type {
  BroadcastChannelLike,
  SessionMessage,
} from '../persistence/session-channel';
import { WORLD_SETTINGS_VERSION } from '../persistence/slices/world-settings';
import { freeSaveId, parseSave, serializeSave, worldSlug, type ParseResult } from './format';

export interface SaveEntry {
  id: string;
  name: string;
  savedAt: string;
  differentGenerator: boolean;
}

export interface SaveStore {
  available: boolean;
  list(): Promise<SaveEntry[]>;
  read(id: string): Promise<{ text: string; parsed: ParseResult }>;
  /** Stores a new save under its name's slug (the next free suffix on a clash); returns its id. */
  create(text: string): Promise<string>;
  /** Replaces a save; under a new name it moves to that name's slug. Returns its id now. */
  overwrite(id: string, text: string): Promise<string>;
  /** Renames a save, moving it to the new name's slug. Returns its id now. */
  rename(id: string, name: string): Promise<string>;
  remove(id: string): Promise<void>;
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

/** This tab's lock when the browser has no Web Locks: one write at a time, in order. */
function tabLocks(): SaveLocks {
  let last: Promise<unknown> = Promise.resolve();
  return {
    request(_name, run) {
      const next = last.then(run, run);
      last = next.catch(() => {});
      return next;
    },
  };
}

function browserLocks(): SaveLocks | undefined {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks) return undefined;
  return {
    // The lock is held until `run`'s promise settles; the request resolves with its result.
    request: <T>(name: string, run: () => Promise<T>) => locks.request(name, run) as Promise<T>,
  };
}

export function createSaveStore(opts: {
  root: Promise<FileSystemDirectoryHandle> | null;
  runningFingerprint: string;
  channel?: BroadcastChannelLike;
  /** Shared by every tab (`navigator.locks` by default), so two tabs never pick one file. */
  locks?: SaveLocks;
}): SaveStore {
  const { root, runningFingerprint, channel } = opts;
  const locks = opts.locks ?? browserLocks() ?? tabLocks();
  /** Runs `run` holding the saves lock: no other tab or call picks a file or writes meanwhile. */
  const locked = <T>(run: () => Promise<T>): Promise<T> => locks.request(LOCK, run);
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((fn) => fn());

  const onMessage = (ev: MessageEvent<SessionMessage>) => {
    if (ev.data?.type === 'savesChanged') notify();
  };
  let subscribed = false;

  const dir = async (): Promise<FileSystemDirectoryHandle> => {
    if (!root) throw new Error('Saved worlds are not available in this browser.');
    return (await root).getDirectoryHandle(DIR, { create: true });
  };
  const noSuchSave = () => new Error('No such save');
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
   * Writes `text` as the save `id` (which must exist), at its name's slug: in place, or moved to
   * the slug's first free place, the new file written before the old one is removed.
   */
  const writeAt = async (d: FileSystemDirectoryHandle, id: string, text: string): Promise<string> => {
    await open(d, id);
    const target = freeSaveId(worldSlug(nameIn(text)), await ids(d), id);
    await write(d, target, text, target !== id);
    if (target !== id) await d.removeEntry(fileName(id));
    changed();
    return target;
  };

  const renameIn = async (d: FileSystemDirectoryHandle, id: string, name: string): Promise<string> => {
    const parsed = parseSave(await readText(d, id), runningFingerprint);
    if (!parsed.ok) throw new Error(parsed.message);
    const { save } = parsed;
    // parseSave migrated the settings to the current shape; the file now says so.
    const generator = { ...save.generator, settingsVersion: WORLD_SETTINGS_VERSION };
    return writeAt(d, id, serializeSave({ ...save, name, generator }));
  };

  const removeIn = async (d: FileSystemDirectoryHandle, id: string): Promise<void> => {
    const name = fileName(id);
    try {
      await d.removeEntry(name);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') throw noSuchSave();
      throw e;
    }
    changed();
  };

  return {
    available: root !== null,

    async list() {
      const d = await dir();
      const entries: SaveEntry[] = [];
      for await (const [name, handle] of (d as IterableDirectory).entries()) {
        if (handle.kind !== 'file' || !name.endsWith(SUFFIX)) continue;
        const id = name.slice(0, -SUFFIX.length);
        try {
          const parsed = parseSave(await readText(d, id), runningFingerprint);
          if (!parsed.ok) continue;
          entries.push({
            id,
            name: parsed.save.name,
            savedAt: parsed.save.savedAt,
            differentGenerator: parsed.differentGenerator,
          });
        } catch {
          // unreadable file: skipped
        }
      }
      return entries.sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
    },

    async read(id) {
      const text = await readText(await dir(), id);
      return { text, parsed: parseSave(text, runningFingerprint) };
    },

    async create(text) {
      const d = await dir();
      const slug = worldSlug(nameIn(text));
      return locked(async () => {
        const id = freeSaveId(slug, await ids(d));
        await write(d, id, text, true);
        changed();
        return id;
      });
    },

    async overwrite(id, text) {
      const d = await dir();
      return locked(() => writeAt(d, id, text));
    },

    async rename(id, name) {
      const d = await dir();
      return locked(() => renameIn(d, id, name));
    },

    async remove(id) {
      const d = await dir();
      return locked(() => removeIn(d, id));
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
