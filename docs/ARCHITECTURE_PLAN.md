# SigCurve — Technical Architecture, Math Verification & Implementation Plan

> **Status:** Phase 0 Architecture & Engineering Specification (Awaiting Approval Before Scaffolding)  
> **License:** MIT · **Runtime:** 100% Local-First, Zero-Telemetry, Offline-Capable  
> **Suite Siblings:** [`pStash`](https://github.com/jameshyojaelee/pStash) (molecular biology) · [`FlowCyto`](https://github.com/jameshyojaelee/FlowCyto) (flow cytometry)

---

## 1. Proven Conventions Extracted from `pStash` & `FlowCyto`

Inspecting the sibling repositories [`pStash`](https://github.com/jameshyojaelee/pStash) and [`FlowCyto`](https://github.com/jameshyojaelee/FlowCyto) established concrete, battle-tested suite standards that SigCurve adopts directly—plus three subtle pitfalls we proactively avoid:

| Convention | Proven Sibling Pattern | SigCurve Adoption |
| :--- | :--- | :--- |
| **Monorepo & Toolchain** | **npm workspaces** (`packages/*`, `apps/*`), ESM (`"type": "module"`), TypeScript 5.8 (`NodeNext`, strict), Vitest 3.1, Playwright 1.52, esbuild 0.25, React 19 + Vite 7 + Tailwind CSS v4. | Exact match (note: `pnpm` is not installed locally; `node` v25.6.1, `npm`, `rustc`/`cargo`, `python3` + `scipy`/`numpy`/`pandas`, and `R` 4.4.1 + `car`/`emmeans`/`survival`/`nlme`/`lme4`/`pROC` are all present). |
| **Suite Port Allocation** | `pStash`: WS `:47821/:47825`, HTTP MCP `:47822`. `FlowCyto`: WS `:47831`, HTTP MCP `:47832`. | **`SigCurve`**: WS Canvas Bridge **`ws://127.0.0.1:47841`** (`SIGCURVE_WS_PORT`), Streamable HTTP MCP **`http://127.0.0.1:47842/mcp`** (`SIGCURVE_MCP_PORT`) — zero collisions when running all three apps concurrently. |
| **Offline-Safe Fonts & Paper UI** | `FlowCyto` bundles `@fontsource/ibm-plex-sans`, `@fontsource/ibm-plex-mono`, `@fontsource/source-sans-3`, `@fontsource/source-code-pro` with Light Paper default (`#f4f4f6`/`#fafafa`/`#ffffff`, hairline `rgba(0,0,0,0.08)` borders, `tabular-nums`) + Dark Graphite toggle. | Same zero-CDN offline typography stack + warm scientific-paper Light Mode default and Dark Graphite toggle, plus Arial/Helvetica publication-accurate figure rendering. |
| **Dual Web + Desktop Dist** | Vite `base: './'` + multi-page entry (`index.html` + `download/index.html`) deploys one build to both Tauri `frontendDist` and GitHub Pages (`/` + `/download/`). | Same unified Vite config serving Web Studio (`/`), auto-OS-detecting Download Portal (`/download/`), and frameless Notion live embed (`/?embed=notion`). |
| **Bundled Desktop CLI/MCP** | `pStash` uses `esbuild` (`build:desktop-resources`) to compile single-file `resources/cli/index.mjs` and `resources/mcp/index.mjs` into the Tauri bundle (with nested MCP autostart guard). | Adopted for all OS targets in `tauri.conf.json` `beforeBuildCommand` so installers ship self-contained CLI + MCP bundles with zero extra npm setup. |
| **Linux Desktop Hardening** | `pStash/apps/desktop/src-tauri/src/main.rs` sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` when `/proc/driver/nvidia/version` exists **or** `/dev/dri` lacks render nodes; `release.yml` sets `NO_STRIP: 'true'` for AppImage. | Adopted verbatim so SigCurve launches cleanly on Wayland + NVIDIA, X11, and headless/containerized Linux workstations. |
| **Desktop Security & Offline Proxy** | `FlowCyto` enforces strict offline CSP (`default-src 'self'`, localhost WS/MCP only) + `dragDropEnabled: false` (enabling HTML5 drag-and-drop); `pStash/integrations.rs` enforces a strict HTTPS host allowlist + SSRF/redirect-downgrade guard. | Strict offline CSP in WebView; optional Notion REST API calls route exclusively through Rust `api_proxy_request` allowlisted strictly to `api.notion.com` and hard-disabled whenever Strict Offline Mode is active. |
| **FlowCyto `.pzfx` Handoff** | `FlowCyto` exports `PrismXMLVersion="5.00"`, `TableType="TwoWay"`, `<RowTitlesColumn>`, and padded `<YColumn Subcolumns="N">` blocks. | SigCurve's `.pzfx` parser treats FlowCyto `.pzfx` exports as a Tier-1 regression fixture for instant cross-app analysis. |
| **Differential Oracle Pattern** | `pStash/scripts/biopython_diff_fuzz.py` drives a single batched `npx tsx -e` TS worker over stdin/stdout against Python Biopython (zero temp-file churn). | `scripts/r_scipy_diff_fuzz.py` drives a single batched TS worker against **both R 4.4.1 and Python SciPy** across thousands of randomized & edge-case datasets. |
| **Release & Alias Pipeline** | `FlowCyto/.github/workflows/release.yml` builds macOS Universal (`.dmg`), Windows x64 (`.exe`/`.msi`), Linux x64 (`.deb`/`.rpm`/`.AppImage`), Linux ARM64 (`.deb`/`.rpm`) + versionless aliases (`SigCurve-macOS.dmg`, etc.) + `SHA256SUMS.txt`. | Adopted cleanly, fixing the `FlowCyto` CI quirk so all TS packages + desktop resources build uniformly on every matrix OS before `tauri build`. |

---

## 2. Monorepo & 4-Surface Single-Engine Architecture

One pure-TypeScript scientific engine powers Desktop (Tauri v2), Hosted Web Workbench (GitHub Pages), Headless CLI (`sigcurve`), and AI MCP Server (`sigcurve-mcp`).

```mermaid
flowchart TD
  SC["@sigcurve/stat-core\nPure TS Math · Stats · REML · LM NLReg\nSurvival · Reactive DAG · Guardrails · SVG Scene Graph\n(Zero DOM / Zero Node Builtins)"]
  SD["@sigcurve/stat-data\nCodecs (.sigcurve.json, .pzfx, .prism, .xlsx, .csv)\nPlate/qPCR/FlowCyto Importers · Layered SVG · Vector PDF 1.4\nEPS · Headless PNG/TIFF · R/Python Ejection · Notion · Fixtures"]
  MCP["@sigcurve/mcp-server\nSTDIO + Origin-Hardened Streamable HTTP (:47842)\nWS Canvas Bridge (:47841) · 26 Tools · 8 Resources · 5 Prompts"]
  CLI["@sigcurve/cli\nHeadless sigcurve CLI (--json, batch, convert, diff,\ngit-init, eject, verify, notion, install-agent all)"]
  WEB["@sigcurve/web (apps/web)\nReact 19 + Vite 7 + Tailwind v4 + Web Worker\nPaper Studio · Direct-Manipulation Canvas · Figure Composer\n?embed=notion · /download/ Portal"]
  DESK["@sigcurve/desktop (apps/desktop)\nTauri v2 (macOS Univ · Win x64 · Linux x64/ARM64)\nRust Vault · WS Bridge · Allowlisted Notion Proxy\nBundled esbuild CLI/MCP Resources · File Associations"]

  SC --> SD
  SC --> MCP
  SD --> MCP
  SC --> CLI
  SD --> CLI
  MCP --> CLI
  SC --> WEB
  SD --> WEB
  WEB --> DESK
  CLI -. "esbuild resource" .-> DESK
  MCP -. "esbuild resource" .-> DESK
```

### Exact Repository Directory Layout
```text
SigCurve/
├── package.json                      # Root npm workspaces, topological build, test, typecheck, build:desktop-resources
├── tsconfig.base.json                # Strict ES2022 + NodeNext
├── vitest.config.ts
├── playwright.config.ts
├── llms.txt                          # Machine-readable AI agent index (matching FlowCyto)
├── LICENSE                           # MIT
├── README.md                         # Brand header, SVG CTA buttons, 5-act launch reel, light/dark screenshots
├── assets/                           # sigcurve-icon.svg, btn-download/cli/web.svg, screenshots, launch-reel.webp
├── docs/
│   ├── COMPETITIVE_RESEARCH.md       # Phase 0 competitive & user-pain audit
│   ├── ARCHITECTURE_PLAN.md          # Phase 0 technical architecture & phased plan
│   ├── FORMAT_SPEC.md                # Canonical .sigcurve.json + .pzfx/.prism interop spec
│   ├── MIGRATION_GUIDE.md            # Zero-friction migration guide from GraphPad Prism 5–10
│   └── AGENT_INTEGRATION.md          # CLI + MCP + Live Canvas Sync guide for 11 AI clients
├── packages/
│   ├── stat-core/                    # Pure TS engine (zero DOM, zero Node builtins)
│   │   └── src/
│   │       ├── schema/               # Canonical SigCurveWorkspace, 8 table archetypes, exclusions, DAG, Zod schemas
│   │       ├── math/                 # Special functions (Beta/Gamma/t/F/chi2/Studentized-Range/Dunnett), LA (QR/Cholesky/SVD)
│   │       ├── stats/                # Descriptive, normality, homoscedasticity, ROUT/Grubbs, 1/2-sample, 1/2-way ANOVA,
│   │       │                         # RM-ANOVA (GG/HF), REML mixed-effects, Nested models, post-hoc, contingency, ROC,
│   │       │                         # Kaplan-Meier survival, correlation, PCA, effect sizes
│   │       ├── nlreg/                # Levenberg-Marquardt, multi-start initializer, global shared fits,
│   │       │                         # asymmetric profile-likelihood CIs, F-test/AICc, Deming, 25+ equation catalog,
│   │       │                         # safe AST custom equation parser (zero eval)
│   │       ├── dag/                  # Reactive dependency graph, transforms (log/norm/baseline/ddCt/formula), incremental eval
│   │       ├── guardrails/           # Methodological diagnostic badges (Weissgerber/pseudoreplication/normality/ROUT)
│   │       │                         # + 1-click journal-ready Methods Paragraph generator
│   │       ├── scene/                # Deterministic headless SceneGraph + SVG renderer (XY, Column, Grouped, SuperPlot,
│   │       │                         # Violin/Box/Raincloud, Survival+RiskTable, ROC, Heatmap, PCA Biplot, Multi-Panel Layout)
│   │       ├── selftest/             # In-app runScientificSelfTest() (NIST StRD + canonical Prism/R golden benchmarks)
│   │       └── index.ts
│   ├── stat-data/                    # Codecs, instrument parsers, vector/raster exporters, code ejection, fixtures
│   │   └── src/
│   │       ├── codecs/
│   │       │   ├── workspace.ts      # Canonical sorted-key .sigcurve.json codec + semantic diff engine
│   │       │   ├── pzfx.ts           # Lossless GraphPad Prism 5–9 .pzfx XML reader & writer (incl. FlowCyto handoff)
│   │       │   ├── prism.ts          # GraphPad Prism 10+ .prism ZIP/JSON/CSV reader & writer (pure-TS fflate)
│   │       │   ├── xlsx.ts           # Pure-TS OOXML .xlsx multi-sheet reader & writer (zero gene-date mangling)
│   │       │   ├── csv.ts            # RFC 4180 CSV/TSV with delimiter & locale auto-detection
│   │       │   └── plates.ts         # Auto-detecting BioTek Gen5, Tecan Magellan, SoftMax Pro, QuantStudio qPCR parsers
│   │       ├── export/
│   │       │   ├── svg.ts            # Illustrator/Figma/Inkscape-clean layered SVG post-processor (mm/pt, live text)
│   │       │   ├── pdf.ts            # Pure-TS Vector PDF 1.4 writer (native vector paths + Type1 live text, exact mm MediaBox)
│   │       │   ├── eps.ts            # Pure-TS PostScript Level 2 EPS vector writer
│   │       │   ├── raster.ts         # Pure-TS zero-native-dep SceneGraph -> RGBA -> PNG (300/600 DPI) & TIFF encoder
│   │       │   ├── eject-r.ts        # Standalone reproducible R script generator (ggplot2 + ggprism + drc/emmeans/survival)
│   │       │   ├── eject-python.ts   # Standalone reproducible Python script generator (matplotlib + scipy/statsmodels/lifelines)
│   │       │   └── notion.ts         # Notion Markdown/LaTeX report + Notion API block payload + multipart publisher
│   │       ├── catalogs/             # Journal presets (Nature/Cell/Science/PNAS/eLife), colorblind palettes, templates
│   │       ├── fixtures/             # Built-in realistic biomedical datasets (IC50, SuperPlot, Survival, qPCR, FlowCyto, ROC)
│   │       └── index.ts
│   ├── mcp-server/                   # STDIO + Streamable HTTP (:47842) + WS Canvas Bridge (:47841)
│   │   └── src/
│   │       ├── index.ts
│   │       ├── server.ts             # 26 tools w/ MCP 2025-03-26 annotations + multimodal PNG vision output
│   │       ├── http-server.ts        # Origin/Host-hardened Streamable HTTP transport
│   │       ├── ws-bridge.ts          # Localhost :47841 live canvas bridge (host/origin allowlist + relay mode)
│   │       ├── security.ts           # Strict Origin, Host, duplicate-header, path-traversal, symlink guards
│   │       ├── resources.ts          # 8 live sigcurve:// resources
│   │       └── prompts.ts            # 5 scientific workflow prompts
│   └── cli/                          # Headless sigcurve CLI
│       └── src/
│           ├── index.ts
│           ├── commands.ts           # inspect, analyze, fit, compare, plot, batch, convert, eject, verify, diff, git-init, notion, mcp
│           └── agent-configs.ts      # Atomic symlink-safe install-agent for 11 AI clients + .bak backups + --dry-run
├── apps/
│   ├── web/                          # React 19 + Vite 7 + Tailwind v4 studio (Desktop + GitHub Pages + ?embed=notion)
│   │   ├── public/download/          # Auto-OS-detecting installer download portal
│   │   └── src/
│   │       ├── store/                # Immutable workspace store + undo/redo + Web Worker client + WS desktop sync
│   │       ├── workers/              # Dedicated compute worker (LM NLReg, profile-likelihood CIs, REML, PCA)
│   │       ├── components/           # Navigator, VirtualDataGrid, InteractiveCanvas, Inspector, FigureComposer,
│   │       │                         # GuardrailRibbon, MethodsModal, CodeEjectModal, VerifyMathModal, NotionModal,
│   │       │                         # PlateImportWizard, PrismMigrationWizard, AgentHubModal
│   │       └── styles/               # Paper Light (default) & Dark Graphite design tokens
│   └── desktop/                      # Tauri v2 native desktop shell
│       └── src-tauri/
│           ├── tauri.conf.json       # Strict offline CSP, fileAssociations, esbuild resources, multi-OS bundles
│           ├── icons/                # 32x32, 128x128, 128x128@2x, icon.png, icon.icns, icon.ico
│           └── src/                  # main.rs (Linux WebKitGTK fallback), lib.rs, vault.rs, ws_bridge.rs,
│                                     # integrations.rs (strictly allowlisted Notion proxy), agent_installer.rs
├── scripts/
│   ├── r_scipy_diff_fuzz.py          # Automated R 4.4.1 + Python SciPy differential fuzz & benchmark oracle
│   ├── generate-icons.mjs            # Deterministic SVG -> PNG/ICNS/ICO Tauri icon generator
│   └── record-launch-reel.mjs        # 1080p smooth C²-eased 5-act launch showcase reel generator
├── e2e/                              # Playwright end-to-end tests (web studio, canvas drag, exports, Notion embed)
└── .github/workflows/
    ├── ci.yml                        # Typecheck, Vitest, Rust tests, Playwright E2E, Differential Oracle smoke
    ├── pages.yml                     # Deploys Web Studio (/) + Download Portal (/download/) to GitHub Pages
    └── release.yml                   # macOS Univ, Win x64, Linux x64/ARM64 + versionless aliases + SHA256SUMS.txt
```

---

## 3. Canonical Data Model & Reactive Analysis DAG

### 3.1 The 8 Prism Data Table Archetypes
Every data table in `.sigcurve.json` is stored under a unified, strictly typed discriminated schema so Prism imports, spreadsheet editing, statistical tests, and R/Python ejection operate on one source of truth:

1. **`xy`**: Numeric X column (`xValues`, optional `xError`) + $K$ Y-series columns, each with `subcolumnFormat`:
   - `'replicates'` ($m$ replicate Y subcolumns per series)
   - `'mean_sd_n'` | `'mean_sem_n'` | `'mean_ci_n'` (pre-summarized values — supported seamlessly by weighted nonlinear regression and plotting)
2. **`column`**: 1-way grouping where each column is an independent (or row-matched paired/RM) group of observations.
3. **`grouped`**: 2-way Row Factor × Column Factor table (`rowLabels[]`, $C$ group columns × $m$ replicate subcolumns or summary subcolumns) supporting ordinary 2-way ANOVA, 2-way RM-ANOVA, and REML mixed-effects.
4. **`nested`**: 3-level hierarchical table (`groupColumns[]` → `biologicalReplicates[]` → `technicalObservations[]`). Directly powers **Nested t-test**, **Nested 1-way ANOVA**, and first-class **SuperPlots** (preventing pseudoreplication by design).
5. **`contingency`**: $R \times C$ non-negative integer count matrix with row/column factor labels (2×2 Fisher/OR/RR/$\chi^2$ and $R \times C$ $\chi^2$ / trend).
6. **`survival`**: Parallel time-to-event columns (`time`, `status`: `1 = event`, `0 = right-censored`) per cohort arm.
7. **`parts_of_whole`**: Named slice values/proportions (pie, donut, stacked bar, horizontal parts chart).
8. **`multiple_variables`**: Tidy observation-by-variable dataframe (`columns: Array<{ id, name, kind: 'numeric' | 'categorical' | 'ordinal' | 'id', values }>`) powering PCA, correlation matrices, and Prism-Pro-style direct group slicing without restructuring.

### 3.2 Non-Destructive Outlier Exclusion & Audit Trail
Raw cell values are **never overwritten or deleted** when an outlier is excluded (manually or via ROUT/Grubbs). Every table carries an immutable append-only `exclusions[]` registry:
```ts
export interface CellExclusion {
  id: string;
  cellRef: { columnId: string; subcolumnIndex: number; rowIndex: number };
  active: boolean;                 // Toggling flips live recomputation without deleting history
  source: 'manual' | 'rout' | 'grubbs';
  ruleDetail?: string;             // e.g. "ROUT (Q = 1.0%, residual z = 4.82)"
  reason: string;                  // User or algorithm rationale
  timestamp: string;               // ISO-8601
}
```
Excluded points render struck-through in the data grid, optionally as muted hollow `×` markers on plots, and automatically populate the **Methods Paragraph** (*"Two outliers were identified by ROUT (Q = 1%) and excluded non-destructively prior to fitting"*).

### 3.3 Reactive DAG Execution Model
```mermaid
flowchart LR
  T["Raw DataTable\n(Cell values + Exclusions)"] --> X["Transform Pipeline\nlog10 · ln · normalize 0–100%\nbaseline · fold-change · ΔΔCt · formula"]
  X --> A["Statistical Analysis / Curve Fit\n(Tests, Post-hoc, REML, LM NLReg, KM, PCA)"]
  A --> G["Methodological Guardrails\n+ Methods Paragraph"]
  X --> P["PlotSpec\n(Series, Error Bars, SuperPlot, Curves,\nAuto-Bound Significance Brackets)"]
  A --> P
  P --> L["Multi-Panel Figure Composer\n(Exact mm Journal Canvas + Snap Guides)"]
```
- **Deterministic Canonical Serialization:** `.sigcurve.json` sorts keys deterministically, formats floats cleanly without platform jitter, and keeps raw data separate from cached `computedSnapshot` blocks (optional `--no-cache` flag for ultra-clean Git repos), making `git diff` and `sigcurve diff` completely human-readable.
- **Worker Offload & Cancellable Computation:** In `apps/web`, edits trigger instant synchronous evaluation for cheap operations (< 5 ms: descriptive stats, t-test, 1-way ANOVA, linear fit) and asynchronous cancellable Web Worker jobs for heavy compute (REML optimization, 5PL/global Levenberg-Marquardt + profile-likelihood CIs, PCA on large matrices) with zero main-thread frame drops.

---

## 4. Numerical & Statistical Engine Specification (`@sigcurve/stat-core`)

Every algorithm is implemented in pure TypeScript (`Float64Array` inner loops, Kahan/Welford compensated accumulation where needed) with **zero hand-waved approximations**.

### 4.1 Special Functions & Linear Algebra Primitives (`math/`)
| Primitive | Exact Algorithm | Target Accuracy |
| :--- | :--- | :---: |
| $\ln\Gamma(z)$ | Lanczos approximation ($g=7$, 9 terms) + reflection formula | `< 1e-14` |
| Regularized Incomplete Beta $I_x(a,b)$ & Inverse | Modified Lentz continued fraction + symmetry flip + Halley/Newton quantile solver ($t$, $F$, Binomial, Beta) | `< 1e-13` |
| Regularized Incomplete Gamma $P(a,x), Q(a,x)$ & Inverse | Series expansion ($x < a+1$) + Lentz CF ($x \ge a+1$) ($\chi^2$, Gamma) | `< 1e-13` |
| Normal $\Phi(z), \Phi^{-1}(p)$ | Cody rational `erfc` + Acklam/Wichura AS 241 rational quantile refined by 1 Halley step | `< 1e-15` |
| **Studentized Range CDF $P(Q_{k,\nu} \le q)$** | Exact 2D Gauss-Legendre quadrature (Copenhaver-Holland AS 190 formulation) for exact **Tukey HSD** $p$-values | `< 1e-10` |
| **Dunnett Multivariate-$t$ CDF** | Exact 1D Gauss-Hermite + radial $\chi_\nu$ quadrature over common-correlation $\rho_{ij} = \sqrt{\frac{n_i n_j}{(n_0+n_i)(n_0+n_j)}}$ (handles unequal group sizes!) | `< 1e-9` |
| Linear Algebra | Householder QR with column pivoting (rank-deficient-safe least squares), Cholesky $LL^T$ with jitter fallback, symmetric Jacobi / Golub-Reinsch SVD | `< 1e-13` |

### 4.2 Statistical Inference Matrix (`stats/`)
- **Descriptive & Assumption Diagnostics:** Mean, SD, SEM, median, IQR, min/max, 95% CI of mean, geometric mean & geometric SD factor, CV%; **Shapiro-Wilk** (Royston AS R94, $3 \le n \le 5000$), **D'Agostino-Pearson $K^2$**, **Anderson-Darling $A^2$** (Stephens adjustment), Lognormality AICc comparison (Normal vs. Lognormal likelihood); **Brown-Forsythe**, **Levene**, and **Bartlett** homogeneity-of-variance tests; QQ-plot theoretical quantiles.
- **Outliers:** **Grubbs' ESD** (exact critical $t$ threshold) + **Motulsky & Brown (2006) ROUT** (Lorentzian robust location/curve fit, robust SD of residuals $\text{RSDR} = P_{68.27}(|r|) \cdot \frac{N}{N-K}$, two-sided $t$-like outlier scores $t_i = |r_i|/\text{RSDR}$ with $\text{df} = N-K$, Benjamini-Hochberg FDR discovery at configurable $Q \in (0, 10]\%$, default `1%`).
- **1- & 2-Sample Tests:** Unpaired Student's $t$, Welch's $t$ (Welch-Satterthwaite df), Paired $t$, Ratio Paired $t$ (paired $t$ on $\ln(B/A)$ reporting geometric mean ratio & CI), One-sample $t$; **Mann-Whitney $U$** (exact permutation DP for small no-tie $n \le 20$ + tie-corrected asymptotic normal with continuity option), **Wilcoxon Signed-Rank** (exact DP for $n \le 20$ + tie-corrected asymptotic, Pratt/Wilcoxon zero handling), Hodges-Lehmann shift & 95% CI. Effect sizes always reported: **Cohen's $d$**, **Hedges' $g$**, **rank-biserial $r$**.
- **1-Way & 2-Way ANOVA + REML Mixed-Effects:**
  - 1-way Ordinary ANOVA ($\eta^2$, $\omega^2$), Welch & Brown-Forsythe 1-way ANOVA, Kruskal-Wallis $H$ (tie-corrected), Friedman $\chi_r^2$ (tie-corrected).
  - 1-way & 2-way **Repeated-Measures ANOVA** with exact **Geisser-Greenhouse $\hat{\varepsilon}$** and **Huynh-Feldt $\tilde{\varepsilon}$** sphericity corrections computed from the orthonormalized contrast covariance matrix $C S C^T$.
  - 2-way Ordinary ANOVA using **Type III sums of squares** via QR contrast projection so unbalanced designs match GraphPad Prism and R's `car::Anova(..., type=3)` identically.
  - **REML Mixed-Effects Model (for missing values in 1-way & 2-way RM designs):**
    - Maximizes the exact restricted log-likelihood:
      $$\ell_{\text{REML}}(\theta) = -\frac{1}{2}\left[\ln|V(\theta)| + \ln|X^T V(\theta)^{-1} X| + (N - p)\ln\hat{\sigma}_e^2(\theta)\right]$$
      with profiled closed-form GLS $\hat{\beta}(\theta)$ and $\hat{\sigma}_e^2(\theta) = \frac{1}{N-p} r^T V(\theta)^{-1} r$, solved via bounded Brent / Nelder-Mead + L-BFGS with multi-start initialization across compound-symmetry (random subject intercept + optional subject×within-factor interaction) covariance blocks.
    - Denominator degrees of freedom computed via **Satterthwaite** approximation (with optional Geisser-Greenhouse mode for complete/near-complete blocks) + exact marginal means (`emmeans`-equivalent) and multiplicity-adjusted contrasts!
    - Explicitly detects boundary/singular variance estimates ($\hat{\sigma}_u^2 = 0$) and surfaces an informative diagnostic badge instead of silently failing.
  - **Nested t-test & Nested 1-way ANOVA:** Exact 2-level hierarchical REML variance-components model ($y_{ijk} = \mu + \alpha_i + b_{ij} + \varepsilon_{ijk}$) reporting between-biological-replicate variance, within-replicate technical variance, intraclass correlation ($\text{ICC}$), and exact biological-level degrees of freedom.
- **Multiple Comparisons (All 9 Methods):** Tukey HSD, Dunnett, Šídák, Holm-Šídák, Bonferroni, Games-Howell, Dunnett T3, Dunn's (rank-sum post-hoc for Kruskal-Wallis/Friedman), and FDR (**Benjamini-Hochberg** + **Benjamini-Krieger-Yekutieli** two-stage adaptive step-up), each returning exact adjusted $p$-values (or $q$-values), difference estimates, and multiplicity-adjusted CIs.
- **Contingency & Diagnostic Tests:** 2×2 & $R \times C$ Fisher's exact test, Pearson $\chi^2$ (with optional Yates correction), Cochran-Armitage $\chi^2$ for trend; Relative Risk & Odds Ratio with **Baptista-Pike exact conditional CIs** (via root-finding on the noncentral hypergeometric tail!) and Woolf logit CIs; ROC curve (trapezoidal AUC, **DeLong** exact structural-component variance & Hanley-McNeil SE, Wilson 95% CIs on sensitivity/specificity, Youden's $J$ optimal threshold, and DeLong 2-curve AUC comparison test).
- **Survival Analysis:** Kaplan-Meier product-limit survival curve $\hat{S}(t)$ with right-censoring ticks, Greenwood variance, **asymmetric log-log 95% confidence bands** ($\hat{S}(t)^{\exp(\pm z \hat{\sigma}_{\ln(-\ln S)})} \in [0,1]$), Brookmeyer-Crowley median survival 95% CI, number-at-risk table aligned to X-axis ticks, **Log-rank (Mantel-Cox)** & **Gehan-Breslow-Wilcoxon** 2-arm and $k$-arm tests (plus log-rank test for trend), and **Mantel-Haenszel** + **Log-rank** Hazard Ratios with 95% CIs.
- **Correlation & PCA:** Pearson $r$, Spearman $\rho$ (average-rank tie-adjusted), Kendall $\tau_b$, correlation matrices with pairwise $n$ and BH-FDR $p$-values; PCA via SVD on mean-centered or z-standardized matrices outputting eigenvalues, proportion/cumulative variance, scree data, sample scores, variable loadings, and biplot coordinates.

### 4.3 Nonlinear Regression Engine (`nlreg/`)
- **Optimizer:** Damped **Levenberg-Marquardt** with Nielsen step-size control, QR-solved normal equations $(J^T W J + \lambda D^T D)\Delta\theta = J^T W r$ (numerically stable even when Jacobian columns span 10 orders of magnitude like `EC50 = 1e-9` vs `Top = 100`!), and projected box constraints (`fixed`, `lowerBound`, `upperBound`).
- **Deterministic Multi-Start Initialization:** Every built-in equation provides closed-form data-driven heuristics (e.g., 4PL estimates `Bottom` from min 10%, `Top` from max 10%, `LogEC50` from linear interpolation across midpoint, `HillSlope` from midpoint secant slope) PLUS a deterministic 9-to-27 point perturbation grid around heuristic seeds, selecting the lowest-SSR feasible stationary point. Eliminates Prism's notorious local-minimum failures on noisy dose-response curves!
- **Weighting & Robust Fitting:** Ordinary ($W=1$), relative ($1/Y^2$, $1/Y$, $1/X$, $1/X^2$), variance-weighted ($1/\text{SD}^2$ on replicate/summary tables), plus IRLS **Lorentzian** (Motulsky-Brown ROUT loss $\ln(1 + (r/s)^2)$) and **Huber** robust regression.
- **Global Shared-Parameter Fits:** Supports fitting $M$ datasets simultaneously with an explicit parameter-sharing map (e.g., share `Top`, `Bottom`, `HillSlope` across compounds while fitting distinct `LogIC50` per curve), enabling direct global **extra sum-of-squares $F$-tests** (*"Do these two drugs have significantly different IC50s?"*) and **$\text{AIC}_c$** comparison.
- **Asymmetrical Profile-Likelihood 95% CIs:**
  - Rather than relying solely on symmetric Wald/asymptotic intervals $\hat{\theta}_j \pm t_{\nu,1-\alpha/2}\text{SE}_j$ (which frequently produce impossible negative `IC50` or unconstrained plateau bounds), SigCurve computes exact **profile-likelihood confidence bounds** by tracing $\theta_j$ left and right of $\hat{\theta}_j$, re-optimizing all remaining free parameters $\theta_{-j}$ at each trial step to solve:
    $$SS_{\text{profile}}(\theta_j) = SS_{\min}\left(1 + \frac{1}{\nu} F_{1, \nu, 1-\alpha}\right)$$
    via adaptive stepping + Brent root refinement. If the threshold is never reached within physical bounds, the CI cleanly reports `Unbounded (ambiguous)` and triggers a methodological diagnostic warning.
- **25+ Built-in Pharmacology/Biology Equations + Safe Custom AST Parser:**
  - *Dose-Response:* 4PL (`log(agonist/inhibitor) vs. response — Variable slope`), 3PL (`Hill = ±1`), normalized 4PL/3PL, linear-X 4PL (`IC50`/`EC50` directly), **5PL asymmetric sigmoidal**, biphasic, bell-shaped, Gaddum/Schild $EC_{50}$ shift.
  - *Enzyme Kinetics:* Michaelis-Menten, allosteric sigmoidal, competitive/noncompetitive/uncompetitive/mixed inhibition, substrate inhibition, $k_{\text{cat}}$.
  - *Receptor Binding:* One-site & two-site saturation (specific and total+NSB), one-site & two-site competitive binding ($K_i$, Cheng-Prusoff), association/dissociation kinetics.
  - *Exponentials & Growth:* One-phase & two-phase decay/association, plateau-followed-by-decay/association, exponential growth, logistic & Gompertz growth, Gaussian & Lorentzian peaks.
  - *Linear & Method Comparison:* Simple linear regression (slope/intercept CIs, runs test for departure from linearity, compare slopes/intercepts ANCOVA), polynomial (2nd/3rd order), **Deming Type II regression** (accounts for error in both X and Y).
  - *Custom User Equations:* Pure-TS recursive-descent tokenizer & AST evaluator (strictly **no `eval` or `Function` constructor** — zero XSS/RCE surface), automatic parameter discovery, symbolic/central-difference Jacobian, and validation of user initial guesses.

---

## 5. Differential Numerical Verification Oracle & In-App Self-Test

Learned directly from `pStash/scripts/biopython_diff_fuzz.py`, correctness is proven mathematically against **two independent gold-standard reference ecosystems** right from Phase 2:

### 5.1 Automated Differential Fuzz & Benchmark Suite (`scripts/r_scipy_diff_fuzz.py`)
- **Architecture:** A single Python orchestrator spawns one batched `npx tsx -e` worker importing `@sigcurve/stat-core` over stdin/stdout (zero temp-file overhead, runs ~2,000+ randomized + adversarial test cases in seconds) and cross-checks outputs against:
  1. **R 4.4.1** (already installed locally!): `stats` (`t.test`, `wilcox.test`, `shapiro.test`, `bartlett.test`, `aov`, `kruskal.test`, `friedman.test`, `fisher.test`, `chisq.test`, `cor.test`, `prcomp`, `p.adjust`, `TukeyHSD`, `nls`), `car` (`Anova(..., type=3)`, `leveneTest`), `emmeans` (marginal means, Dunnett/Šídák/Tukey contrasts), `survival` (`survfit`, `survdiff`), `nlme` / `lme4` (REML mixed-effects & nested ANOVA), `pROC` (`roc`, `ci.auc`, `roc.test` DeLong), and `drc` (when installed, for 4PL/5PL dose-response).
  2. **Python 3 (`scipy` 1.13.1 + `numpy` 2.0.2 + `pandas` 2.3.3, already installed locally!)**: `scipy.stats` (all distributions, Mann-Whitney, Wilcoxon, Kruskal, Friedman, Fisher, Anderson-Darling, D'Agostino-Pearson, Dunnett, Tukey, Benjamini-Hochberg), `scipy.optimize.curve_fit` / `least_squares`, plus optional `statsmodels` / `lifelines` in CI venv.
- **Strict Numerical Parity Thresholds:**
  | Test Category | Tolerance | Zero-Failure Edge Cases Covered |
  | :--- | :---: | :--- |
  | Special functions, descriptive, $t$-tests, Mann-Whitney, Wilcoxon, ANOVA (1W/2W Type III), GG/HF $\varepsilon$, Fisher/$\chi^2$, ROC/DeLong, KM/Log-rank, Correlation, PCA | **`< 1e-10`** | Ties, zeros, $n=2/3$, unequal group sizes, extreme magnitudes ($10^{-12}$ to $10^{9}$), identical values (zero variance), all-censored survival arms |
  | Tukey HSD, Dunnett, Dunn, BKY FDR, Baptista-Pike exact OR CI | **`< 1e-8`** | Unbalanced multi-group designs, boundary 0-count contingency cells |
  | Iterative solvers: LM 4PL/5PL/kinetics, Global shared fits, Profile-Likelihood CIs, REML mixed-effects (missing RM cells), Nested ANOVA, ROUT | **`< 1e-6`** | Missing cells in RM tables, near-singular variance components, noisy/flat plateaus, outlier contamination (1–3 gross pipetting errors) |
- **NIST StRD Benchmarks:** Automated suite against NIST Statistical Reference Datasets (`Misra1a`, `Chwirut2`, `DanWood`, `Gauss1`, `Lanczos3`, `Hahn1`, `Thurber`) verifying nonlinear least-squares convergence to certified values.
- **Real-World Corpus:** Real GraphPad `.pzfx` & `.prism` fixtures, FlowCyto `.pzfx` population handoff, BioTek Gen5 / Tecan / SoftMax Pro / QuantStudio qPCR fixtures.

### 5.2 In-App "Verify Math" Panel (`runScientificSelfTest()`)
Exposed inside Web/Desktop (**Tools → Verify Math**), CLI (`sigcurve verify --json`), and MCP (`run_self_test`):
- Runs a deterministic 30-check verification battery in `< 400 ms` directly on the user's running engine binary (covering NIST StRD nonlinear convergence, Motulsky ROUT benchmark, R-certified REML missing-value ANOVA, exact Tukey/Dunnett, Kaplan-Meier Greenwood/log-log, DeLong ROC, and `.pzfx`/`.prism` round-trip integrity).
- Displays exact expected vs. computed deltas and lets researchers export a **Verification Certificate (Markdown/JSON)** for manuscript supplementary materials or regulated lab notebooks.

---

## 6. Codecs, Instrument Parsers, Vector Exports & Code Ejection (`@sigcurve/stat-data`)

### 6.1 Lossless Interoperability & Instrument Ingestion
- **`.sigcurve.json`**: Canonical native format (`schemaVersion: "1.0.0"`), human-readable, deterministic key order, semantic diff via `sigcurve diff A.sigcurve.json B.sigcurve.json` (reports cell edits, exclusion toggles, parameter/p-value deltas rather than noisy line diffs).
- **GraphPad Prism `.pzfx` (v5–v9 XML)**: Pure-TS streaming-safe XML parser/writer (zero XXE/entity-expansion vulnerabilities!). Supports all table types, `Subcolumn` replicates, `Mean/SD/N` formats, `Excluded="1"` markers, row titles, notes/info tables, AND **FlowCyto `.pzfx` handoff**.
- **GraphPad Prism `.prism` (v10+ ZIP/JSON/CSV)**: Pure-TS ZIP archive reader/writer via `fflate` (works identically in Browser, Tauri, and Node with zero native bindings). Parses `document.json`, `data/sheets/*/sheet.json`, `data/tables/*/content.json`, and `data/tables/*/data.csv`, and writes clean Prism 10–compatible `.prism` archives — breaking the v9/v10 collaborator lock-in permanently.
- **Excel `.xlsx` & CSV/TSV**: Pure-TS OOXML `.xlsx` multi-sheet reader/writer via `fflate` + safe XML parser (explicitly preserves string headers like `SEPT7`/`MARCH1` without Excel date mangling!), plus RFC 4180 CSV/TSV with delimiter and European comma-decimal detection.
- **Auto-Detecting Plate Reader & qPCR Importers (`plates.ts`)**:
  - **BioTek Gen5** (`.txt`/`.csv`/`.xlsx` — parses `Read N:wavelength` sections, 96/384-well grid matrices, flags `OVRFLW` wells automatically as candidate exclusions).
  - **Molecular Devices SoftMax Pro** (`##BLOCKS=` / `~End` matrix parser, preserves multi-wavelength blocks).
  - **Tecan Magellan / i-control** (Excel/CSV plate grid & kinetic cycle tables).
  - **Thermo Fisher QuantStudio qPCR** (multi-section `[Results]` / `[Amplification Data]` parser + built-in **$\Delta\Delta C_t$ Livak Fold-Change Wizard** outputting ready-to-plot Column/Grouped/Nested tables with reference gene normalization).

### 6.2 Illustrator / Figma / Inkscape-Clean Vector & Zero-Dep Raster Pipeline
All plots render from **one deterministic headless `SceneGraph`** produced by `@sigcurve/stat-core`:
```ts
// SceneGraph uses physical print coordinates in millimeters (mm) & typography in points (pt)
export interface SceneDocument {
  widthMm: number;
  heightMm: number;
  layers: SceneLayer[]; // Semantic layers: background, grid, axes, bands, curves, error-bars, points, brackets, legend, annotations
}
```
- **Clean Layered SVG (`export/svg.ts`)**: Physical `width="89mm" height="65mm"` + matching `viewBox`, clean semantic `<g id="layer-...">` groups, live editable `<text font-family="Arial, Helvetica, sans-serif" font-size="7pt">` (optional opt-in glyph outlining only if requested), `stroke-linecap="square"` on axis L-joins so corners never notch, zero redundant nested `<clipPath>` masks. Opens cleanly in Adobe Illustrator, Figma, and Inkscape with zero cleanup.
- **Vector PDF 1.4 (`export/pdf.ts`)**: Pure-TS PDF generator emitting native PostScript-style vector strokes/fills, exact physical `MediaBox` (`mm * 72 / 25.4`), and standard Type1 Helvetica/Arial text operators (`BT ... Tj ET`) — 100% vector-editable, zero external PDF dependencies.
- **EPS (`export/eps.ts`)**: Clean PostScript Level 2 EPS with exact `%%BoundingBox` for journals requiring `.eps`.
- **High-DPI PNG & TIFF (`export/raster.ts`)**:
  - **In Browser / Desktop:** Renders exact physical mm SVG onto an offscreen high-DPI `HTMLCanvasElement` (300 / 600 / 1200 DPI) for pixel-perfect font kerning, then encodes PNG or uncompressed/deflate baseline TIFF (for *Nature*/*Cell* combo figures).
  - **In Headless CLI / MCP Server (zero DOM, zero native binaries!):** Pure-TS anti-aliased `SceneGraph → RGBA` software rasterizer (supersampled Xiaolin Wu / SDF line & circle drawing + crisp embedded geometric sans-serif vector font atlas + `node:zlib` PNG/TIFF encoder). Guarantees that `sigcurve plot --format png` and MCP `render_plot` multimodal vision blocks work identically across macOS Universal, Windows, Linux x64, and Linux ARM64 with zero Chromium or native Rust/Canvas binary headaches!

### 6.3 1-Click "Eject to Reproducible R / Python Code"
Every analysis + figure compiles directly from the active DAG & `PlotSpec` into a clean, readable, standalone script:
- **R (`eject-r.ts`)**: Uses `ggplot2` + `ggprism` (`theme_prism()`, `add_pvalue()`), exact matching statistical library (`drc::drm(LL.4()/LL.5())`, `car::Anova(type=3)`, `emmeans::emmeans()`, `nlme::lme()`, `survival::survfit()/survdiff()`, `pROC::roc()`), exact journal `ggsave(width=89, height=65, units="mm")`, and inline reproducible data frame.
- **Python (`eject-python.ts`)**: Uses `numpy`, `pandas`, `scipy.stats`, `scipy.optimize.curve_fit`, `statsmodels`, `lifelines`, and publication-styled `matplotlib` with exact `figsize=(89/25.4, 65/25.4)`, exact hex palette, bracket patches, and `plt.savefig("figure.svg")`.

---

## 7. Direct-Manipulation Studio UI (`apps/web`) & Brand Visual Craft

### 7.1 Visual Direction (Zero AI-Slop, Scientific-Editorial Restraint)
Matches the refined Apple / scientific-paper aesthetic of `pStash` and `FlowCyto`:
- **Light Paper Mode (Default):** Warm architectural canvas chrome (`#f4f4f2`), crisp porcelain sidebars (`#fafaf8`), pure paper plot surface (`#ffffff`), hairline structural dividers (`rgba(17, 17, 20, 0.08)`), sharp high-contrast ink (`#111114`), restrained clinical accent (`#1d4ed8` blue / `#0f766e` teal for active curves), strictly zero neon/purple gradients or decorative glow cards.
- **Dark Graphite Mode:** Neutral calibrated dark studio (`#0c0c0e` bg, `#131317` panel, `#18181d` elevated, `#101014` plot canvas) with accessible contrast ratios.
- **Typography:** Tabular numerals (`font-variant-numeric: tabular-nums`) across every data cell, stat output, p-value, IC50, and axis tick. UI chrome uses native/IBM Plex Sans; plot figures render in true publication Arial/Helvetica at exact physical pt sizes.

### 7.2 Direct-Manipulation UX & Prism Ergonomics
1. **Familiar 3-Pane Prism Studio Layout:**
   - **Left Navigator Sidebar:** Collapsible tree (`Data Tables`, `Transforms`, `Analyses`, `Graphs`, `Layouts`, plus compact `Audit Log` & `Diagnostics` status pills) — instant switching with `Cmd+1..5`.
   - **Center Workspace:**
     - *Spreadsheet Mode:* Fast virtualized grid with subcolumn group headers, Excel/Sheets clipboard paste, formula bar, right-click `Exclude with Reason` (non-destructive strikethrough), and 1-click `Analyze…` / `New Graph…` toolbar.
     - *Plot Canvas Mode:* Interactive SVG paper sheet at true scaled mm dimensions. **Direct manipulation**: drag significance brackets vertically/horizontally (auto-avoids overlaps + magnetic snap guides), drag legends, curve-parameter callout boxes (`IC50 = 14.2 nM`), reference lines, text annotations, and inset zoom lenses. **Double-click** any axis, title, data series, error bar, curve, or bracket to immediately focus and expand its exact right-hand Inspector section!
     - *Multi-Panel Figure Composer Mode:* True mm artboard with live ruler, magnetic alignment guides, 1-click journal presets (*Nature* 89/183 mm, *Cell* 85/174 mm, *Science* 57/184 mm, *PNAS* 87/178 mm, *eLife* 90/180 mm), automatic panel badges (`a, b, c` / `A, B, C`), shared legends, and live updating when upstream cells change.
   - **Right Context Inspector:** Clean collapsible sections tailored to the current selection (Plot Type including **SuperPlot**, Error Bar SD/SEM/95%CI/IQR with SD default + SEM explanatory tooltip, Colorblind-Safe Palettes: Okabe-Ito / Viridis / Nature NPG / Science AAAS / Lancet / Prism Classic + **Colorblind Vision Simulator** toggle, Axis Scale Linear/Log10/Log2/Split-Break, Bracket Style `*` vs exact `p = 0.0031`).
2. **Contextual Methodological Guardrails (Non-Intrusive):**
   - Subtle inline diagnostic strip above analysis/plot views:
     - *Small-$n$ Bar Chart Guard:* Detects bar-only plot on continuous data ($n \le 20$) → 1-click **"Overlay Individual Data Points"** (Weissgerber best practice).
     - *Pseudoreplication Guard:* Detects high-$n$ identical/clustered values or multi-plate imports placed in flat Column table → 1-click **"Convert to Nested Table + SuperPlot"**.
     - *Assumption Guard:* Flags Shapiro-Wilk ($p < 0.05$) or Brown-Forsythe ($p < 0.05$) violation → 1-click **"Switch to Welch's / Mann-Whitney / Kruskal-Wallis"**.
     - *Nonlinear Fit Guard:* Flags unbounded profile-likelihood CI or high parameter correlation ($r > 0.99$) → suggests constraining `Bottom = 0` or switching 5PL → 4PL.
3. **One-Click Scientific Actions:**
   - **Copy Methods Paragraph** (accurate manuscript prose with exact test, software version, $\alpha$, correction method, assumptions, exclusions, and $n$).
   - **Eject to Code** (side-by-side R / Python syntax-highlighted modal with Copy & Download `.R`/`.py`).
   - **Verify Math** (live NIST + R/SciPy self-test dashboard + certificate export).
   - **Notion ELN Modal** (Copy Markdown/LaTeX, Direct API Publish with PNG figure upload, Copy `?embed=notion` URL).
   - **Prism Migration Wizard** (drop `.pzfx` / `.prism` folders → preview tables/analyses → lossless import).

### 7.3 Brand Identity Assets
- Custom geometric **SigCurve** SVG icon: crisp sigmoidal dose-response S-curve intersecting a subtle inflection crosshair (`EC50` node) inside a clean rounded-square scientific badge (no glossy bloat), rendered deterministically via `scripts/generate-icons.mjs` into `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.png`, `icon.icns`, and `icon.ico`.
- Custom crisp README SVG action buttons (`assets/btn-download.svg`, `assets/btn-cli.svg`, `assets/btn-web.svg`) matching `FlowCyto`'s polished layout.

---

## 8. Headless CLI, MCP Server, Notion ELN & Tauri v2 Desktop

### 8.1 Headless CLI (`@sigcurve/cli` — `sigcurve`)
- `sigcurve inspect <file>` (`--json`) — inspects `.sigcurve.json`, `.pzfx`, `.prism`, `.xlsx`, plate-reader files.
- `sigcurve analyze <file> --test <spec> --json` — runs any statistical test + assumption checks + effect sizes + methods paragraph.
- `sigcurve fit <file> --model 4pl --ci profile --rout 1 --json` — runs nonlinear regression with global sharing and profile-likelihood CIs.
- `sigcurve plot <file> --journal nature-1col --out fig.svg|pdf|eps|png|tiff` — headless publication rendering.
- `sigcurve batch <template.sigcurve.json> <inputs...>` — applies a saved transform + analysis + journal-figure template across dozens of plate files in CI/Snakemake/Nextflow.
- `sigcurve convert <in> <out>` — lossless conversion across `.sigcurve.json` ↔ `.pzfx` ↔ `.prism` ↔ `.xlsx` ↔ `.csv`.
- `sigcurve eject <file> --lang r|python --out script.R` — exports standalone reproducible script.
- `sigcurve verify --json` — runs the NIST/R/SciPy golden self-test battery (exit code 0 pass / 3 fail).
- `sigcurve diff <a.sigcurve.json> <b.sigcurve.json> --json` + `sigcurve git-init` — semantic Git diffs for lab repos.
- `sigcurve notion export <file> --out report.md` & `sigcurve notion publish <file> --parent-page <id> --plots` (reads `$NOTION_TOKEN`).
- `sigcurve mcp [--stdio | --http --port 47842]` — launches the MCP server.
- `sigcurve install-agent <target|all> [--dry-run] [--json]` — atomically configures **11 AI clients** (`claude-code`, `claude-desktop`, `cursor`, `windsurf`, `cline`, `continue`, `codex`, `antigravity`, `vscode`, `gemini-cli`, `chatgpt`) with symlink-safety checks and timestamped `.bak` backups.

### 8.2 MCP Server (`@sigcurve/mcp-server` — `sigcurve-mcp`)
- **Transports:** STDIO (default) + Origin/Host-hardened Streamable HTTP (`http://127.0.0.1:47842/mcp`, rejecting DNS rebinding, spoofed origins, duplicate `Origin` headers) + Live Localhost WebSocket Canvas Bridge (`ws://127.0.0.1:47841`).
- **26 Tools with Official MCP 2025-03-26 `annotations`** (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), including:
  - Workspace & I/O: `workspace_info`, `create_table`, `update_cells`, `import_file`, `export_file`, `convert_prism`, `toggle_exclusion`.
  - Transforms & Stats: `apply_transform`, `run_descriptive`, `check_assumptions`, `detect_outliers`, `run_hypothesis_test`, `run_anova_reml`, `run_survival`, `run_roc`, `run_correlation_pca`.
  - Nonlinear Fitting: `fit_curve`, `compare_models`, `interpolate_unknowns`.
  - Figures & Vision: `configure_plot`, `compose_layout`, **`render_plot`** (returns native multimodal `image/png` content block so AI agents visually inspect plots for label overlaps, bracket spacing, and curve fit quality!), `export_figure`.
  - Reproducibility & ELN: `eject_code`, `generate_methods`, `run_self_test`, `notion_export`, `notion_publish`.
- **8 Live Resources (`sigcurve://...`) & 5 Workflow Prompts** (`analyze-dose-response`, `audit-stats-assumptions`, `prepare-nature-figure`, `migrate-prism-project`, `write-methods-section`).

### 8.3 Tauri v2 Desktop (`apps/desktop`) & Distribution
- **Platforms:** macOS Universal (`arm64` + `x64` deterministic `hdiutil` `.dmg`), Windows x64 (NSIS `.exe` + WiX `.msi`), Linux x64 (`.deb`, `.rpm`, `.AppImage` with `NO_STRIP: 'true'`) and Linux ARM64 (`.deb`, `.rpm`).
- **File Associations:** `.sigcurve`, `.pzfx`, `.prism`, `.csv`, `.tsv`, `.xlsx` open directly into SigCurve Desktop.
- **Strict Offline Privacy:** Zero analytics, zero accounts, zero license servers, strict WebView CSP, explicit Strict Offline Mode toggle that also blocks the optional `api.notion.com` Rust proxy.
- **GitHub Pages & Releases:** `pages.yml` deploys Web Studio (`/`) + auto-OS-detecting Download Portal (`/download/`); `release.yml` publishes versioned installers + stable versionless aliases (`SigCurve-macOS.dmg`, `SigCurve-Windows-Setup.exe`, `SigCurve-Windows.msi`, `SigCurve-Linux-x64.deb`, `SigCurve-Linux-x64.AppImage`, `SigCurve-Linux-x64.rpm`, `SigCurve-Linux-arm64.deb`, `SigCurve-Linux-arm64.rpm`) + `SHA256SUMS.txt`.

---

## 9. Phased Implementation Roadmap & Exit Criteria

| Phase | Scope & Deliverables | Automated Verification Gate |
| :---: | :--- | :--- |
| **Phase 1** | **Monorepo Scaffold & Core Stats Engine (`@sigcurve/stat-core`):** Root npm workspaces, canonical `.sigcurve.json` & 8 table schemas, non-destructive exclusions, reactive DAG + transforms, special math (`Beta`, `Gamma`, `Studentized-Range`, `Dunnett`, QR/Cholesky/SVD), descriptive, normality, homoscedasticity, ROUT/Grubbs, 1-/2-sample tests, 1-/2-way ANOVA (incl. Type III & GG/HF RM), all 9 post-hoc methods, contingency/Baptista-Pike, ROC/DeLong, Kaplan-Meier/Log-rank/HR, correlation & PCA. | `npm run typecheck`, Vitest unit suite > 200 tests, exact parity (`< 1e-10`) against hand-verified R/SciPy references. |
| **Phase 2** | **Advanced Solvers & Differential Math Oracle:** REML mixed-effects (missing RM cells + Satterthwaite df), Nested t-test & Nested 1-way ANOVA, damped Levenberg-Marquardt with multi-start initializer, weighting & Lorentzian/Huber robust fitting, global shared fits, asymmetrical profile-likelihood CIs, $F$-test/$\text{AIC}_c$, Deming regression, 25+ equation catalog, safe AST custom equation parser, guardrails & Methods Paragraph generator, `runScientificSelfTest()`, and **`scripts/r_scipy_diff_fuzz.py`**. | **Differential Oracle passes 100% across ≥ 2,000 randomized & adversarial datasets** vs. R 4.4.1 & SciPy (`< 1e-10` analytic, `< 1e-6` iterative) + all NIST StRD benchmarks pass. |
| **Phase 3** | **Scene Graph, File Codecs, Vector/Raster Exporters & Code Ejection (`@sigcurve/stat-data`):** Deterministic physical-mm SVG SceneGraph (XY, Column, Grouped, SuperPlot, Box/Violin, Survival+RiskTable, ROC, Heatmap, PCA Biplot, Multi-Panel Layout), `.sigcurve.json` + semantic diff, `.pzfx` R/W (incl. FlowCyto handoff), `.prism` v10 ZIP/JSON/CSV R/W, `.xlsx` R/W, CSV/TSV, BioTek/Tecan/SoftMax/QuantStudio qPCR importers, Illustrator-clean SVG, Vector PDF 1.4, EPS, pure-TS headless PNG/TIFF rasterizer, R & Python code ejection, Notion Markdown/API serializer, realistic biomedical fixtures. | Lossless round-trip tests (`.sigcurve.json`, `.pzfx`, `.prism`, `.xlsx`), real FlowCyto `.pzfx` ingestion test, PDF/SVG/PNG/TIFF structural & magic-byte validation, ejected R & Python scripts actually executed via `Rscript` & `python3` in tests and verified to match SigCurve outputs! |
| **Phase 4** | **Direct-Manipulation Web Studio (`apps/web`):** Light Paper + Dark Graphite theme, bundled offline fonts, Prism-style navigator, virtualized data grid with undo/redo & audited exclusions, Web Worker offload, interactive SVG canvas with draggable brackets/labels/annotations/snap guides & double-click inspector focus, SuperPlot 1st-class UI, Multi-Panel Figure Composer with journal presets & colorblind simulator, Guardrail Ribbon, Copy Methods, Eject to Code, Verify Math, Plate/qPCR Wizard, Prism Migration Wizard, Notion modal, `?embed=notion`, `/download/` portal. | `npm run build -w @sigcurve/web`, Vitest store/worker tests, initial Playwright smoke checks on light/dark/embed/download views. |
| **Phase 5** | **CLI (`@sigcurve/cli`), MCP Server (`@sigcurve/mcp-server`) & Docs:** Full `sigcurve` CLI (`inspect`, `analyze`, `fit`, `plot`, `batch`, `convert`, `eject`, `verify`, `diff`, `git-init`, `notion`, `mcp`, `install-agent all` for 11 clients), STDIO + Streamable HTTP MCP (`:47842`), localhost WS bridge (`:47841`), 26 annotated tools + multimodal PNG vision blocks, 8 resources, 5 prompts, `llms.txt`, `docs/FORMAT_SPEC.md`, `docs/MIGRATION_GUIDE.md`, `docs/AGENT_INTEGRATION.md`. | CLI & MCP integration tests, Origin/Host/symlink/path-traversal hardening tests, live WS sync test, `--dry-run` verification across all 11 agent client configs. |
| **Phase 6** | **Tauri v2 Native Desktop (`apps/desktop`), Icons & CI/CD:** Geometric SigCurve SVG icon + all platform icons, README SVG CTA buttons, Rust backend (`main.rs` Linux WebKitGTK fallback, `vault.rs`, `ws_bridge.rs`, allowlisted `integrations.rs`, `agent_installer.rs`), esbuild `build:desktop-resources`, file associations, `.github/workflows/ci.yml`, `pages.yml`, `release.yml`. | `cargo test`, full `npm run build` + `build:desktop-resources`, local macOS Tauri desktop build smoke test, workflow syntax validation. |
| **Phase 7** | **Pre-Launch Adversarial QA Swarm, Playwright E2E & Launch Reel:** Multi-angle adversarial audit (codec fuzzing, math edge cases, desktop/MCP security pentest, web UX/keyboard/a11y, CLI/MCP E2E), comprehensive Playwright E2E suite, README light/dark screenshots, and crisp 1080p smooth $C^2$-eased 5-act launch showcase reel (`scripts/record-launch-reel.mjs`). | Zero critical/high QA findings, 100% green `typecheck` + Vitest + Rust + Playwright E2E + Differential Oracle + verified launch reel artifact. |

---

## 10. Technical Risk Register & Mitigations

| Risk | Severity | Concrete Mitigation |
| :--- | :---: | :--- |
| **REML mixed-effects divergence or df mismatch on sparse/unbalanced RM designs** | High | Profile out $\beta$ and $\sigma_e^2$ analytically so optimization runs only over low-dimensional variance ratios $\theta \ge 0$; combine coarse log-grid bracket + Brent/L-BFGS; enforce boundary check at $\theta = 0$ (singular fit); continuously fuzz against R's `nlme::lme` / `lme4::lmer` + `emmeans` in `scripts/r_scipy_diff_fuzz.py`. |
| **Nonlinear 4PL/5PL local minima or unbounded profile-likelihood CIs** | High | Deterministic multi-start heuristic grid around data-derived seeds; QR-scaled Levenberg-Marquardt damping for poorly scaled X concentrations ($10^{-12}$ to $10^{3}$); log-parameterize positive scale parameters internally where appropriate; cleanly classify flat-plateau bounds as `Unbounded (ambiguous)` instead of emitting `NaN` or hanging. |
| **Prism 10 `.prism` minor schema variations across 10.0–10.4+ releases** | Medium | Defensive schema-tolerant JSON traversal (`document.json` → `sheets` → `tables` → `data.csv`) with fallback scanning of `data/tables/*/data.csv` and graceful preservation of unknown Prism metadata fields; document exact supported subset in `docs/FORMAT_SPEC.md`. |
| **Pure-TS headless PNG text legibility in CLI/MCP multimodal vision blocks** | Medium | Embed a clean high-resolution geometric vector stroke/bitmap sans-serif glyph table (ASCII + Greek `α β γ δ ε η μ ρ σ χ Ω ± ≤ ≥ × · − °`) with 2× supersampled anti-aliasing so AI vision models read axis ticks, IC50 callouts, and significance stars crisply without requiring headless Chromium or native bindings. |
| **Illustrator / Figma SVG import quirks (font fallback, clipping, stroke joins)** | Medium | Emit explicit physical `mm` dimensions + matching `viewBox`, semantic `<g id="...">` layers, `Arial, Helvetica, sans-serif` live `<text>` (never nested clipping wrappers around text), `stroke-linecap="square"` on axis L-joins, and test generated SVGs programmatically for zero forbidden patterns in Vitest. |
| **Web UI sluggishness on large spreadsheets (5,000+ rows) or live profile-likelihood drags** | Medium | Virtualize Data Grid rows/columns; run nonlinear regression, profile-likelihood CIs, REML, and PCA in a dedicated Web Worker with request cancellation; debounce live cell-typing triggers (`120 ms`) while keeping bracket/annotation dragging 60 fps pure SVG transform updates. |
| **Cross-platform Tauri Linux Wayland/NVIDIA blank screens & AppImage strip crashes** | Medium | Reuse proven `pStash` Linux env probe (`WEBKIT_DISABLE_DMABUF_RENDERER=1` on NVIDIA or missing `/dev/dri`) + `NO_STRIP: 'true'` in `release.yml` + `libwebkit2gtk-4.1` dependency declarations. |
