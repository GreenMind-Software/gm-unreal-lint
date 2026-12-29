# AGENTS.md

Guidance for coding agents working in `gm-unreal-lint`.

## Stack & Commands

- Runtime: Bun (`bun test`, `bun run check-types`, `bun run src/cli.ts check .`)
- Parser: `web-tree-sitter` with `tree-sitter-wasms` (`tree-sitter-cpp.wasm`, `tree-sitter-python.wasm`)
- Every new rule must have unit tests in `tests/` and an entry in `src/cli.ts` (`ALL_RULES`) and `docs/rules.md`.
- Keep all rules studio-agnostic: studio-specific values (category root, module prefixes, copyright headers, ticket prefixes, whitelists) live in the consuming repo's `gm-lint.json`, never hardcoded in `src/`.
