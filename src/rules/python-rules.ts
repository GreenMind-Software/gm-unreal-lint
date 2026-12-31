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
const SNAKE_CASE_DIR_RE = /^[a-z][a-z0-9_]*$/;
const MILESTONE_NAME_RE =
  /(?:^|[_\-.])(?:ea_?(?:0[1-9]|[1-9]\d)|pass_?[1-9]|sprint_?(?:0?[1-9]|[1-9]\d))(?:$|[_\-.])/i;
const PY_BANNER_RE = /^#\s*[=\-*~#]{5,}/;
const PY_DIRECTIVE_RE =
  /^#\s*(?:!\/|-\*-|noqa\b|pyright:|type:\s*ignore|ruff:|blender-ops:|gm-lint-disable|SAFETY:|SPDX-License-Identifier:|Copyright\b)/i;
const PY_INLINE_DISABLE_RE =
  /^#\s*(?:noqa\b|ruff:\s*(?:noqa\b|disable\b)|flake8:\s*noqa\b|type:\s*ignore\b|pyright:\s*(?:ignore\b|report|basic\b|standard\b|strict\b)|gm-lint-disable(?:-next-line|-file)?\b|pylint:\s*disable\b|mypy:\s*(?:disable|ignore)|nosec\b|fmt:\s*(?:off|skip)\b)/i;
const PY_TODO_RE = /\b(?:TODO|FIXME|HACK|XXX)\b/;
const PY_HISTORY_RE = /\b(?:used to|previously|formerly)\b/i;
const PY_COMMENTED_CODE_RE =
  /^#\s*(?:def\s+\w+\(|class\s+\w+|import\s+\w+|from\s+\w+\s+import|if\s+.*:|for\s+.*:|return\b|bpy\.|unreal\.)/;
const HARDCODED_PATH_STR_RE = /(?:["']|\s|^)(?:[A-Za-z]:(?:\\+|\/)|\/Users\/|\/home\/)/;
const GLOBALS_INJECTION_RE =
  /\bglobals\s*\(\s*\)\s*(?:\[[^\]]*\]\s*=|\.(?:update|setdefault)\s*\()/;
const BLENDER_OPS_REASON_RE = /#\s*blender-ops:\s*\S+/;
const MAIN_ENTRYPOINT_RE =
  /^\s*if\s+(?:__name__\s*==\s*["']__main__["']|["']__main__["']\s*==\s*__name__)\s*:/m;
const MAIN_COND_RE = /^(?:__name__\s*==\s*["']__main__["']|["']__main__["']\s*==\s*__name__)$/;
const RECIPE_ASSIGNMENT_RE = /^RECIPE\s*(?::[^=\r\n]+)?=(?!=)/m;

const PYTHON_RUNTIME_SLICES = new Set([
  'core',
  'blender',
  'unreal',
  'imaging',
  'audio',
  'layers',
  'recipes',
  'pipelines',
]);
const BLENDER_RUNTIME_MODULES = new Set(['bpy', 'bmesh']);
const UNREAL_RUNTIME_MODULES = new Set(['unreal']);
const BOUNDED_SLICES = new Set(['types', 'core', 'blender', 'unreal', 'recipes', 'pipelines']);
const SHARED_PYTHON_PACKAGES = new Set(['gmtools', 'gmlayers']);
const IGNORED_PY_TOOL_ENTRIES = new Set([
  '__pycache__',
  '.venv',
  '.pytest_cache',
  '.ruff_cache',
  '.mypy_cache',
]);
const BANNED_PY_ARTIFACT_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.tga', '.psd', '.log'];

interface ResolvedPythonPackage {
  name: string;
  path: string;
  allowedPackageDirs: Set<string>;
}

interface ResolvedPythonSettings {
  roots: string[];
  toolsRoot: string | null;
  hasExplicitToolsRoot: boolean;
  allowedRootEntries: Set<string> | null;
  packages: ResolvedPythonPackage[];
  bannedDirs: Set<string>;
  enforceSnakeCase: boolean;
  banDirectEngineBoilerplate: boolean;
  banSysPathMutation: boolean;
  banHardcodedPaths: boolean;
  requireBlenderOpsReason: boolean;
  requirePipelineEntrypoint: boolean;
  enforceRecipeContract: boolean;
  recipeContractExclude: string[];
  banBinaryArtifacts: boolean;
  maxFileLines: number | null;
  maxFunctionLines: number | null;
  banTopLevelPipelineExec: boolean;
  banInlineDisables: boolean;
}

function normalizeRelPath(p: string): string {
  const clean = p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return clean === '.' ? '' : clean;
}

function matchesGlob(value: string, pattern: string): boolean {
  if (pattern === '*') return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(value);
}

function isRecipeExcluded(file: string, baseName: string, excludes: string[]): boolean {
  return excludes.some((pat) => {
    const clean = normalizeRelPath(pat);
    if (!clean) return false;
    return clean.includes('/') ? matchesGlob(file, clean) : matchesGlob(baseName, clean);
  });
}

function getRelativeToRoot(file: string, root: string): string | null {
  if (root === '') return file;
  if (file.startsWith(`${root}/`)) return file.slice(root.length + 1);
  return null;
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
  const hasExplicitToolsRoot = config.python.toolsRoot !== undefined;
  const explicitToolsRoot = hasExplicitToolsRoot ? normalizeRelPath(config.python.toolsRoot!) : null;
  if (explicitToolsRoot !== null) {
    rootSet.add(explicitToolsRoot);
  }
  for (const pkg of packages) {
    if (pkg.path) rootSet.add(pkg.path);
  }

  const roots = [...rootSet];
  const toolsRoot =
    explicitToolsRoot !== null
      ? explicitToolsRoot
      : config.python.allowedRootEntries && roots.length > 0
        ? (roots[0] ?? null)
        : null;

  let allowedRootEntries: Set<string> | null = null;
  if (config.python.allowedRootEntries && config.python.allowedRootEntries.length > 0) {
    allowedRootEntries = new Set(config.python.allowedRootEntries);
    if (toolsRoot !== null) {
      for (const pkg of packages) {
        const rel = getRelativeToRoot(pkg.path, toolsRoot);
        if (rel && !rel.includes('/')) {
          allowedRootEntries.add(rel);
        }
      }
    }
  }

  const bannedDirs = new Set(
    (config.python.bannedDirs ?? DEFAULT_PYTHON_BANNED_DIRS).map((d) => d.toLowerCase()),
  );

  return {
    roots,
    toolsRoot,
    hasExplicitToolsRoot,
    allowedRootEntries,
    packages,
    bannedDirs,
    enforceSnakeCase: config.python.enforceSnakeCase ?? true,
    banDirectEngineBoilerplate: config.python.banDirectEngineBoilerplate ?? false,
    banSysPathMutation: config.python.banSysPathMutation ?? true,
    banHardcodedPaths: config.python.banHardcodedPaths ?? true,
    requireBlenderOpsReason: config.python.requireBlenderOpsReason ?? false,
    requirePipelineEntrypoint: config.python.requirePipelineEntrypoint ?? false,
    enforceRecipeContract: config.python.enforceRecipeContract ?? false,
    recipeContractExclude: config.python.recipeContractExclude ?? [],
    banBinaryArtifacts: config.python.banBinaryArtifacts ?? false,
    maxFileLines:
      typeof config.python.maxFileLines === 'number' && config.python.maxFileLines > 0
        ? config.python.maxFileLines
        : null,
    maxFunctionLines:
      typeof config.python.maxFunctionLines === 'number' && config.python.maxFunctionLines > 0
        ? config.python.maxFunctionLines
        : null,
    banTopLevelPipelineExec: config.python.banTopLevelPipelineExec ?? false,
    banInlineDisables: (config.python.banInlineDisables ?? false) || (config.banDisableDirectives ?? false),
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

function isInsideTypings(file: string, roots: string[]): boolean {
  for (const root of roots) {
    const rel = getRelativeToRoot(file, root);
    if (rel === null) continue;
    const dirs = rel.split('/').slice(0, -1);
    if (dirs.includes('typings')) return true;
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

function collectPyNodesByType(tree: SyntaxTree, nodeType: string): SyntaxNode[] {
  const matches: SyntaxNode[] = [];
  const stack: SyntaxNode[] = [tree.rootNode];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === nodeType) {
      matches.push(node);
    }
    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i);
      if (child) stack.push(child);
    }
  }
  return matches;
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

function checkDirectEngineBoilerplate(
  file: string,
  tree: SyntaxTree,
  config: GmLintConfig,
  settings: ResolvedPythonSettings,
): Diagnostic[] {
  if (
    !settings.banDirectEngineBoilerplate ||
    !isRuleEnabled(config, 'python/no-direct-engine-boilerplate') ||
    !isFileUnderRoots(file, settings.roots)
  ) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];
  const calls = collectPyNodesByType(tree, 'call');

  for (const callNode of calls) {
    const fnNode = callNode.childForFieldName('function');
    if (!fnNode) continue;
    const fnText = fnNode.text;

    let message: string | null = null;
    if (fnText === 'create_material_expression' || fnText.endsWith('.create_material_expression')) {
      message =
        'Direct call to "create_material_expression" is disallowed; use gmtools.unreal.materials instead.';
    } else if (fnText === 'AssetImportTask' || fnText.endsWith('.AssetImportTask')) {
      message =
        'Direct call to "AssetImportTask" is disallowed; use gmtools.unreal.importer instead.';
    } else if (fnText === 'FbxImportUI' || fnText.endsWith('.FbxImportUI')) {
      message = 'Direct call to "FbxImportUI" is disallowed; use gmtools.unreal.importer instead.';
    } else if (fnText === 'bpy.ops.export_scene.fbx') {
      message =
        'Direct call to "bpy.ops.export_scene.fbx" is disallowed; use gmtools.blender.export instead.';
    } else if (fnText === 'ImageFont.truetype' || fnText.endsWith('.ImageFont.truetype')) {
      message =
        'Direct call to "ImageFont.truetype" is disallowed; use gmtools.imaging.fonts instead.';
    }

    if (message) {
      diagnostics.push({
        file,
        line: fnNode.startPosition.row + 1,
        column: fnNode.startPosition.column + 1,
        rule: 'python/no-direct-engine-boilerplate',
        message,
      });
    }
  }

  return diagnostics;
}

function checkHardcodedPaths(file: string, tree: SyntaxTree): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const strings = collectPyNodesByType(tree, 'string');
  const reportedLines = new Set<number>();

  for (const strNode of strings) {
    if (!HARDCODED_PATH_STR_RE.test(strNode.text)) continue;
    const lineNum = strNode.startPosition.row + 1;
    if (reportedLines.has(lineNum)) continue;
    reportedLines.add(lineNum);
    diagnostics.push({
      file,
      line: lineNum,
      column: strNode.startPosition.column + 1,
      rule: 'python/no-hardcoded-paths',
      message:
        'Hardcoded machine-specific file path is disallowed; use env vars, CLI args, or relative Paths.',
    });
  }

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

  const knownPackageNames = new Set(settings.packages.map((p) => p.name));

  function checkPackageBoundaryViolation(
    targetPkg: string,
    targetSlice: string,
    modText: string,
  ): string | null {
    if (sourceSlice === 'types' && targetPkg === pkgName && PYTHON_RUNTIME_SLICES.has(targetSlice)) {
      return `Slice "types/" cannot import runtime slice "${targetSlice}" ("${modText}").`;
    }
    if (sourceSlice === 'recipes' && targetSlice === 'pipelines') {
      return `Slice "recipes/" cannot import from "pipelines/" ("${modText}").`;
    }
    if (
      pkgName &&
      targetPkg &&
      targetPkg !== pkgName &&
      knownPackageNames.has(pkgName) &&
      knownPackageNames.has(targetPkg) &&
      !SHARED_PYTHON_PACKAGES.has(targetPkg) &&
      targetSlice !== '' &&
      targetSlice !== 'types'
    ) {
      return `Domain "${pkgName}" cannot import internal slice "${targetSlice}" from sibling domain "${targetPkg}" ("${modText}"); import "${targetPkg}.types" or shared "gmtools" instead.`;
    }
    return null;
  }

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

        if (parts.length >= 2) {
          const pkgMsg = checkPackageBoundaryViolation(top, parts[1] ?? '', modText);
          if (pkgMsg) {
            pushViolation(imported, pkgMsg);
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

        if (parts.length >= 2) {
          const pkgMsg = checkPackageBoundaryViolation(top, parts[1] ?? '', modText);
          if (pkgMsg) {
            pushViolation(moduleNode, pkgMsg);
          }
        } else {
          for (const imp of importedNames) {
            const pkgMsg = checkPackageBoundaryViolation(top, imp.text, `${top}.${imp.text}`);
            if (pkgMsg) {
              pushViolation(imp, pkgMsg);
            }
          }
        }
      } else if (moduleNode?.type === 'relative_import' && (sourceSlice === 'types' || sourceSlice === 'recipes')) {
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
            if (sourceSlice === 'types' && PYTHON_RUNTIME_SLICES.has(targetSlice)) {
              pushViolation(
                moduleNode,
                `Slice "types/" cannot import runtime slice "${targetSlice}" via relative import "${moduleNode.text}".`,
              );
            } else if (sourceSlice === 'recipes' && targetSlice === 'pipelines') {
              pushViolation(
                moduleNode,
                `Slice "recipes/" cannot import from "pipelines/" via relative import "${moduleNode.text}".`,
              );
            }
          } else {
            for (const imp of importedNames) {
              const targetSegments = [...baseSegments, imp.text];
              const targetSlice = targetSegments[0] ?? '';
              if (sourceSlice === 'types' && PYTHON_RUNTIME_SLICES.has(targetSlice)) {
                pushViolation(
                  imp,
                  `Slice "types/" cannot import runtime slice "${targetSlice}" via relative import.`,
                );
              } else if (sourceSlice === 'recipes' && targetSlice === 'pipelines') {
                pushViolation(
                  imp,
                  `Slice "recipes/" cannot import from "pipelines/" via relative import.`,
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

function checkPythonMaxFileLines(
  file: string,
  content: string,
  lines: string[],
  config: GmLintConfig,
  settings: ResolvedPythonSettings,
): Diagnostic[] {
  if (
    settings.maxFileLines === null ||
    !isRuleEnabled(config, 'python/max-file-lines') ||
    !isFileUnderRoots(file, settings.roots)
  ) {
    return [];
  }

  const lineCount =
    content.length === 0 ? 0 : content.endsWith('\n') ? lines.length - 1 : lines.length;
  if (lineCount <= settings.maxFileLines) {
    return [];
  }

  return [
    {
      file,
      line: 1,
      column: 1,
      rule: 'python/max-file-lines',
      message: `Python file "${file}" has ${lineCount} lines, exceeding maxFileLines (${settings.maxFileLines}); split into focused modules.`,
    },
  ];
}

function checkPythonMaxFunctionLines(
  file: string,
  tree: SyntaxTree,
  config: GmLintConfig,
  settings: ResolvedPythonSettings,
): Diagnostic[] {
  if (
    settings.maxFunctionLines === null ||
    !isRuleEnabled(config, 'python/max-function-lines') ||
    !isFileUnderRoots(file, settings.roots)
  ) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];
  const root = tree.rootNode;

  for (let i = 0; i < root.childCount; i++) {
    const child = root.child(i);
    if (!child) continue;

    let fnNode: SyntaxNode | null = null;
    if (child.type === 'function_definition') {
      fnNode = child;
    } else if (child.type === 'decorated_definition') {
      const defNode = child.childForFieldName('definition');
      if (defNode?.type === 'function_definition') {
        fnNode = defNode;
      }
    }

    if (!fnNode) continue;

    const startRow = fnNode.startPosition.row;
    const rawEndRow = fnNode.endPosition.row;
    const endRow =
      fnNode.endPosition.column === 0 && rawEndRow > startRow ? rawEndRow - 1 : rawEndRow;
    const span = endRow - startRow + 1;

    if (span > settings.maxFunctionLines) {
      const fnName = fnNode.childForFieldName('name')?.text ?? '<anonymous>';
      diagnostics.push({
        file,
        line: startRow + 1,
        column: fnNode.startPosition.column + 1,
        rule: 'python/max-function-lines',
        message: `Top-level function "${fnName}" spans ${span} lines, exceeding maxFunctionLines (${settings.maxFunctionLines}); extract focused helpers.`,
      });
    }
  }

  return diagnostics;
}

const TOP_LEVEL_CONTROL_FLOW_LABELS: Record<string, string> = {
  for_statement: 'for',
  while_statement: 'while',
  with_statement: 'with',
  try_statement: 'try',
};

function checkTopLevelPipelineExec(
  file: string,
  baseName: string,
  tree: SyntaxTree,
  config: GmLintConfig,
  settings: ResolvedPythonSettings,
): Diagnostic[] {
  if (
    !settings.banTopLevelPipelineExec ||
    !isRuleEnabled(config, 'python/no-top-level-pipeline-exec') ||
    !isFileUnderRoots(file, settings.roots) ||
    baseName === '__init__.py' ||
    !file.split('/').slice(0, -1).includes('pipelines')
  ) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];

  function inspectStatements(container: SyntaxNode): void {
    for (let i = 0; i < container.childCount; i++) {
      const stmt = container.child(i);
      if (!stmt) continue;

      const controlLabel = TOP_LEVEL_CONTROL_FLOW_LABELS[stmt.type];
      if (controlLabel) {
        diagnostics.push({
          file,
          line: stmt.startPosition.row + 1,
          column: stmt.startPosition.column + 1,
          rule: 'python/no-top-level-pipeline-exec',
          message: `Top-level "${controlLabel}" control flow is disallowed in pipeline modules; move execution inside a function called from \`if __name__ == "__main__":\`.`,
        });
        continue;
      }

      if (stmt.type === 'expression_statement') {
        for (let j = 0; j < stmt.childCount; j++) {
          const expr = stmt.child(j);
          if (!expr) continue;
          if (expr.type === 'call' || expr.type === 'await') {
            diagnostics.push({
              file,
              line: expr.startPosition.row + 1,
              column: expr.startPosition.column + 1,
              rule: 'python/no-top-level-pipeline-exec',
              message:
                'Top-level standalone function call is disallowed in pipeline modules; move execution inside a function called from `if __name__ == "__main__":`.',
            });
          }
        }
        continue;
      }

      if (stmt.type === 'if_statement') {
        const cond = stmt.childForFieldName('condition');
        if (cond) {
          const condText = cond.text.trim();
          if (
            MAIN_COND_RE.test(condText) ||
            condText === 'TYPE_CHECKING' ||
            condText === 'typing.TYPE_CHECKING'
          ) {
            continue;
          }
        }

        for (let j = 0; j < stmt.childCount; j++) {
          const branch = stmt.child(j);
          if (!branch) continue;
          if (branch.type === 'block') {
            inspectStatements(branch);
          } else if (branch.type === 'elif_clause' || branch.type === 'else_clause') {
            const consequence = branch.childForFieldName('consequence') ?? branch.childForFieldName('body');
            if (consequence) {
              inspectStatements(consequence);
            }
          }
        }
      }
    }
  }

  inspectStatements(tree.rootNode);
  return diagnostics;
}

export function checkPythonArchitecture(
  workspace: ScannedWorkspace,
  config: GmLintConfig,
): Diagnostic[] {
  const settings = resolvePythonSettings(config);
  if (!settings) return [];

  const diagnostics: Diagnostic[] = [];

  if (
    isRuleEnabled(config, 'python/root-structure') &&
    settings.toolsRoot !== null &&
    (settings.allowedRootEntries !== null || settings.hasExplicitToolsRoot)
  ) {
    const reportedRootEntries = new Set<string>();
    const prefix = settings.toolsRoot === '' ? '' : `${settings.toolsRoot}/`;
    const rootLabel = settings.toolsRoot || '.';

    for (const file of workspace.allFiles) {
      const rel = getRelativeToRoot(file, settings.toolsRoot);
      if (rel === null) continue;

      const parts = rel.split('/');
      const topEntry = parts[0] ?? '';
      if (!topEntry || IGNORED_PY_TOOL_ENTRIES.has(topEntry)) continue;

      const entryKey = `${prefix}${topEntry}`;
      if (reportedRootEntries.has(entryKey)) continue;

      if (parts.length === 1 && topEntry.endsWith('.py')) {
        reportedRootEntries.add(entryKey);
        diagnostics.push({
          file: entryKey,
          line: 1,
          column: 1,
          rule: 'python/root-structure',
          message: `Loose Python script "${topEntry}" is disallowed at "${rootLabel}/"; move it into a package slice or pipelines/ directory.`,
        });
        continue;
      }

      if (settings.allowedRootEntries !== null && !settings.allowedRootEntries.has(topEntry)) {
        reportedRootEntries.add(entryKey);
        diagnostics.push({
          file: entryKey,
          line: 1,
          column: 1,
          rule: 'python/root-structure',
          message: `Top-level entry "${topEntry}" inside "${rootLabel}/" is not in allowedRootEntries ([${[...settings.allowedRootEntries].join(', ')}]).`,
        });
      }
    }
  }

  if (
    settings.enforceSnakeCase &&
    isRuleEnabled(config, 'python/filename-casing') &&
    settings.roots.length > 0
  ) {
    const reportedBadDirs = new Set<string>();

    for (const file of workspace.allFiles) {
      for (const root of settings.roots) {
        const rel = getRelativeToRoot(file, root);
        if (rel === null) continue;

        const dirParts = rel.split('/').slice(0, -1);
        for (let idx = 0; idx < dirParts.length; idx++) {
          const seg = dirParts[idx] ?? '';
          if (seg === 'typings') break;
          if (!seg || seg.startsWith('.') || seg === '__pycache__') continue;

          if (!SNAKE_CASE_DIR_RE.test(seg)) {
            const subPath = dirParts.slice(0, idx + 1).join('/');
            const dirKey = root === '' ? subPath : `${root}/${subPath}`;
            if (!reportedBadDirs.has(dirKey)) {
              reportedBadDirs.add(dirKey);
              diagnostics.push({
                file: dirKey,
                line: 1,
                column: 1,
                rule: 'python/filename-casing',
                message: `Python directory "${seg}" must be snake_case.`,
              });
            }
          }
        }
      }
    }
  }

  if (isRuleEnabled(config, 'python/no-milestone-names') && settings.roots.length > 0) {
    const reportedMilestone = new Set<string>();

    for (const file of workspace.allFiles) {
      for (const root of settings.roots) {
        const rel = getRelativeToRoot(file, root);
        if (rel === null) continue;

        const parts = rel.split('/');
        const dirParts = parts.slice(0, -1);
        let inTypings = false;

        for (let idx = 0; idx < dirParts.length; idx++) {
          const seg = dirParts[idx] ?? '';
          if (seg === 'typings') {
            inTypings = true;
            break;
          }
          if (MILESTONE_NAME_RE.test(seg)) {
            const subPath = dirParts.slice(0, idx + 1).join('/');
            const dirKey = root === '' ? subPath : `${root}/${subPath}`;
            if (!reportedMilestone.has(dirKey)) {
              reportedMilestone.add(dirKey);
              diagnostics.push({
                file: dirKey,
                line: 1,
                column: 1,
                rule: 'python/no-milestone-names',
                message: `Milestone/release token in directory "${seg}" is disallowed; use durable domain names instead.`,
              });
            }
          }
        }

        if (!inTypings && file.endsWith('.py')) {
          const base = posix.basename(file);
          const stem = posix.basename(file, '.py');
          if (MILESTONE_NAME_RE.test(stem) && !reportedMilestone.has(file)) {
            reportedMilestone.add(file);
            diagnostics.push({
              file,
              line: 1,
              column: 1,
              rule: 'python/no-milestone-names',
              message: `Milestone/release token in Python filename "${base}" is disallowed; use durable domain names instead.`,
            });
          }
        }
      }
    }
  }

  if (settings.banBinaryArtifacts && isRuleEnabled(config, 'python/no-binary-artifacts')) {
    const artifactRoots = settings.toolsRoot !== null ? [settings.toolsRoot] : settings.roots;
    const reportedArtifacts = new Set<string>();

    for (const file of workspace.allFiles) {
      if (reportedArtifacts.has(file)) continue;
      for (const root of artifactRoots) {
        const rel = getRelativeToRoot(file, root);
        if (rel === null) continue;

        const lower = file.toLowerCase();
        if (BANNED_PY_ARTIFACT_EXTS.some((ext) => lower.endsWith(ext))) {
          reportedArtifacts.add(file);
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            rule: 'python/no-binary-artifacts',
            message: `Binary/log artifact "${file}" is disallowed inside Python tools directory.`,
          });
          break;
        }

        if (lower.endsWith('.npy')) {
          const dirParts = rel.split('/').slice(0, -1);
          if (!dirParts.includes('data')) {
            reportedArtifacts.add(file);
            diagnostics.push({
              file,
              line: 1,
              column: 1,
              rule: 'python/no-binary-artifacts',
              message: `NumPy artifact "${file}" is only allowed inside a data/ directory.`,
            });
            break;
          }
        }
      }
    }
  }

  if (isRuleEnabled(config, 'python/banned-dirs') && settings.roots.length > 0) {
    const reportedBanned = new Set<string>();

    for (const file of workspace.allFiles) {
      for (const root of settings.roots) {
        const rel = getRelativeToRoot(file, root);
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

function checkPythonNoInlineDisable(
  file: string,
  tree: SyntaxTree,
  config: GmLintConfig,
  settings: ResolvedPythonSettings,
): Diagnostic[] {
  if (!settings.banInlineDisables) return [];
  if (!isRuleEnabled(config, 'python/no-inline-disable')) return [];
  if (!isFileUnderRoots(file, settings.roots)) return [];
  if (isInsideTypings(file, settings.roots)) return [];

  const diagnostics: Diagnostic[] = [];
  for (const comment of collectPyComments(tree)) {
    const trimmed = comment.text.trim();
    if (PY_INLINE_DISABLE_RE.test(trimmed)) {
      diagnostics.push({
        file,
        line: comment.startPosition.row + 1,
        column: comment.startPosition.column + 1,
        rule: 'python/no-inline-disable',
        message: `Inline lint/type-checker disable "${trimmed}" is disallowed; fix the underlying violation instead.`,
      });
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
  const pySettings = resolvePythonSettings(config);
  const inPyRoots = pySettings ? isFileUnderRoots(file, pySettings.roots) : false;

  const isBadSnakeCaseFile =
    baseName !== '__init__.py' && baseName !== '__main__.py' && !SNAKE_CASE_PY_RE.test(baseName);

  if (pySettings && inPyRoots) {
    if (
      pySettings.enforceSnakeCase &&
      isRuleEnabled(config, 'python/filename-casing') &&
      !isInsideTypings(file, pySettings.roots) &&
      isBadSnakeCaseFile
    ) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'python/filename-casing',
        message: `Python filename "${baseName}" must be snake_case.`,
      });
    }
  } else if (isRuleEnabled(config, 'naming/python-snake-case') && isBadSnakeCaseFile) {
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

  const shouldCheckSysPath =
    isRuleEnabled(config, 'python/no-sys-path-mutation') &&
    (!pySettings || (pySettings.banSysPathMutation && inPyRoots));

  const shouldCheckHardcodedPaths =
    isRuleEnabled(config, 'python/no-hardcoded-paths') &&
    (!pySettings || (pySettings.banHardcodedPaths && inPyRoots));

  const shouldCheckRequireBlenderOps =
    pySettings !== null &&
    pySettings.requireBlenderOpsReason &&
    inPyRoots &&
    isRuleEnabled(config, 'python/require-blender-ops-reason');

  const shouldCheckLegacyBlenderOps =
    !shouldCheckRequireBlenderOps &&
    config.python?.requireBlenderOpsReason !== false &&
    isRuleEnabled(config, 'python/no-unannotated-bpy-ops');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const lineNum = i + 1;
    const isCommentLine = /^\s*#/.test(line);

    if (
      !isCommentLine &&
      isRuleEnabled(config, 'python/no-globals-injection') &&
      GLOBALS_INJECTION_RE.test(line)
    ) {
      diagnostics.push({
        file,
        line: lineNum,
        column: 1,
        rule: 'python/no-globals-injection',
        message: 'Dynamic globals() injection breaks static typing; return a typed dataclass instead.',
      });
    }

    if (!isCommentLine && shouldCheckSysPath && /\bsys\.path\.(?:insert|append)\s*\(/.test(line)) {
      diagnostics.push({
        file,
        line: lineNum,
        column: 1,
        rule: 'python/no-sys-path-mutation',
        message:
          'Mutating sys.path at runtime is disallowed; package modules cleanly with pyproject.toml/uv.',
      });
    }

    if (!isCommentLine && /\bbpy\.ops\.[a-zA-Z_]\w*/.test(line)) {
      const hasReason =
        BLENDER_OPS_REASON_RE.test(line) || BLENDER_OPS_REASON_RE.test(lines[i - 1] ?? '');
      if (!hasReason) {
        if (shouldCheckRequireBlenderOps) {
          diagnostics.push({
            file,
            line: lineNum,
            column: 1,
            rule: 'python/require-blender-ops-reason',
            message:
              'Prefer bpy.data/bmesh over context-sensitive bpy.ops; if unavoidable, annotate with "# blender-ops: <reason>" on the same or preceding line.',
          });
        } else if (shouldCheckLegacyBlenderOps) {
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
    }
  }

  if (shouldCheckHardcodedPaths) {
    diagnostics.push(...checkHardcodedPaths(file, tree));
  }

  if (pySettings) {
    diagnostics.push(...checkPythonNoAny(file, tree, config, pySettings));
    diagnostics.push(...checkPythonImportBoundaries(file, tree, config, pySettings));
    diagnostics.push(...checkDirectEngineBoilerplate(file, tree, config, pySettings));
    diagnostics.push(...checkPythonMaxFileLines(file, content, lines, config, pySettings));
    diagnostics.push(...checkPythonMaxFunctionLines(file, tree, config, pySettings));
    diagnostics.push(...checkTopLevelPipelineExec(file, baseName, tree, config, pySettings));
    diagnostics.push(...checkPythonNoInlineDisable(file, tree, config, pySettings));

    if (
      pySettings.requirePipelineEntrypoint &&
      inPyRoots &&
      isRuleEnabled(config, 'python/pipeline-entrypoint') &&
      baseName !== '__init__.py' &&
      file.split('/').slice(0, -1).includes('pipelines') &&
      !MAIN_ENTRYPOINT_RE.test(content)
    ) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'python/pipeline-entrypoint',
        message: `Pipeline module "${file}" must define an \`if __name__ == "__main__":\` entrypoint.`,
      });
    }

    if (
      pySettings.enforceRecipeContract &&
      inPyRoots &&
      isRuleEnabled(config, 'python/recipe-contract') &&
      !baseName.startsWith('_') &&
      file.split('/').slice(0, -1).includes('recipes') &&
      !isRecipeExcluded(file, baseName, pySettings.recipeContractExclude) &&
      !RECIPE_ASSIGNMENT_RE.test(content)
    ) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'python/recipe-contract',
        message: 'Recipe module must export a typed module-level RECIPE instance.',
      });
    }
  }

  return diagnostics;
}
