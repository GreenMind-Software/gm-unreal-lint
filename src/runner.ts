import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GmLintConfig, ModuleConfig } from './config.ts';
import { isSuppressed, parseSuppressions, type Diagnostic } from './diagnostics.ts';
import { parseCpp, parsePython } from './parser.ts';
import { checkSliceIncludes, checkWorkspaceArchitecture } from './rules/arch-boundaries.ts';
import { checkCppBoundaries } from './rules/cpp-boundaries.ts';
import { checkCppComments } from './rules/cpp-comments.ts';
import {
  checkBannedTerms,
  checkBinaryBloat,
  checkFileHygiene,
  checkMarkdownDocPaths,
} from './rules/hygiene.ts';
import { checkPythonArchitecture, checkPythonFile } from './rules/python-rules.ts';
import { checkBuildCs } from './rules/ue-build-cs.ts';
import { checkUeIncludes } from './rules/ue-includes.ts';
import { checkAuthoritativeInSource, checkUeMacrosInHeader } from './rules/ue-macros.ts';
import { checkUeNaming } from './rules/ue-naming.ts';
import { checkUplugin } from './rules/ue-uplugin.ts';
import { scanWorkspace } from './scanner.ts';

function findModuleForFile(file: string, modules: ModuleConfig[]): ModuleConfig | undefined {
  let best: ModuleConfig | undefined;
  for (const mod of modules) {
    const prefix = `${mod.path}/`;
    if (file === mod.path || file.startsWith(prefix)) {
      if (!best || mod.path.length > best.path.length) {
        best = mod;
      }
    }
  }
  return best;
}

export async function lintWorkspace(repoRoot: string, config: GmLintConfig): Promise<Diagnostic[]> {
  const workspace = scanWorkspace(repoRoot, config.ignore);
  const allDiagnostics: Diagnostic[] = [];

  allDiagnostics.push(...checkWorkspaceArchitecture(workspace, config));
  allDiagnostics.push(...checkPythonArchitecture(workspace, config));
  allDiagnostics.push(...checkBinaryBloat(workspace.allFiles, config));

  const GM_DISABLE_RE = /gm-lint-disable(?:-next-line)?/;
  const CPP_TOOL_DISABLE_RE = /\/\/[^\n]*(?:\bNOLINT(?:NEXTLINE|BEGIN)?\b|\bclang-format\s+off\b)|\/\*[\s\S]*?(?:\bNOLINT(?:NEXTLINE|BEGIN)?\b|\bclang-format\s+off\b)/;

  const checkWithSuppressions = (file: string, content: string, items: Diagnostic[]): void => {
    if (config.banDisableDirectives) {
      const isCppOrCs = /\.(?:h|hpp|cpp|cc|cs)$/i.test(file);
      const lines = content.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx] ?? '';
        if (GM_DISABLE_RE.test(line)) {
          allDiagnostics.push({
            file,
            line: idx + 1,
            column: 1,
            rule: 'hygiene/no-lint-disable',
            message: 'Inline gm-lint-disable directives are banned; fix the underlying lint violation.',
          });
        } else if (isCppOrCs && CPP_TOOL_DISABLE_RE.test(line)) {
          allDiagnostics.push({
            file,
            line: idx + 1,
            column: 1,
            rule: 'hygiene/no-lint-disable',
            message: 'Inline linter/formatter disable directives (NOLINT, clang-format off) are banned; fix the underlying issue.',
          });
        }
      }
    }
    if (items.length === 0) return;
    if (config.banDisableDirectives) {
      allDiagnostics.push(...items);
      return;
    }
    const suppressions = parseSuppressions(content);
    for (const d of items) {
      if (!isSuppressed(suppressions, d.rule, d.line)) {
        allDiagnostics.push(d);
      }
    }
  };

  for (const file of workspace.cppHeaders) {
    const full = join(repoRoot, file);
    const buf = readFileSync(full);
    const content = buf.toString('utf8');
    const mod = findModuleForFile(file, config.modules);
    const tree = await parseCpp(content);

    const fileDiags = [
      ...checkFileHygiene(file, buf, content, config),
      ...checkBannedTerms(file, content, config),
      ...checkCppComments(file, content, tree, config),
      ...checkUeMacrosInHeader(file, content, config, mod),
      ...checkUeIncludes(file, content, config, mod),
      ...checkUeNaming(file, content, config, mod),
      ...checkSliceIncludes(file, content, config, mod),
      ...checkCppBoundaries(file, content, tree, config, mod),
    ];
    checkWithSuppressions(file, content, fileDiags);
  }

  for (const file of workspace.cppSources) {
    const full = join(repoRoot, file);
    const buf = readFileSync(full);
    const content = buf.toString('utf8');
    const mod = findModuleForFile(file, config.modules);
    const tree = await parseCpp(content);

    const fileDiags = [
      ...checkFileHygiene(file, buf, content, config),
      ...checkBannedTerms(file, content, config),
      ...checkCppComments(file, content, tree, config),
      ...checkAuthoritativeInSource(file, content, config),
      ...checkUeIncludes(file, content, config, mod),
      ...checkUeNaming(file, content, config, mod),
      ...checkSliceIncludes(file, content, config, mod),
      ...checkCppBoundaries(file, content, tree, config, mod),
    ];
    checkWithSuppressions(file, content, fileDiags);
  }

  for (const file of workspace.buildCsFiles) {
    const full = join(repoRoot, file);
    const buf = readFileSync(full);
    const content = buf.toString('utf8');
    const mod = findModuleForFile(file, config.modules);

    const fileDiags = [
      ...checkFileHygiene(file, buf, content, config),
      ...checkBuildCs(file, content, config, mod),
    ];
    checkWithSuppressions(file, content, fileDiags);
  }

  for (const file of workspace.upluginFiles) {
    const full = join(repoRoot, file);
    const buf = readFileSync(full);
    const content = buf.toString('utf8');

    const fileDiags = [
      ...checkFileHygiene(file, buf, content, config),
      ...checkUplugin(file, content, config),
    ];
    checkWithSuppressions(file, content, fileDiags);
  }

  for (const file of workspace.pythonFiles) {
    const full = join(repoRoot, file);
    const buf = readFileSync(full);
    const content = buf.toString('utf8');
    const tree = await parsePython(content);

    const fileDiags = [
      ...checkFileHygiene(file, buf, content, config),
      ...checkPythonFile(file, content, tree, config),
    ];
    if (config.python?.banInlineDisables) {
      allDiagnostics.push(...fileDiags);
    } else {
      checkWithSuppressions(file, content, fileDiags);
    }
  }

  for (const file of workspace.markdownFiles) {
    const full = join(repoRoot, file);
    const buf = readFileSync(full);
    const content = buf.toString('utf8');

    const fileDiags = [
      ...checkFileHygiene(file, buf, content, config),
      ...checkBannedTerms(file, content, config),
      ...checkMarkdownDocPaths(repoRoot, file, content, config),
    ];
    checkWithSuppressions(file, content, fileDiags);
  }

  allDiagnostics.sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    if (a.line !== b.line) return a.line - b.line;
    if (a.column !== b.column) return a.column - b.column;
    return a.rule.localeCompare(b.rule);
  });

  return allDiagnostics;
}
