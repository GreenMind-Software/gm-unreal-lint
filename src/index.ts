export { DEFAULT_CONFIG, DEFAULT_SLICE_RULES, isRuleEnabled, loadConfig } from './config.ts';
export type { GmLintConfig, ModuleConfig, SliceRule } from './config.ts';
export { formatDiagnostics, isSuppressed, parseSuppressions } from './diagnostics.ts';
export type { Diagnostic, OutputFormat } from './diagnostics.ts';
export { lintWorkspace } from './runner.ts';
