import { mount } from 'svelte';
import App from './App.svelte';
import { registry } from './lib/persistence/registry';
import { bootSession, domBootView } from './lib/persistence/boot';
import './lib/persistence/slices/index';
import { markLoad } from './lib/perf-marks';

async function boot(): Promise<void> {
  markLoad('boot');
  const root = document.getElementById('app')!;
  await bootSession({
    registry,
    view: domBootView(root),
    onReady: () => {
      root.replaceChildren();
      markLoad('hydrated');
      mount(App, { target: root });
      markLoad('mounted');
    },
  });
}

const flush = () => void registry.flushAll();
window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flush();
});

void boot();
