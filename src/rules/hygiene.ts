import { existsSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { isRuleEnabled, type GmLintConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';

const TEXT_LF_EXTENSIONS = ['.h', '.hpp', '.cpp', '.cc', '.py', '.md', '.mdx', '.json', '.yml', '.yaml', '.toml'];
const DOCS_KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const BANNED_BINARY_EXTENSIONS = ['.log', '.npy', '.pyc', '.pyo'];
const MD_LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;

export function checkFileHygiene(
  file: string,
  rawBuffer: Buffer,
  content: string,
  config: GmLintConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  if (isRuleEnabled(config, 'hygiene/no-bom')) {
    if (
      rawBuffer.length >= 3 &&
      rawBuffer[0] === 0xef &&
      rawBuffer[1] === 0xbb &&
      rawBuffer[2] === 0xbf
    ) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'hygiene/no-bom',
        message: 'UTF-8 BOM is disallowed; save as UTF-8 without BOM.',
      });
    }
  }

  if (
    isRuleEnabled(config, 'hygiene/line-endings') &&
    TEXT_LF_EXTENSIONS.some((ext) => file.endsWith(ext))
  ) {
    if (content.includes('\r\n')) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'hygiene/line-endings',
        message: 'CRLF line endings are disallowed for source/doc files; use LF.',
      });
    }
  }

  if (
    config.copyrightHeader &&
    isRuleEnabled(config, 'hygiene/copyright-header') &&
    (file.endsWith('.h') || file.endsWith('.cpp') || file.endsWith('.cs'))
  ) {
    const firstLine = (content.split(/\r?\n/)[0] ?? '').replace(/^\uFEFF/, '');
    if (firstLine !== config.copyrightHeader) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'hygiene/copyright-header',
        message: `Line 1 must match copyright header: "${config.copyrightHeader}".`,
      });
    }
  }

  if (
    isRuleEnabled(config, 'naming/docs-kebab-case') &&
    file.startsWith('docs/') &&
    file.endsWith('.md')
  ) {
    const baseName = posix.basename(file);
    if (baseName !== 'README.md' && !DOCS_KEBAB_RE.test(baseName)) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'naming/docs-kebab-case',
        message: `Doc filename "${baseName}" inside docs/ must be lowercase kebab-case.md.`,
      });
    }
  }

  return diagnostics;
}

export function checkBinaryBloat(allFiles: string[], config: GmLintConfig): Diagnostic[] {
  if (!isRuleEnabled(config, 'hygiene/no-binary-bloat')) return [];
  const diagnostics: Diagnostic[] = [];

  for (const file of allFiles) {
    if (BANNED_BINARY_EXTENSIONS.some((ext) => file.endsWith(ext))) {
      if (file.endsWith('.npy') && file.split('/').includes('data')) {
        continue;
      }
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'hygiene/no-binary-bloat',
        message: `Generated/binary artifact "${file}" should not be committed to git.`,
      });
    }
  }

  return diagnostics;
}

export function checkMarkdownDocPaths(
  repoRoot: string,
  file: string,
  content: string,
  config: GmLintConfig,
): Diagnostic[] {
  if (!config.checkDocPaths || !isRuleEnabled(config, 'hygiene/doc-paths')) return [];
  const diagnostics: Diagnostic[] = [];
  const lines = content.split(/\r?\n/);
  const fileDir = dirname(join(repoRoot, file));

  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    for (const match of line.matchAll(MD_LINK_RE)) {
      const rawTarget = (match[1] ?? '').trim();
      if (
        !rawTarget ||
        rawTarget.startsWith('http://') ||
        rawTarget.startsWith('https://') ||
        rawTarget.startsWith('mailto:') ||
        rawTarget.startsWith('#') ||
        rawTarget.includes('*') ||
        rawTarget.includes('<')
      ) {
        continue;
      }

      const pathOnly = rawTarget.split('#')[0]?.split('?')[0] ?? '';
      if (!pathOnly) continue;

      const resolved = pathOnly.startsWith('/')
        ? join(repoRoot, pathOnly.slice(1))
        : join(fileDir, pathOnly);

      if (!existsSync(resolved)) {
        diagnostics.push({
          file,
          line: i + 1,
          column: (match.index ?? 0) + 1,
          rule: 'hygiene/doc-paths',
          message: `Broken markdown link target "${rawTarget}" does not exist on disk.`,
        });
      }
    }
  }

  return diagnostics;
}

function matchesGlob(value: string, pattern: string): boolean {
  if (pattern === '*') return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(value);
}

export function checkBannedTerms(
  file: string,
  content: string,
  config: GmLintConfig,
): Diagnostic[] {
  if (
    !config.bannedTerms ||
    config.bannedTerms.length === 0 ||
    !isRuleEnabled(config, 'hygiene/banned-terms')
  ) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];
  const lines = content.split(/\r?\n/);

  for (const rule of config.bannedTerms) {
    if (!rule.term) continue;
    if (rule.allowInFiles?.some((pat) => matchesGlob(file, pat))) continue;

    const flags = rule.caseInsensitive === false ? 'g' : 'gi';
    const escaped = rule.term.replace(/[.+^${}()|[\]\\?*]/g, '\\$&');
    const re = new RegExp(escaped, flags);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      re.lastIndex = 0;
      const m = re.exec(line);
      if (m) {
        const suffix = rule.reason ? ` (${rule.reason})` : '';
        diagnostics.push({
          file,
          line: i + 1,
          column: m.index + 1,
          rule: 'hygiene/banned-terms',
          message: `Banned term "${rule.term}" is disallowed in this repository${suffix}.`,
        });
      }
    }
  }

  return diagnostics;
}
