import { mount } from 'svelte';
import App from './App.svelte';
import { registry } from './lib/persistence/registry';
import './lib/persistence/slices/index';
import { markLoad } from './lib/perf-marks';

async function boot(): Promise<void> {
  markLoad('boot');
  try {
    await registry.hydrate();
  } catch (err) {
    console.warn('[persistence] hydrate failed, continuing with defaults', err);
  }
  markLoad('hydrated');
  mount(App, { target: document.getElementById('app')! });
  markLoad('mounted');
}

const flush = () => void registry.flushAll();
window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flush();
});

void boot();
