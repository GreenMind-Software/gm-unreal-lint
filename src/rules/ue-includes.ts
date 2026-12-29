import { dirname, posix } from 'node:path';
import { isRuleEnabled, type GmLintConfig, type ModuleConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';

const INCLUDE_RE = /^\s*#include\s+"([^"]+)"/;
const USING_NS_RE = /^\s*using\s+namespace\s+/;
const ANON_NS_RE = /^\s*namespace\s*\{/;

export function checkUeIncludes(
  file: string,
  content: string,
  config: GmLintConfig,
  mod?: ModuleConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const lines = content.split(/\r?\n/);
  const isHeader = file.endsWith('.h') || file.endsWith('.hpp');

  if (isHeader && isRuleEnabled(config, 'ue/pragma-once')) {
    const hasPragmaOnce = lines.some((l) => /^\s*#pragma\s+once\b/.test(l));
    if (!hasPragmaOnce) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'ue/pragma-once',
        message: 'Header file must contain #pragma once.',
      });
    }
  }

  let generatedIncludeLine = -1;
  let lastIncludeLine = -1;
  const includes: { path: string; line: number }[] = [];

  let braceDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const incMatch = line.match(INCLUDE_RE);
    if (incMatch?.[1]) {
      const incPath = incMatch[1];
      includes.push({ path: incPath, line: i + 1 });
      lastIncludeLine = i + 1;
      if (incPath.endsWith('.generated.h')) {
        generatedIncludeLine = i + 1;
      }
    }

    if (isRuleEnabled(config, 'ue/no-using-namespace') && USING_NS_RE.test(line)) {
      if (isHeader || braceDepth === 0) {
        diagnostics.push({
          file,
          line: i + 1,
          column: 1,
          rule: 'ue/no-using-namespace',
          message: 'File-scope "using namespace" is disallowed (breaks UE unity builds).',
        });
      }
    }

    if (isHeader && isRuleEnabled(config, 'ue/no-anon-namespace-header') && ANON_NS_RE.test(line)) {
      diagnostics.push({
        file,
        line: i + 1,
        column: 1,
        rule: 'ue/no-anon-namespace-header',
        message: 'Anonymous namespaces are disallowed in header files.',
      });
    }

    for (const ch of line) {
      if (ch === '{') braceDepth++;
      else if (ch === '}' && braceDepth > 0) braceDepth--;
    }
  }

  if (
    isHeader &&
    isRuleEnabled(config, 'ue/generated-h-last') &&
    generatedIncludeLine !== -1 &&
    generatedIncludeLine !== lastIncludeLine
  ) {
    diagnostics.push({
      file,
      line: generatedIncludeLine,
      column: 1,
      rule: 'ue/generated-h-last',
      message: '.generated.h must be the last #include in the header.',
    });
  }

  if (isRuleEnabled(config, 'ue/rooted-includes')) {
    const ownBase = posix.basename(file, posix.extname(file));
    const fileDir = dirname(file).replace(/\\/g, '/');
    const isNestedInModule = mod ? fileDir !== mod.path && fileDir !== `${mod.path}/Public/${mod.name}` && fileDir !== `${mod.path}/Private` : false;

    for (const inc of includes) {
      if (inc.path.startsWith('../') || inc.path.startsWith('./') || inc.path.includes('/../')) {
        diagnostics.push({
          file,
          line: inc.line,
          column: 1,
          rule: 'ue/rooted-includes',
          message: `Relative #include "${inc.path}" is disallowed; use a rooted module path.`,
        });
      } else if (
        mod &&
        isNestedInModule &&
        !inc.path.includes('/') &&
        !inc.path.endsWith('.generated.h') &&
        inc.path !== 'CoreMinimal.h' &&
        inc.path !== `${ownBase}.h` &&
        inc.path.startsWith(mod.symbolPrefix ?? mod.name)
      ) {
        diagnostics.push({
          file,
          line: inc.line,
          column: 1,
          rule: 'ue/rooted-includes',
          message: `Bare sibling #include "${inc.path}" must use a rooted module path.`,
        });
      }
    }
  }

  return diagnostics;
}
