# SigCurve Agent & Developer Fast-Tooling Guide

## Fast Code Search
- **NEVER run `grep -rn` across the repo root or `packages/` / `apps/`** (crawls `node_modules/`, `target/`, `dist/`, and `test-results/`).
- **ALWAYS use `git grep`**:
  ```bash
  git grep -n "pattern" -- packages/ apps/ e2e/
  ```

## Fast Typecheck, Unit Tests, E2E & Rust
- `npm run typecheck` runs all 5 workspaces in parallel via `scripts/parallel-typecheck.mjs`.
- `npm test` runs Vitest scaling local forks to CPU cores (pass a single test file during iteration, e.g. `npx vitest run packages/stat-core/test/math-stats.test.ts`).
- `npm run test:e2e` runs Playwright with `fullyParallel: true` across multiple workers against `vite preview`.
- `apps/desktop/src-tauri/Cargo.toml` configures `[profile.dev] debug = "line-tables-only"` and `[profile.dev.package."*"] opt-level = 2, debug = 0`.
