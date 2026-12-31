import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG, type GmLintConfig } from '../src/config.ts';
import { checkBuildCs } from '../src/rules/ue-build-cs.ts';
import { lintWorkspace } from '../src/runner.ts';

describe('hygiene/no-lint-disable and Target.bBuildEditor guard', () => {
  test('flags gm-lint-disable directives when banDisableDirectives is true', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-lint-nodisable-'));
    try {
      mkdirSync(join(dir, 'Source', 'Sample', 'Private'), { recursive: true });
      writeFileSync(
        join(dir, 'Source', 'Sample', 'Private', 'Sample.cpp'),
        '// Copyright Test.\n// gm-lint-disable-next-line ue/no-using-namespace\nusing namespace Foo;\n',
      );
      const cfg: GmLintConfig = {
        ...DEFAULT_CONFIG,
        copyrightHeader: '// Copyright Test.',
        banDisableDirectives: true,
        allowedRootDirs: ['Source'],
        modules: [{ name: 'Sample', path: 'Source/Sample', kind: 'runtime', requirePublicPrivate: false }],
        ignore: [],
      };
      const diags = await lintWorkspace(dir, cfg);
      expect(diags.some((d) => d.rule === 'hygiene/no-lint-disable')).toBe(true);
      expect(diags.some((d) => d.rule === 'ue/no-using-namespace')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('flags NOLINT and clang-format off directives in C++ when banDisableDirectives is true', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-lint-nolint-'));
    try {
      mkdirSync(join(dir, 'Source', 'Sample', 'Private'), { recursive: true });
      writeFileSync(
        join(dir, 'Source', 'Sample', 'Private', 'Sample.cpp'),
        '// Copyright Test.\n// clang-format off\nint X = 1; // NOLINT\n// NOLINTNEXTLINE\nint Y = 2;\n',
      );
      const cfg: GmLintConfig = {
        ...DEFAULT_CONFIG,
        copyrightHeader: '// Copyright Test.',
        banDisableDirectives: true,
        allowedRootDirs: ['Source'],
        modules: [{ name: 'Sample', path: 'Source/Sample', kind: 'runtime', requirePublicPrivate: false }],
        ignore: [],
      };
      const diags = await lintWorkspace(dir, cfg);
      const disableDiags = diags.filter((d) => d.rule === 'hygiene/no-lint-disable');
      expect(disableDiags.length).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('allows UnrealEd inside if (Target.bBuildEditor) but flags unguarded UnrealEd', () => {
    const mod = { name: 'Sample', path: 'Source/Sample', kind: 'runtime' as const };
    const guarded = `
      public class Sample : ModuleRules {
        public Sample(ReadOnlyTargetRules Target) : base(Target) {
          if (Target.bBuildEditor) {
            PrivateDependencyModuleNames.Add("UnrealEd");
          }
        }
      }
    `;
    const unguarded = `
      public class Sample : ModuleRules {
        public Sample(ReadOnlyTargetRules Target) : base(Target) {
          PrivateDependencyModuleNames.Add("UnrealEd");
        }
      }
    `;
    expect(checkBuildCs('Sample.Build.cs', guarded, DEFAULT_CONFIG, mod)).toEqual([]);
    const errs = checkBuildCs('Sample.Build.cs', unguarded, DEFAULT_CONFIG, mod);
    expect(errs.some((d) => d.rule === 'ue/build-cs-no-editor-dep-in-runtime')).toBe(true);
  });
});
