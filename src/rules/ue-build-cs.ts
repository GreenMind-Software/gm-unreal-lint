import { isRuleEnabled, type GmLintConfig, type ModuleConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';

const DEP_ARRAY_RE =
  /(PublicDependencyModuleNames|PrivateDependencyModuleNames)\.AddRange\s*\(\s*new\s+string\[\]\s*\{([\s\S]*?)\}\s*\)/g;
const STRING_LIT_RE = /"([^"]+)"/g;

export function checkBuildCs(
  file: string,
  content: string,
  config: GmLintConfig,
  mod?: ModuleConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const seenPublic = new Set<string>();
  const seenPrivate = new Set<string>();

  for (const match of content.matchAll(DEP_ARRAY_RE)) {
    const kind = match[1];
    const body = match[2] ?? '';
    const baseOffset = match.index ?? 0;

    for (const strMatch of body.matchAll(STRING_LIT_RE)) {
      const dep = strMatch[1];
      if (!dep) continue;
      const offset = baseOffset + (strMatch.index ?? 0);
      const line = content.slice(0, offset).split(/\r?\n/).length;

      if (isRuleEnabled(config, 'ue/build-cs-duplicate-dep')) {
        const targetSet = kind === 'PublicDependencyModuleNames' ? seenPublic : seenPrivate;
        if (targetSet.has(dep) || (kind === 'PrivateDependencyModuleNames' && seenPublic.has(dep))) {
          diagnostics.push({
            file,
            line,
            column: 1,
            rule: 'ue/build-cs-duplicate-dep',
            message: `Duplicate dependency "${dep}" in ${file}.`,
          });
        }
        targetSet.add(dep);
      }

      if (
        mod?.kind === 'runtime' &&
        isRuleEnabled(config, 'ue/build-cs-no-editor-dep-in-runtime') &&
        dep === 'UnrealEd'
      ) {
        diagnostics.push({
          file,
          line,
          column: 1,
          rule: 'ue/build-cs-no-editor-dep-in-runtime',
          message: `Runtime module "${mod.name}" must not depend on "UnrealEd"; move editor code to an Editor module.`,
        });
      }
    }
  }

  return diagnostics;
}
