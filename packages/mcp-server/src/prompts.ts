export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments: McpPromptArgument[];
}

export const MCP_PROMPT_DEFINITIONS: readonly McpPromptDefinition[] = [
  {
    name: 'analyze-dose-response',
    description:
      'Guided 4PL/5PL dose-response workflow with ROUT outlier audit, profile-likelihood 95% CIs, global IC50 comparison, and visual PNG plot inspection.',
    arguments: [
      { name: 'tableId', description: 'Optional XY table ID (defaults to active XY table)' },
      { name: 'equationId', description: 'Equation ID (default: log_inhibitor_4pl)' },
      { name: 'routQPercent', description: 'ROUT Q% threshold (default: 1.0)' },
    ],
  },
  {
    name: 'audit-stats-assumptions',
    description:
      'Screen normality (Shapiro-Wilk / D-Agostino-Pearson), homoscedasticity (Brown-Forsythe), and pseudoreplication before choosing parametric, Welch, nonparametric, or Nested tests.',
    arguments: [
      { name: 'tableId', description: 'Optional table ID to audit' },
      { name: 'alpha', description: 'Significance level (default: 0.05)' },
    ],
  },
  {
    name: 'prepare-nature-figure',
    description:
      'Configure physical-mm journal figures (Nature/Cell/Science/PNAS/eLife), colorblind-safe Okabe-Ito palettes, multi-panel layout, visual PNG QA, and Illustrator-clean SVG/PDF export.',
    arguments: [
      { name: 'journalPreset', description: 'Journal preset ID (default: nature-2col)' },
      { name: 'plotIds', description: 'Comma-separated plot IDs to compose' },
    ],
  },
  {
    name: 'migrate-prism-project',
    description:
      'Losslessly import a GraphPad Prism .pzfx or .prism project, audit preserved Excluded="1" cells, verify mathematical accuracy, and export canonical .sigcurve.json.',
    arguments: [
      { name: 'filePath', description: 'Workspace-relative path to .pzfx or .prism file', required: true },
    ],
  },
  {
    name: 'write-methods-section',
    description:
      'Generate an accurate manuscript Methods paragraph citing exact test specifications, exclusions, and n, paired with standalone reproducible R and Python scripts.',
    arguments: [
      { name: 'analysisId', description: 'Optional specific analysis ID' },
      { name: 'ejectLang', description: 'Reproducible script language: r, python, or both (default: both)' },
    ],
  },
  {
    name: 'reviewer-2-audit',
    description:
      'Run a full Reviewer #2 pre-submission scientific integrity audit (0-100 score across 10 peer-review criteria), figure layout critique with visual before/after PNG inspection, and optional safe auto-fixes.',
    arguments: [
      { name: 'minScore', description: 'Target minimum integrity score (0-100, default: 80)' },
      { name: 'applySafeFixes', description: 'Whether to auto-apply safe integrity and figure fixes (true/false, default: false)' },
    ],
  },
  {
    name: 'publish-eln-bundle',
    description:
      'Audit, package, and export or publish a reproducible ELN bundle to Notion (page or Database Row), Obsidian Vault, Benchling, eLabFTW / RO-Crate .eln ZIP, Quarto (.qmd), Jupyter (.ipynb), or Overleaf LaTeX.',
    arguments: [
      {
        name: 'format',
        description:
          'Target ELN format: notion, obsidian, benchling, elabftw, ro-crate-eln, quarto, jupyter, or latex (default: ro-crate-eln)',
      },
      { name: 'databaseId', description: 'Optional Notion Database ID when publishing a structured Notion Database Row' },
      { name: 'outPath', description: 'Optional workspace-relative export path' },
    ],
  },
] as const;

export function listMcpPrompts(): McpPromptDefinition[] {
  return [...MCP_PROMPT_DEFINITIONS];
}

export function getMcpPrompt(
  name: string,
  args: Record<string, string | undefined> = {},
): {
  description: string;
  messages: Array<{ role: 'user'; content: { type: 'text'; text: string } }>;
} {
  const def = MCP_PROMPT_DEFINITIONS.find((p) => p.name === name);
  if (!def) {
    throw new Error(`Unknown SigCurve prompt: "${name}"`);
  }

  switch (name) {
    case 'analyze-dose-response': {
      const tableRef = args.tableId ? `table "${args.tableId}"` : 'the active XY dose-response table';
      const eq = args.equationId ?? 'log_inhibitor_4pl';
      const q = args.routQPercent ?? '1.0';
      return {
        description: def.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Perform a publication-grade dose-response analysis on ${tableRef}:`,
                `1. Inspect workspace state with \`workspace_info\`.`,
                `2. Run \`detect_outliers\` (method="rout", qPercent=${q}) and record any gross outliers non-destructively via \`toggle_exclusion\`.`,
                `3. Fit \`${eq}\` with \`fit_curve\` using \`ciMethod="profile_likelihood"\`. Flag any unbounded/ambiguous plateaus.`,
                `4. If multiple series exist, test whether IC50/EC50 differs significantly using \`compare_models\`.`,
                `5. Configure the XY figure via \`configure_plot\` and visually inspect the fitted curve, confidence band, and labels via \`render_plot\`.`,
                `6. Finish with \`generate_methods\` and summarize IC50/EC50 + asymmetric 95% CIs.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'audit-stats-assumptions': {
      const tableRef = args.tableId ? `table "${args.tableId}"` : 'the active data table';
      const alpha = args.alpha ?? '0.05';
      return {
        description: def.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Audit statistical assumptions for ${tableRef} at alpha = ${alpha}:`,
                `1. Call \`workspace_info\` and inspect table kind (check for nested biological vs. technical replicates to prevent pseudoreplication).`,
                `2. Run \`run_descriptive\` and \`check_assumptions\` (Shapiro-Wilk, D'Agostino-Pearson, Brown-Forsythe, lognormality AICc).`,
                `3. Check \`sigcurve://workspace/diagnostics\` for any guardrail warnings.`,
                `4. Recommend and run the appropriate inference tool (\`run_hypothesis_test\`, \`run_anova_reml\`, or Nested ANOVA) with multiplicity-adjusted post-hoc comparisons.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'prepare-nature-figure': {
      const preset = args.journalPreset ?? 'nature-2col';
      const plotsNote = args.plotIds ? `using plot IDs: ${args.plotIds}` : 'using all plots in the active workspace';
      return {
        description: def.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Prepare a publication-ready multi-panel figure for preset "${preset}" ${plotsNote}:`,
                `1. Inspect \`sigcurve://catalog/journals\` for exact physical mm dimensions.`,
                `2. Ensure continuous group plots use \`points_mean_sd\` or \`superplot\` (never bare bar-only plots on small n) and colorblind-safe Okabe-Ito palettes via \`configure_plot\`.`,
                `3. Assemble the multi-panel artboard with \`compose_layout\`.`,
                `4. Visually inspect the rendered PNG via \`render_plot\` for bracket overlaps, clipped labels, or cramped legends.`,
                `5. Export layered SVG and vector PDF 1.4 via \`export_figure\`.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'migrate-prism-project': {
      const filePath = args.filePath ?? '<path-to-file.pzfx>';
      return {
        description: def.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Migrate GraphPad Prism file "${filePath}" into canonical SigCurve format:`,
                `1. Import "${filePath}" via \`import_file\`.`,
                `2. Inspect imported tables, subcolumn structures, and preserved Excluded="1" cells via \`workspace_info\` and \`sigcurve://workspace/provenance\`.`,
                `3. Run \`run_self_test\` to attach engine verification status.`,
                `4. Export canonical \`.sigcurve.json\` via \`export_file\`.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'write-methods-section': {
      const target = args.analysisId ? `analysis "${args.analysisId}"` : 'all active workspace analyses';
      const lang = args.ejectLang ?? 'both';
      return {
        description: def.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Generate manuscript-ready statistical methods and reproducible scripts for ${target}:`,
                `1. Call \`generate_methods\` to retrieve exact methods prose citing test names, alpha, multiplicity adjustments, exclusions, and n.`,
                `2. Call \`eject_code\` (language: ${lang}) to produce standalone reproducible R and/or Python scripts.`,
                `3. Return the cleaned Methods section along with verification notes.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'reviewer-2-audit': {
      const minScore = args.minScore ?? '80';
      const applySafe = args.applySafeFixes === 'true';
      return {
        description: def.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Conduct a rigorous Reviewer #2 pre-submission audit of the active SigCurve workspace (target score >= ${minScore}/100):`,
                `1. Read \`sigcurve://workspace/peer-review\` and run \`audit_peer_review\` (applySafeFixes=${String(applySafe)}).`,
                `2. Inspect every critical and warning finding across pseudoreplication, Weissgerber bar-only hiding, normality/homoscedasticity assumptions, multiplicity, ROUT/exclusion audit trails, NLReg profile-likelihood CI boundedness, REML singularity, sample size, effect sizes, and colorblind-safe figure sizing.`,
                `3. Run \`critique_and_fix_figure\` (applyFixes=${String(applySafe)}, includeVisualConfirmation=true) and visually inspect the rendered PNG image blocks for overlapping labels, cramped legends, or clipped significance brackets.`,
                `4. Run \`run_self_test\` to confirm deterministic NIST StRD + R/SciPy numerical verification passes.`,
                `5. Summarize remaining blockers, score delta, and exact manuscript revisions needed before journal submission.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'publish-eln-bundle': {
      const format = args.format ?? 'ro-crate-eln';
      const dbNote = args.databaseId
        ? `Target Notion Database ID: "${args.databaseId}".`
        : 'For Notion Database publishing, supply a databaseId and verify $NOTION_TOKEN is configured.';
      const pathNote = args.outPath
        ? `Write the exported bundle to "${args.outPath}".`
        : 'Return the structured ELN payload or write to a workspace-contained path.';
      return {
        description: def.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Package and export/publish the active SigCurve study for ELN target "${format}":`,
                `1. Inspect \`sigcurve://catalog/eln-formats\` and run \`audit_peer_review\` to ensure no critical integrity errors exist before archiving.`,
                `2. Visually verify the primary figure via \`render_plot\` or \`critique_and_fix_figure\`.`,
                `3. Call \`generate_methods\` so exact statistical provenance and exclusions accompany the bundle.`,
                format === 'notion' && args.databaseId
                  ? `4. Call \`notion_publish_database_row\` (databaseId="${args.databaseId}", includePlots=true). ${dbNote}`
                  : `4. Call \`eln_export\` with format="${format}". ${pathNote} ${dbNote}`,
                `5. Confirm output files/URLs, integrity grade, and reproducible R/Python attachments.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown SigCurve prompt: "${name}"`);
  }
}
