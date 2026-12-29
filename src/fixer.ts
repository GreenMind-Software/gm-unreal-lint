import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GmLintConfig } from './config.ts';
import { parseCpp, parsePython, type SyntaxNode } from './parser.ts';
import { checkCppComments } from './rules/cpp-comments.ts';
import { checkPythonFile } from './rules/python-rules.ts';
import { scanWorkspace } from './scanner.ts';

function collectCommentRangesToStrip(
  content: string,
  treeRoot: SyntaxNode,
  flaggedLines: Set<number>,
): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  const comments: SyntaxNode[] = [];
  const stack: SyntaxNode[] = [treeRoot];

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

  comments.sort((a, b) => a.startIndex - b.startIndex);
  let activeBlockEndLine = -1;
  for (const node of comments) {
    const startLine = node.startPosition.row + 1;
    const endLine = node.endPosition.row + 1;
    let hit = startLine === activeBlockEndLine + 1 && !node.text.startsWith('/*');
    if (!hit) {
      for (let l = startLine; l <= endLine; l++) {
        if (flaggedLines.has(l)) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      ranges.push({ start: node.startIndex, end: node.endIndex });
      activeBlockEndLine = node.text.endsWith('*/') ? -1 : endLine;
    } else {
      activeBlockEndLine = -1;
    }
  }

  ranges.sort((a, b) => b.start - a.start);
  return ranges;
}

function stripRangesCleanly(content: string, ranges: { start: number; end: number }[]): string {
  let out = content;
  for (const { start, end } of ranges) {
    let lineStart = start;
    while (lineStart > 0 && out[lineStart - 1] !== '\n') {
      lineStart--;
    }
    let lineEnd = end;
    while (lineEnd < out.length && out[lineEnd] !== '\n') {
      lineEnd++;
    }
    const beforeOnLine = out.slice(lineStart, start);
    const afterOnLine = out.slice(end, lineEnd);

    if (beforeOnLine.trim() === '' && afterOnLine.trim() === '') {
      const removeEnd = lineEnd < out.length && out[lineEnd] === '\n' ? lineEnd + 1 : lineEnd;
      out = out.slice(0, lineStart) + out.slice(removeEnd);
    } else {
      const trimmedBefore = beforeOnLine.replace(/[ \t]+$/, '');
      out = out.slice(0, lineStart) + trimmedBefore + afterOnLine + out.slice(lineEnd);
    }
  }
  return out.replace(/\n{3,}/g, '\n\n');
}

export async function fixWorkspace(
  repoRoot: string,
  config: GmLintConfig,
): Promise<{ filesModified: number }> {
  const workspace = scanWorkspace(repoRoot, config.ignore);
  let filesModified = 0;

  const textFiles = [
    ...workspace.cppHeaders,
    ...workspace.cppSources,
    ...workspace.buildCsFiles,
    ...workspace.pythonFiles,
    ...workspace.markdownFiles,
  ];

  for (const file of textFiles) {
    const full = join(repoRoot, file);
    const rawBuf = readFileSync(full);
    let content = rawBuf.toString('utf8');
    let changed = false;

    if (
      rawBuf.length >= 3 &&
      rawBuf[0] === 0xef &&
      rawBuf[1] === 0xbb &&
      rawBuf[2] === 0xbf
    ) {
      content = content.slice(1);
      changed = true;
    }

    if (content.includes('\r\n')) {
      content = content.replace(/\r\n/g, '\n');
      changed = true;
    }

    if (
      config.copyrightHeader &&
      (file.endsWith('.h') || file.endsWith('.cpp') || file.endsWith('.cs'))
    ) {
      const lines = content.split('\n');
      const firstLine = lines[0] ?? '';
      if (firstLine !== config.copyrightHeader) {
        if (
          /^\/\/\s*(?:Copyright|Fill out your copyright)/i.test(firstLine)
        ) {
          lines[0] = config.copyrightHeader;
        } else {
          lines.unshift(config.copyrightHeader);
        }
        content = lines.join('\n');
        changed = true;
      }
    }

    if (file.endsWith('.h') || file.endsWith('.hpp') || file.endsWith('.cpp') || file.endsWith('.cc')) {
      const tree = await parseCpp(content);
      const commentDiags = checkCppComments(file, content, tree, config).filter(
        (d) =>
          d.rule === 'cpp/no-inline-comments' ||
          d.rule === 'cpp/no-banners' ||
          d.rule === 'cpp/no-commented-out-code',
      );
      if (commentDiags.length > 0) {
        const flaggedLines = new Set<number>();
        for (const d of commentDiags) {
          flaggedLines.add(d.line);
        }
        const ranges = collectCommentRangesToStrip(content, tree.rootNode, flaggedLines);
        if (ranges.length > 0) {
          const next = stripRangesCleanly(content, ranges);
          if (next !== content) {
            content = next;
            changed = true;
          }
        }
      }
    } else if (file.endsWith('.py')) {
      const tree = await parsePython(content);
      const pyDiags = checkPythonFile(file, content, tree, config).filter(
        (d) => d.rule === 'python/no-comments',
      );
      if (pyDiags.length > 0) {
        const flaggedLines = new Set(pyDiags.map((d) => d.line));
        const ranges = collectCommentRangesToStrip(content, tree.rootNode, flaggedLines);
        if (ranges.length > 0) {
          const next = stripRangesCleanly(content, ranges);
          if (next !== content) {
            content = next;
            changed = true;
          }
        }
      }
    }

    if (changed) {
      writeFileSync(full, content, 'utf8');
      filesModified++;
    }
  }

  return { filesModified };
}
