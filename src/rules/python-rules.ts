import { posix } from 'node:path';
import { isRuleEnabled, type GmLintConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { SyntaxNode, SyntaxTree } from '../parser.ts';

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

  return diagnostics;
}
