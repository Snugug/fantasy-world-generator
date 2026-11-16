export type { PersistenceBackend, StoredRecord } from './backend';
export { MemoryBackend } from './backend';
export { IdbBackend, createDefaultBackend } from './idb-backend';
export { SliceRegistry, registry, defineSlice } from './registry';
export type { SliceDefinition, PersistedSlice } from './registry';
