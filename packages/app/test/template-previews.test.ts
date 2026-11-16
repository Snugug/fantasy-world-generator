import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearTemplatePreviewCache,
  loadTemplatePreviews,
  type PreviewLoaderDeps,
} from '../src/lib/template-previews';

function fakeDeps() {
  const tasks: Array<() => void> = [];
  const rendered: string[] = [];
  let loads = 0;
  const deps: PreviewLoaderDeps = {
    loadRenderer: async () => {
      loads++;
      return (id, w, h, seed) => {
        rendered.push(id);
        return `data:${id}:${w}x${h}:${seed}`;
      };
    },
    scheduleIdle: (task) => {
      tasks.push(task);
      return () => {
        const i = tasks.indexOf(task);
        if (i >= 0) tasks.splice(i, 1);
      };
    },
  };
  /** Runs the next idle task and lets the renderer promise settle. */
  const runIdle = async () => {
    tasks.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { deps, tasks, rendered, runIdle, loads: () => loads };
}

describe('loadTemplatePreviews', () => {
  beforeEach(() => clearTemplatePreviewCache());

  it('renders nothing until the main thread is idle', () => {
    const f = fakeDeps();
    const ready: string[] = [];
    loadTemplatePreviews(['continents', 'pangea'], (id) => ready.push(id), f.deps);
    expect(f.loads()).toBe(0);
    expect(f.rendered).toEqual([]);
    expect(ready).toEqual([]);
    expect(f.tasks).toHaveLength(1);
  });

  it('renders one preview per idle callback, in the order given, at 96x54 seed 2026', async () => {
    const f = fakeDeps();
    const ready: Array<[string, string]> = [];
    loadTemplatePreviews(['pangea', 'continents', 'atoll'], (id, url) => ready.push([id, url]), f.deps);
    await f.runIdle();
    expect(f.rendered).toEqual(['pangea']);
    await f.runIdle();
    await f.runIdle();
    expect(f.rendered).toEqual(['pangea', 'continents', 'atoll']);
    expect(ready).toEqual([
      ['pangea', 'data:pangea:96x54:2026'],
      ['continents', 'data:continents:96x54:2026'],
      ['atoll', 'data:atoll:96x54:2026'],
    ]);
    expect(f.tasks).toHaveLength(0);
  });

  it('reports cached previews at once and never renders a template twice', async () => {
    const first = fakeDeps();
    loadTemplatePreviews(['pangea'], () => {}, first.deps);
    await first.runIdle();

    const second = fakeDeps();
    const ready: string[] = [];
    loadTemplatePreviews(['pangea', 'pangea', 'atoll'], (id) => ready.push(id), second.deps);
    expect(ready).toEqual(['pangea']);
    await second.runIdle();
    expect(second.rendered).toEqual(['atoll']);
    expect(ready).toEqual(['pangea', 'atoll']);
  });

  it('skips a preview whose render throws, warns once, and renders the rest', async () => {
    const tasks: Array<() => void> = [];
    const ready: string[] = [];
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args);
    try {
      loadTemplatePreviews(['pangea', 'atoll', 'volcano'], (id) => ready.push(id), {
        loadRenderer: async () => (id) => {
          if (id !== 'volcano') throw new Error(`boom ${id}`);
          return `data:${id}`;
        },
        scheduleIdle: (task) => {
          tasks.push(task);
          return () => {};
        },
      });
      for (let i = 0; i < 5 && tasks.length > 0; i++) {
        tasks.shift()!();
        await Promise.resolve();
        await Promise.resolve();
      }
    } finally {
      console.warn = warn;
    }
    expect(ready).toEqual(['volcano']);
    expect(warnings).toHaveLength(1);
  });

  it('stops rendering once cancelled', async () => {
    const f = fakeDeps();
    const stop = loadTemplatePreviews(['pangea', 'atoll', 'volcano'], () => {}, f.deps);
    await f.runIdle();
    stop();
    expect(f.tasks).toHaveLength(0);
    expect(f.rendered).toEqual(['pangea']);
  });
});
