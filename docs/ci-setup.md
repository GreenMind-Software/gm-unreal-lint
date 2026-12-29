# Tier-0 and Tier-1 CI Setup

## Tier-0 (Pull Requests on `ubuntu-latest`)

Runs in under 30 seconds without Unreal Engine installed:
1. `gitleaks` secret scanning
2. `gm-unreal-lint check . --format github`
3. `clang-format --dry-run --Werror`
4. `ruff check`, `ruff format --check`, `basedpyright`, and `tach check` (when Python is enabled)

## Tier-1 (Post-Merge on Unreal Build VM)

Runs alongside your Unreal Engine build and automation test suite:
1. Generate compilation database via `UnrealBuildTool -Mode=GenerateClangDatabase`
2. Run `clang-tidy` using `configs/.clang-tidy`
3. Run headless Unreal automation tests (`-nullrhi`)
