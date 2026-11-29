import type { HydrateOutcome, SliceRegistry } from './registry';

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

  let read: Promise<HydrateOutcome>;
  try {
    read = registry.hydrate();
  } catch (err) {
    read = Promise.reject(err);
  }
  return read.then(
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
  // One live region for the whole boot: only its content changes, so assistive tech announces
  // each state instead of a fresh node.
  let box: HTMLElement | null = null;
  return {
    show(status, actions) {
      if (status.kind === 'done') {
        box?.remove();
        box = null;
        return;
      }
      if (!box) {
        box = document.createElement('div');
        box.id = 'boot-status';
        box.setAttribute('role', 'status');
        root.append(box);
      }
      box.dataset.state = status.kind;
      const content: HTMLElement[] = [];
      const heading = (text: string) => {
        const h = document.createElement('h2');
        h.textContent = text;
        content.push(h);
      };
      const line = (text: string, role?: string) => {
        const p = document.createElement('p');
        p.textContent = text;
        if (role) p.setAttribute('role', role);
        content.push(p);
      };
      const buttons: HTMLButtonElement[] = [];
      const actionBar = document.createElement('div');
      actionBar.className = 'boot-actions';
      const button = (label: string, onClick: () => void, variant: 'primary' | 'ghost' = 'primary', title?: string) => {
        const b = document.createElement('button');
        b.type = 'button';
        if (variant === 'ghost') b.className = 'ghost-btn';
        b.textContent = label;
        if (title) b.title = title;
        b.addEventListener('click', onClick);
        buttons.push(b);
        actionBar.append(b);
      };
      if (status.kind === 'waiting') {
        heading('Opening session…');
      } else if (status.kind === 'slow') {
        heading('Opening session…');
        line('Taking longer than usual.');
        button('New world', actions.startNew, 'ghost', 'Replaces your saved session');
      } else {
        heading('Session unavailable');
        line(status.message, 'alert');
        button('New world', actions.startNew, 'ghost', 'Replaces your saved session');
        button('Try again', actions.retry, 'primary');
      }
      if (buttons.length > 0) content.push(actionBar);
      box.replaceChildren(...content);
      buttons[buttons.length - 1]?.focus();
    },
  };
}
