# `@sigcurve/cli`

Headless command-line interface (`sigcurve`) for [SigCurve](https://github.com/jameshyojaelee/SigCurve) built on the same `@sigcurve/stat-core` scientific engine as SigCurve Desktop and Web Studio.

## Commands

- `sigcurve inspect <file> --json` — Inspect `.sigcurve.json`, Prism `.pzfx`/`.prism`, `.xlsx`, CSV/TSV, or any of the 11 bench instrument exports.
- `sigcurve auto <file> --apply --out <ws.sigcurve.json> --json` — Auto-analyze and generate instant publication plots.
- `sigcurve analyze` / `fit` / `plot` / `batch` / `convert` / `pivot` / `eject` / `bundle` — Full reproducible biostatistics, curve fitting, and publication figure pipelines (`svg`, `pdf`, `eps`, `png`, `tiff`).
- `sigcurve audit` / `verify` / `diff` / `git-init` — Reviewer #2 pre-submission CI gate, NIST StRD self-test, and Git semantic diffs.
- `sigcurve eln export` / `notion` / `ai-context` / `mcp` / `install-agent` — Multi-ELN publishing and 11-client AI agent MCP setup.

## License

MIT — see [LICENSE](./LICENSE).
