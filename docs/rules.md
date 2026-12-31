# Rule Reference

All rules default to `error` and can be disabled per repository in `gm-lint.json` under `"rules": { "<rule-id>": "off" }` or suppressed inline with `// gm-lint-disable-next-line <rule-id>`.

## C++ Comments
- `cpp/no-banners` — Bans section-divider banners (`// ====`, `// ----`).
- `cpp/no-ticket-or-todo` — Bans ticket IDs (`GREEN-NN`, etc.), `TODO`/`FIXME`, and history narration (`used to`, `previously`).
- `cpp/no-commented-out-code` — Bans commented-out C++ statements.
- `cpp/max-comment-length` — Limits tooltip and contract doc blocks to `maxCommentLines` (default `10`).
- `cpp/no-inline-comments` — Bans inline implementation comments outside UE tooltips, public contract docs, copyright headers, and `SAFETY:`/linter directives.

## Unreal Engine C++
- `ue/require-editor-tooltip` — Requires a tooltip comment immediately above `UPROPERTY` and `UFUNCTION`.
- `ue/category-prefix` — Requires `Category = "..."` to match `categoryRoot` (e.g. `GreenMind|Platform`).
- `ue/tobjectptr` — Requires `TObjectPtr<T>` instead of raw `UObject*`/`AActor*` in `UPROPERTY`.
- `ue/api-export` — Requires `<MODULE>_API` on public `UCLASS` and `USTRUCT` declarations.
- `ue/rpc-naming` — Enforces `ServerRpc_`, `OwningClientRpc_`, and `MulticastRpc_` prefixes.
- `ue/authoritative-check` — Requires `HasAuthority()` or `EnsureAuthority()` in `Authoritative_*` implementations (exempting `*GameMode*`).
- `ue/pragma-once` — Requires `#pragma once` in all headers.
- `ue/generated-h-last` — Requires `.generated.h` to be the last `#include`.
- `ue/rooted-includes` — Bans relative `../` and bare sibling includes.
- `ue/no-using-namespace` — Bans file-scope `using namespace`.
- `ue/no-anon-namespace-header` — Bans anonymous namespaces in `.h` files.
- `ue/build-cs-duplicate-dep` — Bans duplicate module names in `*.Build.cs`.
- `ue/build-cs-no-editor-dep-in-runtime` — Bans `UnrealEd` in runtime modules.
- `ue/build-cs-module-boundaries` — Enforces per-module `bannedDeps` patterns across `PublicDependencyModuleNames`, `PrivateDependencyModuleNames`, and `DynamicallyLoadedModuleNames` (`.AddRange` and `.Add`).
- `ue/uplugin-boundaries` — Validates `*.uplugin` plugin dependencies (`bannedPlugins`, `allowedPlugins`, `optionalPlugins`) and verifies module `Type` matches configured `ModuleConfig.kind`.

## Naming & Architecture
- `naming/ue-type-prefix` — Enforces `U`/`A`/`I`, `F`, `E` prefixes and `b` prefix on `bool` `UPROPERTY` fields.
- `naming/module-prefix` — Enforces `symbolPrefix` on public headers.
- `naming/pascal-case-acronyms` — Enforces `PascalCase` acronyms (`Ai`, `Ui`, `Eos`, `Eqs`).
- `naming/python-snake-case` — Enforces `snake_case.py` filenames.
- `naming/docs-kebab-case` — Enforces lowercase `kebab-case.md` inside `docs/`.
- `arch/root-whitelist` — Enforces `allowedRootFiles` and `allowedRootDirs`.
- `arch/module-structure` — Enforces `Public/<Module>/` + `Private/` layout and dedicated `*Tests` modules.
- `arch/no-grab-bag-dirs` — Bans `Utils/`, `Helpers/`, `Misc/`, `Shared/`.
- `arch/slice-boundaries` — Enforces `Types -> Domain -> Ui` include boundaries.
- `arch/external-include-boundaries` — Enforces cross-module and external `#include` boundaries configured via `cppBoundaries.bannedIncludes` and per-module `bannedIncludes` (using tree-sitter `preproc_include` AST nodes).
- `arch/banned-base-classes` — Bans direct inheritance from configured raw base classes (`cppBoundaries.bannedBaseClasses`) and suggests the configured base abstraction.
- `arch/banned-cpp-apis` — Bans direct references/calls to configured C++ symbols (`cppBoundaries.bannedApis`) outside comments and string literals.

## Python / Blender & Hygiene
- `python/no-comments` — Bans inline comments, banners, ticket IDs, TODOs, and commented-out code.
- `python/root-structure` — Whitelists top-level entries inside `python.toolsRoot` (when `allowedRootEntries` or `toolsRoot` is configured) and bans loose `tools/*.py` scripts.
- `python/filename-casing` — Enforces `snake_case.py` (or `__init__.py`/`__main__.py`) and `snake_case` directories under `python.roots` excluding `typings/` (default on when `"python"` is configured; toggle with `python.enforceSnakeCase`).
- `python/no-milestone-names` — Bans release/milestone tokens (`ea01`..`ea99`, `ea_01`..`ea_99`, `pass1`..`pass9`, `sprint1`..`sprint99`) in Python directory and file names under `python.roots`.
- `python/no-direct-engine-boilerplate` — When `python.banDirectEngineBoilerplate: true`, flags direct calls to `create_material_expression`, `AssetImportTask`, `FbxImportUI`, `bpy.ops.export_scene.fbx`, and `ImageFont.truetype` and directs callers to `gmtools.unreal.materials`, `gmtools.unreal.importer`, `gmtools.blender.export`, and `gmtools.imaging.fonts`.
- `python/no-globals-injection` — Bans dynamic `globals()[...] = ...` and `globals().update(...)` injection.
- `python/no-sys-path-mutation` — Bans `sys.path.insert`/`append` (`python.banSysPathMutation`).
- `python/no-hardcoded-paths` — Bans machine-specific absolute paths (`C:\`, `C:/`, `D:\`, `E:\`, `E:/`, `/Users/`, `/home/`) in string literals (`python.banHardcodedPaths`; supports `# gm-lint-disable-next-line python/no-hardcoded-paths`).
- `python/require-blender-ops-reason` — When `python.requireBlenderOpsReason: true`, requires `# blender-ops: <reason>` on the same or immediately preceding line for all `bpy.ops.*` calls under `python.roots`.
- `python/no-unannotated-bpy-ops` — Legacy rule requiring `# blender-ops: <reason>` on `bpy.ops.*` calls when `python.requireBlenderOpsReason` is not set.
- `python/pipeline-entrypoint` — When `python.requirePipelineEntrypoint: true`, requires `if __name__ == "__main__":` in non-`__init__.py` files inside `pipelines/` directories.
- `python/recipe-contract` — When `python.enforceRecipeContract: true`, requires every non-private `.py` module inside a `recipes/` directory (skipping `__init__.py`, `_*` helpers, and patterns in `python.recipeContractExclude`) to export a typed module-level `RECIPE` assignment (`RECIPE = ...` or `RECIPE: T = ...`).
- `python/no-binary-artifacts` — When `python.banBinaryArtifacts: true`, bans `.png`, `.jpg`, `.jpeg`, `.webp`, `.tga`, `.psd`, `.log` anywhere inside `python.toolsRoot`/`python.roots`, and `.npy` outside `data/`.
- `python/banned-dirs` — Bans grab-bag directories (`utils`, `helpers`, `misc`, `common`, `shared`, `lib`) inside configured `python.roots` (enabled when `"python"` is configured in `gm-lint.json`).
- `python/no-any` — Bans `typing.Any` / `typing_extensions.Any` imports and `Any` type annotations inside configured `python.roots`.
- `python/import-boundaries` — Enforces Python slice import boundaries: `types/` may never import runtime slices (`core`, `blender`, `unreal`, `imaging`, `audio`, `layers`, `recipes`, `pipelines`) or `bpy`/`bmesh`/`unreal` outside `if TYPE_CHECKING:`; `core/` may never import `bpy`/`bmesh`/`unreal`; `blender/` may never import `unreal`; `unreal/` may never import `bpy`/`bmesh`.
- `python/slice-structure` — Whitelists top-level subdirectories inside configured `python.packages` via `allowedPackageDirs` (configurable globally or per package; default: `types`, `core`, `blender`, `unreal`, `imaging`, `audio`, `layers`, `recipes`, `pipelines`, `tests`).
- `python/max-file-lines` — When `python.maxFileLines` is set (> 0), flags any Python file under `python.roots` whose line count exceeds `maxFileLines`.
- `python/max-function-lines` — When `python.maxFunctionLines` is set (> 0), flags any top-level `def` / `async def` function under `python.roots` whose body span exceeds `maxFunctionLines`.
- `python/no-top-level-pipeline-exec` — When `python.banTopLevelPipelineExec: true`, flags any module under `pipelines/` (excluding `__init__.py`) that executes top-level control flow (`for`, `while`, `with`, `try`) or standalone function calls outside `if __name__ == "__main__":` (skipping imports, `def`/`class`, docstrings, assignments, and `if TYPE_CHECKING:` blocks).
- `python/no-inline-disable` — When `python.banInlineDisables: true` (or top-level `banDisableDirectives: true`), bans all inline linter/type-checker/formatter disable comments (`# noqa`, `# ruff: noqa`, `# ruff: disable`, `# type: ignore`, `# pyright: ignore`, `# pyright: report*`, `# gm-lint-disable`, `# pylint: disable`, `# flake8: noqa`, `# mypy:`, `# nosec`, `# fmt: off`, `# fmt: skip`) in Python files under `python.roots` and disables `# gm-lint-disable` suppression handling on Python files so inline disables cannot bypass any rule.
- `hygiene/no-bom`, `hygiene/line-endings`, `hygiene/copyright-header`, `hygiene/doc-paths`, `hygiene/no-binary-bloat`, `hygiene/banned-terms`, `hygiene/no-lint-disable`.
