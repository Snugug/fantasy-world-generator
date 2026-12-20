import type {
  BroadcastChannelLike,
  SessionMessage,
} from '../persistence/session-channel';
import {
  freeSaveId,
  parseSave,
  withSaveIdentity,
  worldSlug,
  type ParseResult,
} from './format';
import {
  extractSaveName,
  identityOfSave,
  listSaveIds,
  listSavesIn,
  readSaveText,
  removeSaveIn,
  renameSaveIn,
  SAVES_DIR,
  writeSaveAt,
  writeSaveFile,
  type SaveOpsContext,
} from './opfs-file-ops';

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

function createChangeNotifier(channel?: BroadcastChannelLike) {
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((fn) => fn());
  const onMessage = (ev: MessageEvent<SessionMessage>) => {
    if (ev.data?.type === 'savesChanged') notify();
  };
  let subscribed = false;

  return {
    emit() {
      notify();
      channel?.postMessage({ type: 'savesChanged' });
    },
    onChange(fn: () => void): () => void {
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
  const notifier = createChangeNotifier(channel);
  const unavailable = () => new Error('Saved worlds are not available in this browser.');
  const dir = async (): Promise<FileSystemDirectoryHandle> => {
    if (!root || !locks) throw unavailable();
    return (await root).getDirectoryHandle(SAVES_DIR, { create: true });
  };
  /** Runs `run` holding the saves lock: no other tab or call picks a file or writes meanwhile. */
  const locked = <T>(run: () => Promise<T>): Promise<T> =>
    locks ? locks.request(LOCK, run) : Promise.reject(unavailable());
  const opsCtx: SaveOpsContext = {
    runningFingerprint,
    noSuchSave: () => new NoSuchSaveError(),
    onChanged: notifier.emit,
  };

  return {
    available: root !== null && locks !== undefined,
    // Reads hold the lock too: a file read while another call (or tab) writes it can fail
    // mid-write, and a save skipped as unreadable would look deleted.
    async list() {
      const d = await dir();
      return locked(() => listSavesIn(d, opsCtx));
    },
    async read(id) {
      const d = await dir();
      return locked(async () => {
        const text = await readSaveText(d, id, opsCtx.noSuchSave);
        return {
          text,
          parsed: parseSave(text, runningFingerprint),
          uuid: identityOfSave(id, text),
        };
      });
    },
    async create(text) {
      const d = await dir();
      const slug = worldSlug(extractSaveName(text, runningFingerprint));
      const uuid = crypto.randomUUID();
      const stored = withSaveIdentity(text, uuid);
      return locked(async () => {
        const id = freeSaveId(slug, await listSaveIds(d));
        await writeSaveFile(d, id, stored, opsCtx.noSuchSave, true);
        notifier.emit();
        return { id, uuid };
      });
    },
    async overwrite(ref, text) {
      const d = await dir();
      return locked(() => writeSaveAt(d, ref, text, opsCtx));
    },
    async rename(ref, name) {
      const d = await dir();
      return locked(() => renameSaveIn(d, ref, name, opsCtx));
    },
    async remove(ref) {
      const d = await dir();
      return locked(() => removeSaveIn(d, ref, opsCtx));
    },
    onChange: notifier.onChange,
  };
}
