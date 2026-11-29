import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM build script without type declarations
import { collectIconNames, iconNamesInHtml, iconNamesInSource } from '../scripts/icon-names.mjs';

const appDir = fileURLToPath(new URL('..', import.meta.url));

describe('Material Symbols subset', () => {
  it("index.html requests exactly the icons src/ renders (run `node scripts/icon-names.mjs`)", () => {
    const html = readFileSync(`${appDir}/index.html`, 'utf8');
    expect(iconNamesInHtml(html)).toEqual(collectIconNames(`${appDir}/src`));
  });
});

describe('iconNamesInSource', () => {
  const span = (inner: string) => `<span class="material-symbols-outlined x" aria-hidden="true">${inner}</span>`;

  it('reads static names and literals in expressions', () => {
    expect(iconNamesInSource(span('\n  layers\n'))).toEqual(['layers']);
    expect(iconNamesInSource(span("{open ? 'expand_less' : 'expand_more'}"))).toEqual([
      'expand_less',
      'expand_more',
    ]);
  });

  it('resolves `x.icon` through the icon: properties in the file', () => {
    const src = `const a = { icon: 'train', label: 'x' }; const b = { icon: "route" };\n${span('{rt.icon}')}`;
    expect(iconNamesInSource(src)).toEqual(['train', 'route']);
  });

  it('resolves a TABLE[key] lookup through that object literal', () => {
    const src = `const STATUS_ICON = { done: 'check_circle', pending: 'radio_button_unchecked' };\n${span('{STATUS_ICON[s]}')}`;
    expect(iconNamesInSource(src)).toEqual(['check_circle', 'radio_button_unchecked']);
  });

  it('reads CSS pseudo-element Material Symbols content literals', () => {
    const css = `.title-btn::after { content: 'edit'; font-family: 'Material Symbols Outlined'; }`;
    expect(iconNamesInSource(css)).toEqual(['edit']);
  });

  it('fails loudly on an icon expression it cannot resolve', () => {
    expect(() => iconNamesInSource(span('{pickIcon(kind)}'), 'X.svelte')).toThrow(/X\.svelte/);
  });
});
