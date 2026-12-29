import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG, type GmLintConfig } from '../src/config.ts';
import { lintWorkspace } from '../src/runner.ts';

function withTempRepo(files: Record<string, string | Buffer>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'gm-unreal-lint-'));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const full = join(dir, relPath);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content);
    }
    return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

const BASE_CONFIG: GmLintConfig = {
  ...DEFAULT_CONFIG,
  categoryRoot: 'GreenMind|Demo',
  copyrightHeader: '// Copyright GreenMind Media Inc. All Rights Reserved.',
  modules: [
    {
      name: 'GmDemo',
      path: 'Source/GmDemo',
      kind: 'runtime',
      symbolPrefix: 'GmDemo',
    },
  ],
};

describe('gm-unreal-lint', () => {
  it('passes on a clean Unreal header and source', async () => {
    await withTempRepo(
      {
        'Source/GmDemo/Public/GmDemo/Combat/GmDemoWeapon.h': [
          '// Copyright GreenMind Media Inc. All Rights Reserved.',
          '#pragma once',
          '',
          '#include "CoreMinimal.h"',
          '#include "GmDemo/Types/GmDemoCombatTypes.h"',
          '#include "GmDemoWeapon.generated.h"',
          '',
          '/** Weapon actor base class. */',
          'UCLASS()',
          'class GMDEMO_API AGmDemoWeapon : public AActor',
          '{',
          '\tGENERATED_BODY()',
          '',
          'public:',
          '\t/** Whether the weapon is currently active. */',
          '\tUPROPERTY(EditAnywhere, Category = "GreenMind|Demo|Combat")',
          '\tbool bIsActive = false;',
          '',
          '\t/** Owner actor reference. */',
          '\tUPROPERTY(EditAnywhere, Category = "GreenMind|Demo|Combat")',
          '\tTObjectPtr<AActor> OwnerRef;',
          '',
          '\t/** Triggers server fire logic. */',
          '\tUFUNCTION(Server, Reliable)',
          '\tvoid ServerRpc_Fire();',
          '};',
          '',
        ].join('\n'),
        'Source/GmDemo/Private/Combat/GmDemoWeapon.cpp': [
          '// Copyright GreenMind Media Inc. All Rights Reserved.',
          '#include "GmDemo/Combat/GmDemoWeapon.h"',
          '',
          'void AGmDemoWeapon::Authoritative_ApplyDamage()',
          '{',
          '\tif (!HasAuthority())',
          '\t{',
          '\t\treturn;',
          '\t}',
          '}',
          '',
        ].join('\n'),
      },
      async (dir) => {
        const diags = await lintWorkspace(dir, BASE_CONFIG);
        expect(diags).toEqual([]);
      },
    );
  });

  it('catches comments, UE macro, naming, and slice boundary violations', async () => {
    await withTempRepo(
      {
        'Source/GmDemo/Public/GmDemo/Combat/BadWeapon.h': [
          '#include "BadWeapon.generated.h"',
          '#include "../Ui/GmDemoHud.h"',
          '// ================== BANNER ==================',
          '// GREEN-42 used to do something',
          'UCLASS()',
          'class ABadWeapon : public AActor',
          '{',
          '\tUPROPERTY(EditAnywhere, Category = "Wrong|Combat")',
          '\tAActor* RawOwner;',
          '\tUPROPERTY(EditAnywhere, Category = "GreenMind|Demo")',
          '\tbool IsReady = false;',
          '\tUFUNCTION(Server, Reliable)',
          '\tvoid Server_Fire();',
          '};',
          '',
        ].join('\n'),
      },
      async (dir) => {
        const diags = await lintWorkspace(dir, BASE_CONFIG);
        const rules = new Set(diags.map((d) => d.rule));
        expect(rules.has('hygiene/copyright-header')).toBe(true);
        expect(rules.has('ue/pragma-once')).toBe(true);
        expect(rules.has('ue/generated-h-last')).toBe(true);
        expect(rules.has('ue/rooted-includes')).toBe(true);
        expect(rules.has('cpp/no-banners')).toBe(true);
        expect(rules.has('cpp/no-ticket-or-todo')).toBe(true);
        expect(rules.has('ue/api-export')).toBe(true);
        expect(rules.has('ue/require-editor-tooltip')).toBe(true);
        expect(rules.has('ue/category-prefix')).toBe(true);
        expect(rules.has('ue/tobjectptr')).toBe(true);
        expect(rules.has('naming/ue-type-prefix')).toBe(true);
        expect(rules.has('ue/rpc-naming')).toBe(true);
        expect(rules.has('naming/module-prefix')).toBe(true);
      },
    );
  });

  it('enforces Types -> Domain -> Ui slice boundaries', async () => {
    await withTempRepo(
      {
        'Source/GmDemo/Public/GmDemo/Types/GmDemoTypes.h': [
          '// Copyright GreenMind Media Inc. All Rights Reserved.',
          '#pragma once',
          '#include "GmDemo/Ui/GmDemoHud.h"',
          '',
        ].join('\n'),
        'Source/GmDemo/Public/GmDemo/Combat/GmDemoCombat.h': [
          '// Copyright GreenMind Media Inc. All Rights Reserved.',
          '#pragma once',
          '#include "GmDemo/Ui/GmDemoHud.h"',
          '',
        ].join('\n'),
      },
      async (dir) => {
        const diags = await lintWorkspace(dir, BASE_CONFIG);
        const sliceDiags = diags.filter((d) => d.rule === 'arch/slice-boundaries');
        expect(sliceDiags.length).toBe(2);
      },
    );
  });

  it('catches Python/Blender violations and passes clean Python', async () => {
    await withTempRepo(
      {
        'tools/BadScript.py': [
          'import sys',
          'import bpy',
          'sys.path.insert(0, "C:\\\\Projects\\\\foo")',
          '# ---- banner ----',
          'def run() -> None:',
          '    globals()["X"] = 1',
          '    bpy.ops.object.join()',
          '',
        ].join('\n'),
        'tools/good_script.py': [
          'import bpy',
          '',
          'def join_selected() -> None:',
          '    """Join selected mesh objects."""',
          '    bpy.ops.object.join()  # blender-ops: no pure data-block equivalent for mesh join',
          '',
        ].join('\n'),
      },
      async (dir) => {
        const diags = await lintWorkspace(dir, BASE_CONFIG);
        const badDiags = diags.filter((d) => d.file === 'tools/BadScript.py');
        const goodDiags = diags.filter((d) => d.file === 'tools/good_script.py');
        const rules = new Set(badDiags.map((d) => d.rule));
        expect(rules.has('naming/python-snake-case')).toBe(true);
        expect(rules.has('python/no-sys-path-mutation')).toBe(true);
        expect(rules.has('python/no-hardcoded-paths')).toBe(true);
        expect(rules.has('python/no-comments')).toBe(true);
        expect(rules.has('python/no-globals-injection')).toBe(true);
        expect(rules.has('python/no-unannotated-bpy-ops')).toBe(true);
        expect(goodDiags).toEqual([]);
      },
    );
  });

  it('catches broken markdown links and Build.cs duplicates', async () => {
    await withTempRepo(
      {
        'docs/guide.md': 'See [missing](missing-file.md).\n',
        'Source/GmDemo/GmDemo.Build.cs': [
          '// Copyright GreenMind Media Inc. All Rights Reserved.',
          'public class GmDemo : ModuleRules {',
          '  public GmDemo(ReadOnlyTargetRules Target) : base(Target) {',
          '    PublicDependencyModuleNames.AddRange(new string[] { "Core", "Core" });',
          '    PrivateDependencyModuleNames.AddRange(new string[] { "UnrealEd" });',
          '  }',
          '}',
          '',
        ].join('\n'),
      },
      async (dir) => {
        const diags = await lintWorkspace(dir, BASE_CONFIG);
        const rules = new Set(diags.map((d) => d.rule));
        expect(rules.has('hygiene/doc-paths')).toBe(true);
        expect(rules.has('ue/build-cs-duplicate-dep')).toBe(true);
        expect(rules.has('ue/build-cs-no-editor-dep-in-runtime')).toBe(true);
      },
    );
  });
});
