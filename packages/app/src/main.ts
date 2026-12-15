import './studio-controls.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { registry } from './lib/persistence/registry';
import { bootSession, domBootView } from './lib/persistence/boot';
import './lib/persistence/slices/index';
import { createSessionOwner, createSessionTabId } from './lib/persistence/session-owner';
import { SESSION_CHANNEL_NAME } from './lib/persistence/session-channel';
import { markLoad } from './lib/perf-marks';
import { preloadWorldWorker } from './lib/world-worker-preload';

// The tab used last owns the session; tabs that never claim (or lost it) write nothing, and a
// tab opened in the background stays read-only until it is shown or focused.
function claimSession(): void {
  if (typeof BroadcastChannel === 'undefined') return;
  createSessionOwner({
    registry,
    channel: new BroadcastChannel(SESSION_CHANNEL_NAME),
    tabId: createSessionTabId(),
    doc: document,
    win: window,
  }).start();
}

async function boot(): Promise<void> {
  markLoad('boot');
  preloadWorldWorker();
  const root = document.getElementById('app')!;
  await bootSession({
    registry,
    view: domBootView(root),
    onReady: () => {
      root.replaceChildren();
      markLoad('hydrated');
      mount(App, { target: root });
      markLoad('mounted');
      claimSession();
    },
  });
}

const flush = () => void registry.flushAll();
window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flush();
});

void boot();
