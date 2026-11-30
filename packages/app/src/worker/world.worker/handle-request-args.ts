import type { WorkerRequest } from '../protocol.js';

/** The arguments of `handleRequest`, as its parts take them. */
export interface HandleRequestArgs {
  msg: WorkerRequest;
}
