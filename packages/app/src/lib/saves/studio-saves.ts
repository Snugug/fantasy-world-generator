/**
 * The studio's save decisions, kept pure (no OPFS, no worker, no Svelte) so they are tested
 * directly: whether the world shown differs from its save, the settings a loaded save is shown
 * with, and a save store usable before the generator fingerprint is known.
 */
import { builtSettingsOf, recipeCacheKey } from '../persistence/recipe';
import type { WorldRecipe } from '../persistence/slices/world-recipe';
import type { WorldSettings } from '../persistence/slices/world-settings';
import { WORLD_NAME_MAX, type WorldName } from '../persistence/slices/world-name';
import type { WorldCurrentSave } from '../persistence/slices/world-current-save';
import type { SaveEntry, SaveStore } from './opfs-store';

/**
 * True unless the world shown is exactly the one its save describes: the same name, and the same
 * recipe (base and edits in order) built by the same generator. With no save, or no recipe to
 * save, it is unsaved.
 */
export function hasUnsavedChanges(
  current: { recipe: WorldRecipe | null; fingerprint: string; name: string | null },
  saved: { recipe: WorldRecipe; fingerprint: string; name: string } | null,
): boolean {
  if (!saved || !current.recipe) return true;
  return (
    current.name !== saved.name ||
    current.fingerprint !== saved.fingerprint ||
    recipeCacheKey(current.recipe) !== recipeCacheKey(saved.recipe)
  );
}

/**
 * The listed save the world's pointer `link` names, wherever it is now: the save with its
 * identity, so one moved to another file (renamed, in this tab or another) is still found, and a
 * different save that has since taken its file never is. A pointer stored before pointers kept
 * the identity (`uuid` absent) names the save at its file. Undefined when the save is gone.
 */
export function linkedSave(link: NonNullable<WorldCurrentSave>, entries: readonly SaveEntry[]): SaveEntry | undefined {
  if (link.uuid === undefined) return entries.find((e) => e.id === link.id);
  if (link.uuid === null) return entries.find((e) => e.id === link.id && e.uuid === null);
  return entries.find((e) => e.uuid === link.uuid);
}

/** The settings a loaded save's world is built with. */
export function settingsForLoad(recipe: WorldRecipe): WorldSettings {
  const settings = builtSettingsOf(recipe);
  if (!settings) throw new Error('This world file is damaged: its world recipe is invalid.');
  return settings;
}

/**
 * A save store whose calls wait for `store` (made once the generator fingerprint is known), so
 * the studio has one from the start. It is available while there is an OPFS `root` (null when the
 * browser has none); a root the browser refuses (e.g. a private window) makes it unavailable and
 * calls `onUnavailable`.
 */
export function deferredSaveStore(
  root: Promise<unknown> | null,
  store: Promise<SaveStore>,
  onUnavailable?: () => void,
): SaveStore {
  let available = root !== null;
  root?.catch(() => {
    available = false;
    onUnavailable?.();
  });
  return {
    get available() {
      return available;
    },
    list: async () => (await store).list(),
    read: async (id) => (await store).read(id),
    create: async (text) => (await store).create(text),
    overwrite: async (id, text) => (await store).overwrite(id, text),
    rename: async (id, name) => (await store).rename(id, name),
    remove: async (id) => (await store).remove(id),
    onChange(fn) {
      let off: (() => void) | null = null;
      let unsubscribed = false;
      void store.then((s) => {
        if (!unsubscribed) off = s.onChange(fn);
      });
      return () => {
        unsubscribed = true;
        off?.();
      };
    },
  };
}

/**
 * Orders calls that finish out of order. `begin` starts a call and supersedes every earlier one;
 * a call applies its result only while `isLatest` still holds for its token.
 */
export class CallOrder {
  private latest = 0;

  begin(): number {
    return ++this.latest;
  }

  isLatest(token: number): boolean {
    return token === this.latest;
  }
}

/**
 * Whether a save opens with the version notice: it was made by a different generator, or it
 * recorded in-place edits (recipe v7) that were folded into its settings.
 */
export function opensWithVersionNotice(parsed: { differentGenerator: boolean; versionNotice: boolean }): boolean {
  return parsed.differentGenerator || parsed.versionNotice;
}

/**
 * The version notice once a request runs: a new world (a full generate) is no longer the loaded
 * save's, so its notice goes; a Width or Latitude change rebuilds from that save's base by the fixed route, so it still shows that save's world.
 */
export function versionNoticeAfter(notice: string | null, requestType: string): string | null {
  return requestType === 'generate' ? null : notice;
}

/**
 * The world's name once its save is read on start: a session that never stored a name (from
 * before worlds had names) takes its save's name, once; a stored name, even a cleared one, stays.
 */
export function worldNameOnStart(stored: WorldName, saveName: string): WorldName {
  if (stored !== null) return stored;
  const name = saveName.trim().slice(0, WORLD_NAME_MAX).trim();
  return { name: name === '' ? null : name };
}

/** Hands `text` to the browser as a file download named `fileName`, byte for byte. */
export function downloadText(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  // Revoked after the click has been handled, so the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
