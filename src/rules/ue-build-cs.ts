import { isRuleEnabled, type GmLintConfig, type ModuleConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';

const DEP_ARRAY_RE =
  /(PublicDependencyModuleNames|PrivateDependencyModuleNames|DynamicallyLoadedModuleNames)\.AddRange\s*\(\s*new\s+string\[\]\s*\{([\s\S]*?)\}\s*\)/g;
const DEP_SINGLE_RE =
  /(PublicDependencyModuleNames|PrivateDependencyModuleNames|DynamicallyLoadedModuleNames)\.Add\s*\(\s*"([^"]+)"\s*\)/g;
const STRING_LIT_RE = /"([^"]+)"/g;

function matchesGlob(value: string, pattern: string): boolean {
  if (pattern === '*') return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(value);
}

interface FoundDep {
  kind: string;
  dep: string;
  line: number;
}

function collectBuildCsDeps(content: string): FoundDep[] {
  const deps: FoundDep[] = [];

  for (const match of content.matchAll(DEP_ARRAY_RE)) {
    const kind = match[1] ?? '';
    const body = match[2] ?? '';
    const baseOffset = match.index ?? 0;

    for (const strMatch of body.matchAll(STRING_LIT_RE)) {
      const dep = strMatch[1];
      if (!dep) continue;
      const offset = baseOffset + (strMatch.index ?? 0);
      const line = content.slice(0, offset).split(/\r?\n/).length;
      deps.push({ kind, dep, line });
    }
  }

  for (const match of content.matchAll(DEP_SINGLE_RE)) {
    const kind = match[1] ?? '';
    const dep = match[2];
    if (!dep) continue;
    const offset = match.index ?? 0;
    const line = content.slice(0, offset).split(/\r?\n/).length;
    deps.push({ kind, dep, line });
  }

  deps.sort((a, b) => a.line - b.line);
  return deps;
}

export function checkBuildCs(
  file: string,
  content: string,
  config: GmLintConfig,
  mod?: ModuleConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const seenPublic = new Set<string>();
  const seenPrivate = new Set<string>();
  const seenDynamic = new Set<string>();

  for (const { kind, dep, line } of collectBuildCsDeps(content)) {
    if (isRuleEnabled(config, 'ue/build-cs-duplicate-dep')) {
      const targetSet =
        kind === 'PublicDependencyModuleNames'
          ? seenPublic
          : kind === 'PrivateDependencyModuleNames'
            ? seenPrivate
            : seenDynamic;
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

    if (
      mod?.bannedDeps &&
      mod.bannedDeps.length > 0 &&
      isRuleEnabled(config, 'ue/build-cs-module-boundaries')
    ) {
      const matched = mod.bannedDeps.find((pat) => matchesGlob(dep, pat));
      if (matched) {
        diagnostics.push({
          file,
          line,
          column: 1,
          rule: 'ue/build-cs-module-boundaries',
          message: `Module "${mod.name}" must not depend on "${dep}" (matched bannedDeps pattern "${matched}").`,
        });
      }
    }
  }

  return diagnostics;
}
