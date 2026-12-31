import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface SliceRule {
  /** Role name for diagnostics (e.g. "types", "domain", "ui", "editor", "tests"). */
  role: string;
  /** Path patterns relative to module root matching this slice (e.g. "*Types", "Types", "*Ui", "Ui"). */
  folderPatterns: string[];
  /** Roles this slice is allowed to include from. */
  allowedDeps: string[];
}

export interface ModuleConfig {
  /** Unreal module name (e.g. "GmPlatform", "GmCommon", "GmGs", "GmDoi"). */
  name: string;
  /** Path to the module directory relative to repo root (e.g. "Source/GmPlatform" or "GmGs"). */
  path: string;
  /** Module kind: runtime, editor, developer, tests. */
  kind: 'runtime' | 'editor' | 'developer' | 'tests';
  /** Required prefix for public headers and types (e.g. "GmPlatform", "Gm", "GmGs", "GmDoi"). */
  symbolPrefix?: string;
  /** Required API export macro (e.g. "GMPLATFORM_API"). Auto-derived as UPPER(name)_API if omitted. */
  apiMacro?: string;
  /** Whether to enforce Public/<Module>/ + Private/ layout. Defaults to true for runtime/editor. */
  requirePublicPrivate?: boolean;
  /** Header filenames exempt from the module symbol prefix (e.g. "GmGs.h"). */
  prefixExemptHeaders?: string[];
  /** Allowed top-level domain folders inside Public/<Module>/ and Private/. Empty means any valid PascalCase domain. */
  allowedDomains?: string[];
  /** Module dependency names/patterns disallowed in this module's *.Build.cs (e.g. ["HTTP", "WebSockets", "RedpointEOS*"]). */
  bannedDeps?: string[];
  /** External #include patterns disallowed in this module (supports * wildcards). */
  bannedIncludes?: BannedIncludeRule[];
}

export interface BannedIncludeRule {
  /** Include path pattern with optional * wildcards (e.g. "Http.h", "GmPlatform/*"). */
  pattern: string;
  /** Optional explanation shown in diagnostics. */
  reason?: string;
  /** Domain folders inside the module allowed to use this include. */
  allowInDomains?: string[];
  /** File path patterns (relative to repo root) allowed to use this include. */
  allowInFiles?: string[];
}

export interface BannedBaseClassRule {
  /** Raw base class name disallowed from direct inheritance (e.g. "AAIController", "UUserWidget"). */
  base: string;
  /** Recommended abstraction to inherit instead (e.g. "AGmAiControllerBase"). */
  replacement: string;
  /** Domain folders allowed to inherit directly from this base. */
  allowInDomains?: string[];
  /** File path patterns allowed to inherit directly from this base. */
  allowInFiles?: string[];
  /** Specific derived class names allowed to inherit directly from this base. */
  allowClasses?: string[];
}

export interface BannedApiRule {
  /** Qualified or unqualified C++ symbol banned in source/headers (e.g. "FHttpModule::Get"). */
  symbol: string;
  /** Recommended replacement API or module. */
  replacement?: string;
  /** Domain folders allowed to call this API. */
  allowInDomains?: string[];
  /** File path patterns allowed to call this API. */
  allowInFiles?: string[];
}

export interface CppBoundaryConfig {
  /** External #include patterns banned across all non-test modules. */
  bannedIncludes?: BannedIncludeRule[];
  /** Raw base classes banned from direct inheritance across non-test modules. */
  bannedBaseClasses?: BannedBaseClassRule[];
  /** C++ API symbols banned across non-test modules. */
  bannedApis?: BannedApiRule[];
}

export interface UpluginConfig {
  /** Plugin name patterns disallowed in *.uplugin Plugins array. */
  bannedPlugins?: string[];
  /** If non-empty, every non-optional plugin in *.uplugin Plugins array must match one of these patterns. */
  allowedPlugins?: string[];
  /** Plugin name patterns that must declare "Optional": true when present in *.uplugin. */
  optionalPlugins?: string[];
  /** When true, verify each *.uplugin module Type matches its configured ModuleConfig.kind. */
  checkModuleKinds?: boolean;
}

export interface BannedTermRule {
  /** Substring term disallowed in source/doc files (e.g. internal project or game names). */
  term: string;
  /** Match case-insensitively (defaults to true). */
  caseInsensitive?: boolean;
  /** Optional explanation shown in diagnostics. */
  reason?: string;
  /** File path patterns exempt from this term check. */
  allowInFiles?: string[];
}

export interface PythonPackageConfig {
  /** Python package name (e.g. "gmtools", "gmlayers"). */
  name: string;
  /** Path to the package directory relative to repo root (e.g. "tools/gmtools"). */
  path: string;
  /** Optional per-package override for allowed top-level subdirectories. */
  allowedPackageDirs?: string[];
}

export interface PythonConfig {
  /** Python root directories relative to repo root (e.g. ["tools", "Tools/Layers"]). Falls back to top-level pythonRoots if omitted. */
  roots?: string[];
  /** Primary tools root directory (e.g. "tools") for root-structure and binary-artifact checks. */
  toolsRoot?: string;
  /** Whitelisted top-level entries inside toolsRoot (e.g. ["pyproject.toml", "uv.lock", "typings", "data", "scripts", "README.md"]). */
  allowedRootEntries?: string[];
  /** Python packages to check for slice structure and import boundaries (repo-relative paths or package config objects). */
  packages?: (string | PythonPackageConfig)[];
  /** Banned grab-bag directory names inside Python roots (e.g. ["utils", "helpers", "misc", "common", "shared", "lib"]). */
  bannedDirs?: string[];
  /** Whitelisted top-level subdirectories inside configured Python packages. */
  allowedPackageDirs?: string[];
  /** Enforce snake_case on Python files and directories under python.roots (default true when python config is present). */
  enforceSnakeCase?: boolean;
  /** Ban direct Unreal/Blender/PIL engine boilerplate in game repos consuming gmtools. */
  banDirectEngineBoilerplate?: boolean;
  /** Ban sys.path.insert/append mutations in Python files under python.roots. */
  banSysPathMutation?: boolean;
  /** Ban hardcoded machine-specific absolute paths in string literals under python.roots. */
  banHardcodedPaths?: boolean;
  /** Require "# blender-ops: <reason>" on bpy.ops.* calls under python.roots. */
  requireBlenderOpsReason?: boolean;
  /** Require `if __name__ == "__main__":` entrypoint in non-__init__.py files inside pipelines/ directories. */
  requirePipelineEntrypoint?: boolean;
  /** Require non-private `.py` modules inside `recipes/` directories to export a module-level `RECIPE` assignment. */
  enforceRecipeContract?: boolean;
  /** Optional filename/glob or repo-relative path patterns excluded from `python/recipe-contract` (e.g. `["shell_styles.py", "*_styles.py"]`). */
  recipeContractExclude?: string[];
  /** Ban image/log artifacts inside toolsRoot/roots and .npy files outside data/. */
  banBinaryArtifacts?: boolean;
  /** Maximum allowed line count per Python file under python.roots (0 or omitted disables). */
  maxFileLines?: number;
  /** Maximum allowed line span per top-level Python function under python.roots (0 or omitted disables). */
  maxFunctionLines?: number;
  /** Ban top-level control flow (for/while/with/try) and standalone calls outside `if __name__ == "__main__":` in pipelines/ modules. */
  banTopLevelPipelineExec?: boolean;
  /** Ban inline linter/type-checker/formatter disable comments (`# noqa`, `# type: ignore`, `# pyright: ignore`, `# gm-lint-disable`, `# fmt: off`, etc.) in Python files and disable `# gm-lint-disable` suppressions for Python. */
  banInlineDisables?: boolean;
}

export interface GmLintConfig {
  /** Studio / project display name. */
  name: string;
  /** Required root prefix for Unreal UPROPERTY/UFUNCTION Category metadata (e.g. "GreenMind|Platform"). */
  categoryRoot: string;
  /** Exact category names exempt from categoryRoot (e.g. UE StateTree required categories). */
  categoryExemptions: string[];
  /** Required line-1 copyright header for C++/.cs files. Set to "" to disable. */
  copyrightHeader: string;
  /** Maximum consecutive comment lines allowed for tooltips/contract docs. */
  maxCommentLines: number;
  /** Issue-tracker prefixes banned in comments and docs (e.g. ["GREEN", "VW", "DOI"]). */
  ticketPrefixes: string[];
  /** Require editor tooltip comments above UCLASS/USTRUCT/UENUM/UPROPERTY/UFUNCTION. */
  requireEditorTooltips: boolean;
  /** Enforce PascalCase acronyms in C++ file and directory names (Ai, Ui, Eos, Eqs). */
  pascalCaseAcronyms: boolean;
  /** Known acronyms to normalize when pascalCaseAcronyms is true. */
  acronyms: string[];
  /** Banned grab-bag directory names inside modules (e.g. Utils, Helpers, Misc, Shared). */
  bannedDirectories: string[];
  /** Whitelisted root files (exact names or glob-like prefixes). Empty disables root file check. */
  allowedRootFiles: string[];
  /** Whitelisted root directories. Empty disables root dir check. */
  allowedRootDirs: string[];
  /** Unreal modules in this repo. */
  modules: ModuleConfig[];
  /** Domain slice import rules (types -> domain -> ui separation). */
  sliceRules: SliceRule[];
  /** Python root directories relative to repo root (e.g. ["tools"]). */
  pythonRoots: string[];
  /** Optional Python architecture & boundary linting configuration. */
  python?: PythonConfig;
  /** Optional C++ cross-module include, base-class, and API boundary rules. */
  cppBoundaries?: CppBoundaryConfig;
  /** Optional .uplugin dependency and module-kind boundary rules. */
  uplugin?: UpluginConfig;
  /** Optional banned terms (e.g. internal project/game names in public-facing plugins). */
  bannedTerms?: BannedTermRule[];
  /** Whether to enforce doc-paths verification on markdown files. */
  checkDocPaths: boolean;
  /** When true, disallow inline gm-lint-disable directives in all scanned files. */
  banDisableDirectives?: boolean;
  /** Directories or path prefixes to ignore completely. */
  ignore: string[];
  /** Rule severity overrides: "error" | "off". */
  rules: Record<string, 'error' | 'off'>;
}

export const DEFAULT_PYTHON_BANNED_DIRS: string[] = [
  'utils',
  'helpers',
  'misc',
  'common',
  'shared',
  'lib',
];

export const DEFAULT_PYTHON_ALLOWED_PACKAGE_DIRS: string[] = [
  'types',
  'core',
  'blender',
  'unreal',
  'imaging',
  'audio',
  'layers',
  'recipes',
  'pipelines',
  'tests',
];

export const DEFAULT_SLICE_RULES: SliceRule[] = [
  {
    role: 'types',
    folderPatterns: ['Types', '*Types', 'ConfigTypes'],
    allowedDeps: ['types'],
  },
  {
    role: 'domain',
    folderPatterns: ['*'],
    allowedDeps: ['types', 'domain'],
  },
  {
    role: 'ui',
    folderPatterns: ['*Ui', 'CommonUi'],
    allowedDeps: ['types', 'domain', 'ui'],
  },
];

export const DEFAULT_CONFIG: GmLintConfig = {
  name: 'unreal-project',
  categoryRoot: '',
  categoryExemptions: ['Context', 'Input', 'Parameter', 'Output'],
  copyrightHeader: '',
  maxCommentLines: 10,
  ticketPrefixes: ['GREEN', 'VW', 'DOI', 'GM', 'JIRA'],
  requireEditorTooltips: true,
  pascalCaseAcronyms: true,
  acronyms: ['AI', 'UI', 'EOS', 'EQS', 'HUD', 'PCG', 'SFX', 'VFX', 'API', 'HTTP', 'JSON', 'URL', 'ID'],
  bannedDirectories: ['Utils', 'Helpers', 'Misc', 'Shared', 'CommonUtils'],
  allowedRootFiles: [],
  allowedRootDirs: [],
  modules: [],
  sliceRules: DEFAULT_SLICE_RULES,
  pythonRoots: [],
  checkDocPaths: true,
  ignore: [
    '.git',
    '.gm-unreal-lint',
    'Binaries',
    'DerivedDataCache',
    'Intermediate',
    'Saved',
    'node_modules',
    '.venv',
    '__pycache__',
    'HostProject/Binaries',
    'HostProject/Intermediate',
    'HostProject/Saved',
    'Content/Localization',
  ],
  rules: {},
};

export function loadConfig(repoRoot: string, configPath?: string): GmLintConfig {
  const target = configPath ? resolve(configPath) : join(repoRoot, 'gm-lint.json');
  if (!existsSync(target)) {
    return { ...DEFAULT_CONFIG };
  }
  const raw = JSON.parse(readFileSync(target, 'utf8')) as Partial<GmLintConfig>;
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    categoryExemptions: raw.categoryExemptions ?? DEFAULT_CONFIG.categoryExemptions,
    ticketPrefixes: raw.ticketPrefixes ?? DEFAULT_CONFIG.ticketPrefixes,
    acronyms: raw.acronyms ?? DEFAULT_CONFIG.acronyms,
    bannedDirectories: raw.bannedDirectories ?? DEFAULT_CONFIG.bannedDirectories,
    sliceRules: raw.sliceRules ?? DEFAULT_CONFIG.sliceRules,
    ignore: [...new Set([...DEFAULT_CONFIG.ignore, ...(raw.ignore ?? [])])],
    rules: { ...DEFAULT_CONFIG.rules, ...(raw.rules ?? {}) },
  };
}

export function isRuleEnabled(config: GmLintConfig, ruleId: string): boolean {
  return config.rules[ruleId] !== 'off';
}
