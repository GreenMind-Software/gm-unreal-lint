#!/usr/bin/env bun
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG, loadConfig } from './config.ts';
import { formatDiagnostics, type OutputFormat } from './diagnostics.ts';
import { fixWorkspace } from './fixer.ts';
import { lintWorkspace } from './runner.ts';

const ALL_RULES: { id: string; description: string }[] = [
  { id: 'cpp/no-banners', description: 'Disallow section-divider banner comments in C++' },
  { id: 'cpp/no-ticket-or-todo', description: 'Disallow ticket IDs, TODO/FIXME, and history narration in C++ comments' },
  { id: 'cpp/no-commented-out-code', description: 'Disallow commented-out C++ code' },
  { id: 'cpp/max-comment-length', description: 'Limit C++ tooltip/contract comment blocks to maxCommentLines' },
  { id: 'cpp/no-inline-comments', description: 'Allow only UE tooltips, public contract docs, copyright, and directives' },
  { id: 'ue/require-editor-tooltip', description: 'Require editor tooltip comments above UPROPERTY and UFUNCTION' },
  { id: 'ue/category-prefix', description: 'Enforce configured Category root prefix on UE reflection macros' },
  { id: 'ue/tobjectptr', description: 'Require TObjectPtr<T> instead of raw UObject*/AActor* UPROPERTY pointers' },
  { id: 'ue/api-export', description: 'Require <MODULE>_API on public UCLASS and USTRUCT declarations' },
  { id: 'ue/rpc-naming', description: 'Enforce ServerRpc_/OwningClientRpc_/MulticastRpc_ prefixes on RPCs' },
  { id: 'ue/authoritative-check', description: 'Require HasAuthority()/EnsureAuthority() in Authoritative_* methods' },
  { id: 'ue/pragma-once', description: 'Require #pragma once in all C++ headers' },
  { id: 'ue/generated-h-last', description: 'Require .generated.h to be the last #include in headers' },
  { id: 'ue/rooted-includes', description: 'Disallow relative ../ or bare sibling includes for project headers' },
  { id: 'ue/no-using-namespace', description: 'Disallow file-scope using namespace' },
  { id: 'ue/no-anon-namespace-header', description: 'Disallow anonymous namespaces in header files' },
  { id: 'ue/build-cs-duplicate-dep', description: 'Disallow duplicate module dependencies in *.Build.cs' },
  { id: 'ue/build-cs-no-editor-dep-in-runtime', description: 'Disallow UnrealEd dependencies in runtime modules' },
  { id: 'ue/build-cs-module-boundaries', description: 'Enforce per-module bannedDeps in *.Build.cs' },
  { id: 'ue/uplugin-boundaries', description: 'Enforce plugin dependency and module kind boundaries in *.uplugin' },
  { id: 'naming/ue-type-prefix', description: 'Enforce U/A/I, F, E type prefixes and b prefix on bool UPROPERTYs' },
  { id: 'naming/module-prefix', description: 'Enforce configured module prefix on public headers' },
  { id: 'naming/pascal-case-acronyms', description: 'Enforce PascalCase acronyms (Ai, Ui, Eos, Eqs) in paths' },
  { id: 'naming/python-snake-case', description: 'Enforce snake_case filenames for Python files' },
  { id: 'naming/docs-kebab-case', description: 'Enforce lowercase kebab-case.md filenames inside docs/' },
  { id: 'arch/root-whitelist', description: 'Enforce whitelisted top-level files and directories' },
  { id: 'arch/module-structure', description: 'Enforce Public/<Module>/ + Private/ layout and dedicated *Tests modules' },
  { id: 'arch/no-grab-bag-dirs', description: 'Disallow Utils/, Helpers/, Misc/, Shared/ grab-bag directories' },
  { id: 'arch/slice-boundaries', description: 'Enforce Types -> Domain -> Ui include boundaries' },
  { id: 'arch/external-include-boundaries', description: 'Enforce cross-module and external #include boundaries' },
  { id: 'arch/banned-base-classes', description: 'Disallow direct inheritance from configured raw base classes' },
  { id: 'arch/banned-cpp-apis', description: 'Disallow direct calls/references to configured C++ API symbols' },
  { id: 'python/no-comments', description: 'Disallow inline, banner, ticket, TODO, and commented-out code comments in Python' },
  { id: 'python/root-structure', description: 'Whitelist top-level entries inside toolsRoot and ban loose tools/*.py scripts' },
  { id: 'python/filename-casing', description: 'Enforce snake_case on Python files and directories under python.roots (excluding typings/)' },
  { id: 'python/no-milestone-names', description: 'Ban release/milestone tokens (ea01..ea99, pass1..pass9, sprint1..sprint99) in Python paths' },
  { id: 'python/no-direct-engine-boilerplate', description: 'Ban direct Unreal/Blender/PIL boilerplate calls in favor of gmtools helpers' },
  { id: 'python/no-globals-injection', description: 'Disallow dynamic globals()[...] = ... and globals().update(...) injection in Python' },
  { id: 'python/no-sys-path-mutation', description: 'Disallow sys.path.insert/append in Python' },
  { id: 'python/no-hardcoded-paths', description: 'Disallow hardcoded machine-specific paths in Python string literals' },
  { id: 'python/require-blender-ops-reason', description: 'Require # blender-ops: <reason> on bpy.ops.* calls under python.roots' },
  { id: 'python/no-unannotated-bpy-ops', description: 'Require # blender-ops: justification on bpy.ops.* calls' },
  { id: 'python/pipeline-entrypoint', description: 'Require if __name__ == "__main__": in non-__init__.py files inside pipelines/' },
  { id: 'python/recipe-contract', description: 'Require non-private modules inside recipes/ to export a module-level RECIPE instance' },
  { id: 'python/no-binary-artifacts', description: 'Disallow image/log artifacts in Python toolsRoot/roots and .npy outside data/' },
  { id: 'python/banned-dirs', description: 'Disallow utils/, helpers/, misc/, common/, shared/, lib/ directories in Python roots' },
  { id: 'python/no-any', description: 'Disallow typing.Any imports and Any type annotations in Python roots' },
  { id: 'python/import-boundaries', description: 'Enforce types/core/blender/unreal slice import boundaries in Python packages' },
  { id: 'python/slice-structure', description: 'Whitelist top-level slice subdirectories in configured Python packages' },
  { id: 'python/max-file-lines', description: 'Limit Python file line count under python.roots via python.maxFileLines' },
  { id: 'python/max-function-lines', description: 'Limit top-level Python function body line span under python.roots via python.maxFunctionLines' },
  { id: 'python/no-top-level-pipeline-exec', description: 'Disallow top-level control flow and standalone calls outside __main__ in pipelines/' },
  { id: 'python/no-inline-disable', description: 'Disallow inline lint/type-checker/formatter disable comments in Python files' },
  { id: 'hygiene/no-bom', description: 'Disallow UTF-8 BOM in source and doc files' },
  { id: 'hygiene/line-endings', description: 'Enforce LF line endings in source and doc files' },
  { id: 'hygiene/copyright-header', description: 'Enforce standardized line-1 copyright header in C++/.cs files' },
  { id: 'hygiene/doc-paths', description: 'Verify relative markdown links resolve to existing repository paths' },
  { id: 'hygiene/no-binary-bloat', description: 'Disallow committed .log, .npy, .pyc, .pyo artifacts' },
  { id: 'hygiene/banned-terms', description: 'Disallow configured internal/proprietary terms in source and doc files' },
  { id: 'hygiene/no-lint-disable', description: 'Disallow inline gm-lint-disable directives when banDisableDirectives is enabled' },
];

function printHelp(): void {
  console.log(`gm-unreal-lint — Tier-0 Unreal Engine C++ & Python/Blender Linter

Usage:
  gm-unreal-lint check [path] [--config <file>] [--format pretty|github|json]
  gm-unreal-lint init [path]
  gm-unreal-lint list-rules
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? 'check';

  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp();
    return;
  }

  if (cmd === 'list-rules') {
    for (const r of ALL_RULES) {
      console.log(`${r.id.padEnd(36)} ${r.description}`);
    }
    return;
  }

  if (cmd === 'init') {
    const targetDir = resolve(args[1] ?? '.');
    const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const configsDir = join(pkgRoot, 'configs');
    const filesToCopy = ['.clang-format', '.clang-tidy', '.editorconfig', '.gitattributes'];

    for (const f of filesToCopy) {
      const dest = join(targetDir, f);
      if (!existsSync(dest)) {
        copyFileSync(join(configsDir, f), dest);
        console.log(`Created ${f}`);
      }
    }

    const gmLintPath = join(targetDir, 'gm-lint.json');
    if (!existsSync(gmLintPath)) {
      writeFileSync(gmLintPath, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, 'utf8');
      console.log('Created gm-lint.json');
    }
    return;
  }

  if (cmd === 'fix') {
    const repoRoot = resolve(args[1] ?? '.');
    const config = loadConfig(repoRoot);
    const { filesModified } = await fixWorkspace(repoRoot, config);
    console.log(`gm-unreal-lint fix: updated ${filesModified} file(s)`);
    return;
  }

  if (cmd !== 'check') {
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(2);
  }

  let targetPath = '.';
  let configPath: string | undefined;
  let format: OutputFormat = 'pretty';

  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--config' && args[i + 1]) {
      configPath = args[++i];
    } else if (arg === '--format' && args[i + 1]) {
      const val = args[++i];
      if (val === 'pretty' || val === 'github' || val === 'json') {
        format = val;
      }
    } else if (!arg.startsWith('-')) {
      targetPath = arg;
    }
  }

  const repoRoot = resolve(targetPath);
  const config = loadConfig(repoRoot, configPath);
  const diagnostics = await lintWorkspace(repoRoot, config);
  console.log(formatDiagnostics(diagnostics, format));

  if (diagnostics.length > 0) {
    process.exit(1);
  }
}

await main();
