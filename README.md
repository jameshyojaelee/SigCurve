<div align="center">
  <img src="assets/sigcurve-icon.svg" alt="SigCurve" width="88" height="88" />
  <h1>SigCurve</h1>
  <p><strong>Open-source, local-first biostatistics, nonlinear regression, and publication graphing workbench.</strong><br/>
  An MIT-licensed GraphPad Prism alternative running one deterministic engine across Desktop, Web, CLI, and MCP.</p>

  <p>
    <a href="https://jameshyojaelee.github.io/SigCurve/download/"><img src="assets/btn-download.svg" alt="Download Desktop" height="40" /></a>&nbsp;&nbsp;
    <a href="#quick-start"><img src="assets/btn-cli.svg" alt="CLI &amp; MCP Setup" height="40" /></a>&nbsp;&nbsp;
    <a href="https://jameshyojaelee.github.io/SigCurve/"><img src="assets/btn-web.svg" alt="Launch Web Studio" height="40" /></a>
  </p>

  <a href="https://openscienceinfra.com/sigcurve/demos">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="assets/sigcurve-commercial-poster.png" />
      <img src="assets/sigcurve-commercial.webp" alt="SigCurve workbench: live 4PL dose-response editing, raw lab instrument auto-plotting, style copy, multi-panel figure composition, and reproducible R/Python export." width="100%" />
    </picture>
  </a>

  <p>
    <sub><a href="https://openscienceinfra.com/sigcurve/demos"><strong>Watch in 1440p HD (with pause &amp; scrubber)</strong></a> · <a href="https://openscienceinfra.com/sigcurve"><strong>Website</strong></a> · Part of <a href="https://openscienceinfra.com"><strong>Open Science Infra</strong></a></sub><br/>
    <sub>Direct download: <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-macOS.dmg"><strong>Mac (.dmg)</strong></a> · <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows-Setup.exe"><strong>Windows (.exe)</strong></a> · <a href="https://jameshyojaelee.github.io/SigCurve/download/#linux-x64"><strong>Linux (.deb / .AppImage / .rpm)</strong></a> · <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest">All releases</a></sub>
  </p>

  <p>
    <img src="https://img.shields.io/badge/license-MIT-1d4ed8.svg" alt="MIT License" />
    <img src="https://img.shields.io/badge/Prism-.pzfx%20%7C%20.prism-0f766e.svg" alt="Prism .pzfx and .prism table import/export" />
    <img src="https://img.shields.io/badge/Instruments-11%20Auto--Plot-1d4ed8.svg" alt="11 Bench Instrument Auto-Plot Parsers" />
    <img src="https://img.shields.io/badge/Public%20Stress-26%2C262%20checks%20%C2%B7%200%20bugs-0f766e.svg" alt="26,262 Public Dataset Stress Checks · 0 Bugs" />
    <img src="https://img.shields.io/badge/Oracle-37%2C734%20R%204.4%20%2B%20SciPy-166534.svg" alt="37,734 R 4.4 + SciPy checks" />
    <img src="https://img.shields.io/badge/MCP-37%20Tools%20%C2%B7%2011%20Clients-b45309.svg" alt="MCP 37 Tools · 11 AI Clients" />
  </p>
</div>

---

## Why SigCurve

- **MIT Open Source, Local-First & Cross-Platform** — Free forever on macOS (Universal), Windows, Linux (x64/ARM64), and zero-install Web Studio; zero accounts, zero telemetry.
- **Prism Interop + 11 Bench Instruments** — Lossless `.pzfx` (v5–9) and `.prism` (v10) table import/export, Excel `.xlsx` (no gene-date mangling), and drag-and-drop auto-plotting (`< 5 ms`) for **TapeStation, Qubit, NanoDrop, Bio-Rad CFX, QuantStudio, Seahorse XF, Incucyte, BMG LABTECH, BioTek Gen5, SoftMax Pro, and Tecan Magellan** (plus FlowCyto `.pzfx`).
- **Publication Figures & Guardrails** — Physical millimeter canvas (`Nature`, `Cell`, `Science`, `PNAS`, `eLife` composer presets), Points + Mean ± SD defaults, first-class **SuperPlots**, 1-click style copy, **Reviewer #2** integrity checks, and Illustrator-clean SVG, Vector PDF 1.4, EPS, and 600 DPI PNG/TIFF export.
- **Reproducible by Design** — Git-diffable `.sigcurve.json`, 1-click standalone **R** (`ggplot2`/`drc`/`emmeans`) and **Python** (`matplotlib`/`scipy`/`statsmodels`/`lifelines`) code ejection, and **Multi-ELN** export (Notion, Obsidian, Benchling, eLabFTW, RO-Crate `.eln`, Quarto, Jupyter, LaTeX).

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshot-light.png" alt="SigCurve Light Paper Mode" width="100%" /><br/>
      <sub><strong>Light Paper Mode</strong> — True mm canvas, direct-manipulation brackets &amp; guardrails</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshot-dark.png" alt="SigCurve Dark Graphite Mode" width="100%" /><br/>
      <sub><strong>Dark Graphite Mode</strong> — Live reactive DAG &amp; profile-likelihood 4PL/5PL inspector</sub>
    </td>
  </tr>
</table>

---

## Share a figure in PowerPoint

In Web or Desktop Studio, select a graph or layout and choose **Export → PowerPoint**. Check the figure name before downloading. The slide contains a static PNG. Export again after editing the data.

- **Slide only (.pptx)** shares the figure and its title without a project or file link.
- **Slide + project (.zip)** includes an editable copy of the **entire workspace**. Review all tables, excluded observations, notes, provenance, metadata and source file paths before sharing.

Extract both files into one folder. Keep the project filename unchanged. In a desktop PowerPoint Slide Show, click the figure to open the project if local file links are permitted and SigCurve Desktop handles `.sigcurve` files. In SigCurve Desktop, Undo can restore the previous workspace in the same session.

Links may break when you copy a slide into another deck, open it from inside the ZIP or use a cloud viewer. If the link is blocked or unavailable, find the filename in the speaker notes, then choose **Import** in SigCurve and select that file.

## What's Included

| Domain | Capabilities |
| :--- | :--- |
| **Biostatistics &amp; Mixed-Effects** | All 8 Prism table archetypes, non-destructive exclusions, Shapiro-Wilk (AS R94), D'Agostino-Pearson, Anderson-Darling, Brown-Forsythe/Levene/Bartlett, **ROUT ($Q=1\%$)** &amp; Grubbs outliers; Student/Welch/Paired/Ratio-Paired $t$, Mann-Whitney, Wilcoxon (drop-zero &amp; Pratt), Hodges-Lehmann; 1-way &amp; **Type III 2-way ANOVA**, GG/HF RM-ANOVA, **REML mixed-effects** (Satterthwaite df), Nested $t$/ANOVA, and 10 post-hoc/FDR methods |
| **Survival, ROC &amp; Multivariate** | Kaplan-Meier (Greenwood SE, log-log CI, Brookmeyer-Crowley median CI), Log-rank &amp; Gehan-Breslow-Wilcoxon, Hazard Ratios; **exact DeLong 1- &amp; 2-curve ROC**, Youden's $J$; 2×2 &amp; $R\times C$ Fisher, $\chi^2$, Cochran-Armitage trend, **Baptista-Pike exact OR CIs**; Pearson/Spearman/Kendall matrices; SVD PCA |
| **Nonlinear Regression** | Multi-start QR-scaled Levenberg-Marquardt across **43 models** (4PL, true-`LogEC50` 5PL, Michaelis-Menten, $K_i$, 1/2-phase decay, logistic/Gompertz, Deming, Passing-Bablok) + safe AST custom equations (zero `eval`), weighting ($1/Y^2$, $1/\text{SD}^2$), robust fitting, global shared fits, $F$-test / $\text{AIC}_c$, and **asymmetric profile-likelihood 95% CIs** |
| **AI Agents &amp; Automation** | Headless `sigcurve` CLI, `sigcurve-mcp` (**37 tools**, multimodal PNG vision, 11-client installer, `:47841` live canvas sync), plus zero-setup copy packs for Claude/ChatGPT/Gemini and local Ollama |

---

## Verified on Real Public Datasets

Every formula, df rule, and convention in `@sigcurve/stat-core` is open source in the **49-entry `ALGORITHM_REGISTRY`** (surfaced in-app via the **Formula & Parity** pill) and audited against **NIST StRD**, **R 4.4**, and **Python (`scipy`/`statsmodels`/`lifelines`)**. Across **319 real public dataset runs** (**26,262 checks**), all **70** Phase-1 findings were fixed and re-verified to **0 remaining bug failures**, alongside **37,734 / 37,734** dual-oracle fuzz checks and **398 / 398** Vitest tests.

<p align="center">
  <img src="assets/benchmark-coverage.png" alt="Verified on 319 Real Public Datasets: 26,262 checks across Clinical & Omics, ANOVA/REML/NIST, Curves & Kinetics, and Prism & Lab Instruments with 100% pass rate, plus 37,734 differential oracle checks and 0 failures." width="100%" />
</p>
<p align="center">
  <img src="assets/benchmark-hardening.png" alt="Real-World Stress Testing: Speed & Accuracy Fixes — 70 edge-case bugs caught across public datasets and fixed to 0 regressions, with 87x to 840x large-dataset speedups and 100% pass rate on Prism files, 11 lab instruments, and live R/Python scripts." width="100%" />
</p>

See the full [**Algorithm Parity Matrix**](docs/ALGORITHM_PARITY_MATRIX.md) (49 algorithms + 11 famous Prism → Python pitfalls) and [**Public Dataset Sources & Attribution**](docs/PUBLIC_DATASET_SOURCES.md), or run `sigcurve verify --certificate cert.json --parity` locally to generate a SHA-256 GxP validation certificate.

---

## Quick Start

### Desktop & Web Studio

| Platform | Download / Launch | Notes |
| :--- | :--- | :--- |
| **macOS** | [**SigCurve-macOS.dmg**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-macOS.dmg) | Universal (Apple Silicon &amp; Intel). First launch: *System Settings → Privacy &amp; Security → Open Anyway* (or `xattr -cr /Applications/SigCurve.app`) |
| **Windows** | [**SigCurve-Windows-Setup.exe**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows-Setup.exe) | Windows 10/11 x64 ([Enterprise `.msi`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows.msi)) |
| **Linux** | [**`.deb` (x64)**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.deb) · [**`.AppImage`**](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.AppImage) | Also [`.rpm`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.rpm) and ARM64 builds on the [guided Download Page](https://jameshyojaelee.github.io/SigCurve/download/) with [`SHA256SUMS.txt`](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SHA256SUMS.txt) |
| **Web Studio** | [**Launch in Browser**](https://jameshyojaelee.github.io/SigCurve/) | Runs 100% locally in Chrome, Safari, Edge, or Firefox — data never leaves your machine |

### CLI & MCP for AI Agents

```bash
# Install & build locally, then link `sigcurve` and `sigcurve-mcp`
npm install && npm run build && npm link -w @sigcurve/cli -w @sigcurve/mcp-server

# Auto-detect raw lab exports, analyze, fit 4PL with profile CIs, and render publication figures
sigcurve auto tapestation_qc.csv --apply --out rna_qc.sigcurve.json --json
sigcurve analyze cohort.sigcurve.json --test two_way_anova --posthoc tukey --json
sigcurve fit ic50.sigcurve.json --model log_inhibitor_4pl --ci profile --rout 1 --json
sigcurve plot ic50.sigcurve.json --journal nature-1col --out fig1a.pdf

# Convert Prism v9/v10 <-> SigCurve, eject R/Python, and run NIST/oracle self-verification
sigcurve convert study_v10.prism legacy_v9.pzfx
sigcurve eject ic50.sigcurve.json --lang python --out reproduce_fig1.py
sigcurve verify --certificate cert.json --parity --json

# Configure MCP (37 tools + live :47841 canvas sync) across 11 AI clients
sigcurve install-agent all --dry-run && sigcurve install-agent all
```

### Local Development

```bash
npm install && npm run build     # Build stat-core, stat-data, mcp-server, cli, and web
npm run typecheck && npm test    # Strict TS check + full Vitest suite (398 tests)
npm run dev:web                  # Launch local SigCurve Studio at http://localhost:5173
```

---

## Documentation

- [**Algorithm Parity Matrix**](docs/ALGORITHM_PARITY_MATRIX.md) — Exact formulas, citations, R 4.4 / SciPy / Prism 10 parity for all 49 algorithms, and GxP verification commands.
- [**Migration Guide**](docs/MIGRATION_GUIDE.md) — Switching from GraphPad Prism 5–10, SigmaPlot, OriginPro, Excel, FlowCyto, and all 11 bench instruments.
- [**AI Agent & MCP Guide**](docs/AGENT_INTEGRATION.md) — 37 MCP tools, 11-client installer, `:47841` live canvas sync, Multi-ELN exports, and offline security model.
- [**Format Specification**](docs/FORMAT_SPEC.md) — Canonical `.sigcurve.json` v1.0.0 schema, Prism `.pzfx`/`.prism` codecs, and instrument parser specs.
- [**Architecture Plan**](docs/ARCHITECTURE_PLAN.md) · [**Visual Design Spec**](docs/VISUAL_DESIGN_SPEC.md) · [**`llms.txt`**](llms.txt)

---

<sub><strong>License:</strong> MIT — see <a href="LICENSE">LICENSE</a> and <a href="THIRD_PARTY_NOTICES.md">THIRD_PARTY_NOTICES.md</a>. <strong>Trademark Notice:</strong> GraphPad Prism, Excel, SigmaPlot, OriginPro, Notion, Obsidian, Benchling, instrument vendors, AI providers, and journal names are trademarks of their respective owners; SigCurve is an independent open-source project.</sub>
