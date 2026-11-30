import 'svelte/elements';

// Attributes the app uses that Svelte's element typings do not know yet: `aria-description`
// (ARIA 1.3), HTML-in-Canvas `drawable` / `content`, and modern `focusgroup` / invoker commands.
declare module 'svelte/elements' {
  interface HTMLAttributes<T extends EventTarget> {
    'aria-description'?: string | null | undefined;
    drawable?: string | null | undefined;
    focusgroup?: string | null | undefined;
    oncommand?: ((event: Event) => void) | null | undefined;
  }
  interface HTMLButtonAttributes {
    commandfor?: string | null | undefined;
    command?: string | null | undefined;
  }
  interface HTMLCanvasAttributes {
    content?: string | null | undefined;
  }
}
