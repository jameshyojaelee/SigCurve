# SigCurve — Deep Competitive, Scientific & User-Pain Audit

> **Status:** Phase 0 Research Deliverable (Pre-Implementation)  
> **Target Product:** **SigCurve** — Open-source (MIT), local-first, AI-native biostatistics, nonlinear curve-fitting, and scientific graphing suite designed to replace **GraphPad Prism (v9/v10)**, **SigmaPlot**, and **OriginPro** for wet-lab biologists, pharmacologists, clinicians, and bioinformaticians.

---

## 1. Executive Market Summary

GraphPad Prism has held a near-monopoly over biomedical bench science for three decades not because its math cannot be reproduced in R or Python, but because it perfected one specific mental model: **experiment-typed data tables (`XY`, `Column`, `Grouped`, `Nested`, `Contingency`, `Survival`, `Parts of Whole`, `Multiple Variables`) reactively wired to pharmacology-ready nonlinear curve fits, biostatistics, and publication-grade figures** without forcing a wet-lab scientist to write code.

Over the last three years—accelerated by the **Dotmatics acquisition** and the **Prism 10** release—that monopoly has developed deep structural cracks across five axes:
1. **Economic extraction:** Aggressive recurring per-seat subscription pricing, named-user enforcement that breaks shared lab workstations, punitive perpetual license pricing with zero OS/feature guarantees, and a new **Standard vs. Pro** paywall locking basic modern workflows (in-table formulas, multifactor ANOVA, multiple-variable analyses, clustering) behind higher annual fees.
2. **Format and platform lock-in:** Zero native Linux support, and the Prism 10 `.prism` format break that prevents Prism 9 collaborators from opening files sent by colleagues unless the sender remembers to manually `Save As .pzfx`.
3. **Methodological blind spots:** Default bar charts hiding small-$n$ distributions, silent pseudoreplication when technical replicates are pasted into standard Column/Grouped tables, opaque REML degrees-of-freedom defaults, un-audited ROUT/Grubbs outlier deletion, and fragile nonlinear convergence without transparent profile-likelihood confidence bounds or assumption diagnostics.
4. **Publication and reproducibility friction:** Vector exports (SVG/PDF/EMF) that still inflict clipping masks, broken stroke caps, and uneditable text inside Adobe Illustrator/Figma/Inkscape; manual significance bracket alignment; no built-in journal physical-dimension presets; and **zero ability to eject an analysis and figure to clean, reproducible R or Python code** to satisfy journal code-availability mandates.
5. **Complete absence of AI/automation/ELN ergonomics:** No headless CLI, no MCP server for AI agents, manual copy-paste from plate readers (BioTek Gen5, Tecan Magellan, SoftMax Pro, QuantStudio qPCR) and flow cytometry exports, and tedious figure/table copy-paste into modern ELNs such as Notion.

**Market White Space:** Existing open-source tools solve *pieces* of this problem—**JASP** and **Jamovi** handle point-and-click statistics (poor curve fitting and weak figure layout), **LabPlot** handles Origin-style plotting (clunky biomedical table/stats UX), **AssayPlot**, **BenchFig**, and **BioCurve Analyzer** address narrow browser slices without a full desktop/CLI/MCP/Prism-interop engine, and **R (`ggplot2`/`ggprism`/`drc`)** / **Python (`scipy`/`statsmodels`/`lifelines`)** demand programming expertise that excludes most bench biologists under manuscript deadlines. **No open-source, local-first, cross-platform suite combines Prism's frictionless experiment-table + nonlinear-regression + direct-manipulation publication studio with differential R/SciPy-verified math, code ejection, Git-diffable files, headless CLI, and AI-native MCP integration.** SigCurve is architected to own that exact position.

---

## 2. Wet-Lab & Biostatistics User-Pain Audit

Synthesized from community discussions across Reddit (`r/labrats`, `r/biology`, `r/bioinformatics`, `r/AskStatistics`, `r/PhD`), Biostars, ResearchGate, GitHub issue trackers, and GraphPad's own support forums.

### 2.1 Pricing, Licensing & Access Anger
| Pain Point | Concrete Evidence & User Impact |
| :--- | :--- |
| **Recurring subscription hikes post-Dotmatics** | Current official USD pricing: **Student** $142/yr (Standard) or $213/yr (Pro); **Academic** $260–$265/yr (Standard) or $360/yr (Pro); **Corporate** $520/yr (Standard) or $675/yr (Pro); short-term monthly $50–$75/mo. Graduate students and postdocs whose PIs cut software budgets are routinely stranded mid-thesis or mid-revision. |
| **Effective death of perpetual licenses** | Academic perpetual licenses sit at **$1,600–$1,800** ($3,200–$4,200 corporate) and GraphPad officially discourages them: zero feature upgrades, zero online account management, and **no guarantee of compatibility with future macOS/Windows updates**. |
| **Named-user enforcement kills shared lab PCs** | Transition from legacy serial numbers to email/password named-user seats prevents labs from installing Prism on shared bench computers (plate-reader PCs, microscope workstations). University IT departments actively block shared installations due to license compliance audits. |
| **Standard vs. Pro feature paywalling** | Prism 10 split functionality into Standard vs. Pro—paywalling **in-table formulas (`=...`)**, **multifactor ANOVA**, **running t-tests/curve fits/survival directly on Multiple Variables tables**, and **hierarchical/k-means clustering**. |
| **Post-graduation data lockout** | Students and postdocs who leave an institution immediately lose access to their institutional seat and can no longer open or revise `.pzfx`/`.prism` files for papers still in peer review (often 6–18 months after leaving the lab). |

### 2.2 Platform, Collaboration & File-Format Friction
| Pain Point | Concrete Evidence & User Impact |
| :--- | :--- |
| **Zero native Linux support** | GraphPad Prism runs strictly on Windows and macOS. Bioinformaticians, computational biologists, and Linux-first academic clusters must rely on fragile Wine layers or heavy VirtualBox/VMware images—or abandon Prism completely. |
| **Prism 10 `.prism` vs. Prism 9 `.pzfx` lock-in** | Prism 10 replaced `.pzfx` with `.prism` (a ZIP archive containing `document.json`, `sheet.json`, `content.json`, and `data.csv`). **Prism 9 and earlier cannot open `.prism` files**, producing `"Unable to open file"` errors and breaking collaborative manuscripts unless every Prism 10 user remembers to manually `Save As .pzfx` (losing v10 features). |
| **Non-Git-diffable legacy files** | Although `.pzfx` is outer-shell XML, its analysis parameters, results, and graph formatting are embedded as opaque serialized binary blobs—making meaningful version control (`git diff`), auditability, and programmatic inspection impossible. |
| **Win/Mac parity & enterprise bloat** | Users complain about subtle font/layout rendering shifts between macOS and Windows versions, plus unwanted enterprise pushes (Prism Cloud, Dotmatics Luma, SCIM/SSO) inflating subscription costs for basic academic labs. |

### 2.3 Statistical & Methodological Traps
| Pain Point | Concrete Evidence & User Impact |
| :--- | :--- |
| **Bar charts hiding $n=3$ distributions (Weissgerber problem)** | Following Weissgerber et al. (*PLOS Biology*, 2015), *Nature*, *eLife*, *PLOS*, and *JBC* explicitly discourage dynamite/bar charts for continuous univariate data because identical bars can conceal skewed, bimodal, or outlier-driven distributions. Prism still makes bar-with-SEM effortless to produce by default. |
| **SEM vs. SD confusion** | Wet-lab trainees routinely plot SEM instead of SD (because error bars look smaller) without realizing SEM shrinks with $1/\sqrt{n}$ and reflects precision of the mean rather than biological spread. |
| **Pseudoreplication & painful SuperPlots** | Pasting 50 cells × 3 biological replicates as $n=150$ in a Column table produces falsely tiny $p$-values. Building a true **SuperPlot** (Lord et al., *JCB*, 2020 — transparent small technical dots color-coded by experiment + large biological replicate means + nested statistical test on biological $n$) in Prism requires convoluted multi-step Nested table workarounds. |
| **RM-ANOVA missing-value crashes vs. opaque REML** | Classic Repeated-Measures ANOVA drops an entire subject (animal/patient) if one time point is missing. Prism's REML Mixed-Effects fallback solves missingness but abstracts away model diagnostics and degrees-of-freedom approximations (Geisser-Greenhouse, Satterthwaite/Kenward-Roger) so users miss MCAR assumptions or singular fits. |
| **Multiple-comparison family misuse** | Users routinely run multiple uncorrected unpaired $t$-tests across groups instead of ANOVA + Tukey/Dunnett/Šídák/Holm-Šídák or FDR (Benjamini-Hochberg / Benjamini-Krieger-Yekutieli), or confuse family-wise error rate with per-comparison $\alpha$. |
| **Un-audited ROUT/Grubbs outlier deletion** | Motulsky & Brown's (2006) ROUT method ($Q=1\%$) is genuinely powerful for plate-reader pipetting errors, yet users frequently delete flagged outliers destructively with zero provenance record, violating journal data-integrity policies. |
| **Nonlinear regression pitfalls** | Local-minimum convergence failures on noisy dose-response data; ambiguity between `log(agonist) vs. response` (`logEC50`) and `agonist vs. response` (`EC50`); symmetric asymptotic CIs that produce impossible negative `IC50` bounds instead of **asymmetrical profile-likelihood CIs**; confusion over 4PL vs. 5PL asymmetry and shared-parameter global fits (`F`-test vs. `AICc`). |
| **Missing assumption checks & effect sizes** | Journals increasingly require reporting normality/variance checks, exact $p$-values, confidence intervals, and standardized effect sizes (Cohen's $d$, Hedges' $g$, $\eta^2$, $\omega^2$, rank-biserial $r$, hazard ratios)—which Prism scatters across separate analyses or omits entirely. |

### 2.4 Figure Assembly, Vector Export & Reproducibility Pain
| Pain Point | Concrete Evidence & User Impact |
| :--- | :--- |
| **Broken SVG/PDF exports into Illustrator, Figma & Inkscape** | A recurring `r/labrats` complaint: copy-pasting or exporting from Prism into Adobe Illustrator produces deeply nested clipping masks, exploded/outlined text boxes that cannot be edited, mismatched stroke caps (round vs. butt) causing misaligned axis corners, and axes lines extending past zero. |
| **Manual significance bracket drudgery** | Drawing, aligning, spacing, and updating `* / ** / *** / exact p` brackets after adding one replicate is slow and error-prone in Prism; edits frequently cause brackets to collide with error bars or data points. |
| **Journal dimension & typography guesswork** | Biologists waste hours rescaling figures in Illustrator to meet strict publisher specs—frequently ending up with illegible 3 pt fonts or hair-thin < 0.25 pt lines after scaling. |
| **No reusable analysis + style templates across plates/cohorts** | Re-running an identical 96-well IC50 + QC + journal-styled figure pipeline across 12 screening plates requires tedious manual cloning (built-in style copying helps match formatting, but batch execution across files is painful without paid Prism Server/scripts). |
| **No "Eject to Code" for journal mandates** | Major journals (*Nature*, *Science*, *Cell*, *eLife*) increasingly require analysis code and source data upon publication. Prism is a graphical dead end: if a reviewer asks for reproducible R or Python code, the scientist must rewrite everything from scratch. |

#### Verified Top-Tier Journal Figure Specification Reference (Built into SigCurve Presets)
| Journal / Publisher | Single Column | 1.5 Column | Double Column | Recommended Font & Final Size | Panel Labels | Min Stroke |
| :--- | :---: | :---: | :---: | :--- | :--- | :---: |
| **Nature Portfolio** | 89 mm | 120–136 mm | 183 mm | Arial / Helvetica, **5–7 pt** | Bold lowercase `a, b, c` (**8 pt**) | 0.25–0.5 pt |
| **Cell Press** | 85 mm | 114 mm | 174 mm | Arial, **6–8 pt** | Bold uppercase `A, B, C` (**12 pt**) | 0.5 pt |
| **Science (AAAS)** | 57 mm (5.7 cm) | 120 mm | 184 mm (18.4 cm) | Helvetica, **6–7 pt** (min 5 pt) | Bold uppercase `A, B, C` (**10 pt**) | 0.25–0.5 pt |
| **PNAS** | 87 mm (8.7 cm) | 114 mm | 178 mm (17.8 cm) | Sans-serif, **6–12 pt** | Bold uppercase `A, B, C` (**9–10 pt**) | 0.5 pt |
| **eLife** | 90 mm | 135 mm | 180 mm | Sans-serif, **≥ 6 pt** | Bold uppercase `A, B, C` (**10–12 pt**) | 0.5 pt |

### 2.5 Automation, Instrument Ingestion & ELN Gap
| Pain Point | Concrete Evidence & User Impact |
| :--- | :--- |
| **Manual plate-reader & qPCR reformatting** | Bench scientists spend hours copying 96/384-well grids out of **BioTek Gen5** (multi-block `Read 1:450`, `OVRFLW` flags), **Tecan Magellan/i-control** (multi-range/kinetic Excel sheets), **Molecular Devices SoftMax Pro** (`##BLOCKS=` / `~End` matrix blocks), and **Applied Biosystems QuantStudio qPCR** (stacked `[Results]` / `[Amplification Data]` tables) into Prism columns by hand—a prime source of copy-paste transposition errors. |
| **No headless CLI or CI reproducibility** | Bioinformaticians cannot run Prism inside Snakemake/Nextflow/GitHub Actions pipelines or version-controlled analysis directories. |
| **No AI/MCP interface** | Scientists increasingly use Claude, Codex, Cursor, and research agents to inspect data, check statistical assumptions, and iterate on figures—yet Prism has no MCP server, no structured JSON schema, and no live canvas bridge. |
| **Notion / ELN friction** | Academic labs widely organize experiments in Notion; exporting Prism figures + exact statistical tables + methods text into Notion currently requires manual PNG export, manual Markdown table re-typing, and broken static screenshots. |

---

## 3. Comprehensive Competitor Deep Dive

### 3.1 Commercial Desktop Suites
- **GraphPad Prism (v9 & v10 — Dotmatics):** The undisputed wet-lab gold standard for experiment-typed tables, pharmacology nonlinear regression (4PL/5PL, binding, enzyme kinetics, profile-likelihood CIs, ROUT), survival curves, and linked figure updates. Weaknesses: high annual named-user subscription ($142–$675/yr), Standard/Pro paywall, zero Linux support, `.prism` vs `.pzfx` compatibility wall, Illustrator SVG/PDF clipping bugs, no R/Python code ejection, no CLI/MCP, weak methodological guardrails.
- **OriginPro (OriginLab):** Unmatched for physical sciences, spectroscopy, peak deconvolution, signal processing (FFT/filtering), huge multi-column datasets, and deep pixel-level graphing + Python/LabTalk automation. Weaknesses: **Windows-only natively** (Mac requires Parallels/VM), steeper menu-heavy learning curve, commercial subscription ($300–$500+/yr), weaker biomedical/pharmacology assay ergonomics (no native SuperPlots or wet-lab table wizards).
- **SigmaPlot (Systat / Graffiti):** Legacy physiology/medical graphing suite famous for its Statistical Advisor Wizard. Weaknesses: **Windows-only**, dated UI and slower release cadence, shrinking community, commercial licensing, lacks modern vector/ELN/AI workflows.
- **JMP (SAS):** Outstanding interactive exploratory statistics, linked brushing across views, Design of Experiments (DoE), multivariate/PCA, and biomanufacturing QA via JSL scripting. Weaknesses: expensive enterprise licensing, not designed for bench-biology publication figures (bar/dot/SuperPlots, IC50 pharmacology curves, journal panel assembly).
- **DataGraph (Visual Data Tools):** Fast, crisp native vector graphing and curve fitting with clean typography and formula columns. Weaknesses: **closed-source, paid, macOS-only** (no Windows, no Linux, no Web), limited biostatistics suite (no RM-ANOVA/REML, Kaplan-Meier log-rank, Dunn's post-hoc, ROUT, or Prism file import).
- **Microsoft Excel:** Ubiquitous raw data storage, zero incremental cost at institutions. Weaknesses: notoriously poor statistical defaults and numerical edge cases, no nonlinear 4PL/5PL/profile-likelihood fitting without fragile Solver macros, no Kaplan-Meier/ANOVA post-hoc/nonparametric tests, ugly non-publication defaults, infamous gene-name date-mangling bugs.

### 3.2 Open-Source Desktop Statistical & Plotting Suites
- **JASP (Univ. of Amsterdam, AGPL):** Excellent point-and-click frequentist and Bayesian statistics with clean APA-formatted live output tables. Weaknesses: tidy-dataframe-only mental model (poor fit for Prism-style replicate-subcolumn bench tables), minimal nonlinear pharmacology curve-fitting, weak direct-manipulation figure design and multi-panel layout composer.
- **Jamovi (GPL, built on R):** Spreadsheet-style live statistical calculator powered by R modules (`jmv`), even exposes underlying R syntax mode. Weaknesses: oriented toward social/behavioral sciences rather than molecular biology/pharmacology (weak dose-response/binding kinetics, no Kaplan-Meier risk-table studio, minimal publication figure polishing, no `.pzfx`/`.prism` import).
- **LabPlot (KDE, GPL):** Closest open-source desktop visual/graphing cousin to Origin and Prism; runs natively on Linux, macOS, and Windows with nonlinear curve fitting, FFT, and granular axis styling. Weaknesses: physics/engineering ergonomics rather than wet-lab biomedical workflows (lacks Prism's 8 experiment table types, SuperPlots, ROUT, REML mixed-effects, Kaplan-Meier log-rank, multiple-comparison significance brackets, Prism import, R/Python ejection, and CLI/MCP).

### 3.3 Modern Web & Niche Scientific Plotting Tools
- **BenchFig:** Modern browser/desktop tool aimed directly at wet-lab biologists (SuperPlots, bar/dot plots, $\Delta\Delta C_t$ qPCR workflows, basic t-test/ANOVA, journal sizing). Weaknesses: narrower statistical & nonlinear regression coverage (lacks full pharmacology equation library, shared global fits, profile-likelihood CIs, REML, survival/ROC, `.pzfx`/`.prism` lossless interop, local CLI/MCP/Git workflows).
- **AssayPlot:** Clean browser-based tool supporting Column, Grouped, XY (4PL), and Survival plots with local computation and SVG/PNG export. Weaknesses: lightweight single-surface web app without full statistical breadth (5PL, global fits, REML, nested ANOVA, ROUT, PCA, ROC), no multi-panel figure composer, no native desktop app / file associations, no CLI/MCP/Notion ELN, no R/Python code ejection.
- **BioCurve Analyzer (R/Shiny):** Open-access Shiny app for dose-response (ED50/IC50) and time-to-event (T50) curve modeling. Weaknesses: narrow single-assay focus, Shiny server/session latency, not a general biostatistics or multi-panel figure studio.
- **SuperPlotsOfData & PlotTwist (Goedhart Lab, R/Shiny):** Influential open-source web apps that popularized SuperPlots and transparent time-course plotting with URL-state reproducibility. Weaknesses: specialized single-purpose plot generators rather than a complete Prism replacement.

### 3.4 Code-First Ecosystems
- **R (`ggplot2`, `ggprism`, `drc`, `emmeans`, `survival`, `lme4`/`nlme`):** Gold-standard statistical rigor, total reproducibility, free, cross-platform, and `ggprism` mimics Prism's visual style beautifully. Weaknesses: steep programming barrier for bench scientists, slow iterative visual tweaking (moving a significance bracket or tweaking a multi-panel figure layout takes edit-run-inspect cycles instead of 2 seconds of direct canvas dragging).
- **Python (`scipy`, `statsmodels`, `seaborn`, `matplotlib`, `lifelines`):** Dominant in bioinformatics/ML pipelines with strong numerical foundations. Weaknesses: fragmented biostatistics ergonomics (e.g., Type III ANOVA, Geisser-Greenhouse RM-ANOVA, Dunnett/Dunn/ROUT, asymmetric profile-likelihood CIs, and Prism-grade publication brackets require stitching 5+ packages and boilerplate plotting code).

---

## 4. Feature-by-Feature Comparison Matrix

Legend: `●` Full / Native · `◐` Partial / Workaround · `○` Missing / Not Supported

| Capability | **SigCurve (Target v1.0)** | Prism 10 (Std / Pro) | OriginPro | SigmaPlot | JMP | JASP / Jamovi | LabPlot | DataGraph | BenchFig / AssayPlot | R (`ggprism`+`drc`) | Python (`scipy`+`mpl`) | Excel |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Free & Open Source (MIT)** | **●** | ○ ($142–$675/yr) | ○ (Paid) | ○ (Paid) | ○ (Paid) | ● (AGPL/GPL) | ● (GPL) | ○ (Paid) | ◐ | ● | ● | ○ |
| **Cross-Platform (macOS/Win/Linux + Web)** | **●** | ○ (No Linux/Web) | ○ (Win only) | ○ (Win only) | ○ (No Linux) | ● (No Web*) | ● (No Web) | ○ (Mac only) | ◐ (Web-first) | ● | ● | ◐ |
| **Prism 8 Experiment Table Types** | **●** | ● | ◐ | ◐ | ○ | ○ | ○ | ○ | ◐ | ○ (Tidy only) | ○ (Tidy only) | ○ |
| **Reactive Data → Stats → Plot → Layout DAG** | **●** | ● | ● | ◐ | ● | ● (No layout) | ● | ● | ◐ | ○ (Script) | ○ (Script) | ◐ |
| **Parametric / Nonparametric + Post-Hoc Suite** | **●** | ● | ● | ● | ● | ● | ◐ | ○ | ◐ | ● | ◐ | ○ |
| **REML Mixed-Effects (Missing RM Data)** | **●** | ● | ◐ | ○ | ● | ◐ | ○ | ○ | ○ | ● (`lme4`/`nlme`) | ◐ | ○ |
| **Nested Models & 1st-Class SuperPlots** | **●** | ◐ (Workaround) | ○ | ○ | ◐ | ○ | ○ | ○ | ● (BenchFig) | ● (Code) | ◐ (Code) | ○ |
| **4PL/5PL, Global Fits & Profile-Likelihood CIs** | **●** | ● | ● | ◐ | ◐ | ○ | ◐ | ◐ | ◐ (4PL only) | ● (`drc`) | ◐ (Custom) | ○ |
| **ROUT / Grubbs w/ Non-Destructive Audit Trail** | **●** | ◐ (No audit log) | ◐ | ○ | ◐ | ○ | ○ | ○ | ○ | ◐ | ◐ | ○ |
| **Survival (KM + Risk Table + Log-Rank) & ROC** | **●** | ● | ◐ | ◐ | ● | ◐ | ○ | ○ | ◐ | ● | ● | ○ |
| **Direct-Manipulation Canvas + Multi-Panel Composer** | **●** | ● | ● | ● | ◐ | ○ | ● | ● | ◐ | ○ | ○ | ◐ |
| **Illustrator/Figma-Clean Editable SVG & PDF 1.4** | **●** | ◐ (Clip/text bugs) | ● | ◐ | ◐ | ◐ | ● | ● | ◐ | ● | ● | ○ |
| **Journal Presets (*Nature*, *Cell*, *Science*, *PNAS*, *eLife*)** | **●** | ○ (Manual) | ◐ | ○ | ○ | ○ | ○ | ○ | ◐ | ◐ (Manual) | ◐ (Manual) | ○ |
| **Methodological Guardrails + Copy Methods Paragraph** | **●** | ○ | ○ | ◐ (Wizard) | ○ | ○ | ○ | ○ | ◐ | ○ | ○ | ○ |
| **1-Click Eject to Reproducible R / Python Code** | **●** | ○ | ○ | ○ | ○ (JSL only) | ◐ (Jamovi R) | ○ | ○ | ○ | ● (Native) | ● (Native) | ○ |
| **Prism `.pzfx` + `.prism` Import & Export** | **●** | ● (v9/v10 split) | ◐ | ○ | ○ | ○ | ○ | ○ | ○ | ◐ (Read-only) | ◐ (Read-only) | ○ |
| **Plate Reader (Gen5/Tecan/SoftMax/qPCR) + FlowCyto** | **●** | ○ | ◐ | ○ | ○ | ○ | ○ | ○ | ◐ (qPCR) | ◐ (Packages) | ◐ (Packages) | ○ |
| **Git-Diffable JSON Format + `sigcurve diff`** | **●** | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ● (Scripts) | ● (Scripts) | ○ |
| **Headless CLI + MCP Server + Live Canvas Bridge** | **●** | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ◐ (CLI only) | ◐ (CLI only) | ○ |
| **Notion ELN Native Export / Publish / Embed** | **●** | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ |
| **Strict Local-First Offline Privacy (Zero Cloud)** | **●** | ◐ (License ping) | ◐ | ● | ◐ | ● | ● | ● | ◐ | ● | ● | ◐ |

*\*JASP offers a hosted RollApp/web preview, not a pure zero-backend client-side WASM/TS web workbench.*

---

## 5. Strategic Scope & SigCurve's Unfair Advantages

To deliver a rock-solid, mathematically unimpeachable **v1.0** without slipping into scope bloat, every feature falls into one of three explicit buckets:

### 5.1 Category A — Must Match GraphPad Prism 100% (Switching Table Stakes)
If a wet-lab biologist opens SigCurve to finish a *Nature* revision tonight, these must work seamlessly with zero friction:
1. **All 8 Prism Experiment Table Archetypes:** `XY` (replicate subcolumns + Mean/SD/N + Mean/SEM/N), `Column`, `Grouped` (2-way with replicates), `Nested`, `Contingency`, `Survival`, `Parts of Whole`, and `Multiple Variables`.
2. **Core Reactive Pipeline:** `Data Table → Transform / Normalize / Baseline / Exclude → Analysis → Graph → Multi-Panel Layout` where editing a single cell or toggling an excluded point live-recomputes statistics, curves, significance brackets, and layout panels with full undo/redo.
3. **Complete Core Biostatistics Engine:** Descriptive stats, normality/lognormality (Shapiro-Wilk, D'Agostino-Pearson, Anderson-Darling, QQ), homoscedasticity (Brown-Forsythe, Bartlett, Levene), ROUT & Grubbs outliers, parametric & nonparametric 1-/2-sample tests, 1-way & 2-way ANOVA (ordinary, Welch/Brown-Forsythe, RM with Geisser-Greenhouse, **REML mixed-effects for missing values**), Kruskal-Wallis, Friedman, Nested t-test & Nested 1-way ANOVA, full post-hoc multiple comparisons (Tukey, Dunnett, Šídák, Holm-Šídák, Bonferroni, BH/BKY FDR, Dunn's), Contingency (Fisher's exact, Chi-square, RR/OR with Baptista-Pike & Woolf CIs), ROC curves (AUC, DeLong/Hanley-McNeil SE, Youden), Survival (Kaplan-Meier, Greenwood/log-log 95% CIs, number-at-risk table, Log-rank & Gehan-Breslow-Wilcoxon, Mantel-Haenszel & log-rank HR), Correlation (Pearson, Spearman, Kendall) & PCA.
4. **Pharmacology & Kinetic Nonlinear Regression:** Robust Levenberg-Marquardt with automatic multi-start initialization, parameter constraints (`=`, `>`, `<`, bounds), shared-parameter global fits, asymmetrical **profile-likelihood 95% CIs**, extra sum-of-squares $F$-test & AICc model comparison, weighted (`1/Y`, `1/Y^2`, `1/SD^2`) & robust (Huber/Lorentzian) fitting across 4PL/5PL dose-response (`logIC50`/`IC50`, Hill slope, biphasic), Michaelis-Menten, allosteric sigmoidal, 1-/2-site saturation & competitive binding, 1-/2-phase exponential decay/association, plateau-followed-by-decay, logistic/Gompertz growth, linear/polynomial/Deming regression, and custom user equations.
5. **Lossless Prism File Migration:** Native read/write of **both** `.pzfx` (Prism 5–9 XML) and `.prism` (Prism 10+ ZIP/JSON/CSV), permanently ending the v9/v10 collaborator compatibility wall.

### 5.2 Category B — Where SigCurve Intentionally Beats GraphPad Prism (Unfair Advantages)
1. **Free Forever (MIT), Zero Lock-In, Native Linux + macOS + Windows + Zero-Install Web:** Shared lab PCs work out of the box; graduating students never lose access to their figures; bioinformaticians get native `.deb`/`.rpm`/`.AppImage` builds.
2. **Differential R & SciPy Verification + In-App "Verify Math" Panel:** Thousands of randomized and adversarial datasets verified automatically against R (`stats`, `car`, `emmeans`, `drc`, `survival`, `nlme`) and Python (`scipy`, `statsmodels`, `lifelines`) to `< 1e-10` (analytic) and `< 1e-6` (iterative), plus an in-app `runScientificSelfTest()` certificate scientists can inspect and cite.
3. **1st-Class SuperPlots & Non-Intrusive Methodological Guardrails:** Contextual badges automatically detect normality/variance violations, suspected pseudoreplication (with 1-click conversion to Nested/SuperPlot), and small-$n$ bar charts hiding raw distributions—paired with non-destructive outlier exclusion audit logs and 1-click **"Copy Methods Paragraph"** (with exact test names, effect sizes, $\alpha$, multiplicity method, and software version).
4. **1-Click "Eject to Reproducible R / Python Code":** Every table, transform, statistical test, curve fit, and styled figure exports as a clean, standalone, runnable R (`ggplot2`+`ggprism`+`drc`/`emmeans`/`survival`) or Python (`matplotlib`+`scipy`/`statsmodels`/`lifelines`) script—turning GUI convenience into journal-ready computational reproducibility.
5. **Illustrator / Figma / Inkscape-Clean Vector Exports + 1-Click Journal Presets:** Semantic `<g>` layers (`axes`, `grid`, `data-points`, `error-bars`, `fit-curves`, `significance-brackets`, `annotations`), real editable text (never forcibly outlined), exact physical mm dimensions, and 1-click presets for *Nature*, *Cell*, *Science*, *PNAS*, and *eLife*.
6. **Wet-Lab Instrument & Suite Ingestion:** Direct auto-detecting parsers for **BioTek Gen5**, **Tecan Magellan/i-control**, **SoftMax Pro**, **QuantStudio qPCR** (including $\Delta\Delta C_t$ fold-change wizard), and seamless handoff from sibling **FlowCyto** `.pzfx` population exports.
7. **Git-Diffable Workspace + Headless CLI + Full MCP Server + Live Canvas Sync:** Deterministic canonical JSON (`.sigcurve.json`), `sigcurve diff` semantic diffs, batch template execution across plates/cohorts, `sigcurve install-agent all` configuring 10+ AI clients in one command, multimodal PNG plot vision blocks for AI inspection, and a localhost WebSocket canvas bridge (`ws://127.0.0.1:47841`).
8. **Native Notion ELN Integration:** 1-click Copy Markdown/LaTeX report, native Rust Notion REST API publisher (CORS-free on desktop, respecting strict offline mode), and frameless `?embed=notion` live interactive embeds.

### 5.3 Category C — Explicitly Deferred Past v1.0 (Anti-Bloat Guardrails)
Keeping v1.0 lean, fast, and mathematically bulletproof means deliberately deferring the following to **v1.1 / v2.0**:
| Deferred Feature | Target Version | Rationale for Deferral |
| :--- | :---: | :--- |
| **3D Surface / Wireframe / Scatter Plots** | v1.2 | Rarely accepted in top-tier biomedical journals; high WebGL/vector-export complexity for low wet-lab ROI compared to 2D/SuperPlot/Heatmap mastery. |
| **3-Way / N-Way Factorial ANOVA & General GLMMs (arbitrary random slopes)** | v1.1 | 1-way, 2-way (including RM + REML mixed-effects), and Nested 1-way cover >95% of wet-lab designs; arbitrary N-way / custom random-slope covariance models require full formula syntax (`y ~ A*B*C + (1+t|id)`) best scoped cleanly in v1.1. |
| **Multivariable Cox Proportional Hazards & Competing Risks** | v1.1 | Kaplan-Meier + Log-rank + Gehan-Breslow-Wilcoxon + Mantel-Haenszel/log-rank HR covers standard Prism survival parity; Cox PH with time-varying covariates belongs in v1.1 clinical pack. |
| **Bayesian Inference (MCMC / Bayes Factors)** | v1.2 | JASP already covers Bayesian social/cognitive workflows; v1.0 prioritizes 100% frequentist + likelihood-profile parity with Prism. |
| **Clustering / Dendrograms / k-Means / Multiple Logistic & Poisson Regression** | v1.1 | Prism Pro additions beyond core wet-lab curve-fitting & ANOVA; cleanly staged for v1.1 once core regression & PCA are battle-tested. |
| **Real-Time Multiplayer Cloud Sync / Accounts** | Never (Core) | Violates local-first zero-telemetry philosophy; team collaboration works cleanly via Git + `.sigcurve.json` + Notion + `.prism`/`.pzfx` interop. |
| **In-App Western Blot Gel Densitometry / Image ROI Quantifier** | v2.0 (or separate sibling app) | ImageJ/Fiji territory; SigCurve imports quantified intensity tables cleanly rather than bloating into an image processor. |
| **Signed/Notarized Apple Developer ID & Windows EV Code Signing** | Post-v1.0 (when certs provisioned) | Release pipeline supports ad-hoc/unsigned installers with clear download instructions first (matching `pStash` & `FlowCyto`), with signing hooks ready to activate via GitHub Secrets. |

---

## 6. Key References & Primary Sources Consulted
- GraphPad Prism 10 Pricing, Standard vs. Pro tier matrix, and `.prism` ZIP/JSON/CSV file format documentation (`graphpad.com`, `curvebook.org`, `MihaKosmac/prism2R`, `Yue-Jiang/pzfx`).
- Motulsky, H. J. & Brown, R. E. (2006). *Detecting outliers when fitting data with nonlinear regression – a new method based on robust nonlinear regression and the false discovery rate.* BMC Bioinformatics 7:123.
- Weissgerber, T. L. et al. (2015). *Beyond Bar and Line Graphs: Time for a New Data Presentation Paradigm.* PLOS Biology 13(4):e1002128.
- Lord, S. J., Velle, K. B., Mullins, R. D., & Fritz-Laylin, L. K. (2020). *SuperPlots: Communicating reproducibility and variability in cell biology.* Journal of Cell Biology 219(6):e202001064.
- Publisher Author Figure Guidelines: *Nature* Portfolio, *Cell Press*, *Science* (AAAS), *PNAS*, and *eLife*.
- Instrument export format references: Agilent/BioTek Gen5 matrix/table exports, Molecular Devices SoftMax Pro `##BLOCKS=` format, Tecan Magellan `.xlsx`/`.csv`, and Thermo Fisher QuantStudio stacked `[Results]`/`[Amplification Data]` formats.
- Community sentiment surveys across `r/labrats`, `r/biology`, `r/bioinformatics`, `r/AskStatistics`, and open-source benchmark projects (`LabPlot`, `JASP`, `Jamovi`, `ggprism`, `BenchFig`, `AssayPlot`, `BioCurve Analyzer`, `SuperPlotsOfData`, `PlotTwist`).
