/**
 * Zero-API-Key AI Subscription Context Pack & Strictly-Validated Safe Workspace Patch Applier.
 *
 * Designed for scientists using their EXISTING AI web subscriptions
 * (Claude.ai, ChatGPT web, Gemini web) with zero API keys, zero terminal setup,
 * and strict allow-list validation before touching any workspace state.
 *
 * Pure TypeScript (zero DOM, zero Node builtins, zero `eval`).
 */

import { z } from 'zod';
import {
  applyAllSafeIntegrityFixes,
  auditStudyIntegrity,
  autoAnalyzeTable,
  classifyProvenanceEntry,
  createDefaultPlotSpec,
  evaluateWorkspace,
  isInferentialAnalysisSpec,
  validateStudyDesignForInference,
  type AnalysisNode,
  type ColumnRepresentation,
  type ConfidenceIntervalMethod,
  type DataTable,
  type EquationId,
  type ErrorBarStyle,
  type JournalPresetId,
  type PaletteId,
  type PlotSpec,
  type ProvenanceEntry,
  type RobustLossMode,
  type SigCurveWorkspace,
  type WeightingMode,
} from '@sigcurve/stat-core';
import { countActiveExclusions } from '@sigcurve/stat-core/schema';
import { serializeTableToTidyCsv } from '../codecs/csv.js';
import { getJournalPreset } from '../catalogs/journals.js';
import { extractWorkspaceExperimentSummary } from './notion.js';

// ============================================================================
// 1. Strict Safe Patch Allow-List Schemas (Zod `.strict()`)
// ============================================================================

const ALLOWED_REPRESENTATIONS = [
  'points_mean_sd',
  'points_mean_sem',
  'points_median_iqr',
  'bar_points_sd',
  'bar_points_sem',
  'bar_only',
  'box_points',
  'violin_points',
  'raincloud',
  'superplot',
  'before_after',
] as const satisfies readonly ColumnRepresentation[];

const ALLOWED_PALETTES = [
  'okabe_ito',
  'viridis',
  'nature_npg',
  'science_aaas',
  'lancet',
  'prism_classic',
  'tol_bright',
  'grayscale',
] as const satisfies readonly Exclude<PaletteId, 'custom'>[];

const ALLOWED_ERROR_BARS = [
  'sd',
  'sem',
  'ci95',
  'iqr',
  'range',
  'none',
] as const satisfies readonly ErrorBarStyle[];

const ALLOWED_JOURNAL_PRESETS = [
  'nature-1col',
  'nature-1.5col',
  'nature-2col',
  'cell-1col',
  'cell-2col',
  'science-1col',
  'science-2col',
  'pnas-1col',
  'pnas-2col',
  'elife-1col',
  'elife-2col',
  'presentation-16x9',
  'custom',
] as const satisfies readonly JournalPresetId[];

const ALLOWED_EQUATION_IDS = [
  'log_agonist_4pl',
  'log_inhibitor_4pl',
  'log_agonist_3pl',
  'log_inhibitor_3pl',
  'log_agonist_4pl_norm',
  'log_inhibitor_4pl_norm',
  'log_agonist_3pl_norm',
  'log_inhibitor_3pl_norm',
  'agonist_4pl',
  'inhibitor_4pl',
  'asymmetric_5pl',
  'biphasic_dose_response',
  'bell_shaped_dose_response',
  'gaddum_schild',
  'michaelis_menten',
  'allosteric_sigmoidal',
  'competitive_inhibition',
  'noncompetitive_inhibition',
  'uncompetitive_inhibition',
  'mixed_inhibition',
  'substrate_inhibition',
  'morrison_tight_binding',
  'kcat',
  'one_site_specific',
  'one_site_total',
  'two_site_specific',
  'one_site_fit_ki',
  'two_site_fit_ki',
  'association_kinetics',
  'dissociation_kinetics',
  'one_phase_decay',
  'two_phase_decay',
  'one_phase_association',
  'two_phase_association',
  'plateau_then_decay',
  'plateau_then_association',
  'exponential_growth',
  'logistic_growth',
  'gompertz_growth',
  'richards_growth',
  'gaussian_peak',
  'lorentzian_peak',
  'linear',
  'quadratic',
  'cubic',
  'deming',
  'passing_bablok',
] as const satisfies readonly Exclude<EquationId, 'custom'>[];

const ALLOWED_CI_METHODS = [
  'profile_likelihood',
  'asymptotic',
] as const satisfies readonly ConfidenceIntervalMethod[];

const ALLOWED_WEIGHTING = [
  'none',
  '1/Y',
  '1/Y2',
  '1/X',
  '1/X2',
  '1/SD2',
] as const satisfies readonly WeightingMode[];

const ALLOWED_ROBUST_LOSS = [
  'none',
  'lorentzian',
  'huber',
  'tukey',
] as const satisfies readonly RobustLossMode[];

const SAFE_ID_STR = z.string().trim().min(1).max(120);
const SAFE_LABEL_STR = z.string().max(240);
const OPT_ID = SAFE_ID_STR.nullish().transform((v) => (v === null ? undefined : v));
const OPT_LABEL = SAFE_LABEL_STR.nullish().transform((v) => (v === null ? undefined : v));

const SetPlotStyleActionSchema = z
  .object({
    op: z.literal('set_plot_style'),
    plotId: OPT_ID,
    representation: z.enum(ALLOWED_REPRESENTATIONS),
  })
  .strict();

const SetPaletteActionSchema = z
  .object({
    op: z.literal('set_palette'),
    plotId: OPT_ID,
    palette: z.enum(ALLOWED_PALETTES),
  })
  .strict();

const SetErrorBarActionSchema = z
  .object({
    op: z.literal('set_error_bar'),
    plotId: OPT_ID,
    errorBar: z.enum(ALLOWED_ERROR_BARS),
  })
  .strict();

const SetJournalPresetActionSchema = z
  .object({
    op: z.literal('set_journal_preset'),
    plotId: OPT_ID,
    journalPreset: z.enum(ALLOWED_JOURNAL_PRESETS),
  })
  .strict();

const SetTitleActionSchema = z
  .object({
    op: z.literal('set_title'),
    plotId: OPT_ID,
    title: OPT_LABEL,
    subtitle: OPT_LABEL,
    xTitle: OPT_LABEL,
    yTitle: OPT_LABEL,
  })
  .strict();

const ToggleBracketsActionSchema = z
  .object({
    op: z.literal('toggle_brackets'),
    plotId: OPT_ID,
    enabled: z.boolean(),
  })
  .strict();

const AutoAnalyzeActionSchema = z
  .object({
    op: z.literal('auto_analyze'),
    tableId: OPT_ID,
    preferNonparametric: z.boolean().nullish().transform((v) => (v === null ? undefined : v)),
    intent: z
      .enum(['auto', 'roc', 'dose_response', 'regression', 'pca', 'correlation'])
      .nullish()
      .transform((v) => (v === null ? undefined : v)),
    journalPreset: z
      .enum(ALLOWED_JOURNAL_PRESETS)
      .nullish()
      .transform((v) => (v === null ? undefined : v)),
  })
  .strict();

const ApplySafeFixesActionSchema = z
  .object({
    op: z.literal('apply_safe_fixes'),
  })
  .strict();

const RunFitActionSchema = z
  .object({
    op: z.literal('run_fit'),
    tableId: OPT_ID,
    equationId: z.enum(ALLOWED_EQUATION_IDS),
    ciMethod: z
      .enum(ALLOWED_CI_METHODS)
      .nullish()
      .transform((v) => (v === null ? undefined : v)),
    weighting: z
      .enum(ALLOWED_WEIGHTING)
      .nullish()
      .transform((v) => (v === null ? undefined : v)),
    robustLoss: z
      .enum(ALLOWED_ROBUST_LOSS)
      .nullish()
      .transform((v) => (v === null ? undefined : v)),
    alpha: z
      .number()
      .gt(0)
      .lt(0.5)
      .nullish()
      .transform((v) => (v === null ? undefined : v)),
  })
  .strict();

export const AiPatchActionSchema = z
  .discriminatedUnion('op', [
    SetPlotStyleActionSchema,
    SetPaletteActionSchema,
    SetErrorBarActionSchema,
    SetJournalPresetActionSchema,
    SetTitleActionSchema,
    ToggleBracketsActionSchema,
    AutoAnalyzeActionSchema,
    ApplySafeFixesActionSchema,
    RunFitActionSchema,
  ])
  .superRefine((val, ctx) => {
    if (
      val.op === 'set_title' &&
      val.title === undefined &&
      val.subtitle === undefined &&
      val.xTitle === undefined &&
      val.yTitle === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'set_title requires at least one of title, subtitle, xTitle, or yTitle',
      });
    }
  });

export const AiWorkspacePatchSchema = z
  .object({
    schemaVersion: z
      .literal('sigcurve-patch-v1')
      .nullish()
      .transform((v) => (v === null ? undefined : v)),
    summary: z
      .string()
      .max(400)
      .nullish()
      .transform((v) => (v === null ? undefined : v)),
    actions: z.array(AiPatchActionSchema).min(1).max(25),
  })
  .strict();

export type AiPatchAction = z.infer<typeof AiPatchActionSchema>;
export type AiPatchOp = AiPatchAction['op'];
export type AiWorkspacePatch = z.infer<typeof AiWorkspacePatchSchema>;

export interface AiContextPackOptions {
  /** Optional user instruction/goal prepended to the AI prompt. */
  userGoal?: string;
  /** Focus plot ID (defaults to `workspace.plots[0]?.id`). */
  plotId?: string;
  /** Focus table ID (defaults to active plot's source table or `workspace.tables[0]?.id`). */
  tableId?: string;
  /** Target assistant hint (`'Claude.ai' | 'ChatGPT' | 'Gemini'`). */
  targetAssistant?: string;
  /** Include compact CSV preview of active table (default: `true`). */
  includeDataPreview?: boolean;
  /** Maximum rows in CSV preview (default: `10`). */
  maxPreviewRows?: number;
}

export interface AiSubscriptionContextPack {
  /** Compact, ready-to-paste Markdown + JSON prompt for Claude.ai, ChatGPT web, or Gemini web. */
  prompt: string;
  /** Structured context summary for UI previews / CLI `--json` output. */
  snapshot: {
    workspaceId: string;
    workspaceName: string;
    reviewerScore: number;
    reviewerGrade: string;
    issueCount: number;
    activeTableId: string | null;
    activePlotId: string | null;
    tables: Array<{
      id: string;
      name: string;
      kind: string;
      summary: string;
      activeExclusions: number;
    }>;
    analyses: Array<{
      id: string;
      name: string;
      kind: string;
      headline: string;
    }>;
    plots: Array<{
      id: string;
      name: string;
      kind: string;
      title?: string;
      representation: string;
      errorBar: string;
      palette: string;
      journalPreset?: string;
      widthMm: number;
      heightMm: number;
      autoBrackets: boolean;
    }>;
    reviewerIssues: Array<{
      id: string;
      severity: string;
      category: string;
      title: string;
      safeAutoFix: boolean;
    }>;
  };
  charCount: number;
}

export type SafeParseAiPatchResult =
  | { ok: true; patch: AiWorkspacePatch }
  | { ok: false; error: string };

export interface ApplyAiPatchResult {
  workspace: SigCurveWorkspace;
  summary: string;
  appliedActions: string[];
}

export const AI_PATCH_JSON_SCHEMA_EXAMPLE = `{
  "schemaVersion": "sigcurve-patch-v1",
  "summary": "Short plain-English summary of changes",
  "actions": [
    { "op": "apply_safe_fixes" },
    { "op": "set_journal_preset", "journalPreset": "nature-1col" },
    { "op": "set_palette", "palette": "okabe_ito" },
    { "op": "set_plot_style", "representation": "points_mean_sd" },
    { "op": "set_error_bar", "errorBar": "sd" },
    { "op": "set_title", "title": "Updated Figure Title", "yTitle": "Response" },
    { "op": "toggle_brackets", "enabled": true }
  ]
}`;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeLabel(s: string): string {
  // Strip ASCII control characters while preserving scientific Unicode symbols
  return s.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 240);
}

function assertNoPrototypePollution(rawJsonText: string, parsed: unknown): void {
  if (/"(__proto__|constructor|prototype)"\s*:/.test(rawJsonText)) {
    throw new Error('Rejected unsafe AI patch: prototype pollution key detected');
  }
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    for (const key of Object.keys(node as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Rejected unsafe AI patch: forbidden key "${key}"`);
      }
      visit((node as Record<string, unknown>)[key]);
    }
  };
  visit(parsed);
}

function summarizeTableCompact(table: DataTable): string {
  switch (table.kind) {
    case 'xy':
      return `${table.xValues.length} X points × ${table.series.length} series (${table.series.map((s) => s.name).join(', ')})`;
    case 'column':
      return `${table.columns.length} groups (${table.columns.map((c) => `${c.name} n=${c.values.filter((v) => v !== null).length}`).join(', ')})${table.matchedRows ? ' [paired]' : ''}`;
    case 'grouped':
      return `${table.rowLabels.length} rows (${table.rowLabels.join(', ')}) × ${table.groups.length} groups (${table.groups.map((g) => g.name).join(', ')})`;
    case 'nested':
      return `${table.groups.length} conditions (${table.groups.map((g) => `${g.name}: ${g.replicates.length} bio-reps`).join(', ')})`;
    case 'survival':
      return `${table.arms.length} arms (${table.arms.map((a) => `${a.name} n=${a.times.filter((t) => t !== null).length}`).join(', ')})`;
    case 'contingency':
      return `${table.rowLabels.length}×${table.columns.length} contingency (${table.columns.map((c) => c.name).join(' vs ')})`;
    case 'parts_of_whole':
      return `${table.slices.length} slices`;
    case 'multiple_variables':
      return `${table.columns.length} variables`;
  }
}

/**
 * Build a crisp, compact Markdown + JSON context pack designed to paste directly into
 * Claude.ai, ChatGPT web, or Gemini web using a scientist's existing subscription (zero API keys).
 */
export function buildAiSubscriptionContextPack(
  workspace: SigCurveWorkspace,
  options: AiContextPackOptions = {},
): AiSubscriptionContextPack {
  const hasExplicitSelection = Boolean(options.plotId || options.tableId);
  const expSummary = extractWorkspaceExperimentSummary(workspace, {
    plotId: options.plotId,
    tableId: options.tableId,
  });
  const ws = expSummary.evaluatedWorkspace;
  const audit = auditStudyIntegrity(ws);

  const activePlot = hasExplicitSelection
    ? expSummary.selectedPlot
    : (expSummary.selectedPlot ?? ws.plots[0]);
  const activeTable = hasExplicitSelection
    ? expSummary.selectedTable
    : (expSummary.selectedTable ?? ws.tables[0]);

  const tablesSummary = ws.tables.map((t) => ({
    id: t.id,
    name: t.name,
    kind: t.kind,
    summary: summarizeTableCompact(t),
    activeExclusions: countActiveExclusions(t),
  }));

  const analysesSummary = expSummary.analysisRows.map((row) => ({
    id: row.analysisId,
    name: row.analysis,
    kind: row.kind,
    headline: row.headline,
  }));

  const plotsSummary = ws.plots.map((p) => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    ...(p.title ? { title: p.title } : {}),
    representation: p.representation,
    errorBar: p.errorBar,
    palette: p.palette,
    ...(p.journalPreset ? { journalPreset: p.journalPreset } : {}),
    widthMm: p.widthMm,
    heightMm: p.heightMm,
    autoBrackets: Boolean(p.autoBrackets),
  }));

  const reviewerIssues = audit.issues.map((iss) => ({
    id: iss.id,
    severity: iss.severity,
    category: iss.category,
    title: iss.title,
    safeAutoFix: Boolean(iss.safeAutoFix),
  }));

  const snapshot = {
    workspaceId: ws.id,
    workspaceName: ws.name,
    reviewerScore: audit.score,
    reviewerGrade: audit.grade,
    issueCount: audit.issues.length,
    activeTableId: activeTable?.id ?? null,
    activePlotId: activePlot?.id ?? null,
    tables: tablesSummary,
    analyses: analysesSummary,
    plots: plotsSummary,
    reviewerIssues,
  };

  const lines: string[] = [
    `# SigCurve Scientific Workspace Context${options.targetAssistant ? ` (for ${options.targetAssistant})` : ''}`,
    '',
    options.userGoal?.trim()
      ? `**Request:** ${options.userGoal.trim()}`
      : '**Request:** Review this biostatistics workspace, critique methodological rigor & figure readability, and return a safe `sigcurve-patch-v1` JSON block I can paste straight back into SigCurve.',
    '',
    '## Workspace Summary',
    `- **Study:** ${ws.name} (\`${ws.id}\`)`,
    `- **Assay / Headline:** ${expSummary.assayType} — ${expSummary.headlineMetric} (n = ${expSummary.sampleSize}, exclusions = ${expSummary.activeExclusions})`,
    `- **Reviewer #2 Score:** ${audit.score}/100 (Grade ${audit.grade}; ${audit.criticalCount} critical, ${audit.warningCount} warnings)`,
    ...(activePlot
      ? [
          `- **Active Plot (\`${activePlot.id}\`):** \`${activePlot.kind}\`, style \`${activePlot.representation}\`, error bars \`${activePlot.errorBar}\`, palette \`${activePlot.palette}\`, preset \`${activePlot.journalPreset ?? 'custom'}\` (${activePlot.widthMm}×${activePlot.heightMm} mm), brackets=${Boolean(activePlot.autoBrackets)}`,
        ]
      : []),
    '',
  ];

  if (analysesSummary.length > 0) {
    lines.push('## Active Statistical Results');
    for (const a of analysesSummary) {
      lines.push(`- **${a.name}** (\`${a.id}\`, \`${a.kind}\`): ${a.headline}`);
    }
    lines.push('');
  }

  if (reviewerIssues.length > 0) {
    lines.push('## Reviewer #2 Findings');
    for (const iss of reviewerIssues.slice(0, 8)) {
      lines.push(
        `- [${iss.severity.toUpperCase()}] **${iss.title}** (${iss.category}${iss.safeAutoFix ? ', safe auto-fixable' : ''})`,
      );
    }
    lines.push('');
  }

  if ((options.includeDataPreview ?? true) && activeTable) {
    const maxRows = Math.max(1, Math.min(30, options.maxPreviewRows ?? 10));
    const csvLines = serializeTableToTidyCsv(activeTable).trim().split('\n');
    const previewLines = csvLines.slice(0, maxRows + 1);
    const truncated = csvLines.length > maxRows + 1;
    lines.push(
      `## Active Data Preview (\`${activeTable.id}\`: ${activeTable.name}, \`${activeTable.kind}\`)`,
      '```csv',
      ...previewLines,
      ...(truncated ? [`# ... (${csvLines.length - 1 - maxRows} more rows omitted)`] : []),
      '```',
      '',
    );
  }

  lines.push(
    '## Structured State Snapshot',
    '```json',
    JSON.stringify(snapshot, null, 2),
    '```',
    '',
    '## Reply Format (Paste-Back Safe Patch Schema)',
    'After your concise scientific advice, include **one** fenced `` ```json `` block matching `sigcurve-patch-v1` using ONLY these allowed operations (omit optional fields rather than adding extra keys; `plotId` may also be `"all"`):',
    '- `set_plot_style`: `{ "op": "set_plot_style", "plotId"?: string | "all", "representation": "points_mean_sd"|"points_mean_sem"|"points_median_iqr"|"bar_points_sd"|"bar_points_sem"|"box_points"|"violin_points"|"raincloud"|"superplot"|"before_after" }`',
    '- `set_palette`: `{ "op": "set_palette", "plotId"?: string | "all", "palette": "okabe_ito"|"viridis"|"nature_npg"|"science_aaas"|"lancet"|"prism_classic"|"tol_bright"|"grayscale" }`',
    '- `set_error_bar`: `{ "op": "set_error_bar", "plotId"?: string | "all", "errorBar": "sd"|"sem"|"ci95"|"iqr"|"range"|"none" }`',
    '- `set_journal_preset`: `{ "op": "set_journal_preset", "plotId"?: string | "all", "journalPreset": "nature-1col"|"nature-1.5col"|"nature-2col"|"cell-1col"|"cell-2col"|"science-1col"|"science-2col"|"pnas-1col"|"pnas-2col"|"elife-1col"|"elife-2col"|"presentation-16x9" }`',
    '- `set_title`: `{ "op": "set_title", "plotId"?: string | "all", "title"?: string, "subtitle"?: string, "xTitle"?: string, "yTitle"?: string }`',
    '- `toggle_brackets`: `{ "op": "toggle_brackets", "plotId"?: string | "all", "enabled": boolean }`',
    '- `auto_analyze`: `{ "op": "auto_analyze", "tableId"?: string, "preferNonparametric"?: boolean, "intent"?: "auto"|"roc"|"dose_response"|"regression"|"pca"|"correlation", "journalPreset"?: string }`',
    '- `apply_safe_fixes`: `{ "op": "apply_safe_fixes" }`',
    `- \`run_fit\`: \`{ "op": "run_fit", "tableId"?: string, "equationId": ${ALLOWED_EQUATION_IDS.map((e) => `"${e}"`).join('|')}, "ciMethod"?: "profile_likelihood"|"asymptotic", "weighting"?: "none"|"1/Y"|"1/Y2"|"1/X"|"1/X2"|"1/SD2", "robustLoss"?: "none"|"lorentzian"|"huber"|"tukey", "alpha"?: number }\``,
    '',
    'Example patch block:',
    '```json',
    AI_PATCH_JSON_SCHEMA_EXAMPLE,
    '```',
  );

  const prompt = lines.join('\n') + '\n';
  return {
    prompt,
    snapshot,
    charCount: prompt.length,
  };
}

const BENIGN_LLM_METADATA_KEYS = new Set(['reason', 'rationale', 'note']);

/**
 * Strip JS-style `//` and `/* ... *\/` comments and trailing commas outside JSON string literals
 * so replies from ChatGPT/Claude/Ollama parse reliably without corrupting URLs inside strings.
 */
function sanitizeRelaxedJson(raw: string): string {
  let noComments = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      noComments += ch;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      if (i < raw.length) noComments += '\n';
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i + 1 < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    noComments += ch;
  }

  // Strip trailing commas before `}` or `]` outside string literals
  let out = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j])) j++;
      if (noComments[j] === '}' || noComments[j] === ']') {
        continue; // drop trailing comma
      }
    }
    out += ch;
  }
  return out.trim();
}

function stripBenignMetadataKeys(normalized: unknown): unknown {
  if (!normalized || typeof normalized !== 'object' || Array.isArray(normalized)) {
    return normalized;
  }
  const src = normalized as Record<string, unknown>;
  const cleanedRoot: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (BENIGN_LLM_METADATA_KEYS.has(k)) continue;
    if (k === 'actions' && Array.isArray(v)) {
      cleanedRoot[k] = v.map((act) => {
        if (!act || typeof act !== 'object' || Array.isArray(act)) return act;
        const cleanedAct: Record<string, unknown> = {};
        for (const [ak, av] of Object.entries(act as Record<string, unknown>)) {
          if (BENIGN_LLM_METADATA_KEYS.has(ak)) continue;
          cleanedAct[ak] = av;
        }
        return cleanedAct;
      });
    } else {
      cleanedRoot[k] = v;
    }
  }
  return cleanedRoot;
}

function extractCandidateJsonStrings(rawText: string): string[] {
  const candidates: string[] = [];
  // Match full fenced code blocks anchored at line starts so full info-strings
  // (e.g. ```json sigcurve-patch-v1 or ```sigcurve-patch-v1) work and inline prose
  // mentioning `` ```json `` never pairs with an actual opening fence.
  const fencedRe = /^[ \t]*```[^\r\n]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*(?:\r?\n|$)/gm;
  let match: RegExpExecArray | null;
  while ((match = fencedRe.exec(rawText)) !== null) {
    const inner = match[1]?.trim();
    if (inner) candidates.push(inner);
  }
  const trimmed = rawText.trim();
  if (candidates.length === 0 && trimmed) {
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      candidates.push(trimmed);
    } else {
      const firstBrace = trimmed.indexOf('{');
      const lastBrace = trimmed.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
      }
    }
  }
  return candidates;
}

/**
 * Extract and strictly validate a `sigcurve-patch-v1` JSON patch from a pasted AI chat reply
 * (Claude.ai, ChatGPT web, Gemini web, Ollama, or raw JSON). Rejects unknown operations or unsafe keys.
 * When multiple fenced blocks appear (e.g. a quoted example followed by the real patch), prefers the LAST valid block.
 */
export function parseAiPatchResponse(rawText: string): AiWorkspacePatch {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new Error('AI patch response is empty');
  }

  const candidates = extractCandidateJsonStrings(rawText);
  if (candidates.length === 0) {
    throw new Error(
      'No JSON patch block found in AI response (expected a fenced ```json ... ``` block with an "actions" array)',
    );
  }

  let lastError = 'Invalid AI patch JSON';
  // Prefer the LAST valid candidate block in the AI reply
  for (let i = candidates.length - 1; i >= 0; i--) {
    const candidate = candidates[i];
    const sanitized = sanitizeRelaxedJson(candidate);
    let parsed: unknown;
    try {
      parsed = JSON.parse(sanitized);
    } catch (err) {
      lastError = `Malformed JSON in AI response: ${err instanceof Error ? err.message : String(err)}`;
      continue;
    }

    assertNoPrototypePollution(sanitized, parsed);

    // Allow passing either `{ actions: [...] }` or a bare `[...]` array of allowed actions
    const normalized = stripBenignMetadataKeys(Array.isArray(parsed) ? { actions: parsed } : parsed);
    const result = AiWorkspacePatchSchema.safeParse(normalized);
    if (result.success) {
      return result.data;
    }

    const firstIssue = result.error.issues[0];
    const pathStr = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
    lastError = `Invalid AI patch (${pathStr}${firstIssue?.message ?? 'schema validation failed'})`;
  }

  throw new Error(lastError);
}

/** Non-throwing wrapper around `parseAiPatchResponse`. */
export function safeParseAiPatchResponse(rawText: string): SafeParseAiPatchResult {
  try {
    return { ok: true, patch: parseAiPatchResponse(rawText) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function resolveTargetPlotIndices(ws: SigCurveWorkspace, plotId?: string): number[] {
  if (ws.plots.length === 0) {
    throw new Error('Cannot apply plot action: workspace contains no plots');
  }
  if (!plotId) return [0];
  if (plotId === 'all') return ws.plots.map((_, i) => i);
  const idx = ws.plots.findIndex((p) => p.id === plotId);
  if (idx === -1) {
    throw new Error(`Plot "${plotId}" not found in workspace`);
  }
  return [idx];
}

function cloneWorkspace(ws: SigCurveWorkspace): SigCurveWorkspace {
  return JSON.parse(JSON.stringify(ws)) as SigCurveWorkspace;
}

/**
 * Strictly validate and apply a safe `AiWorkspacePatch` immutably to a `SigCurveWorkspace`,
 * re-evaluating the reactive statistical DAG and logging an audit provenance entry.
 */
export function applyAiPatchToWorkspace(
  workspace: SigCurveWorkspace,
  patch: AiWorkspacePatch,
): ApplyAiPatchResult {
  // Always re-validate even when passed programmatically
  assertNoPrototypePollution(JSON.stringify(patch), patch);
  const validated = AiWorkspacePatchSchema.parse(patch);

  let next = cloneWorkspace(workspace);
  const appliedActions: string[] = [];

  for (const action of validated.actions) {
    switch (action.op) {
      case 'set_plot_style': {
        const indices = resolveTargetPlotIndices(next, action.plotId);
        for (const i of indices) {
          const p = next.plots[i];
          const srcTable = next.tables.find((t) => t.id === p.sourceId);
          const updated: PlotSpec = {
            ...p,
            ...(action.representation === 'superplot' && srcTable?.kind === 'nested'
              ? { kind: 'superplot' as const }
              : {}),
            representation: action.representation,
            ...(action.representation === 'superplot' && !p.superplot
              ? {
                  superplot: {
                    showTechDots: true,
                    techDotOpacity: 0.35,
                    techDotSizePt: 2.5,
                    bioMeanSizePt: 5.5,
                    colorBy: 'batch',
                    showConnectingLines: false,
                  },
                }
              : {}),
          };
          next.plots[i] = updated;
        }
        appliedActions.push(
          `Set plot style -> ${action.representation} (${indices.length} plot${indices.length === 1 ? '' : 's'})`,
        );
        break;
      }

      case 'set_palette': {
        const indices = resolveTargetPlotIndices(next, action.plotId);
        for (const i of indices) {
          next.plots[i] = { ...next.plots[i], palette: action.palette };
        }
        appliedActions.push(
          `Set palette -> ${action.palette} (${indices.length} plot${indices.length === 1 ? '' : 's'})`,
        );
        break;
      }

      case 'set_error_bar': {
        const indices = resolveTargetPlotIndices(next, action.plotId);
        for (const i of indices) {
          next.plots[i] = { ...next.plots[i], errorBar: action.errorBar };
        }
        appliedActions.push(
          `Set error bars -> ${action.errorBar} (${indices.length} plot${indices.length === 1 ? '' : 's'})`,
        );
        break;
      }

      case 'set_journal_preset': {
        const preset = getJournalPreset(action.journalPreset);
        const indices = resolveTargetPlotIndices(next, action.plotId);
        for (const i of indices) {
          next.plots[i] = {
            ...next.plots[i],
            journalPreset: preset.id,
            widthMm: preset.widthMm,
            heightMm: preset.defaultHeightMm,
            fontFamily: preset.fontFamily,
          };
        }
        appliedActions.push(
          `Applied journal preset ${preset.id} (${preset.widthMm}×${preset.defaultHeightMm} mm)`,
        );
        break;
      }

      case 'set_title': {
        const indices = resolveTargetPlotIndices(next, action.plotId);
        const changedParts: string[] = [];
        for (const i of indices) {
          const p = next.plots[i];
          const updated: PlotSpec = {
            ...p,
            xAxis: { ...p.xAxis },
            yAxis: { ...p.yAxis },
          };
          if (action.title !== undefined) {
            updated.title = sanitizeLabel(action.title);
          }
          if (action.subtitle !== undefined) {
            updated.subtitle = sanitizeLabel(action.subtitle);
          }
          if (action.xTitle !== undefined) {
            updated.xAxis.title = sanitizeLabel(action.xTitle);
          }
          if (action.yTitle !== undefined) {
            updated.yAxis.title = sanitizeLabel(action.yTitle);
          }
          next.plots[i] = updated;
        }
        if (action.title !== undefined) changedParts.push(`title="${sanitizeLabel(action.title)}"`);
        if (action.subtitle !== undefined) changedParts.push(`subtitle="${sanitizeLabel(action.subtitle)}"`);
        if (action.xTitle !== undefined) changedParts.push(`xTitle="${sanitizeLabel(action.xTitle)}"`);
        if (action.yTitle !== undefined) changedParts.push(`yTitle="${sanitizeLabel(action.yTitle)}"`);
        appliedActions.push(`Updated labels (${changedParts.join(', ')})`);
        break;
      }

      case 'toggle_brackets': {
        const indices = resolveTargetPlotIndices(next, action.plotId);
        for (const i of indices) {
          const p = next.plots[i];
          next.plots[i] = {
            ...p,
            autoBrackets: action.enabled,
            brackets: p.brackets.map((b) => ({ ...b, visible: action.enabled })),
          };
        }
        appliedActions.push(
          `${action.enabled ? 'Enabled' : 'Disabled'} significance brackets (${indices.length} plot${indices.length === 1 ? '' : 's'})`,
        );
        break;
      }

      case 'auto_analyze': {
        const targetTableId = action.tableId ?? next.tables[0]?.id;
        if (!targetTableId) {
          throw new Error('Cannot run auto_analyze: workspace contains no tables');
        }
        const autoRes = autoAnalyzeTable(next, targetTableId, {
          ...(action.preferNonparametric !== undefined
            ? { preferNonparametric: action.preferNonparametric }
            : {}),
          ...(action.intent !== undefined ? { intent: action.intent } : {}),
          ...(action.journalPreset !== undefined ? { journalPreset: action.journalPreset } : {}),
        });
        const targetTable = next.tables.find((t) => t.id === autoRes.tableId);
        if (targetTable?.design) {
          const check = validateStudyDesignForInference(
            targetTable.design,
            targetTable,
            autoRes.chosenSpec,
          );
          if (!check.ok && isInferentialAnalysisSpec(autoRes.chosenSpec)) {
            const err = Object.assign(
              new Error(
                check.message ??
                  `Experimental design failed validation (${check.code ?? 'DESIGN_UNCONFIRMED'}) for inferential auto_analyze`,
              ),
              {
                code: check.code ?? 'DESIGN_UNCONFIRMED',
                details: {
                  biologicalUnitCountByCondition: check.biologicalUnitCountByCondition,
                  technicalSampleCountByCondition: check.technicalSampleCountByCondition,
                  hasTechnicalReplicates: check.hasTechnicalReplicates,
                  crossedUnitIds: check.crossedUnitIds,
                  designSummary: check.designSummary,
                },
              },
            );
            throw err;
          }
        }
        next = autoRes.applyToWorkspace(next);
        appliedActions.push(`Auto-analyzed "${targetTableId}" -> ${autoRes.analysisName}`);
        break;
      }

      case 'apply_safe_fixes': {
        const evalBefore = evaluateWorkspace(next);
        const fixRes = applyAllSafeIntegrityFixes({
          ...next,
          computedSnapshot: evalBefore.snapshot,
        });
        next = fixRes.workspace;
        appliedActions.push(
          fixRes.appliedFixIds.length > 0
            ? `Applied ${fixRes.appliedFixIds.length} Reviewer #2 safe fix(es) (${fixRes.beforeScore} -> ${fixRes.afterScore})`
            : `Reviewer #2 safe fixes checked (score ${fixRes.afterScore}/100, no safe fixes pending)`,
        );
        break;
      }

      case 'run_fit': {
        if (action.tableId && !next.tables.some((t) => t.id === action.tableId)) {
          throw new Error(`Cannot run_fit: table "${action.tableId}" not found`);
        }
        const targetTable =
          (action.tableId ? next.tables.find((t) => t.id === action.tableId) : undefined) ??
          next.tables.find((t) => t.kind === 'xy') ??
          next.tables[0];
        if (!targetTable) {
          throw new Error('Cannot run_fit: workspace contains no tables');
        }
        if (targetTable.kind !== 'xy') {
          throw new Error(
            `Cannot run_fit "${action.equationId}" on table "${targetTable.id}" (kind "${targetTable.kind}"); expected an XY table`,
          );
        }

        const existingIdx = next.analyses.findIndex(
          (a) => a.sourceId === targetTable.id && a.spec.kind === 'nonlinear_regression',
        );
        let analysisId: string;
        if (existingIdx !== -1) {
          const prev = next.analyses[existingIdx];
          analysisId = prev.id;
          next.analyses[existingIdx] = {
            ...prev,
            name: `Nonlinear Fit (${action.equationId})`,
            enabled: true,
            spec: {
              ...(prev.spec.kind === 'nonlinear_regression' ? prev.spec : { kind: 'nonlinear_regression' }),
              kind: 'nonlinear_regression',
              equationId: action.equationId,
              ciMethod: action.ciMethod ?? (prev.spec.kind === 'nonlinear_regression' ? prev.spec.ciMethod : 'profile_likelihood'),
              weighting: action.weighting ?? (prev.spec.kind === 'nonlinear_regression' ? prev.spec.weighting : 'none'),
              robustLoss: action.robustLoss ?? (prev.spec.kind === 'nonlinear_regression' ? prev.spec.robustLoss : 'none'),
              alpha: action.alpha ?? (prev.spec.kind === 'nonlinear_regression' ? prev.spec.alpha : 0.05),
            },
          };
        } else {
          analysisId = `an-ai-fit-${targetTable.id}-${action.equationId}`;
          let suffix = 2;
          while (next.analyses.some((a) => a.id === analysisId)) {
            analysisId = `an-ai-fit-${targetTable.id}-${action.equationId}-${suffix++}`;
          }
          const newNode: AnalysisNode = {
            id: analysisId,
            name: `Nonlinear Fit (${action.equationId})`,
            sourceId: targetTable.id,
            enabled: true,
            spec: {
              kind: 'nonlinear_regression',
              equationId: action.equationId,
              ciMethod: action.ciMethod ?? 'profile_likelihood',
              weighting: action.weighting ?? 'none',
              robustLoss: action.robustLoss ?? 'none',
              alpha: action.alpha ?? 0.05,
            },
          };
          next.analyses.push(newNode);
        }

        const plotIdx = next.plots.findIndex((p) => p.sourceId === targetTable.id);
        if (plotIdx !== -1) {
          const p = next.plots[plotIdx];
          if (!p.analysisIds.includes(analysisId)) {
            next.plots[plotIdx] = { ...p, analysisIds: [...p.analysisIds, analysisId] };
          }
        } else {
          next.plots.push(
            createDefaultPlotSpec({
              id: `plot-ai-${targetTable.id}`,
              name: `${targetTable.name} Fit`,
              sourceId: targetTable.id,
              kind: 'xy',
              analysisIds: [analysisId],
              xTitle: targetTable.xTitle ?? 'X',
              yTitle: targetTable.yTitle ?? 'Y',
            }),
          );
        }

        appliedActions.push(`Fitted ${action.equationId} on "${targetTable.name}"`);
        break;
      }
    }
  }

  const now = new Date().toISOString();
  const summary =
    validated.summary?.trim() ||
    `Applied ${appliedActions.length} AI patch action${appliedActions.length === 1 ? '' : 's'}: ${appliedActions.join('; ')}`;

  const provDraft: ProvenanceEntry = {
    id: `prov-ai-patch-${next.provenance.length + 1}`,
    timestamp: now,
    actor: 'agent',
    action: 'apply_ai_patch',
    channel: 'ai-patch',
    summary,
    details: {
      actionCount: validated.actions.length,
      ops: validated.actions.map((a) => a.op),
    },
  };
  const provEntry: ProvenanceEntry = {
    ...provDraft,
    scope: classifyProvenanceEntry(provDraft),
  };

  const withProv: SigCurveWorkspace = {
    ...next,
    updatedAt: now,
    provenance: [...next.provenance, provEntry],
  };

  const evaluated = evaluateWorkspace(withProv);
  const finalWorkspace: SigCurveWorkspace = {
    ...withProv,
    computedSnapshot: evaluated.snapshot,
  };

  return {
    workspace: finalWorkspace,
    summary,
    appliedActions,
  };
}
