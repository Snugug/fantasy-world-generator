#!/usr/bin/env node
// Fails when a TypeScript or Svelte function body is longer than MAX lines, counted the way clippy's
// `too_many_lines` counts Rust: only lines strictly inside the body braces that hold code (blank and
// comment-only lines are skipped), with nested callbacks counting toward their parent as well.
// A `describe(...)` callback groups tests the way a Rust `mod tests` block does, so it is treated as a
// module (bounded by the 350-line file limit) rather than a function; each test inside it is checked.
//
//   node scripts/check-function-length.mjs [files...]   (default: every tracked .ts/.mts/.svelte file)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';

const MAX = Number(process.env.FN_MAX ?? 60);

const files = process.argv.length > 2
  ? process.argv.slice(2)
  : execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.ts', '*.mts', '*.svelte'], { encoding: 'utf8' })
      .split('\n')
      .filter((f) => f && !f.endsWith('.d.ts') && existsSync(f));

/** Script blocks of a file as [source text, line offset] pairs. */
function scripts(file, text) {
  if (!file.endsWith('.svelte')) return [[text, 0]];
  return [...text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => {
    const start = m.index + m[0].indexOf('>') + 1;
    return [m[1], text.slice(0, start).split('\n').length - 1];
  });
}

/** Line ranges [first, last] of every token in the parsed tree (comments are trivia, so never tokens). */
function codeTokens(sf) {
  const tokens = [];
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line;
  const walk = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(sf);
    if (children.length === 0) {
      if (node.kind !== ts.SyntaxKind.EndOfFileToken && node.getEnd() > node.getStart(sf)) {
        tokens.push([node.getStart(sf), node.getEnd(), lineOf(node.getStart(sf)), lineOf(node.getEnd())]);
      }
      return;
    }
    children.forEach(walk);
  };
  walk(sf);
  return tokens;
}

/** Lines holding code strictly between the body's braces. */
function bodyLines(body, tokens) {
  const lines = new Set();
  const from = body.getStart() + 1;
  const to = body.getEnd() - 1;
  for (const [start, end, l0, l1] of tokens) {
    if (start < from || end > to) continue;
    for (let l = l0; l <= l1; l++) lines.add(l);
  }
  return lines.size;
}

/** Whether `node` is the callback of a `describe` / `test.describe` call (a test group, not a function). */
function isTestGroup(node) {
  const call = node.parent;
  if (!call || !ts.isCallExpression(call) || !call.arguments.includes(node)) return false;
  let callee = call.expression;
  while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) {
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'describe') return true;
    callee = ts.isCallExpression(callee) ? callee.expression : callee.expression;
  }
  return ts.isIdentifier(callee) && callee.text === 'describe';
}

function nameOf(node) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  const p = node.parent;
  if (p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && ts.isIdentifier(p.name)) return p.name.text;
  return '(anonymous)';
}

const offenders = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const [src, lineOffset] of scripts(file, text)) {
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
    let tokens = null;
    const visit = (node) => {
      const body = node.body;
      if (body && ts.isBlock(body) && ts.isFunctionLike(node) && !isTestGroup(node)) {
        tokens ??= codeTokens(sf);
        const n = bodyLines(body, tokens);
        if (n > MAX) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1 + lineOffset;
          offenders.push({ n, at: `${file}:${line}`, name: nameOf(node) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
}

offenders.sort((a, b) => b.n - a.n);
for (const o of offenders) console.log(`${String(o.n).padStart(5)} ${o.at} ${o.name}`);
if (offenders.length) {
  console.error(`${offenders.length} function(s) over ${MAX} code lines.`);
  process.exit(1);
}
