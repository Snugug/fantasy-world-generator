import { defineSlice } from '../registry';

/**
 * The save the open world came from: its file (`id`) and identity (`uuid`; null for a save stored
 * before saves had one). A pointer stored before pointers kept the identity has no `uuid` field
 * and takes its save's identity when the save is next listed.
 */
export type WorldCurrentSave = { id: string; uuid?: string | null } | null;

export const worldCurrentSaveSlice = defineSlice<WorldCurrentSave>({
  key: 'world.currentSave',
  version: 1,
  defaults: () => null,
  validate: (v): v is WorldCurrentSave => {
    if (v === null) return true;
    if (typeof v !== 'object') return false;
    const { id, uuid } = v as { id?: unknown; uuid?: unknown };
    return typeof id === 'string' && (uuid === undefined || uuid === null || typeof uuid === 'string');
  },
});
