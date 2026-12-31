import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_CONFIG, type GmLintConfig } from '../src/config.ts';
import { lintWorkspace } from '../src/runner.ts';

function withTempRepo(files: Record<string, string>, run: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'gm-unreal-lint-bounds-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return run(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

function makeConfig(overrides: Partial<GmLintConfig> = {}): GmLintConfig {
  return {
    ...DEFAULT_CONFIG,
    categoryRoot: 'Studio|Game',
    copyrightHeader: '// Copyright Studio. All Rights Reserved.',
    requireEditorTooltips: false,
    ...overrides,
  };
}

describe('C++, Build.cs, .uplugin, and hygiene boundary rules', () => {
  test('ue/build-cs-module-boundaries flags bannedDeps in AddRange and Add', async () => {
    await withTempRepo(
      {
        'Source/MyGame/MyGame.Build.cs': `// Copyright Studio. All Rights Reserved.
public class MyGame : ModuleRules
{
    public MyGame(ReadOnlyTargetRules Target) : base(Target)
    {
        PublicDependencyModuleNames.AddRange(new string[] { "Core", "HTTP", "RedpointEOSCore" });
        PrivateDependencyModuleNames.Add("WebSockets");
    }
}
`,
      },
      async (root) => {
        const config = makeConfig({
          modules: [
            {
              name: 'MyGame',
              path: 'Source/MyGame',
              kind: 'runtime',
              bannedDeps: ['HTTP', 'WebSockets', 'RedpointEOS*'],
            },
          ],
        });
        const diags = await lintWorkspace(root, config);
        const boundaryDiags = diags.filter((d) => d.rule === 'ue/build-cs-module-boundaries');
        expect(boundaryDiags).toHaveLength(3);
      },
    );
  });

  test('ue/uplugin-boundaries checks bannedPlugins, optionalPlugins, and module kinds', async () => {
    await withTempRepo(
      {
        'MyPlugin.uplugin': JSON.stringify(
          {
            FileVersion: 3,
            Modules: [
              { Name: 'MyCore', Type: 'Editor' },
            ],
            Plugins: [
              { Name: 'ForbiddenPlugin', Enabled: true },
              { Name: 'OptionalSdk', Enabled: true },
            ],
          },
          null,
          2,
        ),
      },
      async (root) => {
        const config = makeConfig({
          modules: [{ name: 'MyCore', path: 'Source/MyCore', kind: 'runtime' }],
          uplugin: {
            bannedPlugins: ['Forbidden*'],
            optionalPlugins: ['OptionalSdk'],
            checkModuleKinds: true,
          },
        });
        const diags = await lintWorkspace(root, config);
        const upluginDiags = diags.filter((d) => d.rule === 'ue/uplugin-boundaries');
        expect(upluginDiags).toHaveLength(3);
      },
    );
  });

  test('arch/external-include-boundaries enforces bannedIncludes and domain allowlists', async () => {
    await withTempRepo(
      {
        'Source/MyGame/Public/MyGame/Combat/MyGameCombat.h': `// Copyright Studio. All Rights Reserved.
#pragma once

#include "Http.h"
#include "PlatformSdk/PlatformClient.h"
`,
        'Source/MyGame/Public/MyGame/Online/MyGameOnline.h': `// Copyright Studio. All Rights Reserved.
#pragma once

#include "PlatformSdk/PlatformClient.h"
`,
      },
      async (root) => {
        const config = makeConfig({
          modules: [{ name: 'MyGame', path: 'Source/MyGame', kind: 'runtime', symbolPrefix: 'MyGame' }],
          cppBoundaries: {
            bannedIncludes: [
              { pattern: 'Http.h', reason: 'Use PlatformSdk instead' },
              { pattern: 'PlatformSdk/*', allowInDomains: ['Online'], reason: 'Restrict SDK includes to Online/' },
            ],
          },
        });
        const diags = await lintWorkspace(root, config);
        const incDiags = diags.filter((d) => d.rule === 'arch/external-include-boundaries');
        expect(incDiags).toHaveLength(2);
        expect(incDiags.every((d) => d.file.includes('Combat'))).toBe(true);
      },
    );
  });

  test('arch/banned-base-classes flags raw UE bases with *_API macros and allows replacements', async () => {
    await withTempRepo(
      {
        'Source/MyGame/Public/MyGame/Ai/MyGameBadAi.h': `// Copyright Studio. All Rights Reserved.
#pragma once

UCLASS()
class MYGAME_API AMyGameBadAi : public AAIController
{
    GENERATED_BODY()
};

UCLASS()
class MYGAME_API AMyGameGoodAi : public ACommonAiControllerBase
{
    GENERATED_BODY()
};
`,
      },
      async (root) => {
        const config = makeConfig({
          modules: [{ name: 'MyGame', path: 'Source/MyGame', kind: 'runtime', symbolPrefix: 'MyGame' }],
          cppBoundaries: {
            bannedBaseClasses: [
              { base: 'AAIController', replacement: 'ACommonAiControllerBase' },
            ],
          },
        });
        const diags = await lintWorkspace(root, config);
        const baseDiags = diags.filter((d) => d.rule === 'arch/banned-base-classes');
        expect(baseDiags).toHaveLength(1);
        expect(baseDiags[0]?.message).toContain('AMyGameBadAi');
        expect(baseDiags[0]?.message).toContain('ACommonAiControllerBase');
      },
    );
  });

  test('arch/banned-cpp-apis flags banned symbols in code while ignoring comments and strings', async () => {
    await withTempRepo(
      {
        'Source/MyGame/Private/Combat/MyGameCombat.cpp': `// Copyright Studio. All Rights Reserved.

void RunTest()
{
    const char* Text = "FHttpModule::Get";
    auto& Mod = FHttpModule::Get();
}
`,
      },
      async (root) => {
        const config = makeConfig({
          modules: [{ name: 'MyGame', path: 'Source/MyGame', kind: 'runtime', symbolPrefix: 'MyGame' }],
          cppBoundaries: {
            bannedApis: [
              { symbol: 'FHttpModule::Get', replacement: 'PlatformSdk transport' },
            ],
          },
        });
        const diags = await lintWorkspace(root, config);
        const apiDiags = diags.filter((d) => d.rule === 'arch/banned-cpp-apis');
        expect(apiDiags).toHaveLength(1);
        expect(apiDiags[0]?.line).toBe(6);
      },
    );
  });

  test('hygiene/banned-terms flags leaked internal terms and respects allowInFiles', async () => {
    await withTempRepo(
      {
        'Source/MySdk/Public/MySdk/MySdkClient.h': `// Copyright Studio. All Rights Reserved.
#pragma once

/** Helper for SecretProject integration. */
class MYSDK_API FMySdkClient {};
`,
        'docs/internal-notes.md': '# Notes mentioning SecretProject\n',
      },
      async (root) => {
        const config = makeConfig({
          modules: [{ name: 'MySdk', path: 'Source/MySdk', kind: 'runtime', symbolPrefix: 'MySdk' }],
          bannedTerms: [
            { term: 'SecretProject', reason: 'Public SDK must not mention internal projects', allowInFiles: ['docs/internal-notes.md'] },
          ],
        });
        const diags = await lintWorkspace(root, config);
        const termDiags = diags.filter((d) => d.rule === 'hygiene/banned-terms');
        expect(termDiags).toHaveLength(1);
        expect(termDiags[0]?.file).toBe('Source/MySdk/Public/MySdk/MySdkClient.h');
      },
    );
  });
});
