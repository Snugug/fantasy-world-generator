import { defineSlice, type SliceDefinition } from '../registry';

/** The longest world name the Atlas title takes. */
export const WORLD_NAME_MAX = 120;

/**
 * The world's name, shown as the Atlas title: `{ name }`, where `name` is null while the world is
 * unnamed. The slice itself is null only while the session has never stored a name (a session
 * from before worlds had names), so a name cleared on purpose is told apart from one never set.
 */
export type WorldName = { name: string | null } | null;

const isName = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() === v && v !== '' && v.length <= WORLD_NAME_MAX;

export const worldNameSliceDef: SliceDefinition<WorldName> = {
  key: 'world.name',
  version: 1,
  defaults: () => null,
  validate: (v): v is WorldName =>
    v === null ||
    (typeof v === 'object' &&
      'name' in v &&
      ((v as { name: unknown }).name === null || isName((v as { name: unknown }).name))),
};

export const worldNameSlice = defineSlice(worldNameSliceDef);
