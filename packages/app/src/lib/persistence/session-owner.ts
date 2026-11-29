import type { SliceRegistry } from './registry';
import type { BroadcastChannelLike, SessionMessage } from './session-channel';

export interface SessionOwner {
  /**
   * Claim now unless the tab is hidden. A background tab must not steal ownership, so it turns
   * writes off and stays read-only until it claims (on focus or when first shown).
   */
  start(): void;
  claim(): void;
  dispose(): void;
  readonly owner: boolean;
}

/**
 * The tab used last owns the session. Claiming (on a visible start, focus, or becoming visible) enables
 * writes, tells the other tabs, and writes this tab's whole state; hearing another tab's claim
 * turns writes off.
 */
export function createSessionOwner(opts: {
  registry: Pick<SliceRegistry, 'setWritable' | 'writeAll'>;
  channel: BroadcastChannelLike;
  tabId: string;
  doc: {
    visibilityState: string;
    addEventListener(t: string, f: () => void): void;
    removeEventListener?(t: string, f: () => void): void;
  };
  win: {
    addEventListener(t: string, f: () => void): void;
    removeEventListener?(t: string, f: () => void): void;
  };
}): SessionOwner {
  const { registry, channel, tabId, doc, win } = opts;
  let owner = false;
  let disposed = false;

  const claim = () => {
    if (disposed || owner) return;
    owner = true;
    registry.setWritable(true);
    channel.postMessage({ type: 'claim', tabId });
    void registry.writeAll();
  };
  const onMessage = (ev: MessageEvent<SessionMessage>) => {
    const m = ev.data;
    if (disposed || m?.type !== 'claim' || m.tabId === tabId) return;
    owner = false;
    registry.setWritable(false);
  };
  const onVisibilityChange = () => {
    if (doc.visibilityState === 'visible') claim();
  };

  channel.addEventListener('message', onMessage);
  win.addEventListener('focus', claim);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  return {
    start() {
      if (doc.visibilityState === 'visible') claim();
      else if (!owner) registry.setWritable(false);
    },
    claim,
    dispose() {
      disposed = true;
      channel.removeEventListener('message', onMessage);
      win.removeEventListener?.('focus', claim);
      doc.removeEventListener?.('visibilitychange', onVisibilityChange);
    },
    get owner() {
      return owner;
    },
  };
}
