import { posix } from 'node:path';
import {
  DEFAULT_PYTHON_ALLOWED_PACKAGE_DIRS,
  DEFAULT_PYTHON_BANNED_DIRS,
  isRuleEnabled,
  type GmLintConfig,
} from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { SyntaxNode, SyntaxTree } from '../parser.ts';
import type { ScannedWorkspace } from '../scanner.ts';

const SNAKE_CASE_PY_RE = /^[a-z][a-z0-9_]*\.py$/;
const PY_BANNER_RE = /^#\s*[=\-*~#]{5,}/;
const PY_DIRECTIVE_RE =
  /^#\s*(?:!\/|-\*-|noqa\b|pyright:|type:\s*ignore|ruff:|blender-ops:|gm-lint-disable|SAFETY:|SPDX-License-Identifier:|Copyright\b)/i;
const PY_TODO_RE = /\b(?:TODO|FIXME|HACK|XXX)\b/;
const PY_HISTORY_RE = /\b(?:used to|previously|formerly)\b/i;
const PY_COMMENTED_CODE_RE =
  /^#\s*(?:def\s+\w+\(|class\s+\w+|import\s+\w+|from\s+\w+\s+import|if\s+.*:|for\s+.*:|return\b|bpy\.|unreal\.)/;
const HARDCODED_PATH_RE =
  /(["'])(?:[A-Za-z]:(?:\\+|\/)(?:Users|Development|Projects|Program Files)|\/Users\/|\/home\/)/;

const PYTHON_RUNTIME_SLICES = new Set(['core', 'blender', 'unreal', 'imaging', 'recipes']);
const BLENDER_RUNTIME_MODULES = new Set(['bpy', 'bmesh']);
const UNREAL_RUNTIME_MODULES = new Set(['unreal']);
const BOUNDED_SLICES = new Set(['types', 'core', 'blender', 'unreal']);

interface ResolvedPythonPackage {
  name: string;
  path: string;
  allowedPackageDirs: Set<string>;
}

interface ResolvedPythonSettings {
  roots: string[];
  packages: ResolvedPythonPackage[];
  bannedDirs: Set<string>;
}

function normalizeRelPath(p: string): string {
  const clean = p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return clean === '.' ? '' : clean;
}

function resolvePythonSettings(config: GmLintConfig): ResolvedPythonSettings | null {
  if (!config.python) return null;

  const defaultAllowed = config.python.allowedPackageDirs ?? DEFAULT_PYTHON_ALLOWED_PACKAGE_DIRS;
  const packages: ResolvedPythonPackage[] = (config.python.packages ?? []).map((entry) => {
    if (typeof entry === 'string') {
      const cleanPath = normalizeRelPath(entry);
      return {
        name: posix.basename(cleanPath),
        path: cleanPath,
        allowedPackageDirs: new Set(defaultAllowed),
      };
    }
    const cleanPath = normalizeRelPath(entry.path);
    return {
      name: entry.name || posix.basename(cleanPath),
      path: cleanPath,
      allowedPackageDirs: new Set(entry.allowedPackageDirs ?? defaultAllowed),
    };
  });

  const rawRoots =
    config.python.roots && config.python.roots.length > 0 ? config.python.roots : config.pythonRoots;
  const rootSet = new Set<string>();
  for (const r of rawRoots) {
    rootSet.add(normalizeRelPath(r));
  }
  for (const pkg of packages) {
    if (pkg.path) rootSet.add(pkg.path);
  }

  const bannedDirs = new Set(
    (config.python.bannedDirs ?? DEFAULT_PYTHON_BANNED_DIRS).map((d) => d.toLowerCase()),
  );

  return {
    roots: [...rootSet],
    packages,
    bannedDirs,
  };
}

function isFileUnderRoots(file: string, roots: string[]): boolean {
  for (const root of roots) {
    if (root === '' || file === root || file.startsWith(`${root}/`)) {
      return true;
    }
  }
  return false;
}

function resolveFilePackageSlice(
  file: string,
  settings: ResolvedPythonSettings,
): { pkgName: string; sourceSlice: string; dirSegments: string[] } | null {
  let bestPkg: ResolvedPythonPackage | null = null;
  for (const pkg of settings.packages) {
    const prefix = `${pkg.path}/`;
    if (file.startsWith(prefix)) {
      if (!bestPkg || pkg.path.length > bestPkg.path.length) {
        bestPkg = pkg;
      }
    }
  }

  if (bestPkg) {
    const rel = file.slice(bestPkg.path.length + 1);
    const parts = rel.split('/');
    if (parts.length < 2) return null;
    const sourceSlice = parts[0] ?? '';
    return {
      pkgName: bestPkg.name,
      sourceSlice,
      dirSegments: parts.slice(0, -1),
    };
  }

  if (!isFileUnderRoots(file, settings.roots)) return null;

  const segments = file.split('/');
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i] ?? '';
    if (BOUNDED_SLICES.has(seg)) {
      const pkgName = i > 0 ? (segments[i - 1] ?? '') : '';
      return {
        pkgName,
        sourceSlice: seg,
        dirSegments: segments.slice(i, -1),
      };
    }
  }

  return null;
}

function collectPyComments(tree: SyntaxTree): SyntaxNode[] {
  const comments: SyntaxNode[] = [];
  const stack: SyntaxNode[] = [tree.rootNode];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === 'comment') {
      comments.push(node);
      continue;
    }
    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i);
      if (child) stack.push(child);
    }
  }
  return comments;
}

function getImportedNodesAfterImportKeyword(stmt: SyntaxNode): SyntaxNode[] {
  const results: SyntaxNode[] = [];
  let seenImport = false;
  for (let i = 0; i < stmt.childCount; i++) {
    const child = stmt.child(i);
    if (!child) continue;
    if (!seenImport) {
      if (child.type === 'import') seenImport = true;
      continue;
    }
    if (child.type === 'dotted_name') {
      results.push(child);
    } else if (child.type === 'aliased_import') {
      const target = child.childForFieldName('name') ?? child.child(0);
      if (target) results.push(target);
    }
  }
  return results;
}

function scanTypeNodeForAny(file: string, typeNode: SyntaxNode, diagnostics: Diagnostic[]): void {
  const stack: SyntaxNode[] = [typeNode];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === 'attribute') {
      if (node.text === 'typing.Any' || node.text === 'typing_extensions.Any') {
        diagnostics.push({
          file,
          line: node.startPosition.row + 1,
          column: node.startPosition.column + 1,
          rule: 'python/no-any',
          message: `Disallowed "${node.text}" type annotation; use a concrete type, Protocol, or TypeVar instead.`,
        });
      }
      continue;
    }
    if (node.type === 'identifier' && node.text === 'Any') {
      diagnostics.push({
        file,
        line: node.startPosition.row + 1,
        column: node.startPosition.column + 1,
        rule: 'python/no-any',
        message: 'Disallowed "Any" type annotation; use a concrete type, Protocol, or TypeVar instead.',
      });
      continue;
    }
    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i);
      if (child) stack.push(child);
    }
  }
}

function checkPythonNoAny(
  file: string,
  tree: SyntaxTree,
  config: GmLintConfig,
  settings: ResolvedPythonSettings,
): Diagnostic[] {
  if (!isRuleEnabled(config, 'python/no-any') || !isFileUnderRoots(file, settings.roots)) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];

  function walk(node: SyntaxNode): void {
    if (node.type === 'import_from_statement') {
      const moduleNode = node.childForFieldName('module_name');
      if (moduleNode && (moduleNode.text === 'typing' || moduleNode.text === 'typing_extensions')) {
        for (const imported of getImportedNodesAfterImportKeyword(node)) {
          if (imported.text === 'Any') {
            diagnostics.push({
              file,
              line: imported.startPosition.row + 1,
              column: imported.startPosition.column + 1,
              rule: 'python/no-any',
              message: `Importing "Any" from "${moduleNode.text}" is disallowed; use concrete types, Protocol, or TypeVar.`,
            });
          }
        }
      }
      return;
    }

    if (node.type === 'type') {
      scanTypeNodeForAny(file, node, diagnostics);
      return;
    }

    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child) walk(child);
    }
  }

  walk(tree.rootNode);
  return diagnostics;
}

function checkExternalImportViolation(
  sourceSlice: string,
  topModule: string,
  inTypeChecking: boolean,
): string | null {
  if (sourceSlice === 'types') {
    if (
      !inTypeChecking &&
      (BLENDER_RUNTIME_MODULES.has(topModule) || UNREAL_RUNTIME_MODULES.has(topModule))
    ) {
      return `Slice "types/" cannot import runtime module "${topModule}" outside an "if TYPE_CHECKING:" block.`;
    }
    return null;
  }

  if (sourceSlice === 'core') {
    if (BLENDER_RUNTIME_MODULES.has(topModule) || UNREAL_RUNTIME_MODULES.has(topModule)) {
      return `Slice "core/" cannot import "${topModule}"; core modules must remain runtime-agnostic.`;
    }
    return null;
  }

  if (sourceSlice === 'blender') {
    if (UNREAL_RUNTIME_MODULES.has(topModule)) {
      return `Slice "blender/" cannot import Unreal module "${topModule}".`;
    }
    return null;
  }

  if (sourceSlice === 'unreal') {
    if (BLENDER_RUNTIME_MODULES.has(topModule)) {
      return `Slice "unreal/" cannot import Blender module "${topModule}".`;
    }
    return null;
  }

  return null;
}

function checkPythonImportBoundaries(
  file: string,
  tree: SyntaxTree,
  config: GmLintConfig,
  settings: ResolvedPythonSettings,
): Diagnostic[] {
  if (!isRuleEnabled(config, 'python/import-boundaries')) {
    return [];
  }

  const sliceInfo = resolveFilePackageSlice(file, settings);
  if (!sliceInfo || !BOUNDED_SLICES.has(sliceInfo.sourceSlice)) {
    return [];
  }

  const { pkgName, sourceSlice, dirSegments } = sliceInfo;
  const diagnostics: Diagnostic[] = [];

  function pushViolation(node: SyntaxNode, message: string): void {
    diagnostics.push({
      file,
      line: node.startPosition.row + 1,
      column: node.startPosition.column + 1,
      rule: 'python/import-boundaries',
      message,
    });
  }

  function walk(node: SyntaxNode, inTypeChecking: boolean): void {
    if (node.type === 'if_statement') {
      const cond = node.childForFieldName('condition');
      const isTypeCheckingGuard =
        cond !== null && (cond.text === 'TYPE_CHECKING' || cond.text === 'typing.TYPE_CHECKING');
      for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child) continue;
        if (child.type === 'block') {
          walk(child, inTypeChecking || isTypeCheckingGuard);
        } else {
          walk(child, inTypeChecking);
        }
      }
      return;
    }

    if (node.type === 'import_statement') {
      for (const imported of getImportedNodesAfterImportKeyword(node)) {
        const modText = imported.text;
        const parts = modText.split('.');
        const top = parts[0] ?? '';

        const extMsg = checkExternalImportViolation(sourceSlice, top, inTypeChecking);
        if (extMsg) {
          pushViolation(imported, extMsg);
          continue;
        }

        if (sourceSlice === 'types' && pkgName && top === pkgName && parts.length >= 2) {
          const targetSlice = parts[1] ?? '';
          if (PYTHON_RUNTIME_SLICES.has(targetSlice)) {
            pushViolation(
              imported,
              `Slice "types/" cannot import runtime slice "${targetSlice}" ("${modText}").`,
            );
          }
        }
      }
      return;
    }

    if (node.type === 'import_from_statement') {
      const moduleNode = node.childForFieldName('module_name');
      const importedNames = getImportedNodesAfterImportKeyword(node);

      if (moduleNode?.type === 'dotted_name') {
        const modText = moduleNode.text;
        const parts = modText.split('.');
        const top = parts[0] ?? '';

        const extMsg = checkExternalImportViolation(sourceSlice, top, inTypeChecking);
        if (extMsg) {
          pushViolation(moduleNode, extMsg);
          return;
        }

        if (sourceSlice === 'types' && pkgName && top === pkgName) {
          if (parts.length >= 2) {
            const targetSlice = parts[1] ?? '';
            if (PYTHON_RUNTIME_SLICES.has(targetSlice)) {
              pushViolation(
                moduleNode,
                `Slice "types/" cannot import runtime slice "${targetSlice}" ("${modText}").`,
              );
            }
          } else {
            for (const imp of importedNames) {
              if (PYTHON_RUNTIME_SLICES.has(imp.text)) {
                pushViolation(
                  imp,
                  `Slice "types/" cannot import runtime slice "${imp.text}" from "${pkgName}".`,
                );
              }
            }
          }
        }
      } else if (moduleNode?.type === 'relative_import' && sourceSlice === 'types') {
        let dots = 0;
        let relDotted: string | null = null;
        for (let i = 0; i < moduleNode.childCount; i++) {
          const child = moduleNode.child(i);
          if (!child) continue;
          if (child.type === 'import_prefix') {
            dots = child.text.length;
          } else if (child.type === 'dotted_name') {
            relDotted = child.text;
          }
        }

        const pops = dots - 1;
        if (dots >= 1 && pops <= dirSegments.length) {
          const baseSegments = dirSegments.slice(0, dirSegments.length - pops);
          if (relDotted) {
            const targetSegments = [...baseSegments, ...relDotted.split('.')];
            const targetSlice = targetSegments[0] ?? '';
            if (PYTHON_RUNTIME_SLICES.has(targetSlice)) {
              pushViolation(
                moduleNode,
                `Slice "types/" cannot import runtime slice "${targetSlice}" via relative import "${moduleNode.text}".`,
              );
            }
          } else {
            for (const imp of importedNames) {
              const targetSegments = [...baseSegments, imp.text];
              const targetSlice = targetSegments[0] ?? '';
              if (PYTHON_RUNTIME_SLICES.has(targetSlice)) {
                pushViolation(
                  imp,
                  `Slice "types/" cannot import runtime slice "${targetSlice}" via relative import.`,
                );
              }
            }
          }
        }
      }
      return;
    }

    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child) walk(child, inTypeChecking);
    }
  }

  walk(tree.rootNode, false);
  return diagnostics;
}

export function checkPythonArchitecture(
  workspace: ScannedWorkspace,
  config: GmLintConfig,
): Diagnostic[] {
  const settings = resolvePythonSettings(config);
  if (!settings) return [];

  const diagnostics: Diagnostic[] = [];

  if (isRuleEnabled(config, 'python/banned-dirs') && settings.roots.length > 0) {
    const reportedBanned = new Set<string>();

    for (const file of workspace.allFiles) {
      for (const root of settings.roots) {
        let rel: string | null = null;
        if (root === '') {
          rel = file;
        } else if (file.startsWith(`${root}/`)) {
          rel = file.slice(root.length + 1);
        }
        if (rel === null) continue;

        const parts = rel.split('/').slice(0, -1);
        for (let idx = 0; idx < parts.length; idx++) {
          const seg = parts[idx] ?? '';
          if (settings.bannedDirs.has(seg.toLowerCase())) {
            const subPath = parts.slice(0, idx + 1).join('/');
            const dirKey = root === '' ? subPath : `${root}/${subPath}`;
            if (!reportedBanned.has(dirKey)) {
              reportedBanned.add(dirKey);
              diagnostics.push({
                file: dirKey,
                line: 1,
                column: 1,
                rule: 'python/banned-dirs',
                message: `Grab-bag Python directory "${seg}" is disallowed; move code into a domain slice such as core/ or types/.`,
              });
            }
          }
        }
      }
    }
  }

  if (isRuleEnabled(config, 'python/slice-structure') && settings.packages.length > 0) {
    const reportedDirs = new Set<string>();

    for (const pkg of settings.packages) {
      const pkgPrefix = `${pkg.path}/`;
      for (const file of workspace.allFiles) {
        if (!file.startsWith(pkgPrefix)) continue;
        const rel = file.slice(pkgPrefix.length);
        if (!rel.includes('/')) continue;

        const topDir = rel.split('/')[0] ?? '';
        if (!topDir || topDir.startsWith('.') || topDir === '__pycache__') continue;

        if (!pkg.allowedPackageDirs.has(topDir)) {
          const dirKey = `${pkg.path}/${topDir}`;
          if (!reportedDirs.has(dirKey)) {
            reportedDirs.add(dirKey);
            diagnostics.push({
              file: dirKey,
              line: 1,
              column: 1,
              rule: 'python/slice-structure',
              message: `Subdirectory "${topDir}" in Python package "${pkg.name}" is not in allowedPackageDirs ([${[...pkg.allowedPackageDirs].join(', ')}]).`,
            });
          }
        }
      }
    }
  }

  return diagnostics;
}

export function checkPythonFile(
  file: string,
  content: string,
  tree: SyntaxTree,
  config: GmLintConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const baseName = posix.basename(file);
  const lines = content.split(/\r?\n/);

  if (
    isRuleEnabled(config, 'naming/python-snake-case') &&
    baseName !== '__init__.py' &&
    baseName !== '__main__.py' &&
    !SNAKE_CASE_PY_RE.test(baseName)
  ) {
    diagnostics.push({
      file,
      line: 1,
      column: 1,
      rule: 'naming/python-snake-case',
      message: `Python filename "${baseName}" must be snake_case.`,
    });
  }

  const ticketRe =
    config.ticketPrefixes.length > 0
      ? new RegExp(`\\b(?:${config.ticketPrefixes.join('|')})-\\d+\\b`)
      : null;

  if (isRuleEnabled(config, 'python/no-comments')) {
    const comments = collectPyComments(tree);
    for (const c of comments) {
      const lineNum = c.startPosition.row + 1;
      const colNum = c.startPosition.column + 1;
      const text = c.text.trim();

      if (PY_DIRECTIVE_RE.test(text)) continue;

      if (PY_BANNER_RE.test(text)) {
        diagnostics.push({
          file,
          line: lineNum,
          column: colNum,
          rule: 'python/no-comments',
          message: 'Section-divider banner comments are disallowed.',
        });
      } else if (ticketRe?.test(text) || PY_TODO_RE.test(text) || PY_HISTORY_RE.test(text)) {
        diagnostics.push({
          file,
          line: lineNum,
          column: colNum,
          rule: 'python/no-comments',
          message: 'Ticket references, TODOs, and history narration are disallowed in comments.',
        });
      } else if (PY_COMMENTED_CODE_RE.test(text)) {
        diagnostics.push({
          file,
          line: lineNum,
          column: colNum,
          rule: 'python/no-comments',
          message: 'Commented-out code is disallowed.',
        });
      } else {
        diagnostics.push({
          file,
          line: lineNum,
          column: colNum,
          rule: 'python/no-comments',
          message:
            'Inline comments are disallowed in Python; use concise contract docstrings or explicit directives (# noqa, # pyright: ignore, # blender-ops:).',
        });
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const lineNum = i + 1;

    if (isRuleEnabled(config, 'python/no-globals-injection') && /\bglobals\s*\(\s*\)/.test(line)) {
      diagnostics.push({
        file,
        line: lineNum,
        column: 1,
        rule: 'python/no-globals-injection',
        message: 'Dynamic globals() injection breaks static typing; return a typed dataclass instead.',
      });
    }

    if (
      isRuleEnabled(config, 'python/no-sys-path-mutation') &&
      /\bsys\.path\.(?:insert|append)\s*\(/.test(line)
    ) {
      diagnostics.push({
        file,
        line: lineNum,
        column: 1,
        rule: 'python/no-sys-path-mutation',
        message: 'Mutating sys.path at runtime is disallowed; package modules cleanly with pyproject.toml/uv.',
      });
    }

    if (isRuleEnabled(config, 'python/no-hardcoded-paths') && HARDCODED_PATH_RE.test(line)) {
      diagnostics.push({
        file,
        line: lineNum,
        column: 1,
        rule: 'python/no-hardcoded-paths',
        message: 'Hardcoded machine-specific file path is disallowed; use env vars, CLI args, or relative Paths.',
      });
    }

    if (
      isRuleEnabled(config, 'python/no-unannotated-bpy-ops') &&
      /\bbpy\.ops\./.test(line) &&
      !/#\s*blender-ops:/.test(line) &&
      !/#\s*blender-ops:/.test(lines[i - 1] ?? '')
    ) {
      diagnostics.push({
        file,
        line: lineNum,
        column: 1,
        rule: 'python/no-unannotated-bpy-ops',
        message:
          'Prefer bpy.data/bmesh over context-sensitive bpy.ops; if unavoidable, annotate with "# blender-ops: <reason>".',
      });
    }
  }

  const pySettings = resolvePythonSettings(config);
  if (pySettings) {
    diagnostics.push(...checkPythonNoAny(file, tree, config, pySettings));
    diagnostics.push(...checkPythonImportBoundaries(file, tree, config, pySettings));
  }

  return diagnostics;
}
