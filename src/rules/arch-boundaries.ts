import { isRuleEnabled, type GmLintConfig, type ModuleConfig, type SliceRule } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { ScannedWorkspace } from '../scanner.ts';

function matchesPattern(name: string, pattern: string): boolean {
  if (pattern === '*') return true;
  if (pattern.startsWith('*') && pattern.endsWith('*')) {
    return name.includes(pattern.slice(1, -1));
  }
  if (pattern.startsWith('*')) {
    return name.endsWith(pattern.slice(1));
  }
  if (pattern.endsWith('*')) {
    return name.startsWith(pattern.slice(0, -1));
  }
  return name === pattern;
}

export function resolveSliceRole(domainFolder: string, sliceRules: SliceRule[]): SliceRule | null {
  let wildcardFallback: SliceRule | null = null;
  for (const rule of sliceRules) {
    for (const pat of rule.folderPatterns) {
      if (pat === '*') {
        wildcardFallback = rule;
      } else if (matchesPattern(domainFolder, pat)) {
        return rule;
      }
    }
  }
  return wildcardFallback;
}

function extractDomainFolder(relPath: string, mod: ModuleConfig): string | null {
  const prefixPublic = `${mod.path}/Public/${mod.name}/`;
  const prefixPrivate = `${mod.path}/Private/`;
  const prefixFlat = `${mod.path}/`;

  let sub: string | null = null;
  if (relPath.startsWith(prefixPublic)) {
    sub = relPath.slice(prefixPublic.length);
  } else if (relPath.startsWith(prefixPrivate)) {
    sub = relPath.slice(prefixPrivate.length);
  } else if (relPath.startsWith(prefixFlat)) {
    sub = relPath.slice(prefixFlat.length);
  }

  if (!sub || !sub.includes('/')) return null;
  return sub.split('/')[0] ?? null;
}

export function checkWorkspaceArchitecture(
  workspace: ScannedWorkspace,
  config: GmLintConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  if (
    isRuleEnabled(config, 'arch/root-whitelist') &&
    (config.allowedRootFiles.length > 0 || config.allowedRootDirs.length > 0)
  ) {
    for (const entry of workspace.rootEntries) {
      if (entry.isDir && config.allowedRootDirs.length > 0) {
        const ok = config.allowedRootDirs.some((pat) => matchesPattern(entry.name, pat));
        if (!ok) {
          diagnostics.push({
            file: entry.name,
            line: 1,
            column: 1,
            rule: 'arch/root-whitelist',
            message: `Root directory "${entry.name}" is not in allowedRootDirs.`,
          });
        }
      } else if (!entry.isDir && config.allowedRootFiles.length > 0) {
        const ok = config.allowedRootFiles.some((pat) => matchesPattern(entry.name, pat));
        if (!ok) {
          diagnostics.push({
            file: entry.name,
            line: 1,
            column: 1,
            rule: 'arch/root-whitelist',
            message: `Root file "${entry.name}" is not in allowedRootFiles.`,
          });
        }
      }
    }
  }

  const bannedSet = new Set(config.bannedDirectories);
  const reportedBanned = new Set<string>();

  for (const mod of config.modules) {
    const requireSplit = mod.requirePublicPrivate ?? (mod.kind === 'runtime' || mod.kind === 'editor');
    const modPrefix = `${mod.path}/`;
    const modFiles = [...workspace.cppHeaders, ...workspace.cppSources].filter((f) =>
      f.startsWith(modPrefix),
    );

    for (const file of modFiles) {
      const rel = file.slice(modPrefix.length);

      if (isRuleEnabled(config, 'arch/module-structure')) {
        if (requireSplit && !rel.startsWith('Public/') && !rel.startsWith('Private/')) {
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            rule: 'arch/module-structure',
            message: `File in module "${mod.name}" must live under Public/${mod.name}/ or Private/.`,
          });
        }

        if (mod.kind === 'runtime' && /(?:Tests?\.cpp|\/Tests\/)/.test(file)) {
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            rule: 'arch/module-structure',
            message: `Test file must live in a dedicated UncookedOnly *Tests module, not runtime module "${mod.name}".`,
          });
        }
      }

      if (isRuleEnabled(config, 'arch/no-grab-bag-dirs')) {
        const parts = rel.split('/').slice(0, -1);
        for (let idx = 0; idx < parts.length; idx++) {
          const seg = parts[idx] ?? '';
          if (bannedSet.has(seg)) {
            const dirKey = `${mod.path}/${parts.slice(0, idx + 1).join('/')}`;
            if (!reportedBanned.has(dirKey)) {
              reportedBanned.add(dirKey);
              diagnostics.push({
                file: dirKey,
                line: 1,
                column: 1,
                rule: 'arch/no-grab-bag-dirs',
                message: `Grab-bag directory "${seg}" is disallowed; move code into a domain-owned folder or Core/.`,
              });
            }
          }
        }
      }

      if (
        mod.allowedDomains &&
        mod.allowedDomains.length > 0 &&
        isRuleEnabled(config, 'arch/module-structure')
      ) {
        const domain = extractDomainFolder(file, mod);
        if (domain && !mod.allowedDomains.includes(domain)) {
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            rule: 'arch/module-structure',
            message: `Domain folder "${domain}" is not whitelisted in module "${mod.name}" allowedDomains.`,
          });
        }
      }
    }
  }

  return diagnostics;
}

const INCLUDE_RE = /^\s*#include\s+"([^"]+)"/;

export function checkSliceIncludes(
  file: string,
  content: string,
  config: GmLintConfig,
  mod?: ModuleConfig,
): Diagnostic[] {
  if (!mod || mod.kind === 'tests' || !isRuleEnabled(config, 'arch/slice-boundaries')) {
    return [];
  }

  const sourceDomain = extractDomainFolder(file, mod);
  if (!sourceDomain) return [];

  const sourceSlice = resolveSliceRole(sourceDomain, config.sliceRules);
  if (!sourceSlice) return [];

  const diagnostics: Diagnostic[] = [];
  const lines = content.split(/\r?\n/);
  const modPrefix = `${mod.name}/`;

  for (let i = 0; i < lines.length; i++) {
    const match = (lines[i] ?? '').match(INCLUDE_RE);
    const incPath = match?.[1];
    if (!incPath) continue;

    let targetDomain: string | null = null;
    if (incPath.startsWith(modPrefix)) {
      const rest = incPath.slice(modPrefix.length);
      if (rest.includes('/')) {
        targetDomain = rest.split('/')[0] ?? null;
      }
    }

    if (!targetDomain || targetDomain === sourceDomain) continue;

    const targetSlice = resolveSliceRole(targetDomain, config.sliceRules);
    if (!targetSlice) continue;

    if (!sourceSlice.allowedDeps.includes(targetSlice.role)) {
      diagnostics.push({
        file,
        line: i + 1,
        column: 1,
        rule: 'arch/slice-boundaries',
        message: `Slice boundary violation: "${sourceDomain}" (role: ${sourceSlice.role}) cannot include "${incPath}" ("${targetDomain}", role: ${targetSlice.role}). Allowed roles: [${sourceSlice.allowedDeps.join(', ')}].`,
      });
    }
  }

  return diagnostics;
}
