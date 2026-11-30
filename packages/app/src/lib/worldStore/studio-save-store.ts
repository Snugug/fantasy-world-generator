// `studioSaveStore`, `MapViewReturnEntry`, `VERSION_NOTICE`, `NO_WORLD_TO_SAVE`, `SAVES_UNAVAILABLE`, `WAIT_TO_SAVE` and what goes with them.
import { SESSION_CHANNEL_NAME } from '../persistence/session-channel.js';
import { generatorFingerprint } from '../saves/generator-version.js';
import { browserHasSaves, createSaveStore, type SaveStore } from '../saves/opfs-store.js';
import { deferredSaveStore } from '../saves/studio-saves.js';

/** Shown when a loaded save was made by a different generator than the one running. */
export const VERSION_NOTICE = 'Older generator used, world may differ';

/** Shown while no world has been built yet: there is nothing to save. */
export const NO_WORLD_TO_SAVE = 'There is no world to save yet.';

export const SAVES_UNAVAILABLE = "Saving isn't available in this browser";

export const WAIT_TO_SAVE = 'Wait for the world to finish before saving it.';

/** Shown on Save and + while a save is being written, so one press makes one save. */
export const SAVING = 'Saving…';

/** Saving needs the world's name (the Atlas title asks for it first). */
export const NAME_TO_SAVE = 'Name the world to save it.';

/**
 * The studio's save store: OPFS when the browser has it and Web Locks (without them two tabs
 * could write one file, so saving is unavailable), told of other tabs' changes over the session
 * channel. Its calls wait for the generator fingerprint, which saves are checked against. A
 * refused OPFS (e.g. a private window) makes it unavailable and calls `onUnavailable`.
 */
export function studioSaveStore(onUnavailable: () => void): SaveStore {
  const root = browserHasSaves() ? navigator.storage.getDirectory() : null;
  const channel =
    typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(SESSION_CHANNEL_NAME)
      : undefined;
  return deferredSaveStore(
    root,
    generatorFingerprint().then((runningFingerprint) =>
      createSaveStore({ root, runningFingerprint, channel }),
    ),
    onUnavailable,
  );
}

export type InspectedTerritory = { kind: 'realm' | 'province' | 'municipality'; id: number };

export interface MapViewReturnEntry {
  lon: number;
  lat: number;
  zoom: number;
  featureId: string | null;
  label: string;
  kind: 'world' | 'realm' | 'city';
}
