# Agent instructions

## File size

Every non-test file is kept under 350 lines. That covers source in every package (`packages/*/src`, TypeScript and Svelte alike), scripts and config; it does not cover tests (`packages/*/test`, `packages/app/e2e`, `*.test.ts`, `*.spec.ts`, `*.bench.ts`), lockfiles or Markdown.

When a change would take a file to 350 lines or more, split the file as part of that change: move a coherent piece (one stage, one rule set, one component, one table of data) into a module of its own, named for what it holds. A file that only re-exports what its package exposes stays as the public entry, so imports elsewhere do not change. Do not get under the limit by deleting comments, joining lines or other reformatting.

Check with:

```sh
git ls-files | grep -vE '/test/|/e2e/|\.(test|spec|bench)\.|pnpm-lock|\.md$' | xargs wc -l | awk '$1 >= 350 && $2 != "total"'
```

It prints nothing when every file is within the limit.
