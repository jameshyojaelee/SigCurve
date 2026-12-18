<div align="center">
  <img src="assets/sigcurve-icon.svg" alt="SigCurve" width="96" height="96" />
  <h1>SigCurve</h1>
  <p><strong>Open-source, local-first, AI-native biostatistics, nonlinear regression, and publication graphing workbench.</strong><br/>
  A modern MIT-licensed alternative to GraphPad Prism — built on one deterministic scientific engine across Desktop (macOS, Windows, Linux), Web, CLI, and MCP.</p>

  <p>
    <a href="https://jameshyojaelee.github.io/SigCurve/download/"><img src="assets/btn-download.svg" alt="Download Desktop" height="40" /></a>&nbsp;&nbsp;
    <a href="#cli--ai-agent-quickstart"><img src="assets/btn-cli.svg" alt="Install CLI &amp; MCP" height="40" /></a>&nbsp;&nbsp;
    <a href="https://jameshyojaelee.github.io/SigCurve/"><img src="assets/btn-web.svg" alt="Launch Web Studio" height="40" /></a>
  </p>

  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="assets/sigcurve-commercial-poster.png" />
    <img src="assets/sigcurve-commercial.webp" alt="SigCurve. Edit dose-response data beside a live 4PL fit, style SuperPlots, compose a two-column figure, and export code and lab notebooks." width="100%" />
  </picture>

  <p>
    <sub>Direct download: <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-macOS.dmg"><strong>Mac (.dmg)</strong></a> · <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows-Setup.exe"><strong>Windows (.exe)</strong></a> · <a href="https://jameshyojaelee.github.io/SigCurve/download/#linux-x64"><strong>Linux (.deb / .AppImage / .rpm)</strong></a> · <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest">All releases</a></sub>
  </p>

  <p>
    <img src="https://img.shields.io/badge/license-MIT-1d4ed8.svg" alt="MIT License" />
    <img src="https://img.shields.io/badge/Prism%20Interop-.pzfx%20%7C%20.prism-0f766e.svg" alt="Prism .pzfx and .prism Interop" />
    <img src="https://img.shields.io/badge/Verified-27%2C912%20R%204.4%20%2B%20SciPy%20checks-166534.svg" alt="27,912 R 4.4 + SciPy checks" />
    <img src="https://img.shields.io/badge/MCP-37%20Tools%20%C2%B7%2011%20AI%20Clients-b45309.svg" alt="MCP 37 Tools · 11 AI Clients" />
    <img src="https://img.shields.io/badge/Studio-15%20Pharma%20%26%20Lab%20Demos-1d4ed8.svg" alt="15 Pharma &amp; Lab Demos" />
  </p>
</div>

---

## Workbench in Action

- **Live Split View** updates the fit and its statistics as you edit the data. Start with one of **15 Pharma & Lab Demos**, including 4PL dose response, Michaelis–Menten kinetics, PK half-life and 5PL ELISA.
- **SuperPlot & Prism Magic** show individual observations and biological replicate means, then copy the graph style across a study. Compose panels at publication size and export vector SVG or PDF.
- **Reviewer #2** audits study integrity and figure layout. Export the analysis with R and Python scripts, data and figures in one reproducible `.zip`.
- **Multi-ELN** supports Notion, Obsidian, Benchling, eLabFTW, RO-Crate `.eln`, Quarto, Jupyter and LaTeX. [See export formats and commands](docs/AGENT_INTEGRATION.md).
- **Zero-Setup AI Subscriptions & Local Ollama** let you copy a context pack to an existing Claude, ChatGPT or Gemini subscription, or connect a local Ollama model. The [MCP server](#cli--ai-agent-quickstart) exposes **37 tools** with an installer for **11 AI clients**.
- **27,912 checks passed** in the [R 4.4 + SciPy differential suite](scripts/r_scipy_diff_fuzz.py) with `--seed 42 --cases 2000`, including NIST StRD benchmarks. Tolerances vary by method.

<details>
<summary>Watch the full 5-act interactive workbench tour</summary>

<div align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="assets/sigcurve-launch-poster.png" />
    <img src="assets/sigcurve-launch-reel.webp" alt="SigCurve tour showing live 4PL refits, SuperPlot and Magic, a Kaplan–Meier audit and AI handoff, figure composition with color vision simulation, Code Studio and notebook exports" width="100%" />
  </picture>
</div>

</details>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshot-light.png" alt="SigCurve Light Paper Mode" width="100%" /><br/>
      <sub><strong>Light Paper Mode (Default)</strong> — Scientific-paper canvas at true physical mm dimensions, direct-manipulation significance brackets, and methodological guardrails</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshot-dark.png" alt="SigCurve Dark Graphite Mode" width="100%" /><br/>
      <sub><strong>Dark Graphite Mode</strong> — Calibrated neutral studio chrome with live reactive DAG, profile-likelihood 4PL/5PL curve inspector, and white print-accurate paper sheets</sub>
    </td>
  </tr>
</table>

---

## Why SigCurve vs. GraphPad Prism

| Capability | SigCurve | GraphPad Prism |
| :--- | :--- | :--- |
| **License &amp; Cost** | **MIT Open Source — Free forever**, zero seat locks, zero accounts, zero telemetry | Commercial annual subscription per seat |
| **Operating Systems** | **macOS (Universal), Windows x64, Linux (x64 &amp; ARM64), and zero-install Web** | macOS &amp; Windows only (no native Linux) |
| **Prism Interop (`.pzfx` &amp; `.prism`)** | **Lossless table round trips for Prism 5–9 `.pzfx` and Prism 10+ `.prism`** (bridges v9/v10 collaborators) | Prism 10 `.prism` incompatible with Prism 5–9 |
| **Git-Diffable Project Format** | **Canonical sorted-key `.sigcurve.json`** + `sigcurve diff` &amp; `sigcurve git-init` | Binary / opaque XML container |
| **REML &amp; Profile-Likelihood CIs** | **Exact REML mixed-effects** (missing RM cells, Satterthwaite df) + **asymmetric profile-likelihood 95% CIs** | Available, closed-source black box |
| **Honest Plots &amp; Guardrails** | **Points + Mean ± SD default**, first-class **SuperPlots**, small-$n$ / pseudoreplication / assumption guardrails, **1-click Methods Paragraph** | Manual styling; easy to hide small-$n$ behind bar-only plots |
| **Reproducible Code Ejection** | **1-click standalone R (`ggplot2`+`ggprism`+`drc`/`emmeans`) &amp; Python (`matplotlib`+`scipy`/`statsmodels`/`lifelines`)** | Not available |
| **Headless CLI &amp; AI Agents** | **Full `sigcurve` CLI + `sigcurve-mcp` (37 tools, multimodal PNG vision, 11-client installer, `:47841` live canvas sync)** | GUI-only (limited Prism scripts) |
| **Verification** | **Continuous differential fuzzing vs. R 4.4 + Python SciPy + NIST StRD** + in-app **Verify Math** certificate | No user-runnable differential verifier |

---

## Scientific Capabilities & Lossless Interoperability

| Domain | Capabilities &amp; Supported Standards |
| :--- | :--- |
| **Biostatistics &amp; Mixed-Effects** | All 8 Prism table archetypes (`xy`, `column`, `grouped`, `nested`, `contingency`, `survival`, `parts_of_whole`, `multiple_variables`); non-destructive audited cell exclusions; Shapiro-Wilk (AS R94), D'Agostino-Pearson $K^2$, Anderson-Darling $A^2$, Brown-Forsythe, Levene, Bartlett; **ROUT ($Q=1\%$)** &amp; Grubbs outliers; Student/Welch/Paired/Ratio-Paired $t$, Mann-Whitney, Wilcoxon, Hodges-Lehmann, Cohen's $d$ / Hedges' $g$; 1-way &amp; **Type III 2-way ANOVA**, Geisser-Greenhouse / Huynh-Feldt RM-ANOVA, **REML mixed-effects** (missing RM cells, Satterthwaite df), **Nested $t$-test &amp; Nested ANOVA** (ICC); all 9 post-hoc methods (Tukey HSD, Dunnett, Šídák, Holm-Šídák, Bonferroni, Games-Howell, Dunnett T3, Dunn, BH &amp; BKY FDR) |
| **Survival, ROC, Contingency &amp; Multivariate** | Kaplan-Meier with Greenwood SE, asymmetric log-log 95% CIs, Brookmeyer-Crowley median CI, risk tables, **Log-rank (Mantel-Cox)** &amp; **Gehan-Breslow-Wilcoxon**, Mantel-Haenszel &amp; Log-rank Hazard Ratios; **DeLong exact ROC** SE &amp; 2-curve AUC comparison, Wilson CIs, Youden's $J$; 2×2 &amp; $R\times C$ Fisher's exact, $\chi^2$, Cochran-Armitage trend, **Baptista-Pike exact OR CIs**; Pearson / Spearman / Kendall matrices (BH-FDR); SVD **PCA** biplots |
| **Nonlinear Regression** | QR-scaled damped Levenberg-Marquardt with deterministic multi-start initialization across **25+ pharmacology, enzyme-kinetics, receptor-binding, exponential &amp; growth models** (4PL, 5PL, Michaelis-Menten, competitive/mixed inhibition, $K_i$, 1/2-phase decay, logistic/Gompertz, Deming Type II) + **safe AST custom equations (zero `eval`)**; weighting ($1/Y^2$, $1/\text{SD}^2$), Lorentzian/Huber robust fitting, **global shared-parameter fits**, extra sum-of-squares $F$-test &amp; $\text{AIC}_c$, **asymmetric profile-likelihood 95% CIs** |
| **Publication Graphing &amp; Composer** | Physical millimeter `SceneGraph` (default `89 × 65 mm`), direct-manipulation significance brackets &amp; legends with magnetic snap guides, first-class **SuperPlots**, Okabe-Ito / Viridis / Nature NPG / Science AAAS / Lancet / Prism Classic palettes + live CVD simulator, Multi-Panel Figure Composer (`Nature`, `Cell`, `Science`, `PNAS`, `eLife` presets), **Illustrator/Figma-clean Layered SVG**, **Vector PDF 1.4**, **EPS**, and **300/600 DPI PNG &amp; TIFF** |
| **Codecs, Instruments &amp; ELN** | Lossless **`.sigcurve.json`**, **`.pzfx`** (incl. **FlowCyto** `.pzfx` handoff), **`.prism`**, **`.xlsx`** (zero gene-name date mangling), CSV/TSV; auto-detecting **BioTek Gen5** (`OVRFLW` flagging), **SoftMax Pro**, **Tecan Magellan**, and **Thermo QuantStudio qPCR** (Livak $\Delta\Delta C_t$); **1-click R &amp; Python code ejection**; **Multi-ELN** (Notion, Obsidian, Benchling, eLabFTW, RO-Crate `.eln`, Quarto, Jupyter, LaTeX) |

---

## Desktop Apps & Live Web Studio

| Platform | 1-Click Download / Launch | First-Time Install Guide |
| :--- | :--- | :--- |
| **Mac** (Apple Silicon &amp; Intel) | [**SigCurve-macOS.dmg**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-macOS.dmg) | Drag **SigCurve** to **Applications**, then **Right-click → Open** on first launch *(unsigned MIT open-source build; on macOS Sequoia allow once in System Settings → Privacy &amp; Security)* |
| **Windows** (10 / 11 64-bit) | [**SigCurve-Windows-Setup.exe**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows-Setup.exe) | Run the installer *(if Windows SmartScreen prompts, click **More info → Run anyway**)* · [Enterprise `.msi`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows.msi) |
| **Linux** (x64 &amp; ARM64) | [**Ubuntu / Debian `.deb`**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.deb) · [**`.AppImage`**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.AppImage) | `sudo apt install ./SigCurve-Linux-x64.deb` (or run `.AppImage`) · [Fedora `.rpm` (x64)](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.rpm) · [ARM64 `.deb`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-arm64.deb) · [ARM64 `.rpm`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-arm64.rpm) *(Wayland + NVIDIA DMA-BUF guard built in)* |
| **Browser** (Zero Install) | [**Open SigCurve Web Studio**](https://jameshyojaelee.github.io/SigCurve/) | Runs 100% locally in Chrome, Safari, Edge, or Firefox — your data never leaves your computer |

Not sure which installer fits your workstation? Open the **[guided Download Page](https://jameshyojaelee.github.io/SigCurve/download/)** — it auto-detects your OS and architecture and links directly to [`SHA256SUMS.txt`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SHA256SUMS.txt).

---

## CLI & AI Agent Quickstart

Every scientific operation lives once in `@sigcurve/stat-core` and runs identically in Desktop, Web Studio, headless CLI (`sigcurve`), and MCP server (`sigcurve-mcp`).

> **Local setup:** From a cloned repo, run `npm install && npm run build`, then invoke via `./node_modules/.bin/sigcurve` or expose globally with `npm link -w @sigcurve/cli -w @sigcurve/mcp-server`.

```bash
# Inspect .sigcurve.json, Prism .pzfx / .prism, Excel .xlsx, or plate-reader exports
sigcurve inspect dose_response.pzfx --json

# Run statistical hypothesis tests / REML mixed-effects + assumption checks + Methods Paragraph
sigcurve analyze cohort_study.sigcurve.json --test two_way_anova --posthoc tukey --json

# Fit 4PL/5PL curves with asymmetric profile-likelihood 95% CIs and ROUT (Q=1%) outlier audit
sigcurve fit ic50_plate.sigcurve.json --model log_inhibitor_4pl --ci profile --rout 1 --json

# Headless publication-grade figure export (Illustrator-clean SVG, Vector PDF 1.4, EPS, 600 DPI PNG/TIFF)
sigcurve plot ic50_plate.sigcurve.json --journal nature-1col --out fig1a.svg
sigcurve plot ic50_plate.sigcurve.json --journal nature-1col --out fig1a.pdf

# Lossless conversion across .sigcurve.json <-> .pzfx <-> .prism <-> .xlsx <-> .csv
sigcurve convert collaborator_v10.prism legacy_v9.pzfx
sigcurve convert gen5_plate.txt plate_study.sigcurve.json

# Batch-process dozens of plates with one template (Snakemake / Nextflow / CI ready)
sigcurve batch templates/ic50_template.sigcurve.json ./plates/*.txt --out ./batch_out --json

# Eject standalone reproducible R or Python code
sigcurve eject ic50_plate.sigcurve.json --lang r --out reproduce_fig1.R
sigcurve eject ic50_plate.sigcurve.json --lang python --out reproduce_fig1.py

# Run the deterministic 45-check NIST StRD + R/SciPy self-test battery (exit 0 pass / 3 fail)
sigcurve verify --json

# Semantic Git diff driver for lab repositories
sigcurve git-init .
sigcurve diff before.sigcurve.json after.sigcurve.json --json

# Export Notion Markdown/LaTeX or publish directly with PNG figures (strictly allowlisted api.notion.com)
sigcurve notion export ic50_plate.sigcurve.json --out report.md
NOTION_TOKEN="ntn_..." sigcurve notion publish ic50_plate.sigcurve.json --parent-page <id> --plots
```

### Connect All 11 AI Agents (Claude Code/Desktop, Cursor, Windsurf, Cline, Continue, Codex, Antigravity, VS Code, Gemini CLI, ChatGPT)

```bash
# Non-destructively configure all 11 AI clients (atomic symlink-safe writes + timestamped .bak backups)
sigcurve install-agent all --dry-run
sigcurve install-agent all

# Run MCP server (37 annotated tools, multimodal PNG vision via render_plot, 10 resources, 7 prompts)
sigcurve-mcp
export SIGCURVE_MCP_TOKEN="replace-with-a-random-secret"
sigcurve mcp --http --port 47842 --token "$SIGCURVE_MCP_TOKEN"
```

When Desktop or Web Studio is open, CLI (`--sync`) and MCP mutations stream live updates over the origin-hardened localhost WebSocket canvas bridge at `ws://127.0.0.1:47841`. See [`docs/AGENT_INTEGRATION.md`](docs/AGENT_INTEGRATION.md) for the complete 37-tool reference and security model.

---

## Monorepo Architecture

```text
SigCurve/
├── packages/
│   ├── stat-core/        # Zero-DOM pure-TS math, stats, REML, multi-start LM NLReg, profile CIs, DAG, guardrails, SVG SceneGraph, NIST self-test
│   ├── stat-data/        # .sigcurve.json, .pzfx, .prism, .xlsx, CSV/TSV, plate/qPCR importers, Layered SVG, Vector PDF 1.4, EPS, PNG/TIFF, R/Python ejection, Notion
│   ├── mcp-server/       # STDIO + Streamable HTTP (:47842) MCP server (37 annotated tools, vision PNGs, 10 resources, 7 prompts) & :47841 WS bridge
│   └── cli/              # Full-parity headless `sigcurve` CLI (inspect, analyze, fit, plot, batch, convert, eject, verify, diff, git-init, notion, install-agent)
├── apps/
│   ├── web/              # React 19 + Vite 7 + Tailwind v4 Paper Studio (Web Workers, interactive SVG canvas, Figure Composer, ?embed=notion, /download/ portal)
│   └── desktop/          # Thin Tauri v2 native shell (`org.sigcurve.desktop`, Rust vault, :47841 WS bridge, strict-offline Notion proxy, 11-client installer, bundled CLI/MCP)
├── docs/                 # FORMAT_SPEC.md, MIGRATION_GUIDE.md, AGENT_INTEGRATION.md, ARCHITECTURE_PLAN.md, VISUAL_DESIGN_SPEC.md
├── scripts/              # Dual R 4.4 + SciPy differential fuzzer, deterministic icon generator, commercial and walkthrough recorders
└── assets/               # Geometric vector icon, README CTA buttons, Light/Dark screenshots, commercial, walkthrough & static posters
```

## Documentation

- [**Format & Interoperability Specification**](docs/FORMAT_SPEC.md) — Canonical `.sigcurve.json` v1.0.0 schema, 8 table archetypes, exclusions audit trail, `.pzfx`/`.prism` interop, FlowCyto handoff, and instrument parsers.
- [**Migration Guide**](docs/MIGRATION_GUIDE.md) — Zero-friction migration from GraphPad Prism 5–10, SigmaPlot, OriginPro, Excel, plate readers, QuantStudio qPCR, and FlowCyto.
- [**AI Agent & MCP Integration Guide**](docs/AGENT_INTEGRATION.md) — 11-client installer, STDIO + Streamable HTTP `:47842/mcp`, `:47841` live canvas sync, 37 tools / 10 resources / 7 prompts, multimodal vision, and strict-offline security.
- [**Technical Architecture Plan**](docs/ARCHITECTURE_PLAN.md) · [**Visual Design & Motion Spec**](docs/VISUAL_DESIGN_SPEC.md) · [**`llms.txt`**](llms.txt)

## Development

```bash
npm install
npm run build                    # Builds stat-core, stat-data, mcp-server, cli, and web
npm run build:desktop-resources  # Bundles standalone CLI & MCP .mjs resources for Tauri
npm run typecheck                # Strict TypeScript checks across all 5 workspaces
npm test                         # Full Vitest unit, codec, and numerical verification suite
npm run test:rust                # Cargo unit & security tests for Tauri desktop backend
npm run test:e2e                 # Playwright end-to-end tests
node scripts/record-commercial-animation.mjs  # After build, with Playwright Chromium and Python 3 + Pillow/WebP
npm run dev:web                  # Launch local SigCurve Studio at http://localhost:5173
```

## License

MIT — see [LICENSE](LICENSE).
