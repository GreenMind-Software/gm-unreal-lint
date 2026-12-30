# gm-unreal-lint

Fast, zero-SDK **Tier-0** linter, formatter config bundle, and architecture guard for **Unreal Engine C++** and **Python / Blender** repositories.

Built by GreenMind Software so any studio can run strict PR linting on standard Linux GitHub Actions runners (`ubuntu-latest`) in seconds—without installing a 50 GB Unreal Engine SDK—while pairing with **Tier-1** `clang-tidy` and UBT checks on your build VM.

## What It Enforces

- **Unreal Engine C++ best practices:** `#pragma once`, `.generated.h` last, rooted `#include` paths, `TObjectPtr<T>` on `UPROPERTY` pointers, configurable `Category` root prefixes, `<MODULE>_API` exports, `ServerRpc_`/`OwningClientRpc_`/`MulticastRpc_` RPC naming, `HasAuthority()` checks in `Authoritative_*` methods, `.Build.cs` duplicate/editor-dep guards.
- **Strict comment policy:** Requires editor tooltips above `UPROPERTY`/`UFUNCTION`, allows public contract doc comments (<= 10 lines), copyright headers, and `SAFETY:`/linter directives, and bans inline comments, section banners, ticket IDs, TODOs, history narration, and commented-out code.
- **Module & Domain/Types/UI slice boundaries:** Enforces whitelisted root files/dirs, `Public/<Module>/` + `Private/` separation, dedicated `*Tests` modules, bans grab-bag `Utils/`/`Helpers/`/`Misc/` directories, and enforces `Types -> Domain -> Ui` include boundaries.
- **Python & Blender hygiene & architecture:** Pairs with `ruff`, `basedpyright` (strict), and `tach` (auto-detecting `tools/pyproject.toml` with `uv` or falling back to root `pyproject.toml`), adding AST checks for comment discipline, `globals()` injection, `sys.path` mutation, hardcoded paths, unannotated `bpy.ops.*` calls, plus opt-in `"python"` architecture & hygiene guards (`python/root-structure`, `python/filename-casing`, `python/no-milestone-names`, `python/no-direct-engine-boilerplate`, `python/require-blender-ops-reason`, `python/pipeline-entrypoint`, `python/no-binary-artifacts`, `python/banned-dirs`, `python/no-any`, `python/import-boundaries`, `python/slice-structure`).
- **Repo & documentation hygiene:** Zero UTF-8 BOMs, LF line endings, copyright headers, no committed `.log`/`.npy` bloat, lowercase `kebab-case.md` in `docs/`, and broken markdown link verification.

## Quick Start

```bash
# Scaffold .clang-format, .clang-tidy, .editorconfig, .gitattributes, and gm-lint.json
bunx github:GreenMind-Software/gm-unreal-lint init .

# Run Tier-0 lint locally
bunx github:GreenMind-Software/gm-unreal-lint check .
```

### Python Architecture & Boundaries (`gm-lint.json`)

Add an optional `"python"` block to `gm-lint.json` to enable Python architecture and hygiene rules (C++-only repos without `"python"` are unaffected):

```json
{
  "python": {
    "toolsRoot": "tools",
    "roots": ["tools"],
    "allowedRootEntries": ["pyproject.toml", "uv.lock", "typings", "data", "scripts", "README.md"],
    "packages": [
      {
        "name": "gmtools",
        "path": "tools/gmtools",
        "allowedPackageDirs": ["types", "core", "blender", "unreal", "imaging", "audio", "layers", "tests"]
      },
      {
        "name": "my_game_tools",
        "path": "tools/my_game_tools",
        "allowedPackageDirs": ["types", "recipes", "pipelines", "tests"]
      }
    ],
    "bannedDirs": ["utils", "helpers", "misc", "common", "shared", "lib"],
    "enforceSnakeCase": true,
    "banDirectEngineBoilerplate": true,
    "banSysPathMutation": true,
    "banHardcodedPaths": true,
    "requireBlenderOpsReason": true,
    "requirePipelineEntrypoint": true,
    "banBinaryArtifacts": true
  }
}
```

When `"python"` is configured, `gm-unreal-lint` enforces:
- `python/root-structure` — Whitelists top-level entries inside `toolsRoot` (when `allowedRootEntries` or `toolsRoot` is set) and bans loose `tools/*.py` scripts.
- `python/filename-casing` — Enforces `snake_case.py` (or `__init__.py`/`__main__.py`) and `snake_case` directories under `python.roots`, excluding `typings/` (enabled by default; toggle with `enforceSnakeCase`).
- `python/no-milestone-names` — Bans release/milestone tokens (`ea01`..`ea99`, `ea_01`..`ea_99`, `pass1`..`pass9`, `sprint1`..`sprint99`) in Python directory and file names under `python.roots`.
- `python/no-direct-engine-boilerplate` — When `banDirectEngineBoilerplate: true` (for game repos consuming `gmtools`), flags direct `create_material_expression`, `AssetImportTask`, `FbxImportUI`, `bpy.ops.export_scene.fbx`, and `ImageFont.truetype` calls in favor of `gmtools.*` helpers.
- `python/no-sys-path-mutation` — Bans `sys.path.insert(...)` and `sys.path.append(...)` under `python.roots` (`banSysPathMutation`).
- `python/no-hardcoded-paths` — Bans machine-specific absolute paths (`C:\`, `C:/`, `D:\`, `E:\`, `E:/`, `/Users/`, `/home/`) in string literals under `python.roots` (`banHardcodedPaths`; supports `# gm-lint-disable-next-line python/no-hardcoded-paths`).
- `python/require-blender-ops-reason` — When `requireBlenderOpsReason: true`, flags `bpy.ops.*` calls missing `# blender-ops: <reason>` on the same or immediately preceding line.
- `python/no-globals-injection` — Always active when `"python"` is configured; flags `globals()[...] = ...` and `globals().update(...)`.
- `python/pipeline-entrypoint` — When `requirePipelineEntrypoint: true`, requires `if __name__ == "__main__":` in non-`__init__.py` files inside `pipelines/` directories.
- `python/no-binary-artifacts` — When `banBinaryArtifacts: true`, flags `.png`, `.jpg`, `.jpeg`, `.webp`, `.tga`, `.psd`, `.log` anywhere inside `toolsRoot`/`roots` and `.npy` outside `data/`.
- `python/banned-dirs` — Bans grab-bag directories (`utils`, `helpers`, `misc`, `common`, `shared`, `lib`) inside `python.roots`.
- `python/no-any` — Bans `typing.Any` imports and `: Any` / `-> Any` type annotations inside `python.roots`.
- `python/import-boundaries` — Keeps `types/` free of runtime slices (`core`, `blender`, `unreal`, `imaging`, `audio`, `layers`, `recipes`, `pipelines`) and runtime `bpy`/`bmesh`/`unreal` imports (allowed inside `if TYPE_CHECKING:`), keeps `core/` free of `bpy`/`bmesh`/`unreal`, keeps `blender/` free of `unreal`, and keeps `unreal/` free of `bpy`/`bmesh`.
- `python/slice-structure` — Whitelists top-level subdirectories of each package in `python.packages` via `allowedPackageDirs` (configurable globally or per package).

### GitHub Actions (Tier-0 PR Workflow)

```yaml
name: Tier-0 Lint

on:
  pull_request:
  push:
    branches: [main]

jobs:
  lint:
    uses: GreenMind-Software/gm-unreal-lint/.github/workflows/reusable-lint.yml@main
    with:
      check-clang-format: true
      check-python: false
```

## Documentation

- [Rule Reference](docs/rules.md)
- [Domain / Types / UI Architecture](docs/architecture.md)
- [Tier-0 & Tier-1 CI Setup](docs/ci-setup.md)
