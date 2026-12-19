// Low-level OPFS directory and save-file operations used by opfs-store.
import { WORLD_SETTINGS_VERSION } from '../persistence/slices/world-settings';
import {
  freeSaveId,
  parseSave,
  saveIdentity,
  serializeSave,
  UUID_PATTERN,
  withSaveIdentity,
  worldSlug,
} from './format';
import type { SaveEntry, SaveRef } from './opfs-store';

// lib.dom omits the async-iterable members of FileSystemDirectoryHandle.
type IterableDirectory = FileSystemDirectoryHandle & {
  entries(): AsyncIterable<[string, FileSystemHandle]>;
};

export const SAVES_DIR = 'saves';
const SUFFIX = '.fantasymap.json';
// A save's id is its file name stem: its name's slug (`elan-vital`, `elan-vital-2`), or the uuid
// saves were stored under before they were named by slug.
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface SaveOpsContext {
  runningFingerprint: string;
  noSuchSave: () => Error;
  onChanged: () => void;
}

export function saveFileNameForId(id: string, noSuchSave: () => Error): string {
  if (!ID_PATTERN.test(id)) throw noSuchSave();
  return `${id}${SUFFIX}`;
}

// Existing files only: a missing file (or invalid id) is "No such save", never created.
export async function openSaveFile(
  d: FileSystemDirectoryHandle,
  id: string,
  noSuchSave: () => Error,
  create = false,
): Promise<FileSystemFileHandle> {
  const name = saveFileNameForId(id, noSuchSave);
  try {
    return await d.getFileHandle(name, { create });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotFoundError') throw noSuchSave();
    throw e;
  }
}

export async function readSaveText(
  d: FileSystemDirectoryHandle,
  id: string,
  noSuchSave: () => Error,
): Promise<string> {
  return (await (await openSaveFile(d, id, noSuchSave)).getFile()).text();
}

export async function writeSaveFile(
  d: FileSystemDirectoryHandle,
  id: string,
  text: string,
  noSuchSave: () => Error,
  create = false,
): Promise<void> {
  const w = await (await openSaveFile(d, id, noSuchSave, create)).createWritable();
  await w.write(text);
  await w.close();
}

/** The ids of every save file in `d`. */
export async function listSaveIds(d: FileSystemDirectoryHandle): Promise<Set<string>> {
  const found = new Set<string>();
  for await (const [name, handle] of (d as IterableDirectory).entries()) {
    if (handle.kind === 'file' && name.endsWith(SUFFIX)) found.add(name.slice(0, -SUFFIX.length));
  }
  return found;
}

/** The save's name, from its text; a text that is not a save is refused. */
export function extractSaveName(text: string, runningFingerprint: string): string {
  const parsed = parseSave(text, runningFingerprint);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.save.name;
}

/**
 * The identity of the save stored at `id` as `text`: its `uuid` field, else (a save stored
 * before saves had one, under a uuid) its uuid file name, else null.
 */
export function identityOfSave(id: string, text: string): string | null {
  return saveIdentity(text) ?? (UUID_PATTERN.test(id) ? id : null);
}

/** The text of the save `ref`; refuses when its file is gone or holds another save. */
async function readSaveRef(
  d: FileSystemDirectoryHandle,
  ref: SaveRef,
  noSuchSave: () => Error,
): Promise<string> {
  const text = await readSaveText(d, ref.id, noSuchSave);
  if (identityOfSave(ref.id, text) !== ref.uuid) throw noSuchSave();
  return text;
}

/**
 * Writes `text` as the save `ref` (which must be at `ref.id`), keeping its identity (a save
 * without one gets one now), at its name's slug: in place, or moved to the slug's first free
 * place, the new file written before the old one is removed.
 */
export async function writeSaveAt(
  d: FileSystemDirectoryHandle,
  ref: SaveRef,
  text: string,
  ctx: SaveOpsContext,
): Promise<SaveRef> {
  await readSaveRef(d, ref, ctx.noSuchSave);
  const uuid = ref.uuid ?? crypto.randomUUID();
  const target = freeSaveId(
    worldSlug(extractSaveName(text, ctx.runningFingerprint)),
    await listSaveIds(d),
    ref.id,
  );
  await writeSaveFile(d, target, withSaveIdentity(text, uuid), ctx.noSuchSave, target !== ref.id);
  if (target !== ref.id) await d.removeEntry(saveFileNameForId(ref.id, ctx.noSuchSave));
  ctx.onChanged();
  return { id: target, uuid };
}

export async function renameSaveIn(
  d: FileSystemDirectoryHandle,
  ref: SaveRef,
  name: string,
  ctx: SaveOpsContext,
): Promise<SaveRef> {
  const parsed = parseSave(await readSaveRef(d, ref, ctx.noSuchSave), ctx.runningFingerprint);
  if (!parsed.ok) throw new Error(parsed.message);
  const { save } = parsed;
  // parseSave migrated the settings to the current shape; the file now says so.
  const generator = { ...save.generator, settingsVersion: WORLD_SETTINGS_VERSION };
  return writeSaveAt(d, ref, serializeSave({ ...save, name, generator }), ctx);
}

export async function removeSaveIn(
  d: FileSystemDirectoryHandle,
  ref: SaveRef,
  ctx: SaveOpsContext,
): Promise<void> {
  await readSaveRef(d, ref, ctx.noSuchSave);
  try {
    await d.removeEntry(saveFileNameForId(ref.id, ctx.noSuchSave));
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotFoundError') throw ctx.noSuchSave();
    throw e;
  }
  ctx.onChanged();
}

/** Every save in `d` that can be read as a save, newest first. */
export async function listSavesIn(
  d: FileSystemDirectoryHandle,
  ctx: SaveOpsContext,
): Promise<SaveEntry[]> {
  const entries: SaveEntry[] = [];
  for await (const [name, handle] of (d as IterableDirectory).entries()) {
    if (handle.kind !== 'file' || !name.endsWith(SUFFIX)) continue;
    const id = name.slice(0, -SUFFIX.length);
    try {
      const text = await readSaveText(d, id, ctx.noSuchSave);
      const parsed = parseSave(text, ctx.runningFingerprint);
      if (!parsed.ok) continue;
      entries.push({
        id,
        uuid: identityOfSave(id, text),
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
}
