import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexPath = path.join(appRoot, 'index.html');
const srcDir = path.join(appRoot, 'src');

const FORBIDDEN_UNITS = new Set([
  'em',
  'vw',
  'vh',
  'dvh',
  'svh',
  'lvh',
  'vmin',
  'vmax',
  'ch',
  'ex',
  'pt',
  'cm',
  'mm',
  'in',
]);

const SMALL_PX_PROP_RE =
  /^(?:border(?:-(?:top|right|bottom|left))?(?:-(?:width|radius))?|border-(?:top|bottom)-(?:left|right)-radius|border-(?:start|end)-(?:start|end)-radius|outline(?:-width|-offset)?|box-shadow)$/;

function collectSvelteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSvelteFiles(full));
    } else if (entry.name.endsWith('.svelte')) {
      out.push(full);
    }
  }
  return out.sort();
}

function extractTagContents(source: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const results: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    results.push(match[1] ?? '');
  }
  return results;
}

interface Declaration {
  selector: string;
  prop: string;
  value: string;
}

function stripCommentsAndUrls(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/gi, 'url()');
}

function parseDeclaration(rawChunk: string, selector: string): Declaration | null {
  const raw = rawChunk.trim();
  if (!raw || raw.startsWith('@')) return null;
  const colon = raw.indexOf(':');
  if (colon <= 0) return null;
  const prop = raw.slice(0, colon).trim().toLowerCase();
  if (!/^[a-z-]+$/.test(prop)) return null;
  return { selector, prop, value: raw.slice(colon + 1).trim() };
}

function extractDeclarations(rawCss: string): Declaration[] {
  const css = stripCommentsAndUrls(rawCss);
  const decls: Declaration[] = [];
  const scopeSelectors: string[] = [];
  let buf = '';
  let parenDepth = 0;
  let quote: string | null = null;

  const flushDecl = () => {
    const parsed = parseDeclaration(buf, scopeSelectors.at(-1) ?? '');
    buf = '';
    if (parsed) decls.push(parsed);
  };

  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (quote) {
      if (ch === '\\') {
        buf += ch + (css[i + 1] ?? '');
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      buf += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (parenDepth === 0 && ch === '{') {
      scopeSelectors.push(buf.trim());
      buf = '';
      continue;
    } else if (parenDepth === 0 && ch === '}') {
      flushDecl();
      scopeSelectors.pop();
      continue;
    } else if (parenDepth === 0 && ch === ';') {
      flushDecl();
      continue;
    }
    buf += ch;
  }
  return decls;
}

function extractInlineStyleDecls(source: string): Declaration[] {
  const decls: Declaration[] = [];
  const directiveRe = /\bstyle:([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/gi;
  let match: RegExpExecArray | null;
  while ((match = directiveRe.exec(source)) !== null) {
    decls.push({
      selector: 'inline:style-directive',
      prop: match[1]!.toLowerCase(),
      value: match[2] ?? match[3] ?? match[4] ?? '',
    });
  }
  return decls;
}

function checkDeclaration(fileLabel: string, d: Declaration, violations: string[]): void {
  const unitRe =
    /(?:^|[\s,(])(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em|vw|vh|dvh|svh|lvh|vmin|vmax|ch|ex|pt|cm|mm|in)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = unitRe.exec(d.value)) !== null) {
    const num = Number(m[1]);
    const unit = m[2]!.toLowerCase();

    if (FORBIDDEN_UNITS.has(unit)) {
      violations.push(`${fileLabel} [${d.prop}: ${d.value}]: forbidden unit "${m[1]}${unit}"`);
      continue;
    }

    if (unit === 'px') {
      if (!SMALL_PX_PROP_RE.test(d.prop)) {
        violations.push(`${fileLabel} [${d.prop}: ${d.value}]: px not allowed on "${d.prop}"`);
      } else if (Math.abs(num) > 5) {
        violations.push(
          `${fileLabel} [${d.prop}: ${d.value}]: px value ${num}px exceeds 5px maximum`,
        );
      }
      continue;
    }

    if (unit === 'rem') {
      if (Math.abs(num * 4 - Math.round(num * 4)) >= 1e-9) {
        violations.push(
          `${fileLabel} [${d.prop}: ${d.value}]: "${num}rem" is not a multiple of 0.25rem`,
        );
      }
      if (d.prop === 'font-size' && num < 0.75) {
        violations.push(
          `${fileLabel} [${d.prop}: ${d.value}]: font-size ${num}rem is below 0.75rem minimum`,
        );
      }
    }
  }
}

describe('packages/app CSS unit and root font-size rules', () => {
  const files = [indexPath, ...collectSvelteFiles(srcDir)];

  it('keeps html root font-size at 100% and forbids other root font-size overrides', () => {
    const htmlSrc = fs.readFileSync(indexPath, 'utf8');
    const styleDecls = extractTagContents(htmlSrc, 'style').flatMap(extractDeclarations);
    const htmlFontSizes = styleDecls.filter(
      (d) => d.prop === 'font-size' && /(?:^|,)\s*(?:html|:root)\s*(?:$|,)/.test(d.selector),
    );
    expect(htmlFontSizes.map((d) => d.value)).toEqual(['100%']);

    for (const file of files) {
      if (file === indexPath) continue;
      const decls = extractTagContents(fs.readFileSync(file, 'utf8'), 'style').flatMap(
        extractDeclarations,
      );
      const rootOverrides = decls.filter(
        (d) =>
          d.prop === 'font-size' &&
          /(?:^|,|\s)(?:html|:root)(?:\s*$|,|:)/.test(d.selector),
      );
      expect(rootOverrides, path.relative(appRoot, file)).toEqual([]);
    }
  });

  it('uses only 0.25rem multiples, %, or <=5px border/outline/radius/shadow across app CSS', () => {
    const violations: string[] = [];

    for (const file of files) {
      const label = path.relative(appRoot, file);
      const src = fs.readFileSync(file, 'utf8');
      const styleBlocks = extractTagContents(src, 'style');
      for (const block of styleBlocks) {
        for (const decl of extractDeclarations(block)) {
          checkDeclaration(label, decl, violations);
        }
      }
      for (const decl of extractInlineStyleDecls(src)) {
        checkDeclaration(label, decl, violations);
      }

      const svgTagRe = /<svg\b([^>]*)>/gi;
      let svgMatch: RegExpExecArray | null;
      while ((svgMatch = svgTagRe.exec(src)) !== null) {
        const attrs = svgMatch[1] ?? '';
        const dimRe = /\b(width|height)\s*=\s*"([^"]*)"/gi;
        let dimMatch: RegExpExecArray | null;
        while ((dimMatch = dimRe.exec(attrs)) !== null) {
          if (/[a-z%]/i.test(dimMatch[2]!)) {
            violations.push(`${label} [<svg ${dimMatch[0]}>]: direct SVG size unit forbidden`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
