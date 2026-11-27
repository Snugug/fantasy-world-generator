import { defineSlice } from '../registry';

export type WorldCurrentSave = { id: string } | null;

export const worldCurrentSaveSlice = defineSlice<WorldCurrentSave>({
  key: 'world.currentSave',
  version: 1,
  defaults: () => null,
  validate: (v): v is WorldCurrentSave =>
    v === null ||
    (typeof v === 'object' && v !== null && typeof (v as { id?: unknown }).id === 'string'),
});
