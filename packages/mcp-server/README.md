# `@sigcurve/mcp-server`

Model Context Protocol (MCP) server and localhost WebSocket canvas bridge for [SigCurve](https://github.com/jameshyojaelee/SigCurve).

## Highlights

- **37 Annotated Tools, 10 Live Resources, 7 Workflow Prompts:** Full coverage of workspace management, 11 bench instrument auto-importers, hypothesis tests, REML mixed-effects, 4PL/5PL nonlinear regression, SuperPlots, Style Copy, Reviewer #2 audits, reproducible `.zip` bundles, and Multi-ELN exports.
- **Multimodal Vision:** `render_plot` and `critique_and_fix_figure` return native `image/png` blocks via a pure-TS software rasterizer (zero headless browser dependency).
- **Transports & Security:** STDIO (`sigcurve-mcp`, default), authenticated Streamable HTTP (`http://127.0.0.1:47842/mcp`), and authenticated localhost WebSocket canvas sync (`ws://127.0.0.1:47841`) with workspace path containment.

## Documentation

See the repository [`docs/AGENT_INTEGRATION.md`](https://github.com/jameshyojaelee/SigCurve/blob/main/docs/AGENT_INTEGRATION.md) for full tool schemas, security settings, and client configuration.

## License

MIT — see [LICENSE](./LICENSE).
