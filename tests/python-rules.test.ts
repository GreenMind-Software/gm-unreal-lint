import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG, loadConfig, type GmLintConfig } from '../src/config.ts';
import { lintWorkspace } from '../src/runner.ts';

function withTempRepo(
  files: Record<string, string | Buffer>,
  fn: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'gm-unreal-lint-py-'));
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

const PY_CONFIG: GmLintConfig = {
  ...DEFAULT_CONFIG,
  python: {
    roots: ['tools'],
    packages: ['tools/gmtools'],
  },
};

describe('Python architecture & boundary rules', () => {
  it('does not trigger new Python architecture rules when python config block is omitted', async () => {
    await withTempRepo(
      {
        'tools/gmtools/utils/bad_file.py': [
          'from typing import Any',
          '',
          'def parse(x: Any) -> Any:',
          '    return x',
          '',
        ].join('\n'),
        'tools/gmtools/types/models.py': ['import bpy', 'from gmtools.core import engine', ''].join(
          '\n',
        ),
        'tools/gmtools/weird_dir/mod.py': 'VALUE: int = 1\n',
      },
      async (dir) => {
        const diags = await lintWorkspace(dir, DEFAULT_CONFIG);
        const rules = new Set(diags.map((d) => d.rule));
        expect(rules.has('python/banned-dirs')).toBe(false);
        expect(rules.has('python/no-any')).toBe(false);
        expect(rules.has('python/import-boundaries')).toBe(false);
        expect(rules.has('python/slice-structure')).toBe(false);
      },
    );
  });

  describe('python/banned-dirs', () => {
    it('passes when Python roots use domain slice directories', async () => {
      await withTempRepo(
        {
          'tools/gmtools/types/models.py': 'VALUE: int = 1\n',
          'tools/gmtools/core/math_ops.py': 'VALUE: int = 2\n',
          'tools/gmtools/blender/mesh_ops.py': 'VALUE: int = 3\n',
          'tools/gmtools/unreal/asset_ops.py': 'VALUE: int = 4\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/banned-dirs')).toEqual([]);
        },
      );
    });

    it('flags utils, helpers, misc, common, shared, and lib directories inside Python roots', async () => {
      await withTempRepo(
        {
          'tools/gmtools/utils/a.py': 'X = 1\n',
          'tools/gmtools/utils/b.py': 'Y = 2\n',
          'tools/gmtools/core/helpers/c.py': 'Z = 3\n',
          'tools/misc/d.py': 'W = 4\n',
          'tools/common/e.py': 'V = 5\n',
          'tools/shared/f.py': 'U = 6\n',
          'tools/lib/g.py': 'T = 7\n',
          'outside/utils/ignored.py': 'OK = 8\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          const banned = diags.filter((d) => d.rule === 'python/banned-dirs');
          const files = banned.map((d) => d.file).sort();
          expect(files).toEqual([
            'tools/common',
            'tools/gmtools/core/helpers',
            'tools/gmtools/utils',
            'tools/lib',
            'tools/misc',
            'tools/shared',
          ]);
        },
      );
    });
  });

  describe('python/no-any', () => {
    it('passes on concrete types and ignores the word Any in docstrings or strings', async () => {
      await withTempRepo(
        {
          'tools/gmtools/core/clean.py': [
            'from typing import Protocol, TypeVar',
            '',
            'T = TypeVar("T")',
            '',
            'class Named(Protocol):',
            '    """Any object with a name."""',
            '    name: str',
            '',
            'def greet(item: Named) -> str:',
            '    label = "Any value works"',
            '    return f"{label}: {item.name}"',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/no-any')).toEqual([]);
        },
      );
    });

    it('flags typing.Any imports and Any annotations across parameters, returns, and variables', async () => {
      await withTempRepo(
        {
          'tools/gmtools/core/bad_types.py': [
            'import typing',
            'from typing import Any, Optional',
            'from typing_extensions import Any as ExtAny',
            '',
            'def transform(a: Any, b: list[Any], c: typing.Any = None) -> Any:',
            '    raw: dict[str, typing.Any] = {}',
            '    item: Optional[Any] = a',
            '    return item',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          const anyDiags = diags.filter((d) => d.rule === 'python/no-any');
          const lines = anyDiags.map((d) => d.line);
          expect(lines).toEqual([2, 3, 5, 5, 5, 5, 6, 7]);
        },
      );
    });

    it('supports gm-lint-disable-next-line suppression for python/no-any', async () => {
      await withTempRepo(
        {
          'tools/gmtools/core/suppressed.py': [
            'import typing',
            '',
            '# gm-lint-disable-next-line python/no-any',
            'def legacy(payload: typing.Any) -> None:',
            '    pass',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags).toEqual([]);
        },
      );
    });
  });

  describe('python/import-boundaries', () => {
    it('passes valid slice imports including TYPE_CHECKING guards in types/', async () => {
      await withTempRepo(
        {
          'tools/gmtools/types/models.py': [
            'from __future__ import annotations',
            'from typing import TYPE_CHECKING',
            'from .enums import LayerKind',
            '',
            'if TYPE_CHECKING:',
            '    import bpy',
            '    import bmesh',
            '    import unreal',
            '',
            'class Spec:',
            '    kind: LayerKind',
            '',
          ].join('\n'),
          'tools/gmtools/types/enums.py': 'from enum import Enum\n\nclass LayerKind(Enum):\n    MESH = 1\n',
          'tools/gmtools/core/planner.py': [
            'from gmtools.types.models import Spec',
            'from pathlib import Path',
            '',
          ].join('\n'),
          'tools/gmtools/blender/mesh_builder.py': [
            'import bpy',
            'import bmesh',
            'from gmtools.core.planner import Spec',
            '',
          ].join('\n'),
          'tools/gmtools/unreal/importer.py': [
            'import unreal',
            'from gmtools.types.models import Spec',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/import-boundaries')).toEqual([]);
        },
      );
    });

    it('rejects runtime slice and runtime bpy/bmesh/unreal imports in types/', async () => {
      await withTempRepo(
        {
          'tools/gmtools/types/bad_types.py': [
            'import bpy',
            'from bmesh import types as bm_types',
            'import unreal',
            'import gmtools.core.planner',
            'from gmtools.blender.mesh import build',
            'from gmtools import imaging, recipes',
            'from ..unreal import importer',
            'from .. import core',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          const boundaryDiags = diags.filter((d) => d.rule === 'python/import-boundaries');
          expect(boundaryDiags.map((d) => d.line)).toEqual([1, 2, 3, 4, 5, 6, 6, 7, 8]);
        },
      );
    });

    it('rejects bpy/bmesh/unreal in core/, unreal in blender/, and bpy/bmesh in unreal/', async () => {
      await withTempRepo(
        {
          'tools/gmtools/core/bad_core.py': [
            'import bpy',
            'import bmesh',
            'from unreal import AssetTools',
            '',
          ].join('\n'),
          'tools/gmtools/blender/bad_blender.py': [
            'import bpy',
            'import unreal',
            '',
          ].join('\n'),
          'tools/gmtools/unreal/bad_unreal.py': [
            'import unreal',
            'import bpy',
            'from bmesh.types import BMVert',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          const boundaryDiags = diags.filter((d) => d.rule === 'python/import-boundaries');
          const byFile = new Map<string, number[]>();
          for (const d of boundaryDiags) {
            const list = byFile.get(d.file) ?? [];
            list.push(d.line);
            byFile.set(d.file, list);
          }
          expect(byFile.get('tools/gmtools/core/bad_core.py')).toEqual([1, 2, 3]);
          expect(byFile.get('tools/gmtools/blender/bad_blender.py')).toEqual([2]);
          expect(byFile.get('tools/gmtools/unreal/bad_unreal.py')).toEqual([2, 3]);
        },
      );
    });
  });

  describe('python/slice-structure', () => {
    it('passes whitelisted package subdirectories and top-level package files', async () => {
      await withTempRepo(
        {
          'tools/gmtools/__init__.py': '',
          'tools/gmtools/cli.py': 'def main() -> None:\n    pass\n',
          'tools/gmtools/types/models.py': 'X = 1\n',
          'tools/gmtools/core/engine.py': 'X = 1\n',
          'tools/gmtools/blender/scene.py': 'X = 1\n',
          'tools/gmtools/unreal/export.py': 'X = 1\n',
          'tools/gmtools/imaging/textures.py': 'X = 1\n',
          'tools/gmtools/audio/mixer.py': 'X = 1\n',
          'tools/gmtools/layers/stack.py': 'X = 1\n',
          'tools/gmtools/recipes/preset.py': 'X = 1\n',
          'tools/gmtools/pipelines/run.py': 'X = 1\n',
          'tools/gmtools/tests/test_engine.py': 'X = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/slice-structure')).toEqual([]);
        },
      );
    });

    it('flags non-whitelisted top-level subdirectories and respects per-package allowedPackageDirs', async () => {
      await withTempRepo(
        {
          'gm-lint.json': JSON.stringify({
            python: {
              roots: ['tools'],
              packages: [
                {
                  name: 'gmtools',
                  path: 'tools/gmtools',
                  allowedPackageDirs: [
                    'types',
                    'core',
                    'blender',
                    'unreal',
                    'imaging',
                    'audio',
                    'layers',
                    'tests',
                  ],
                },
                {
                  name: 'gs_tools',
                  path: 'tools/gs_tools',
                  allowedPackageDirs: ['types', 'recipes', 'pipelines', 'tests'],
                },
              ],
            },
          }),
          'tools/gmtools/audio/sound.py': 'X = 1\n',
          'tools/gmtools/layers/layer.py': 'X = 1\n',
          'tools/gmtools/legacy/old.py': 'X = 1\n',
          'tools/gmtools/scripts/run.py': 'X = 1\n',
          'tools/gs_tools/recipes/prop.py': 'X = 1\n',
          'tools/gs_tools/pipelines/build.py': 'X = 1\n',
          'tools/gs_tools/core/not_allowed_in_game_domain.py': 'X = 1\n',
        },
        async (dir) => {
          const config = loadConfig(dir);
          const diags = await lintWorkspace(dir, config);
          const structDiags = diags.filter((d) => d.rule === 'python/slice-structure');
          expect(structDiags.map((d) => d.file).sort()).toEqual([
            'tools/gmtools/legacy',
            'tools/gmtools/scripts',
            'tools/gs_tools/core',
          ]);
        },
      );
    });
  });

  describe('python/root-structure', () => {
    const ROOT_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        toolsRoot: 'tools',
        roots: ['tools'],
        allowedRootEntries: ['pyproject.toml', 'uv.lock', 'typings', 'data', 'scripts', 'README.md'],
        packages: ['tools/gmtools'],
      },
    };

    it('passes whitelisted tools/ entries and declared package directories', async () => {
      await withTempRepo(
        {
          'tools/pyproject.toml': '[project]\nname = "demo"\n',
          'tools/uv.lock': 'version = 1\n',
          'tools/README.md': '# Tools\n',
          'tools/typings/unreal.pyi': 'class Object:\n    pass\n',
          'tools/data/lut.json': '{}\n',
          'tools/scripts/setup.sh': '#!/usr/bin/env bash\n',
          'tools/gmtools/core/engine.py': 'X = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, ROOT_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/root-structure')).toEqual([]);
        },
      );
    });

    it('flags loose tools/*.py scripts and non-whitelisted top-level entries', async () => {
      await withTempRepo(
        {
          'tools/pyproject.toml': '[project]\nname = "demo"\n',
          'tools/quick_hack.py': 'X = 1\n',
          'tools/scratch/temp.txt': 'hi\n',
          'tools/notes.txt': 'notes\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, ROOT_CONFIG);
          const rootDiags = diags.filter((d) => d.rule === 'python/root-structure');
          expect(rootDiags.map((d) => d.file).sort()).toEqual([
            'tools/notes.txt',
            'tools/quick_hack.py',
            'tools/scratch',
          ]);
        },
      );
    });
  });

  describe('python/filename-casing', () => {
    it('passes snake_case files and directories and excludes typings/', async () => {
      await withTempRepo(
        {
          'tools/gmtools/__init__.py': '',
          'tools/gmtools/__main__.py': 'X = 1\n',
          'tools/gmtools/mesh_ops/build_lod.py': 'X = 1\n',
          'tools/typings/UnrealEngine/AssetTools.py': 'X = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/filename-casing')).toEqual([]);
        },
      );
    });

    it('flags non-snake_case .py files and directories under python.roots', async () => {
      await withTempRepo(
        {
          'tools/gmtools/BadDir/mesh_ops.py': 'X = 1\n',
          'tools/gmtools/core/CamelCase.py': 'X = 1\n',
          'tools/gmtools/core/kebab-file.py': 'X = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          const casingDiags = diags.filter((d) => d.rule === 'python/filename-casing');
          expect(casingDiags.map((d) => d.file).sort()).toEqual([
            'tools/gmtools/BadDir',
            'tools/gmtools/core/CamelCase.py',
            'tools/gmtools/core/kebab-file.py',
          ]);
        },
      );
    });

    it('respects enforceSnakeCase: false', async () => {
      const config: GmLintConfig = {
        ...DEFAULT_CONFIG,
        python: {
          roots: ['tools'],
          enforceSnakeCase: false,
        },
      };
      await withTempRepo(
        {
          'tools/BadDir/CamelCase.py': 'X = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, config);
          expect(diags.filter((d) => d.rule === 'python/filename-casing')).toEqual([]);
        },
      );
    });
  });

  describe('python/no-milestone-names', () => {
    it('passes durable domain names including words containing pass or ea', async () => {
      await withTempRepo(
        {
          'tools/gmtools/core/passthrough.py': 'X = 1\n',
          'tools/gmtools/core/feature_set.py': 'X = 1\n',
          'tools/gmtools/core/compass_align.py': 'X = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/no-milestone-names')).toEqual([]);
        },
      );
    });

    it('flags ea01..ea99, ea_01..ea_99, pass1..pass9, and sprint1..sprint99 in dirs and filenames', async () => {
      await withTempRepo(
        {
          'tools/ea01/builder.py': 'X = 1\n',
          'tools/ea_12/exporter.py': 'X = 1\n',
          'tools/sprint14/runner.py': 'X = 1\n',
          'tools/gmtools/recipes/pass2_bake.py': 'X = 1\n',
          'tools/gmtools/recipes/hero_ea99.py': 'X = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          const milestoneDiags = diags.filter((d) => d.rule === 'python/no-milestone-names');
          expect(milestoneDiags.map((d) => d.file).sort()).toEqual([
            'tools/ea01',
            'tools/ea_12',
            'tools/gmtools/recipes/hero_ea99.py',
            'tools/gmtools/recipes/pass2_bake.py',
            'tools/sprint14',
          ]);
        },
      );
    });
  });

  describe('python/no-direct-engine-boilerplate', () => {
    const GAME_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        banDirectEngineBoilerplate: true,
      },
    };

    it('does not trigger when banDirectEngineBoilerplate is omitted or false', async () => {
      await withTempRepo(
        {
          'tools/gmtools/unreal/materials.py': [
            'import unreal',
            '',
            'def make_node(mat: object) -> object:',
            '    return unreal.MaterialEditingLibrary.create_material_expression(mat)',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/no-direct-engine-boilerplate')).toEqual([]);
        },
      );
    });

    it('flags direct Unreal, Blender, and PIL boilerplate calls with gmtools guidance', async () => {
      await withTempRepo(
        {
          'tools/game_pkg/recipes/bad_calls.py': [
            'import bpy',
            'import unreal',
            'from PIL import ImageFont',
            '',
            'def run(mat: object) -> None:',
            '    unreal.MaterialEditingLibrary.create_material_expression(mat)',
            '    task = unreal.AssetImportTask()',
            '    ui = unreal.FbxImportUI()',
            '    bpy.ops.export_scene.fbx(filepath="out.fbx")  # blender-ops: export',
            '    font = ImageFont.truetype("arial.ttf", 16)',
            '',
          ].join('\n'),
          'tools/game_pkg/recipes/clean_calls.py': [
            'def describe() -> str:',
            '    """Mentions create_material_expression and AssetImportTask in docs only."""',
            '    return "Use gmtools helpers"',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, GAME_CONFIG);
          const bpDiags = diags.filter((d) => d.rule === 'python/no-direct-engine-boilerplate');
          expect(bpDiags.map((d) => d.line)).toEqual([6, 7, 8, 9, 10]);
          expect(bpDiags[0]?.message).toContain('gmtools.unreal.materials');
          expect(bpDiags[1]?.message).toContain('gmtools.unreal.importer');
          expect(bpDiags[2]?.message).toContain('gmtools.unreal.importer');
          expect(bpDiags[3]?.message).toContain('gmtools.blender.export');
          expect(bpDiags[4]?.message).toContain('gmtools.imaging.fonts');
        },
      );
    });
  });

  describe('python/no-sys-path-mutation', () => {
    const SYS_PATH_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        banSysPathMutation: true,
      },
    };

    it('passes clean imports and flags sys.path.insert and sys.path.append', async () => {
      await withTempRepo(
        {
          'tools/gmtools/core/clean.py': 'import sys\n\nVERSION = sys.version\n',
          'tools/gmtools/core/mutator.py': [
            'import sys',
            '',
            'sys.path.insert(0, "vendor")',
            'sys.path.append("extra")',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, SYS_PATH_CONFIG);
          const sysDiags = diags.filter((d) => d.rule === 'python/no-sys-path-mutation');
          expect(sysDiags.map((d) => [d.file, d.line])).toEqual([
            ['tools/gmtools/core/mutator.py', 3],
            ['tools/gmtools/core/mutator.py', 4],
          ]);
        },
      );
    });
  });

  describe('python/no-hardcoded-paths', () => {
    const PATH_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        banHardcodedPaths: true,
      },
    };

    it('flags C:\\, C:/, D:\\, E:\\, E:/, /Users/, and /home/ in strings and supports suppression', async () => {
      await withTempRepo(
        {
          'tools/gmtools/core/paths.py': [
            'GOOD_REL = "assets/textures/wood.png"',
            'GOOD_UE = "/Game/Materials/M_Base"',
            'GOOD_URL = "https://example.com/api"',
            'BAD_C_BS = r"C:\\Assets\\mesh.fbx"',
            'BAD_C_FS = "C:/Assets/mesh.fbx"',
            'BAD_E_BS = r"E:\\Builds\\out.fbx"',
            'BAD_E_FS = "E:/Builds/out.fbx"',
            'BAD_D_BS = r"D:\\Work\\file.txt"',
            'BAD_MAC = "/Users/dev/project"',
            'BAD_LINUX = "/home/dev/project"',
            '# gm-lint-disable-next-line python/no-hardcoded-paths',
            'SUPPRESSED = r"C:\\Windows\\Fonts\\arial.ttf"',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PATH_CONFIG);
          const pathDiags = diags.filter((d) => d.rule === 'python/no-hardcoded-paths');
          expect(pathDiags.map((d) => d.line)).toEqual([4, 5, 6, 7, 8, 9, 10]);
        },
      );
    });
  });

  describe('python/require-blender-ops-reason', () => {
    const BPY_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        requireBlenderOpsReason: true,
      },
    };

    it('passes when # blender-ops: <reason> is on same or preceding line and flags unannotated calls', async () => {
      await withTempRepo(
        {
          'tools/gmtools/blender/ops_test.py': [
            'import bpy',
            '',
            'def run() -> None:',
            '    bpy.ops.object.join()  # blender-ops: no pure data-block join API',
            '    # blender-ops: FBX export operator required for UE skeletal mesh',
            '    bpy.ops.export_scene.fbx(filepath="out.fbx")',
            '    bpy.ops.mesh.primitive_cube_add()',
            '    bpy.ops.object.delete()  # blender-ops:',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, BPY_CONFIG);
          const bpyDiags = diags.filter((d) => d.rule === 'python/require-blender-ops-reason');
          expect(bpyDiags.map((d) => d.line)).toEqual([7, 8]);
        },
      );
    });
  });

  describe('python/no-globals-injection', () => {
    it('flags globals()[...] = ... and globals().update(...) while allowing clean code', async () => {
      await withTempRepo(
        {
          'tools/gmtools/core/globals_test.py': [
            'def clean() -> dict[str, int]:',
            '    return {"ok": 1}',
            '',
            'def bad() -> None:',
            '    globals()["X"] = 1',
            '    globals().update({"Y": 2})',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          const globDiags = diags.filter((d) => d.rule === 'python/no-globals-injection');
          expect(globDiags.map((d) => d.line)).toEqual([5, 6]);
        },
      );
    });
  });

  describe('python/pipeline-entrypoint', () => {
    const PIPE_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        requirePipelineEntrypoint: true,
      },
    };

    it('passes pipelines/__init__.py and pipelines with __main__ guard, and flags missing guard', async () => {
      await withTempRepo(
        {
          'tools/gs_tools/pipelines/__init__.py': '',
          'tools/gs_tools/pipelines/good_pipeline.py': [
            'def main() -> None:',
            '    pass',
            '',
            'if __name__ == "__main__":',
            '    main()',
            '',
          ].join('\n'),
          'tools/gs_tools/pipelines/bad_pipeline.py': [
            'def run() -> None:',
            '    pass',
            '',
          ].join('\n'),
          'tools/gs_tools/recipes/not_a_pipeline.py': 'VALUE = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PIPE_CONFIG);
          const pipeDiags = diags.filter((d) => d.rule === 'python/pipeline-entrypoint');
          expect(pipeDiags.map((d) => d.file)).toEqual(['tools/gs_tools/pipelines/bad_pipeline.py']);
        },
      );
    });
  });

  describe('python/recipe-contract', () => {
    const RECIPE_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        enforceRecipeContract: true,
        recipeContractExclude: ['shell_styles.py', '*_table.py', 'tools/levels/recipes/custom_opt_out.py'],
      },
    };

    it('passes recipes exporting module-level RECIPE, skips __init__.py/private helpers/excludes, and flags missing RECIPE', async () => {
      await withTempRepo(
        {
          'tools/levels/recipes/__init__.py': '',
          'tools/levels/recipes/_helpers.py': 'HELPER = 1\n',
          'tools/levels/recipes/shell_styles.py': 'STYLES = {}\n',
          'tools/levels/recipes/color_table.py': 'COLORS = {}\n',
          'tools/levels/recipes/custom_opt_out.py': 'DATA = {}\n',
          'tools/levels/recipes/good_untyped.py': 'RECIPE = {"name": "a"}\n',
          'tools/levels/recipes/spots/good_typed.py': [
            'from dataclasses import dataclass',
            '',
            '@dataclass',
            'class SpotRecipe:',
            '    name: str',
            '',
            'RECIPE: SpotRecipe = SpotRecipe(name="airlock")',
            '',
          ].join('\n'),
          'tools/levels/recipes/bad_missing.py': 'DATA = {"name": "missing"}\n',
          'tools/levels/recipes/bad_indented.py': [
            'def build() -> dict[str, str]:',
            '    RECIPE = {"name": "local"}',
            '    return RECIPE',
            '',
          ].join('\n'),
          'tools/levels/core/not_a_recipe.py': 'VALUE = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, RECIPE_CONFIG);
          const recipeDiags = diags.filter((d) => d.rule === 'python/recipe-contract');
          expect(recipeDiags.map((d) => d.file).sort()).toEqual([
            'tools/levels/recipes/bad_indented.py',
            'tools/levels/recipes/bad_missing.py',
          ]);
          for (const d of recipeDiags) {
            expect(d.message).toBe('Recipe module must export a typed module-level RECIPE instance.');
          }
        },
      );
    });

    it('is disabled by default when enforceRecipeContract is omitted or false', async () => {
      const DEFAULT_PY_CONFIG: GmLintConfig = {
        ...DEFAULT_CONFIG,
        python: {
          roots: ['tools'],
        },
      };

      await withTempRepo(
        {
          'tools/levels/recipes/no_recipe.py': 'DATA = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, DEFAULT_PY_CONFIG);
          const recipeDiags = diags.filter((d) => d.rule === 'python/recipe-contract');
          expect(recipeDiags).toEqual([]);
        },
      );
    });
  });

  describe('python/no-binary-artifacts', () => {
    const ARTIFACT_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        toolsRoot: 'tools',
        roots: ['tools'],
        banBinaryArtifacts: true,
      },
    };

    it('allows .npy inside data/ and flags image/log artifacts anywhere and .npy outside data/', async () => {
      await withTempRepo(
        {
          'tools/data/heightmap.npy': Buffer.from([1, 2, 3]),
          'tools/gmtools/core/cache.npy': Buffer.from([1, 2, 3]),
          'tools/preview.png': Buffer.from([1, 2, 3]),
          'tools/gmtools/imaging/ref.jpg': Buffer.from([1, 2, 3]),
          'tools/gmtools/imaging/ref.jpeg': Buffer.from([1, 2, 3]),
          'tools/gmtools/imaging/ref.webp': Buffer.from([1, 2, 3]),
          'tools/gmtools/imaging/ref.tga': Buffer.from([1, 2, 3]),
          'tools/gmtools/imaging/ref.psd': Buffer.from([1, 2, 3]),
          'tools/run.log': 'done\n',
          'docs/diagram.png': Buffer.from([1, 2, 3]),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, ARTIFACT_CONFIG);
          const artDiags = diags.filter((d) => d.rule === 'python/no-binary-artifacts');
          expect(artDiags.map((d) => d.file).sort()).toEqual([
            'tools/gmtools/core/cache.npy',
            'tools/gmtools/imaging/ref.jpeg',
            'tools/gmtools/imaging/ref.jpg',
            'tools/gmtools/imaging/ref.psd',
            'tools/gmtools/imaging/ref.tga',
            'tools/gmtools/imaging/ref.webp',
            'tools/preview.png',
            'tools/run.log',
          ]);
        },
      );
    });
  });

  describe('python/max-file-lines', () => {
    const MAX_FILE_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        maxFileLines: 5,
      },
    };

    it('passes files within maxFileLines and flags files exceeding it under python.roots', async () => {
      await withTempRepo(
        {
          'tools/pkg/core/exact_five.py': 'a = 1\nb = 2\nc = 3\nd = 4\ne = 5\n',
          'tools/pkg/core/too_long.py': 'a = 1\nb = 2\nc = 3\nd = 4\ne = 5\nf = 6\n',
          'outside/also_long.py': 'a = 1\nb = 2\nc = 3\nd = 4\ne = 5\nf = 6\ng = 7\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, MAX_FILE_CONFIG);
          const sizeDiags = diags.filter((d) => d.rule === 'python/max-file-lines');
          expect(sizeDiags.map((d) => d.file)).toEqual(['tools/pkg/core/too_long.py']);
          expect(sizeDiags[0]?.line).toBe(1);
          expect(sizeDiags[0]?.message).toContain('6 lines');
          expect(sizeDiags[0]?.message).toContain('maxFileLines (5)');
        },
      );
    });

    it('is disabled when maxFileLines is omitted or 0', async () => {
      const DISABLED_CONFIG: GmLintConfig = {
        ...DEFAULT_CONFIG,
        python: {
          roots: ['tools'],
          maxFileLines: 0,
        },
      };

      await withTempRepo(
        {
          'tools/pkg/core/long_file.py': 'a = 1\nb = 2\nc = 3\nd = 4\ne = 5\nf = 6\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, DISABLED_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/max-file-lines')).toEqual([]);
        },
      );
    });
  });

  describe('python/max-function-lines', () => {
    const MAX_FN_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        maxFunctionLines: 4,
      },
    };

    it('flags top-level def and async def exceeding maxFunctionLines while allowing short functions and trailing blanks', async () => {
      await withTempRepo(
        {
          'tools/pkg/core/functions.py': [
            'def ok_func(x: int) -> int:',
            '    a = x + 1',
            '    b = a + 1',
            '    return b',
            '',
            '',
            '',
            'def too_long_sync(x: int) -> int:',
            '    a = x + 1',
            '    b = a + 1',
            '    c = b + 1',
            '    return c',
            '',
            'async def too_long_async(x: int) -> int:',
            '    text = """',
            'col 0 line inside string',
            '"""',
            '    return len(text) + x',
            '',
            'class Holder:',
            '    def method_ignored(self, x: int) -> int:',
            '        a = x + 1',
            '        b = a + 1',
            '        c = b + 1',
            '        d = c + 1',
            '        return d',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, MAX_FN_CONFIG);
          const fnDiags = diags.filter((d) => d.rule === 'python/max-function-lines');
          expect(fnDiags.map((d) => ({ line: d.line, msg: d.message }))).toEqual([
            {
              line: 8,
              msg: 'Top-level function "too_long_sync" spans 5 lines, exceeding maxFunctionLines (4); extract focused helpers.',
            },
            {
              line: 14,
              msg: 'Top-level function "too_long_async" spans 5 lines, exceeding maxFunctionLines (4); extract focused helpers.',
            },
          ]);
        },
      );
    });

    it('is disabled when maxFunctionLines is omitted or 0', async () => {
      const DISABLED_CONFIG: GmLintConfig = {
        ...DEFAULT_CONFIG,
        python: {
          roots: ['tools'],
          maxFunctionLines: 0,
        },
      };

      await withTempRepo(
        {
          'tools/pkg/core/long_fn.py': [
            'def big() -> int:',
            '    a = 1',
            '    b = 2',
            '    c = 3',
            '    d = 4',
            '    return a + b + c + d',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, DISABLED_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/max-function-lines')).toEqual([]);
        },
      );
    });
  });

  describe('python/no-top-level-pipeline-exec', () => {
    const EXEC_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        banTopLevelPipelineExec: true,
      },
    };

    it('passes clean pipelines, __init__.py, TYPE_CHECKING, and __main__ blocks, and flags top-level control flow and standalone calls', async () => {
      await withTempRepo(
        {
          'tools/pkg/pipelines/__init__.py': 'print("init")\n',
          'tools/pkg/pipelines/clean_pipeline.py': [
            '"""Clean pipeline module."""',
            '',
            'from typing import TYPE_CHECKING',
            '',
            'if TYPE_CHECKING:',
            '    from pathlib import Path',
            '',
            'DEFAULT_NAME = "demo"',
            'CONFIG = dict(name=DEFAULT_NAME)',
            '',
            'class Runner:',
            '    pass',
            '',
            'def main() -> None:',
            '    for i in range(3):',
            '        print(i)',
            '',
            'if __name__ == "__main__":',
            '    for item in [1, 2]:',
            '        print(item)',
            '    main()',
            '',
          ].join('\n'),
          'tools/pkg/pipelines/bad_pipeline.py': [
            '"""Pipeline with top-level side effects."""',
            '',
            'from pathlib import Path',
            '',
            'ITEMS = [1, 2, 3]',
            '',
            'for item in ITEMS:',
            '    print(item)',
            '',
            'while False:',
            '    pass',
            '',
            'with open("out.txt", "w", encoding="utf-8") as f:',
            '    f.write("hi")',
            '',
            'try:',
            '    x = 1',
            'except ValueError:',
            '    x = 0',
            '',
            'print("top-level call")',
            '',
            '# gm-lint-disable-next-line python/no-top-level-pipeline-exec',
            'print("suppressed call")',
            '',
          ].join('\n'),
          'tools/pkg/core/not_a_pipeline.py': [
            'for item in [1, 2]:',
            '    print(item)',
            'print("allowed outside pipelines/")',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, EXEC_CONFIG);
          const execDiags = diags.filter((d) => d.rule === 'python/no-top-level-pipeline-exec');
          expect(execDiags.map((d) => ({ file: d.file, line: d.line }))).toEqual([
            { file: 'tools/pkg/pipelines/bad_pipeline.py', line: 7 },
            { file: 'tools/pkg/pipelines/bad_pipeline.py', line: 10 },
            { file: 'tools/pkg/pipelines/bad_pipeline.py', line: 13 },
            { file: 'tools/pkg/pipelines/bad_pipeline.py', line: 16 },
            { file: 'tools/pkg/pipelines/bad_pipeline.py', line: 21 },
          ]);
        },
      );
    });

    it('is disabled by default when banTopLevelPipelineExec is omitted or false', async () => {
      const DEFAULT_PY_CONFIG: GmLintConfig = {
        ...DEFAULT_CONFIG,
        python: {
          roots: ['tools'],
        },
      };

      await withTempRepo(
        {
          'tools/pkg/pipelines/script.py': 'print("run")\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, DEFAULT_PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/no-top-level-pipeline-exec')).toEqual([]);
        },
      );
    });
  });

  describe('python/no-inline-disable', () => {
    const NO_DISABLE_CONFIG: GmLintConfig = {
      ...DEFAULT_CONFIG,
      python: {
        roots: ['tools'],
        banInlineDisables: true,
        banHardcodedPaths: true,
      },
    };

    it('flags all inline disable directives, blocks gm-lint-disable bypasses, and allows legitimate directives and strings', async () => {
      await withTempRepo(
        {
          'tools/pkg/core/bad.py': [
            'X = 1  # noqa: E501',
            'Y = 2  # type: ignore[assignment]',
            'Z = 3  # pyright: ignore[reportPrivateUsage]',
            '# ruff: noqa: F401',
            '# fmt: off',
            '# gm-lint-disable-next-line python/no-hardcoded-paths',
            'BAD_PATH = "C:/Windows/Fonts/arial.ttf"',
            'DOC_STR = "# noqa: E501 is mentioned in a string only"',
            'import bpy',
            'bpy.ops.mesh.select_all()  # blender-ops: selection requires operator',
            '',
          ].join('\n'),
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, NO_DISABLE_CONFIG);
          const disableDiags = diags.filter((d) => d.rule === 'python/no-inline-disable');
          expect(disableDiags.map((d) => d.line)).toEqual([1, 2, 3, 4, 5, 6]);
          const pathDiags = diags.filter((d) => d.rule === 'python/no-hardcoded-paths');
          expect(pathDiags.map((d) => d.line)).toEqual([7]);
        },
      );
    });

    it('is disabled by default when banInlineDisables is omitted or false', async () => {
      const DEFAULT_PY_CONFIG: GmLintConfig = {
        ...DEFAULT_CONFIG,
        python: {
          roots: ['tools'],
        },
      };

      await withTempRepo(
        {
          'tools/pkg/core/ok.py': 'X = 1  # noqa: E501\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, DEFAULT_PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/no-inline-disable')).toEqual([]);
        },
      );
    });
  });
});
