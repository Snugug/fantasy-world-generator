#!/usr/bin/env node
// Collects every Material Symbols icon name the app renders, for the Google Fonts
// `icon_names=` subset in index.html. Run `node scripts/icon-names.mjs` to print the
// sorted, comma-separated list. test/icon-names.test.ts fails if index.html's list
// differs from what this finds, so the subset cannot silently drop a glyph.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = /^[a-z0-9_]+$/;
const ICON_ELEMENT =
  /<(\w+)\b[^>]*\bclass="[^"]*\bmaterial-symbols-outlined\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/g;
const CSS_ICON_BLOCK = /\{[^{}]*font-family:\s*['"]Material Symbols Outlined['"][^{}]*\}/g;
const CSS_CONTENT = /\bcontent:\s*['"]([a-z0-9_]+)['"]/;
const QUOTED = /'([^'\\]*)'|"([^"\\]*)"/g;

function literalsIn(code) {
  const out = [];
  for (const m of code.matchAll(QUOTED)) {
    const s = m[1] ?? m[2];
    if (NAME.test(s)) out.push(s);
  }
  return out;
}

/** String values of the object literal assigned to `const <name> = { ... }` in `source`. */
function objectValues(source, name) {
  // `const NAME = {…}`, or a class field `readonly NAME = {…}` where the component's logic is a class.
  const m = source.match(new RegExp(`(?:const|readonly)\\s+${name}\\s*(?::[^=]+)?=\\s*\\{([\\s\\S]*?)\\}`));
  if (!m) return [];
  return [...m[1].matchAll(/:\s*(['"])([a-z0-9_]+)\1/g)].map((v) => v[2]);
}

/** `icon: '<name>'` properties anywhere in `source`. */
function iconProperties(source) {
  return [...source.matchAll(/\bicon:\s*(['"])([a-z0-9_]+)\1/g)].map((v) => v[2]);
}

/**
 * Icon names rendered by one source file; throws on an expression it cannot resolve. `context` is
 * where an expression's values are looked up: the file itself, plus the modules holding its logic
 * when that lives beside it (`<Component>.view.svelte.ts`, `<Component>.view/`).
 */
export function iconNamesInSource(source, file = '<source>', context = source) {
  const names = [];
  for (const [, , raw] of source.matchAll(ICON_ELEMENT)) {
    const content = raw.trim();
    if (NAME.test(content)) {
      names.push(content);
      continue;
    }
    const expr = content.match(/^\{([\s\S]*)\}$/)?.[1]?.trim();
    if (expr === undefined) throw new Error(`${file}: unrecognised icon content "${content}"`);
    const literals = literalsIn(expr);
    let resolved = literals;
    if (literals.length === 0) {
      if (/^[\w$]+(\.[\w$]+)*\.icon$/.test(expr)) resolved = iconProperties(context);
      else {
        const table = expr.match(/^(?:[\w$]+\.)?([A-Z][A-Z0-9_]*)\[[^\]]+\]$/)?.[1];
        if (table) resolved = objectValues(context, table);
      }
    }
    if (resolved.length === 0) {
      throw new Error(
        `${file}: cannot resolve icon expression {${expr}}; teach scripts/icon-names.mjs about it`,
      );
    }
    names.push(...resolved);
  }
  for (const [block] of source.matchAll(CSS_ICON_BLOCK)) {
    const m = block.match(CSS_CONTENT);
    if (m && NAME.test(m[1])) names.push(m[1]);
  }
  return names;
}

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    // A component's styles may live in CSS files beside it (imported from its <style>).
    else if (/\.(svelte|ts|js|css)$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** Sorted unique icon names used under `srcDir`. */
export function collectIconNames(srcDir) {
  const names = new Set();
  for (const file of sourceFiles(srcDir)) {
    const source = readFileSync(file, 'utf8');
    let context = source;
    if (file.endsWith('.svelte')) {
      // Its own view modules, and those of a parent whose view it is handed (it imports that view's type).
      const views = new Set([file.replace(/\.svelte$/, '.view')]);
      for (const m of source.matchAll(/from '(\.\/[\w.-]+\.view)\.svelte\.js'/g)) views.add(join(file, '..', m[1]));
      for (const view of views) {
        if (existsSync(`${view}.svelte.ts`)) context += readFileSync(`${view}.svelte.ts`, 'utf8');
        if (existsSync(view)) for (const part of sourceFiles(view)) context += readFileSync(part, 'utf8');
      }
    }
    for (const n of iconNamesInSource(source, file, context)) names.add(n);
  }
  return [...names].sort();
}

/** The `icon_names` value of the Material Symbols stylesheet URL in `html`, or null. */
export function iconNamesInHtml(html) {
  const m = html.match(/fonts\.googleapis\.com\/css2\?family=Material\+Symbols[^"']*?[?&]icon_names=([a-z0-9_,]+)/);
  return m ? m[1].split(',') : null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const srcDir = fileURLToPath(new URL('../src', import.meta.url));
  console.log(collectIconNames(srcDir).join(','));
}
