import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export interface ScannedWorkspace {
  cppHeaders: string[];
  cppSources: string[];
  buildCsFiles: string[];
  upluginFiles: string[];
  pythonFiles: string[];
  markdownFiles: string[];
  allFiles: string[];
  rootEntries: { name: string; isDir: boolean }[];
}

const BUILTIN_SKIP_DIRS = new Set([
  '.git',
  '.gm-unreal-lint',
  '.venv',
  '.ruff_cache',
  '__pycache__',
  'node_modules',
  'Binaries',
  'Intermediate',
  'Saved',
  'DerivedDataCache',
]);

function isIgnored(relPath: string, ignoreList: string[]): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  for (const pattern of ignoreList) {
    const clean = pattern.replace(/\\/g, '/').replace(/\/+$/, '');
    if (
      normalized === clean ||
      normalized.startsWith(`${clean}/`) ||
      normalized.split('/').includes(clean)
    ) {
      return true;
    }
  }
  return false;
}

export function scanWorkspace(repoRoot: string, ignoreList: string[]): ScannedWorkspace {
  const result: ScannedWorkspace = {
    cppHeaders: [],
    cppSources: [],
    buildCsFiles: [],
    upluginFiles: [],
    pythonFiles: [],
    markdownFiles: [],
    allFiles: [],
    rootEntries: [],
  };

  for (const entry of readdirSync(repoRoot, { withFileTypes: true })) {
    if (BUILTIN_SKIP_DIRS.has(entry.name)) continue;
    result.rootEntries.push({ name: entry.name, isDir: entry.isDirectory() });
  }

  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && BUILTIN_SKIP_DIRS.has(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      const relPath = relative(repoRoot, fullPath).replace(/\\/g, '/');
      if (isIgnored(relPath, ignoreList)) continue;

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        result.allFiles.push(relPath);
        if (relPath.endsWith('.h') || relPath.endsWith('.hpp')) {
          result.cppHeaders.push(relPath);
        } else if (relPath.endsWith('.cpp') || relPath.endsWith('.cc')) {
          result.cppSources.push(relPath);
        } else if (relPath.endsWith('.Build.cs')) {
          result.buildCsFiles.push(relPath);
        } else if (relPath.endsWith('.uplugin')) {
          result.upluginFiles.push(relPath);
        } else if (relPath.endsWith('.py')) {
          result.pythonFiles.push(relPath);
        } else if (relPath.endsWith('.md') || relPath.endsWith('.mdx')) {
          result.markdownFiles.push(relPath);
        }
      }
    }
  }

  if (statSync(repoRoot).isDirectory()) {
    walk(repoRoot);
  }

  return result;
}
