# Security Policy

## Supported Versions

Security fixes are applied to the latest commit on the `main` branch of `SigCurve`
(covering `@sigcurve/stat-core`, `@sigcurve/stat-data`, `@sigcurve/mcp-server`, the Web app,
and the Desktop Tauri host).

## Security & Scientific Integrity Architecture

- **Offline-First & Strict Offline Enforcement:** All statistical computation and SVG/PDF/code
  export executes locally with zero cloud telemetry.
- **OSI Handoff v2 & SVG Firewall:** Cross-studio handoffs verify RFC 8785 canonical JSON,
  `rawSha256`/`cleanSha256` provenance chains, and active-content-free SVG sanitization.
- **Closed Schema & Path Confinement:** MCP tools and desktop Vault writes enforce closed
  schemas, `O_NOFOLLOW`/atomic private files, and zero host-path leakage in envelopes.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via GitHub Security Advisories:
- https://github.com/jameshyojaelee/SigCurve/security/advisories/new

Please include:
1. Affected package (`stat-core`, `stat-data`, `mcp-server`, `apps/web`, or `apps/desktop`)
2. Minimal reproduction steps or fixture
3. Impact assessment (e.g., statistical integrity bypass, SVG/XSS firewall bypass, or path traversal)

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
