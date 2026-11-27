import 'svelte/elements';

// Attributes the app uses that Svelte's element typings do not know yet: `aria-description`
// (ARIA 1.3) and the HTML-in-Canvas `drawable` / `content` attributes.
declare module 'svelte/elements' {
  interface HTMLAttributes<T extends EventTarget> {
    'aria-description'?: string | null | undefined;
    drawable?: string | null | undefined;
  }
  interface HTMLCanvasAttributes {
    content?: string | null | undefined;
  }
}
