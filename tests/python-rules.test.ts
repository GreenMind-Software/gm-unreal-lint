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

    it('flags utils, helpers, misc, common, and shared directories inside Python roots', async () => {
      await withTempRepo(
        {
          'tools/gmtools/utils/a.py': 'X = 1\n',
          'tools/gmtools/utils/b.py': 'Y = 2\n',
          'tools/gmtools/core/helpers/c.py': 'Z = 3\n',
          'tools/misc/d.py': 'W = 4\n',
          'tools/common/e.py': 'V = 5\n',
          'tools/shared/f.py': 'U = 6\n',
          'outside/utils/ignored.py': 'OK = 7\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          const banned = diags.filter((d) => d.rule === 'python/banned-dirs');
          const files = banned.map((d) => d.file).sort();
          expect(files).toEqual([
            'tools/common',
            'tools/gmtools/core/helpers',
            'tools/gmtools/utils',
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
          'tools/gmtools/recipes/preset.py': 'X = 1\n',
          'tools/gmtools/tests/test_engine.py': 'X = 1\n',
        },
        async (dir) => {
          const diags = await lintWorkspace(dir, PY_CONFIG);
          expect(diags.filter((d) => d.rule === 'python/slice-structure')).toEqual([]);
        },
      );
    });

    it('flags non-whitelisted top-level subdirectories and respects custom allowedPackageDirs', async () => {
      await withTempRepo(
        {
          'gm-lint.json': JSON.stringify({
            python: {
              roots: ['tools'],
              packages: [
                'tools/gmtools',
                {
                  name: 'gmlayers',
                  path: 'tools/gmlayers',
                  allowedPackageDirs: ['types', 'core', 'custom_slice'],
                },
              ],
            },
          }),
          'tools/gmtools/legacy/old.py': 'X = 1\n',
          'tools/gmtools/scripts/run.py': 'X = 1\n',
          'tools/gmlayers/custom_slice/ok.py': 'X = 1\n',
          'tools/gmlayers/recipes/not_allowed_here.py': 'X = 1\n',
        },
        async (dir) => {
          const config = loadConfig(dir);
          const diags = await lintWorkspace(dir, config);
          const structDiags = diags.filter((d) => d.rule === 'python/slice-structure');
          expect(structDiags.map((d) => d.file).sort()).toEqual([
            'tools/gmlayers/recipes',
            'tools/gmtools/legacy',
            'tools/gmtools/scripts',
          ]);
        },
      );
    });
  });
});
