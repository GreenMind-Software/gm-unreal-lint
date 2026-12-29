import { posix } from 'node:path';
import { isRuleEnabled, type GmLintConfig, type ModuleConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';

const BOOL_UPROPERTY_RE = /^\s*(?:uint8|bool)\s+([A-Za-z_]\w*)\s*(?::\s*1)?(?:\s*=|\s*;)/;
const UCLASS_DECL_RE = /^\s*class\s+(?:[A-Z0-9_]+_API\s+)?([A-Za-z_]\w*)\b/;
const USTRUCT_DECL_RE = /^\s*struct\s+(?:[A-Z0-9_]+_API\s+)?([A-Za-z_]\w*)\b/;
const UENUM_DECL_RE = /^\s*enum\s+(?:class\s+)?([A-Za-z_]\w*)\b/;

export function checkUeNaming(
  file: string,
  content: string,
  config: GmLintConfig,
  mod?: ModuleConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const isHeader = file.endsWith('.h') || file.endsWith('.hpp');
  const lines = content.split(/\r?\n/);

  if (config.pascalCaseAcronyms && isRuleEnabled(config, 'naming/pascal-case-acronyms')) {
    const segments = file.split('/');
    for (const seg of segments) {
      const stem = posix.basename(seg, posix.extname(seg));
      for (const acr of config.acronyms) {
        if (stem === acr || new RegExp(`(^|[^A-Z])${acr}([A-Z]|$)`).test(stem)) {
          const pascal = acr[0] + acr.slice(1).toLowerCase();
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            rule: 'naming/pascal-case-acronyms',
            message: `Path segment "${seg}" uses uppercase acronym "${acr}"; use PascalCase "${pascal}".`,
          });
          break;
        }
      }
    }
  }

  if (
    isHeader &&
    mod?.symbolPrefix &&
    mod.kind !== 'tests' &&
    isRuleEnabled(config, 'naming/module-prefix')
  ) {
    const isPublicHeader = file.includes(`/${mod.name}/Public/`) || !file.includes('/Private/');
    const baseName = posix.basename(file);
    const exempt = new Set([
      `${mod.name}.h`,
      `${mod.name}Module.h`,
      ...(mod.prefixExemptHeaders ?? []),
    ]);

    if (isPublicHeader && !exempt.has(baseName) && !baseName.startsWith(mod.symbolPrefix)) {
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        rule: 'naming/module-prefix',
        message: `Public header "${baseName}" must start with module prefix "${mod.symbolPrefix}".`,
      });
    }
  }

  if (!isHeader) return diagnostics;

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();

    if (/^UPROPERTY\s*\(/.test(line) && isRuleEnabled(config, 'naming/ue-type-prefix')) {
      let endIdx = i;
      let depth = 0;
      let started = false;
      for (let j = i; j < Math.min(lines.length, i + 10); j++) {
        for (const ch of lines[j] ?? '') {
          if (ch === '(') {
            depth++;
            started = true;
          } else if (ch === ')') depth--;
        }
        endIdx = j;
        if (started && depth <= 0) break;
      }
      const nextLine = (lines[endIdx + 1] ?? '').trim();
      const boolMatch = nextLine.match(BOOL_UPROPERTY_RE);
      if (boolMatch?.[1] && (nextLine.startsWith('bool ') || nextLine.includes(': 1'))) {
        const fieldName = boolMatch[1];
        if (!/^b[A-Z]/.test(fieldName)) {
          diagnostics.push({
            file,
            line: endIdx + 2,
            column: 1,
            rule: 'naming/ue-type-prefix',
            message: `Boolean UPROPERTY "${fieldName}" must use the UE "b" prefix (e.g. "b${fieldName[0]?.toUpperCase()}${fieldName.slice(1)}").`,
          });
        }
      }
    }

    if (isRuleEnabled(config, 'naming/ue-type-prefix')) {
      const nextLine = (lines[i + 1] ?? '').trim();
      if (/^UCLASS\s*\(/.test(line)) {
        const m = nextLine.match(UCLASS_DECL_RE);
        if (m?.[1] && !/^[UAI][A-Z]/.test(m[1])) {
          diagnostics.push({
            file,
            line: i + 2,
            column: 1,
            rule: 'naming/ue-type-prefix',
            message: `UCLASS "${m[1]}" must start with U, A, or I.`,
          });
        }
      } else if (/^USTRUCT\s*\(/.test(line)) {
        const m = nextLine.match(USTRUCT_DECL_RE);
        if (m?.[1] && !/^F[A-Z]/.test(m[1])) {
          diagnostics.push({
            file,
            line: i + 2,
            column: 1,
            rule: 'naming/ue-type-prefix',
            message: `USTRUCT "${m[1]}" must start with F.`,
          });
        }
      } else if (/^UENUM\s*\(/.test(line)) {
        const m = nextLine.match(UENUM_DECL_RE);
        if (m?.[1] && !/^E[A-Z]/.test(m[1])) {
          diagnostics.push({
            file,
            line: i + 2,
            column: 1,
            rule: 'naming/ue-type-prefix',
            message: `UENUM "${m[1]}" must start with E.`,
          });
        }
      }
    }
  }

  return diagnostics;
}
