import type {
  BroadcastChannelLike,
  SessionMessage,
} from '../persistence/session-channel';
import { WORLD_SETTINGS_VERSION } from '../persistence/slices/world-settings';
import { parseSave, serializeSave, type ParseResult } from './format';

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
  create(text: string): Promise<string>;
  overwrite(id: string, text: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  remove(id: string): Promise<void>;
  onChange(fn: () => void): () => void;
}

// lib.dom omits the async-iterable members of FileSystemDirectoryHandle.
type IterableDirectory = FileSystemDirectoryHandle & {
  entries(): AsyncIterable<[string, FileSystemHandle]>;
};

const DIR = 'saves';
const SUFFIX = '.fantasymap.json';
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createSaveStore(opts: {
  root: Promise<FileSystemDirectoryHandle> | null;
  runningFingerprint: string;
  channel?: BroadcastChannelLike;
}): SaveStore {
  const { root, runningFingerprint, channel } = opts;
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
      const id = crypto.randomUUID();
      await write(d, id, text, true);
      changed();
      return id;
    },

    async overwrite(id, text) {
      await write(await dir(), id, text);
      changed();
    },

    async rename(id, name) {
      const d = await dir();
      const parsed = parseSave(await readText(d, id), runningFingerprint);
      if (!parsed.ok) throw new Error(parsed.message);
      const { save } = parsed;
      // parseSave migrated the settings to the current shape; the file now says so.
      const generator = { ...save.generator, settingsVersion: WORLD_SETTINGS_VERSION };
      await write(d, id, serializeSave({ ...save, name, generator }));
      changed();
    },

    async remove(id) {
      const d = await dir();
      const name = fileName(id);
      try {
        await d.removeEntry(name);
      } catch (e) {
        if (e instanceof DOMException && e.name === 'NotFoundError') throw noSuchSave();
        throw e;
      }
      changed();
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
