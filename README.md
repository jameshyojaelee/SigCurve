<div align="center">
  <img src="assets/sigcurve-icon.svg" alt="SigCurve" width="96" height="96" />
  <h1>SigCurve</h1>
  <p><strong>Open-source, local-first, AI-native biostatistics, nonlinear regression, and publication graphing workbench.</strong><br/>
  A modern MIT-licensed alternative to GraphPad Prism — built on one deterministic scientific engine across Desktop (macOS, Windows, Linux), Web, CLI, and MCP.</p>

  <p>
    <a href="https://jameshyojaelee.github.io/SigCurve/download/"><img src="assets/btn-download.svg" alt="Download Desktop" height="40" /></a>&nbsp;&nbsp;
    <a href="#cli--mcp-for-ai-agents"><img src="assets/btn-cli.svg" alt="CLI &amp; MCP Setup" height="40" /></a>&nbsp;&nbsp;
    <a href="https://jameshyojaelee.github.io/SigCurve/"><img src="assets/btn-web.svg" alt="Launch Web Studio" height="40" /></a>
  </p>

  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="assets/sigcurve-commercial-poster.png" />
    <img src="assets/sigcurve-commercial.webp" alt="SigCurve. Edit dose-response data beside a live 4PL fit, drop raw lab instrument files into instant publication plots, copy graph styles, compose a two-column figure, and export code and lab notebooks." width="100%" />
  </picture>

  <p>
    <sub>Direct download: <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-macOS.dmg"><strong>Mac (.dmg)</strong></a> · <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows-Setup.exe"><strong>Windows (.exe)</strong></a> · <a href="https://jameshyojaelee.github.io/SigCurve/download/#linux-x64"><strong>Linux (.deb / .AppImage / .rpm)</strong></a> · <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest">All releases</a></sub>
  </p>

  <p>
    <img src="https://img.shields.io/badge/license-MIT-1d4ed8.svg" alt="MIT License" />
    <img src="https://img.shields.io/badge/Prism%20Tables-.pzfx%20%7C%20.prism-0f766e.svg" alt="Prism .pzfx (v5–9) and .prism (v10) table import/export" />
    <img src="https://img.shields.io/badge/Lab%20Instruments-11%20Auto--Plot%20Parsers-1d4ed8.svg" alt="11 Bench Instrument Auto-Plot Parsers" />
    <img src="https://img.shields.io/badge/Verified-37%2C734%20R%204.4%20%2B%20SciPy%20checks-166534.svg" alt="37,734 R 4.4 + SciPy checks" />
    <img src="https://img.shields.io/badge/MCP-37%20Tools%20%C2%B7%2011%20AI%20Clients-b45309.svg" alt="MCP 37 Tools · 11 AI Clients" />
    <img src="https://img.shields.io/badge/Studio-15%20Pharma%20%26%20Lab%20Demos-1d4ed8.svg" alt="15 Pharma &amp; Lab Demos" />
  </p>
</div>

---

## Workbench in Action

- **Drop Raw Lab Files → Instant Publication Plots** auto-detects exports from **11 bench instruments** (TapeStation, Qubit, NanoDrop, QuantStudio, Bio-Rad CFX, Seahorse XF, Incucyte, BMG LABTECH, BioTek Gen5, SoftMax Pro, and Tecan Magellan) plus FlowCyto `.pzfx`, via drag-and-drop or OS **"Open With"** (`.sigcurve`, `.sigcurve.json`, `.pzfx`, `.prism`, `.xlsx`, `.csv`, `.tsv`, `.txt`, `.xml`), flagging instrument QC alerts non-destructively and opening straight into Live Split View.
- **Live Split View** updates the fit and its statistics as you edit the data. Start with one of **15 Pharma & Lab Demos**, including 4PL dose response, Michaelis–Menten kinetics, PK half-life and 5PL ELISA.
- **SuperPlot & Style Copy** show individual observations and biological replicate means, then copy the graph style across a study in one click. Compose panels at publication size and export vector SVG, PDF, EPS, PNG, or 600 DPI TIFF straight into your chosen project folder via native OS **"Save As…"** dialogs in Desktop and modern browsers.
- **Reviewer #2** audits study integrity and figure layout. Export the analysis with R and Python scripts, data and figures in one reproducible `.zip`.
- **Multi-ELN** supports Notion, Obsidian, Benchling, eLabFTW, RO-Crate `.eln`, Quarto, Jupyter and LaTeX. [See export formats and commands](docs/AGENT_INTEGRATION.md).
- **Zero-Setup AI Subscriptions & Local Ollama** let you copy a context pack to an existing Claude, ChatGPT or Gemini subscription, or connect a local Ollama model. The [MCP server](#cli--mcp-for-ai-agents) exposes **37 tools** with an installer for **11 AI clients**.
- **37,734 checks passed (0 failures)** in the [R 4.4 + SciPy/statsmodels/lifelines differential suite](scripts/r_scipy_diff_fuzz.py) with `--seed 42 --cases 2000`, including all 7 NIST StRD benchmarks, across **49 verified algorithms** documented in the [Algorithm Parity Matrix](docs/ALGORITHM_PARITY_MATRIX.md).

> **Zero Black-Box Statistics:** Every statistical test, variance estimator, degrees-of-freedom rule, tie/zero convention, and curve parameterization in `@sigcurve/stat-core` is recorded in the **49-entry `ALGORITHM_REGISTRY`**, surfaced on every analysis via the in-app **Formula & Parity** pill, embedded in Methods prose and ejected R/Python headers, and verified against **R 4.4**, **Python (`scipy`/`statsmodels`/`lifelines`)**, and **NIST StRD**. See the full [**Algorithm Parity Matrix**](docs/ALGORITHM_PARITY_MATRIX.md) (including 11 famous Prism → Python pitfalls), generate a SHA-256 GxP validation certificate with `sigcurve verify --certificate cert.json`, or run live local Python/R cross-checks with `sigcurve verify --parity`.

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
| **Prism Table Interop (`.pzfx` &amp; `.prism`)** | **Prism `.pzfx` (v5–9) &amp; `.prism` (v10) table import/export** (lossless tables, subcolumns, exclusions &amp; notes; bridges v9/v10 collaborators) | Prism 10 `.prism` incompatible with Prism 5–9 |
| **Bench Instruments (Drop → Plot)** | **11 auto-detecting bench instrument parsers** (TapeStation, Qubit, NanoDrop, QuantStudio, Bio-Rad CFX, Seahorse XF, Incucyte, BMG, BioTek, SoftMax Pro, Tecan) with instant QC plots | Manual copy/paste from instrument CSV/TSV/XLSX exports |
| **Git-Diffable Project Format** | **Canonical sorted-key `.sigcurve.json`** + `sigcurve diff` &amp; `sigcurve git-init` | Binary / opaque XML container |
| **REML &amp; Profile-Likelihood CIs** | **Exact REML mixed-effects** (missing RM cells, Satterthwaite df) + **asymmetric profile-likelihood 95% CIs** | Available, closed-source black box |
| **Honest Plots &amp; Guardrails** | **Points + Mean ± SD default**, first-class **SuperPlots**, small-$n$ / pseudoreplication / assumption guardrails, **1-click Methods Paragraph** | Manual styling; easy to hide small-$n$ behind bar-only plots |
| **Reproducible Code Ejection** | **1-click standalone R (`ggplot2`+`ggprism`+`drc`/`emmeans`) &amp; Python (`matplotlib`+`scipy`/`statsmodels`/`lifelines`)** | Not available |
| **Headless CLI &amp; AI Agents** | **Full `sigcurve` CLI + `sigcurve-mcp` (37 tools, multimodal PNG vision, 11-client installer, `:47841` live canvas sync)** | GUI-only (limited Prism scripts) |
| **Verification** | **37,734-check differential fuzzing vs. R 4.4 + Python + NIST StRD**, **49-entry `ALGORITHM_REGISTRY`** ([Parity Matrix](docs/ALGORITHM_PARITY_MATRIX.md)), SHA-256 `sigcurve verify --certificate` &amp; live `--parity` | No user-runnable differential verifier |

---

## Scientific Capabilities & Lossless Interoperability

| Domain | Capabilities &amp; Supported Standards |
| :--- | :--- |
| **Biostatistics &amp; Mixed-Effects** | All 8 Prism table archetypes (`xy`, `column`, `grouped`, `nested`, `contingency`, `survival`, `parts_of_whole`, `multiple_variables`); non-destructive audited cell exclusions; Shapiro-Wilk (AS R94), D'Agostino-Pearson $K^2$, Anderson-Darling $A^2$, Brown-Forsythe, Levene, Bartlett; **ROUT ($Q=1\%$)** &amp; Grubbs outliers; Student/Welch/Paired/Ratio-Paired $t$, Mann-Whitney, Wilcoxon (drop-zero &amp; Pratt), Hodges-Lehmann, Cohen's $d$ / Hedges' $g$; 1-way &amp; **Type III 2-way ANOVA**, Geisser-Greenhouse / Lecoutre Huynh-Feldt RM-ANOVA, **REML mixed-effects** (missing RM cells, Fai-Cornelius Satterthwaite df), **Nested $t$-test &amp; Nested ANOVA** (ICC); all 10 post-hoc methods (Tukey HSD, Dunnett, Šídák, Holm-Šídák, Bonferroni, Games-Howell, Dunnett T3, Dunn, BH &amp; BKY FDR) |
| **Survival, ROC, Contingency &amp; Multivariate** | Kaplan-Meier with Greenwood SE, asymmetric log-log 95% CIs, Brookmeyer-Crowley median CI, risk tables, **Log-rank (Mantel-Cox)** &amp; **Gehan-Breslow-Wilcoxon**, Mantel-Haenszel &amp; Log-rank Hazard Ratios; **DeLong exact ROC** SE &amp; 2-curve AUC comparison, Wilson CIs, Youden's $J$; 2×2 &amp; $R\times C$ Fisher's exact, $\chi^2$, Cochran-Armitage trend, **Baptista-Pike exact OR CIs**; Pearson / Spearman / Kendall matrices (BH-FDR); SVD **PCA** biplots |
| **Nonlinear Regression** | QR-scaled damped Levenberg-Marquardt with deterministic multi-start initialization across **43 pharmacology, enzyme-kinetics, receptor-binding, exponential &amp; growth models** (4PL, true-`LogEC50` 5PL, Michaelis-Menten, competitive/mixed inhibition, $K_i$, 1/2-phase decay, logistic/Gompertz, Deming Type II, Passing-Bablok) + **safe AST custom equations (zero `eval`)**; weighting ($1/Y^2$, $1/\text{SD}^2$), Lorentzian/Huber/Tukey robust fitting, **global shared-parameter fits**, extra sum-of-squares $F$-test &amp; $\text{AIC}_c$, **asymmetric profile-likelihood 95% CIs** |
| **Publication Graphing &amp; Composer** | Physical millimeter `SceneGraph` (default `89 × 65 mm`), direct-manipulation significance brackets &amp; legends with magnetic snap guides, first-class **SuperPlots**, Okabe-Ito / Viridis / Nature NPG / Science AAAS / Lancet / Prism Classic palettes + live CVD simulator, Multi-Panel Figure Composer (`Nature`, `Cell`, `Science`, `PNAS`, `eLife` presets), **Illustrator/Figma-clean Layered SVG**, **Vector PDF 1.4**, **EPS**, and **300/600 DPI PNG &amp; TIFF** |
| **Codecs, 11 Bench Instruments &amp; ELN** | Lossless **`.sigcurve.json`**, **Prism `.pzfx` (v5–9) &amp; `.prism` (v10) table import/export** (incl. **FlowCyto** `.pzfx` handoff), **`.xlsx`** (zero gene-name date mangling), CSV/TSV + Tidy R/pandas auto-pivot; **11 auto-detecting bench instruments** (TapeStation, Qubit, NanoDrop, Bio-Rad CFX, QuantStudio, Seahorse XF, Incucyte, BMG LABTECH, BioTek Gen5, SoftMax Pro, Tecan Magellan); **1-click R &amp; Python code ejection**; **Multi-ELN** (Notion, Obsidian, Benchling, eLabFTW, RO-Crate `.eln`, Quarto, Jupyter, LaTeX) |

### Drop Raw Lab Files → Instant Publication Plots (11 Bench Instruments)

Drag and drop raw instrument exports straight onto Desktop, Web Studio, CLI (`sigcurve auto` / `inspect` / `convert`), or MCP (`import_file`) — SigCurve detects the instrument locally in `< 5 ms`, converts QC/overflow flags into non-destructive exclusions, and renders a publication-ready plot immediately:

| Category | Bench Instrument | Supported Export | Instant Drop-to-Plot Recipe |
| :--- | :--- | :--- | :--- |
| **Nucleic Acid QC** | **Agilent TapeStation** (4150 / 4200) | `.csv`, `.xml` | RINe / DIN QC plot with dashed `7.0` threshold + Concentration/Molarity, or overlaid `Size [bp]` vs `FU` electropherogram trace |
| **Nucleic Acid QC** | **Thermo Fisher Qubit** (4 / Flex) | `.csv` | Grouped `points_mean_sd` concentration plot (`ng/µL`) with `Out of Range` / `Too Low` / `Too High` auto-excluded non-destructively |
| **Nucleic Acid QC** | **Thermo Fisher NanoDrop** (One / 2000) | `.tsv`, `.csv` | 2-panel layout: Concentration (`ng/µL`) + `A260/A280` Purity plot with dashed `1.8` &amp; `2.0` QC threshold lines and purity warnings |
| **qPCR** | **Bio-Rad CFX** (CFX96 / CFX384) &amp; LightCycler | `.csv` | Auto-detects housekeeping gene &amp; control group, excludes `N/A`/`Undetermined`, computes Livak $2^{-\Delta\Delta C_t}$ fold-change plot + stats |
| **qPCR** | **Thermo Fisher QuantStudio** | `.txt`, `.csv`, `.xlsx` | Parses `[Results]` / `[Amplification Data]`, maps `Undetermined` → `null`, and pairs with the Livak $\Delta\Delta C_t$ fold-change transform |
| **Cell Metabolism** | **Agilent Seahorse XF** (Mito Stress / Glycolysis) | `.xlsx`, `.csv` | 2-panel Nature 2-col layout: OCR kinetic trace with dashed `Oligomycin`, `FCCP`, `Rot/AA` injection lines + Basal/ATP-Linked/Maximal/Spare Capacity metrics |
| **Live-Cell Imaging** | **Sartorius Incucyte** | `.txt`, `.csv` | XY kinetic confluence/fluorescence growth curve (`Elapsed Time (h)`, Mean ± SD) with automatic sigmoidal/logistic growth fit |
| **Plate Readers** | **BMG LABTECH** (CLARIOstar / PHERAstar) | `.csv`, `.txt` | Extracts 96/384-well matrices, flags `OVER`/`OVRFLW`/`*****` non-destructively, and builds a ready-to-plot grouped `points_mean_sd` figure |
| **Plate Readers** | **BioTek Gen5** | `.txt`, `.csv`, `.xlsx` | Multi-wavelength `Read N` 96/384-well grid parser with automatic `OVRFLW` saturation exclusion flags |
| **Plate Readers** | **Molecular Devices SoftMax Pro** | `.txt` | Multi-block (`##BLOCKS=` / `~End`) endpoint and kinetic plate parser into structured `xy` / `grouped` tables |
| **Plate Readers** | **Tecan Magellan / i-control** | `.xlsx`, `.csv` | Endpoint plate maps and kinetic cycle-time series parsed directly into `xy` or `grouped` tables |

Plus native **FlowCyto `.pzfx`** population handoff for instant 2-way ANOVA / REML / SuperPlot analysis.

---

## Desktop Apps & Live Web Studio

| Platform | 1-Click Download / Launch | First-Time Install Guide |
| :--- | :--- | :--- |
| **Mac** (Apple Silicon &amp; Intel) | [**SigCurve-macOS.dmg**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-macOS.dmg) | Drag **SigCurve** to **Applications**. On first launch *(unsigned MIT open-source build)*, allow once in **System Settings → Privacy &amp; Security → Open Anyway**, or run `xattr -cr /Applications/SigCurve.app` in Terminal |
| **Windows** (10 / 11 64-bit) | [**SigCurve-Windows-Setup.exe**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows-Setup.exe) | Run the installer *(if Windows SmartScreen prompts, click **More info → Run anyway**)* · [Enterprise `.msi`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows.msi) |
| **Linux** (x64 &amp; ARM64) | [**Ubuntu / Debian `.deb`**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.deb) · [**`.AppImage`**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.AppImage) | `sudo apt install ./SigCurve-Linux-x64.deb`; for `.AppImage` on Ubuntu 22.04/24.04 or containers, run `./SigCurve-Linux-x64.AppImage --appimage-extract-and-run` *(or `sudo apt install libfuse2t64`)* · [Fedora `.rpm` (x64)](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.rpm) · [ARM64 `.deb`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-arm64.deb) · [ARM64 `.rpm`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-arm64.rpm) *(Wayland + NVIDIA DMA-BUF guard built in)* |
| **Browser** (Zero Install) | [**Open SigCurve Web Studio**](https://jameshyojaelee.github.io/SigCurve/) | Runs 100% locally in Chrome, Safari, Edge, or Firefox — your data never leaves your computer; supports native **"Save As…"** folder picking in Chromium browsers |

Desktop installers support native OS **"Save As…"** destination-folder picking for figures, bundles, and workspaces, plus OS **"Open With"** for `.sigcurve`, `.sigcurve.json`, `.pzfx`, `.prism`, `.xlsx`, `.csv`, `.tsv`, `.txt`, and `.xml` across all 11 bench instruments.

Not sure which installer fits your workstation? Open the **[guided Download Page](https://jameshyojaelee.github.io/SigCurve/download/)** — it auto-detects your OS and architecture and links directly to [`SHA256SUMS.txt`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SHA256SUMS.txt).

---

## CLI & MCP for AI Agents

Every scientific operation lives once in `@sigcurve/stat-core` and runs identically in Desktop, Web Studio, headless CLI (`sigcurve`), and MCP server (`sigcurve-mcp`).

> **Local setup:** From a cloned repo, run `npm install && npm run build`, then invoke via `./node_modules/.bin/sigcurve` or expose globally with `npm link -w @sigcurve/cli -w @sigcurve/mcp-server`.

```bash
# Inspect .sigcurve.json, Prism .pzfx (v5–9) / .prism (v10) tables, Excel .xlsx, or raw lab instrument exports
sigcurve inspect dose_response.pzfx --json
sigcurve auto tapestation_qc.csv --apply --out rna_qc.sigcurve.json --json

# Run statistical hypothesis tests / REML mixed-effects + assumption checks + Methods Paragraph
sigcurve analyze cohort_study.sigcurve.json --test two_way_anova --posthoc tukey --json

# Fit 4PL/5PL curves with asymmetric profile-likelihood 95% CIs and ROUT (Q=1%) outlier audit
sigcurve fit ic50_plate.sigcurve.json --model log_inhibitor_4pl --ci profile --rout 1 --json

# Headless publication-grade figure export (Illustrator-clean SVG, Vector PDF 1.4, EPS, 600 DPI PNG/TIFF)
sigcurve plot ic50_plate.sigcurve.json --journal nature-1col --out fig1a.svg
sigcurve plot ic50_plate.sigcurve.json --journal nature-1col --out fig1a.pdf

# Table import/export across .sigcurve.json <-> Prism .pzfx (v5–9) <-> .prism (v10) <-> .xlsx <-> .csv & bench instruments
sigcurve convert collaborator_v10.prism legacy_v9.pzfx
sigcurve convert seahorse_mito_stress.xlsx mito_study.sigcurve.json

# Batch-process dozens of plates with one template (Snakemake / Nextflow / CI ready)
sigcurve batch templates/ic50_template.sigcurve.json ./plates/*.txt --out ./batch_out --json

# Eject standalone reproducible R or Python code
sigcurve eject ic50_plate.sigcurve.json --lang r --out reproduce_fig1.R
sigcurve eject ic50_plate.sigcurve.json --lang python --out reproduce_fig1.py

# Run 45-check NIST StRD self-test, SHA-256 GxP certificate & live Python/R parity (exit 0 pass / 3 fail)
sigcurve verify --certificate sigcurve_validation_certificate.json --parity --json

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
│   ├── stat-data/        # .sigcurve.json, Prism .pzfx/.prism table codecs, .xlsx, CSV/TSV, 11 bench instrument parsers, Layered SVG, Vector PDF 1.4, EPS, PNG/TIFF, R/Python ejection, Multi-ELN
│   ├── mcp-server/       # STDIO + Streamable HTTP (:47842) MCP server (37 annotated tools, vision PNGs, 10 resources, 7 prompts) & :47841 WS bridge
│   └── cli/              # Full-parity headless `sigcurve` CLI (inspect, analyze, fit, plot, batch, convert, eject, verify, diff, git-init, notion, install-agent)
├── apps/
│   ├── web/              # React 19 + Vite 7 + Tailwind v4 Paper Studio (Web Workers, interactive SVG canvas, Figure Composer, ?embed=notion, /download/ portal)
│   └── desktop/          # Thin Tauri v2 native shell (`org.sigcurve.desktop`, Rust vault, :47841 WS bridge, strict-offline Notion proxy, 11-client installer, bundled CLI/MCP)
├── docs/                 # ALGORITHM_PARITY_MATRIX.md, FORMAT_SPEC.md, MIGRATION_GUIDE.md, AGENT_INTEGRATION.md, ARCHITECTURE_PLAN.md, VISUAL_DESIGN_SPEC.md
├── scripts/              # Dual R 4.4 + SciPy differential fuzzer, deterministic icon generator, commercial and walkthrough recorders
└── assets/               # Geometric vector icon, README CTA buttons, Light/Dark screenshots, commercial, walkthrough & static posters
```

## Documentation

- [**Algorithm Parity Matrix & Verification Reference**](docs/ALGORITHM_PARITY_MATRIX.md) — Transparent formula, citation, R 4.4, Python (`scipy`/`statsmodels`/`lifelines`), and GraphPad Prism 10 parity matrix for all 49 algorithms, 11 famous Prism → Python pitfalls, and GxP / IQ-OQ validation commands.

- [**Format & Interoperability Specification**](docs/FORMAT_SPEC.md) — Canonical `.sigcurve.json` v1.0.0 schema, 8 table archetypes, exclusions audit trail, Prism `.pzfx` (v5–9) & `.prism` (v10) table import/export, FlowCyto handoff, and all 11 bench instrument parsers.
- [**Migration Guide**](docs/MIGRATION_GUIDE.md) — Zero-friction migration from GraphPad Prism 5–10, SigmaPlot, OriginPro, Excel, all 11 bench instruments (TapeStation, Qubit, NanoDrop, QuantStudio, Bio-Rad CFX, Seahorse XF, Incucyte, BMG, BioTek, SoftMax Pro, Tecan), and FlowCyto.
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

## Trademark & Independence Notice

GraphPad Prism, Adobe Illustrator, Microsoft Excel, SigmaPlot, OriginPro, Notion, Obsidian, Benchling, Claude (Anthropic), ChatGPT (OpenAI), Gemini (Google), Agilent (TapeStation, Seahorse), Thermo Fisher (Qubit, NanoDrop, QuantStudio), Bio-Rad (CFX), Sartorius (Incucyte), BMG LABTECH, BioTek (Gen5), Molecular Devices (SoftMax Pro), Tecan, and journal names (Nature, Cell, Science, PNAS, eLife) are trademarks of their respective owners. SigCurve is an independent MIT open-source project and is not affiliated with or endorsed by any of them.

## License

MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
