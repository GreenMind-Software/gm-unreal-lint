# gm-unreal-lint

Fast, zero-SDK **Tier-0** linter, formatter config bundle, and architecture guard for **Unreal Engine C++** and **Python / Blender** repositories.

Built by GreenMind Software so any studio can run strict PR linting on standard Linux GitHub Actions runners (`ubuntu-latest`) in seconds—without installing a 50 GB Unreal Engine SDK—while pairing with **Tier-1** `clang-tidy` and UBT checks on your build VM.

## What It Enforces

- **Unreal Engine C++ best practices:** `#pragma once`, `.generated.h` last, rooted `#include` paths, `TObjectPtr<T>` on `UPROPERTY` pointers, configurable `Category` root prefixes, `<MODULE>_API` exports, `ServerRpc_`/`OwningClientRpc_`/`MulticastRpc_` RPC naming, `HasAuthority()` checks in `Authoritative_*` methods, `.Build.cs` duplicate/editor-dep guards.
- **Strict comment policy:** Requires editor tooltips above `UPROPERTY`/`UFUNCTION`, allows public contract doc comments (<= 10 lines), copyright headers, and `SAFETY:`/linter directives, and bans inline comments, section banners, ticket IDs, TODOs, history narration, and commented-out code.
- **Module & Domain/Types/UI slice boundaries:** Enforces whitelisted root files/dirs, `Public/<Module>/` + `Private/` separation, dedicated `*Tests` modules, bans grab-bag `Utils/`/`Helpers/`/`Misc/` directories, and enforces `Types -> Domain -> Ui` include boundaries.
- **Python & Blender hygiene & architecture:** Pairs with `ruff`, `basedpyright` (strict), and `tach`, adding AST checks for `snake_case.py` filenames, comment discipline, `globals()` injection, `sys.path` mutation, hardcoded paths, unannotated `bpy.ops.*` calls, plus opt-in `"python"` architecture guards (`python/banned-dirs`, `python/no-any`, `python/import-boundaries`, `python/slice-structure`).
- **Repo & documentation hygiene:** Zero UTF-8 BOMs, LF line endings, copyright headers, no committed `.log`/`.npy` bloat, lowercase `kebab-case.md` in `docs/`, and broken markdown link verification.

## Quick Start

```bash
# Scaffold .clang-format, .clang-tidy, .editorconfig, .gitattributes, and gm-lint.json
bunx github:GreenMind-Software/gm-unreal-lint init .

# Run Tier-0 lint locally
bunx github:GreenMind-Software/gm-unreal-lint check .
```

### Python Architecture & Boundaries (`gm-lint.json`)

Add an optional `"python"` block to `gm-lint.json` to enable Python architecture and slice boundary rules (C++-only repos without `"python"` are unaffected):

```json
{
  "python": {
    "roots": ["tools"],
    "packages": ["tools/my_pkg"],
    "bannedDirs": ["utils", "helpers", "misc", "common", "shared"],
    "allowedPackageDirs": ["types", "core", "blender", "unreal", "imaging", "recipes", "tests"]
  }
}
```

When `"python"` is configured, `gm-unreal-lint` enforces:
- `python/banned-dirs` — Bans grab-bag directories (`utils`, `helpers`, `misc`, `common`, `shared`) inside `python.roots`.
- `python/no-any` — Bans `typing.Any` imports and `: Any` / `-> Any` type annotations inside `python.roots`.
- `python/import-boundaries` — Keeps `types/` free of runtime slices (`core`, `blender`, `unreal`, `imaging`, `recipes`) and runtime `bpy`/`bmesh`/`unreal` imports (allowed inside `if TYPE_CHECKING:`), keeps `core/` free of `bpy`/`bmesh`/`unreal`, keeps `blender/` free of `unreal`, and keeps `unreal/` free of `bpy`/`bmesh`.
- `python/slice-structure` — Whitelists top-level subdirectories of each package in `python.packages` to `allowedPackageDirs`.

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
