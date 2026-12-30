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

## Python / Blender & Hygiene
- `python/no-comments` — Bans inline comments, banners, ticket IDs, TODOs, and commented-out code.
- `python/no-globals-injection` — Bans dynamic `globals()` injection.
- `python/no-sys-path-mutation` — Bans `sys.path.insert`/`append`.
- `python/no-hardcoded-paths` — Bans hardcoded machine-specific paths.
- `python/no-unannotated-bpy-ops` — Requires `# blender-ops: <reason>` on `bpy.ops.*` calls.
- `python/banned-dirs` — Bans grab-bag directories (`utils`, `helpers`, `misc`, `common`, `shared`) inside configured `python.roots` (enabled when `"python"` is configured in `gm-lint.json`).
- `python/no-any` — Bans `typing.Any` / `typing_extensions.Any` imports and `Any` type annotations inside configured `python.roots`.
- `python/import-boundaries` — Enforces Python slice import boundaries: `types/` may never import runtime slices (`core`, `blender`, `unreal`, `imaging`, `recipes`) or `bpy`/`bmesh`/`unreal` outside `if TYPE_CHECKING:`; `core/` may never import `bpy`/`bmesh`/`unreal`; `blender/` may never import `unreal`; `unreal/` may never import `bpy`/`bmesh`.
- `python/slice-structure` — Whitelists top-level subdirectories inside configured `python.packages` to `allowedPackageDirs` (default: `types`, `core`, `blender`, `unreal`, `imaging`, `recipes`, `tests`).
- `hygiene/no-bom`, `hygiene/line-endings`, `hygiene/copyright-header`, `hygiene/doc-paths`, `hygiene/no-binary-bloat`.
