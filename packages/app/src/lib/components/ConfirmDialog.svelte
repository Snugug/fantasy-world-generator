<script lang="ts" module>
  export interface ConfirmOptions {
    title: string;
    confirmLabel: string;
    cancelLabel?: string;
    danger?: boolean;
    confirmTestId?: string;
  }
</script>

<script lang="ts">

  let dialogEl: HTMLDialogElement | undefined = $state();
  let opts = $state<ConfirmOptions>({
    title: '',
    confirmLabel: 'Confirm',
    cancelLabel: 'Cancel',
    danger: false,
  });

  let resolver: ((ok: boolean) => void) | null = null;

  /**
   * Opens a modal confirmation dialog centered in the viewport (away from the invoking control)
   * and resolves `true` only when the user explicitly activates the confirm button.
   */
  export function ask(next: ConfirmOptions): Promise<boolean> {
    if (!dialogEl) return Promise.resolve(false);
    if (resolver) {
      resolver(false);
      resolver = null;
    }
    opts = {
      cancelLabel: 'Cancel',
      danger: false,
      ...next,
    };
    return new Promise<boolean>((resolve) => {
      resolver = resolve;
      dialogEl!.returnValue = '';
      if (!dialogEl!.open) dialogEl!.showModal();
    });
  }

  function onClose(): void {
    if (!dialogEl) return;
    const confirmed = dialogEl.returnValue === 'confirm';
    dialogEl.returnValue = '';
    const done = resolver;
    resolver = null;
    done?.(confirmed);
  }
</script>

<dialog
  bind:this={dialogEl}
  class="confirm-dialog studio-panel"
  data-testid="confirm-dialog"
  aria-labelledby="confirm-dialog-title"
  onclose={onClose}
>
  <h2 id="confirm-dialog-title" class="confirm-title">{opts.title}</h2>
  <form method="dialog" class="confirm-actions">
    <!-- Safe action receives initial focus in destructive confirmations. -->
    <!-- svelte-ignore a11y_autofocus -->
    <button
      type="submit"
      value="cancel"
      class="dialog-btn cancel-btn"
      data-testid="cancel-confirm"
      autofocus
    >
      {opts.cancelLabel ?? 'Cancel'}
    </button>
    <button
      type="submit"
      value="confirm"
      class="dialog-btn confirm-btn"
      class:danger={opts.danger}
      data-testid={opts.confirmTestId ?? 'confirm-action'}
    >
      {opts.confirmLabel}
    </button>
  </form>
</dialog>

<style>
  .confirm-dialog {
    width: min(20rem, calc(100% - 2rem));
    margin: auto;
    padding: 1rem;
    color: var(--text-primary);
    font-size: 0.75rem;
  }

  .confirm-dialog[open] {
    display: grid;
    gap: 1rem;
  }

  .confirm-dialog:modal {
    overscroll-behavior: contain;
  }

  .confirm-dialog::backdrop {
    background: rgba(12, 16, 22, 0.45);
    overflow: hidden;
    overscroll-behavior: contain;
  }

  .confirm-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    line-height: 1.3;
    color: var(--text-primary);
  }

  .confirm-actions {
    margin: 0;
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  .dialog-btn {
    height: 2rem;
    min-width: 4.5rem;
    padding: 0 0.75rem;
    border-radius: 4px;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  .cancel-btn {
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
  }

  .confirm-btn {
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
    border: 1px solid var(--accent-brass-strong);
  }

  .confirm-btn.danger {
    background: var(--danger-bg);
    color: var(--danger-text);
    border: 1px solid var(--danger-border);
  }

  @media (hover: hover) {
    .cancel-btn:hover {
      background: var(--panel-elevated);
      border-color: var(--accent-brass);
    }

    .confirm-btn:hover {
      background: var(--accent-brass-strong);
    }

    .confirm-btn.danger:hover {
      background: rgba(196, 92, 92, 0.34);
      border-color: var(--danger-text);
    }
  }

  .dialog-btn:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
  }
</style>
