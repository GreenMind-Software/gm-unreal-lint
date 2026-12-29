import { isRuleEnabled, type GmLintConfig, type ModuleConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';

const REFLECTION_MACRO_RE = /^\s*(UCLASS|USTRUCT|UENUM|UPROPERTY|UFUNCTION)\s*\((.*)\)\s*$/;
const CATEGORY_RE = /\bCategory\s*=\s*"([^"]+)"/;
const RAW_UOBJECT_PTR_RE =
  /^\s*(?:const\s+)?(?:class\s+)?([UA][A-Z][A-Za-z0-9_]*)\s*\*\s+([A-Za-z_]\w*)/;
const RPC_FUNC_RE = /^\s*(?:virtual\s+)?(?:[\w:<>,\s*&]+?)\s+([A-Za-z_]\w*)\s*\(/;
const TYPE_DECL_RE = /^\s*(?:class|struct)\s+(?:([A-Z0-9_]+_API)\s+)?([UAFIS][A-Za-z0-9_]*)\b/;

function hasPrecedingComment(lines: string[], macroLineIdx: number): boolean {
  let i = macroLineIdx - 1;
  if (i < 0) return false;
  const prev = (lines[i] ?? '').trim();
  return prev.startsWith('//') || prev.endsWith('*/') || prev.startsWith('*');
}

function collectMacroSpan(lines: string[], startIdx: number): { text: string; endIdx: number } {
  let text = lines[startIdx] ?? '';
  let depth = 0;
  let started = false;
  let endIdx = startIdx;

  for (let i = startIdx; i < Math.min(lines.length, startIdx + 12); i++) {
    const line = lines[i] ?? '';
    if (i > startIdx) text += ` ${line.trim()}`;
    for (const ch of line) {
      if (ch === '(') {
        depth++;
        started = true;
      } else if (ch === ')') {
        depth--;
      }
    }
    endIdx = i;
    if (started && depth <= 0) break;
  }
  return { text, endIdx };
}

function nextCodeLine(lines: string[], afterIdx: number): { line: string; idx: number } | null {
  for (let i = afterIdx + 1; i < Math.min(lines.length, afterIdx + 5); i++) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('/*')) continue;
    return { line: trimmed, idx: i };
  }
  return null;
}

export function checkUeMacrosInHeader(
  file: string,
  content: string,
  config: GmLintConfig,
  mod?: ModuleConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const lines = content.split(/\r?\n/);
  const isPublicHeader = mod ? file.includes(`/${mod.name}/Public/`) : file.includes('/Public/');
  const expectedApiMacro = mod?.apiMacro ?? (mod ? `${mod.name.toUpperCase()}_API` : undefined);
  const isTestModule = mod?.kind === 'tests';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const macroStart = line.match(/^\s*(UCLASS|USTRUCT|UENUM|UPROPERTY|UFUNCTION)\s*\(/);
    if (!macroStart?.[1]) continue;

    const macroKind = macroStart[1];
    const { text: macroText, endIdx } = collectMacroSpan(lines, i);
    const lineNum = i + 1;

    if (
      config.requireEditorTooltips &&
      !isTestModule &&
      isRuleEnabled(config, 'ue/require-editor-tooltip') &&
      (macroKind === 'UPROPERTY' || macroKind === 'UFUNCTION') &&
      !hasPrecedingComment(lines, i)
    ) {
      diagnostics.push({
        file,
        line: lineNum,
        column: 1,
        rule: 'ue/require-editor-tooltip',
        message: `${macroKind} must have an editor tooltip comment immediately above it.`,
      });
    }

    if (config.categoryRoot && isRuleEnabled(config, 'ue/category-prefix')) {
      const catMatch = macroText.match(CATEGORY_RE);
      if (catMatch?.[1]) {
        const category = catMatch[1];
        const isExempt = config.categoryExemptions.includes(category);
        const matchesRoot =
          category === config.categoryRoot || category.startsWith(`${config.categoryRoot}|`);
        if (!isExempt && !matchesRoot) {
          diagnostics.push({
            file,
            line: lineNum,
            column: 1,
            rule: 'ue/category-prefix',
            message: `Category "${category}" must start with "${config.categoryRoot}".`,
          });
        }
      }
    }

    const next = nextCodeLine(lines, endIdx);
    if (!next) continue;

    if (macroKind === 'UPROPERTY' && isRuleEnabled(config, 'ue/tobjectptr')) {
      const rawPtr = next.line.match(RAW_UOBJECT_PTR_RE);
      if (rawPtr?.[1] && !next.line.includes('TObjectPtr<')) {
        diagnostics.push({
          file,
          line: next.idx + 1,
          column: 1,
          rule: 'ue/tobjectptr',
          message: `UPROPERTY raw pointer "${rawPtr[1]}*" must use TObjectPtr<${rawPtr[1]}>.`,
        });
      }
    }

    if (macroKind === 'UFUNCTION' && isRuleEnabled(config, 'ue/rpc-naming')) {
      const fnMatch = next.line.match(RPC_FUNC_RE);
      const fnName = fnMatch?.[1];
      if (fnName) {
        if (/\bServer\b/.test(macroText) && !fnName.startsWith('ServerRpc_')) {
          diagnostics.push({
            file,
            line: next.idx + 1,
            column: 1,
            rule: 'ue/rpc-naming',
            message: `Server RPC "${fnName}" must be prefixed with "ServerRpc_".`,
          });
        } else if (/\bClient\b/.test(macroText) && !fnName.startsWith('OwningClientRpc_')) {
          diagnostics.push({
            file,
            line: next.idx + 1,
            column: 1,
            rule: 'ue/rpc-naming',
            message: `Client RPC "${fnName}" must be prefixed with "OwningClientRpc_".`,
          });
        } else if (/\bNetMulticast\b/.test(macroText) && !fnName.startsWith('MulticastRpc_')) {
          diagnostics.push({
            file,
            line: next.idx + 1,
            column: 1,
            rule: 'ue/rpc-naming',
            message: `Multicast RPC "${fnName}" must be prefixed with "MulticastRpc_".`,
          });
        }
      }
    }

    if (
      (macroKind === 'UCLASS' || macroKind === 'USTRUCT') &&
      isPublicHeader &&
      expectedApiMacro &&
      !isTestModule &&
      isRuleEnabled(config, 'ue/api-export')
    ) {
      const typeMatch = next.line.match(TYPE_DECL_RE);
      if (typeMatch && !typeMatch[1] && !/\bMinimalAPI\b/.test(macroText)) {
        diagnostics.push({
          file,
          line: next.idx + 1,
          column: 1,
          rule: 'ue/api-export',
          message: `Public ${macroKind} "${typeMatch[2]}" must be exported with ${expectedApiMacro}.`,
        });
      }
    }

    i = endIdx;
  }

  return diagnostics;
}

const AUTH_DEF_RE = /^(?:[A-Za-z_][\w:<>,\s*&]+?)\s+([A-Za-z_]\w*)::(Authoritative_[A-Za-z0-9_]+)\s*\(/;

export function checkAuthoritativeInSource(
  file: string,
  content: string,
  config: GmLintConfig,
): Diagnostic[] {
  if (!isRuleEnabled(config, 'ue/authoritative-check')) return [];
  const diagnostics: Diagnostic[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trimEnd().endsWith(';')) continue;
    const match = line.match(AUTH_DEF_RE);
    if (!match?.[1] || !match[2]) continue;

    const className = match[1];
    const fnName = match[2];
    if (className.includes('GameMode')) continue;

    let braceDepth = 0;
    let enteredBody = false;
    let bodyText = '';

    for (let j = i; j < lines.length; j++) {
      const cur = lines[j] ?? '';
      bodyText += `${cur}\n`;
      for (const ch of cur) {
        if (ch === '{') {
          braceDepth++;
          enteredBody = true;
        } else if (ch === '}') {
          braceDepth--;
        }
      }
      if (enteredBody && braceDepth <= 0) break;
    }

    if (enteredBody && !/\b(?:[A-Za-z_]*HasAuthority|[A-Za-z_]*EnsureAuthority|GetNetMode)\s*\(/.test(bodyText)) {
      diagnostics.push({
        file,
        line: i + 1,
        column: 1,
        rule: 'ue/authoritative-check',
        message: `${className}::${fnName} must verify authority via HasAuthority() or EnsureAuthority().`,
      });
    }
  }

  return diagnostics;
}
