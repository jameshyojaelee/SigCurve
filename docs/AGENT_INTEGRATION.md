# SigCurve AI Agent, CLI & MCP Integration Guide

SigCurve is built **AI-native from day one**: every statistical test, REML mixed model, nonlinear curve fit, Reviewer #2 integrity audit, figure layout critique, multi-ELN exporter, and code-ejection routine lives once in `@sigcurve/stat-core` and `@sigcurve/stat-data`, and runs identically across Desktop, Web Studio, headless CLI (`sigcurve`), and the Model Context Protocol server (`sigcurve-mcp`).

---

## 1. Suite Port Allocation & Zero Collisions

SigCurve runs cleanly alongside its local-first scientific workbench siblings (`pStash` and `FlowCyto`) with dedicated localhost ports:

| Workbench | Localhost WS Canvas Bridge | Streamable HTTP MCP Endpoint | Environment Variables |
| :--- | :--- | :--- | :--- |
| **pStash** | `ws://127.0.0.1:47821` | `http://127.0.0.1:47822/mcp` | `PSTASH_WS_PORT`, `PSTASH_MCP_PORT` |
| **FlowCyto** | `ws://127.0.0.1:47831` | `http://127.0.0.1:47832/mcp` | `FLOWCYTO_WS_PORT`, `FLOWCYTO_MCP_PORT` |
| **SigCurve** | **`ws://127.0.0.1:47841`** | **`http://127.0.0.1:47842/mcp`** | `SIGCURVE_WS_PORT=47841`, `SIGCURVE_WS_URL=ws://127.0.0.1:47841`, `SIGCURVE_MCP_URL=http://127.0.0.1:47842/mcp` |

---

## 2. One-Command Setup for All 11 AI Clients

Configure one client or all 11 supported AI coding/desktop assistants atomically via CLI or from SigCurve Desktop's **Agent Hub**:

```bash
# Preview exact file paths and changes without writing anything
sigcurve install-agent all --dry-run --json

# Install non-destructively across all 11 AI clients (creates timestamped .bak backups first)
sigcurve install-agent all

# Or configure a single client
sigcurve install-agent claude-code
sigcurve install-agent cursor
sigcurve install-agent codex
```

### 2.1 Supported Clients, Config Paths & Formats

| Target ID | Client | Format | Schema Key | Standard OS Config Path |
| :--- | :--- | :---: | :--- | :--- |
| `claude-code` | Claude Code | JSON | `mcpServers.sigcurve` | `~/.claude.json` |
| `claude-desktop` | Claude Desktop / Cowork | JSON | `mcpServers.sigcurve` | macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`<br>Windows: `%APPDATA%\Claude\claude_desktop_config.json`<br>Linux: `$XDG_CONFIG_HOME/Claude/claude_desktop_config.json` |
| `cursor` | Cursor | JSON | `mcpServers.sigcurve` | `~/.cursor/mcp.json` |
| `windsurf` | Windsurf | JSON | `mcpServers.sigcurve` | `~/.codeium/windsurf/mcp_config.json` |
| `cline` | Cline (VS Code) | JSON | `mcpServers.sigcurve` (`disabled: false`) | macOS: `~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json`<br>Windows: `%APPDATA%\Code\User\globalStorage\saoudrizwan.claude-dev\settings\cline_mcp_settings.json`<br>Linux: `$XDG_CONFIG_HOME/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json` |
| `continue` | Continue | JSON | `mcpServers` array/map (`name: "sigcurve"`) | `~/.continue/config.json` |
| `codex` | OpenAI Codex | TOML | `[mcp_servers.sigcurve]` | `~/.codex/config.toml` |
| `antigravity` | Antigravity | JSON | `mcpServers.sigcurve` | `~/.gemini/antigravity/mcp_config.json` |
| `vscode` | VS Code | JSON | `servers.sigcurve` (`type: "stdio"`) | macOS: `~/Library/Application Support/Code/User/mcp.json`<br>Windows: `%APPDATA%\Code\User\mcp.json`<br>Linux: `$XDG_CONFIG_HOME/Code/User/mcp.json` |
| `gemini-cli` | Gemini CLI | JSON | `mcpServers.sigcurve` | `~/.gemini/settings.json` |
| `chatgpt` | ChatGPT Connector | Markdown | `<!-- sigcurve:start --> ... <!-- sigcurve:end -->` | `~/.sigcurve/SIGCURVE_CHATGPT.md` |

### 2.2 Safety Guarantees of the Config Installer
- **Non-destructive merging:** Preserves all unrelated top-level keys, other MCP servers, TOML comments (`toml_edit`), and existing user notes in Markdown files.
- **Timestamped `.bak` backups:** Before modifying any existing config file, writes an atomic `O_CREAT | O_EXCL` backup (`<file>.<YYYYMMDDTHHMMSSZ>.bak`).
- **Atomic writes:** Writes to a unique same-directory temp file, calls `sync_all()`, and atomically renames into place.
- **Strict symlink defense:** Inspects parent directories, target paths, and candidate backup paths via `symlink_metadata` / `lstat`—refusing live symlinks, dangling symlinks, and malformed existing configs without touching disk.

### 2.3 Manual Configuration Snippets

**JSON (`mcpServers` — Claude Code, Claude Desktop, Cursor, Windsurf, Antigravity, Gemini CLI):**
```json
{
  "mcpServers": {
    "sigcurve": {
      "command": "sigcurve-mcp",
      "args": [],
      "env": {
        "SIGCURVE_WS_PORT": "47841",
        "SIGCURVE_WS_URL": "ws://127.0.0.1:47841",
        "SIGCURVE_MCP_URL": "http://127.0.0.1:47842/mcp"
      }
    }
  }
}
```

**TOML (OpenAI Codex — `~/.codex/config.toml`):**
```toml
[mcp_servers.sigcurve]
command = "sigcurve-mcp"
args = []

[mcp_servers.sigcurve.env]
SIGCURVE_WS_PORT = "47841"
SIGCURVE_WS_URL = "ws://127.0.0.1:47841"
SIGCURVE_MCP_URL = "http://127.0.0.1:47842/mcp"
```

---

## 3. MCP Transports, Live Canvas Sync & Agent Activity Feed

### 3.1 STDIO Transport (Default)
Used automatically by local MCP clients (`claude-code`, `claude-desktop`, `cursor`, `codex`, `antigravity`, `vscode`, etc.):
```bash
sigcurve-mcp
# or via CLI:
sigcurve mcp --stdio
```

### 3.2 Origin-Hardened Streamable HTTP Transport (`:47842/mcp`)
For ChatGPT connectors, remote-capable local runners, or HTTP tooling:
```bash
export SIGCURVE_MCP_TOKEN="$(openssl rand -hex 24)"
sigcurve mcp --http --port 47842 --token "$SIGCURVE_MCP_TOKEN"
# Endpoint: http://127.0.0.1:47842/mcp
```
Binds strictly to `127.0.0.1` and enforces exact `Host` and `Origin` allowlists plus duplicate-header rejection.

### 3.3 Live Canvas WebSocket Bridge (`ws://127.0.0.1:47841`) & `agent_activity` Events
When SigCurve Desktop is running, its embedded Rust WebSocket bridge listens on `ws://127.0.0.1:47841`. Whenever an external MCP agent runs a mutating tool (`create_table`, `update_cells`, `import_file`, `pivot_tidy_csv`, `notion_import`, `toggle_exclusion`, `apply_transform`, `fit_curve`, `configure_plot`, `copy_graph_style`, `clone_family_template`, `compose_layout`, `auto_analyze_study`, `audit_peer_review` with `applySafeFixes`, `critique_and_fix_figure` with `applyFixes`, `apply_ai_patch`, `export_repro_bundle`), the MCP server broadcasts:
1. The domain workspace mutation frame (including `{ agentAction, summary, workspace }` when syncing full studio state).
2. A structured **`agent_activity`** event (`{ type: "agent_activity", timestamp, payload: { tool, summary, timestamp, tableId?, plotId? } }`) so the Desktop/Web Studio AI Assistant Drawer displays a live animated Agent Activity feed with 1-click Undo!

---

## 4. MCP Capabilities Reference (37 Tools · 10 Resources · 7 Prompts)

Every tool ships with official **MCP 2025-03-26 `annotations`** (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) so AI hosts can apply accurate approval policies.

### 4.1 The 37 MCP Tools

| Category | Tool Name | Purpose | Key Annotations |
| :--- | :--- | :--- | :--- |
| **Workspace & I/O (8)** | `workspace_info` | Inspect active workspace metadata, tables, analyses, plots, and exclusions | `readOnlyHint: true` |
| | `create_table` | Create any of the 8 Prism-compatible table archetypes (`xy`, `column`, `grouped`, `nested`, `contingency`, `survival`, `parts_of_whole`, `multiple_variables`) | `destructiveHint: false` |
| | `update_cells` | Batch-update cell values, row titles, or subcolumns with audit provenance | `idempotentHint: true` |
| | `import_file` | Import `.sigcurve.json`, Prism `.pzfx` (v5–9) &amp; `.prism` (v10) tables, `.xlsx`, `.csv`/`.tsv`, FlowCyto `.pzfx`, or any of the 11 auto-detected bench instruments (TapeStation, Qubit, NanoDrop, Bio-Rad CFX, QuantStudio, Seahorse XF, Incucyte, BMG LABTECH, BioTek Gen5, SoftMax Pro, Tecan Magellan) with instant Drop-to-Plot recipes | `destructiveHint: false` |
| | `pivot_tidy_csv` | Auto-detect and pivot tidy long-format R/pandas CSV (inline or workspace file) into a Prism `xy`, `column`, `grouped`, or `nested` (SuperPlot) DataTable | `destructiveHint: false` |
| | `clone_family_template` | Duplicate a DataTable and its entire linked family (chained transforms, analyses, plots with remapped IDs), optionally clearing cell values for a new plate | `destructiveHint: false` |
| | `export_file` | Export or convert workspace/tables to `.sigcurve.json`, Prism `.pzfx` (v5–9) &amp; `.prism` (v10) tables, `.xlsx`, or `.csv` | `idempotentHint: true` |
| | `toggle_exclusion` | Non-destructively exclude or restore cells with recorded `reason` and `source` (`manual` / `rout` / `grubbs`) | `destructiveHint: false` |
| **Transforms & Stats (9)** | `apply_transform` | Chain `log10`, `ln`, `normalize_0_100`, `baseline_subtract`, `fold_change`, `ddCt`, `prune_rows`, or safe AST `formula_col` | `destructiveHint: false` |
| | `run_descriptive` | Mean, SD, SEM, median, IQR, 95% CI, geometric mean/SD factor, CV% | `readOnlyHint: true` |
| | `check_assumptions` | Shapiro-Wilk, D'Agostino-Pearson, Anderson-Darling, lognormality AICc, Brown-Forsythe, Levene, Bartlett | `readOnlyHint: true` |
| | `detect_outliers` | Motulsky-Brown ROUT ($Q$ FDR) or Grubbs ESD with optional non-destructive flagging | `destructiveHint: false` |
| | `run_hypothesis_test` | 1- & 2-sample Student/Welch/Paired/Ratio-Paired t, Mann-Whitney, Wilcoxon, Contingency (Fisher/χ²/Baptista-Pike) + effect sizes | `readOnlyHint: true` |
| | `run_anova_reml` | 1-way & Type III 2-way ANOVA, GG/HF RM-ANOVA, REML mixed-effects (missing RM cells, Satterthwaite df), Nested t/ANOVA, all 9 post-hoc methods | `readOnlyHint: true` |
| | `run_survival` | Kaplan-Meier curves, Greenwood SE, log-log CIs, Brookmeyer-Crowley median CI, Log-rank / GBW tests, Mantel-Haenszel & Log-rank HRs | `readOnlyHint: true` |
| | `run_roc` | ROC curve, DeLong exact SE & 2-curve AUC comparison, Wilson sensitivity/specificity CIs, Youden's $J$ cutoff | `readOnlyHint: true` |
| | `run_correlation_pca` | Pearson/Spearman/Kendall correlation matrices (BH-FDR) and SVD PCA scores/loadings/variance | `readOnlyHint: true` |
| **Nonlinear Regression (3)** | `fit_curve` | Multi-start QR Levenberg-Marquardt across 25+ equations + safe AST custom equations, weighting, robust loss, global sharing, profile-likelihood CIs | `readOnlyHint: false` |
| | `compare_models` | Extra sum-of-squares $F$-test and $\text{AIC}_c$ comparison (nested equations or shared-parameter global fits) | `readOnlyHint: true` |
| | `interpolate_unknowns` | Interpolate unknown X from Y (or Y from X) with confidence intervals from a fitted curve | `readOnlyHint: true` |
| **Figures, Style Copy &amp; Vision (6)** | `configure_plot` | Configure plot archetype (`points_mean_sd`, `superplot`, `xy`, `survival`, `roc`, `pca_biplot`, etc.), palettes, axes, brackets, annotations | `idempotentHint: true` |
| | `copy_graph_style` | Style Copy — copy visual styling (palette, representation, error bars, journal dimensions, typography, legend, axis grid/ticks, bracket/series styling) onto a target `plotId` or `'all'` plots | `idempotentHint: true` |
| | `compose_layout` | Assemble multi-panel journal figure artboards (`nature-1col`/`2col`, `cell`, `science`, `pnas`, `elife`) with panel badges | `idempotentHint: true` |
| | `render_plot` | Render physical-mm `SceneGraph` to a native multimodal **`image/png`** content block for visual AI inspection | `readOnlyHint: true` |
| | `critique_and_fix_figure` | Run `proposeFigureCritique()`, optionally apply `plotPatch` fixes, and return **before/after multimodal `image/png`** visual confirmation | `idempotentHint: true` |
| | `export_figure` | Write publication Layered SVG, Vector PDF 1.4, EPS, or 300/600 DPI PNG/TIFF to disk | `idempotentHint: true` |
| **Agentic Science, Peer Review & Subscriptions (3)** | `auto_analyze_study` | Run `autoAnalyzeTable()` to pick the optimal statistical test/curve fit & publication plot, optionally applying to workspace & pushing live `:47841` update | `destructiveHint: false` |
| | `audit_peer_review` | Run Reviewer #2 `auditStudyIntegrity()` (0–100 score, Grade A–F across 10 journal criteria) with optional `applySafeFixes: true` | `idempotentHint: true` |
| | `apply_ai_patch` | Strictly validate (Zod allow-list, prototype-pollution guard) and apply a `sigcurve-patch-v1` JSON patch from Claude.ai, ChatGPT, Gemini, or local Ollama with live `:47841` sync | `destructiveHint: false` |
| **Reproducibility & Multi-ELN (8)** | `eject_code` | Generate standalone reproducible R (`ggplot2`+`ggprism`+`drc`/`emmeans`+`sessionInfo()`) or Python (`matplotlib`+`scipy`/`statsmodels`/`lifelines`) scripts | `readOnlyHint: true` |
| | `export_repro_bundle` | Write a self-contained reproducible `.zip` archive (`data.csv`, `analysis.R`, `analysis.py`, `figure.svg`, `methods.txt`, `run_batch.sh`, `README_REPRODUCE.md`, `workspace.sigcurve.json`) within safe workspace path bounds | `idempotentHint: true` |
| | `generate_methods` | Emit journal-ready statistical Methods Paragraph citing exact test, $\alpha$, multiplicity adjustment, exclusions, and $n$ | `readOnlyHint: true` |
| | `run_self_test` | Execute the deterministic NIST StRD + R/SciPy verification battery on the active engine | `readOnlyHint: true` |
| | `eln_export` | Export `notion`, `obsidian`, `benchling`, `elabftw`, `ro-crate-eln` (`.eln` ZIP), `quarto` (`.qmd`), `jupyter` (`.ipynb`), or `latex` (`.tex`) bundles safely inside workspace root or as structured payload | `idempotentHint: true` |
| | `notion_publish` | Export Notion Markdown/LaTeX or publish a Notion Page + multipart PNG plots to `api.notion.com` (`$NOTION_TOKEN`) | `openWorldHint: true` |
| | `notion_publish_database_row` | Publish a structured Experiment Row (Assay Type, Headline Metric, Primary p-value, Sample Size, Integrity Score) + tables + methods + collapsible R/Python code + PNG figures to a Notion Database (`$NOTION_TOKEN`) | `openWorldHint: true` |
| | `notion_import` | Parse a Notion Markdown pipe-table or Notion Database Query JSON into a SigCurve `DataTable` in the active workspace | `destructiveHint: false` |

### 4.2 Multimodal Visual Inspection (`render_plot` & `critique_and_fix_figure`)
Both `render_plot` and `critique_and_fix_figure` render exact physical-mm `SceneDocument`s through `@sigcurve/stat-data`'s pure-TypeScript anti-aliased software rasterizer (embedded geometric sans-serif + Greek glyph atlas, **zero headless Chromium dependency**) and return standard MCP `image/png` content blocks alongside structured geometry metrics. When `critique_and_fix_figure` is called with `applyFixes: true`, it returns **both the before and after PNG images** so vision-capable agents visually verify resolved legend overlaps, tick crowding, risk-table margins, colorblind palettes, and significance brackets.

### 4.3 The 10 Live MCP Resources
1. `sigcurve://workspace/current` — Full canonical `.sigcurve.json` workspace state
2. `sigcurve://workspace/summary` — Compact index of tables, transforms, analyses, plots, and layouts
3. `sigcurve://workspace/results` — Latest computed statistical & curve-fitting results snapshot
4. `sigcurve://workspace/diagnostics` — Active methodological guardrail findings and 1-click quick fixes
5. `sigcurve://workspace/provenance` — Append-only exclusions and mutation audit trail
6. `sigcurve://workspace/peer-review` — Live Reviewer #2 pre-submission integrity audit (0–100 score, grade, passed checks, issues, summary Markdown)
7. `sigcurve://catalog/equations` — All built-in pharmacology, kinetics, binding, and growth equations with parameter definitions
8. `sigcurve://catalog/journals` — Physical mm journal presets (`nature`, `cell`, `science`, `pnas`, `elife`) and colorblind-safe palettes
9. `sigcurve://catalog/eln-formats` — Supported Multi-ELN & reproducible publishing targets (`notion`, `obsidian`, `benchling`, `elabftw`, `ro-crate-eln`, `quarto`, `jupyter`, `latex`) with extensions, MIME types, and capabilities
10. `sigcurve://fixtures/list` — Built-in biomedical benchmark datasets (IC50, SuperPlot, Survival, qPCR, FlowCyto, ROC)

### 4.4 The 7 Scientific Workflow Prompts
1. `analyze-dose-response` — Guided 4PL/5PL dose-response fitting with ROUT outlier audit, profile-likelihood CIs, global IC50 comparison, and visual inspection
2. `audit-stats-assumptions` — Assumption screening (Shapiro-Wilk, Brown-Forsythe, pseudoreplication check) with principled parametric vs. Welch/nonparametric/Nested recommendations
3. `prepare-nature-figure` — Multi-panel physical-mm journal layout (`89 mm` / `183 mm`), Okabe-Ito palette check, CVD readability check, and layered SVG/PDF export
4. `migrate-prism-project` — Guided Prism `.pzfx` (v5–9) & `.prism` (v10) table import/export, exclusion audit, and verification
5. `write-methods-section` — Manuscript-ready Statistics & Graphing Methods prose + reproducible R/Python supplementary script ejection
6. `reviewer-2-audit` — Pre-submission Reviewer #2 scientific integrity audit + figure critique visual before/after verification + safe auto-fix workflow
7. `publish-eln-bundle` — Integrity-gated packaging and export/publishing to Notion Database, Obsidian Vault, Benchling, eLabFTW / RO-Crate `.eln`, Quarto, Jupyter, or Overleaf LaTeX

---

## 5. Headless CLI Commands (`sigcurve`)

```bash
# Deterministic one-shot auto-analysis (with optional apply, save, and live :47841 canvas sync)
sigcurve auto study.pzfx --apply --out analyzed.sigcurve.json --sync --json

# Reviewer #2 CI peer-review gate (exits code 3 if critical issues exist or score < --min-score)
sigcurve audit analyzed.sigcurve.json --min-score 80 --json

# Auto-pivot tidy long-format R/pandas CSV into a Prism xy / column / grouped / nested SuperPlot workspace
sigcurve pivot tidy_superplot.csv --target nested --out superplot.sigcurve.json --json

# Export a self-contained reproducible R/Python/SVG/Methods/CLI-batch .zip bundle
sigcurve bundle analyzed.sigcurve.json --out ./repro-study.zip --json

# Generate a zero-API-key AI subscription context pack for Claude.ai, ChatGPT web, or Gemini web
sigcurve ai-context analyzed.sigcurve.json --out ./prompt.md
sigcurve ai-context analyzed.sigcurve.json | pbcopy

# Multi-ELN export across all 8 targets
sigcurve eln export analyzed.sigcurve.json --format obsidian --out ./vault/study.md
sigcurve eln export analyzed.sigcurve.json --format ro-crate --out ./archive/study.eln
sigcurve eln export analyzed.sigcurve.json --format benchling --out ./benchling-entry.json
sigcurve eln export analyzed.sigcurve.json --format elabftw --out ./elabftw-exp.json
sigcurve eln export analyzed.sigcurve.json --format quarto --out ./manuscript.qmd
sigcurve eln export analyzed.sigcurve.json --format jupyter --out ./analysis.ipynb
sigcurve eln export analyzed.sigcurve.json --format latex --out ./table-fig.tex
sigcurve eln export analyzed.sigcurve.json --format notion --out ./notion.md

# Notion two-way import & structured Database Row publishing
sigcurve notion import notion-table.md --out imported.sigcurve.json --json
sigcurve notion publish-db analyzed.sigcurve.json --database "$NOTION_DB_ID" --plots --json
```

---

## 6. Subscription-First AI Ergonomics (Zero API Keys) & Local Ollama

SigCurve is designed to work effortlessly with the AI subscription you **already pay for**—no separate API billing required:

1. **Web Chat Subscriptions (Claude.ai, ChatGPT Web, Gemini Web — Zero Setup):**
   - Click **Copy AI Context Pack** in the Studio **Agent Hub → Your AI Chat** tab or **Assistant Drawer → Use My AI** (or run `sigcurve ai-context <file>`).
   - Paste directly into Claude.ai, ChatGPT, or Gemini. The prompt includes compact data summaries, active statistical results, Reviewer #2 findings, active plot styling, and the strict `sigcurve-patch-v1` JSON schema.
   - Copy the AI's JSON reply and paste into **Apply AI Reply Patch** (or MCP `apply_ai_patch`): every action is Zod-validated against a strict allow-list (`set_plot_style`, `set_palette`, `set_error_bar`, `set_journal_preset`, `set_title`, `toggle_brackets`, `auto_analyze`, `apply_safe_fixes`, `run_fit`) with full prototype-pollution defense and 1-click Undo.
2. **Local Ollama (100% Offline, Loopback-Only):**
   - SigCurve Desktop's `llm_api_request` Rust command permits local Ollama endpoints (`http://127.0.0.1:11434/api/*` or `http://localhost:11434/api/*`, pinned strictly to literal `127.0.0.1:11434`) **even while Strict Offline Mode is enabled**, because traffic never leaves loopback.
3. **Optional Cloud BYOK (`Anthropic`, `OpenAI`, `Gemini`):**
   - Strictly opt-in and **hard-blocked whenever `strict_offline = true`**. Only HTTPS port `443` to exact allowlisted hosts (`api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`) is permitted.

---

## 7. Security & Strict Offline Privacy Model

SigCurve Desktop and MCP enforce defense-in-depth at every boundary:

1. **Strict Offline Mode by Default (`strict_offline = true`):**
   - Outbound internet access is completely disabled on first launch. Even valid `https://api.notion.com`, Benchling, eLabFTW, Anthropic, OpenAI, and Gemini calls are hard-blocked inside Rust until you explicitly disable Strict Offline Mode in Settings. Only local loopback Ollama (`127.0.0.1:11434/api/*`) is allowed while offline.
2. **Hardened Native Rust Integration Proxies (`apps/desktop/src-tauri/src/integrations.rs`):**
   - **Multi-ELN (`notion_api_request`, `eln_api_request`)**: enforces HTTPS port `443` ONLY for `api.notion.com`, verified `https://<tenant>.benchling.com` tenants, and an explicit user-approved HTTPS eLabFTW base URL.
   - **Local Ollama & Opt-In Cloud BYOK (`llm_api_request`)**: pins local Ollama strictly to `http://127.0.0.1:11434/api/*` (blocking non-11434 ports, non-`/api/` paths, decimal/hex/octal/IPv6 loopback spoofs, and off-loopback redirects) and restricts cloud BYOK strictly to HTTPS port `443` on `api.anthropic.com`, `api.openai.com`, and `generativelanguage.googleapis.com` (hard-blocked when `strict_offline = true`).
   - Blocks all HTTPS→HTTP redirect downgrades, blocks ALL cross-origin redirects, verifies DNS resolution against loopback/RFC1918/CGNAT/link-local/IMDS ranges, strips sensitive credential headers (`Authorization`, `Cookie`, `X-API-Key`, `X-Goog-Api-Key`, etc.) on any origin boundary, and rejects forbidden hop-by-hop headers (`Host`, `Content-Length`, `Transfer-Encoding`, `X-Forwarded-Host`, etc.).
3. **Origin & DNS-Rebinding Hardening (`:47841` WS & `:47842` HTTP):**
   - Strictly binds to `127.0.0.1` only.
   - Enforces single-header loopback `Host` allowlist (`127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`) and strict `Origin` allowlist (`http://localhost:*`, `http://127.0.0.1:*`, `tauri://localhost`, `http(s)://tauri.localhost`, or absent `Origin` for non-browser CLI/MCP clients).
   - Rejects `Origin: null`, spoofed subdomains (`http://localhost.evil.com`), duplicate `Origin` or `Host` headers, and caps concurrent connections and payload sizes.
4. **Workspace Vault Containment (`vault.rs` & `security.ts`):**
   - Rejects `..` traversal, external absolute paths, NUL bytes, and live or dangling symlinks escaping the pinned vault/workspace root; refuses system/sensitive roots (`/`, `$HOME`, `/etc`, `~/.ssh`, `~/.aws`, `C:\Windows`).
   - All privileged Tauri IPC commands verify the caller is the `"main"` window.
5. **Safe Custom Equations (Zero `eval`):**
   - User formulas and custom nonlinear models are parsed and evaluated by a pure-TypeScript recursive-descent AST evaluator—never JavaScript `eval` or `Function`.
