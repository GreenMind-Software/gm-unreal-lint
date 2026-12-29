import { isRuleEnabled, type GmLintConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { SyntaxNode, SyntaxTree } from '../parser.ts';

const BANNER_RE = /(?:^|\s)([=\-*~#]{5,})/;
const DIRECTIVE_RE =
  /^\s*(?:\/\/|\/\*)\s*(?:SAFETY:|NOLINT|clang-format|gm-lint-disable|PRAGMA_DISABLE|PRAGMA_ENABLE|UE_ENABLE|@ts-|SPDX-License-Identifier:|Copyright\b)/i;
const UE_MACRO_LINE_RE =
  /^\s*(?:UCLASS|USTRUCT|UENUM|UINTERFACE|UPROPERTY|UFUNCTION|UDELEGATE|DECLARE_DYNAMIC_MULTICAST_DELEGATE|DECLARE_MULTICAST_DELEGATE|DECLARE_DELEGATE|UMETA)\b/;
const TODO_RE = /\b(?:TODO|FIXME|HACK|XXX)\b/;
const HISTORY_RE = /\b(?:used to|previously|formerly|legacy hack)\b/i;
const COMMENTED_CODE_RE =
  /^\s*\/\/\s*(?:if\s*\(|for\s*\(|while\s*\(|return\b|UE_LOG\s*\(|check\s*\(|ensure\s*\(|#include\b|UPROPERTY\s*\(|UFUNCTION\s*\(|[A-Za-z_]\w*(?:->|\.)\w+\s*\([^)]*\)\s*;)/;

function collectComments(tree: SyntaxTree): SyntaxNode[] {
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

interface CommentBlock {
  startLine: number;
  endLine: number;
  startCol: number;
  text: string;
  isDocStyle: boolean;
}

function groupCommentBlocks(comments: SyntaxNode[]): CommentBlock[] {
  const blocks: CommentBlock[] = [];
  for (const node of comments) {
    const startLine = node.startPosition.row + 1;
    const endLine = node.endPosition.row + 1;
    const startCol = node.startPosition.column + 1;
    const text = node.text;
    const isDocStyle = text.startsWith('/**') || text.startsWith('///');

    const prev = blocks[blocks.length - 1];
    if (
      prev &&
      startLine === prev.endLine + 1 &&
      !text.startsWith('/*') &&
      !prev.text.endsWith('*/')
    ) {
      prev.endLine = endLine;
      prev.text += `\n${text}`;
      prev.isDocStyle = prev.isDocStyle || isDocStyle;
    } else {
      blocks.push({ startLine, endLine, startCol, text, isDocStyle });
    }
  }
  return blocks;
}

function isNextNonEmptyLineUeMacro(lines: string[], afterLine1Based: number): boolean {
  for (let i = afterLine1Based; i < lines.length; i++) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed === '') return false;
    if (UE_MACRO_LINE_RE.test(trimmed)) return true;
    if (/^[A-Z][A-Za-z0-9_]*\s*(?:=\s*[^,]+)?\s*(?:UMETA\s*\([^)]*\))?\s*,?$/.test(trimmed)) {
      return true;
    }
    return false;
  }
  return false;
}

function isNextNonEmptyLinePublicDecl(lines: string[], afterLine1Based: number): boolean {
  for (let i = afterLine1Based; i < lines.length; i++) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed === '') return false;
    return /^(?:class|struct|enum|template|using|namespace|virtual|static|FORCEINLINE|inline|[A-Z_][A-Za-z0-9_<>*&\s]+\s+[A-Za-z_]\w*\s*\()/.test(
      trimmed,
    );
  }
  return false;
}

export function checkCppComments(
  file: string,
  content: string,
  tree: SyntaxTree,
  config: GmLintConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const lines = content.split(/\r?\n/);
  const isHeader = file.endsWith('.h') || file.endsWith('.hpp');
  const isPublicHeader = isHeader && (file.includes('/Public/') || !file.includes('/Private/'));
  const comments = collectComments(tree);
  const blocks = groupCommentBlocks(comments);

  const ticketRe =
    config.ticketPrefixes.length > 0
      ? new RegExp(`\\b(?:${config.ticketPrefixes.join('|')})-\\d+\\b`)
      : null;

  for (const block of blocks) {
    const blockLines = block.text.split(/\r?\n/);
    const lineCount = block.endLine - block.startLine + 1;
    const isCopyright = block.startLine === 1 && /^\s*\/\/\s*Copyright\b/i.test(block.text);
    const isDirective = DIRECTIVE_RE.test(block.text);

    if (isCopyright || isDirective) {
      continue;
    }

    let reportedBanner = false;
    if (isRuleEnabled(config, 'cpp/no-banners') && BANNER_RE.test(block.text)) {
      diagnostics.push({
        file,
        line: block.startLine,
        column: block.startCol,
        rule: 'cpp/no-banners',
        message: 'Section-divider banner comments are disallowed.',
      });
      reportedBanner = true;
    }

    if (isRuleEnabled(config, 'cpp/no-ticket-or-todo')) {
      for (let i = 0; i < blockLines.length; i++) {
        const lineText = blockLines[i] ?? '';
        if (ticketRe?.test(lineText)) {
          diagnostics.push({
            file,
            line: block.startLine + i,
            column: block.startCol,
            rule: 'cpp/no-ticket-or-todo',
            message: 'Ticket references are disallowed in source comments.',
          });
        } else if (TODO_RE.test(lineText)) {
          diagnostics.push({
            file,
            line: block.startLine + i,
            column: block.startCol,
            rule: 'cpp/no-ticket-or-todo',
            message: 'TODO/FIXME/HACK comments are disallowed in source code.',
          });
        } else if (HISTORY_RE.test(lineText)) {
          diagnostics.push({
            file,
            line: block.startLine + i,
            column: block.startCol,
            rule: 'cpp/no-ticket-or-todo',
            message: 'Historical narration ("used to"/"previously") belongs in docs/, not comments.',
          });
        }
      }
    }

    if (isRuleEnabled(config, 'cpp/no-commented-out-code')) {
      const codeLikeLines = blockLines.filter((l) => COMMENTED_CODE_RE.test(l));
      if (codeLikeLines.length > 0) {
        diagnostics.push({
          file,
          line: block.startLine,
          column: block.startCol,
          rule: 'cpp/no-commented-out-code',
          message: 'Commented-out code is disallowed; remove it (git keeps history).',
        });
        continue;
      }
    }

    const isUeTooltip = isHeader && isNextNonEmptyLineUeMacro(lines, block.endLine);
    const isContractDoc =
      isPublicHeader && block.isDocStyle && isNextNonEmptyLinePublicDecl(lines, block.endLine);

    if (isUeTooltip || isContractDoc) {
      if (isRuleEnabled(config, 'cpp/max-comment-length') && lineCount > config.maxCommentLines) {
        diagnostics.push({
          file,
          line: block.startLine,
          column: block.startCol,
          rule: 'cpp/max-comment-length',
          message: `Comment block is ${lineCount} lines (max ${config.maxCommentLines}). Move long notes to docs/.`,
        });
      }
      continue;
    }

    if (!reportedBanner && isRuleEnabled(config, 'cpp/no-inline-comments')) {
      diagnostics.push({
        file,
        line: block.startLine,
        column: block.startCol,
        rule: 'cpp/no-inline-comments',
        message:
          'Only UE editor tooltips, public contract doc comments, copyright headers, and SAFETY/linter directives are allowed.',
      });
    }
  }

  return diagnostics;
}
