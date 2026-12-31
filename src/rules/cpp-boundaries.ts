import type Parser from 'web-tree-sitter';
import {
  isRuleEnabled,
  type BannedApiRule,
  type BannedBaseClassRule,
  type BannedIncludeRule,
  type GmLintConfig,
  type ModuleConfig,
} from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';

function matchesGlob(value: string, pattern: string): boolean {
  if (pattern === '*') return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(value);
}

function extractDomainFolder(relPath: string, mod?: ModuleConfig): string | null {
  if (!mod) return null;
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

function isAllowedContext(
  file: string,
  domain: string | null,
  allowInDomains?: string[],
  allowInFiles?: string[],
): boolean {
  if (domain && allowInDomains && allowInDomains.some((pat) => matchesGlob(domain, pat))) {
    return true;
  }
  if (allowInFiles && allowInFiles.some((pat) => matchesGlob(file, pat))) {
    return true;
  }
  return false;
}

function stripCommentsAndStrings(content: string, tree: Parser.Tree): string {
  const chars = content.split('');
  const blankNode = (node: Parser.SyntaxNode): void => {
    for (let i = node.startIndex; i < node.endIndex && i < chars.length; i++) {
      if (chars[i] !== '\n' && chars[i] !== '\r') {
        chars[i] = ' ';
      }
    }
  };

  const stack: Parser.SyntaxNode[] = [tree.rootNode];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (
      node.type === 'comment' ||
      node.type === 'string_literal' ||
      node.type === 'raw_string_literal' ||
      node.type === 'char_literal'
    ) {
      blankNode(node);
      continue;
    }
    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i);
      if (child) stack.push(child);
    }
  }
  return chars.join('');
}

const CLASS_DECL_RE =
  /\b(?:class|struct)\s+(?:[A-Z][A-Z0-9_]*_API\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:final\s*)?:\s*([^{;]+)\{/g;

function extractDirectBaseNames(baseClause: string): string[] {
  const bases: string[] = [];
  let depth = 0;
  let current = '';

  for (const ch of baseClause) {
    if (ch === '<') depth++;
    else if (ch === '>') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      bases.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) bases.push(current.trim());

  return bases
    .map((entry) =>
      entry
        .replace(/\b(?:public|protected|private|virtual)\b/g, ' ')
        .replace(/<[\s\S]*>/g, '')
        .trim(),
    )
    .filter((name) => name.length > 0);
}

function checkExternalIncludes(
  file: string,
  tree: Parser.Tree,
  rules: BannedIncludeRule[],
  domain: string | null,
): Diagnostic[] {
  if (rules.length === 0) return [];
  const diagnostics: Diagnostic[] = [];

  const stack: Parser.SyntaxNode[] = [tree.rootNode];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === 'preproc_include') {
      const pathNode = node.childForFieldName('path');
      const rawPath = pathNode?.text ?? '';
      const incPath = rawPath.replace(/^["<]|[" >]$/g, '');
      if (incPath) {
        for (const rule of rules) {
          if (!matchesGlob(incPath, rule.pattern)) continue;
          if (isAllowedContext(file, domain, rule.allowInDomains, rule.allowInFiles)) continue;
          const suffix = rule.reason ? ` (${rule.reason})` : '';
          diagnostics.push({
            file,
            line: node.startPosition.row + 1,
            column: node.startPosition.column + 1,
            rule: 'arch/external-include-boundaries',
            message: `Include "${incPath}" is disallowed by boundary pattern "${rule.pattern}"${suffix}.`,
          });
          break;
        }
      }
      continue;
    }
    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i);
      if (child) stack.push(child);
    }
  }

  return diagnostics;
}

function checkBannedBaseClasses(
  file: string,
  content: string,
  tree: Parser.Tree,
  rules: BannedBaseClassRule[],
  domain: string | null,
): Diagnostic[] {
  if (rules.length === 0) return [];
  const diagnostics: Diagnostic[] = [];
  const cleaned = stripCommentsAndStrings(content, tree);

  for (const match of cleaned.matchAll(CLASS_DECL_RE)) {
    const derivedName = match[1] ?? '';
    const baseClause = match[2] ?? '';
    const baseNames = extractDirectBaseNames(baseClause);
    const offset = match.index ?? 0;
    const line = cleaned.slice(0, offset).split(/\r?\n/).length;

    for (const baseName of baseNames) {
      const shortBase = baseName.includes('::') ? baseName.slice(baseName.lastIndexOf('::') + 2) : baseName;
      for (const rule of rules) {
        if (baseName !== rule.base && shortBase !== rule.base) continue;
        if (rule.allowClasses?.includes(derivedName)) continue;
        if (isAllowedContext(file, domain, rule.allowInDomains, rule.allowInFiles)) continue;
        diagnostics.push({
          file,
          line,
          column: 1,
          rule: 'arch/banned-base-classes',
          message: `Class "${derivedName}" must not inherit directly from "${rule.base}"; inherit from "${rule.replacement}" instead.`,
        });
      }
    }
  }

  return diagnostics;
}

function checkBannedApis(
  file: string,
  tree: Parser.Tree,
  rules: BannedApiRule[],
  domain: string | null,
): Diagnostic[] {
  if (rules.length === 0) return [];
  const diagnostics: Diagnostic[] = [];
  const reported = new Set<string>();

  const stack: Parser.SyntaxNode[] = [tree.rootNode];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (
      node.type === 'comment' ||
      node.type === 'string_literal' ||
      node.type === 'raw_string_literal' ||
      node.type === 'char_literal'
    ) {
      continue;
    }

    if (node.type === 'qualified_identifier' || node.type === 'identifier') {
      const text = node.text.replace(/\s+/g, '');
      for (const rule of rules) {
        if (text !== rule.symbol) continue;
        if (isAllowedContext(file, domain, rule.allowInDomains, rule.allowInFiles)) continue;
        const line = node.startPosition.row + 1;
        const col = node.startPosition.column + 1;
        const key = `${line}:${col}:${rule.symbol}`;
        if (reported.has(key)) continue;
        reported.add(key);
        const hint = rule.replacement ? `; use ${rule.replacement} instead` : '';
        diagnostics.push({
          file,
          line,
          column: col,
          rule: 'arch/banned-cpp-apis',
          message: `Direct use of "${rule.symbol}" is disallowed${hint}.`,
        });
      }
      if (node.type === 'qualified_identifier') {
        continue;
      }
    }

    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i);
      if (child) stack.push(child);
    }
  }

  return diagnostics;
}

export function checkCppBoundaries(
  file: string,
  content: string,
  tree: Parser.Tree,
  config: GmLintConfig,
  mod?: ModuleConfig,
): Diagnostic[] {
  if (mod?.kind === 'tests') return [];

  const diagnostics: Diagnostic[] = [];
  const domain = extractDomainFolder(file, mod);

  if (isRuleEnabled(config, 'arch/external-include-boundaries')) {
    const includeRules = [
      ...(config.cppBoundaries?.bannedIncludes ?? []),
      ...(mod?.bannedIncludes ?? []),
    ];
    diagnostics.push(...checkExternalIncludes(file, tree, includeRules, domain));
  }

  if (isRuleEnabled(config, 'arch/banned-base-classes')) {
    const baseRules = config.cppBoundaries?.bannedBaseClasses ?? [];
    diagnostics.push(...checkBannedBaseClasses(file, content, tree, baseRules, domain));
  }

  if (isRuleEnabled(config, 'arch/banned-cpp-apis')) {
    const apiRules = config.cppBoundaries?.bannedApis ?? [];
    diagnostics.push(...checkBannedApis(file, tree, apiRules, domain));
  }

  return diagnostics;
}
