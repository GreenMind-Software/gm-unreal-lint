export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  rule: string;
  message: string;
}

export type OutputFormat = 'pretty' | 'github' | 'json';

const DISABLE_NEXT_LINE_RE = /gm-lint-disable-next-line\s+([a-z0-9/*,-]+)/i;
const DISABLE_FILE_RE = /gm-lint-disable-file\s+([a-z0-9/*,-]+)/i;

export function parseSuppressions(content: string): {
  fileDisabled: Set<string>;
  lineDisabled: Map<number, Set<string>>;
} {
  const fileDisabled = new Set<string>();
  const lineDisabled = new Map<number, Set<string>>();
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const fileMatch = line.match(DISABLE_FILE_RE);
    if (fileMatch?.[1]) {
      for (const r of fileMatch[1].split(',').map((s) => s.trim())) {
        if (r) fileDisabled.add(r);
      }
    }
    const nextMatch = line.match(DISABLE_NEXT_LINE_RE);
    if (nextMatch?.[1]) {
      const targetLine = i + 2;
      const set = lineDisabled.get(targetLine) ?? new Set<string>();
      for (const r of nextMatch[1].split(',').map((s) => s.trim())) {
        if (r) set.add(r);
      }
      lineDisabled.set(targetLine, set);
    }
  }

  return { fileDisabled, lineDisabled };
}

export function isSuppressed(
  suppressions: { fileDisabled: Set<string>; lineDisabled: Map<number, Set<string>> },
  rule: string,
  line: number,
): boolean {
  if (suppressions.fileDisabled.has('*') || suppressions.fileDisabled.has(rule)) {
    return true;
  }
  const lineSet = suppressions.lineDisabled.get(line);
  if (lineSet && (lineSet.has('*') || lineSet.has(rule))) {
    return true;
  }
  return false;
}

export function formatDiagnostics(diagnostics: Diagnostic[], format: OutputFormat): string {
  if (format === 'json') {
    return JSON.stringify(diagnostics, null, 2);
  }
  if (format === 'github') {
    return diagnostics
      .map((d) => `::error file=${d.file},line=${d.line},col=${d.column},title=${d.rule}::${d.message}`)
      .join('\n');
  }
  if (diagnostics.length === 0) {
    return 'gm-unreal-lint: 0 errors';
  }
  const lines = diagnostics.map(
    (d) => `${d.file}:${d.line}:${d.column} [${d.rule}] ${d.message}`,
  );
  lines.push(`\ngm-unreal-lint: ${diagnostics.length} error(s) found`);
  return lines.join('\n');
}
