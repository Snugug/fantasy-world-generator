export type SessionMessage = { type: 'claim'; tabId: string } | { type: 'savesChanged' };

export const SESSION_CHANNEL_NAME = 'fantasy-maps-session';

export interface BroadcastChannelLike {
  postMessage(m: SessionMessage): void;
  addEventListener(type: 'message', fn: (ev: MessageEvent<SessionMessage>) => void): void;
  removeEventListener(type: 'message', fn: (ev: MessageEvent<SessionMessage>) => void): void;
  close(): void;
}
