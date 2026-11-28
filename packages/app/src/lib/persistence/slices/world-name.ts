import { defineSlice, type SliceDefinition } from '../registry';

/** The longest world name the Atlas title takes. */
export const WORLD_NAME_MAX = 120;

/** The world's name, shown as the Atlas title; null until the world is named. */
export type WorldName = string | null;

export const worldNameSliceDef: SliceDefinition<WorldName> = {
  key: 'world.name',
  version: 1,
  defaults: () => null,
  validate: (v): v is WorldName =>
    v === null ||
    (typeof v === 'string' && v.trim() === v && v !== '' && v.length <= WORLD_NAME_MAX),
};

export const worldNameSlice = defineSlice(worldNameSliceDef);
