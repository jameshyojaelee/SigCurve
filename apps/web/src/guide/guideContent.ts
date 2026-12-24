export type GuideChapterId =
  | 'quickstart'
  | 'import-instruments'
  | 'biostatistics'
  | 'figures-composer'
  | 'ai-setup'
  | 'code-eln'
  | 'privacy-verification'
  | 'cheatsheet';

export type GuideBlock =
  | { type: 'p'; text: string }
  | { type: 'bullets'; items: ReadonlyArray<{ lead?: string; text: string }> }
  | {
      type: 'steps';
      items: ReadonlyArray<{ title: string; body: string; code?: string }>;
    }
  | {
      type: 'callout';
      tone: 'tip' | 'info' | 'warn';
      title: string;
      text: string;
    }
  | {
      type: 'table';
      headers: ReadonlyArray<string>;
      rows: ReadonlyArray<ReadonlyArray<string>>;
    }
  | {
      type: 'code';
      label: string;
      code: string;
    }
  | {
      type: 'cards';
      items: ReadonlyArray<{ badge: string; title: string; detail: string }>;
    }
  | {
      type: 'figure';
      src: string;
      alt: string;
      caption: string;
    };

export interface GuideSection {
  id: string;
  title: string;
  blocks: ReadonlyArray<GuideBlock>;
}

export interface GuideChapter {
  id: GuideChapterId;
  number: string;
  shortTitle: string;
  title: string;
  eyebrow: string;
  summary: string;
  readMinutes: number;
  keywords: ReadonlyArray<string>;
  sections: ReadonlyArray<GuideSection>;
}

export const GUIDE_CHAPTERS: ReadonlyArray<GuideChapter> = [
  {
    id: 'quickstart',
    number: '01',
    shortTitle: '5-Minute Quickstart',
    title: '5-Minute Quickstart',
    eyebrow: 'Getting Started',
    summary:
      'Go from raw lab measurements to a journal-formatted, statistically audited figure with runnable R/Python code in under five minutes—no account or installation required.',
    readMinutes: 3,
    keywords: [
      'start',
      'install',
      'mac',
      'windows',
      'linux',
      'browser',
      'desktop',
      'workspace',
      'sample',
      'split view',
      'drag and drop',
    ],
    sections: [
      {
        id: 'quickstart-choose',
        title: 'Browser vs. Desktop App',
        blocks: [
          {
            type: 'p',
            text: 'SigCurve runs the exact same statistical engine and graphing studio in both your browser and the native Desktop app. Every computation stays on your machine—nothing is uploaded to a remote server.',
          },
          {
            type: 'table',
            headers: ['Mode', 'Best For', 'Key Capabilities'],
            rows: [
              [
                'Web Studio (Zero Install)',
                'Instant demos, shared computers, quick plots',
                'Full 49-algorithm engine, 11 instrument parsers, SVG/PDF/PNG export, R/Python code studio, Claude.ai/ChatGPT/Gemini copy-paste AI',
              ],
              [
                'Desktop App (macOS / Windows / Linux)',
                'Daily lab work, pharma/GxP, live AI sync',
                'Everything in Web + Strict Offline Mode by default, native Save-As & vault folders, 1-click MCP setup (11 AI apps), in-app Local CLI / Cloud BYOK, direct Notion API publish, FlowCyto handoff',
              ],
            ],
          },
          {
            type: 'callout',
            tone: 'tip',
            title: 'macOS Sequoia+ first launch',
            text: 'Because SigCurve is MIT open-source and community-distributed, macOS may prompt on first launch. Open System Settings → Privacy & Security → Open Anyway once, or run `xattr -cr /Applications/SigCurve.app` in Terminal.',
          },
        ],
      },
      {
        id: 'quickstart-first-figure',
        title: 'Your First Figure in 4 Steps',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Load data or drop a file anywhere on the window',
                body: 'Pick one of the 15 built-in biomedical sample workspaces from the top-left switcher (try "Kinase Inhibitor IC50" or "Cell Migration SuperPlot"), or drag a CSV, Excel (.xlsx), GraphPad Prism (.pzfx/.prism), or lab instrument file directly onto the canvas.',
              },
              {
                title: 'Open Live Split View (⌘\\) to edit data beside your plot',
                body: 'Press ⌘\\ (or click Split in the top toolbar) to place your Data Table on the left and live Publication Graph on the right. Every edit, paste, or outlier exclusion recalculates statistics and morphs the curve in real time.',
              },
              {
                title: 'Run Auto-Analyze & check Reviewer #2 (⇧⌘A)',
                body: 'Click Assistant in the top toolbar to run deterministic Auto-Analyze and inspect your Reviewer #2 Integrity Score (Grade A–F). Click Fix on any flagged issue—like small-n bar-chart guardrails or label collisions—with full ⌘Z Undo.',
              },
              {
                title: 'Style for your target journal and export',
                body: 'Select Nature 1-col (89 mm), Nature 2-col (183 mm), Cell, or Science in the Inspector, switch to a colorblind-safe Okabe-Ito palette, and export Vector PDF 1.4, SVG, 600 DPI PNG/TIFF, or a complete R/Python reproducibility .zip bundle.',
              },
            ],
          },
        ],
      },
      {
        id: 'quickstart-workspace',
        title: 'How a SigCurve Workspace Is Organized',
        blocks: [
          {
            type: 'p',
            text: 'If you have used GraphPad Prism, the left Navigator will feel immediately familiar. Every object is connected by a live reactive dependency graph (DAG), so editing a single cell flows automatically from Data → Transforms → Analyses → Graphs → Multi-Panel Layouts.',
          },
          {
            type: 'cards',
            items: [
              {
                badge: '⌘1',
                title: 'Data Tables',
                detail: 'XY, Column, Grouped, Nested (SuperPlot), Survival, Contingency, and Parts-of-Whole tables with non-destructive outlier exclusions (×) and audit reasons.',
              },
              {
                badge: '⌘2',
                title: 'Analyses',
                detail: 'Linked statistical results tables, curve-fit parameters, profile-likelihood 95% CIs, model comparisons (F-test / AICc), and clean-room method provenance pills.',
              },
              {
                badge: '⌘3',
                title: 'Graphs',
                detail: 'Physical millimeter paper sheets with draggable significance brackets, legends, callouts, reference lines, and 1-click Style Copy.',
              },
              {
                badge: '⌘5',
                title: 'Multi-Panel Layouts',
                detail: 'Combine multiple linked graphs onto exact journal artboards with automatic panel badges (a, b, c) and live color-vision-deficiency (CVD) simulation.',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'import-instruments',
    number: '02',
    shortTitle: 'Importing Data & Instruments',
    title: 'Importing Lab Data, Instruments & Prism Files',
    eyebrow: 'Data & Interop',
    summary:
      'Drop raw exports from 11 common wet-lab instruments, migrate existing GraphPad Prism projects, or auto-pivot tidy R/pandas tables without reformatting in Excel.',
    readMinutes: 4,
    keywords: [
      'import',
      'csv',
      'excel',
      'xlsx',
      'prism',
      'pzfx',
      'tapestation',
      'qubit',
      'nanodrop',
      'qpcr',
      'biorad',
      'quantstudio',
      'seahorse',
      'incucyte',
      'bmg',
      'biotek',
      'softmax',
      'tecan',
      'plate reader',
      'tidy',
    ],
    sections: [
      {
        id: 'instruments-11',
        title: '11 Bench Instruments (Drop-to-Plot)',
        blocks: [
          {
            type: 'p',
            text: 'Drag a raw instrument export directly onto the SigCurve window (or open Import). SigCurve fingerprints the file format locally, cleans header metadata, chooses the appropriate table layout, and builds an initial publication plot automatically.',
          },
          {
            type: 'table',
            headers: ['Category', 'Supported Instruments', 'Formats & Auto-Workflow'],
            rows: [
              [
                'Nucleic Acid QC',
                'Agilent TapeStation, Thermo Qubit, Thermo NanoDrop',
                'CSV, TSV, TapeStation electropherogram traces & XML; auto-plots RINe / concentration QC with reference thresholds and flags out-of-range wells',
              ],
              [
                'qPCR',
                'Bio-Rad CFX, Applied Biosystems QuantStudio / LightCycler',
                'CSV, XLSX, TXT; built-in ΔΔCt wizard lets you select Reference Gene, Calibrator group, amplification efficiency, and Fold-Change vs. ΔΔCt output',
              ],
              [
                'Live-Cell & Metabolism',
                'Agilent Seahorse XF, Sartorius Incucyte',
                'XLSX, CSV, TXT; Seahorse OCR/ECAR Mito Stress kinetic traces with Oligomycin/FCCP/Rot-AA injection markers; Incucyte time-course curves',
              ],
              [
                'Microplate Readers',
                'BMG LABTECH, BioTek Gen5, SoftMax Pro, Tecan Magellan',
                'CSV, XLSX, TXT, XML; parses 96-/384-well plate matrices and dose-response serial dilutions directly into XY or Grouped tables',
              ],
            ],
          },
        ],
      },
      {
        id: 'import-prism',
        title: 'Migrating GraphPad Prism (.pzfx & .prism)',
        blocks: [
          {
            type: 'p',
            text: 'SigCurve natively reads and writes both legacy Prism XML (.pzfx, Prism 5–9) and modern Prism 10+ archive (.prism) data tables, preserving subcolumn replicate structure, excluded points, and group names.',
          },
          {
            type: 'bullets',
            items: [
              {
                lead: 'Import directly:',
                text: 'Drop a .pzfx or .prism file onto SigCurve or use File → Import. Summary CV/CVN columns are kept cleanly separated from replicate statistics.',
              },
              {
                lead: 'Round-trip export & CLI convert:',
                text: 'Export back to .pzfx or .prism for collaborators who still use Prism, or batch-convert via CLI (`sigcurve convert study_v10.prism legacy_v9.pzfx`).',
              },
              {
                lead: 'Clean-room scope note:',
                text: 'SigCurve imports data tables and structure natively, then recomputes all statistics and curves using SigCurve’s own open-source engine so every number is auditable and reproducible.',
              },
            ],
          },
        ],
      },
      {
        id: 'import-tidy',
        title: 'CSV, Excel, Tidy R/pandas Tables & Non-Destructive Exclusions',
        blocks: [
          {
            type: 'bullets',
            items: [
              {
                lead: 'Tidy long-format auto-pivot:',
                text: 'Importing a long-format CSV (e.g., columns `Donor`, `Treatment`, `Speed`) automatically offers a nested/grouped pivot so you can build a SuperPlot in one click.',
              },
              {
                lead: 'Non-destructive exclusions (×):',
                text: 'Never delete a bad well. Right-click any cell in the DataGrid to exclude it with a documented reason (e.g., "pipetting bubble"). Excluded points remain visible as hollow × markers (optional) and are permanently logged in the Audit Trail.',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'biostatistics',
    number: '03',
    shortTitle: 'Biostatistics & Curve Fitting',
    title: 'Biostatistics, Curve Fitting & Reviewer #2 Guide',
    eyebrow: 'Statistical Reference',
    summary:
      'Choose the right test for your experimental design, fit rigorous IC50/EC50 curves with profile-likelihood confidence intervals, and catch peer-review pitfalls before submission.',
    readMinutes: 5,
    keywords: [
      'statistics',
      't-test',
      'welch',
      'anova',
      'tukey',
      'dunnett',
      'reml',
      'mixed effects',
      'superplot',
      'nested',
      'ic50',
      'ec50',
      '4pl',
      '5pl',
      'hill slope',
      'profile likelihood',
      'kaplan meier',
      'survival',
      'roc',
      'fisher',
      'reviewer 2',
      'rout',
      'outliers',
    ],
    sections: [
      {
        id: 'stats-choosing',
        title: 'Quick Decision Table: Which Test Should I Use?',
        blocks: [
          {
            type: 'p',
            text: 'Not sure which test fits your table? Click Auto-Analyze inside the Science Assistant (⇧⌘A) to run deterministic structure, normality, variance, and outlier checks automatically—or use this cheat sheet.',
          },
          {
            type: 'table',
            headers: ['Experimental Design', 'Parametric Default', 'Non-Parametric / Robust Alternative'],
            rows: [
              [
                '2 independent groups',
                'Welch’s t-test (safer when variances differ) or Student’s t-test',
                'Mann-Whitney U test (exact for small n, tied continuity-corrected)',
              ],
              [
                '2 paired / before-after groups',
                'Paired t-test (additive) or Ratio Paired t-test (fold-change)',
                'Wilcoxon signed-rank test (Pratt or Classic handling of zeros)',
              ],
              [
                '3+ independent groups',
                '1-Way ANOVA + Tukey HSD (all pairs) or Dunnett (vs. control)',
                'Welch / Brown-Forsythe ANOVA, or Kruskal-Wallis + Dunn’s test',
              ],
              [
                '2 factors or repeated measures',
                '2-Way ANOVA (Type III SS) or REML Mixed-Effects (handles missing cells)',
                'Friedman test (1-way non-parametric repeated measures)',
              ],
              [
                'Technical replicates inside biological donors',
                'Nested 1-Way ANOVA or Nested t-test + SuperPlot visualization',
                'Never pool technical replicates as independent n (causes pseudoreplication)',
              ],
              [
                'Dose-response / ELISA / Kinetics',
                '4PL / 5PL nonlinear regression with profile-likelihood 95% CIs, Michaelis-Menten, PK 1-/2-phase decay',
                'Compare nested models with Extra Sum-of-Squares F-test & ΔAICc',
              ],
              [
                'Time-to-event / Diagnostic / Counts',
                'Kaplan-Meier + Log-rank / Mantel-Haenszel HR · ROC + DeLong SE',
                'Fisher’s exact + Baptista-Pike 95% OR CI · Chi-square · McNemar',
              ],
            ],
          },
        ],
      },
      {
        id: 'stats-nlreg',
        title: 'Dose-Response (4PL / 5PL) & Profile-Likelihood CIs',
        blocks: [
          {
            type: 'p',
            text: 'Standard Wald (symmetric) confidence intervals frequently break down on steep Hill slopes or partial dose-response curves. SigCurve computes asymmetrical profile-likelihood 95% CIs by default—matching modern pharmacology and Prism standards.',
          },
          {
            type: 'bullets',
            items: [
              {
                lead: '4PL vs. 5PL:',
                text: 'Use 4PL for symmetric sigmoidal IC50/EC50 assays. Switch to 5PL (asymmetry parameter S) for ELISAs or binding assays whose upper and lower bends are visibly asymmetric.',
              },
              {
                lead: 'Unbounded asymptotes:',
                text: 'If your highest or lowest doses do not plateau, constrain Top or Bottom to biologically known baselines (e.g., 100% vehicle / 0% lysis) or collect wider concentration ranges—SigCurve warns automatically when parameters are poorly bounded.',
              },
              {
                lead: 'Comparing two compounds:',
                text: 'Use Compare Fits in the Analysis view to run an Extra Sum-of-Squares F-test and ΔAICc checking whether two dose-response curves share a single LogIC50 or require separate curves.',
              },
              {
                lead: 'Interpolation:',
                text: 'Toggle Standard Curve Interpolation directly inside any 4PL/5PL/linear fit card to back-calculate unknown concentrations from raw OD/RFU values.',
              },
            ],
          },
        ],
      },
      {
        id: 'stats-reviewer2',
        title: 'Understanding Reviewer #2 Integrity Checks',
        blocks: [
          {
            type: 'p',
            text: 'SigCurve’s built-in Reviewer #2 audits your entire workspace locally and assigns an Integrity Score (0–100, Grade A–F). Every warning cites the statistical principle and offers a safe 1-click Fix where appropriate.',
          },
          {
            type: 'cards',
            items: [
              {
                badge: 'Critical',
                title: 'Pseudoreplication Guard',
                detail: 'Flags when subcolumn technical replicates are analyzed as independent biological samples and guides you to Nested ANOVA + SuperPlots.',
              },
              {
                badge: 'Warning',
                title: 'Weissgerber Small-n Bar Check',
                detail: 'Flags bar-only charts hiding small sample distributions (n < 15) and switches to Points + SD/IQR in one click.',
              },
              {
                badge: 'Warning',
                title: 'Assumption Mismatch',
                detail: 'Checks Shapiro-Wilk normality and variance homogeneity so you catch skewed groups or unequal variances before choosing Student’s t-test.',
              },
              {
                badge: 'Info',
                title: 'Figure Print & Collision Critique',
                detail: 'Inspects rendered SVG geometry for overlapping axis ticks, colliding significance brackets, or clipped legend labels.',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'figures-composer',
    number: '04',
    shortTitle: 'Publication Figures & Composer',
    title: 'Publication Figures, Style Copy & Multi-Panel Composer',
    eyebrow: 'Visual Design',
    summary:
      'Design figures at exact journal millimeter dimensions, copy styling across dozens of graphs in one click, verify colorblind accessibility, and export crisp vectors.',
    readMinutes: 4,
    keywords: [
      'figure',
      'plot',
      'graph',
      'nature',
      'cell',
      'science',
      'composer',
      'multi-panel',
      'style copy',
      'okabe ito',
      'colorblind',
      'cvd',
      'svg',
      'pdf',
      'eps',
      'png',
      'tiff',
      'dpi',
      'superplot',
    ],
    sections: [
      {
        id: 'figures-presets',
        title: 'Exact Physical Millimeter Sizing & Palettes',
        blocks: [
          {
            type: 'p',
            text: 'Every graph sits on a true physical millimeter paper sheet—so 7 pt Helvetica/Arial axis labels look the exact size they will appear in print, eliminating the classic Illustrator shrinkage problem.',
          },
          {
            type: 'table',
            headers: ['Journal Preset', 'Width', 'Best Use'],
            rows: [
              ['Nature 1-col / 2-col', '89 mm / 183 mm', 'Nature, Nature Methods, Nature Biotechnology, Nature Medicine'],
              ['Cell 1-col / 2-col', '85 mm / 174 mm', 'Cell, Immunity, Molecular Cell, Cell Metabolism'],
              ['Science 1-col / 2-col / 3-col', '55 mm / 120 mm / 184 mm', 'Science, Science Translational Medicine, Science Advances'],
            ],
          },
          {
            type: 'bullets',
            items: [
              {
                lead: 'Colorblind-safe palettes:',
                text: 'Okabe-Ito (default), Nature NPG, Science AAAS, Lancet, Viridis, and Prism Classic. Click any palette swatch in the Inspector for instant live preview.',
              },
              {
                lead: 'Direct canvas editing:',
                text: 'Drag significance brackets or legends directly on the paper sheet, double-click titles or axes to edit in place, and add custom callouts, notes, or dashed reference lines (e.g., RINe 7.0 QC threshold).',
              },
            ],
          },
        ],
      },
      {
        id: 'figures-style-copy',
        title: 'Style Copy & Family Templates',
        blocks: [
          {
            type: 'p',
            text: 'Finished perfecting one panel for a manuscript? Use Style Copy in the Inspector or plot toolbar to copy typography, palette, marker sizes, error-bar rules, and journal width—then click Apply Here or Apply All to unify every graph in the workspace at once.',
          },
          {
            type: 'callout',
            tone: 'tip',
            title: 'Clone a complete Table + Analysis + Graph family',
            text: 'Click the clone icon beside any table in the left Navigator to duplicate the entire linked Table → Analysis → Graph pipeline for your next drug compound or cohort without redoing a single setting.',
          },
        ],
      },
      {
        id: 'figures-composer-view',
        title: 'Multi-Panel Composer & Live CVD Preview',
        blocks: [
          {
            type: 'p',
            text: 'Switch to Compose (⌘5) to arrange multiple live-linked graphs onto a single publication artboard (1×2, 2×1, 2×2, or custom millimeter grids) with automatic panel letters (a, b, c). Use the bottom CVD bar to simulate Deuteranopia, Protanopia, and Tritanopia non-destructively before exporting.',
          },
          {
            type: 'figure',
            src: '../guide/composer-dark.png',
            alt: 'SigCurve Multi-Panel Composer showing a two-column 183 mm Nature figure with dose-response IC50 and SuperPlot panels',
            caption: 'Multi-Panel Composer in Dark Graphite mode (with the white physical paper sheet invariant) assembling a 183 mm Nature 2-column figure with live CVD preview.',
          },
          {
            type: 'bullets',
            items: [
              {
                lead: 'Export formats:',
                text: 'SVG (Illustrator / Inkscape editable), Vector PDF 1.4, EPS, 300/600 DPI PNG, and 600 DPI TIFF.',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'ai-setup',
    number: '05',
    shortTitle: 'Connecting Your AI',
    title: 'Connecting Claude, ChatGPT, Gemini or Local Ollama',
    eyebrow: 'AI Integration (Zero API Keys)',
    summary:
      'Use the AI subscription you already pay for—no extra SigCurve billing or API keys required. Pick the workflow that matches how you like to work.',
    readMinutes: 5,
    keywords: [
      'ai',
      'claude',
      'chatgpt',
      'gemini',
      'codex',
      'cursor',
      'mcp',
      'ollama',
      'byok',
      'local cli',
      'fable',
      'opus',
      'sonnet',
      'effort',
      'model',
      'strict offline',
      'subscription',
    ],
    sections: [
      {
        id: 'ai-compare',
        title: 'Choose Your AI Workflow',
        blocks: [
          {
            type: 'table',
            headers: ['Workflow', 'Works On', 'Best For', 'Model & Effort Control'],
            rows: [
              [
                '1. Web Chat Copy/Paste (Claude.ai, ChatGPT, Gemini)',
                'Browser & Desktop',
                'Fastest zero-install setup with any web subscription',
                'Chosen directly inside Claude.ai / ChatGPT / Gemini',
              ],
              [
                '2. Live App Sync via MCP (37 Tools + PNG Vision)',
                'Desktop + Claude Desktop / Cursor / Claude Code / Codex',
                'Hands-free live editing on your open canvas with visual PNG inspection',
                'Chosen inside your MCP client app',
              ],
              [
                '3. In-App Local CLI (Claude / Codex / Gemini CLI)',
                'Desktop',
                'Prompting right inside SigCurve using your existing CLI login',
                'Built-in Model (pinned Claude 5.5 / 5 / Fable / 5.6 / 4 series, GPT-6 / GPT-5, Gemini 4 / 3, or custom ID) & Effort (Low–Max) selectors',
              ],
              [
                '4. Local Ollama (127.0.0.1:11434)',
                'Desktop & Browser',
                '100% air-gapped / Strict Offline Mode local models',
                'Any local Ollama model (e.g., llama3.2, qwen2.5-coder)',
              ],
              [
                '5. Cloud BYOK (Anthropic / OpenAI / Gemini API)',
                'Desktop',
                'Direct API power users (memory-only key, never written to disk)',
                'Built-in Model presets + custom ID & adaptive thinking / reasoning effort selector',
              ],
            ],
          },
        ],
      },
      {
        id: 'ai-web-chat',
        title: 'Path 1: Web Chat Subscription (Zero Install)',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Open Assistant (⇧⌘A) → Use My AI',
                body: 'Choose Claude.ai, ChatGPT, or Gemini, type an optional goal (e.g., "audit outliers and style for Nature 1-col Okabe-Ito"), and click Copy Context.',
              },
              {
                title: 'Paste into your browser AI chat',
                body: 'Click Open ↗ (or switch to claude.ai, chatgpt.com, or gemini.google.com) and paste. SigCurve’s Context Pack includes your compact data summary, stats, Reviewer #2 findings, and structured patch instructions.',
              },
              {
                title: 'Paste the AI’s reply back into SigCurve and click Apply',
                body: 'Copy the AI’s full reply into the Apply AI Reply box and click Apply AI Reply Patch. SigCurve validates every operation against a strict allow-list and applies it live with ⌘Z Undo.',
              },
            ],
          },
        ],
      },
      {
        id: 'ai-mcp-live',
        title: 'Path 2: 1-Click Live MCP Sync (Claude Desktop, Cursor, Claude Code, Codex)',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Open Tools ▾ → Agent Hub in SigCurve Desktop',
                body: 'On the 1-Click Setup tab, click your AI app (e.g., Claude Desktop, Cursor, Claude Code, Codex CLI) or click Install All 11. SigCurve safely merges the MCP entry and saves a timestamped .bak backup.',
              },
              {
                title: 'Quit & reopen your AI app (important!)',
                body: 'Claude Desktop, Cursor, and other MCP apps only load newly registered MCP servers on restart. Fully quit and reopen the AI app so SigCurve’s 37 tools appear.',
              },
              {
                title: 'Keep SigCurve open and paste a starter prompt',
                body: 'Copy any starter prompt from Agent Hub into Claude Desktop or Cursor. Every curve fit, styling update, and PNG vision check streams onto your open SigCurve canvas live over localhost (:47841), with full ⌘Z Undo.',
              },
            ],
          },
          {
            type: 'code',
            label: 'Terminal alternative (configure all 11 AI clients in one line)',
            code: 'sigcurve install-agent all --dry-run && sigcurve install-agent all',
          },
          {
            type: 'callout',
            tone: 'info',
            title: 'Note on ChatGPT Desktop',
            text: 'ChatGPT Desktop does not currently load local stdio MCP configs automatically. Use the Your AI Chat (Zero Setup) tab for ChatGPT web, or connect Codex CLI for full live 37-tool MCP sync.',
          },
        ],
      },
      {
        id: 'ai-in-app',
        title: 'Path 3: Chat Directly Inside SigCurve (Local CLI, Ollama & BYOK)',
        blocks: [
          {
            type: 'p',
            text: 'Want to stay inside SigCurve without switching windows? Open Assistant (⇧⌘A) → Use My AI and expand Chat Inside SigCurve at the bottom of the drawer.',
          },
          {
            type: 'bullets',
            items: [
              {
                lead: 'Strict Offline Mode unlock (1 click):',
                text: 'SigCurve Desktop starts in Strict Offline Mode for lab data privacy. In Local CLI or Cloud BYOK mode, simply click Allow CLI or Allow API right inside the panel to enable outbound calls—and re-check Strict Offline anytime.',
              },
              {
                lead: 'Model & Effort controls (v0.3.0+):',
                text: 'In Local CLI, pick Claude (pinned 5.5 / 5.2 / 5.6 / 4.6 series, rolling aliases, or custom ID) + Effort (Low → Max), Codex (GPT-6 / GPT-5 + Minimal → Max), or Gemini CLI (Gemini 4 / 3 / 2.5 model picker). In Cloud BYOK, pick provider presets or a custom model ID plus adaptive thinking / reasoning effort.',
              },
              {
                lead: '100% offline with Local Ollama:',
                text: 'Start Ollama locally (`ollama serve` and `ollama pull llama3.2`). Local Ollama communicates only with 127.0.0.1:11434 and works even while Strict Offline Mode is enabled.',
              },
            ],
          },
          {
            type: 'callout',
            tone: 'tip',
            title: 'Top command bar vs. full AI questions',
            text: 'The top bar of the Science Assistant runs instant built-in offline shortcuts (like "fit 4PL" or "switch to SuperPlot"). If you type an open-ended question, click Ask My AI → right next to it to send that prompt straight to Use My AI.',
          },
        ],
      },
    ],
  },
  {
    id: 'code-eln',
    number: '06',
    shortTitle: 'R/Python Code & ELNs',
    title: 'Reproducible R/Python Code, ELNs & Suite Handoff',
    eyebrow: 'Reproducibility & Notebooks',
    summary:
      'Never get locked into a proprietary binary format. Export clean runnable R and Python scripts, self-contained .zip reproduction bundles, and ready-to-publish ELN entries.',
    readMinutes: 3,
    keywords: [
      'r',
      'python',
      'code',
      'ggplot2',
      'scipy',
      'statsmodels',
      'zip',
      'bundle',
      'methods',
      'latex',
      'bibtex',
      'eln',
      'notion',
      'obsidian',
      'benchling',
      'elabftw',
      'quarto',
      'jupyter',
      'overleaf',
      'flowcyto',
      'cli',
    ],
    sections: [
      {
        id: 'code-studio',
        title: 'Live 4-Tab Code Studio & Reproducible .zip Bundles',
        blocks: [
          {
            type: 'p',
            text: 'Open Tools ▾ → Code Studio (or press ⌘K → "Code") to inspect syntax-highlighted code matching your exact table, exclusions, statistical test, and figure layout.',
          },
          {
            type: 'cards',
            items: [
              {
                badge: 'R',
                title: 'Runnable R Script',
                detail: 'Generates tidy ggplot2 / drc / lme4 / survival / emmeans scripts with full method-provenance headers.',
              },
              {
                badge: 'Python',
                title: 'Runnable Python Script',
                detail: 'Generates clean NumPy / SciPy / statsmodels / lifelines / matplotlib scripts verified against SigCurve’s core.',
              },
              {
                badge: 'CLI',
                title: 'Headless Batch Commands',
                detail: 'Copy exact `sigcurve auto`, `sigcurve fit`, `sigcurve plot`, and `sigcurve eject` commands for HPC or CI pipelines.',
              },
              {
                badge: '.zip',
                title: 'Self-Verifying Repro Bundle',
                detail:
                  'Downloads one archive with data.csv, analysis.R, analysis.py, results.json, verify_repro.py, requirements.txt, SHA256SUMS.txt, figure.svg, methods.txt, run_batch.sh, README_REPRODUCE.md, and workspace.sigcurve.json.',
              },
            ],
          },
          {
            type: 'code',
            label: 'One-command reproducibility verification & CLI batch pipeline',
            code: `# Unzip a SigCurve Repro Bundle and verify checksums + numerical parity in one command:
shasum -a 256 -c SHA256SUMS.txt
python3 verify_repro.py          # SHA-256 manifest + Python parity (add --with-r for R parity)

# Lock & verify study snapshots directly from the CLI:
sigcurve lock ic50.sigcurve.json --note "Nature submission v1"
sigcurve verify ic50.sigcurve.json
sigcurve audit ic50.sigcurve.json --min-score 80 --require-lock`,
          },
        ],
      },
      {
        id: 'verify-lock-disclose',
        title: 'Verify, Lock & Disclose (Reproducibility Toolkit)',
        blocks: [
          {
            type: 'bullets',
            items: [
              {
                lead: 'One-command bundle verification (`verify_repro.py`):',
                text: 'Checks every file against `SHA256SUMS.txt` (rejecting missing, modified, or unlisted files), verifies `data.csv` matches `results.json`, and re-runs `analysis.py` (plus optional `--with-r` for `analysis.R`) to verify numerical parity against SigCurve’s computed statistics.',
              },
              {
                lead: 'Study Snapshot Lock (Audit Trail modal & `sigcurve lock` / `sigcurve verify <file>`):',
                text: 'Records unsigned SHA-256 digests of your scientific table data, active exclusions, transforms, analysis specifications, provenance prefix, and computed results—plus numeric summaries so studies locked on Chrome/Node verify cleanly on macOS Desktop (JavaScriptCore) even across tiny transcendental rounding differences.',
              },
              {
                lead: 'Embedded SVG & PDF provenance metadata:',
                text: 'Exported SVGs carry `<metadata id="sigcurve-provenance">` and PDFs carry a PDF 1.4 `/Info` dictionary linking each figure back to its engine version, canonical table digest, results digest, lock status, and AI activity summary.',
              },
              {
                lead: 'Honest scope & limits:',
                text: 'Snapshot locks and workspace activity logs are unsigned integrity checksums—not 21 CFR Part 11 electronic signatures—and cannot detect pasted AI-generated inputs or edits made outside SigCurve. For tamper-evident publishing, deposit the exported `.zip` and anchor its SHA-256 hash in Zenodo, OSF, or your institutional ELN.',
              },
            ],
          },
        ],
      },
      {
        id: 'eln-hub',
        title: 'Multi-ELN Hub & Auto-Drafted Methods',
        blocks: [
          {
            type: 'bullets',
            items: [
              {
                lead: 'Methods & Citations (Tools ▾ → Methods):',
                text: 'Generates publication-ready statistical Methods paragraphs with exact test names, post-hoc corrections, outlier rules, and citations in Plain Text, Markdown, or LaTeX + BibTeX.',
              },
              {
                lead: 'Notion (⇧⌘E):',
                text: 'Copy clean Markdown, generate a self-contained interactive `/embed` URL (hover readout + Methods, zero server), or publish directly to a Notion Database Row from Desktop.',
              },
              {
                lead: '5 more lab notebook platforms:',
                text: 'Export tailored bundles for Obsidian (wikilinks + callouts), Benchling, eLabFTW (RO-Crate `.eln` ZIP), Quarto (`.qmd`) / Jupyter (`.ipynb`), and Overleaf LaTeX.',
              },
              {
                lead: 'FlowCyto → SigCurve 1-click live handoff:',
                text: 'Using FlowCyto from Open Science Infra? Send gated population stats straight into an open SigCurve Desktop session in one click over authenticated localhost handoff.',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'privacy-verification',
    number: '07',
    shortTitle: 'Privacy, Offline & Verification',
    title: 'Privacy, Strict Offline Mode & Math Verification (GxP)',
    eyebrow: 'Trust & Compliance',
    summary:
      'Built for unpublished manuscripts, clinical cohorts, and regulated pharma labs: local-first execution, zero telemetry, and cryptographically hashed numerical verification.',
    readMinutes: 3,
    keywords: [
      'privacy',
      'offline',
      'strict offline',
      'security',
      'gxp',
      'fda',
      'pharma',
      'verify',
      'certificate',
      'sha256',
      'oracle',
      'nist',
      'r',
      'scipy',
      'updates',
    ],
    sections: [
      {
        id: 'privacy-offline',
        title: 'Local-First Guarantee & Strict Offline Mode',
        blocks: [
          {
            type: 'bullets',
            items: [
              {
                lead: 'Zero accounts, zero telemetry:',
                text: 'SigCurve never phones home with study data, filenames, or usage analytics. Every statistical engine and font is bundled locally.',
              },
              {
                lead: 'Strict Offline Mode (ON by default on Desktop):',
                text: 'Hard-blocks all outbound network traffic—including GitHub release checks, Notion API publishes, Cloud BYOK APIs, and cloud-backed Local CLIs—while still allowing localhost Loopback Ollama (127.0.0.1:11434) and local MCP sync (:47841).',
              },
              {
                lead: 'Memory-only secrets:',
                text: 'Any Cloud BYOK API key or Notion integration token you enter lives strictly in RAM for the current session and is never written to localStorage or disk.',
              },
              {
                lead: 'Opt-in update checks:',
                text: 'Open Help (?) → App Updates to check GitHub Releases manually or opt into startup checks once Strict Offline Mode is unchecked.',
              },
            ],
          },
        ],
      },
      {
        id: 'verify-math',
        title: 'Algorithm Provenance & SHA-256 Validation Certificate',
        blocks: [
          {
            type: 'p',
            text: 'Click Tools ▾ → Verify Math (or click the provenance pill on any Analysis table) to inspect exact equations, literature citations, and R/Python numerical parity tolerances across all 49 algorithms—and run the built-in self-test suite right inside the app.',
          },
          {
            type: 'code',
            label: 'Generate a SHA-256 validation certificate from the CLI',
            code: 'sigcurve verify --parity --certificate sigcurve-gxp-cert.json --json',
          },
          {
            type: 'callout',
            tone: 'info',
            title: 'Verification scope',
            text: 'SigCurve’s development oracle validates 37,734 checks across R 4.4, Python (SciPy / statsmodels / lifelines), and NIST StRD benchmarks. The exported JSON certificate records your exact local version, environment, check results, and SHA-256 digest for lab QA folders.',
          },
        ],
      },
    ],
  },
  {
    id: 'cheatsheet',
    number: '08',
    shortTitle: 'Shortcuts & Cheat Sheet',
    title: 'Keyboard Shortcuts & Printable Lab Cheat Sheet',
    eyebrow: 'Quick Reference',
    summary:
      'Keep this page open—or click Print / Save PDF in the top bar to save a crisp printable SigCurve handbook and shortcut sheet for your bench.',
    readMinutes: 2,
    keywords: [
      'shortcuts',
      'keyboard',
      'hotkeys',
      'cheat sheet',
      'pdf',
      'print',
      'cmd',
      'undo',
      'command palette',
    ],
    sections: [
      {
        id: 'shortcuts-table',
        title: 'Essential Keyboard Shortcuts',
        blocks: [
          {
            type: 'table',
            headers: ['Action', 'macOS', 'Windows / Linux'],
            rows: [
              ['Command Palette (search every action)', '⌘K', 'Ctrl+K'],
              ['Open / close Science Assistant & Reviewer #2', '⇧⌘A', 'Ctrl+Shift+A'],
              ['Toggle Live Split View (Data + Plot)', '⌘\\', 'Ctrl+\\'],
              ['Switch to Data / Analyze / Plot / Compose', '⌘1 · ⌘2 · ⌘3 · ⌘5', 'Ctrl+1 · Ctrl+2 · Ctrl+3 · Ctrl+5'],
              ['Open Multi-ELN / Notion Hub', '⇧⌘E', 'Ctrl+Shift+E'],
              ['Open Quick Guide & App Updates', '?', '?'],
              ['Undo / Redo (including AI & MCP edits)', '⌘Z / ⇧⌘Z', 'Ctrl+Z / Ctrl+Shift+Z'],
              ['Close active modal or drawer', 'Esc', 'Esc'],
            ],
          },
        ],
      },
      {
        id: 'cheatsheet-cli',
        title: 'Most-Used CLI Commands',
        blocks: [
          {
            type: 'code',
            label: 'SigCurve CLI cheat sheet',
            code: `# Configure all 11 local AI MCP clients (with .bak backups)
sigcurve install-agent all

# Auto-analyze a raw lab instrument file
sigcurve auto raw_export.csv --apply --out study.sigcurve.json --json

# Fit 4PL IC50 with profile-likelihood 95% CIs and ROUT Q=1% outlier check
sigcurve fit study.sigcurve.json --model log_inhibitor_4pl --ci profile --rout 1 --json

# Render a Nature 1-column (89 mm) Vector PDF
sigcurve plot study.sigcurve.json --journal nature-1col --out fig1a.pdf

# Eject runnable Python or R script
sigcurve eject study.sigcurve.json --lang r --out fig1a.R

# Run self-test & export SHA-256 GxP certificate
sigcurve verify --certificate cert.json --json`,
          },
          {
            type: 'callout',
            tone: 'tip',
            title: 'Save this entire Guide Book as a PDF',
            text: 'Click "Print / Save PDF" in the top bar (or press ⌘P / Ctrl+P). The print stylesheet automatically expands all 8 chapters onto clean white paper pages with page numbers and no sidebar clutter.',
          },
        ],
      },
    ],
  },
];

export function searchGuideChapters(
  query: string,
): ReadonlyArray<{ chapter: GuideChapter; matchedSections: ReadonlyArray<GuideSection> }> {
  const q = query.trim().toLowerCase();
  if (!q) {
    return GUIDE_CHAPTERS.map((chapter) => ({ chapter, matchedSections: chapter.sections }));
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  const matchesText = (text: string) => {
    const lower = text.toLowerCase();
    return tokens.every((tok) => lower.includes(tok));
  };

  const results: Array<{ chapter: GuideChapter; matchedSections: GuideSection[] }> = [];
  for (const chapter of GUIDE_CHAPTERS) {
    const chapterMeta = `${chapter.title} ${chapter.shortTitle} ${chapter.eyebrow} ${chapter.summary} ${chapter.keywords.join(' ')}`;
    const matchedSections = chapter.sections.filter((sec) => {
      const blockText = sec.blocks
        .map((b) => {
          switch (b.type) {
            case 'p':
              return b.text;
            case 'bullets':
              return b.items.map((i) => `${i.lead ?? ''} ${i.text}`).join(' ');
            case 'steps':
              return b.items.map((s) => `${s.title} ${s.body} ${s.code ?? ''}`).join(' ');
            case 'callout':
              return `${b.title} ${b.text}`;
            case 'table':
              return `${b.headers.join(' ')} ${b.rows.map((r) => r.join(' ')).join(' ')}`;
            case 'code':
              return `${b.label} ${b.code}`;
            case 'cards':
              return b.items.map((c) => `${c.badge} ${c.title} ${c.detail}`).join(' ');
            case 'figure':
              return `${b.alt} ${b.caption}`;
          }
        })
        .join(' ');
      return matchesText(`${chapterMeta} ${sec.title} ${blockText}`);
    });

    if (matchedSections.length > 0 || matchesText(chapterMeta)) {
      results.push({
        chapter,
        matchedSections: matchedSections.length > 0 ? matchedSections : [...chapter.sections],
      });
    }
  }
  return results;
}
