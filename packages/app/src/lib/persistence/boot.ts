import type { SliceRegistry } from './registry';

export type BootStatus =
  | { kind: 'waiting' }
  | { kind: 'slow' }
  | { kind: 'failed'; message: string }
  | { kind: 'done' };

export interface BootView {
  show(status: BootStatus, actions: { startNew(): void; retry(): void }): void;
}

const DEFAULT_SLOW_MS = 3000;

const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err ?? 'unknown error');

/**
 * Wait for the saved session before mounting. Defaults are only ever shown once the user has
 * been told: after a slow read they may choose a new world, after a failed read they must.
 * Calls `onReady` exactly once.
 */
export function bootSession(opts: {
  registry: Pick<SliceRegistry, 'hydrate' | 'abandonHydrate' | 'setWritable'>;
  view: BootView;
  slowMs?: number;
  onReady: () => void;
}): Promise<void> {
  const { registry, view, onReady } = opts;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const finish = () => {
    if (finished) return;
    finished = true;
    if (timer !== null) clearTimeout(timer);
    view.show({ kind: 'done' }, actions);
    onReady();
  };
  const actions = {
    startNew() {
      registry.abandonHydrate();
      registry.setWritable(true);
      finish();
    },
    retry() {
      location.reload();
    },
  };

  view.show({ kind: 'waiting' }, actions);
  timer = setTimeout(() => {
    if (!finished) view.show({ kind: 'slow' }, actions);
  }, opts.slowMs ?? DEFAULT_SLOW_MS);

  return registry.hydrate().then(
    (outcome) => {
      if (finished) return;
      if (timer !== null) clearTimeout(timer);
      if (outcome.ok) finish();
      else view.show({ kind: 'failed', message: errorMessage(outcome.error) }, actions);
    },
    (err) => {
      if (finished) return;
      if (timer !== null) clearTimeout(timer);
      view.show({ kind: 'failed', message: errorMessage(err) }, actions);
    },
  );
}

export function domBootView(root: HTMLElement): BootView {
  return {
    show(status, actions) {
      root.replaceChildren();
      if (status.kind === 'done') return;
      const box = document.createElement('div');
      box.id = 'boot-status';
      box.setAttribute('role', 'status');
      const line = (text: string) => {
        const p = document.createElement('p');
        p.textContent = text;
        box.append(p);
      };
      const button = (label: string, onClick: () => void, note?: string) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', onClick);
        box.append(b);
        if (note) {
          const small = document.createElement('small');
          small.textContent = note;
          box.append(small);
        }
      };
      if (status.kind === 'waiting') {
        line('Opening your saved session…');
      } else if (status.kind === 'slow') {
        line('Opening your saved session…');
        line('This is taking longer than usual.');
        button('Start a new world', actions.startNew, 'Replaces your saved session');
      } else {
        line(`Your saved session could not be opened: ${status.message}`);
        button('Try again', actions.retry);
        button('Start a new world', actions.startNew, 'Replaces your saved session');
      }
      root.append(box);
    },
  };
}
