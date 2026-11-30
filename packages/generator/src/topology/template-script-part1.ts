import type { RunTemplateScriptArgs } from './run-template-script-args.js';

/** Part of `runTemplateScript`: `tpl`. */
export function templateScriptTemplateScriptPart1(args: RunTemplateScriptArgs) {
  const { meta } = args;
  const tpl = meta.params.template;
  return { tpl };
}

export type TemplateScriptTemplateScriptPart1 = ReturnType<typeof templateScriptTemplateScriptPart1>;
