import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  AnalysisSpecSchema,
  applyAllSafeIntegrityFixes,
  applyPlotPatch,
  auditStudyIntegrity,
  autoAnalyzeTable,
  buildLayoutScene,
  buildPlotScene,
  classifyProvenanceEntry,
  ColumnRepresentationSchema,
  compareModels,
  compileCustomEquation,
  countActiveExclusions,
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  DataTableSchema,
  EquationIdSchema,
  ErrorBarStyleSchema,
  evaluateAnalysisNode,
  evaluateGuardrails,
  evaluateWorkspace,
  fitNonlinear,
  generateWorkspaceMethodsSection,
  getAlgorithmSignature,
  getEffectiveCellValue,
  getMethodSignatureForAnalysis,
  getSummarySubcolumnLayout,
  interpolateUnknowns,
  isCellExcluded,
  isInferentialAnalysisSpec,
  isSummarySubcolumnFormat,
  listAlgorithmRegistry,
  listEquations,
  normalQuantile,
  normalizePaletteId,
  PaletteIdSchema,
  ParameterConstraintSchema,
  parseCensoredCellText,
  PostHocSpecSchema,
  proposeFigureCritique,
  removeCellAnnotation,
  RobustLossModeSchema,
  runScientificSelfTest,
  SIGCURVE_ENGINE_VERSION,
  StudyDesignSchema,
  tQuantile,
  TransformStepSchema,
  upsertCellAnnotation,
  validateStudyDesignForInference,
  WeightingModeSchema,
  type AnalysisNode,
  type AnalysisResult,
  type AnalysisSpec,
  type AutoAnalyzeOptions,
  type CellExclusion,
  type CellRef,
  type ColumnRepresentation,
  type ColumnTable,
  type ConfidenceIntervalMethod,
  type DataTable,
  type EquationDefinition,
  type EquationId,
  type ErrorBarStyle,
  type JournalPresetId,
  type LayoutPanel,
  type LayoutSpec,
  type MethodSignature,
  type NonlinearRegressionResult,
  type NonlinearRegressionSpec,
  type PaletteId,
  type ParameterConstraint,
  type PlotKind,
  type PlotSpec,
  type PostHocSpec,
  type RobustLossMode,
  type SceneDocument,
  type SigCurveWorkspace,
  type StudyDesign,
  type StudyIntegrityAudit,
  type TableKind,
  type TransformNode,
  type TransformStep,
  type WeightingMode,
  type XScaleMode,
  type XYTable,
} from '@sigcurve/stat-core';
import {
  applyAiPatchToWorkspace,
  autoDetectTidyMapping,
  buildFigureProvenanceMetadata,
  buildNotionDatabaseRowPayload,
  createDoseResponseWorkspace,
  dataTableToXlsxSheet,
  deserializeWorkspace,
  detectInstrumentFile,
  detectInstrumentFormat,
  ejectToPythonScript,
  ejectToRScript,
  encodeRgbaToPng,
  exportElnPackage,
  exportNotionMarkdown,
  exportReproducibleCodeBundle,
  exportSceneToEps,
  exportSceneToPdf,
  exportSceneToPng,
  exportSceneToSvg,
  exportSceneToTiff,
  exportWorkspaceToXlsx,
  getFixtureWorkspace,
  getJournalPreset,
  importFromNotionTable,
  importInstrumentToWorkspace,
  importPlateOrQpcr,
  importXlsxToWorkspace,
  parseAiPatchResponse,
  parseCsvGrid,
  parseLocaleNumber,
  pivotTidyCsvToPrismTable,
  publishNotionDatabaseRow,
  publishWorkspaceToNotion,
  rasterizeScene,
  readPrismArchive,
  readPzfx,
  serializeCsvGrid,
  serializeWorkspace,
  writePrismArchive,
  writePzfx,
  type ElnExportOptions,
  type ElnFormat,
  type InstrumentId,
  type NotionPlotAttachment,
  type TidyColumnMapping,
  type TidyTargetKind,
} from '@sigcurve/stat-data';
import { getMcpPrompt, listMcpPrompts } from './prompts.js';
import { listMcpResources, readMcpResource } from './resources.js';
import {
  assertAllowedOutputExtension,
  resolveCanonicalPath,
  resolveSafeWorkspacePath,
  writeFileAtomicSafe,
} from './security.js';
import {
  formatMcpClientDisplayName,
  type AgentPresencePayload,
  type WsBridgeBroadcaster,
  type WsBridgeEventType,
} from './ws-bridge.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const SERVER_NAME = 'sigcurve-mcp';
export const SERVER_VERSION = SIGCURVE_ENGINE_VERSION;

const ALLOWED_EXPORT_FILE_EXTENSIONS = [
  '.sigcurve.json',
  '.sigcurve',
  '.pzfx',
  '.prism',
  '.xlsx',
  '.csv',
  '.tsv',
] as const;

const ALLOWED_EXPORT_FIGURE_EXTENSIONS = ['.svg', '.pdf', '.eps', '.png', '.tif', '.tiff'] as const;

const ALLOWED_ELN_EXPORT_EXTENSIONS = [
  '.eln',
  '.zip',
  '.md',
  '.markdown',
  '.html',
  '.json',
  '.ipynb',
  '.qmd',
  '.tex',
] as const;

const ALLOWED_ELN_FORMATS = new Set<ElnFormat>([
  'notion',
  'obsidian',
  'benchling',
  'elabftw',
  'ro-crate-eln',
  'quarto',
  'jupyter',
  'latex',
]);

const ALLOWED_AXIS_SCALES = new Set(['linear', 'log10', 'log2', 'ln']);
const ALLOWED_EXPORT_FILE_FORMATS = new Set(['sigcurve', 'pzfx', 'prism', 'xlsx', 'csv', 'tsv']);
const ALLOWED_EXPORT_FIGURE_FORMATS = new Set(['svg', 'pdf', 'eps', 'png', 'tiff']);
const ROW_PRESERVING_TRANSFORM_KINDS = new Set<TransformStep['kind']>([
  'log10',
  'ln',
  'normalize_0_100',
  'baseline_subtract',
  'fold_change',
  'handle_censored',
]);

const ALLOWED_REPRO_BUNDLE_EXTENSIONS = ['.zip'] as const;

const MAX_UPDATE_SUBCOLUMN_INDEX = 256;
const MAX_UPDATE_ROW_INDEX = 100_000;

function parseBoundedDpi(raw: unknown, defaultDpi: number, minDpi: number, maxDpi: number): number {
  if (raw === undefined) return defaultDpi;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid DPI value: "${String(raw)}" (expected finite number between ${minDpi} and ${maxDpi})`);
  }
  return Math.max(minDpi, Math.min(maxDpi, n));
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export type SigCurveToolName =
  | 'workspace_info'
  | 'create_table'
  | 'update_cells'
  | 'import_file'
  | 'export_file'
  | 'toggle_exclusion'
  | 'apply_transform'
  | 'run_descriptive'
  | 'check_assumptions'
  | 'detect_outliers'
  | 'run_hypothesis_test'
  | 'run_anova_reml'
  | 'run_survival'
  | 'run_roc'
  | 'run_correlation_pca'
  | 'fit_curve'
  | 'compare_models'
  | 'interpolate_unknowns'
  | 'configure_plot'
  | 'compose_layout'
  | 'render_plot'
  | 'export_figure'
  | 'eject_code'
  | 'generate_methods'
  | 'run_self_test'
  | 'notion_publish'
  | 'auto_analyze_study'
  | 'audit_peer_review'
  | 'critique_and_fix_figure'
  | 'eln_export'
  | 'notion_publish_database_row'
  | 'notion_import'
  | 'copy_graph_style'
  | 'clone_family_template'
  | 'pivot_tidy_csv'
  | 'export_repro_bundle'
  | 'apply_ai_patch';

export interface McpToolDefinition {
  name: SigCurveToolName;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

const RAW_SIGCURVE_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  // --- Workspace & I/O (6) ---
  {
    name: 'workspace_info',
    description:
      'Inspect active SigCurve workspace metadata, tables, transforms, analyses, plots, layouts, exclusions, and diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        includeResults: { type: 'boolean', description: 'Include computed analysis summary (default false)' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'create_table',
    description:
      'Create any of the 8 Prism-compatible DataTable archetypes (xy, column, grouped, nested, contingency, survival, parts_of_whole, multiple_variables) in the active workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        table: {
          type: 'object',
          description: 'Full canonical DataTable object (see docs/FORMAT_SPEC.md).',
        },
        kind: {
          type: 'string',
          enum: ['xy', 'column', 'grouped', 'nested', 'contingency', 'survival', 'parts_of_whole', 'multiple_variables'],
          description: 'Table archetype when creating from shorthand arguments.',
        },
        id: { type: 'string', description: 'Optional stable table ID' },
        name: { type: 'string', description: 'Human-readable table title' },
        xValues: { type: 'array', items: { type: ['number', 'null'] } },
        xScale: { type: 'string', enum: ['linear', 'log10'], description: 'Explicit X-axis concentration scale for XY tables' },
        xTitle: { type: 'string', description: 'X-axis column title for XY tables' },
        xUnits: { type: 'string', description: 'Concentration / X-axis physical units (e.g. M, mM, uM, nM)' },
        yTitle: { type: 'string', description: 'Y-axis measurement title' },
        yUnits: { type: 'string', description: 'Y-axis measurement units' },
        design: { type: 'object', description: 'Optional OSI v2 design.v1 experimental unit & condition assignment metadata' },
        series: { type: 'array', description: 'XY series array' },
        columns: { type: 'array', description: 'Column / Contingency / MultipleVariables columns array' },
        groups: { type: 'array', description: 'Grouped or Nested groups array' },
        rowLabels: { type: 'array', items: { type: 'string' } },
        arms: { type: 'array', description: 'Survival arms array' },
        slices: { type: 'array', description: 'Parts-of-whole slices array' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'update_cells',
    description:
      'Batch-update numeric or string cells in an existing DataTable and re-evaluate the reactive DAG.',
    inputSchema: {
      type: 'object',
      properties: {
        tableId: { type: 'string', description: 'Target DataTable ID' },
        updates: {
          type: 'array',
          description: 'List of cell updates',
          items: {
            type: 'object',
            properties: {
              columnId: { type: 'string' },
              subcolumnIndex: { type: 'integer', minimum: 0 },
              rowIndex: { type: 'integer', minimum: 0 },
              value: { type: ['number', 'string', 'null'] },
            },
            required: ['columnId', 'rowIndex', 'value'],
          },
        },
      },
      required: ['tableId', 'updates'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'import_file',
    description:
      'Import a .sigcurve.json, .sigcurve, Prism .pzfx / .prism table import/export, Excel .xlsx, CSV/TSV, or raw bench instrument file (TapeStation CSV/XML, Qubit CSV, NanoDrop TSV, Seahorse XF, Incucyte, Bio-Rad CFX, QuantStudio qPCR, BioTek Gen5, SoftMax Pro, Tecan Magellan, BMG LABTECH) — or a built-in fixtureId — into the active workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Workspace-contained path to file to import' },
        fixtureId: { type: 'string', description: 'Optional built-in biomedical fixture ID (e.g., dose-response-4pl, nested-superplot)' },
        instrumentId: {
          type: 'string',
          enum: [
            'tapestation',
            'qubit',
            'nanodrop',
            'biorad_cfx',
            'quantstudio',
            'seahorse',
            'incucyte',
            'bmg',
            'biotek_gen5',
            'softmax_pro',
            'tecan_magellan',
          ],
          description: 'Optional bench instrument adapter override (auto-detected automatically when omitted)',
        },
        tableKind: {
          type: 'string',
          enum: ['xy', 'column', 'grouped', 'nested', 'contingency', 'survival', 'parts_of_whole', 'multiple_variables'],
          description: 'Optional table archetype hint for CSV/TSV/XLSX imports',
        },
        merge: { type: 'boolean', description: 'Append imported tables into active workspace instead of replacing (default false)' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'export_file',
    description:
      'Export or convert the active workspace (or a single table) atomically to .sigcurve.json, Prism .pzfx / .prism tables, .xlsx, .csv, or .tsv inside the workspace root.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Workspace-contained destination path' },
        format: {
          type: 'string',
          enum: ['sigcurve', 'pzfx', 'prism', 'xlsx', 'csv', 'tsv'],
          description: 'Output format (auto-inferred from filePath extension if omitted)',
        },
        tableId: { type: 'string', description: 'Specific table ID for single-table CSV/TSV export' },
        stripComputedSnapshot: { type: 'boolean', description: 'Strip cached DAG snapshot for clean Git diffs (default false)' },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'toggle_exclusion',
    description:
      'Non-destructively exclude or restore a cell observation with recorded audit rationale and source (manual, rout, grubbs). Raw values are never deleted.',
    inputSchema: {
      type: 'object',
      properties: {
        tableId: { type: 'string' },
        columnId: { type: 'string' },
        subcolumnIndex: { type: 'integer', minimum: 0 },
        rowIndex: { type: 'integer', minimum: 0 },
        active: { type: 'boolean', description: 'Explicit active state; toggles existing state if omitted' },
        source: { type: 'string', enum: ['manual', 'rout', 'grubbs'] },
        reason: { type: 'string' },
        ruleDetail: { type: 'string' },
      },
      required: ['tableId', 'columnId', 'rowIndex'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // --- Transforms & Statistics (9) ---
  {
    name: 'apply_transform',
    description:
      'Add and evaluate a reactive TransformNode (log10, ln, normalize_0_100, baseline_subtract, fold_change, ddCt, prune_rows, formula_col, handle_censored) chained from a table or upstream transform.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        sourceId: { type: 'string', description: 'Upstream table or transform ID (defaults to first table)' },
        steps: { type: 'array', items: { type: 'object' }, description: 'Ordered TransformStep[] list' },
      },
      required: ['steps'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'run_descriptive',
    description:
      'Compute descriptive statistics (mean, SD, SEM, median, IQR, 95% CI, geometric mean/SD factor, CV%, skewness, kurtosis) on a table.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        columnIds: { type: 'array', items: { type: 'string' } },
        alpha: { type: 'number' },
        ciLevel: { type: 'number' },
        confidenceLevel: { type: 'number' },
        saveAnalysis: { type: 'boolean', description: 'Persist AnalysisNode in workspace (default false)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'check_assumptions',
    description:
      'Run normality (Shapiro-Wilk AS R94, D-Agostino-Pearson K², Anderson-Darling A², lognormality AICc) and homoscedasticity (Brown-Forsythe, Levene, Bartlett) diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        columnIds: { type: 'array', items: { type: 'string' } },
        alpha: { type: 'number' },
        tests: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['shapiro_wilk', 'dagostino_pearson', 'anderson_darling', 'lognormality', 'brown_forsythe', 'levene', 'bartlett'],
          },
        },
        saveAnalysis: { type: 'boolean' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'detect_outliers',
    description:
      'Detect outliers via Motulsky-Brown ROUT (Q% FDR) or Grubbs ESD, optionally recording non-destructive exclusions.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        method: { type: 'string', enum: ['rout', 'grubbs'] },
        qPercent: { type: 'number', description: 'ROUT Q% threshold (default 1.0)' },
        alpha: { type: 'number', description: 'Grubbs alpha (default 0.05)' },
        columnIds: { type: 'array', items: { type: 'string' } },
        autoExclude: { type: 'boolean', description: 'Record flagged outliers as non-destructive CellExclusion entries (default false)' },
        saveAnalysis: { type: 'boolean', description: 'Persist Outliers AnalysisNode in workspace (default false; all runs logged to Attempt Ledger)' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'run_hypothesis_test',
    description:
      'Run 1-sample (one_sample_t, wilcoxon_signed_rank), 2-sample (student_t, welch_t, paired_t, ratio_paired_t, mann_whitney, wilcoxon_signed_rank), or contingency (fisher_exact, chi_square, chi_square_trend with Baptista-Pike exact OR CI) hypothesis tests.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        kind: { type: 'string', enum: ['one_sample_test', 'two_sample_test', 'contingency'] },
        method: { type: 'string' },
        groupAId: { type: 'string', description: 'Group ID for A. Defaults to the first group other than B.' },
        groupBId: { type: 'string', description: 'Group ID for B. Defaults to the first group other than A.' },
        columnIds: { type: 'array', items: { type: 'string' } },
        hypotheticalMean: { type: 'number' },
        tail: {
          type: 'string',
          enum: ['two_sided', 'greater', 'less'],
          description:
            'Direction of the test. For student_t, welch_t and mann_whitney, greater means A > B. The paired methods (paired_t, ratio_paired_t, wilcoxon_signed_rank) subtract A from B, so there greater means B > A. For one-sample tests, greater means above hypotheticalMean.',
        },
        continuityCorrection: { type: 'boolean' },
        zeroHandling: { type: 'string', enum: ['wilcoxon', 'pratt'] },
        alpha: { type: 'number' },
        confidenceLevel: { type: 'number' },
        ciMethod: { type: 'string', enum: ['baptista_pike', 'woolf'] },
        yatesCorrection: { type: 'boolean' },
        design: { type: 'object', description: 'Optional OSI v2 design.v1 metadata (source="user_confirmed" required for p-values when supplied)' },
        saveAnalysis: { type: 'boolean', description: 'Persist AnalysisNode in workspace (default true; all runs logged to Attempt Ledger)' },
      },
      required: ['kind', 'method'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'run_anova_reml',
    description:
      'Run 1-way ANOVA (ordinary, welch, brown_forsythe, rm_one_way, kruskal_wallis, friedman), Type III 2-way ANOVA, REML mixed-effects for missing RM cells (Satterthwaite df), or Nested t-test / Nested 1-way ANOVA with any of the 9 post-hoc methods.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        kind: { type: 'string', enum: ['one_way_anova', 'two_way_anova', 'reml_mixed', 'nested_model'] },
        method: { type: 'string' },
        design: { type: 'string', enum: ['one_way_rm', 'two_way_rm_row', 'two_way_rm_column', 'two_way_rm_both'] },
        sphericityCorrection: { type: 'string', enum: ['none', 'geisser_greenhouse', 'huynh_feldt'] },
        dfMethod: { type: 'string', enum: ['satterthwaite', 'geisser_greenhouse'] },
        columnIds: { type: 'array', items: { type: 'string' } },
        postHoc: {
          type: 'object',
          description: 'Optional PostHocSpec (method, family, controlGroupId, selectedPairs, alpha, fdrQ)',
          properties: {
            method: {
              type: 'string',
              enum: [
                'tukey',
                'dunnett',
                'sidak',
                'bonferroni',
                'holm_sidak',
                'fisher_lsd',
                'games_howell',
                'dunnett_t3',
                'dunn',
                'bh_fdr',
                'bky_fdr',
              ],
            },
            family: {
              type: 'string',
              enum: ['all_pairs', 'vs_control', 'selected_pairs', 'within_rows', 'within_columns', 'full_matrix'],
            },
            controlGroupId: { type: 'string' },
            selectedPairs: {
              type: 'array',
              items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 },
            },
            alpha: { type: 'number' },
            fdrQ: { type: 'number' },
          },
          required: ['method'],
          additionalProperties: false,
        },
        alpha: { type: 'number' },
        confidenceLevel: { type: 'number' },
        studyDesign: { type: 'object', description: 'Optional OSI v2 design.v1 metadata (source="user_confirmed" required for p-values when supplied)' },
        saveAnalysis: { type: 'boolean', description: 'Persist AnalysisNode in workspace (default true; all runs logged to Attempt Ledger)' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'run_survival',
    description:
      'Run Kaplan-Meier survival analysis with Greenwood SE, asymmetric log-log 95% CIs, Brookmeyer-Crowley median CI, risk table, Log-rank / Gehan-Breslow-Wilcoxon comparison, and Mantel-Haenszel & Log-rank Hazard Ratios.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        comparisonTest: { type: 'string', enum: ['log_rank', 'gehan_breslow_wilcoxon', 'log_rank_trend'] },
        ciType: { type: 'string', enum: ['log_log', 'asymptotic'] },
        alpha: { type: 'number' },
        confidenceLevel: { type: 'number' },
        riskTableTimes: { type: 'array', items: { type: 'number' } },
        trendScores: { type: 'array', items: { type: 'number' } },
        saveAnalysis: { type: 'boolean' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'run_roc',
    description:
      'Compute ROC curve, trapezoidal AUC, exact DeLong or Hanley-McNeil SE & 2-curve AUC comparison, Wilson sensitivity/specificity CIs, and Youden J optimal cutoff.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        controlColumnId: { type: 'string' },
        caseColumnId: { type: 'string' },
        curves: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              controlColumnId: { type: 'string' },
              caseColumnId: { type: 'string' },
            },
            required: ['id', 'name', 'controlColumnId', 'caseColumnId'],
            additionalProperties: false,
          },
        },
        seMethod: { type: 'string', enum: ['delong', 'hanley_mcneil'] },
        direction: { type: 'string', enum: ['higher_is_positive', 'lower_is_positive', 'auto'] },
        alpha: { type: 'number' },
        saveAnalysis: { type: 'boolean', description: 'Persist AnalysisNode in workspace (default true)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'run_correlation_pca',
    description:
      'Compute Pearson / Spearman / Kendall correlation matrices (with optional BH-FDR) or SVD PCA eigenvalues, scores, and loadings.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        kind: { type: 'string', enum: ['correlation', 'pca'] },
        method: { type: 'string', enum: ['pearson', 'spearman', 'kendall'] },
        columnIds: { type: 'array', items: { type: 'string' } },
        fdrAdjust: { type: 'boolean' },
        standardize: { type: 'boolean' },
        maxComponents: { type: 'integer', minimum: 1 },
        groupColumnId: { type: 'string' },
        alpha: { type: 'number' },
        saveAnalysis: { type: 'boolean' },
      },
      required: ['kind'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // --- Nonlinear Regression (3) ---
  {
    name: 'fit_curve',
    description:
      'Fit a nonlinear regression curve (4PL, 5PL, Michaelis-Menten, binding, decay, growth, Deming, or safe AST custom expression) using QR-scaled multi-start Levenberg-Marquardt with asymmetric profile-likelihood 95% CIs.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional AnalysisNode ID' },
        name: { type: 'string' },
        sourceId: { type: 'string', description: 'Target XY table or transform ID' },
        equationId: { type: 'string', description: 'Equation ID (e.g., log_inhibitor_4pl, log_agonist_4pl, asymmetric_5pl, michaelis_menten, one_phase_decay, custom)' },
        customExpression: { type: 'string', description: 'Safe AST expression when equationId="custom"' },
        seriesIds: { type: 'array', items: { type: 'string' } },
        constraints: {
          type: 'object',
          description: 'Map of parameter name -> ParameterConstraint',
          additionalProperties: {
            type: 'object',
            properties: {
              mode: { type: 'string', enum: ['free', 'fixed', 'shared', 'bounded'] },
              value: { type: 'number' },
              min: { type: 'number' },
              max: { type: 'number' },
              initialGuess: { type: 'number' },
            },
            required: ['mode'],
            additionalProperties: false,
          },
        },
        weighting: { type: 'string', enum: ['none', '1/Y', '1/Y2', '1/X', '1/X2', '1/SD2'] },
        robustLoss: { type: 'string', enum: ['none', 'lorentzian', 'huber', 'tukey'] },
        routQPercent: { type: 'number' },
        ciMethod: { type: 'string', enum: ['profile_likelihood', 'asymptotic'] },
        alpha: { type: 'number' },
        confidenceLevel: { type: 'number' },
        compareWith: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['null_equation', 'shared_parameters'] },
            nullEquationId: { type: 'string' },
            sharedParams: { type: 'array', items: { type: 'string' } },
            method: { type: 'string', enum: ['extra_ss_f', 'aicc'] },
          },
          required: ['mode'],
          additionalProperties: false,
        },
        interpolateUnknowns: {
          type: 'object',
          properties: {
            direction: { type: 'string', enum: ['x_from_y', 'y_from_x'] },
            values: { type: 'array', items: { type: 'number' } },
          },
          required: ['direction', 'values'],
          additionalProperties: false,
        },
        demingVarianceRatio: { type: 'number' },
        includeArrays: { type: 'boolean', description: 'Include full curvePoints and per-point residuals arrays in tool response (default false for compact summary)' },
        saveAnalysis: { type: 'boolean', description: 'Persist AnalysisNode in workspace (default true)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'compare_models',
    description:
      'Compare two nonlinear models (e.g., 3PL vs 4PL, or shared vs separate IC50) via exact extra sum-of-squares F-test and AICc Akaike weights.',
    inputSchema: {
      type: 'object',
      properties: {
        analysisId: { type: 'string' },
        sourceId: { type: 'string' },
        nullEquationId: { type: 'string', description: 'Simpler / null equation ID (e.g., log_inhibitor_3pl)' },
        altEquationId: { type: 'string', description: 'Alternative equation ID (e.g., log_inhibitor_4pl)' },
        customExpression: { type: 'string' },
        nullCustomExpression: { type: 'string' },
        altCustomExpression: { type: 'string' },
        seriesId: { type: 'string' },
        method: { type: 'string', enum: ['extra_ss_f', 'aicc'] },
        weighting: { type: 'string', enum: ['none', '1/Y', '1/Y2', '1/X', '1/X2', '1/SD2'] },
        robustLoss: { type: 'string', enum: ['none', 'lorentzian', 'huber', 'tukey'] },
        constraints: { type: 'object' },
        routQPercent: { type: 'number' },
        alpha: { type: 'number' },
        confidenceLevel: { type: 'number' },
      },
      required: ['nullEquationId', 'altEquationId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'interpolate_unknowns',
    description:
      'Interpolate unknown X from observed Y (or Y from X) with confidence intervals using a fitted nonlinear regression analysis.',
    inputSchema: {
      type: 'object',
      properties: {
        analysisId: { type: 'string', description: 'Existing nonlinear_regression AnalysisNode ID (defaults to first NLReg analysis)' },
        seriesId: { type: 'string' },
        direction: { type: 'string', enum: ['x_from_y', 'y_from_x'] },
        values: { type: 'array', items: { type: 'number' } },
        alpha: { type: 'number' },
        confidenceLevel: { type: 'number' },
      },
      required: ['direction', 'values'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // --- Figures & Multimodal Vision (4) ---
  {
    name: 'configure_plot',
    description:
      'Create or update a publication PlotSpec (representation defaults to points_mean_sd, physical mm size, colorblind-safe Okabe-Ito palette, axes, brackets, SuperPlot/Survival options).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        title: { type: 'string' },
        sourceId: { type: 'string' },
        kind: {
          type: 'string',
          enum: ['xy', 'column', 'grouped', 'superplot', 'survival', 'roc', 'contingency', 'parts_of_whole', 'heatmap', 'pca_biplot', 'qq'],
        },
        analysisIds: { type: 'array', items: { type: 'string' } },
        representation: {
          type: 'string',
          enum: ['points_mean_sd', 'points_mean_sem', 'points_median_iqr', 'bar_points_sd', 'bar_points_sem', 'bar_only', 'box_points', 'violin_points', 'raincloud', 'superplot', 'before_after'],
        },
        errorBar: { type: 'string', enum: ['sd', 'sem', 'ci95', 'iqr', 'range', 'none'] },
        palette: {
          type: 'string',
          enum: ['okabe_ito', 'okabe-ito', 'viridis', 'nature_npg', 'nature-npg', 'science_aaas', 'science-aaas', 'lancet', 'prism_classic', 'prism-classic', 'tol_bright', 'tol-bright', 'grayscale', 'custom'],
        },
        journalPreset: { type: 'string' },
        widthMm: { type: 'number' },
        heightMm: { type: 'number' },
        xTitle: { type: 'string' },
        yTitle: { type: 'string' },
        xScale: { type: 'string', enum: ['linear', 'log10', 'log2', 'ln'] },
        yScale: { type: 'string', enum: ['linear', 'log10', 'log2', 'ln'] },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'compose_layout',
    description:
      'Create or update a Multi-Panel Figure Composer LayoutSpec artboard referencing live workspace PlotSpecs with exact physical-mm journal presets.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        journalPreset: { type: 'string', description: 'e.g. nature-2col, cell-2col, science-2col, pnas-2col, elife-2col' },
        widthMm: { type: 'number' },
        heightMm: { type: 'number' },
        plotIds: { type: 'array', items: { type: 'string' }, description: 'Convenience auto-grid panel placement for plot IDs' },
        panels: {
          type: 'array',
          description: 'Explicit LayoutPanel[] placements',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              plotId: { type: 'string' },
              label: { type: 'string' },
              xMm: { type: 'number' },
              yMm: { type: 'number' },
              widthMm: { type: 'number' },
              heightMm: { type: 'number' },
            },
            required: ['id', 'plotId', 'label', 'xMm', 'yMm', 'widthMm', 'heightMm'],
            additionalProperties: false,
          },
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'render_plot',
    description:
      'Render a PlotSpec or multi-panel LayoutSpec using the pure-TS headless software rasterizer. Under OSI Summary-Only privacy (default), saves the PNG artifact inside the workspace and omits inline image pixels until hash-bound approval (`approvedSha256`) or open_local_default tier is enabled.',
    inputSchema: {
      type: 'object',
      properties: {
        plotId: { type: 'string', description: 'PlotSpec ID (defaults to first plot; auto-creates default plot if workspace has none)' },
        layoutId: { type: 'string', description: 'Optional LayoutSpec ID to render a multi-panel figure' },
        dpi: { type: 'number', description: 'Raster DPI (72..1200, default 150 for fast crisp AI vision)' },
        outPath: { type: 'string', description: 'Optional workspace-contained PNG output path' },
        approvedSha256: { type: 'string', description: 'Optional hash-bound human approval SHA-256 unlocking inline image/png emission under Summary-Only privacy (requires out-of-band human grant or humanApprovalToken)' },
        humanApprovalToken: { type: 'string', description: 'Optional out-of-band HMAC-SHA256 human approval token matching SIGCURVE_HUMAN_APPROVAL_SECRET for approvedSha256' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'export_figure',
    description:
      'Export a PlotSpec or LayoutSpec atomically to Illustrator-clean Layered SVG, Vector PDF 1.4, PostScript Level 2 EPS, or 300/600/1200 DPI PNG/TIFF inside the workspace root.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Workspace-contained output path' },
        format: { type: 'string', enum: ['svg', 'pdf', 'eps', 'png', 'tiff'] },
        plotId: { type: 'string' },
        layoutId: { type: 'string' },
        dpi: { type: 'number', description: 'Raster DPI for PNG/TIFF (72..1200, default 300)' },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // --- Reproducibility & Notion ELN (4) ---
  {
    name: 'eject_code',
    description:
      'Compile the active workspace table, analysis, and figure into a standalone reproducible R (ggplot2 + ggprism + drc/emmeans/survival) or Python (matplotlib + scipy/statsmodels/lifelines) script.',
    inputSchema: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['r', 'python', 'both'] },
        tableId: { type: 'string' },
        analysisId: { type: 'string' },
        plotId: { type: 'string' },
        outPath: { type: 'string', description: 'Optional workspace-contained output file path (.R or .py)' },
      },
      required: ['language'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'generate_methods',
    description:
      'Generate accurate, journal-ready statistical Methods prose citing exact test specifications, alpha, multiplicity adjustments, exclusions, and n.',
    inputSchema: {
      type: 'object',
      properties: {
        analysisId: { type: 'string', description: 'Optional specific analysis ID' },
        softwareVersion: { type: 'string' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'run_self_test',
    description:
      'Run SigCurve deterministic NIST StRD + R/SciPy golden numerical verification battery directly on the active engine, returning algorithmRegistryCount and a deterministic SHA-256 validation certificate digest.',
    inputSchema: {
      type: 'object',
      properties: {
        categories: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['nist_strd', 'nlreg_pharma', 'math_distributions', 'biostatistics'],
          },
          description: 'Optional subset of self-test categories to filter',
        },
        includeExtendedStats: {
          type: 'boolean',
          description: 'Include extended biostatistics checks (default true)',
        },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'notion_publish',
    description:
      'Export Notion Markdown/LaTeX locally (mode="export") or publish a rich Notion ELN page + multipart PNG figures to https://api.notion.com using NOTION_TOKEN or SIGCURVE_NOTION_TOKEN env vars (mode="publish").',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['export', 'publish'], description: 'Default "export" (offline-safe) unless target page/database is supplied' },
        title: { type: 'string' },
        notes: { type: 'string' },
        embedUrl: { type: 'string' },
        parentPageId: { type: 'string' },
        databaseId: { type: 'string' },
        appendToPageId: { type: 'string' },
        includePlots: { type: 'boolean', description: 'Render and attach PNG plots when publishing (default true)' },
        tokenEnvVar: {
          type: 'string',
          enum: ['NOTION_TOKEN', 'SIGCURVE_NOTION_TOKEN'],
          description: 'Environment variable storing Notion integration token (never pass raw secret in arguments)',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },

  // --- Agentic Science & Multi-ELN (6) ---
  {
    name: 'auto_analyze_study',
    description:
      'Run deterministic assumption-aware autoAnalyzeTable() on a table to select the optimal statistical test or nonlinear curve fit and publication plot, optionally applying it atomically to the workspace and broadcasting a live :47841 update.',
    inputSchema: {
      type: 'object',
      properties: {
        tableId: { type: 'string', description: 'Target table ID (defaults to first table in workspace)' },
        apply: {
          type: 'boolean',
          description: 'Apply chosen analysis & optimal publication plot to active workspace and broadcast live WS update (default true)',
        },
        alpha: { type: 'number', description: 'Significance threshold alpha (default 0.05)' },
        preferNonparametric: { type: 'boolean', description: 'Prefer rank-based nonparametric inference when applicable' },
        intent: {
          type: 'string',
          enum: ['auto', 'roc', 'dose_response', 'regression', 'pca', 'correlation'],
          description: 'Optional analytical intent hint (default "auto")',
        },
        routQPercent: { type: 'number', description: 'ROUT outlier Q% screening threshold (default 1.0)' },
        journalPreset: { type: 'string', description: 'Optional journal figure preset (e.g. nature-1col, nature-2col, cell-1col)' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'audit_peer_review',
    description:
      'Run Reviewer #2 pre-submission study integrity audit (auditStudyIntegrity: 0-100 score, Grade A-F across 10 journal criteria) and optionally apply all safe automated fixes.',
    inputSchema: {
      type: 'object',
      properties: {
        applySafeFixes: {
          type: 'boolean',
          description: 'Automatically apply safe Reviewer #2 fixes (bar-only upgrade, colorblind palette, mismatched test fixes) and re-evaluate workspace (default false)',
        },
        minScore: {
          type: 'number',
          description: 'Target minimum score threshold for pass/fail gate reporting (default 80)',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'critique_and_fix_figure',
    description:
      'Run programmatic figure layout critique (proposeFigureCritique) on a PlotSpec SceneDocument, optionally apply plotPatch fixes, and return native multimodal before/after image/png visual confirmation blocks.',
    inputSchema: {
      type: 'object',
      properties: {
        plotId: { type: 'string', description: 'Target PlotSpec ID (defaults to first workspace plot)' },
        applyFixes: {
          type: 'boolean',
          description: 'Apply proposed plotPatch fixes to the workspace PlotSpec and push live WS update (default false)',
        },
        issueIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional subset of critique issue IDs to apply when applyFixes=true (applies all safe fixes if omitted)',
        },
        includeVisualConfirmation: {
          type: 'boolean',
          description: 'Include rendered before (and after when applyFixes=true) image/png blocks for AI visual QA when privacy tier allows (default true)',
        },
        approvedSha256: {
          type: 'string',
          description: 'Optional hash-bound approval SHA-256 unlocking inline image/png emission under Summary-Only privacy (requires out-of-band human grant or humanApprovalToken)',
        },
        humanApprovalToken: {
          type: 'string',
          description: 'Optional out-of-band HMAC-SHA256 human approval token matching SIGCURVE_HUMAN_APPROVAL_SECRET for approvedSha256',
        },
        dpi: { type: 'number', description: 'Raster DPI for visual confirmation PNGs (72..300, default 120)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'eln_export',
    description:
      'Export the active workspace to Notion, Obsidian Vault, Benchling, eLabFTW, open-standard RO-Crate 1.1 .eln ZIP archive, Quarto (.qmd), Jupyter (.ipynb), or Overleaf LaTeX (.tex), either returning structured payload or writing safely inside the workspace root.',
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['notion', 'obsidian', 'benchling', 'elabftw', 'ro-crate-eln', 'ro-crate', 'quarto', 'jupyter', 'latex'],
          description: 'Target ELN / reproducible publishing format',
        },
        outPath: {
          type: 'string',
          description: 'Optional workspace-contained output file path; returns structured payload in memory when omitted',
        },
        writeAttachments: {
          type: 'boolean',
          description: 'When outPath is set, also write sidecar bundle attachments (SVG/PNG/JSON) safely next to outPath (default true)',
        },
        title: { type: 'string' },
        notes: { type: 'string' },
        author: { type: 'string' },
        plotId: { type: 'string' },
        layoutId: { type: 'string' },
        quartoEngine: { type: 'string', enum: ['r', 'python', 'both'] },
        embedUrl: { type: 'string' },
        notionDatabaseId: { type: 'string' },
        includePng: { type: 'boolean' },
        pngDpi: { type: 'number' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['format'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'notion_publish_database_row',
    description:
      'Publish a structured experiment row (Assay Type, Headline Metric, Primary p-value, Sample Size, Integrity/Assumptions) + statistical tables + Methods + collapsible R/Python code + multipart PNG figures directly to a Notion Database using $NOTION_TOKEN.',
    inputSchema: {
      type: 'object',
      properties: {
        databaseId: { type: 'string', description: '32-hex Notion Database UUID' },
        title: { type: 'string' },
        notes: { type: 'string' },
        embedUrl: { type: 'string' },
        titlePropertyName: { type: 'string', description: 'Database title property name (default "Name")' },
        includePlots: { type: 'boolean', description: 'Render and multipart-upload PNG figures (default true)' },
        includeCodeToggles: { type: 'boolean', description: 'Include collapsible R and Python code toggles (default true)' },
        dryRun: {
          type: 'boolean',
          description: 'Build and validate the Notion Database Row payload locally without network requests or NOTION_TOKEN (default false)',
        },
        tokenEnvVar: {
          type: 'string',
          enum: ['NOTION_TOKEN', 'SIGCURVE_NOTION_TOKEN'],
          description: 'Environment variable storing Notion integration token (never pass raw secret in arguments)',
        },
      },
      required: ['databaseId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'notion_import',
    description:
      'Import a Notion Markdown pipe-table or Notion Database Query JSON (inline string/object or workspace-contained filePath) directly into the active SigCurve workspace as a schema-valid DataTable.',
    inputSchema: {
      type: 'object',
      properties: {
        input: {
          type: ['string', 'object'],
          description: 'Raw Notion Markdown pipe-table string or Notion Database Query JSON string/object',
        },
        filePath: {
          type: 'string',
          description: 'Optional workspace-contained .md or .json file containing Notion table data',
        },
        tableName: { type: 'string', description: 'Override imported DataTable name' },
        tableId: { type: 'string', description: 'Override imported DataTable ID' },
        preferredKind: {
          type: 'string',
          enum: ['auto', 'xy', 'column', 'multiple_variables'],
          description: 'Optional target DataTable archetype (default "auto")',
        },
        replaceWorkspace: {
          type: 'boolean',
          description: 'Replace active workspace with a fresh workspace containing only the imported table (default false)',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },

  // --- Style Copy, Tidy R/Python Pivot, Repro Bundle & AI Subscriptions (5) ---
  {
    name: 'copy_graph_style',
    description:
      'Style Copy — copy visual style attributes (palette, representation, error bars, journal dimensions, typography, legend, axis grid/ticks, bracket & series styles) from a source plotId onto a target plotId or "all" workspace plots.',
    inputSchema: {
      type: 'object',
      properties: {
        sourcePlotId: {
          type: 'string',
          description: 'Source PlotSpec ID to copy style from (defaults to first plot in workspace)',
        },
        plotId: {
          type: 'string',
          description: 'Alias for sourcePlotId when copying from a specific plot',
        },
        targetPlotId: {
          type: 'string',
          description: 'Target PlotSpec ID or "all" to apply copied style across all other plots (default "all")',
        },
        includeDimensions: {
          type: 'boolean',
          description: 'Copy widthMm, heightMm, and journalPreset (default true)',
        },
        includeAxisFormatting: {
          type: 'boolean',
          description: 'Copy axis grid, minor ticks, and tick format while keeping target axis titles/scales (default true)',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'clone_family_template',
    description:
      'Duplicate a Prism DataTable and its entire linked family (chained transforms, linked analyses, and linked plots with remapped IDs) onto a new table template, optionally clearing cell values for a fresh plate.',
    inputSchema: {
      type: 'object',
      properties: {
        tableId: {
          type: 'string',
          description: 'Source DataTable ID to clone (defaults to first table in workspace)',
        },
        newTableName: {
          type: 'string',
          description: 'Optional display name for the cloned table (defaults to "<source> (Copy)")',
        },
        clearData: {
          type: 'boolean',
          description: 'Clear cell measurement values in the cloned table while preserving table headers/structure for a new plate (default false)',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'pivot_tidy_csv',
    description:
      'Auto-detect and pivot a tidy long-format R/pandas CSV (inline csvText or workspace-contained filePath) into a Prism xy, column, grouped, or nested (SuperPlot) DataTable in the active workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        csvText: {
          type: 'string',
          description: 'Inline tidy long-format CSV/TSV text',
        },
        filePath: {
          type: 'string',
          description: 'Workspace-contained path to a tidy CSV/TSV file',
        },
        targetKind: {
          type: 'string',
          enum: ['xy', 'column', 'grouped', 'nested'],
          description: 'Override auto-detected Prism DataTable archetype',
        },
        valueColumn: { type: 'string', description: 'Override numeric response/value column header' },
        groupColumn: { type: 'string', description: 'Override group/treatment/series column header' },
        xOrRowColumn: { type: 'string', description: 'Override numeric X (xy) or row factor (grouped) column header' },
        batchOrReplicateColumn: {
          type: 'string',
          description: 'Override donor/batch/replicate column header (for nested SuperPlots or replicates)',
        },
        tableName: { type: 'string', description: 'Optional display name for the pivoted table' },
        tableId: { type: 'string', description: 'Optional stable table ID override' },
        replaceWorkspace: {
          type: 'boolean',
          description: 'Replace active workspace with a fresh workspace containing the pivoted table (default false)',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'export_repro_bundle',
    description:
      'Export a self-contained, self-verifying reproducible .zip archive (data.csv, analysis.R, analysis.py, results.json, verify_repro.py, requirements.txt, SHA256SUMS.txt, figure.svg, methods.txt, run_batch.sh, README_REPRODUCE.md, workspace.sigcurve.json) safely inside workspace root or as base64.',
    inputSchema: {
      type: 'object',
      properties: {
        outPath: {
          type: 'string',
          description: 'Optional workspace-contained output .zip path (returns base64 archive when omitted)',
        },
        filePath: {
          type: 'string',
          description: 'Alias for outPath',
        },
        tableId: { type: 'string' },
        analysisId: { type: 'string' },
        plotId: { type: 'string' },
        layoutId: { type: 'string' },
        title: { type: 'string' },
        author: { type: 'string' },
        includeWorkspaceJson: {
          type: 'boolean',
          description: 'Include canonical workspace.sigcurve.json template inside the bundle (default true)',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'apply_ai_patch',
    description:
      'Validate and apply a structured AI JSON patch (sigcurve-patch-v1 from Claude.ai, ChatGPT, Gemini, or local Ollama) to the active workspace using strict allow-list validation and live :47841 canvas sync.',
    inputSchema: {
      type: 'object',
      properties: {
        rawText: {
          type: 'string',
          description: 'Raw AI reply text containing a fenced JSON patch or raw JSON string',
        },
        patch: {
          type: 'object',
          description: 'Structured sigcurve-patch-v1 JSON object (alternative to rawText)',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
] as const;

function closeJsonSchemaObjects(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...node };
  if (out.properties && typeof out.properties === 'object' && !Array.isArray(out.properties)) {
    const nextProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out.properties as Record<string, unknown>)) {
      nextProps[k] =
        v && typeof v === 'object' && !Array.isArray(v)
          ? closeJsonSchemaObjects(v as Record<string, unknown>)
          : v;
    }
    out.properties = nextProps;
    if (out.additionalProperties === undefined) {
      out.additionalProperties = false;
    }
  }
  if (out.items && typeof out.items === 'object' && !Array.isArray(out.items)) {
    out.items = closeJsonSchemaObjects(out.items as Record<string, unknown>);
  }
  if (
    out.additionalProperties &&
    typeof out.additionalProperties === 'object' &&
    !Array.isArray(out.additionalProperties)
  ) {
    out.additionalProperties = closeJsonSchemaObjects(
      out.additionalProperties as Record<string, unknown>,
    );
  }
  return out;
}

// Ensure every MCP tool advertises a strictly closed inputSchema (`additionalProperties: false`),
// including nested object schemas that declare `properties`.
export const SIGCURVE_TOOL_DEFINITIONS: readonly McpToolDefinition[] =
  RAW_SIGCURVE_TOOL_DEFINITIONS.map((def) => ({
    ...def,
    inputSchema: {
      ...closeJsonSchemaObjects(def.inputSchema),
      additionalProperties: false,
    },
  }));

const TOOL_DEFINITION_BY_NAME = new Map<string, McpToolDefinition>(
  SIGCURVE_TOOL_DEFINITIONS.map((def) => [def.name, def]),
);

function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2]![j - 2]! + 1);
      }
      dp[i]![j] = val;
    }
  }
  return dp[m]![n]!;
}

export class ClosedSchemaValidationError extends Error {
  readonly code: 'UNKNOWN_ARGUMENT' | 'NOT_FOUND';
  readonly tool: string;
  readonly unknownArguments: string[];
  readonly didYouMean: string[];
  constructor(
    code: 'UNKNOWN_ARGUMENT' | 'NOT_FOUND',
    tool: string,
    message: string,
    unknownArguments: string[] = [],
    didYouMean: string[] = [],
  ) {
    super(message);
    this.name = 'ClosedSchemaValidationError';
    this.code = code;
    this.tool = tool;
    this.unknownArguments = unknownArguments;
    this.didYouMean = didYouMean;
  }
}

export class PolicyRefusalError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'PolicyRefusalError';
    this.code = code;
    this.details = details;
  }
}

function findBestKeyMatch(unk: string, allowedKeys: readonly string[]): string | undefined {
  const unkLower = unk.toLowerCase();
  let bestKey: string | undefined;
  let bestDist = 4;
  for (const candidate of allowedKeys) {
    const dist = damerauLevenshtein(unkLower, candidate.toLowerCase());
    if (dist < bestDist) {
      bestDist = dist;
      bestKey = candidate;
    }
  }
  if (bestKey) return bestKey;

  if (unkLower.length >= 4) {
    let prefixKey: string | undefined;
    let prefixDiff = Number.POSITIVE_INFINITY;
    for (const candidate of allowedKeys) {
      const cl = candidate.toLowerCase();
      if (cl.startsWith(unkLower) || (cl.length >= 4 && unkLower.startsWith(cl))) {
        const diff = Math.abs(cl.length - unkLower.length);
        if (diff < prefixDiff) {
          prefixDiff = diff;
          prefixKey = candidate;
        }
      }
    }
    if (prefixKey) return prefixKey;
  }
  return undefined;
}

interface NestedUnknownHit {
  path: string;
  suggestion?: string;
}

const NESTED_ALLOWED_KEYS = {
  studyDesign: ['schemaVersion', 'experimentalUnit', 'unitVsCondition', 'source', 'samples'],
  studyDesignSample: [
    'sampleId',
    'unitId',
    'condition',
    'batch',
    'cage',
    'timepoint',
    'technicalRepOf',
    'role',
    'exclusionReason',
  ],
  postHoc: ['method', 'family', 'controlGroupId', 'selectedPairs', 'alpha', 'fdrQ'],
  parameterConstraint: ['mode', 'value', 'min', 'max', 'initialGuess'],
  compareWith: ['mode', 'nullEquationId', 'sharedParams', 'method'],
  interpolateUnknowns: ['direction', 'values'],
  rocCurve: ['id', 'name', 'controlColumnId', 'caseColumnId'],
  updateCell: ['columnId', 'subcolumnIndex', 'rowIndex', 'value'],
  layoutPanel: ['id', 'plotId', 'label', 'xMm', 'yMm', 'widthMm', 'heightMm', 'zIndex'],
  xySeries: ['id', 'name', 'subcolumns', 'subcolumnLabels', 'color'],
  groupedCol: ['id', 'name', 'subcolumns', 'subcolumnLabels', 'color'],
  nestedGroup: ['id', 'name', 'color', 'replicates'],
  nestedReplicate: ['id', 'name', 'batchId', 'values'],
  columnItem: [
    'id',
    'name',
    'values',
    'counts',
    'color',
    'kind',
    'units',
    'levels',
  ],
  survivalArm: ['id', 'name', 'times', 'status', 'observations', 'color'],
  survivalObservation: ['time', 'event', 'status'],
  partsSlice: ['id', 'label', 'value', 'color'],
  cellExclusion: ['id', 'cellRef', 'active', 'source', 'ruleDetail', 'reason', 'timestamp'],
  cellAnnotation: ['cellRef', 'rawText', 'kind', 'operator', 'limit'],
  cellRef: ['columnId', 'subcolumnIndex', 'rowIndex'],
  repeatedMeasures: ['rowFactor', 'columnFactor', 'subjectIds'],
} as const;

const TRANSFORM_STEP_KEYS_BY_KIND: Readonly<Record<string, readonly string[]>> = {
  log10: ['id', 'kind', 'target', 'columnIds', 'offset', 'multiplier'],
  ln: ['id', 'kind', 'target', 'columnIds', 'offset', 'multiplier'],
  normalize_0_100: [
    'id',
    'kind',
    'mode',
    'zeroDef',
    'zeroValue',
    'zeroColumnId',
    'hundredDef',
    'hundredValue',
    'hundredColumnId',
    'outputScale',
    'columnIds',
  ],
  baseline_subtract: [
    'id',
    'kind',
    'mode',
    'baselineSource',
    'baselineRowIndex',
    'baselineColumnId',
    'baselineValue',
    'columnIds',
  ],
  fold_change: [
    'id',
    'kind',
    'controlSource',
    'controlColumnId',
    'controlValue',
    'log2Output',
    'columnIds',
  ],
  ddCt: [
    'id',
    'kind',
    'referenceGeneColumnId',
    'referenceGeneRowLabel',
    'calibratorColumnId',
    'calibratorGroupName',
    'efficiency',
    'outputMode',
  ],
  prune_rows: ['id', 'kind', 'mode', 'step', 'startRow', 'endRow', 'minX', 'maxX'],
  formula_col: ['id', 'kind', 'targetColumnId', 'outputColumnName', 'expression', 'variables'],
  handle_censored: [
    'id',
    'kind',
    'leftRule',
    'leftFallbackLimit',
    'rightRule',
    'rightFallbackLimit',
    'columnIds',
    'includeX',
  ],
};

const DATA_TABLE_KEYS_BY_KIND: Readonly<Record<string, readonly string[]>> = {
  xy: [
    'id',
    'name',
    'notes',
    'sourceFile',
    'rowTitles',
    'exclusions',
    'cellAnnotations',
    'design',
    'metadata',
    'kind',
    'xTitle',
    'xUnits',
    'xScale',
    'xFormat',
    'xValues',
    'xError',
    'xErrorUpper',
    'yTitle',
    'yUnits',
    'subcolumnFormat',
    'subcolumnCount',
    'series',
  ],
  column: [
    'id',
    'name',
    'notes',
    'sourceFile',
    'rowTitles',
    'exclusions',
    'cellAnnotations',
    'design',
    'metadata',
    'kind',
    'yTitle',
    'yUnits',
    'matchedRows',
    'columns',
  ],
  grouped: [
    'id',
    'name',
    'notes',
    'sourceFile',
    'rowTitles',
    'exclusions',
    'cellAnnotations',
    'design',
    'metadata',
    'kind',
    'rowFactorName',
    'columnFactorName',
    'yTitle',
    'yUnits',
    'rowLabels',
    'subcolumnFormat',
    'subcolumnCount',
    'repeatedMeasures',
    'groups',
  ],
  nested: [
    'id',
    'name',
    'notes',
    'sourceFile',
    'rowTitles',
    'exclusions',
    'cellAnnotations',
    'design',
    'metadata',
    'kind',
    'yTitle',
    'yUnits',
    'groupFactorName',
    'bioReplicateLabel',
    'groups',
  ],
  contingency: [
    'id',
    'name',
    'notes',
    'sourceFile',
    'rowTitles',
    'exclusions',
    'cellAnnotations',
    'design',
    'metadata',
    'kind',
    'rowFactorName',
    'columnFactorName',
    'rowLabels',
    'columns',
  ],
  survival: [
    'id',
    'name',
    'notes',
    'sourceFile',
    'rowTitles',
    'exclusions',
    'cellAnnotations',
    'design',
    'metadata',
    'kind',
    'timeTitle',
    'timeUnits',
    'arms',
  ],
  parts_of_whole: [
    'id',
    'name',
    'notes',
    'sourceFile',
    'rowTitles',
    'exclusions',
    'cellAnnotations',
    'design',
    'metadata',
    'kind',
    'valueTitle',
    'valueUnits',
    'slices',
  ],
  multiple_variables: [
    'id',
    'name',
    'notes',
    'sourceFile',
    'rowTitles',
    'exclusions',
    'cellAnnotations',
    'design',
    'metadata',
    'kind',
    'columns',
  ],
};

function checkPlainObjectKeys(
  obj: unknown,
  allowedKeys: readonly string[],
  pathPrefix: string,
  hits: NestedUnknownHit[],
): obj is Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const allowedSet = new Set(allowedKeys);
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    if (!allowedSet.has(key)) {
      const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
      hits.push({
        path: fullPath,
        suggestion: findBestKeyMatch(key, allowedKeys),
      });
    }
  }
  return true;
}

function checkStudyDesignClosed(val: unknown, pathPrefix: string, hits: NestedUnknownHit[]): void {
  if (!checkPlainObjectKeys(val, NESTED_ALLOWED_KEYS.studyDesign, pathPrefix, hits)) return;
  if (Array.isArray(val.samples)) {
    for (let i = 0; i < val.samples.length; i++) {
      checkPlainObjectKeys(
        val.samples[i],
        NESTED_ALLOWED_KEYS.studyDesignSample,
        `${pathPrefix}.samples[${i}]`,
        hits,
      );
    }
  }
}

function checkDataTableNestedClosed(
  val: unknown,
  pathPrefix: string,
  hits: NestedUnknownHit[],
  checkTopLevel = true,
): void {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return;
  const rec = val as Record<string, unknown>;
  const kind = typeof rec.kind === 'string' ? rec.kind : undefined;
  if (checkTopLevel && kind && DATA_TABLE_KEYS_BY_KIND[kind]) {
    checkPlainObjectKeys(rec, DATA_TABLE_KEYS_BY_KIND[kind]!, pathPrefix, hits);
  }
  if (rec.design !== undefined) {
    checkStudyDesignClosed(rec.design, pathPrefix ? `${pathPrefix}.design` : 'design', hits);
  }
  if (Array.isArray(rec.exclusions)) {
    for (let i = 0; i < rec.exclusions.length; i++) {
      const exPath = pathPrefix ? `${pathPrefix}.exclusions[${i}]` : `exclusions[${i}]`;
      if (checkPlainObjectKeys(rec.exclusions[i], NESTED_ALLOWED_KEYS.cellExclusion, exPath, hits)) {
        checkPlainObjectKeys(rec.exclusions[i].cellRef, NESTED_ALLOWED_KEYS.cellRef, `${exPath}.cellRef`, hits);
      }
    }
  }
  if (Array.isArray(rec.cellAnnotations)) {
    for (let i = 0; i < rec.cellAnnotations.length; i++) {
      const annPath = pathPrefix ? `${pathPrefix}.cellAnnotations[${i}]` : `cellAnnotations[${i}]`;
      if (checkPlainObjectKeys(rec.cellAnnotations[i], NESTED_ALLOWED_KEYS.cellAnnotation, annPath, hits)) {
        checkPlainObjectKeys(rec.cellAnnotations[i].cellRef, NESTED_ALLOWED_KEYS.cellRef, `${annPath}.cellRef`, hits);
      }
    }
  }
  if (rec.repeatedMeasures !== undefined) {
    checkPlainObjectKeys(
      rec.repeatedMeasures,
      NESTED_ALLOWED_KEYS.repeatedMeasures,
      pathPrefix ? `${pathPrefix}.repeatedMeasures` : 'repeatedMeasures',
      hits,
    );
  }
  if (Array.isArray(rec.series)) {
    for (let i = 0; i < rec.series.length; i++) {
      checkPlainObjectKeys(
        rec.series[i],
        NESTED_ALLOWED_KEYS.xySeries,
        pathPrefix ? `${pathPrefix}.series[${i}]` : `series[${i}]`,
        hits,
      );
    }
  }
  if (Array.isArray(rec.columns)) {
    for (let i = 0; i < rec.columns.length; i++) {
      checkPlainObjectKeys(
        rec.columns[i],
        NESTED_ALLOWED_KEYS.columnItem,
        pathPrefix ? `${pathPrefix}.columns[${i}]` : `columns[${i}]`,
        hits,
      );
    }
  }
  if (Array.isArray(rec.groups)) {
    for (let i = 0; i < rec.groups.length; i++) {
      const g = rec.groups[i];
      const gPath = pathPrefix ? `${pathPrefix}.groups[${i}]` : `groups[${i}]`;
      const isNestedKind =
        kind === 'nested' ||
        (g !== null && typeof g === 'object' && !Array.isArray(g) && 'replicates' in g);
      if (isNestedKind) {
        if (checkPlainObjectKeys(g, NESTED_ALLOWED_KEYS.nestedGroup, gPath, hits) && Array.isArray(g.replicates)) {
          for (let r = 0; r < g.replicates.length; r++) {
            checkPlainObjectKeys(
              g.replicates[r],
              NESTED_ALLOWED_KEYS.nestedReplicate,
              `${gPath}.replicates[${r}]`,
              hits,
            );
          }
        }
      } else {
        checkPlainObjectKeys(g, NESTED_ALLOWED_KEYS.groupedCol, gPath, hits);
      }
    }
  }
  if (Array.isArray(rec.arms)) {
    for (let i = 0; i < rec.arms.length; i++) {
      const armPath = pathPrefix ? `${pathPrefix}.arms[${i}]` : `arms[${i}]`;
      const arm = rec.arms[i];
      const armAllowed = checkTopLevel
        ? (['id', 'name', 'times', 'status', 'color'] as const)
        : NESTED_ALLOWED_KEYS.survivalArm;
      if (checkPlainObjectKeys(arm, armAllowed, armPath, hits) && Array.isArray(arm.observations)) {
        for (let j = 0; j < arm.observations.length; j++) {
          checkPlainObjectKeys(
            arm.observations[j],
            NESTED_ALLOWED_KEYS.survivalObservation,
            `${armPath}.observations[${j}]`,
            hits,
          );
        }
      }
    }
  }
  if (Array.isArray(rec.slices)) {
    for (let i = 0; i < rec.slices.length; i++) {
      checkPlainObjectKeys(
        rec.slices[i],
        NESTED_ALLOWED_KEYS.partsSlice,
        pathPrefix ? `${pathPrefix}.slices[${i}]` : `slices[${i}]`,
        hits,
      );
    }
  }
}

function validateToolArgsClosedSchema(
  toolName: string,
  args: Record<string, unknown>,
): void {
  const def = TOOL_DEFINITION_BY_NAME.get(toolName);
  if (!def) {
    throw new ClosedSchemaValidationError(
      'NOT_FOUND',
      toolName,
      `Unknown tool: "${toolName}"`,
    );
  }
  const propsObj =
    def.inputSchema && typeof def.inputSchema.properties === 'object' && def.inputSchema.properties !== null
      ? (def.inputSchema.properties as Record<string, unknown>)
      : {};
  const allowedKeys = Object.keys(propsObj);
  const hits: NestedUnknownHit[] = [];

  checkPlainObjectKeys(args, allowedKeys, '', hits);

  // Recursive nested object validation for structured tool payloads
  if (
    (toolName === 'fit_curve' || toolName === 'compare_models') &&
    args.constraints &&
    typeof args.constraints === 'object' &&
    !Array.isArray(args.constraints)
  ) {
    for (const [paramName, constraintObj] of Object.entries(
      args.constraints as Record<string, unknown>,
    )) {
      checkPlainObjectKeys(
        constraintObj,
        NESTED_ALLOWED_KEYS.parameterConstraint,
        `constraints.${paramName}`,
        hits,
      );
    }
  }
  if (toolName === 'fit_curve') {
    if (args.compareWith !== undefined) {
      checkPlainObjectKeys(args.compareWith, NESTED_ALLOWED_KEYS.compareWith, 'compareWith', hits);
    }
    if (args.interpolateUnknowns !== undefined) {
      checkPlainObjectKeys(
        args.interpolateUnknowns,
        NESTED_ALLOWED_KEYS.interpolateUnknowns,
        'interpolateUnknowns',
        hits,
      );
    }
  }
  if (toolName === 'run_anova_reml') {
    if (args.postHoc !== undefined) {
      checkPlainObjectKeys(args.postHoc, NESTED_ALLOWED_KEYS.postHoc, 'postHoc', hits);
    }
    if (args.studyDesign !== undefined) {
      checkStudyDesignClosed(args.studyDesign, 'studyDesign', hits);
    }
  }
  if (toolName === 'run_hypothesis_test' && args.design !== undefined) {
    checkStudyDesignClosed(args.design, 'design', hits);
  }
  if (toolName === 'create_table') {
    if (args.table !== undefined) {
      checkDataTableNestedClosed(args.table, 'table', hits, true);
    } else {
      checkDataTableNestedClosed(args, '', hits, false);
    }
  }
  if (toolName === 'update_cells' && Array.isArray(args.updates)) {
    for (let i = 0; i < args.updates.length; i++) {
      checkPlainObjectKeys(
        args.updates[i],
        NESTED_ALLOWED_KEYS.updateCell,
        `updates[${i}]`,
        hits,
      );
    }
  }
  if (toolName === 'apply_transform' && Array.isArray(args.steps)) {
    const stepList = args.steps as unknown[];
    for (let i = 0; i < stepList.length; i++) {
      const step: unknown = stepList[i];
      if (step && typeof step === 'object' && !Array.isArray(step)) {
        const stepKind = (step as Record<string, unknown>).kind;
        if (typeof stepKind === 'string' && TRANSFORM_STEP_KEYS_BY_KIND[stepKind]) {
          checkPlainObjectKeys(
            step,
            TRANSFORM_STEP_KEYS_BY_KIND[stepKind]!,
            `steps[${i}]`,
            hits,
          );
        }
      }
    }
  }
  if (toolName === 'run_roc' && Array.isArray(args.curves)) {
    for (let i = 0; i < args.curves.length; i++) {
      checkPlainObjectKeys(
        args.curves[i],
        NESTED_ALLOWED_KEYS.rocCurve,
        `curves[${i}]`,
        hits,
      );
    }
  }
  if (toolName === 'compose_layout' && Array.isArray(args.panels)) {
    for (let i = 0; i < args.panels.length; i++) {
      checkPlainObjectKeys(
        args.panels[i],
        NESTED_ALLOWED_KEYS.layoutPanel,
        `panels[${i}]`,
        hits,
      );
    }
  }

  if (hits.length === 0) return;

  const unknownKeys = hits.map((h) => h.path);
  const suggestions: string[] = [];
  for (const h of hits) {
    if (h.suggestion && !suggestions.includes(h.suggestion)) {
      suggestions.push(h.suggestion);
    }
  }

  const hint =
    suggestions.length > 0 ? ` Did you mean: ${suggestions.join(', ')}?` : '';
  throw new ClosedSchemaValidationError(
    'UNKNOWN_ARGUMENT',
    toolName,
    `Unknown argument(s) [${unknownKeys.join(', ')}] for tool "${toolName}".${hint}`,
    unknownKeys,
    suggestions,
  );
}

export const ALL_SIGCURVE_TOOL_NAMES: readonly SigCurveToolName[] = SIGCURVE_TOOL_DEFINITIONS.map(
  (t) => t.name,
);

// ---------------------------------------------------------------------------
// Shared Workspace File I/O & Scene Compilation Helpers
// ---------------------------------------------------------------------------

export function inferDefaultPlotKind(table: DataTable): PlotKind {
  switch (table.kind) {
    case 'xy':
      return 'xy';
    case 'grouped':
      return 'grouped';
    case 'nested':
      return 'superplot';
    case 'survival':
      return 'survival';
    case 'contingency':
      return 'contingency';
    case 'parts_of_whole':
      return 'parts_of_whole';
    case 'multiple_variables':
      return 'pca_biplot';
    default:
      return 'column';
  }
}

export function importCsvTextToWorkspace(
  text: string,
  options: { name?: string; tableKind?: TableKind; now?: string } = {},
): SigCurveWorkspace {
  const now = options.now ?? new Date().toISOString();
  const grid = parseCsvGrid(text);
  const ws = createEmptyWorkspace({
    id: `ws-csv-${crypto.randomBytes(3).toString('hex')}`,
    name: options.name ?? 'CSV Import',
    now,
  });

  if (grid.headers.length === 0) return ws;

  const colCount = grid.headers.length;
  const colNumeric = Array.from({ length: colCount }, (_, c) => {
    let parsed = 0;
    let nonEmpty = 0;
    for (const row of grid.rows) {
      const cell = (row[c] ?? '').trim();
      if (!cell) continue;
      nonEmpty++;
      if (parseLocaleNumber(cell, grid.decimalSeparator) !== null) parsed++;
    }
    return nonEmpty > 0 && parsed === nonEmpty;
  });

  const hasTextCol = colNumeric.some((isNum) => !isNum);
  const targetKind: TableKind =
    options.tableKind ??
    (hasTextCol
      ? 'multiple_variables'
      : colCount >= 2 && /^(x|conc|dose|log|time)/i.test(grid.headers[0] ?? '')
        ? 'xy'
        : 'column');

  if (targetKind === 'xy' && colCount >= 2) {
    const xy: XYTable = {
      id: 'tbl-csv-1',
      name: options.name ?? 'Imported XY Data',
      kind: 'xy',
      xTitle: grid.headers[0],
      xFormat: 'numbers',
      xValues: grid.rows.map((r) => parseLocaleNumber(r[0] ?? '', grid.decimalSeparator)),
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: grid.headers.slice(1).map((h, idx) => ({
        id: `ser-${idx + 1}`,
        name: h,
        subcolumns: [grid.rows.map((r) => parseLocaleNumber(r[idx + 1] ?? '', grid.decimalSeparator))],
      })),
      exclusions: [],
    };
    ws.tables.push(xy);
  } else if (targetKind === 'multiple_variables') {
    ws.tables.push({
      id: 'tbl-csv-1',
      name: options.name ?? 'Imported Table',
      kind: 'multiple_variables',
      columns: grid.headers.map((h, idx) => ({
        id: `col-${idx + 1}`,
        name: h,
        kind: colNumeric[idx] ? 'numeric' : 'categorical',
        values: grid.rows.map((r) => {
          const raw = (r[idx] ?? '').trim();
          if (!raw) return null;
          return colNumeric[idx] ? parseLocaleNumber(raw, grid.decimalSeparator) : raw;
        }),
      })),
      exclusions: [],
    });
  } else {
    const colTbl: ColumnTable = {
      id: 'tbl-csv-1',
      name: options.name ?? 'Imported Column Data',
      kind: 'column',
      columns: grid.headers.map((h, idx) => ({
        id: `col-${idx + 1}`,
        name: h,
        values: grid.rows.map((r) => parseLocaleNumber(r[idx] ?? '', grid.decimalSeparator)),
      })),
      exclusions: [],
    };
    ws.tables.push(colTbl);
  }

  return ws;
}

export interface LoadedInstrumentMetadata {
  instrumentId: InstrumentId;
  displayName: string;
  category: string;
  recipeLabel: string;
  summary: string;
  primaryTableId: string;
  primaryPlotId: string;
  primaryLayoutId?: string;
  autoExcludedCount: number;
}

export interface LoadedWorkspaceResult {
  workspace: SigCurveWorkspace;
  detectedFormat: string;
  warnings: string[];
  instrument?: LoadedInstrumentMetadata;
}

export function loadWorkspaceFromPath(
  filePath: string,
  options: { tableKind?: TableKind; adapterId?: InstrumentId } = {},
): LoadedWorkspaceResult {
  const lower = filePath.toLowerCase();
  const filename = path.basename(filePath);
  const baseName = path.basename(filePath, path.extname(filePath));

  if (lower.endsWith('.sigcurve.json') || lower.endsWith('.sigcurve') || lower.endsWith('.json')) {
    const text = fs.readFileSync(filePath, 'utf8');
    return { workspace: deserializeWorkspace(text), detectedFormat: 'sigcurve', warnings: [] };
  }
  if (lower.endsWith('.pzfx')) {
    const text = fs.readFileSync(filePath, 'utf8');
    const res = readPzfx(text, { workspaceName: baseName });
    return { workspace: res.workspace, detectedFormat: 'pzfx', warnings: res.warnings };
  }
  if (lower.endsWith('.prism')) {
    const bytes = new Uint8Array(fs.readFileSync(filePath));
    const res = readPrismArchive(bytes, { workspaceName: baseName });
    return { workspace: res.workspace, detectedFormat: 'prism', warnings: res.warnings };
  }
  if (lower.endsWith('.xlsx')) {
    const bytes = new Uint8Array(fs.readFileSync(filePath));
    // Auto-detect structured instrument .xlsx exports (e.g. Seahorse XF Mito Stress) before generic workbook import
    const matchedXlsx = options.adapterId
      ? { instrumentId: options.adapterId, matched: true, confidence: 1 }
      : detectInstrumentFile(bytes, filename);
    if (matchedXlsx && matchedXlsx.matched && matchedXlsx.confidence >= 0.7) {
      const inst = importInstrumentToWorkspace(bytes, filename, matchedXlsx.instrumentId);
      return {
        workspace: inst.workspace,
        detectedFormat: inst.instrumentId,
        warnings: inst.warnings,
        instrument: {
          instrumentId: inst.instrumentId,
          displayName: inst.displayName,
          category: inst.category,
          recipeLabel: inst.recipeLabel,
          summary: inst.summary,
          primaryTableId: inst.primaryTableId,
          primaryPlotId: inst.primaryPlotId,
          primaryLayoutId: inst.primaryLayoutId,
          autoExcludedCount: inst.autoExcludedCount,
        },
      };
    }
    const ws = importXlsxToWorkspace(bytes, {
      tableKind: options.tableKind,
      workspaceName: baseName,
    });
    return { workspace: ws, detectedFormat: 'xlsx', warnings: [] };
  }

  // Raw instrument exports (TapeStation CSV/XML, Qubit CSV, NanoDrop TSV, Seahorse XF, Incucyte, Bio-Rad CFX, BMG, QuantStudio, BioTek, SoftMax, Tecan)
  const rawBytes = new Uint8Array(fs.readFileSync(filePath));
  const matchedInst = options.adapterId
    ? { instrumentId: options.adapterId, matched: true, confidence: 1 }
    : detectInstrumentFile(rawBytes, filename);
  if (matchedInst && matchedInst.matched && matchedInst.confidence >= 0.7) {
    const inst = importInstrumentToWorkspace(rawBytes, filename, matchedInst.instrumentId);
    return {
      workspace: inst.workspace,
      detectedFormat: inst.instrumentId,
      warnings: inst.warnings,
      instrument: {
        instrumentId: inst.instrumentId,
        displayName: inst.displayName,
        category: inst.category,
        recipeLabel: inst.recipeLabel,
        summary: inst.summary,
        primaryTableId: inst.primaryTableId,
        primaryPlotId: inst.primaryPlotId,
        primaryLayoutId: inst.primaryLayoutId,
        autoExcludedCount: inst.autoExcludedCount,
      },
    };
  }

  // Legacy plate-reader fallback & generic RFC 4180 CSV/TSV
  const text = new TextDecoder('utf-8').decode(rawBytes);
  const instrument = detectInstrumentFormat(text);
  if (instrument !== 'unknown') {
    const imported = importPlateOrQpcr(text);
    const ws = createEmptyWorkspace({
      id: `ws-${instrument}`,
      name: baseName,
    });
    ws.tables.push(...imported.tables);
    return {
      workspace: ws,
      detectedFormat: instrument,
      warnings: imported.warnings,
    };
  }

  return {
    workspace: importCsvTextToWorkspace(text, {
      name: baseName,
      tableKind: options.tableKind,
    }),
    detectedFormat: lower.endsWith('.tsv') ? 'tsv' : 'csv',
    warnings: [],
  };
}

export function serializeTableToCsvText(
  table: DataTable,
  delimiter: ',' | '\t' = ',',
  neutralizeFormulas = true,
): string {
  const sheet = dataTableToXlsxSheet(table);
  if (sheet.rows.length === 0) return '';
  const headers = sheet.rows[0].map((v) => (v === null ? '' : String(v)));
  const rows = sheet.rows.slice(1).map((r) => r.map((v) => (v === null ? '' : String(v))));
  return serializeCsvGrid(headers, rows, { delimiter, neutralizeFormulas });
}

const MAX_NOTION_IMPORT_BYTES = 16 * 1024 * 1024; // 16 MiB

function readBoundedRegularUtf8File(filePath: string, maxBytes: number, toolLabel: string): string {
  const lstat = fs.lstatSync(filePath);
  if (lstat.isSymbolicLink()) {
    throw new Error(`${toolLabel} refuses to read symbolic link: "${filePath}"`);
  }
  if (!lstat.isFile()) {
    throw new Error(`${toolLabel} requires a regular file: "${filePath}"`);
  }
  const openFlags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0) |
    (typeof fs.constants.O_NONBLOCK === 'number' ? fs.constants.O_NONBLOCK : 0);
  const fd = fs.openSync(filePath, openFlags);
  try {
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile()) {
      throw new Error(`${toolLabel} requires a regular file: "${filePath}"`);
    }
    if (fstat.size > maxBytes) {
      throw new Error(
        `${toolLabel} file exceeds ${maxBytes} byte safety cap (${fstat.size} bytes)`,
      );
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) {
        throw new Error(`${toolLabel} file stream exceeded ${maxBytes} byte safety cap`);
      }
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function saveWorkspaceToPath(
  workspace: SigCurveWorkspace,
  filePath: string,
  options: {
    format?: 'sigcurve' | 'pzfx' | 'prism' | 'xlsx' | 'csv' | 'tsv';
    tableId?: string;
    stripComputedSnapshot?: boolean;
  } = {},
): { format: string; bytesWritten: number } {
  const lower = filePath.toLowerCase();
  const fmt =
    options.format ??
    (lower.endsWith('.pzfx')
      ? 'pzfx'
      : lower.endsWith('.prism')
        ? 'prism'
        : lower.endsWith('.xlsx')
          ? 'xlsx'
          : lower.endsWith('.tsv')
            ? 'tsv'
            : lower.endsWith('.csv')
              ? 'csv'
              : 'sigcurve');

  let out: Uint8Array | string;
  switch (fmt) {
    case 'sigcurve':
      out = serializeWorkspace(workspace, {
        pretty: true,
        stripComputedSnapshot: options.stripComputedSnapshot ?? false,
      });
      break;
    case 'pzfx':
      out = writePzfx(workspace);
      break;
    case 'prism':
      out = writePrismArchive(workspace);
      break;
    case 'xlsx':
      out = exportWorkspaceToXlsx(workspace);
      break;
    case 'csv':
    case 'tsv': {
      let tbl: DataTable | undefined;
      if (options.tableId) {
        tbl = workspace.tables.find((t) => t.id === options.tableId);
        if (!tbl) throw new Error(`Table "${options.tableId}" not found in workspace`);
      } else {
        tbl = workspace.tables[0];
      }
      if (!tbl) throw new Error('Workspace contains no tables to export as CSV/TSV');
      out = serializeTableToCsvText(tbl, fmt === 'tsv' ? '\t' : ',');
      break;
    }
  }

  writeFileAtomicSafe(filePath, out);
  const bytesWritten = typeof out === 'string' ? Buffer.byteLength(out, 'utf8') : out.byteLength;
  return { format: fmt, bytesWritten };
}

export function buildSceneForWorkspace(
  workspace: SigCurveWorkspace,
  options: { plotId?: string; layoutId?: string; journalPreset?: JournalPresetId } = {},
): { scene: SceneDocument; targetType: 'plot' | 'layout'; targetId: string } {
  const evalRes = evaluateWorkspace(workspace);
  const evaluated: SigCurveWorkspace = {
    ...workspace,
    computedSnapshot: evalRes.snapshot,
  };

  if (options.layoutId) {
    const layout = evaluated.layouts.find((l) => l.id === options.layoutId);
    if (!layout) throw new Error(`Layout "${options.layoutId}" not found in workspace`);
    return {
      scene: buildLayoutScene(layout, evaluated),
      targetType: 'layout',
      targetId: layout.id,
    };
  }

  let plot: PlotSpec | undefined;
  if (options.plotId) {
    plot = evaluated.plots.find((p) => p.id === options.plotId);
    if (!plot) {
      throw new Error(`Plot "${options.plotId}" not found in workspace`);
    }
  } else {
    plot = evaluated.plots[0];
  }

  if (!plot) {
    const tbl = evaluated.tables[0];
    if (!tbl) throw new Error('Workspace contains no plots or tables to render');
    plot = createDefaultPlotSpec({
      id: `plot-auto-${tbl.id}`,
      name: tbl.name,
      title: tbl.name,
      sourceId: tbl.id,
      kind: inferDefaultPlotKind(tbl),
      analysisIds: evaluated.analyses.filter((a) => a.sourceId === tbl.id).map((a) => a.id),
      journalPreset: options.journalPreset,
    });
  }

  if (options.journalPreset) {
    const preset = getJournalPreset(options.journalPreset);
    plot = {
      ...plot,
      journalPreset: preset.id,
      widthMm: preset.widthMm,
      heightMm: preset.defaultHeightMm,
    };
  }

  const resolvedTable =
    evalRes.resolvedTables[plot.sourceId] ??
    evaluated.computedSnapshot?.derivedTables?.[plot.sourceId] ??
    evaluated.tables.find((t) => t.id === plot.sourceId);
  if (!resolvedTable) {
    throw new Error(`Source table or transform "${plot.sourceId}" not found for plot "${plot.id}"`);
  }

  const linkedResults: AnalysisResult[] = [];
  for (const aid of plot.analysisIds) {
    const res = evaluated.computedSnapshot?.results?.[aid];
    if (res) linkedResults.push(res);
  }
  if (linkedResults.length === 0 && evaluated.computedSnapshot?.results) {
    for (const a of evaluated.analyses) {
      if (a.sourceId === plot.sourceId && evaluated.computedSnapshot.results[a.id]) {
        linkedResults.push(evaluated.computedSnapshot.results[a.id]!);
      }
    }
  }

  return {
    scene: buildPlotScene(plot, resolvedTable, linkedResults),
    targetType: 'plot',
    targetId: plot.id,
  };
}

// ---------------------------------------------------------------------------
// SigCurve MCP Engine
// ---------------------------------------------------------------------------

export type McpPrivacyTier = 'summary_only' | 'open_local_default' | 'strict_offline';

export interface AttemptLedgerEntry {
  seq: number;
  timestamp: string;
  tool: SigCurveToolName;
  analysisKind: string;
  sourceId: string;
  analysisId?: string;
  saved: boolean;
  argsSha256: string;
  prevHash: string;
  entryHash: string;
}

export interface McpServerOptions {
  workspaceRoot?: string;
  wsBridge?: WsBridgeBroadcaster;
  /** Default `false` (P0-SC-6): empty session with lazy evaluation; set `true` only for explicit demo opt-in. */
  preloadStarterFixture?: boolean;
  /** OSI v2 Privacy Tier (default `'summary_only'`: zero inline image pixels unless out-of-band human grant). */
  privacyTier?: McpPrivacyTier;
  /** Optional out-of-band human-approved image SHA-256 registry (host/UI managed, never self-granted by LLM). */
  approvedImageSha256s?: Iterable<string>;
  /** Optional out-of-band HMAC secret (`SIGCURVE_HUMAN_APPROVAL_SECRET`) for verifying `humanApprovalToken`. */
  humanApprovalSecret?: string;
  notionFetch?: typeof fetch;
}

export class SigCurveMcpEngine {
  readonly workspaceRoot: string;
  readonly privacyTier: McpPrivacyTier;
  private workspace: SigCurveWorkspace;
  private readonly wsBridge?: WsBridgeBroadcaster;
  private readonly notionFetch?: typeof fetch;
  private readonly approvedImageSha256s = new Set<string>();
  private readonly humanApprovalSecret?: string;
  private readonly attemptLedger: AttemptLedgerEntry[] = [];
  private connectedClient: {
    clientId: string;
    clientName: string;
    displayName: string;
    clientVersion?: string;
  } | null = null;

  constructor(options: McpServerOptions = {}) {
    this.workspaceRoot = resolveCanonicalPath(options.workspaceRoot ?? process.cwd());
    this.privacyTier = options.privacyTier ?? 'summary_only';
    this.wsBridge = options.wsBridge;
    this.notionFetch = options.notionFetch;
    this.humanApprovalSecret =
      options.humanApprovalSecret?.trim() ||
      process.env.SIGCURVE_HUMAN_APPROVAL_SECRET?.trim() ||
      undefined;
    if (options.approvedImageSha256s) {
      for (const sha of options.approvedImageSha256s) {
        this.grantHumanImageApproval(sha);
      }
    }
    const shouldPreload = options.preloadStarterFixture === true;
    this.workspace = shouldPreload
      ? createDoseResponseWorkspace()
      : createEmptyWorkspace({ id: 'ws-session', name: 'SigCurve Session' });
    if (shouldPreload) {
      this.recompute();
    }
  }

  /** Formats an output file path cleanly relative to `workspaceRoot` unless `open_local_default` is active. */
  private formatReturnedWorkspacePath(safePath: string): string {
    return this.privacyTier === 'open_local_default'
      ? safePath
      : path.relative(this.workspaceRoot, safePath);
  }

  /** Host/UI-only out-of-band grant authorizing inline image emission for `sha256` under `summary_only`. */
  grantHumanImageApproval(sha256: string): void {
    const clean = sha256.trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(clean)) {
      this.approvedImageSha256s.add(clean);
    }
  }

  /** Revokes an out-of-band human image approval grant. */
  revokeHumanImageApproval(sha256: string): void {
    this.approvedImageSha256s.delete(sha256.trim().toLowerCase());
  }

  /** Computes the out-of-band HMAC-SHA256 token for `sha256` using `secret`. */
  static computeHumanImageApprovalToken(sha256: string, secret: string): string {
    return crypto
      .createHmac('sha256', secret)
      .update(`sigcurve:image-approval:v1:${sha256.trim().toLowerCase()}`, 'utf8')
      .digest('hex');
  }

  /** Verifies that `sha256` has an authentic out-of-band human approval grant (never agent self-echo). */
  isHumanImageApproved(
    actualSha256: string,
    requestedSha256?: unknown,
    approvalToken?: unknown,
  ): boolean {
    const reqSha = typeof requestedSha256 === 'string' ? requestedSha256.trim().toLowerCase() : '';
    if (reqSha.length !== 64 || reqSha !== actualSha256) {
      return false;
    }
    if (this.approvedImageSha256s.has(actualSha256)) {
      return true;
    }
    if (this.humanApprovalSecret && typeof approvalToken === 'string') {
      const providedHex = approvalToken.trim().toLowerCase();
      if (/^[0-9a-f]{64}$/.test(providedHex)) {
        const expectedHex = SigCurveMcpEngine.computeHumanImageApprovalToken(
          actualSha256,
          this.humanApprovalSecret,
        );
        return crypto.timingSafeEqual(
          Buffer.from(providedHex, 'hex'),
          Buffer.from(expectedHex, 'hex'),
        );
      }
    }
    return false;
  }

  getAttemptLedger(): readonly AttemptLedgerEntry[] {
    return this.attemptLedger;
  }

  private appendAttemptLedger(input: {
    tool: SigCurveToolName;
    analysisKind: string;
    sourceId: string;
    analysisId?: string;
    saved: boolean;
    spec: unknown;
  }): AttemptLedgerEntry {
    const seq = this.attemptLedger.length + 1;
    const prevHash =
      this.attemptLedger.length > 0
        ? this.attemptLedger[this.attemptLedger.length - 1]!.entryHash
        : '0'.repeat(64);
    const timestamp = new Date().toISOString();
    const argsSha256 = crypto
      .createHash('sha256')
      .update(JSON.stringify(input.spec), 'utf8')
      .digest('hex');
    const body = {
      seq,
      timestamp,
      tool: input.tool,
      analysisKind: input.analysisKind,
      sourceId: input.sourceId,
      ...(input.analysisId ? { analysisId: input.analysisId } : {}),
      saved: input.saved,
      argsSha256,
      prevHash,
    };
    const entryHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(body), 'utf8')
      .digest('hex');
    const entry: AttemptLedgerEntry = { ...body, entryHash };
    this.attemptLedger.push(entry);
    return entry;
  }

  getWorkspace(): SigCurveWorkspace {
    return this.workspace;
  }

  setWorkspace(ws: SigCurveWorkspace): void {
    this.workspace = ws;
    this.recompute();
  }

  private recompute(): ReturnType<typeof evaluateWorkspace> {
    const evalRes = evaluateWorkspace(this.workspace);
    this.workspace = {
      ...this.workspace,
      updatedAt: new Date().toISOString(),
      computedSnapshot: evalRes.snapshot,
    };
    return evalRes;
  }

  private emitBridge(type: WsBridgeEventType, payload: unknown): void {
    this.wsBridge?.broadcast({
      type,
      timestamp: new Date().toISOString(),
      payload,
    });
  }

  getConnectedClient(): {
    clientId: string;
    clientName: string;
    displayName: string;
    clientVersion?: string;
  } | null {
    return this.connectedClient ? { ...this.connectedClient } : null;
  }

  disconnectClient(): void {
    if (!this.connectedClient) return;
    const prev = this.connectedClient;
    this.connectedClient = null;
    const timestamp = new Date().toISOString();
    const payload: AgentPresencePayload = {
      clientId: prev.clientId,
      clientName: prev.clientName,
      displayName: prev.displayName,
      ...(prev.clientVersion ? { clientVersion: prev.clientVersion } : {}),
      state: 'disconnected',
      timestamp,
    };
    this.emitBridge('agent_presence', payload);
  }

  private emitAgentActivity(
    tool: SigCurveToolName,
    summary: string,
    extra: { tableId?: string; plotId?: string } = {},
  ): void {
    const timestamp = new Date().toISOString();
    this.wsBridge?.broadcast({
      type: 'agent_activity',
      timestamp,
      payload: {
        tool,
        summary,
        timestamp,
        ...(this.connectedClient
          ? {
              clientName: this.connectedClient.clientName,
              clientDisplayName: this.connectedClient.displayName,
            }
          : {}),
        ...(extra.tableId ? { tableId: extra.tableId } : {}),
        ...(extra.plotId ? { plotId: extra.plotId } : {}),
      },
    });
  }

  private appendProvenance(
    action: string,
    summary: string,
    targetId?: string,
    extraDetails?: Record<string, unknown>,
  ): void {
    const mergedDetails: Record<string, unknown> = {
      ...(extraDetails ?? {}),
      ...(this.connectedClient
        ? { clientDisplayName: this.connectedClient.displayName }
        : {}),
    };
    const draft = {
      id: `prov-${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      actor: 'agent' as const,
      action,
      channel: 'ai-mcp' as const,
      ...(targetId ? { targetId } : {}),
      summary,
      ...(Object.keys(mergedDetails).length > 0 ? { details: mergedDetails } : {}),
    };
    this.workspace.provenance.push({
      ...draft,
      scope: classifyProvenanceEntry(draft),
    });
  }

  private resolveSourceTable(sourceId?: string): DataTable {
    const id = sourceId ?? this.workspace.tables[0]?.id;
    if (!id) throw new Error('Workspace contains no tables');
    const derived = this.workspace.computedSnapshot?.derivedTables?.[id];
    const table = derived ?? this.workspace.tables.find((t) => t.id === id);
    if (!table) throw new Error(`Source table or transform "${id}" not found`);
    return table;
  }

  private resolveMutableRawTableForExclusion(sourceId: string): DataTable {
    const direct = this.workspace.tables.find((t) => t.id === sourceId);
    if (direct) return direct;

    let currentId = sourceId;
    const visited = new Set<string>();
    while (!visited.has(currentId)) {
      visited.add(currentId);
      const tr = this.workspace.transforms.find((t) => t.id === currentId);
      if (!tr) break;
      const nonPreserving = tr.steps.find((s) => !ROW_PRESERVING_TRANSFORM_KINDS.has(s.kind));
      if (nonPreserving) {
        throw new Error(
          `Cannot autoExclude on derived transform "${sourceId}" because step "${nonPreserving.kind}" alters cell coordinates; run detect_outliers with autoExclude on the underlying raw table instead`,
        );
      }
      const upstreamTable = this.workspace.tables.find((t) => t.id === tr.sourceId);
      if (upstreamTable) return upstreamTable;
      currentId = tr.sourceId;
    }

    throw new Error(
      `Cannot autoExclude: source "${sourceId}" does not resolve to a raw DataTable in workspace`,
    );
  }

  private assertExistingTableOrTransformId(id: string | undefined, label = 'tableId'): void {
    if (id === undefined) return;
    const trimmed = id.trim();
    if (!trimmed) {
      throw new Error(`Invalid empty ${label}`);
    }
    const found =
      this.workspace.tables.some((t) => t.id === trimmed) ||
      this.workspace.transforms.some((tr) => tr.id === trimmed);
    if (!found) {
      throw new Error(`Table or transform "${trimmed}" not found in workspace`);
    }
  }

  private assertExistingPlotId(id: string | undefined, label = 'plotId'): void {
    if (id === undefined) return;
    const trimmed = id.trim();
    if (!trimmed) {
      throw new Error(`Invalid empty ${label}`);
    }
    if (!this.workspace.plots.some((p) => p.id === trimmed)) {
      throw new Error(`Plot "${trimmed}" not found in workspace`);
    }
  }

  private assertExistingLayoutId(id: string | undefined, label = 'layoutId'): void {
    if (id === undefined) return;
    const trimmed = id.trim();
    if (!trimmed) {
      throw new Error(`Invalid empty ${label}`);
    }
    if (!this.workspace.layouts.some((l) => l.id === trimmed)) {
      throw new Error(`Layout "${trimmed}" not found in workspace`);
    }
  }

  private assertExistingAnalysisId(id: string | undefined, label = 'analysisId'): void {
    if (id === undefined) return;
    const trimmed = id.trim();
    if (!trimmed) {
      throw new Error(`Invalid empty ${label}`);
    }
    if (!this.workspace.analyses.some((a) => a.id === trimmed)) {
      throw new Error(`Analysis "${trimmed}" not found in workspace`);
    }
  }

  async handleRequestAsync(rawReq: unknown): Promise<JsonRpcResponse | null> {
    if (!rawReq || typeof rawReq !== 'object' || Array.isArray(rawReq)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request: expected JSON-RPC 2.0 object' },
      };
    }

    const req = rawReq as JsonRpcRequest;
    const isNotification = !Object.prototype.hasOwnProperty.call(req, 'id') || req.id === undefined;
    if (
      !isNotification &&
      req.id !== null &&
      typeof req.id !== 'string' &&
      (typeof req.id !== 'number' || !Number.isFinite(req.id))
    ) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request: id must be string, finite number, or null' },
      };
    }
    const id = req.id ?? null;

    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string' || req.method.length === 0) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid Request: missing jsonrpc="2.0" or method' },
      };
    }

    if (
      req.params !== undefined &&
      (req.params === null || typeof req.params !== 'object' || Array.isArray(req.params))
    ) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'Invalid params: expected JSON object' },
      };
    }

    try {
      let result: unknown;
      switch (req.method) {
        case 'initialize': {
          const rawClientInfo =
            req.params && typeof req.params.clientInfo === 'object' && req.params.clientInfo !== null
              ? (req.params.clientInfo as Record<string, unknown>)
              : null;
          const rawName =
            rawClientInfo && typeof rawClientInfo.name === 'string' && rawClientInfo.name.trim()
              ? rawClientInfo.name.trim().slice(0, 80)
              : 'mcp-client';
          const rawVersion =
            rawClientInfo && typeof rawClientInfo.version === 'string' && rawClientInfo.version.trim()
              ? rawClientInfo.version.trim().slice(0, 40)
              : undefined;
          const displayName = formatMcpClientDisplayName(rawName);
          const clientId = `${rawName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40)}-${process.pid}`;
          this.connectedClient = {
            clientId,
            clientName: rawName,
            displayName,
            ...(rawVersion ? { clientVersion: rawVersion } : {}),
          };
          const timestamp = new Date().toISOString();
          const presence: AgentPresencePayload = {
            clientId,
            clientName: rawName,
            displayName,
            ...(rawVersion ? { clientVersion: rawVersion } : {}),
            state: 'connected',
            timestamp,
          };
          this.emitBridge('agent_presence', presence);
          result = {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            serverInfo: {
              name: SERVER_NAME,
              version: SERVER_VERSION,
            },
          };
          break;
        }

        case 'notifications/initialized':
          return null;

        case 'ping':
          result = {};
          break;

        case 'tools/list':
          result = { tools: SIGCURVE_TOOL_DEFINITIONS };
          break;

        case 'tools/call': {
          const params = req.params ?? {};
          if (typeof params.name !== 'string' || params.name.length === 0) {
            if (isNotification) return null;
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Invalid params: tools/call requires string "name"' },
            };
          }
          if (
            params.arguments !== undefined &&
            (params.arguments === null ||
              typeof params.arguments !== 'object' ||
              Array.isArray(params.arguments))
          ) {
            if (isNotification) return null;
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Invalid params: tools/call "arguments" must be an object' },
            };
          }
          const toolName = params.name as SigCurveToolName;
          const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
          result = await this.executeTool(toolName, toolArgs);
          break;
        }

        case 'resources/list':
          result = { resources: listMcpResources() };
          break;

        case 'resources/read': {
          const uri = req.params?.uri;
          if (typeof uri !== 'string' || uri.length === 0) {
            if (isNotification) return null;
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Invalid params: resources/read requires string "uri"' },
            };
          }
          result = readMcpResource(uri, this.workspace, this.privacyTier);
          break;
        }

        case 'prompts/list':
          result = { prompts: listMcpPrompts() };
          break;

        case 'prompts/get': {
          const promptName = req.params?.name;
          if (typeof promptName !== 'string' || promptName.length === 0) {
            if (isNotification) return null;
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Invalid params: prompts/get requires string "name"' },
            };
          }
          const rawPromptArgs = req.params?.arguments;
          if (
            rawPromptArgs !== undefined &&
            (rawPromptArgs === null ||
              typeof rawPromptArgs !== 'object' ||
              Array.isArray(rawPromptArgs))
          ) {
            if (isNotification) return null;
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Invalid params: prompts/get "arguments" must be an object' },
            };
          }
          const promptArgs = (rawPromptArgs ?? {}) as Record<string, string | undefined>;
          result = getMcpPrompt(promptName, promptArgs);
          break;
        }

        default:
          if (isNotification) return null;
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }

      if (isNotification) return null;
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  async executeTool(
    name: SigCurveToolName,
    args: Record<string, unknown> = {},
  ): Promise<{ content: Array<Record<string, unknown>>; isError?: boolean }> {
    try {
      validateToolArgsClosedSchema(String(name), args);
      const res = await this.dispatchTool(name, args);
      if (
        res &&
        typeof res === 'object' &&
        'content' in res &&
        Array.isArray((res as { content: unknown }).content)
      ) {
        return res as { content: Array<Record<string, unknown>> };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
      };
    } catch (err) {
      if (err instanceof ClosedSchemaValidationError) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                schemaVersion: 'error.v1',
                code: err.code,
                executed: false,
                tool: err.tool,
                ...(err.unknownArguments.length > 0
                  ? { unknownArguments: err.unknownArguments }
                  : {}),
                ...(err.didYouMean.length > 0
                  ? {
                      did_you_mean: err.didYouMean[0],
                      didYouMean: err.didYouMean,
                    }
                  : {}),
                error: err.message,
              }),
            },
          ],
        };
      }
      if (err instanceof PolicyRefusalError) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                schemaVersion: 'error.v1',
                status: 'refused',
                code: err.code,
                executed: false,
                tool: name,
                ...(err.details ?? {}),
                error: err.message,
              }),
            },
          ],
        };
      }
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
              tool: name,
            }),
          },
        ],
      };
    }
  }

  private async dispatchTool(
    name: SigCurveToolName,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    switch (name) {
      case 'workspace_info': {
        const includeResults = Boolean(args.includeResults);
        return {
          schemaVersion: this.workspace.schemaVersion,
          id: this.workspace.id,
          name: this.workspace.name,
          privacyTier: this.privacyTier,
          workspaceRoot:
            this.privacyTier === 'open_local_default'
              ? this.workspaceRoot
              : '[REDACTED_SUMMARY_ONLY]',
          tables: this.workspace.tables.map((t) => ({
            id: t.id,
            name: t.name,
            kind: t.kind,
            activeExclusions: countActiveExclusions(t),
          })),
          transforms: this.workspace.transforms.map((tr) => ({
            id: tr.id,
            name: tr.name,
            sourceId: tr.sourceId,
            steps: tr.steps.length,
          })),
          analyses: this.workspace.analyses.map((a) => ({
            id: a.id,
            name: a.name,
            sourceId: a.sourceId,
            kind: a.spec.kind,
          })),
          plots: this.workspace.plots.map((p) => ({
            id: p.id,
            name: p.name,
            kind: p.kind,
            representation: p.representation,
            widthMm: p.widthMm,
            heightMm: p.heightMm,
          })),
          layouts: this.workspace.layouts.map((l) => ({
            id: l.id,
            name: l.name,
            journalPreset: l.journalPreset,
            panels: l.panels.length,
          })),
          diagnosticsCount: this.workspace.computedSnapshot?.diagnostics.length ?? 0,
          ...(includeResults ? { results: this.workspace.computedSnapshot?.results ?? {} } : {}),
        };
      }

      case 'create_table': {
        let candidate: unknown;
        if (args.table && typeof args.table === 'object') {
          const rawTable = args.table as Record<string, unknown>;
          candidate = Array.isArray(rawTable.exclusions)
            ? rawTable
            : { ...rawTable, exclusions: [] };
        } else {
          const kind = (args.kind as TableKind | undefined) ?? 'column';
          const id = (args.id as string | undefined) ?? `tbl-${crypto.randomBytes(3).toString('hex')}`;
          const tableName = (args.name as string | undefined) ?? `Table ${this.workspace.tables.length + 1}`;
          candidate = buildTableFromShorthand(kind, id, tableName, args);
        }
        const parsedTable = DataTableSchema.safeParse(candidate);
        if (!parsedTable.success) {
          const detail = parsedTable.error.issues
            .slice(0, 5)
            .map((iss) => `${iss.path.join('.') || '(root)'}: ${iss.message}`)
            .join('; ');
          throw new Error(`Invalid DataTable payload for create_table: ${detail}`);
        }
        const table: DataTable = parsedTable.data;
        const idx = this.workspace.tables.findIndex((t) => t.id === table.id);
        if (idx >= 0) this.workspace.tables[idx] = table;
        else this.workspace.tables.push(table);
        const summary = `Created ${table.kind} table "${table.name}"`;
        this.appendProvenance('create_table', summary, table.id);
        const prefilledExclCount = countActiveExclusions(table);
        if (prefilledExclCount > 0) {
          this.appendProvenance(
            'toggle_exclusion',
            `Created table "${table.name}" with ${prefilledExclCount} prefilled active exclusion(s)`,
            table.id,
          );
        }
        this.recompute();
        this.emitBridge('table:update', {
          agentAction: 'create_table',
          summary,
          tableId: table.id,
          kind: table.kind,
          workspace: this.workspace,
        });
        this.emitAgentActivity('create_table', summary, { tableId: table.id });
        return { ok: true, tableId: table.id, name: table.name, kind: table.kind };
      }

      case 'update_cells': {
        const tableId = String(args.tableId ?? '');
        const updates = Array.isArray(args.updates)
          ? (args.updates as Array<{
              columnId: string;
              subcolumnIndex?: number;
              rowIndex: number;
              value: number | string | null;
            }>)
          : [];
        const tableIdx = this.workspace.tables.findIndex((t) => t.id === tableId);
        if (tableIdx < 0) throw new Error(`Table "${tableId}" not found`);
        const liveTable = this.workspace.tables[tableIdx]!;
        for (const u of updates) {
          const subIdx = u.subcolumnIndex ?? 0;
          if (!Number.isInteger(subIdx) || subIdx < 0 || subIdx > MAX_UPDATE_SUBCOLUMN_INDEX) {
            throw new Error(
              `Invalid subcolumnIndex ${String(subIdx)}: must be an integer between 0 and ${MAX_UPDATE_SUBCOLUMN_INDEX}`,
            );
          }
          if (!Number.isInteger(u.rowIndex) || u.rowIndex < 0 || u.rowIndex > MAX_UPDATE_ROW_INDEX) {
            throw new Error(
              `Invalid rowIndex ${String(u.rowIndex)}: must be an integer between 0 and ${MAX_UPDATE_ROW_INDEX}`,
            );
          }
        }
        // Apply all cell edits atomically on a clone so partial failures never leave unlogged mutations
        const stagedTable = structuredClone(liveTable);
        let updatedCount = 0;
        for (const u of updates) {
          applyCellUpdate(stagedTable, u.columnId, u.subcolumnIndex ?? 0, u.rowIndex, u.value);
          updatedCount++;
        }
        this.workspace.tables[tableIdx] = stagedTable;
        const table = stagedTable;
        const summary = `Updated ${updatedCount} cell(s) in "${table.name}"`;
        this.appendProvenance('update_cells', summary, table.id);
        this.recompute();
        this.emitBridge('table:update', {
          agentAction: 'update_cells',
          summary,
          tableId: table.id,
          updatedCount,
          workspace: this.workspace,
        });
        this.emitAgentActivity('update_cells', summary, { tableId: table.id });
        return { ok: true, tableId: table.id, updatedCount };
      }

      case 'import_file': {
        const merge = Boolean(args.merge);
        let importedWs: SigCurveWorkspace;
        let detectedFormat = 'fixture';
        let warnings: string[] = [];
        let instrumentInfo: LoadedInstrumentMetadata | undefined;

        if (typeof args.fixtureId === 'string' && args.fixtureId.trim().length > 0) {
          const fx = getFixtureWorkspace(args.fixtureId.trim());
          if (!fx) throw new Error(`Unknown fixtureId "${args.fixtureId}"`);
          importedWs = fx;
        } else if (typeof args.filePath === 'string' && args.filePath.trim().length > 0) {
          const safePath = resolveSafeWorkspacePath(this.workspaceRoot, args.filePath);
          const loaded = loadWorkspaceFromPath(safePath, {
            tableKind: args.tableKind as TableKind | undefined,
            adapterId: args.instrumentId as InstrumentId | undefined,
          });
          importedWs = loaded.workspace;
          detectedFormat = loaded.detectedFormat;
          warnings = loaded.warnings;
          instrumentInfo = loaded.instrument;
        } else {
          throw new Error('import_file requires either filePath or fixtureId');
        }

        const prevProvenance = [...this.workspace.provenance];
        if (merge) {
          const deduped = deduplicateImportedWorkspaceIds(this.workspace, importedWs, instrumentInfo);
          importedWs = deduped.workspace;
          instrumentInfo = deduped.instrument;
          this.workspace.tables.push(...importedWs.tables);
          this.workspace.transforms.push(...importedWs.transforms);
          this.workspace.analyses.push(...importedWs.analyses);
          this.workspace.plots.push(...importedWs.plots);
          this.workspace.layouts.push(...importedWs.layouts);
          const seenIds = new Set(this.workspace.provenance.map((p) => p.id));
          for (const p of importedWs.provenance) {
            if (!seenIds.has(p.id)) {
              this.workspace.provenance.push(p);
              seenIds.add(p.id);
            }
          }
        } else {
          // Carry forward prior provenance history so replacing a workspace never erases prior AI audit entries
          const seenIds = new Set(prevProvenance.map((p) => p.id));
          const mergedProv = [...prevProvenance];
          for (const p of importedWs.provenance) {
            if (!seenIds.has(p.id)) {
              mergedProv.push(p);
              seenIds.add(p.id);
            }
          }
          this.workspace = { ...importedWs, provenance: mergedProv };
        }
        const summary = instrumentInfo
          ? `Imported ${instrumentInfo.displayName} (${instrumentInfo.recipeLabel}, ${importedWs.tables.length} table(s), ${importedWs.plots.length} plot(s))`
          : `Imported ${importedWs.tables.length} table(s) (${detectedFormat})`;
        this.appendProvenance('import_file', summary);
        this.recompute();
        this.emitBridge('workspace:update', {
          agentAction: 'import_file',
          summary,
          workspaceId: this.workspace.id,
          tables: this.workspace.tables.length,
          ...(instrumentInfo ? { instrument: instrumentInfo } : {}),
          workspace: this.workspace,
        });
        this.emitAgentActivity('import_file', summary, {
          tableId: instrumentInfo?.primaryTableId ?? importedWs.tables[0]?.id,
          plotId: instrumentInfo?.primaryPlotId ?? importedWs.plots[0]?.id,
        });
        return {
          ok: true,
          detectedFormat,
          workspaceId: this.workspace.id,
          tableIds: importedWs.tables.map((t) => t.id),
          plotIds: importedWs.plots.map((p) => p.id),
          layoutIds: importedWs.layouts.map((l) => l.id),
          ...(instrumentInfo ? { instrument: instrumentInfo } : {}),
          warnings,
        };
      }

      case 'export_file': {
        const rawPath = String(args.filePath ?? '');
        const safePath = resolveSafeWorkspacePath(this.workspaceRoot, rawPath);
        assertAllowedOutputExtension(safePath, ALLOWED_EXPORT_FILE_EXTENSIONS, 'export_file');
        if (args.format !== undefined) {
          const fmtStr = String(args.format);
          if (!ALLOWED_EXPORT_FILE_FORMATS.has(fmtStr)) {
            throw new Error(
              `Invalid format "${fmtStr}" for export_file: expected one of ${Array.from(ALLOWED_EXPORT_FILE_FORMATS).join(', ')}`,
            );
          }
        }
        const saved = saveWorkspaceToPath(this.workspace, safePath, {
          format: args.format as 'sigcurve' | 'pzfx' | 'prism' | 'xlsx' | 'csv' | 'tsv' | undefined,
          tableId: args.tableId as string | undefined,
          stripComputedSnapshot: Boolean(args.stripComputedSnapshot),
        });
        return {
          ok: true,
          path: this.formatReturnedWorkspacePath(safePath),
          format: saved.format,
          bytesWritten: saved.bytesWritten,
        };
      }

      case 'toggle_exclusion': {
        const tableId = String(args.tableId ?? '');
        const table = this.workspace.tables.find((t) => t.id === tableId);
        if (!table) throw new Error(`Table "${tableId}" not found`);
        const subcolumnIndex = args.subcolumnIndex === undefined ? 0 : Number(args.subcolumnIndex);
        const rowIndex = Number(args.rowIndex);
        if (
          !Number.isInteger(subcolumnIndex) ||
          subcolumnIndex < 0 ||
          subcolumnIndex > MAX_UPDATE_SUBCOLUMN_INDEX
        ) {
          throw new Error(
            `Invalid subcolumnIndex ${String(args.subcolumnIndex)}: must be an integer between 0 and ${MAX_UPDATE_SUBCOLUMN_INDEX}`,
          );
        }
        if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex > MAX_UPDATE_ROW_INDEX) {
          throw new Error(
            `Invalid rowIndex ${String(args.rowIndex)}: must be an integer between 0 and ${MAX_UPDATE_ROW_INDEX}`,
          );
        }
        if (
          args.source !== undefined &&
          args.source !== 'manual' &&
          args.source !== 'rout' &&
          args.source !== 'grubbs'
        ) {
          throw new Error(
            `Invalid exclusion source "${String(args.source)}": expected "manual", "rout", or "grubbs"`,
          );
        }
        const ref: CellRef = {
          columnId: String(args.columnId ?? ''),
          subcolumnIndex,
          rowIndex,
        };
        const existing = table.exclusions.find(
          (e) =>
            e.cellRef.columnId === ref.columnId &&
            e.cellRef.subcolumnIndex === ref.subcolumnIndex &&
            e.cellRef.rowIndex === ref.rowIndex,
        );
        const desiredActive =
          typeof args.active === 'boolean' ? args.active : existing ? !existing.active : true;
        const entry: CellExclusion = {
          id: existing?.id ?? `excl-${crypto.randomBytes(3).toString('hex')}`,
          cellRef: ref,
          active: desiredActive,
          // Agent-toggled exclusions are always recorded as 'manual' (only statistical detect_outliers sets 'rout'/'grubbs')
          source: 'manual',
          reason:
            (args.reason as string | undefined) ??
            existing?.reason ??
            (desiredActive ? 'Excluded via MCP agent' : 'Restored via MCP agent'),
          ...(args.ruleDetail !== undefined ? { ruleDetail: String(args.ruleDetail) } : {}),
          timestamp: new Date().toISOString(),
        };
        if (existing) {
          Object.assign(existing, entry);
        } else {
          table.exclusions.push(entry);
        }
        const summary = `${desiredActive ? 'Excluded' : 'Restored'} cell (${ref.columnId}, sub ${ref.subcolumnIndex}, row ${ref.rowIndex})`;
        this.appendProvenance('toggle_exclusion', summary, table.id);
        this.recompute();
        this.emitBridge('exclusion:toggle', {
          agentAction: 'toggle_exclusion',
          summary,
          tableId: table.id,
          exclusion: entry,
          workspace: this.workspace,
        });
        this.emitAgentActivity('toggle_exclusion', summary, { tableId: table.id });
        return {
          ok: true,
          tableId: table.id,
          exclusion: entry,
          activeExclusions: countActiveExclusions(table),
        };
      }

      case 'apply_transform': {
        const requestedSourceId =
          typeof args.sourceId === 'string' && args.sourceId.trim().length > 0
            ? args.sourceId.trim()
            : undefined;
        const resolvedSource = this.resolveSourceTable(requestedSourceId);
        const sourceId = resolvedSource.id;
        const id =
          typeof args.id === 'string' && args.id.trim().length > 0
            ? args.id.trim()
            : `tr-${crypto.randomBytes(3).toString('hex')}`;
        const trName =
          typeof args.name === 'string' && args.name.trim().length > 0
            ? args.name.trim()
            : `Transform (${id})`;
        const steps = normalizeAndValidateTransformSteps(args.steps);
        const node: TransformNode = { id, name: trName, sourceId, steps, enabled: true };
        const idx = this.workspace.transforms.findIndex((t) => t.id === id);
        const prevNode = idx >= 0 ? this.workspace.transforms[idx] : undefined;
        if (idx >= 0) this.workspace.transforms[idx] = node;
        else this.workspace.transforms.push(node);
        const evalRes = this.recompute();
        if (evalRes.errors[id]) {
          if (idx >= 0 && prevNode) this.workspace.transforms[idx] = prevNode;
          else this.workspace.transforms = this.workspace.transforms.filter((t) => t.id !== id);
          this.recompute();
          throw new Error(evalRes.errors[id]);
        }
        const summary = `Applied transform "${trName}" on ${sourceId}`;
        this.appendProvenance('apply_transform', summary, id);
        this.emitBridge('workspace:update', {
          agentAction: 'apply_transform',
          summary,
          transformId: id,
          workspace: this.workspace,
        });
        this.emitAgentActivity('apply_transform', summary, { tableId: sourceId });
        return {
          ok: true,
          transformId: id,
          derivedTable: evalRes.snapshot.derivedTables[id],
        };
      }

      case 'run_descriptive': {
        const alpha = parseOptionalAlpha(args, 'run_descriptive');
        const ciLevel =
          args.ciLevel !== undefined
            ? parseStrictUnitInterval(args.ciLevel, 'ciLevel', 'run_descriptive')
            : args.confidenceLevel !== undefined
              ? parseStrictUnitInterval(args.confidenceLevel, 'confidenceLevel', 'run_descriptive')
              : undefined;
        const spec = validateAnalysisSpec(
          {
            kind: 'descriptive',
            ...(args.columnIds !== undefined ? { columnIds: args.columnIds } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
            ...(ciLevel !== undefined ? { ciLevel } : {}),
          },
          'run_descriptive',
        );
        return this.runAdHocOrSavedAnalysis(
          args.sourceId as string | undefined,
          spec,
          'Descriptive Statistics',
          Boolean(args.saveAnalysis),
        );
      }

      case 'check_assumptions': {
        const alpha = parseOptionalAlpha(args, 'check_assumptions');
        const spec = validateAnalysisSpec(
          {
            kind: 'assumptions',
            ...(args.columnIds !== undefined ? { columnIds: args.columnIds } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
            ...(args.tests !== undefined ? { tests: args.tests } : {}),
          },
          'check_assumptions',
        );
        return this.runAdHocOrSavedAnalysis(
          args.sourceId as string | undefined,
          spec,
          'Normality & Homoscedasticity Assumptions',
          Boolean(args.saveAnalysis),
        );
      }

      case 'detect_outliers': {
        const table = this.resolveSourceTable(args.sourceId as string | undefined);
        const alpha = parseOptionalAlpha(args, 'detect_outliers') ?? 0.05;
        const spec = validateAnalysisSpec(
          {
            kind: 'outliers',
            method: args.method !== undefined ? args.method : 'rout',
            qPercent: args.qPercent !== undefined ? args.qPercent : 1.0,
            alpha,
            ...(args.columnIds !== undefined ? { columnIds: args.columnIds } : {}),
            autoExclude: Boolean(args.autoExclude),
          },
          'detect_outliers',
        );
        if (spec.kind !== 'outliers') {
          throw new Error('Unexpected analysis spec kind for detect_outliers');
        }
        const method = spec.method;
        const qPercent = spec.qPercent ?? 1.0;
        const effAlpha = spec.alpha ?? 0.05;
        const saveOutliersNode = Boolean(args.saveAnalysis);
        const outlierNodeId = saveOutliersNode
          ? `an-outliers-${crypto.randomBytes(3).toString('hex')}`
          : 'adhoc-outliers';
        const node: AnalysisNode = {
          id: outlierNodeId,
          name: `Outliers (${method.toUpperCase()})`,
          sourceId: table.id,
          enabled: true,
          spec,
        };
        const result = evaluateAnalysisNode(node, table);
        const methodSignature =
          result.methodSignature ?? getMethodSignatureForAnalysis(node.spec, result);
        const enrichedResult: AnalysisResult = result.methodSignature
          ? result
          : { ...result, methodSignature };
        if (saveOutliersNode) {
          this.workspace.analyses.push(node);
        }
        let excludedCount = 0;
        let flaggedCount = 0;
        if (result.kind === 'outliers') {
          for (const grp of result.perGroup) {
            for (const det of grp.detected) {
              if (det.flagged) flaggedCount++;
            }
          }
        }
        if (Boolean(args.autoExclude) && result.kind === 'outliers') {
          const rawTable = this.resolveMutableRawTableForExclusion(table.id);
          const rawIdx = this.workspace.tables.findIndex((t) => t.id === rawTable.id);
          // Stage exclusions on a clone so partial failure never leaves unlogged exclusion mutations
          const stagedTable = structuredClone(rawTable);
          for (const grp of result.perGroup) {
            for (const det of grp.detected) {
              if (!det.flagged) continue;
              const cellRef: CellRef = {
                columnId: grp.groupId,
                subcolumnIndex: det.subcolumnIndex,
                rowIndex: det.rowIndex,
              };
              if (!isCellRefInBounds(stagedTable, cellRef)) {
                throw new Error(
                  `Outlier coordinate (${cellRef.columnId}, sub ${cellRef.subcolumnIndex}, row ${cellRef.rowIndex}) is out of bounds for table "${stagedTable.id}"`,
                );
              }
              const existingExcl = stagedTable.exclusions.find(
                (e) =>
                  e.cellRef.columnId === cellRef.columnId &&
                  e.cellRef.subcolumnIndex === cellRef.subcolumnIndex &&
                  e.cellRef.rowIndex === cellRef.rowIndex,
              );
              const ruleDetail = `${method.toUpperCase()} (${method === 'rout' ? `Q = ${qPercent}%` : `alpha = ${effAlpha}`}, score = ${det.score.toFixed(2)})`;
              if (existingExcl) {
                if (!existingExcl.active) {
                  existingExcl.active = true;
                  existingExcl.source = method;
                  existingExcl.ruleDetail = ruleDetail;
                  existingExcl.reason = `Flagged by ${method.toUpperCase()} outlier detection`;
                  existingExcl.timestamp = new Date().toISOString();
                  excludedCount++;
                }
              } else {
                stagedTable.exclusions.push({
                  id: `excl-out-${crypto.randomBytes(3).toString('hex')}`,
                  cellRef,
                  active: true,
                  source: method,
                  ruleDetail,
                  reason: `Flagged by ${method.toUpperCase()} outlier detection`,
                  timestamp: new Date().toISOString(),
                });
                excludedCount++;
              }
            }
          }
          if (excludedCount > 0 && rawIdx >= 0) {
            this.workspace.tables[rawIdx] = stagedTable;
          }
        }
        // Always record every outlier-screening attempt to the tamper-evident Attempt Ledger
        // and workspace provenance (even when autoExclude=false) so Q%/alpha threshold shopping cannot go unrecorded.
        const ledgerEntry = this.appendAttemptLedger({
          tool: 'detect_outliers',
          analysisKind: 'outliers',
          sourceId: table.id,
          ...(saveOutliersNode ? { analysisId: outlierNodeId } : {}),
          saved: saveOutliersNode || excludedCount > 0,
          spec,
        });
        const summary =
          excludedCount > 0
            ? `Auto-excluded ${excludedCount} ${method.toUpperCase()} outlier(s) in "${table.name}" (attempt #${ledgerEntry.seq})`
            : `Screened "${table.name}" for ${method.toUpperCase()} outliers (${method === 'rout' ? `Q=${qPercent}%` : `alpha=${effAlpha}`}, ${flaggedCount} flagged, autoExclude=${Boolean(args.autoExclude)}, attempt #${ledgerEntry.seq})`;
        this.appendProvenance(
          excludedCount > 0 ? 'detect_outliers' : 'detect_outliers_screen',
          summary,
          table.id,
          {
            method,
            qPercent,
            alpha: effAlpha,
            flaggedCount,
            autoExclude: Boolean(args.autoExclude),
            excludedCount,
            attemptIndex: ledgerEntry.seq,
            attemptEntryHash: ledgerEntry.entryHash,
          },
        );
        if (excludedCount > 0 || saveOutliersNode) {
          this.recompute();
        }
        if (excludedCount > 0) {
          this.emitBridge('exclusion:toggle', {
            agentAction: 'detect_outliers',
            summary,
            tableId: table.id,
            excludedCount,
            workspace: this.workspace,
          });
          this.emitAgentActivity('detect_outliers', summary, { tableId: table.id });
        }
        return {
          ...(saveOutliersNode ? { analysisId: outlierNodeId } : {}),
          methodSignature,
          result: enrichedResult,
          autoExcludedCount: excludedCount,
          attemptIndex: ledgerEntry.seq,
          attemptCount: this.attemptLedger.length,
          attemptEntryHash: ledgerEntry.entryHash,
        };
      }

      case 'run_hypothesis_test': {
        const kind = String(args.kind ?? '');
        const alpha = parseOptionalAlpha(args, 'run_hypothesis_test');
        let rawSpec: Record<string, unknown>;
        if (kind === 'one_sample_test') {
          rawSpec = {
            kind: 'one_sample_test',
            method: args.method !== undefined ? args.method : 'one_sample_t',
            hypotheticalMean: args.hypotheticalMean !== undefined ? args.hypotheticalMean : 0,
            ...(alpha !== undefined ? { alpha } : {}),
            ...(args.tail !== undefined ? { tail: args.tail } : {}),
            ...(args.columnIds !== undefined ? { columnIds: args.columnIds } : {}),
            ...(args.continuityCorrection !== undefined
              ? { continuityCorrection: args.continuityCorrection }
              : {}),
            ...(args.zeroHandling !== undefined ? { zeroHandling: args.zeroHandling } : {}),
          };
        } else if (kind === 'contingency') {
          rawSpec = {
            kind: 'contingency',
            method: args.method !== undefined ? args.method : 'fisher_exact',
            ...(args.yatesCorrection !== undefined ? { yatesCorrection: args.yatesCorrection } : {}),
            ...(args.ciMethod !== undefined ? { ciMethod: args.ciMethod } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
          };
        } else if (kind === 'two_sample_test') {
          rawSpec = {
            kind: 'two_sample_test',
            method: args.method !== undefined ? args.method : 'welch_t',
            ...(args.groupAId !== undefined ? { groupAId: String(args.groupAId) } : {}),
            ...(args.groupBId !== undefined ? { groupBId: String(args.groupBId) } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
            ...(args.tail !== undefined ? { tail: args.tail } : {}),
            ...(args.continuityCorrection !== undefined
              ? { continuityCorrection: args.continuityCorrection }
              : {}),
            ...(args.zeroHandling !== undefined ? { zeroHandling: args.zeroHandling } : {}),
          };
        } else {
          throw new Error(
            `Invalid kind "${kind}" for run_hypothesis_test: expected "one_sample_test", "two_sample_test", or "contingency"`,
          );
        }
        const spec = validateAnalysisSpec(rawSpec, 'run_hypothesis_test');
        const overrideDesign =
          args.design !== undefined ? StudyDesignSchema.parse(args.design) : undefined;
        return this.runAdHocOrSavedAnalysis(
          args.sourceId as string | undefined,
          spec,
          `Hypothesis Test (${String(args.method ?? kind)})`,
          args.saveAnalysis !== false,
          undefined,
          'run_hypothesis_test',
          { overrideDesign },
        );
      }

      case 'run_anova_reml': {
        const kind = String(args.kind ?? '');
        const alpha = parseOptionalAlpha(args, 'run_anova_reml');
        let rawSpec: Record<string, unknown>;
        if (kind === 'two_way_anova') {
          rawSpec = {
            kind: 'two_way_anova',
            method: args.method !== undefined ? args.method : 'ordinary_type3',
            ...(args.sphericityCorrection !== undefined
              ? { sphericityCorrection: args.sphericityCorrection }
              : {}),
            ...(args.postHoc !== undefined ? { postHoc: args.postHoc } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
          };
        } else if (kind === 'reml_mixed') {
          rawSpec = {
            kind: 'reml_mixed',
            design: args.design !== undefined ? args.design : 'two_way_rm_row',
            ...(args.dfMethod !== undefined ? { dfMethod: args.dfMethod } : {}),
            ...(args.postHoc !== undefined ? { postHoc: args.postHoc } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
          };
        } else if (kind === 'nested_model') {
          rawSpec = {
            kind: 'nested_model',
            method: args.method !== undefined ? args.method : 'nested_one_way_anova',
            ...(args.postHoc !== undefined ? { postHoc: args.postHoc } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
          };
        } else if (kind === 'one_way_anova') {
          rawSpec = {
            kind: 'one_way_anova',
            method: args.method !== undefined ? args.method : 'ordinary',
            ...(args.sphericityCorrection !== undefined
              ? { sphericityCorrection: args.sphericityCorrection }
              : {}),
            ...(args.columnIds !== undefined ? { columnIds: args.columnIds } : {}),
            ...(args.postHoc !== undefined ? { postHoc: args.postHoc } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
          };
        } else {
          throw new Error(
            `Invalid kind "${kind}" for run_anova_reml: expected "one_way_anova", "two_way_anova", "reml_mixed", or "nested_model"`,
          );
        }
        const spec = validateAnalysisSpec(rawSpec, 'run_anova_reml');
        const overrideDesign =
          args.studyDesign !== undefined ? StudyDesignSchema.parse(args.studyDesign) : undefined;
        return this.runAdHocOrSavedAnalysis(
          args.sourceId as string | undefined,
          spec,
          `ANOVA / REML (${kind})`,
          args.saveAnalysis !== false,
          undefined,
          'run_anova_reml',
          { overrideDesign },
        );
      }

      case 'run_survival': {
        const alpha = parseOptionalAlpha(args, 'run_survival');
        const spec = validateAnalysisSpec(
          {
            kind: 'survival',
            ...(args.comparisonTest !== undefined ? { comparisonTest: args.comparisonTest } : {}),
            ...(args.ciType !== undefined ? { ciType: args.ciType } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
            ...(args.riskTableTimes !== undefined ? { riskTableTimes: args.riskTableTimes } : {}),
            ...(args.trendScores !== undefined ? { trendScores: args.trendScores } : {}),
          },
          'run_survival',
        );
        return this.runAdHocOrSavedAnalysis(
          args.sourceId as string | undefined,
          spec,
          'Kaplan-Meier Survival Analysis',
          args.saveAnalysis !== false,
          undefined,
          'run_survival',
        );
      }

      case 'run_roc': {
        const alpha = parseOptionalAlpha(args, 'run_roc');
        const spec = validateAnalysisSpec(
          {
            kind: 'roc',
            ...(args.controlColumnId !== undefined
              ? { controlColumnId: String(args.controlColumnId) }
              : {}),
            ...(args.caseColumnId !== undefined ? { caseColumnId: String(args.caseColumnId) } : {}),
            ...(args.curves !== undefined ? { curves: args.curves } : {}),
            ...(args.seMethod !== undefined ? { seMethod: args.seMethod } : {}),
            ...(args.direction !== undefined ? { direction: args.direction } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
          },
          'run_roc',
        );
        return this.runAdHocOrSavedAnalysis(
          args.sourceId as string | undefined,
          spec,
          'ROC Curve Analysis',
          args.saveAnalysis !== false,
          undefined,
          'run_roc',
        );
      }

      case 'run_correlation_pca': {
        const kind = String(args.kind ?? '');
        const alpha = parseOptionalAlpha(args, 'run_correlation_pca');
        let rawSpec: Record<string, unknown>;
        if (kind === 'pca') {
          rawSpec = {
            kind: 'pca',
            ...(args.columnIds !== undefined ? { columnIds: args.columnIds } : {}),
            ...(args.standardize !== undefined ? { standardize: args.standardize } : {}),
            ...(args.maxComponents !== undefined ? { maxComponents: args.maxComponents } : {}),
            ...(args.groupColumnId !== undefined
              ? { groupColumnId: String(args.groupColumnId) }
              : {}),
          };
        } else if (kind === 'correlation') {
          rawSpec = {
            kind: 'correlation',
            method: args.method !== undefined ? args.method : 'pearson',
            ...(args.columnIds !== undefined ? { columnIds: args.columnIds } : {}),
            ...(args.fdrAdjust !== undefined ? { fdrAdjust: args.fdrAdjust } : {}),
            ...(alpha !== undefined ? { alpha } : {}),
          };
        } else {
          throw new Error(
            `Invalid kind "${kind}" for run_correlation_pca: expected "correlation" or "pca"`,
          );
        }
        const spec = validateAnalysisSpec(rawSpec, 'run_correlation_pca');
        return this.runAdHocOrSavedAnalysis(
          args.sourceId as string | undefined,
          spec,
          kind === 'pca' ? 'Principal Component Analysis' : 'Correlation Matrix',
          Boolean(args.saveAnalysis),
        );
      }

      case 'fit_curve': {
        const table = this.resolveSourceTable(args.sourceId as string | undefined);
        const alpha = parseOptionalAlpha(args, 'fit_curve') ?? 0.05;
        const spec = validateAnalysisSpec(
          {
            kind: 'nonlinear_regression',
            equationId: args.equationId !== undefined ? args.equationId : 'log_inhibitor_4pl',
            ...(args.customExpression !== undefined
              ? { customExpression: String(args.customExpression) }
              : {}),
            ...(args.seriesIds !== undefined ? { seriesIds: args.seriesIds } : {}),
            ...(args.constraints !== undefined ? { constraints: args.constraints } : {}),
            ...(args.weighting !== undefined ? { weighting: args.weighting } : {}),
            ...(args.robustLoss !== undefined ? { robustLoss: args.robustLoss } : {}),
            ...(args.routQPercent !== undefined ? { routQPercent: args.routQPercent } : {}),
            ciMethod: args.ciMethod !== undefined ? args.ciMethod : 'profile_likelihood',
            alpha,
            ...(args.compareWith !== undefined ? { compareWith: args.compareWith } : {}),
            ...(args.interpolateUnknowns !== undefined
              ? { interpolateUnknowns: args.interpolateUnknowns }
              : {}),
            ...(args.demingVarianceRatio !== undefined
              ? { demingVarianceRatio: args.demingVarianceRatio }
              : {}),
          },
          'fit_curve',
        );
        if (spec.kind !== 'nonlinear_regression') {
          throw new Error('Unexpected analysis spec kind for fit_curve');
        }
        const equationId = spec.equationId;
        const save = args.saveAnalysis !== false;
        const id =
          typeof args.id === 'string' && args.id.trim().length > 0
            ? args.id.trim()
            : `an-fit-${table.id}-${equationId}`;
        const label =
          typeof args.name === 'string' && args.name.trim().length > 0
            ? args.name.trim()
            : `Nonlinear Fit (${equationId})`;
        const out = this.runAdHocOrSavedAnalysis(table.id, spec, label, save, id, 'fit_curve', {
          includeArrays: Boolean(args.includeArrays),
        });
        if (save) {
          const summary = `Fitted ${equationId} on "${table.name}"`;
          this.emitBridge('curve:fit', {
            agentAction: 'fit_curve',
            summary,
            analysisId: id,
            equationId,
            sourceId: table.id,
            workspace: this.workspace,
          });
        }
        return out;
      }

      case 'compare_models': {
        const requestedAnalysisId =
          typeof args.analysisId === 'string' && args.analysisId.trim().length > 0
            ? args.analysisId.trim()
            : undefined;
        let analysisSpec: NonlinearRegressionSpec | undefined;
        let analysisSourceId: string | undefined;
        if (requestedAnalysisId) {
          const found = this.workspace.analyses.find((a) => a.id === requestedAnalysisId);
          if (!found || found.spec.kind !== 'nonlinear_regression') {
            throw new Error(
              `Nonlinear regression analysis "${requestedAnalysisId}" not found in workspace`,
            );
          }
          analysisSpec = found.spec;
          analysisSourceId = found.sourceId;
        }
        const table = this.resolveSourceTable(
          (args.sourceId as string | undefined) ?? analysisSourceId,
        );
        if (table.kind !== 'xy') {
          throw new Error(`compare_models requires an XY table, got "${table.kind}"`);
        }

        const nullEqParsed = EquationIdSchema.safeParse(args.nullEquationId ?? 'log_inhibitor_3pl');
        if (!nullEqParsed.success) {
          throw new Error(`Invalid nullEquationId "${String(args.nullEquationId)}" for compare_models`);
        }
        const altEqParsed = EquationIdSchema.safeParse(args.altEquationId ?? 'log_inhibitor_4pl');
        if (!altEqParsed.success) {
          throw new Error(`Invalid altEquationId "${String(args.altEquationId)}" for compare_models`);
        }
        const nullEq = nullEqParsed.data;
        const altEq = altEqParsed.data;

        if (args.method !== undefined && args.method !== 'extra_ss_f' && args.method !== 'aicc') {
          throw new Error(
            `Invalid method "${String(args.method)}" for compare_models: expected "extra_ss_f" or "aicc"`,
          );
        }
        if (args.weighting !== undefined && !WeightingModeSchema.safeParse(args.weighting).success) {
          throw new Error(`Invalid weighting "${String(args.weighting)}" for compare_models`);
        }
        if (args.robustLoss !== undefined && !RobustLossModeSchema.safeParse(args.robustLoss).success) {
          throw new Error(`Invalid robustLoss "${String(args.robustLoss)}" for compare_models`);
        }
        if (args.constraints !== undefined) {
          if (!args.constraints || typeof args.constraints !== 'object' || Array.isArray(args.constraints)) {
            throw new Error('Invalid constraints for compare_models: expected an object');
          }
          for (const [k, v] of Object.entries(args.constraints as Record<string, unknown>)) {
            const parsedConstraint = ParameterConstraintSchema.safeParse(v);
            if (!parsedConstraint.success) {
              const detail = parsedConstraint.error.issues.map((i) => i.message).join('; ');
              throw new Error(
                `Invalid constraint for parameter "${k}" in compare_models${detail ? `: ${detail}` : ''}`,
              );
            }
          }
        }
        if (args.routQPercent !== undefined) {
          const q = Number(args.routQPercent);
          if (typeof args.routQPercent !== 'number' || !Number.isFinite(q) || q <= 0 || q > 50) {
            throw new Error(`Invalid routQPercent "${String(args.routQPercent)}": expected number in (0, 50]`);
          }
        }

        const explicitAlpha = parseOptionalAlpha(args, 'compare_models');
        const effAlpha = explicitAlpha ?? analysisSpec?.alpha ?? 0.05;
        const confidenceLevel = 1 - effAlpha;

        const requestedSeriesId =
          typeof args.seriesId === 'string' && args.seriesId.trim().length > 0
            ? args.seriesId.trim()
            : undefined;
        const series = requestedSeriesId
          ? table.series.find((s) => s.id === requestedSeriesId)
          : table.series[0];
        if (!series) {
          throw new Error(
            requestedSeriesId
              ? `Series "${requestedSeriesId}" not found in XY table "${table.id}"`
              : 'XY table contains no Y series to compare',
          );
        }

        const extracted = extractEffectiveXYSeries(table, series.id, confidenceLevel);
        const mergedSpec: Partial<NonlinearRegressionSpec> = {
          ...(analysisSpec ?? {}),
          ...(args.constraints && typeof args.constraints === 'object'
            ? { constraints: args.constraints as Record<string, ParameterConstraint> }
            : {}),
          ...(typeof args.weighting === 'string' ? { weighting: args.weighting as WeightingMode } : {}),
          ...(typeof args.robustLoss === 'string' ? { robustLoss: args.robustLoss as RobustLossMode } : {}),
          ...(typeof args.routQPercent === 'number' ? { routQPercent: args.routQPercent } : {}),
          alpha: effAlpha,
        };
        const fitOpts = {
          ...buildNlregFitOptionsFromSpec(mergedSpec),
          ...(extracted.sd ? { sd: extracted.sd } : {}),
          ...(extracted.nReplicates ? { nReplicates: extracted.nReplicates } : {}),
        };
        const resolvedNullEq: EquationDefinition | EquationId =
          nullEq === 'custom'
            ? compileCustomEquation(
                String(args.nullCustomExpression ?? args.customExpression ?? analysisSpec?.customExpression ?? ''),
              )
            : nullEq;
        const resolvedAltEq: EquationDefinition | EquationId =
          altEq === 'custom'
            ? compileCustomEquation(
                String(args.altCustomExpression ?? args.customExpression ?? analysisSpec?.customExpression ?? ''),
              )
            : altEq;

        const fitNull = fitNonlinear(extracted.xs, extracted.ys, resolvedNullEq, fitOpts);
        const fitAlt = fitNonlinear(extracted.xs, extracted.ys, resolvedAltEq, fitOpts);
        const cmp = compareModels({
          nullModel: {
            id: nullEq,
            name: nullEq,
            n: fitNull.n,
            nFreeParams: fitNull.nFreeParams,
            ssWeighted: fitNull.ssWeighted,
            df: fitNull.df,
          },
          altModel: {
            id: altEq,
            name: altEq,
            n: fitAlt.n,
            nFreeParams: fitAlt.nFreeParams,
            ssWeighted: fitAlt.ssWeighted,
            df: fitAlt.df,
          },
          method: args.method as 'extra_ss_f' | 'aicc' | undefined,
          alpha: effAlpha,
        });
        const methodSignature = getAlgorithmSignature('nlreg_model_compare');
        const ledgerEntry = this.appendAttemptLedger({
          tool: 'compare_models',
          analysisKind: 'nonlinear_model_comparison',
          sourceId: table.id,
          ...(requestedAnalysisId ? { analysisId: requestedAnalysisId } : {}),
          saved: false,
          spec: {
            nullEquationId: nullEq,
            altEquationId: altEq,
            method: (args.method as 'extra_ss_f' | 'aicc' | undefined) ?? 'extra_ss_f',
            alpha: effAlpha,
            seriesId: series.id,
          },
        });
        this.appendProvenance(
          'compare_models',
          `Compared nonlinear models ${nullEq} vs ${altEq} on "${table.name}" (preferred: ${cmp.preferredModel}, attempt #${ledgerEntry.seq})`,
          table.id,
          {
            nullEquationId: nullEq,
            altEquationId: altEq,
            method: cmp.method,
            preferredModel: cmp.preferredModel,
            attemptIndex: ledgerEntry.seq,
            attemptEntryHash: ledgerEntry.entryHash,
          },
        );
        return {
          ...(methodSignature ? { methodSignature } : {}),
          comparison: cmp,
          nullFit: { equation: nullEq, rSquared: fitNull.rSquared, aicc: fitNull.aicc },
          altFit: { equation: altEq, rSquared: fitAlt.rSquared, aicc: fitAlt.aicc },
          attemptIndex: ledgerEntry.seq,
          attemptCount: this.attemptLedger.length,
          attemptEntryHash: ledgerEntry.entryHash,
        };
      }

      case 'interpolate_unknowns': {
        const directionRaw = args.direction ?? 'x_from_y';
        if (directionRaw !== 'x_from_y' && directionRaw !== 'y_from_x') {
          throw new Error(
            `Invalid direction "${String(directionRaw)}" for interpolate_unknowns: expected "x_from_y" or "y_from_x"`,
          );
        }
        const direction: 'x_from_y' | 'y_from_x' = directionRaw;
        if (!Array.isArray(args.values)) {
          throw new Error('interpolate_unknowns requires "values" array of finite numbers');
        }
        const values: number[] = [];
        for (let i = 0; i < args.values.length; i++) {
          const v = args.values[i];
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            throw new Error(`Invalid value at values[${i}] for interpolate_unknowns: expected finite number`);
          }
          values.push(v);
        }
        const explicitAlpha = parseOptionalAlpha(args, 'interpolate_unknowns');
        const requestedAnalysisId =
          typeof args.analysisId === 'string' && args.analysisId.trim().length > 0
            ? args.analysisId.trim()
            : undefined;
        const analysisNode = requestedAnalysisId
          ? this.workspace.analyses.find((a) => a.id === requestedAnalysisId)
          : this.workspace.analyses.find((a) => a.spec.kind === 'nonlinear_regression');
        if (!analysisNode || analysisNode.spec.kind !== 'nonlinear_regression') {
          throw new Error(
            requestedAnalysisId
              ? `Nonlinear regression analysis "${requestedAnalysisId}" not found in workspace`
              : 'No nonlinear_regression analysis found in workspace',
          );
        }
        const table = this.resolveSourceTable(analysisNode.sourceId);
        if (table.kind !== 'xy') throw new Error('Interpolation requires an XY source table');
        const requestedSeriesId =
          typeof args.seriesId === 'string' && args.seriesId.trim().length > 0
            ? args.seriesId.trim()
            : undefined;
        const series = requestedSeriesId
          ? table.series.find((s) => s.id === requestedSeriesId)
          : table.series[0];
        if (!series) {
          throw new Error(
            requestedSeriesId
              ? `Series "${requestedSeriesId}" not found in XY table "${table.id}"`
              : 'Source XY table contains no series',
          );
        }

        const effAlpha = explicitAlpha ?? analysisNode.spec.alpha ?? 0.05;
        const confidenceLevel = 1 - effAlpha;
        const extracted = extractEffectiveXYSeries(table, series.id, confidenceLevel);
        const resolvedEq: EquationDefinition | EquationId =
          analysisNode.spec.equationId === 'custom'
            ? compileCustomEquation(analysisNode.spec.customExpression ?? '')
            : analysisNode.spec.equationId;
        const fitOpts = {
          ...buildNlregFitOptionsFromSpec({ ...analysisNode.spec, alpha: effAlpha }),
          ...(extracted.sd ? { sd: extracted.sd } : {}),
          ...(extracted.nReplicates ? { nReplicates: extracted.nReplicates } : {}),
        };
        const fit = fitNonlinear(extracted.xs, extracted.ys, resolvedEq, fitOpts);
        // Loop, not Math.min(...xs): spreading ~150k rows overflows the call stack
        const xRange: [number, number] = [Infinity, -Infinity];
        for (const x of extracted.xs) {
          if (x < xRange[0]) xRange[0] = x;
          if (x > xRange[1]) xRange[1] = x;
        }
        const points = interpolateUnknowns({
          direction,
          values,
          equation: resolvedEq,
          fit,
          dataXRange: xRange,
        });
        return { analysisId: analysisNode.id, seriesId: series.id, direction, interpolated: points };
      }

      case 'configure_plot': {
        const requestedPlotId =
          typeof args.id === 'string' && args.id.trim().length > 0 ? args.id.trim() : undefined;
        const existing = requestedPlotId
          ? this.workspace.plots.find((p) => p.id === requestedPlotId)
          : undefined;
        const requestedSourceId =
          typeof args.sourceId === 'string' && args.sourceId.trim().length > 0
            ? args.sourceId.trim()
            : undefined;
        const sourceId = requestedSourceId ?? existing?.sourceId ?? this.workspace.tables[0]?.id;
        if (!sourceId) throw new Error('No source table available for plot');
        const table = this.resolveSourceTable(sourceId);

        if (
          args.representation !== undefined &&
          !ColumnRepresentationSchema.safeParse(args.representation).success
        ) {
          throw new Error(`Invalid representation "${String(args.representation)}" for configure_plot`);
        }
        if (args.errorBar !== undefined && !ErrorBarStyleSchema.safeParse(args.errorBar).success) {
          throw new Error(`Invalid errorBar "${String(args.errorBar)}" for configure_plot`);
        }
        let resolvedPalette: PaletteId | undefined;
        if (args.palette !== undefined) {
          const normalized = normalizePaletteId(String(args.palette));
          if (!normalized || !PaletteIdSchema.safeParse(normalized).success) {
            throw new Error(`Invalid palette "${String(args.palette)}" for configure_plot`);
          }
          resolvedPalette = normalized;
        }
        if (args.xScale !== undefined && !ALLOWED_AXIS_SCALES.has(String(args.xScale))) {
          throw new Error(`Invalid xScale "${String(args.xScale)}" for configure_plot`);
        }
        if (args.yScale !== undefined && !ALLOWED_AXIS_SCALES.has(String(args.yScale))) {
          throw new Error(`Invalid yScale "${String(args.yScale)}" for configure_plot`);
        }
        if (
          args.widthMm !== undefined &&
          (typeof args.widthMm !== 'number' || !Number.isFinite(args.widthMm) || args.widthMm <= 0)
        ) {
          throw new Error(`Invalid widthMm "${String(args.widthMm)}": expected positive finite number`);
        }
        if (
          args.heightMm !== undefined &&
          (typeof args.heightMm !== 'number' || !Number.isFinite(args.heightMm) || args.heightMm <= 0)
        ) {
          throw new Error(`Invalid heightMm "${String(args.heightMm)}": expected positive finite number`);
        }
        if (args.analysisIds !== undefined) {
          if (!Array.isArray(args.analysisIds)) {
            throw new Error('Invalid analysisIds for configure_plot: expected array of analysis IDs');
          }
          for (const aid of args.analysisIds) {
            const aidStr = String(aid);
            if (!this.workspace.analyses.some((a) => a.id === aidStr)) {
              throw new Error(`Analysis "${aidStr}" not found in workspace`);
            }
          }
        }

        const preset = args.journalPreset ? getJournalPreset(String(args.journalPreset)) : undefined;

        const base =
          existing ??
          createDefaultPlotSpec({
            id: requestedPlotId ?? `plot-${crypto.randomBytes(3).toString('hex')}`,
            name: (args.name as string | undefined) ?? table.name,
            title: (args.title as string | undefined) ?? table.name,
            sourceId: table.id,
            kind: (args.kind as PlotKind | undefined) ?? inferDefaultPlotKind(table),
            analysisIds:
              (args.analysisIds as string[] | undefined) ??
              this.workspace.analyses.filter((a) => a.sourceId === table.id).map((a) => a.id),
            representation: args.representation as ColumnRepresentation | undefined,
            errorBar: args.errorBar as ErrorBarStyle | undefined,
            palette: resolvedPalette,
            journalPreset: preset?.id,
            widthMm: typeof args.widthMm === 'number' ? args.widthMm : preset?.widthMm,
            heightMm: typeof args.heightMm === 'number' ? args.heightMm : preset?.defaultHeightMm,
            xTitle: args.xTitle as string | undefined,
            yTitle: args.yTitle as string | undefined,
          });

        const sourceChanged = Boolean(existing && requestedSourceId && table.id !== existing.sourceId);
        const updated: PlotSpec = {
          ...base,
          sourceId: table.id,
          ...(args.name ? { name: String(args.name) } : {}),
          ...(args.title !== undefined ? { title: String(args.title) } : {}),
          ...(args.kind ? { kind: args.kind as PlotKind } : {}),
          ...(args.analysisIds
            ? { analysisIds: (args.analysisIds as unknown[]).map(String) }
            : sourceChanged
              ? {
                  analysisIds: this.workspace.analyses
                    .filter((a) => a.sourceId === table.id)
                    .map((a) => a.id),
                }
              : {}),
          ...(args.representation ? { representation: args.representation as ColumnRepresentation } : {}),
          ...(args.errorBar ? { errorBar: args.errorBar as ErrorBarStyle } : {}),
          ...(resolvedPalette ? { palette: resolvedPalette } : {}),
          ...(preset ? { journalPreset: preset.id, widthMm: preset.widthMm, heightMm: preset.defaultHeightMm } : {}),
          ...(typeof args.widthMm === 'number' ? { widthMm: args.widthMm } : {}),
          ...(typeof args.heightMm === 'number' ? { heightMm: args.heightMm } : {}),
          xAxis: {
            ...base.xAxis,
            ...(args.xTitle !== undefined ? { title: String(args.xTitle) } : {}),
            ...(args.xScale ? { scale: args.xScale as PlotSpec['xAxis']['scale'] } : {}),
          },
          yAxis: {
            ...base.yAxis,
            ...(args.yTitle !== undefined ? { title: String(args.yTitle) } : {}),
            ...(args.yScale ? { scale: args.yScale as PlotSpec['yAxis']['scale'] } : {}),
          },
        };

        const idx = this.workspace.plots.findIndex((p) => p.id === updated.id);
        if (idx >= 0) this.workspace.plots[idx] = updated;
        else this.workspace.plots.push(updated);
        const summary = `Configured plot "${updated.name}" (${updated.kind})`;
        this.appendProvenance('configure_plot', summary, updated.id);
        this.recompute();
        this.emitBridge('plot:update', {
          agentAction: 'configure_plot',
          summary,
          plotId: updated.id,
          plot: updated,
          workspace: this.workspace,
        });
        this.emitAgentActivity('configure_plot', summary, {
          tableId: updated.sourceId,
          plotId: updated.id,
        });
        return { ok: true, plot: updated };
      }

      case 'compose_layout': {
        const presetId = (args.journalPreset as JournalPresetId | undefined) ?? 'nature-2col';
        const id = (args.id as string | undefined) ?? `layout-${crypto.randomBytes(3).toString('hex')}`;
        const name = (args.name as string | undefined) ?? 'Figure 1';
        const base = createDefaultLayoutSpec({
          id,
          name,
          journalPreset: presetId,
          widthMm: typeof args.widthMm === 'number' ? args.widthMm : undefined,
          heightMm: typeof args.heightMm === 'number' ? args.heightMm : undefined,
        });

        let panels: LayoutPanel[] = [];
        if (Array.isArray(args.panels)) {
          panels = args.panels as LayoutPanel[];
          for (const panel of panels) {
            if (panel && typeof panel.plotId === 'string') {
              this.assertExistingPlotId(panel.plotId, 'panels[].plotId');
            }
          }
        } else {
          const plotIds = Array.isArray(args.plotIds)
            ? (args.plotIds as string[])
            : this.workspace.plots.map((p) => p.id);
          if (Array.isArray(args.plotIds)) {
            for (const pid of plotIds) {
              this.assertExistingPlotId(String(pid), 'plotIds[]');
            }
          }
          const cols = Math.max(1, Math.min(2, plotIds.length));
          const rows = Math.max(1, Math.ceil(plotIds.length / cols));
          const gutter = 4;
          const usableW = base.widthMm - base.marginMm.left - base.marginMm.right - gutter * (cols - 1);
          const usableH = base.heightMm - base.marginMm.top - base.marginMm.bottom - gutter * (rows - 1);
          const cellW = usableW / cols;
          const cellH = usableH / rows;
          panels = plotIds.map((pid, idx) => ({
            id: `panel-${idx + 1}`,
            plotId: pid,
            xMm: base.marginMm.left + (idx % cols) * (cellW + gutter),
            yMm: base.marginMm.top + Math.floor(idx / cols) * (cellH + gutter),
            widthMm: cellW,
            heightMm: cellH,
          }));
        }

        const layout: LayoutSpec = { ...base, panels };
        const idx = this.workspace.layouts.findIndex((l) => l.id === layout.id);
        if (idx >= 0) this.workspace.layouts[idx] = layout;
        else this.workspace.layouts.push(layout);
        const summary = `Composed layout "${layout.name}" (${panels.length} panels)`;
        this.appendProvenance('compose_layout', summary, layout.id);
        this.emitBridge('layout:update', {
          agentAction: 'compose_layout',
          summary,
          layoutId: layout.id,
          layout,
          workspace: this.workspace,
        });
        this.emitAgentActivity('compose_layout', summary);
        return { ok: true, layout };
      }

      case 'render_plot': {
        const dpi = parseBoundedDpi(args.dpi, 150, 72, 1200);
        const { scene, targetType, targetId } = buildSceneForWorkspace(this.workspace, {
          plotId: args.plotId as string | undefined,
          layoutId: args.layoutId as string | undefined,
        });
        const img = rasterizeScene(scene, { dpi, supersample: dpi >= 600 ? 1 : 2 });
        const pngBytes = encodeRgbaToPng(img.width, img.height, img.rgba, img.dpi);
        const sha256 = crypto.createHash('sha256').update(pngBytes).digest('hex');

        const safeTarget = targetId.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 64) || 'figure';
        const requestedOut =
          typeof args.outPath === 'string' && args.outPath.trim().length > 0
            ? args.outPath.trim()
            : undefined;
        let savedPath: string | undefined;
        if (requestedOut) {
          savedPath = resolveSafeWorkspacePath(this.workspaceRoot, requestedOut);
          assertAllowedOutputExtension(savedPath, ['.png'], 'render_plot');
          writeFileAtomicSafe(savedPath, pngBytes);
        } else if (this.privacyTier !== 'open_local_default') {
          savedPath = resolveSafeWorkspacePath(
            this.workspaceRoot,
            path.join('osi-renders', `${safeTarget}-${sha256.slice(0, 12)}.png`),
          );
          writeFileAtomicSafe(savedPath, pngBytes);
        }

        const allowInlinePixels =
          this.privacyTier === 'open_local_default' ||
          (this.privacyTier === 'summary_only' &&
            this.isHumanImageApproved(sha256, args.approvedSha256, args.humanApprovalToken));

        const relativeArtifactPath = savedPath
          ? path.relative(this.workspaceRoot, savedPath)
          : undefined;
        const summaryPayload = {
          ok: true,
          targetType,
          targetId,
          widthMm: scene.widthMm,
          heightMm: scene.heightMm,
          dpi: img.dpi,
          widthPx: img.width,
          heightPx: img.height,
          byteLength: pngBytes.byteLength,
          sha256,
          privacyTier: this.privacyTier,
          pixelsOmitted: !allowInlinePixels,
          ...(savedPath
            ? {
                artifactPath:
                  this.privacyTier === 'open_local_default'
                    ? savedPath
                    : relativeArtifactPath,
              }
            : {}),
          ...(!allowInlinePixels
            ? {
                humanApprovalRequired: true,
              }
            : {}),
          layers: scene.layers.map((l) => ({ id: l.id, nodeCount: l.nodes.length })),
        };

        const content: Array<Record<string, unknown>> = [];
        if (allowInlinePixels) {
          content.push({
            type: 'image',
            data: Buffer.from(pngBytes).toString('base64'),
            mimeType: 'image/png',
          });
        }
        content.push({
          type: 'text',
          text: JSON.stringify(summaryPayload, null, 2),
        });
        return { content };
      }

      case 'export_figure': {
        const rawPath = String(args.filePath ?? '');
        const safePath = resolveSafeWorkspacePath(this.workspaceRoot, rawPath);
        assertAllowedOutputExtension(safePath, ALLOWED_EXPORT_FIGURE_EXTENSIONS, 'export_figure');
        if (args.format !== undefined && !ALLOWED_EXPORT_FIGURE_FORMATS.has(String(args.format))) {
          throw new Error(
            `Invalid format "${String(args.format)}" for export_figure: expected one of ${Array.from(ALLOWED_EXPORT_FIGURE_FORMATS).join(', ')}`,
          );
        }
        const lower = safePath.toLowerCase();
        const format =
          (args.format as 'svg' | 'pdf' | 'eps' | 'png' | 'tiff' | undefined) ??
          (lower.endsWith('.pdf')
            ? 'pdf'
            : lower.endsWith('.eps')
              ? 'eps'
              : lower.endsWith('.png')
                ? 'png'
                : lower.endsWith('.tif') || lower.endsWith('.tiff')
                  ? 'tiff'
                  : 'svg');
        const dpi = parseBoundedDpi(args.dpi, 300, 72, 1200);
        const { scene, targetType, targetId } = buildSceneForWorkspace(this.workspace, {
          plotId: args.plotId as string | undefined,
          layoutId: args.layoutId as string | undefined,
        });
        const provenanceMetadata =
          format === 'svg' || format === 'pdf'
            ? buildFigureProvenanceMetadata(this.workspace, this.workspace.computedSnapshot, {
                figureTitle: scene.metadata?.title ?? targetId,
              })
            : undefined;

        const supersample = dpi >= 600 ? 1 : 2;
        let payload: Uint8Array | string;
        switch (format) {
          case 'svg':
            payload = exportSceneToSvg(scene, { provenanceMetadata });
            break;
          case 'pdf':
            payload = exportSceneToPdf(scene, { provenanceMetadata });
            break;
          case 'eps':
            payload = exportSceneToEps(scene);
            break;
          case 'png':
            payload = exportSceneToPng(scene, { dpi, supersample });
            break;
          case 'tiff':
            payload = exportSceneToTiff(scene, { dpi, supersample });
            break;
        }
        writeFileAtomicSafe(safePath, payload);
        const bytesWritten =
          typeof payload === 'string' ? Buffer.byteLength(payload, 'utf8') : payload.byteLength;
        return {
          ok: true,
          path: this.formatReturnedWorkspacePath(safePath),
          format,
          targetType,
          targetId,
          widthMm: scene.widthMm,
          heightMm: scene.heightMm,
          bytesWritten,
        };
      }

      case 'eject_code': {
        const lang = String(args.language ?? 'r').trim().toLowerCase();
        if (lang !== 'r' && lang !== 'python' && lang !== 'py' && lang !== 'both') {
          throw new Error(
            `Invalid language "${String(args.language)}" for eject_code: expected "r", "python", or "both"`,
          );
        }
        const tableId = typeof args.tableId === 'string' ? args.tableId.trim() : undefined;
        const analysisId = typeof args.analysisId === 'string' ? args.analysisId.trim() : undefined;
        const plotId = typeof args.plotId === 'string' ? args.plotId.trim() : undefined;
        this.assertExistingTableOrTransformId(tableId, 'tableId');
        this.assertExistingAnalysisId(analysisId, 'analysisId');
        this.assertExistingPlotId(plotId, 'plotId');
        const opts = {
          tableId,
          analysisId,
          plotId,
        };
        const rFull = lang === 'r' || lang === 'both' ? ejectToRScript(this.workspace, opts) : undefined;
        const pyFull =
          lang === 'python' || lang === 'py' || lang === 'both'
            ? ejectToPythonScript(this.workspace, opts)
            : undefined;

        const requestedOut =
          typeof args.outPath === 'string' && args.outPath.trim().length > 0
            ? args.outPath.trim()
            : undefined;
        if (requestedOut) {
          if (lang === 'both') {
            throw new Error('eject_code with outPath requires a single language ("r" or "python")');
          }
          const safePath = resolveSafeWorkspacePath(this.workspaceRoot, requestedOut);
          assertAllowedOutputExtension(safePath, ['.r', '.R', '.py'], 'eject_code');
          const scriptText = (pyFull ?? rFull) ?? '';
          writeFileAtomicSafe(safePath, scriptText);
          const sha256 = crypto.createHash('sha256').update(scriptText, 'utf8').digest('hex');
          return {
            ok: true,
            language: pyFull !== undefined ? 'python' : 'r',
            path:
              this.privacyTier === 'open_local_default'
                ? safePath
                : path.relative(this.workspaceRoot, safePath),
            bytesWritten: Buffer.byteLength(scriptText, 'utf8'),
            sha256,
          };
        }

        if (this.privacyTier !== 'open_local_default') {
          const targetAn =
            (analysisId
              ? this.workspace.analyses.find((a) => a.id === analysisId)
              : undefined) ?? this.workspace.analyses[0];
          const analysisKind = targetAn?.spec.kind ?? 'descriptive';
          const writeRedactedArtifact = (scriptText: string, ext: 'R' | 'py') => {
            const sha256 = crypto.createHash('sha256').update(scriptText, 'utf8').digest('hex');
            const relOut = path.join('osi-exports', `repro-${sha256.slice(0, 12)}.${ext}`);
            const safeOut = resolveSafeWorkspacePath(this.workspaceRoot, relOut);
            writeFileAtomicSafe(safeOut, scriptText);
            return { artifactPath: relOut, sha256, byteLength: Buffer.byteLength(scriptText, 'utf8') };
          };
          const rStub = `# Summary-Only privacy active: raw observations omitted from inline MCP response.\n# Full standalone R script saved in workspace artifactPath.\ndf <- read.csv("data.csv") # analysisKind: ${analysisKind}\n`;
          const pyStub = `# Summary-Only privacy active: raw observations omitted from inline MCP response.\n# Full standalone Python script saved in workspace artifactPath.\nimport pandas as pd\ndf = pd.read_csv("data.csv") # analysisKind: ${analysisKind}\n`;

          if (lang === 'both') {
            const rMeta = writeRedactedArtifact(rFull!, 'R');
            const pyMeta = writeRedactedArtifact(pyFull!, 'py');
            return {
              privacyTier: this.privacyTier,
              rawDataRedacted: true,
              r: rStub,
              python: pyStub,
              rArtifactPath: rMeta.artifactPath,
              rSha256: rMeta.sha256,
              pythonArtifactPath: pyMeta.artifactPath,
              pythonSha256: pyMeta.sha256,
            };
          }
          if (pyFull !== undefined) {
            const pyMeta = writeRedactedArtifact(pyFull, 'py');
            return {
              language: 'python',
              privacyTier: this.privacyTier,
              rawDataRedacted: true,
              artifactPath: pyMeta.artifactPath,
              sha256: pyMeta.sha256,
              byteLength: pyMeta.byteLength,
              code: pyStub,
            };
          }
          const rMeta = writeRedactedArtifact(rFull!, 'R');
          return {
            language: 'r',
            privacyTier: this.privacyTier,
            rawDataRedacted: true,
            artifactPath: rMeta.artifactPath,
            sha256: rMeta.sha256,
            byteLength: rMeta.byteLength,
            code: rStub,
          };
        }

        if (lang === 'both') {
          return {
            r: rFull!,
            python: pyFull!,
          };
        }
        if (lang === 'python' || lang === 'py') {
          return { language: 'python', code: pyFull! };
        }
        return { language: 'r', code: rFull! };
      }

      case 'generate_methods': {
        const evalRes = evaluateWorkspace(this.workspace);
        const methods = generateWorkspaceMethodsSection(
          this.workspace,
          evalRes.snapshot.results,
          evalRes.resolvedTables,
          { softwareVersion: (args.softwareVersion as string | undefined) ?? SERVER_VERSION },
        );
        if (typeof args.analysisId === 'string' && args.analysisId.length > 0) {
          const single = methods.perAnalysis[args.analysisId];
          if (!single) throw new Error(`No computed methods paragraph for analysis "${args.analysisId}"`);
          return { analysisId: args.analysisId, paragraph: single };
        }
        return methods;
      }

      case 'run_self_test': {
        const report = runScientificSelfTest({
          engineVersion: SERVER_VERSION,
          ...(typeof args.includeExtendedStats === 'boolean'
            ? { includeExtendedStats: args.includeExtendedStats }
            : {}),
        });
        let effectiveReport = report;
        if (Array.isArray(args.categories) && args.categories.length > 0) {
          const allowed = new Set(args.categories.map((c) => String(c)));
          const checks = report.checks.filter((c) => allowed.has(c.category));
          const passedChecks = checks.filter((c) => c.passed).length;
          const failedChecks = checks.length - passedChecks;
          effectiveReport = {
            ...report,
            checks,
            totalChecks: checks.length,
            passedChecks,
            failedChecks,
            passed: failedChecks === 0 && checks.length > 0,
          };
        }
        const algorithmRegistry = listAlgorithmRegistry();
        const certPayload = {
          schema: 'sigcurve-validation-certificate-v1' as const,
          engineName: effectiveReport.engineName,
          engineVersion: effectiveReport.engineVersion || SERVER_VERSION,
          schemaVersion: effectiveReport.schemaVersion,
          generatedAt: effectiveReport.timestamp,
          status: effectiveReport.passed ? 'PASS' : 'FAIL',
          summary: {
            passed: effectiveReport.passedChecks,
            failed: effectiveReport.failedChecks,
            total: effectiveReport.totalChecks,
            passRate:
              effectiveReport.totalChecks > 0
                ? effectiveReport.passedChecks / effectiveReport.totalChecks
                : 0,
            allPassed: effectiveReport.passed,
            elapsedMs: effectiveReport.totalElapsedMs,
            algorithmRegistryCount: algorithmRegistry.length,
          },
          checks: effectiveReport.checks,
          algorithmRegistry,
        };
        const sha256 = crypto
          .createHash('sha256')
          .update(JSON.stringify(certPayload), 'utf8')
          .digest('hex');
        return {
          ...effectiveReport,
          certificateSchema: certPayload.schema,
          algorithmRegistryCount: algorithmRegistry.length,
          sha256,
        };
      }

      case 'notion_publish': {
        const hasTarget = Boolean(args.parentPageId || args.databaseId || args.appendToPageId);
        const mode = (args.mode as 'export' | 'publish' | undefined) ?? (hasTarget ? 'publish' : 'export');
        const evalRes = evaluateWorkspace(this.workspace);
        const methods = generateWorkspaceMethodsSection(
          this.workspace,
          evalRes.snapshot.results,
          evalRes.resolvedTables,
        );
        const reportInput = {
          workspace: this.workspace,
          title: (args.title as string | undefined) ?? this.workspace.name,
          notes: args.notes as string | undefined,
          embedUrl: args.embedUrl as string | undefined,
          methodsParagraph: methods.fullText,
        };

        if (mode === 'export') {
          if (this.privacyTier !== 'open_local_default') {
            const md = exportNotionMarkdown({
              ...reportInput,
              workspace: { ...this.workspace, notes: [] },
              notes: undefined,
            });
            const sha256 = crypto.createHash('sha256').update(md, 'utf8').digest('hex');
            const relOut = path.join('osi-exports', `notion-export-${sha256.slice(0, 12)}.md`);
            const safeOut = resolveSafeWorkspacePath(this.workspaceRoot, relOut);
            writeFileAtomicSafe(safeOut, md);
            return {
              ok: true,
              mode: 'export',
              privacyTier: this.privacyTier,
              inlineOmitted: true,
              artifactPath: relOut,
              sha256,
              byteLength: Buffer.byteLength(md, 'utf8'),
            };
          }
          return {
            ok: true,
            mode: 'export',
            markdown: exportNotionMarkdown(reportInput),
          };
        }

        if (this.privacyTier === 'strict_offline') {
          throw new PolicyRefusalError(
            'STRICT_OFFLINE_BLOCKED',
            'Notion network publish is blocked in Strict Offline privacy mode (use mode="export" for local Markdown).',
          );
        }
        if (this.privacyTier !== 'open_local_default') {
          throw new PolicyRefusalError(
            'PRIVACY_TIER_CLOUD_BLOCKED',
            `Outbound Notion cloud publish is blocked under "${this.privacyTier}" privacy tier (requires --privacy open_local_default; use mode="export" for local artifact export).`,
          );
        }
        const envVar = (args.tokenEnvVar as string | undefined) ?? 'NOTION_TOKEN';
        if (envVar !== 'NOTION_TOKEN' && envVar !== 'SIGCURVE_NOTION_TOKEN') {
          throw new Error('tokenEnvVar must be NOTION_TOKEN or SIGCURVE_NOTION_TOKEN');
        }
        const token = process.env[envVar] ?? process.env.SIGCURVE_NOTION_TOKEN ?? process.env.NOTION_TOKEN;
        if (!token || token.trim().length === 0) {
          throw new Error(
            `Missing Notion API secret in environment variable ${envVar}. Export ${envVar} before publishing.`,
          );
        }

        const plots: NotionPlotAttachment[] = [];
        if (args.includePlots !== false && this.workspace.plots.length > 0) {
          for (const p of this.workspace.plots.slice(0, 4)) {
            const { scene } = buildSceneForWorkspace(this.workspace, { plotId: p.id });
            plots.push({
              filename: `${p.id}.png`,
              caption: p.title ?? p.name,
              pngBytes: exportSceneToPng(scene, { dpi: 150 }),
            });
          }
        }

        const published = await publishWorkspaceToNotion(reportInput, {
          token,
          parentPageId: args.parentPageId as string | undefined,
          databaseId: args.databaseId as string | undefined,
          appendToPageId: args.appendToPageId as string | undefined,
          plots,
          fetchImpl: this.notionFetch,
        });
        return { ok: true, mode: 'publish', ...published };
      }

      case 'auto_analyze_study': {
        const requestedTableId =
          typeof args.tableId === 'string' && args.tableId.trim().length > 0
            ? args.tableId.trim()
            : undefined;
        if (requestedTableId !== undefined) {
          this.assertExistingTableOrTransformId(requestedTableId, 'tableId');
        }
        const tableId = requestedTableId ?? this.workspace.tables[0]?.id ?? '';
        if (!tableId) {
          throw new Error('Workspace contains no tables to auto-analyze');
        }
        const alpha = parseOptionalAlpha(args, 'auto_analyze_study');
        if (args.routQPercent !== undefined) {
          if (
            typeof args.routQPercent !== 'number' ||
            !Number.isFinite(args.routQPercent) ||
            args.routQPercent <= 0 ||
            args.routQPercent > 50
          ) {
            throw new Error(
              `Invalid routQPercent "${String(args.routQPercent)}" for auto_analyze_study: expected number in (0, 50]`,
            );
          }
        }
        const apply = args.apply !== false;
        const autoOpts: AutoAnalyzeOptions = {
          ...(alpha !== undefined ? { alpha } : {}),
          ...(typeof args.preferNonparametric === 'boolean'
            ? { preferNonparametric: args.preferNonparametric }
            : {}),
          ...(typeof args.intent === 'string'
            ? { intent: args.intent as AutoAnalyzeOptions['intent'] }
            : {}),
          ...(typeof args.routQPercent === 'number' ? { routQPercent: args.routQPercent } : {}),
          ...(typeof args.journalPreset === 'string'
            ? { journalPreset: args.journalPreset as JournalPresetId }
            : {}),
        };

        const analysis = autoAnalyzeTable(this.workspace, tableId, autoOpts);
        const resolvedTable =
          this.workspace.tables.find((t) => t.id === analysis.tableId) ??
          this.resolveSourceTable(analysis.tableId);
        let designWarnings: string[] | undefined;
        let designSummary: ReturnType<typeof validateStudyDesignForInference>['designSummary'] | undefined;
        if (resolvedTable?.design) {
          const check = validateStudyDesignForInference(
            resolvedTable.design,
            resolvedTable,
            analysis.chosenSpec,
          );
          if (!check.ok && isInferentialAnalysisSpec(analysis.chosenSpec)) {
            throw new PolicyRefusalError(
              check.code ?? 'DESIGN_UNCONFIRMED',
              check.message ?? 'Experimental design failed validation for inferential analysis',
              {
                biologicalUnitCountByCondition: check.biologicalUnitCountByCondition,
                technicalSampleCountByCondition: check.technicalSampleCountByCondition,
                hasTechnicalReplicates: check.hasTechnicalReplicates,
                crossedUnitIds: check.crossedUnitIds,
                designSummary: check.designSummary,
              },
            );
          }
          designSummary = check.designSummary;
          if (check.warnings.length > 0) {
            designWarnings = check.warnings;
          }
        }

        const ledgerEntry = this.appendAttemptLedger({
          tool: 'auto_analyze_study',
          analysisKind: analysis.chosenSpec.kind,
          sourceId: analysis.tableId,
          ...(apply ? { analysisId: analysis.analysisNode.id } : {}),
          saved: apply,
          spec: analysis.chosenSpec,
        });
        if (apply) {
          this.workspace = analysis.applyToWorkspace(this.workspace);
          const summary = `Auto-analyzed "${tableId}" -> ${analysis.analysisName}: ${analysis.headlineSummary} (attempt #${ledgerEntry.seq})`;
          this.appendProvenance('auto_analyze_study', summary, analysis.analysisNode.id, {
            attemptIndex: ledgerEntry.seq,
            attemptEntryHash: ledgerEntry.entryHash,
            saved: true,
          });
          this.recompute();
          this.emitBridge('workspace:update', {
            agentAction: 'auto_analyze_study',
            summary,
            tableId: analysis.tableId,
            analysisId: analysis.analysisNode.id,
            plotId: analysis.optimalPlotSpec.id,
            workspace: this.workspace,
          });
          this.emitAgentActivity('auto_analyze_study', summary, {
            tableId: analysis.tableId,
            plotId: analysis.optimalPlotSpec.id,
          });
        } else {
          this.appendProvenance(
            'auto_analyze_study_adhoc',
            `Previewed auto-analysis on "${tableId}" -> ${analysis.analysisName} (attempt #${ledgerEntry.seq}, apply=false)`,
            analysis.tableId,
            {
              attemptIndex: ledgerEntry.seq,
              attemptEntryHash: ledgerEntry.entryHash,
              saved: false,
            },
          );
        }

        const { applyToWorkspace: _applyFn, ...serializable } = analysis;
        const methodSignature =
          analysis.evaluatedResult.methodSignature ??
          getMethodSignatureForAnalysis(analysis.chosenSpec, analysis.evaluatedResult);
        const enrichedAutoResult: AnalysisResult = analysis.evaluatedResult.methodSignature
          ? analysis.evaluatedResult
          : { ...analysis.evaluatedResult, methodSignature };

        const effectiveWsForAuto = this.workspace.analyses.some(
          (a) => a.id === analysis.analysisNode.id,
        )
          ? this.workspace
          : { ...this.workspace, analyses: [...this.workspace.analyses, analysis.analysisNode] };
        const guardrailDiagnostics = evaluateGuardrails({
          workspace: effectiveWsForAuto,
          resolvedTables: resolvedTable ? { [resolvedTable.id]: resolvedTable } : {},
          results: { [analysis.analysisNode.id]: enrichedAutoResult },
        }).filter(
          (d) =>
            d.targetId === analysis.tableId ||
            d.targetId === analysis.analysisNode.id ||
            d.targetId === analysis.optimalPlotSpec.id,
        );
        const pseudoreplicationDiagnostics = guardrailDiagnostics.filter(
          (d) =>
            d.code === 'suspected_pseudoreplication' || d.code === 'concentration_scale_warning',
        );
        const fitBoundarySummary =
          enrichedAutoResult.kind === 'nonlinear_regression'
            ? summarizeNonlinearFitBoundaries(enrichedAutoResult)
            : undefined;

        return {
          ok: true,
          applied: apply,
          methodSignature,
          ...serializable,
          evaluatedResult: enrichedAutoResult,
          guardrailDiagnostics,
          pseudoreplicationDiagnostics,
          ...(designSummary ? { designSummary } : {}),
          ...(designWarnings ? { designWarnings } : {}),
          ...(fitBoundarySummary ? { fitBoundarySummary } : {}),
        };
      }

      case 'audit_peer_review': {
        const applySafeFixes = Boolean(args.applySafeFixes);
        const minScore = typeof args.minScore === 'number' && Number.isFinite(args.minScore)
          ? args.minScore
          : 80;

        if (applySafeFixes) {
          const fixRes = applyAllSafeIntegrityFixes(this.workspace);
          this.workspace = fixRes.workspace;
          const summary =
            fixRes.appliedFixIds.length > 0
              ? `Reviewer #2 applied ${fixRes.appliedFixIds.length} safe fix(es): score ${fixRes.beforeScore} (${fixRes.beforeGrade}) -> ${fixRes.afterScore} (${fixRes.afterGrade})`
              : `Reviewer #2 audit: score ${fixRes.afterScore} (${fixRes.afterGrade}), no safe auto-fixes needed`;
          if (fixRes.appliedFixIds.length > 0) {
            this.appendProvenance('audit_peer_review', summary);
            this.recompute();
            this.emitBridge('workspace:update', {
              agentAction: 'audit_peer_review',
              summary,
              beforeScore: fixRes.beforeScore,
              afterScore: fixRes.afterScore,
              appliedFixIds: fixRes.appliedFixIds,
              workspace: this.workspace,
            });
            this.emitAgentActivity('audit_peer_review', summary);
          }
          const auditAfter = serializeStudyIntegrityAudit(fixRes.auditAfter);
          return {
            ok: true,
            appliedSafeFixes: true,
            beforeScore: fixRes.beforeScore,
            afterScore: fixRes.afterScore,
            beforeGrade: fixRes.beforeGrade,
            afterGrade: fixRes.afterGrade,
            appliedFixIds: fixRes.appliedFixIds,
            appliedFixLabels: fixRes.appliedFixLabels,
            minScore,
            passesGate: auditAfter.criticalCount === 0 && auditAfter.score >= minScore,
            audit: auditAfter,
          };
        }

        const audit = serializeStudyIntegrityAudit(auditStudyIntegrity(this.workspace));
        return {
          ok: true,
          appliedSafeFixes: false,
          minScore,
          passesGate: audit.criticalCount === 0 && audit.score >= minScore,
          audit,
        };
      }

      case 'critique_and_fix_figure': {
        const applyFixes = Boolean(args.applyFixes);
        const includeVisual = args.includeVisualConfirmation !== false;
        const dpi = parseBoundedDpi(args.dpi, 120, 72, 300);

        const requestedPlotId =
          typeof args.plotId === 'string' && args.plotId.trim().length > 0
            ? args.plotId.trim()
            : undefined;
        let plot = requestedPlotId
          ? this.workspace.plots.find((p) => p.id === requestedPlotId)
          : this.workspace.plots[0];

        if (!plot) {
          if (requestedPlotId) {
            throw new Error(`Plot "${requestedPlotId}" not found in workspace`);
          }
          const tbl = this.workspace.tables[0];
          if (!tbl) throw new Error('Workspace contains no plots or tables to critique');
          plot = createDefaultPlotSpec({
            id: `plot-auto-${tbl.id}`,
            name: tbl.name,
            title: tbl.name,
            sourceId: tbl.id,
            kind: inferDefaultPlotKind(tbl),
            analysisIds: this.workspace.analyses.filter((a) => a.sourceId === tbl.id).map((a) => a.id),
          });
        }

        if (!this.workspace.computedSnapshot) {
          this.recompute();
        }
        const linkedResults = collectLinkedResultsForPlot(this.workspace, plot);
        const beforeBuilt = buildSceneForWorkspace(this.workspace, { plotId: plot.id });
        const beforeCritique = proposeFigureCritique(plot, beforeBuilt.scene, linkedResults);

        const content: Array<Record<string, unknown>> = [];
        const emitVisualForPng = (pngBytes: Uint8Array, tag: string): { sha256: string; inline: boolean } => {
          const sha256 = crypto.createHash('sha256').update(pngBytes).digest('hex');
          const inline =
            this.privacyTier === 'open_local_default' ||
            (this.privacyTier === 'summary_only' &&
              this.isHumanImageApproved(sha256, args.approvedSha256, args.humanApprovalToken));
          if (inline) {
            content.push({
              type: 'image',
              data: Buffer.from(pngBytes).toString('base64'),
              mimeType: 'image/png',
            });
          } else {
            const safePlot = plot.id.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48) || 'plot';
            const outFile = resolveSafeWorkspacePath(
              this.workspaceRoot,
              path.join('osi-renders', `${safePlot}-${tag}-${sha256.slice(0, 12)}.png`),
            );
            writeFileAtomicSafe(outFile, pngBytes);
          }
          return { sha256, inline };
        };

        let beforeVisualInfo: { sha256: string; inline: boolean } | undefined;
        if (includeVisual) {
          const beforePng = exportSceneToPng(beforeBuilt.scene, { dpi });
          beforeVisualInfo = emitVisualForPng(beforePng, 'before');
        }

        if (applyFixes) {
          const requestedIds = Array.isArray(args.issueIds)
            ? new Set(args.issueIds.map((x) => String(x)))
            : null;
          let updatedPlot = plot;
          const appliedIssueIds: string[] = [];

          if (requestedIds && requestedIds.size > 0) {
            for (const issue of beforeCritique.issues) {
              if (requestedIds.has(issue.id)) {
                updatedPlot = applyPlotPatch(updatedPlot, issue.plotPatch);
                appliedIssueIds.push(issue.id);
              }
            }
          } else {
            updatedPlot = beforeCritique.applyCritiqueFixes(plot);
            // applyCritiqueFixes skips issues that need a person's decision, so do not report them as applied.
            appliedIssueIds.push(
              ...beforeCritique.issues.filter((i) => i.safeAutoFix !== false).map((i) => i.id),
            );
          }

          const pIdx = this.workspace.plots.findIndex((p) => p.id === updatedPlot.id);
          if (pIdx >= 0) this.workspace.plots[pIdx] = updatedPlot;
          else this.workspace.plots.push(updatedPlot);

          this.recompute();
          const appliedFixes = appliedIssueIds.length > 0;
          const afterBuilt = buildSceneForWorkspace(this.workspace, { plotId: updatedPlot.id });
          const afterCritique = proposeFigureCritique(
            updatedPlot,
            afterBuilt.scene,
            collectLinkedResultsForPlot(this.workspace, updatedPlot),
          );

          const summary = appliedFixes
            ? `Critiqued & fixed figure "${updatedPlot.name}" (${appliedIssueIds.length} patch(es): score ${beforeCritique.score} -> ${afterCritique.score})`
            : `Critiqued figure "${updatedPlot.name}" (no fixes applied: score ${afterCritique.score})`;
          this.appendProvenance('critique_and_fix_figure', summary, updatedPlot.id);
          this.emitBridge('plot:update', {
            agentAction: 'critique_and_fix_figure',
            summary,
            plotId: updatedPlot.id,
            plot: updatedPlot,
            beforeScore: beforeCritique.score,
            afterScore: afterCritique.score,
            workspace: this.workspace,
          });
          this.emitAgentActivity('critique_and_fix_figure', summary, {
            tableId: updatedPlot.sourceId,
            plotId: updatedPlot.id,
          });

          let afterVisualInfo: { sha256: string; inline: boolean } | undefined;
          if (includeVisual) {
            const afterPng = exportSceneToPng(afterBuilt.scene, { dpi });
            afterVisualInfo = emitVisualForPng(afterPng, 'after');
          }

          content.push({
            type: 'text',
            text: JSON.stringify(
              {
                ok: true,
                plotId: updatedPlot.id,
                appliedFixes,
                appliedIssueIds,
                beforeScore: beforeCritique.score,
                beforeGrade: beforeCritique.grade,
                afterScore: afterCritique.score,
                afterGrade: afterCritique.grade,
                beforeSummary: beforeCritique.summary,
                afterSummary: afterCritique.summary,
                beforeIssues: beforeCritique.issues,
                afterIssues: afterCritique.issues,
                updatedPlot,
                privacyTier: this.privacyTier,
                visualImages: [
                  ...(beforeVisualInfo?.inline ? ['before'] : []),
                  ...(afterVisualInfo?.inline ? ['after'] : []),
                ],
                ...(beforeVisualInfo ? { beforeImageSha256: beforeVisualInfo.sha256 } : {}),
                ...(afterVisualInfo ? { afterImageSha256: afterVisualInfo.sha256 } : {}),
              },
              null,
              2,
            ),
          });
          return { content };
        }

        content.push({
          type: 'text',
          text: JSON.stringify(
            {
              ok: true,
              plotId: plot.id,
              appliedFixes: false,
              score: beforeCritique.score,
              grade: beforeCritique.grade,
              passedChecks: beforeCritique.passedChecks,
              summary: beforeCritique.summary,
              issues: beforeCritique.issues,
              privacyTier: this.privacyTier,
              visualImages: beforeVisualInfo?.inline ? ['before'] : [],
              ...(beforeVisualInfo ? { beforeImageSha256: beforeVisualInfo.sha256 } : {}),
            },
            null,
            2,
          ),
        });
        return { content };
      }

      case 'eln_export': {
        const format = String(args.format ?? '').trim() as ElnFormat;
        if (!format || !ALLOWED_ELN_FORMATS.has(format)) {
          throw new Error(
            `Invalid format "${format}" for eln_export: expected one of ${Array.from(ALLOWED_ELN_FORMATS).join(', ')}`,
          );
        }
        const plotId = typeof args.plotId === 'string' ? args.plotId.trim() : undefined;
        const layoutId = typeof args.layoutId === 'string' ? args.layoutId.trim() : undefined;
        this.assertExistingPlotId(plotId, 'plotId');
        this.assertExistingLayoutId(layoutId, 'layoutId');
        if (
          args.quartoEngine !== undefined &&
          args.quartoEngine !== 'r' &&
          args.quartoEngine !== 'python' &&
          args.quartoEngine !== 'both'
        ) {
          throw new Error(
            `Invalid quartoEngine "${String(args.quartoEngine)}" for eln_export: expected "r", "python", or "both"`,
          );
        }
        const pngDpi =
          args.pngDpi !== undefined ? parseBoundedDpi(args.pngDpi, 150, 72, 1200) : undefined;
        const evalRes = evaluateWorkspace(this.workspace);
        const evaluatedWs: SigCurveWorkspace = { ...this.workspace, computedSnapshot: evalRes.snapshot };
        const methods = generateWorkspaceMethodsSection(
          evaluatedWs,
          evalRes.snapshot.results,
          evalRes.resolvedTables,
          { softwareVersion: SERVER_VERSION },
        );

        const elnOpts: ElnExportOptions = {
          title: typeof args.title === 'string' ? args.title : undefined,
          notes: typeof args.notes === 'string' ? args.notes : undefined,
          author: typeof args.author === 'string' ? args.author : undefined,
          plotId,
          layoutId,
          methodsParagraph: methods.fullText,
          quartoEngine:
            typeof args.quartoEngine === 'string'
              ? (args.quartoEngine as 'r' | 'python' | 'both')
              : undefined,
          embedUrl: typeof args.embedUrl === 'string' ? args.embedUrl : undefined,
          notionDatabaseId:
            typeof args.notionDatabaseId === 'string' ? args.notionDatabaseId : undefined,
          includePng: typeof args.includePng === 'boolean' ? args.includePng : undefined,
          pngDpi,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
        };

        const pkg = exportElnPackage(evaluatedWs, format, elnOpts);

        if (typeof args.outPath === 'string' && args.outPath.trim().length > 0) {
          const safePath = resolveSafeWorkspacePath(this.workspaceRoot, args.outPath);
          assertAllowedOutputExtension(safePath, ALLOWED_ELN_EXPORT_EXTENSIONS, 'eln_export');
          const primaryPayload: Uint8Array | string = pkg.bytes ?? pkg.text ?? '';
          writeFileAtomicSafe(safePath, primaryPayload);
          const bytesWritten =
            typeof primaryPayload === 'string'
              ? Buffer.byteLength(primaryPayload, 'utf8')
              : primaryPayload.byteLength;

          const attachmentPaths: string[] = [];
          if (pkg.attachments && args.writeAttachments !== false) {
            const outDir = path.dirname(safePath);
            for (const [attName, attVal] of Object.entries(pkg.attachments)) {
              const safeBase = path.basename(attName);
              if (!safeBase || safeBase === '.' || safeBase === '..' || safeBase !== attName) {
                continue;
              }
              const attPath = resolveSafeWorkspacePath(this.workspaceRoot, path.join(outDir, safeBase));
              writeFileAtomicSafe(attPath, attVal);
              attachmentPaths.push(this.formatReturnedWorkspacePath(attPath));
            }
          }

          return {
            ok: true,
            format: pkg.format,
            filename: pkg.filename,
            mimeType: pkg.mimeType,
            path: this.formatReturnedWorkspacePath(safePath),
            bytesWritten,
            attachmentPaths,
          };
        }

        if (this.privacyTier !== 'open_local_default') {
          const primaryPayload: Uint8Array | string = pkg.bytes ?? pkg.text ?? '';
          const rawBuf =
            typeof primaryPayload === 'string'
              ? Buffer.from(primaryPayload, 'utf8')
              : Buffer.from(primaryPayload);
          const sha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');
          const safeBase =
            path
              .basename(pkg.filename || `export-${format}.txt`)
              .replace(/[^a-zA-Z0-9._-]+/g, '-') || `export-${format}.txt`;
          const relOut = path.join('osi-exports', `${sha256.slice(0, 12)}-${safeBase}`);
          const safePath = resolveSafeWorkspacePath(this.workspaceRoot, relOut);
          writeFileAtomicSafe(safePath, primaryPayload);
          const attachmentNames: string[] = [];
          if (pkg.attachments && args.writeAttachments !== false) {
            for (const [attName, attVal] of Object.entries(pkg.attachments)) {
              const attBase = path.basename(attName);
              if (!attBase || attBase === '.' || attBase === '..' || attBase !== attName) {
                continue;
              }
              const attRel = path.join('osi-exports', `${sha256.slice(0, 12)}-${attBase}`);
              const attPath = resolveSafeWorkspacePath(this.workspaceRoot, attRel);
              writeFileAtomicSafe(attPath, attVal);
              attachmentNames.push(attRel);
            }
          }
          return {
            ok: true,
            privacyTier: this.privacyTier,
            inlineOmitted: true,
            format: pkg.format,
            filename: pkg.filename,
            mimeType: pkg.mimeType,
            artifactPath: relOut,
            bytesWritten: rawBuf.byteLength,
            sha256,
            attachmentPaths: attachmentNames,
          };
        }

        const serializedAttachments: Record<string, { type: 'text' | 'base64'; value: string; byteLength: number }> = {};
        if (pkg.attachments) {
          for (const [attName, attVal] of Object.entries(pkg.attachments)) {
            if (typeof attVal === 'string') {
              serializedAttachments[attName] = {
                type: 'text',
                value: attVal,
                byteLength: Buffer.byteLength(attVal, 'utf8'),
              };
            } else {
              serializedAttachments[attName] = {
                type: 'base64',
                value: Buffer.from(attVal).toString('base64'),
                byteLength: attVal.byteLength,
              };
            }
          }
        }

        return {
          ok: true,
          format: pkg.format,
          filename: pkg.filename,
          mimeType: pkg.mimeType,
          ...(pkg.bytes
            ? {
                byteLength: pkg.bytes.byteLength,
                bytesBase64: Buffer.from(pkg.bytes).toString('base64'),
              }
            : {}),
          ...(pkg.text !== undefined ? { text: pkg.text } : {}),
          ...(Object.keys(serializedAttachments).length > 0
            ? { attachments: serializedAttachments }
            : {}),
        };
      }

      case 'notion_publish_database_row': {
        const databaseId = typeof args.databaseId === 'string' ? args.databaseId.trim() : '';
        if (!databaseId) {
          throw new Error('notion_publish_database_row requires "databaseId"');
        }
        const evalRes = evaluateWorkspace(this.workspace);
        const evaluatedWs: SigCurveWorkspace = { ...this.workspace, computedSnapshot: evalRes.snapshot };
        const methods = generateWorkspaceMethodsSection(
          evaluatedWs,
          evalRes.snapshot.results,
          evalRes.resolvedTables,
          { softwareVersion: SERVER_VERSION },
        );

        const commonOpts = {
          databaseId,
          title: typeof args.title === 'string' ? args.title : evaluatedWs.name,
          notes: typeof args.notes === 'string' ? args.notes : undefined,
          embedUrl: typeof args.embedUrl === 'string' ? args.embedUrl : undefined,
          titlePropertyName:
            typeof args.titlePropertyName === 'string' ? args.titlePropertyName : undefined,
          includeCodeToggles:
            typeof args.includeCodeToggles === 'boolean' ? args.includeCodeToggles : true,
          methodsParagraph: methods.fullText,
        };

        if (Boolean(args.dryRun)) {
          if (this.privacyTier !== 'open_local_default') {
            const redactedWs: SigCurveWorkspace = { ...evaluatedWs, notes: [] };
            const built = buildNotionDatabaseRowPayload(redactedWs, {
              ...commonOpts,
              notes: undefined,
              includeCodeToggles: false,
            });
            return {
              ok: true,
              dryRun: true,
              privacyTier: this.privacyTier,
              rawDataRedacted: true,
              databaseId,
              propertiesPreview: built.propertiesPreview,
              totalBlocks: built.totalBlocks,
              imagePlaceholders: built.imagePlaceholders,
            };
          }
          const built = buildNotionDatabaseRowPayload(evaluatedWs, commonOpts);
          return {
            ok: true,
            dryRun: true,
            databaseId,
            propertiesPreview: built.propertiesPreview,
            totalBlocks: built.totalBlocks,
            imagePlaceholders: built.imagePlaceholders,
            payload: built.payload,
          };
        }

        if (this.privacyTier === 'strict_offline') {
          throw new PolicyRefusalError(
            'STRICT_OFFLINE_BLOCKED',
            'Notion database publish is blocked in Strict Offline privacy mode (use dryRun=true for local preview).',
          );
        }
        if (this.privacyTier !== 'open_local_default') {
          throw new PolicyRefusalError(
            'PRIVACY_TIER_CLOUD_BLOCKED',
            `Outbound Notion database publish is blocked under "${this.privacyTier}" privacy tier (requires --privacy open_local_default; use dryRun=true for local preview).`,
          );
        }
        const envVar = (args.tokenEnvVar as string | undefined) ?? 'NOTION_TOKEN';
        if (envVar !== 'NOTION_TOKEN' && envVar !== 'SIGCURVE_NOTION_TOKEN') {
          throw new Error('tokenEnvVar must be NOTION_TOKEN or SIGCURVE_NOTION_TOKEN');
        }
        const token =
          process.env[envVar] ?? process.env.SIGCURVE_NOTION_TOKEN ?? process.env.NOTION_TOKEN;
        if (!token || token.trim().length === 0) {
          throw new Error(
            `Missing Notion API secret in environment variable ${envVar}. Export ${envVar} before publishing.`,
          );
        }

        const plots: NotionPlotAttachment[] = [];
        if (args.includePlots !== false && evaluatedWs.plots.length > 0) {
          for (const p of evaluatedWs.plots.slice(0, 4)) {
            const { scene } = buildSceneForWorkspace(evaluatedWs, { plotId: p.id });
            plots.push({
              filename: `${p.id}.png`,
              caption: p.title ?? p.name,
              pngBytes: exportSceneToPng(scene, { dpi: 150 }),
            });
          }
        }

        const published = await publishNotionDatabaseRow(evaluatedWs, {
          ...commonOpts,
          token,
          plots,
          fetchImpl: this.notionFetch,
        });
        return { ok: true, ...published };
      }

      case 'notion_import': {
        let rawInput: string | Record<string, unknown>;
        if (typeof args.filePath === 'string' && args.filePath.trim().length > 0) {
          const safePath = resolveSafeWorkspacePath(this.workspaceRoot, args.filePath);
          rawInput = readBoundedRegularUtf8File(safePath, MAX_NOTION_IMPORT_BYTES, 'notion_import');
        } else if (
          typeof args.input === 'string' ||
          (args.input && typeof args.input === 'object' && !Array.isArray(args.input))
        ) {
          rawInput = args.input as string | Record<string, unknown>;
        } else {
          throw new Error('notion_import requires either "input" (Markdown/JSON) or "filePath"');
        }

        const table = importFromNotionTable(rawInput, {
          tableName: typeof args.tableName === 'string' ? args.tableName : undefined,
          tableId: typeof args.tableId === 'string' ? args.tableId : undefined,
          preferredKind:
            typeof args.preferredKind === 'string'
              ? (args.preferredKind as 'auto' | 'xy' | 'column' | 'multiple_variables')
              : undefined,
        });

        if (Boolean(args.replaceWorkspace)) {
          const prevProv = [...this.workspace.provenance];
          const fresh = createEmptyWorkspace({
            id: `ws-notion-${crypto.randomBytes(3).toString('hex')}`,
            name: table.name,
          });
          fresh.tables.push(table);
          fresh.provenance = [...prevProv, ...fresh.provenance];
          this.workspace = fresh;
        } else {
          const idx = this.workspace.tables.findIndex((t) => t.id === table.id);
          if (idx >= 0) this.workspace.tables[idx] = table;
          else this.workspace.tables.push(table);
        }

        const summary = `Imported Notion ${table.kind} table "${table.name}"`;
        this.appendProvenance('notion_import', summary, table.id);
        this.recompute();
        this.emitBridge('table:update', {
          agentAction: 'notion_import',
          summary,
          tableId: table.id,
          kind: table.kind,
          workspace: this.workspace,
        });
        this.emitAgentActivity('notion_import', summary, { tableId: table.id });

        return {
          ok: true,
          tableId: table.id,
          name: table.name,
          kind: table.kind,
          table,
        };
      }

      case 'copy_graph_style': {
        const sourceId =
          (typeof args.sourcePlotId === 'string' && args.sourcePlotId.trim().length > 0
            ? args.sourcePlotId.trim()
            : typeof args.plotId === 'string' && args.plotId.trim().length > 0
              ? args.plotId.trim()
              : this.workspace.plots[0]?.id) ?? '';
        const sourcePlot = this.workspace.plots.find((p) => p.id === sourceId);
        if (!sourcePlot) {
          throw new Error(
            sourceId
              ? `Source plot "${sourceId}" not found in workspace`
              : 'Workspace contains no plots to copy style from',
          );
        }

        const targetRaw =
          typeof args.targetPlotId === 'string' && args.targetPlotId.trim().length > 0
            ? args.targetPlotId.trim()
            : 'all';
        const includeDimensions = args.includeDimensions !== false;
        const includeAxisFormatting = args.includeAxisFormatting !== false;

        let targetPlots: PlotSpec[];
        if (targetRaw === 'all') {
          targetPlots = this.workspace.plots.filter((p) => p.id !== sourcePlot.id);
        } else {
          const found = this.workspace.plots.find((p) => p.id === targetRaw);
          if (!found) {
            throw new Error(`Target plot "${targetRaw}" not found in workspace`);
          }
          targetPlots = [found];
        }

        const updatedPlotIds: string[] = [];
        const targetIdSet = new Set(targetPlots.map((p) => p.id));
        this.workspace.plots = this.workspace.plots.map((plot) => {
          if (!targetIdSet.has(plot.id)) return plot;
          const patched = applyCopiedPlotStyle(plot, sourcePlot, {
            includeDimensions,
            includeAxisFormatting,
          });
          updatedPlotIds.push(patched.id);
          return patched;
        });

        const summary = `Style Copy: copied graph style from "${sourcePlot.name}" to ${
          targetRaw === 'all' ? `${updatedPlotIds.length} plot(s)` : `"${targetPlots[0]?.name ?? targetRaw}"`
        }`;
        this.appendProvenance('copy_graph_style', summary, sourcePlot.id);
        this.recompute();
        this.emitBridge('plot:update', {
          agentAction: 'copy_graph_style',
          summary,
          sourcePlotId: sourcePlot.id,
          targetPlotId: targetRaw,
          updatedPlotIds,
          workspace: this.workspace,
        });
        this.emitAgentActivity('copy_graph_style', summary, {
          plotId: updatedPlotIds[0] ?? sourcePlot.id,
        });

        return {
          ok: true,
          sourcePlotId: sourcePlot.id,
          target: targetRaw,
          updatedPlotIds,
          updatedCount: updatedPlotIds.length,
          updatedPlots: this.workspace.plots.filter((p) => targetIdSet.has(p.id)),
        };
      }

      case 'clone_family_template': {
        const sourceTableId =
          (typeof args.tableId === 'string' && args.tableId.trim().length > 0
            ? args.tableId.trim()
            : this.workspace.tables[0]?.id) ?? '';
        const srcTable = this.workspace.tables.find((t) => t.id === sourceTableId);
        if (!srcTable) {
          throw new Error(
            sourceTableId
              ? `Table "${sourceTableId}" not found in workspace`
              : 'Workspace contains no tables to clone',
          );
        }

        const clearData = Boolean(args.clearData);
        const newTableName =
          typeof args.newTableName === 'string' && args.newTableName.trim().length > 0
            ? args.newTableName.trim()
            : `${srcTable.name} (Copy)`;

        const cloned = cloneFamilyTemplateForWorkspace(this.workspace, srcTable.id, {
          newTableName,
          clearData,
        });
        this.workspace = cloned.workspace;

        const summary = `Cloned family template from "${srcTable.name}" -> "${cloned.newTableName}" (${cloned.clonedAnalysisIds.length} analysis, ${cloned.clonedPlotIds.length} plot${clearData ? ', data cleared' : ''})`;
        this.appendProvenance('clone_family_template', summary, cloned.newTableId);
        this.recompute();
        this.emitBridge('workspace:update', {
          agentAction: 'clone_family_template',
          summary,
          sourceTableId: srcTable.id,
          newTableId: cloned.newTableId,
          clonedTransformIds: cloned.clonedTransformIds,
          clonedAnalysisIds: cloned.clonedAnalysisIds,
          clonedPlotIds: cloned.clonedPlotIds,
          workspace: this.workspace,
        });
        this.emitAgentActivity('clone_family_template', summary, {
          tableId: cloned.newTableId,
          plotId: cloned.clonedPlotIds[0],
        });

        return {
          ok: true,
          sourceTableId: srcTable.id,
          newTableId: cloned.newTableId,
          newTableName: cloned.newTableName,
          clearedData: clearData,
          clonedTransformIds: cloned.clonedTransformIds,
          clonedAnalysisIds: cloned.clonedAnalysisIds,
          clonedPlotIds: cloned.clonedPlotIds,
        };
      }

      case 'pivot_tidy_csv': {
        let csvText: string;
        let inferredName = 'Pivoted Tidy Table';
        if (typeof args.filePath === 'string' && args.filePath.trim().length > 0) {
          const safePath = resolveSafeWorkspacePath(this.workspaceRoot, args.filePath);
          csvText = readBoundedRegularUtf8File(safePath, MAX_NOTION_IMPORT_BYTES, 'pivot_tidy_csv');
          inferredName = path.basename(safePath, path.extname(safePath));
        } else if (typeof args.csvText === 'string' && args.csvText.trim().length > 0) {
          csvText = args.csvText;
        } else {
          throw new Error('pivot_tidy_csv requires either "csvText" or "filePath"');
        }

        const detected = autoDetectTidyMapping(csvText);
        const mappingOverride: Partial<TidyColumnMapping> = {
          ...detected.mapping,
          ...(typeof args.targetKind === 'string'
            ? { targetKind: args.targetKind as TidyTargetKind }
            : {}),
          ...(typeof args.valueColumn === 'string' && args.valueColumn.trim().length > 0
            ? { valueColumn: args.valueColumn.trim() }
            : {}),
          ...(typeof args.groupColumn === 'string' && args.groupColumn.trim().length > 0
            ? { groupColumn: args.groupColumn.trim() }
            : {}),
          ...(typeof args.xOrRowColumn === 'string' && args.xOrRowColumn.trim().length > 0
            ? { xOrRowColumn: args.xOrRowColumn.trim() }
            : {}),
          ...(typeof args.batchOrReplicateColumn === 'string' &&
          args.batchOrReplicateColumn.trim().length > 0
            ? { batchOrReplicateColumn: args.batchOrReplicateColumn.trim() }
            : {}),
          tableName:
            typeof args.tableName === 'string' && args.tableName.trim().length > 0
              ? args.tableName.trim()
              : inferredName,
          ...(typeof args.tableId === 'string' && args.tableId.trim().length > 0
            ? { tableId: args.tableId.trim() }
            : {}),
        };

        const table = pivotTidyCsvToPrismTable(csvText, mappingOverride);
        if (Boolean(args.replaceWorkspace)) {
          const prevProv = [...this.workspace.provenance];
          const fresh = createEmptyWorkspace({
            id: `ws-tidy-${crypto.randomBytes(3).toString('hex')}`,
            name: table.name,
          });
          fresh.tables.push(table);
          fresh.provenance = [...prevProv, ...fresh.provenance];
          this.workspace = fresh;
        } else {
          const idx = this.workspace.tables.findIndex((t) => t.id === table.id);
          if (idx >= 0) this.workspace.tables[idx] = table;
          else this.workspace.tables.push(table);
        }

        const summary = `Pivoted tidy CSV (${detected.rowCount} rows) into ${table.kind} table "${table.name}"`;
        this.appendProvenance('pivot_tidy_csv', summary, table.id);
        this.recompute();
        this.emitBridge('table:update', {
          agentAction: 'pivot_tidy_csv',
          summary,
          tableId: table.id,
          kind: table.kind,
          workspace: this.workspace,
        });
        this.emitAgentActivity('pivot_tidy_csv', summary, { tableId: table.id });

        return {
          ok: true,
          tableId: table.id,
          name: table.name,
          kind: table.kind,
          detected: {
            isTidyLongFormat: detected.isTidyLongFormat,
            confidence: detected.confidence,
            recommendedKind: detected.recommendedKind,
            rowCount: detected.rowCount,
            headers: detected.headers,
            rationale: detected.rationale,
          },
          mappingUsed: mappingOverride,
          table,
        };
      }

      case 'export_repro_bundle': {
        const tableId = typeof args.tableId === 'string' ? args.tableId.trim() : undefined;
        const analysisId = typeof args.analysisId === 'string' ? args.analysisId.trim() : undefined;
        const plotId = typeof args.plotId === 'string' ? args.plotId.trim() : undefined;
        const layoutId = typeof args.layoutId === 'string' ? args.layoutId.trim() : undefined;
        this.assertExistingTableOrTransformId(tableId, 'tableId');
        this.assertExistingAnalysisId(analysisId, 'analysisId');
        this.assertExistingPlotId(plotId, 'plotId');
        this.assertExistingLayoutId(layoutId, 'layoutId');
        const bundle = exportReproducibleCodeBundle(this.workspace, {
          tableId,
          analysisId,
          plotId,
          layoutId,
          title: typeof args.title === 'string' ? args.title : undefined,
          author: typeof args.author === 'string' ? args.author : undefined,
          includeWorkspaceJson:
            typeof args.includeWorkspaceJson === 'boolean' ? args.includeWorkspaceJson : true,
        });

        const rawPath =
          typeof args.outPath === 'string' && args.outPath.trim().length > 0
            ? args.outPath.trim()
            : typeof args.filePath === 'string' && args.filePath.trim().length > 0
              ? args.filePath.trim()
              : undefined;

        if (rawPath) {
          const safePath = resolveSafeWorkspacePath(this.workspaceRoot, rawPath);
          assertAllowedOutputExtension(safePath, ALLOWED_REPRO_BUNDLE_EXTENSIONS, 'export_repro_bundle');
          writeFileAtomicSafe(safePath, bundle.bytes);
          const summary = `Exported reproducible .zip bundle (${bundle.files.length} files, ${bundle.bytes.byteLength} bytes) -> ${path.basename(safePath)}`;
          this.appendProvenance('export_repro_bundle', summary);
          this.emitAgentActivity('export_repro_bundle', summary, {
            tableId: typeof args.tableId === 'string' ? args.tableId : this.workspace.tables[0]?.id,
            plotId: typeof args.plotId === 'string' ? args.plotId : this.workspace.plots[0]?.id,
          });
          return {
            ok: true,
            filename: bundle.filename,
            mimeType: bundle.mimeType,
            path: this.formatReturnedWorkspacePath(safePath),
            bytesWritten: bundle.bytes.byteLength,
            files: bundle.files,
            summary: bundle.summary,
          };
        }

        if (this.privacyTier !== 'open_local_default') {
          const sha256 = crypto.createHash('sha256').update(bundle.bytes).digest('hex');
          const safeBase =
            path
              .basename(bundle.filename || 'sigcurve-repro-bundle.zip')
              .replace(/[^a-zA-Z0-9._-]+/g, '-') || 'sigcurve-repro-bundle.zip';
          const relOut = path.join('osi-exports', `${sha256.slice(0, 12)}-${safeBase}`);
          const safePath = resolveSafeWorkspacePath(this.workspaceRoot, relOut);
          writeFileAtomicSafe(safePath, bundle.bytes);
          const summary = `Exported reproducible .zip bundle (${bundle.files.length} files, ${bundle.bytes.byteLength} bytes) -> ${relOut}`;
          this.appendProvenance('export_repro_bundle', summary);
          this.emitAgentActivity('export_repro_bundle', summary, {
            tableId: typeof args.tableId === 'string' ? args.tableId : this.workspace.tables[0]?.id,
            plotId: typeof args.plotId === 'string' ? args.plotId : this.workspace.plots[0]?.id,
          });
          return {
            ok: true,
            privacyTier: this.privacyTier,
            inlineOmitted: true,
            filename: bundle.filename,
            mimeType: bundle.mimeType,
            artifactPath: relOut,
            bytesWritten: bundle.bytes.byteLength,
            sha256,
            files: bundle.files,
            summary: bundle.summary,
          };
        }

        const summary = `Generated reproducible .zip bundle (${bundle.files.length} files, ${bundle.bytes.byteLength} bytes)`;
        this.emitAgentActivity('export_repro_bundle', summary, {
          tableId: typeof args.tableId === 'string' ? args.tableId : this.workspace.tables[0]?.id,
          plotId: typeof args.plotId === 'string' ? args.plotId : this.workspace.plots[0]?.id,
        });
        return {
          ok: true,
          filename: bundle.filename,
          mimeType: bundle.mimeType,
          byteLength: bundle.bytes.byteLength,
          bytesBase64: Buffer.from(bundle.bytes).toString('base64'),
          files: bundle.files,
          summary: bundle.summary,
        };
      }

      case 'apply_ai_patch': {
        let rawPatchText: string;
        if (typeof args.rawText === 'string' && args.rawText.trim().length > 0) {
          rawPatchText = args.rawText;
        } else if (
          args.patch &&
          typeof args.patch === 'object' &&
          !Array.isArray(args.patch)
        ) {
          rawPatchText = JSON.stringify(args.patch);
        } else {
          throw new Error('apply_ai_patch requires either "rawText" (string) or "patch" (object)');
        }

        const parsedPatch = parseAiPatchResponse(rawPatchText);
        validateAiPatchTargets(this.workspace, parsedPatch);
        const existingAnalysisIds = new Set(this.workspace.analyses.map((a) => a.id));
        const prevAnalysisSpecById = new Map(
          this.workspace.analyses.map((a) => [a.id, JSON.stringify(a.spec)]),
        );
        const prevProvLen = this.workspace.provenance.length;
        let applied: ReturnType<typeof applyAiPatchToWorkspace>;
        try {
          applied = applyAiPatchToWorkspace(this.workspace, parsedPatch);
        } catch (err) {
          const maybeCode =
            err && typeof err === 'object' && 'code' in err
              ? String((err as { code?: unknown }).code ?? '')
              : '';
          if (maybeCode.startsWith('DESIGN_')) {
            const details =
              err && typeof err === 'object' && 'details' in err
                ? ((err as { details?: Record<string, unknown> }).details ?? undefined)
                : undefined;
            throw new PolicyRefusalError(
              maybeCode,
              err instanceof Error ? err.message : String(err),
              details,
            );
          }
          throw err;
        }
        this.workspace = normalizeAiPatchRunFitIds(applied.workspace, existingAnalysisIds);
        // Log every inferential / statistical analysis created or modified by apply_ai_patch
        // (`auto_analyze` or `run_fit`) in the tamper-evident Attempt Ledger.
        for (const an of this.workspace.analyses) {
          const prevSerialized = prevAnalysisSpecById.get(an.id);
          if (prevSerialized === undefined || prevSerialized !== JSON.stringify(an.spec)) {
            this.appendAttemptLedger({
              tool: 'apply_ai_patch',
              analysisKind: an.spec.kind,
              sourceId: an.sourceId,
              analysisId: an.id,
              saved: true,
              spec: an.spec,
            });
          }
        }
        const summary = applied.summary;
        const lastProv =
          this.workspace.provenance.length > prevProvLen
            ? this.workspace.provenance[this.workspace.provenance.length - 1]
            : undefined;
        if (lastProv && lastProv.action === 'apply_ai_patch') {
          lastProv.channel = 'ai-mcp';
          if (this.connectedClient) {
            lastProv.details = {
              ...(lastProv.details ?? {}),
              clientDisplayName: this.connectedClient.displayName,
            };
          }
          lastProv.scope = classifyProvenanceEntry(lastProv);
        } else {
          this.appendProvenance('apply_ai_patch', summary, undefined, {
            actionCount: parsedPatch.actions.length,
            ops: parsedPatch.actions.map((a) => a.op),
          });
        }
        this.recompute();
        this.emitBridge('workspace:update', {
          agentAction: 'apply_ai_patch',
          summary,
          appliedActions: applied.appliedActions,
          workspace: this.workspace,
        });
        this.emitAgentActivity('apply_ai_patch', summary, {
          tableId: this.workspace.tables[0]?.id,
          plotId: this.workspace.plots[0]?.id,
        });

        return {
          ok: true,
          summary,
          appliedActions: applied.appliedActions,
          actionCount: applied.appliedActions.length,
          workspaceId: this.workspace.id,
        };
      }

      default:
        throw new Error(`Unknown tool: "${String(name)}"`);
    }
  }

  private runAdHocOrSavedAnalysis(
    sourceId: string | undefined,
    spec: AnalysisSpec,
    defaultName: string,
    save: boolean,
    explicitId?: string,
    toolName?: SigCurveToolName,
    options: { overrideDesign?: StudyDesign; includeArrays?: boolean } = {},
  ): {
    analysisId?: string;
    sourceId: string;
    methodSignature: MethodSignature;
    result: AnalysisResult | Record<string, unknown>;
    attemptIndex: number;
    attemptCount: number;
    attemptEntryHash: string;
    guardrailDiagnostics: ReturnType<typeof evaluateGuardrails>;
    pseudoreplicationDiagnostics: ReturnType<typeof evaluateGuardrails>;
    designSummary?: ReturnType<typeof validateStudyDesignForInference>['designSummary'];
    designWarnings?: string[];
    fitBoundarySummary?: ReturnType<typeof summarizeNonlinearFitBoundaries>;
  } {
    const table = this.resolveSourceTable(sourceId);
    const effectiveDesign = options.overrideDesign ?? table.design;
    let designWarnings: string[] | undefined;
    let designSummary:
      | ReturnType<typeof validateStudyDesignForInference>['designSummary']
      | undefined;

    if (effectiveDesign) {
      const check = validateStudyDesignForInference(effectiveDesign, table, spec);
      if (!check.ok && isInferentialAnalysisSpec(spec)) {
        throw new PolicyRefusalError(
          check.code ?? 'DESIGN_UNCONFIRMED',
          check.message ?? 'Experimental design failed validation for inferential analysis',
          {
            biologicalUnitCountByCondition: check.biologicalUnitCountByCondition,
            technicalSampleCountByCondition: check.technicalSampleCountByCondition,
            hasTechnicalReplicates: check.hasTechnicalReplicates,
            crossedUnitIds: check.crossedUnitIds,
            designSummary: check.designSummary,
          },
        );
      }
      designSummary = check.designSummary;
      if (check.warnings.length > 0) {
        designWarnings = check.warnings;
      }
    }

    const id = explicitId ?? `an-${spec.kind}-${crypto.randomBytes(3).toString('hex')}`;
    const node: AnalysisNode = {
      id,
      name: defaultName,
      sourceId: table.id,
      spec,
      enabled: true,
    };
    const actorTool: SigCurveToolName = toolName ?? inferAnalysisToolName(spec.kind);

    const compactResultForResponse = (
      res: AnalysisResult,
    ): AnalysisResult | Record<string, unknown> => {
      if (options.includeArrays || res.kind !== 'nonlinear_regression') {
        return res;
      }
      const compact: Record<string, unknown> = {
        ...res,
        fits: res.fits.map((f) => {
          const { curvePoints, residuals, ...rest } = f;
          return {
            ...rest,
            curvePointsCount: curvePoints.length,
            residualsCount: residuals.length,
          };
        }),
      };
      return compact;
    };

    const collectTargetDiagnostics = (
      evalResults: Readonly<Record<string, AnalysisResult>>,
      resolvedTablesMap: Readonly<Record<string, DataTable>>,
    ) => {
      const effectiveWs = this.workspace.analyses.some((a) => a.id === id)
        ? this.workspace
        : { ...this.workspace, analyses: [...this.workspace.analyses, node] };
      return evaluateGuardrails({
        workspace: effectiveWs,
        resolvedTables: resolvedTablesMap,
        results: evalResults,
      }).filter((d) => d.targetId === table.id || d.targetId === id);
    };

    if (save) {
      const idx = this.workspace.analyses.findIndex((a) => a.id === id);
      const prevNode = idx >= 0 ? this.workspace.analyses[idx] : undefined;
      if (idx >= 0) this.workspace.analyses[idx] = node;
      else this.workspace.analyses.push(node);
      const evalRes = this.recompute();
      const result = evalRes.snapshot.results[id];
      if (!result) {
        if (idx >= 0 && prevNode) this.workspace.analyses[idx] = prevNode;
        else this.workspace.analyses = this.workspace.analyses.filter((a) => a.id !== id);
        this.recompute();
        throw new Error(evalRes.errors[id] ?? `Analysis "${id}" produced no result`);
      }
      const methodSignature =
        result.methodSignature ?? getMethodSignatureForAnalysis(spec, result);
      const enrichedResult: AnalysisResult = result.methodSignature
        ? result
        : { ...result, methodSignature };
      const ledgerEntry = this.appendAttemptLedger({
        tool: actorTool,
        analysisKind: spec.kind,
        sourceId: table.id,
        analysisId: id,
        saved: true,
        spec,
      });
      const summary = `Saved ${spec.kind} analysis "${defaultName}" on "${table.name}" (attempt #${ledgerEntry.seq})`;
      this.appendProvenance('run_analysis', summary, id, {
        attemptIndex: ledgerEntry.seq,
        attemptEntryHash: ledgerEntry.entryHash,
        saved: true,
      });
      this.emitBridge('analysis:complete', {
        agentAction: actorTool,
        summary,
        analysisId: id,
        kind: spec.kind,
        sourceId: table.id,
        workspace: this.workspace,
      });
      this.emitAgentActivity(actorTool, summary, { tableId: table.id });
      const guardrailDiagnostics = collectTargetDiagnostics(
        evalRes.snapshot.results,
        evalRes.resolvedTables,
      );
      const pseudoreplicationDiagnostics = guardrailDiagnostics.filter(
        (d) => d.code === 'suspected_pseudoreplication' || d.code === 'concentration_scale_warning',
      );
      const fitBoundarySummary =
        enrichedResult.kind === 'nonlinear_regression'
          ? summarizeNonlinearFitBoundaries(enrichedResult)
          : undefined;
      return {
        analysisId: id,
        sourceId: table.id,
        methodSignature,
        result: compactResultForResponse(enrichedResult),
        attemptIndex: ledgerEntry.seq,
        attemptCount: this.attemptLedger.length,
        attemptEntryHash: ledgerEntry.entryHash,
        guardrailDiagnostics,
        pseudoreplicationDiagnostics,
        ...(designSummary ? { designSummary } : {}),
        ...(designWarnings ? { designWarnings } : {}),
        ...(fitBoundarySummary ? { fitBoundarySummary } : {}),
      };
    }

    const result = evaluateAnalysisNode(node, table);
    const methodSignature =
      result.methodSignature ?? getMethodSignatureForAnalysis(spec, result);
    const enrichedResult: AnalysisResult = result.methodSignature
      ? result
      : { ...result, methodSignature };
    const ledgerEntry = this.appendAttemptLedger({
      tool: actorTool,
      analysisKind: spec.kind,
      sourceId: table.id,
      saved: false,
      spec,
    });
    // Always log even unsaved hypothesis test attempts to provenance so p-hacking cannot go unrecorded.
    this.appendProvenance(
      'run_analysis_adhoc',
      `Ran ad-hoc ${spec.kind} analysis "${defaultName}" on "${table.name}" (attempt #${ledgerEntry.seq}, saveAnalysis=false)`,
      table.id,
      {
        attemptIndex: ledgerEntry.seq,
        attemptEntryHash: ledgerEntry.entryHash,
        saved: false,
      },
    );
    const guardrailDiagnostics = collectTargetDiagnostics(
      { [id]: enrichedResult },
      { [table.id]: table },
    );
    const pseudoreplicationDiagnostics = guardrailDiagnostics.filter(
      (d) => d.code === 'suspected_pseudoreplication' || d.code === 'concentration_scale_warning',
    );
    const fitBoundarySummary =
      enrichedResult.kind === 'nonlinear_regression'
        ? summarizeNonlinearFitBoundaries(enrichedResult)
        : undefined;
    return {
      sourceId: table.id,
      methodSignature,
      result: compactResultForResponse(enrichedResult),
      attemptIndex: ledgerEntry.seq,
      attemptCount: this.attemptLedger.length,
      attemptEntryHash: ledgerEntry.entryHash,
      guardrailDiagnostics,
      pseudoreplicationDiagnostics,
      ...(designSummary ? { designSummary } : {}),
      ...(designWarnings ? { designWarnings } : {}),
      ...(fitBoundarySummary ? { fitBoundarySummary } : {}),
    };
  }
}

function summarizeNonlinearFitBoundaries(res: NonlinearRegressionResult) {
  let anyNonConvergent = false;
  let anyAmbiguous = false;
  let anyIllConditioned = false;
  let anyWideCI = false;
  let anyUnboundedCI = false;
  let anyEc50OutsideDataRange = false;
  let anyParameterAtBound = false;
  let anyZeroDegreesOfFreedom = false;
  const warnings: string[] = [];

  const perSeries = res.fits.map((f) => {
    const flags = f.fitQualityFlags;
    const nonConvergent = flags?.nonConvergent ?? !f.converged;
    const ambiguous = flags?.ambiguous ?? f.ambiguous;
    const illConditioned = flags?.illConditioned ?? Boolean(f.illConditioned);
    const wideCIParameters = flags?.wideCIParameters ?? [];
    const unboundedParameters =
      flags?.unboundedParameters ??
      f.parameters
        .filter(
          (p) =>
            p.ciStatus === 'unbounded' ||
            p.ciStatus === 'lower_unbounded' ||
            p.ciStatus === 'upper_unbounded',
        )
        .map((p) => p.name);
    const parametersAtBound =
      flags?.parametersAtBound ??
      f.parameters
        .filter((p): p is typeof p & { atBound: 'min' | 'max' } => p.atBound === 'min' || p.atBound === 'max')
        .map((p) => ({ name: p.name, bound: p.atBound }));
    const ec50OutsideDataRange = flags?.ec50OutsideDataRange ?? false;
    const zeroDegreesOfFreedom = flags?.zeroDegreesOfFreedom ?? f.df <= 0;

    if (nonConvergent) anyNonConvergent = true;
    if (ambiguous) anyAmbiguous = true;
    if (illConditioned) anyIllConditioned = true;
    if (wideCIParameters.length > 0) anyWideCI = true;
    if (unboundedParameters.length > 0) anyUnboundedCI = true;
    if (ec50OutsideDataRange) anyEc50OutsideDataRange = true;
    if (parametersAtBound.length > 0) anyParameterAtBound = true;
    if (zeroDegreesOfFreedom) anyZeroDegreesOfFreedom = true;
    for (const w of flags?.warnings ?? []) {
      warnings.push(`${f.seriesName}: ${w}`);
    }

    return {
      seriesId: f.seriesId,
      seriesName: f.seriesName,
      converged: f.converged,
      stopReason: f.stopReason ?? null,
      conditionNumber: f.conditionNumber ?? null,
      illConditioned,
      ambiguous,
      zeroDegreesOfFreedom,
      ec50OutsideDataRange,
      unboundedParameters,
      wideCIParameters,
      parametersAtBound,
    };
  });

  return {
    hasBoundaryOrQualityWarnings:
      anyNonConvergent ||
      anyAmbiguous ||
      anyIllConditioned ||
      anyWideCI ||
      anyUnboundedCI ||
      anyEc50OutsideDataRange ||
      anyParameterAtBound ||
      anyZeroDegreesOfFreedom,
    anyNonConvergent,
    anyAmbiguous,
    anyIllConditioned,
    anyWideCI,
    anyUnboundedCI,
    anyEc50OutsideDataRange,
    anyParameterAtBound,
    anyZeroDegreesOfFreedom,
    warnings,
    perSeries,
  };
}

function inferAnalysisToolName(kind: AnalysisSpec['kind']): SigCurveToolName {
  switch (kind) {
    case 'descriptive':
      return 'run_descriptive';
    case 'assumptions':
      return 'check_assumptions';
    case 'outliers':
      return 'detect_outliers';
    case 'one_sample_test':
    case 'two_sample_test':
    case 'contingency':
      return 'run_hypothesis_test';
    case 'one_way_anova':
    case 'two_way_anova':
    case 'reml_mixed':
    case 'nested_model':
      return 'run_anova_reml';
    case 'survival':
      return 'run_survival';
    case 'roc':
      return 'run_roc';
    case 'correlation':
    case 'pca':
      return 'run_correlation_pca';
    case 'nonlinear_regression':
      return 'fit_curve';
  }
}

function serializeStudyIntegrityAudit(audit: StudyIntegrityAudit) {
  return {
    score: audit.score,
    grade: audit.grade,
    criticalCount: audit.criticalCount,
    warningCount: audit.warningCount,
    infoCount: audit.infoCount,
    passedChecks: audit.passedChecks,
    criteria: audit.criteria,
    issues: audit.issues.map(({ applyFix, ...rest }) => ({
      ...rest,
      hasAutoFix: typeof applyFix === 'function',
    })),
    summaryMarkdown: audit.summaryMarkdown,
  };
}

function collectLinkedResultsForPlot(
  workspace: SigCurveWorkspace,
  plot: PlotSpec,
): AnalysisResult[] {
  const results = workspace.computedSnapshot?.results ?? {};
  const linked: AnalysisResult[] = [];
  for (const aid of plot.analysisIds) {
    const res = results[aid];
    if (res) linked.push(res);
  }
  if (linked.length === 0) {
    for (const an of workspace.analyses) {
      if (an.sourceId === plot.sourceId && results[an.id]) {
        linked.push(results[an.id]!);
      }
    }
  }
  return linked;
}

function deepCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function applyCopiedPlotStyle(
  target: PlotSpec,
  source: PlotSpec,
  options: { includeDimensions: boolean; includeAxisFormatting: boolean },
): PlotSpec {
  const nextRep =
    target.kind === 'superplot' && source.representation !== 'superplot'
      ? target.representation
      : source.representation === 'superplot' && target.kind !== 'superplot'
        ? target.representation
        : source.representation;

  const templateBracket = source.brackets[0];
  const nextBrackets = templateBracket
    ? target.brackets.map((b) => ({
        ...b,
        labelMode: templateBracket.labelMode,
        tipHeightMm: templateBracket.tipHeightMm ?? b.tipHeightMm,
      }))
    : target.brackets;

  const nextSeriesStyles =
    source.seriesStyles.length > 0 && target.seriesStyles.length > 0
      ? target.seriesStyles.map((ss, idx) => {
          const src = source.seriesStyles[idx] ?? source.seriesStyles[0]!;
          return {
            ...ss,
            lineStyle: src.lineStyle ?? ss.lineStyle,
            lineWidthPt: src.lineWidthPt ?? ss.lineWidthPt,
            symbolSizePt: src.symbolSizePt ?? ss.symbolSizePt,
            fillOpacity: src.fillOpacity ?? ss.fillOpacity,
            fillPattern: src.fillPattern ?? ss.fillPattern,
          };
        })
      : target.seriesStyles;

  return {
    ...target,
    representation: nextRep,
    errorBar: source.errorBar,
    palette: source.palette,
    ...(source.customColors && source.customColors.length > 0
      ? { customColors: [...source.customColors] }
      : {}),
    ...(options.includeDimensions
      ? {
          widthMm: source.widthMm,
          heightMm: source.heightMm,
          journalPreset: source.journalPreset ?? target.journalPreset,
        }
      : {}),
    ...(source.fontFamily !== undefined ? { fontFamily: source.fontFamily } : {}),
    ...(source.fontSizePt !== undefined ? { fontSizePt: source.fontSizePt } : {}),
    ...(source.showExcludedPoints !== undefined
      ? { showExcludedPoints: source.showExcludedPoints }
      : {}),
    ...(source.showConfidenceBands !== undefined
      ? { showConfidenceBands: source.showConfidenceBands }
      : {}),
    ...(source.autoBrackets !== undefined ? { autoBrackets: source.autoBrackets } : {}),
    legend: {
      ...target.legend,
      visible: source.legend.visible,
      position: source.legend.position,
      frame: source.legend.frame,
      fontSizePt: source.legend.fontSizePt,
      ...(source.legend.position === 'custom' && source.legend.offsetMm
        ? { offsetMm: { ...source.legend.offsetMm } }
        : {}),
    },
    ...(options.includeAxisFormatting
      ? {
          xAxis: {
            ...target.xAxis,
            showGrid: source.xAxis.showGrid,
            showMinorTicks: source.xAxis.showMinorTicks,
            tickFormat: source.xAxis.tickFormat,
          },
          yAxis: {
            ...target.yAxis,
            showGrid: source.yAxis.showGrid,
            showMinorTicks: source.yAxis.showMinorTicks,
            tickFormat: source.yAxis.tickFormat,
          },
        }
      : {}),
    seriesStyles: nextSeriesStyles,
    brackets: nextBrackets,
    ...(target.kind === 'superplot' && source.superplot
      ? { superplot: { ...source.superplot } }
      : {}),
    ...(target.kind === 'survival' && source.survival
      ? { survival: { ...source.survival } }
      : {}),
  };
}

function clearTableMeasurementValues(table: DataTable): DataTable {
  switch (table.kind) {
    case 'xy':
      return {
        ...table,
        series: table.series.map((s) => ({
          ...s,
          subcolumns: s.subcolumns.map((sc) => sc.map(() => null)),
        })),
      };
    case 'column':
      return {
        ...table,
        columns: table.columns.map((c) => ({
          ...c,
          values: c.values.map(() => null),
        })),
      };
    case 'grouped':
      return {
        ...table,
        groups: table.groups.map((g) => ({
          ...g,
          subcolumns: g.subcolumns.map((sc) => sc.map(() => null)),
        })),
      };
    case 'nested':
      return {
        ...table,
        groups: table.groups.map((g) => ({
          ...g,
          replicates: g.replicates.map((r) => ({
            ...r,
            values: r.values.map(() => null),
          })),
        })),
      };
    case 'contingency':
      return {
        ...table,
        columns: table.columns.map((c) => ({
          ...c,
          counts: c.counts.map(() => null),
        })),
      };
    case 'survival':
      return {
        ...table,
        arms: table.arms.map((a) => ({
          ...a,
          times: a.times.map(() => null),
          status: a.status.map(() => null),
        })),
      };
    case 'parts_of_whole':
      return {
        ...table,
        slices: table.slices.map((s) => ({ ...s, value: null })),
      };
    case 'multiple_variables':
      return {
        ...table,
        columns: table.columns.map((c) => ({
          ...c,
          values: c.values.map(() => null),
        })),
      };
  }
}

function cloneFamilyTemplateForWorkspace(
  workspace: SigCurveWorkspace,
  tableId: string,
  options: { newTableName: string; clearData: boolean },
): {
  workspace: SigCurveWorkspace;
  newTableId: string;
  newTableName: string;
  clonedTransformIds: string[];
  clonedAnalysisIds: string[];
  clonedPlotIds: string[];
} {
  const srcTable = workspace.tables.find((t) => t.id === tableId);
  if (!srcTable) {
    throw new Error(`Table "${tableId}" not found in workspace`);
  }

  const suffix = crypto.randomBytes(3).toString('hex');
  const idMap = new Map<string, string>();
  const newTableId = `${srcTable.id}-clone-${suffix}`;
  idMap.set(srcTable.id, newTableId);

  const clonedRaw = deepCloneJson(srcTable);
  let clonedTable: DataTable = {
    ...clonedRaw,
    id: newTableId,
    name: options.newTableName,
    exclusions: options.clearData
      ? []
      : clonedRaw.exclusions.map((e, idx) => ({
          ...e,
          id: `${e.id}-clone-${suffix}-${idx + 1}`,
        })),
  };
  if (options.clearData) {
    clonedTable = clearTableMeasurementValues(clonedTable);
    delete clonedTable.cellAnnotations;
  }

  const linkedTransforms: TransformNode[] = [];
  const sourceSet = new Set<string>([srcTable.id]);
  let added = true;
  while (added) {
    added = false;
    for (const tr of workspace.transforms) {
      if (sourceSet.has(tr.sourceId) && !sourceSet.has(tr.id)) {
        sourceSet.add(tr.id);
        linkedTransforms.push(tr);
        added = true;
      }
    }
  }

  const clonedTransforms: TransformNode[] = linkedTransforms.map((tr, idx) => {
    const nextId = `${tr.id}-clone-${suffix}-${idx + 1}`;
    idMap.set(tr.id, nextId);
    return {
      ...deepCloneJson(tr),
      id: nextId,
      name: `${tr.name} (Copy)`,
      sourceId: idMap.get(tr.sourceId) ?? newTableId,
    };
  });

  const linkedAnalyses = workspace.analyses.filter((a) => sourceSet.has(a.sourceId));
  const clonedAnalyses: AnalysisNode[] = linkedAnalyses.map((an, idx) => {
    const nextId = `${an.id}-clone-${suffix}-${idx + 1}`;
    idMap.set(an.id, nextId);
    return {
      ...deepCloneJson(an),
      id: nextId,
      name: `${an.name} (Copy)`,
      sourceId: idMap.get(an.sourceId) ?? newTableId,
    };
  });

  const linkedPlots = workspace.plots.filter((p) => sourceSet.has(p.sourceId));
  const clonedPlots: PlotSpec[] = linkedPlots.map((pl, idx) => {
    const nextId = `${pl.id}-clone-${suffix}-${idx + 1}`;
    idMap.set(pl.id, nextId);
    const cloned = deepCloneJson(pl);
    return {
      ...cloned,
      id: nextId,
      name: `${pl.name} (Copy)`,
      ...(pl.title ? { title: `${pl.title} (Copy)` } : {}),
      sourceId: idMap.get(pl.sourceId) ?? newTableId,
      analysisIds: pl.analysisIds.map((aid) => idMap.get(aid) ?? aid),
      brackets: cloned.brackets.map((b) => ({
        ...b,
        id: `${b.id}-c${idx + 1}`,
        ...(b.sourceAnalysisId
          ? { sourceAnalysisId: idMap.get(b.sourceAnalysisId) ?? b.sourceAnalysisId }
          : {}),
      })),
      annotations: cloned.annotations.map((ann) => ({
        ...ann,
        id: `${ann.id}-c${idx + 1}`,
        ...(ann.sourceAnalysisId
          ? { sourceAnalysisId: idMap.get(ann.sourceAnalysisId) ?? ann.sourceAnalysisId }
          : {}),
      })),
    };
  });

  return {
    workspace: {
      ...workspace,
      tables: [...workspace.tables, clonedTable],
      transforms: [...workspace.transforms, ...clonedTransforms],
      analyses: [...workspace.analyses, ...clonedAnalyses],
      plots: [...workspace.plots, ...clonedPlots],
    },
    newTableId,
    newTableName: options.newTableName,
    clonedTransformIds: clonedTransforms.map((t) => t.id),
    clonedAnalysisIds: clonedAnalyses.map((a) => a.id),
    clonedPlotIds: clonedPlots.map((p) => p.id),
  };
}

function buildTableFromShorthand(
  kind: TableKind,
  id: string,
  name: string,
  args: Record<string, unknown>,
): DataTable {
  const parsedDesign =
    args.design !== undefined ? StudyDesignSchema.parse(args.design) : undefined;
  const designField = parsedDesign ? { design: parsedDesign } : {};
  const yTitleField = typeof args.yTitle === 'string' ? { yTitle: args.yTitle } : {};
  const yUnitsField = typeof args.yUnits === 'string' ? { yUnits: args.yUnits } : {};

  switch (kind) {
    case 'xy': {
      const series = (args.series as XYTable['series'] | undefined) ?? [];
      const maxSub = Math.max(1, ...series.map((s) => s.subcolumns.length));
      const xScale =
        args.xScale === 'linear' || args.xScale === 'log10'
          ? (args.xScale as XScaleMode)
          : undefined;
      return {
        id,
        name,
        kind: 'xy',
        ...(typeof args.xTitle === 'string' ? { xTitle: args.xTitle } : {}),
        ...(typeof args.xUnits === 'string' ? { xUnits: args.xUnits } : {}),
        ...(xScale ? { xScale } : {}),
        ...yTitleField,
        ...yUnitsField,
        xFormat: 'numbers',
        xValues: (args.xValues as (number | null)[] | undefined) ?? [],
        subcolumnFormat: 'replicates',
        subcolumnCount: maxSub,
        series,
        exclusions: [],
        ...designField,
      };
    }
    case 'column':
      return {
        id,
        name,
        kind: 'column',
        ...yTitleField,
        ...yUnitsField,
        columns: (args.columns as ColumnTable['columns'] | undefined) ?? [],
        exclusions: [],
        ...designField,
      };
    case 'grouped': {
      const groups = (args.groups as Array<{ id: string; name: string; subcolumns: (number | null)[][] }> | undefined) ?? [];
      const maxSub = Math.max(1, ...groups.map((g) => g.subcolumns.length));
      return {
        id,
        name,
        kind: 'grouped',
        ...yTitleField,
        ...yUnitsField,
        rowLabels: (args.rowLabels as string[] | undefined) ?? [],
        subcolumnFormat: 'replicates',
        subcolumnCount: maxSub,
        groups,
        exclusions: [],
        ...designField,
      };
    }
    case 'nested':
      return {
        id,
        name,
        kind: 'nested',
        ...yTitleField,
        ...yUnitsField,
        groups: (args.groups as never) ?? [],
        exclusions: [],
        ...designField,
      };
    case 'contingency':
      return {
        id,
        name,
        kind: 'contingency',
        rowLabels: (args.rowLabels as string[] | undefined) ?? [],
        columns: (args.columns as never) ?? [],
        exclusions: [],
        ...designField,
      };
    case 'survival': {
      const rawArms = Array.isArray(args.arms) ? (args.arms as Array<Record<string, unknown>>) : [];
      const arms = rawArms.map((a, idx) => {
        const armId = typeof a.id === 'string' && a.id.length > 0 ? a.id : `arm-${idx + 1}`;
        const armName = typeof a.name === 'string' && a.name.length > 0 ? a.name : `Arm ${idx + 1}`;
        if (Array.isArray(a.times) && Array.isArray(a.status)) {
          return {
            id: armId,
            name: armName,
            times: a.times as (number | null)[],
            status: a.status as (0 | 1 | null)[],
            ...(typeof a.color === 'string' ? { color: a.color } : {}),
          };
        }
        const obs = Array.isArray(a.observations)
          ? (a.observations as Array<{ time?: number | null; event?: 0 | 1 | null; status?: 0 | 1 | null }>)
          : [];
        return {
          id: armId,
          name: armName,
          times: obs.map((o) => (typeof o.time === 'number' && Number.isFinite(o.time) ? o.time : null)),
          status: obs.map((o) => {
            const st = o.status ?? o.event;
            return st === 0 || st === 1 ? st : null;
          }),
          ...(typeof a.color === 'string' ? { color: a.color } : {}),
        };
      });
      return {
        id,
        name,
        kind: 'survival',
        arms,
        exclusions: [],
        ...designField,
      };
    }
    case 'parts_of_whole':
      return {
        id,
        name,
        kind: 'parts_of_whole',
        slices: (args.slices as never) ?? [],
        exclusions: [],
        ...designField,
      };
    case 'multiple_variables':
      return {
        id,
        name,
        kind: 'multiple_variables',
        columns: (args.columns as never) ?? [],
        exclusions: [],
        ...designField,
      };
  }
}

function extractEffectiveXYSeries(
  table: XYTable,
  seriesId: string,
  confidenceLevel = 0.95,
): { xs: number[]; ys: number[]; sd?: number[]; nReplicates?: number[] } {
  const series = table.series.find((s) => s.id === seriesId);
  if (!series) {
    throw new Error(`Series "${seriesId}" not found in XY table "${table.id}"`);
  }
  const xs: number[] = [];
  const ys: number[] = [];
  const sds: number[] = [];
  const nReps: number[] = [];
  const isSummary = isSummarySubcolumnFormat(table);
  const positiveRowSds: number[] = [];
  const repRowSdSlots: Array<number | null> = [];

  for (let r = 0; r < table.xValues.length; r++) {
    const x = getEffectiveCellValue(table, {
      columnId: '__x__',
      subcolumnIndex: 0,
      rowIndex: r,
    });
    if (typeof x !== 'number' || !Number.isFinite(x)) continue;

    if (isSummary) {
      if (isCellExcluded(table, { columnId: series.id, subcolumnIndex: 0, rowIndex: r })) {
        continue;
      }
      const meanVal = getEffectiveCellValue(table, {
        columnId: series.id,
        subcolumnIndex: 0,
        rowIndex: r,
      });
      if (typeof meanVal !== 'number' || !Number.isFinite(meanVal)) continue;

      const layout = getSummarySubcolumnLayout(table.subcolumnFormat, series.subcolumns.length);
      const rawN =
        series.subcolumns.length > layout.nIndex
          ? getEffectiveCellValue(table, {
              columnId: series.id,
              subcolumnIndex: layout.nIndex,
              rowIndex: r,
            })
          : null;
      if (typeof rawN === 'number' && (!Number.isFinite(rawN) || rawN <= 0)) {
        continue;
      }
      const n = typeof rawN === 'number' && rawN > 0 ? rawN : 1;

      let sd = Number.NaN;
      if (layout.isFourColMeanCiN) {
        const loVal = getEffectiveCellValue(table, {
          columnId: series.id,
          subcolumnIndex: 1,
          rowIndex: r,
        });
        const hiVal = getEffectiveCellValue(table, {
          columnId: series.id,
          subcolumnIndex: 2,
          rowIndex: r,
        });
        const lo = typeof loVal === 'number' && Number.isFinite(loVal) ? loVal : null;
        const hi = typeof hiVal === 'number' && Number.isFinite(hiVal) ? hiVal : null;
        if (lo !== null && hi !== null) {
          const halfwidth = Math.abs(hi - lo) / 2;
          if (halfwidth >= 0) {
            const crit =
              n > 1
                ? Math.max(tQuantile(0.5 + 0.5 * confidenceLevel, n - 1), 1e-6)
                : Math.max(normalQuantile(0.5 + 0.5 * confidenceLevel), 1e-6);
            sd = (halfwidth / crit) * Math.sqrt(n);
          }
        }
      } else {
        const errVal = getEffectiveCellValue(table, {
          columnId: series.id,
          subcolumnIndex: 1,
          rowIndex: r,
        });
        const err =
          typeof errVal === 'number' && Number.isFinite(errVal) && errVal >= 0 ? errVal : null;
        if (err !== null) {
          if (table.subcolumnFormat === 'mean_sd_n') {
            sd = err;
          } else if (table.subcolumnFormat === 'mean_sem_n') {
            sd = n > 1 ? err * Math.sqrt(n) : err;
          } else if (table.subcolumnFormat === 'mean_ci_n') {
            const crit =
              n > 1
                ? Math.max(tQuantile(0.5 + 0.5 * confidenceLevel, n - 1), 1e-6)
                : Math.max(normalQuantile(0.5 + 0.5 * confidenceLevel), 1e-6);
            sd = (err / crit) * Math.sqrt(n);
          }
        }
      }

      xs.push(x);
      ys.push(meanVal);
      sds.push(Number.isFinite(sd) && sd > 0 ? sd : 1);
      nReps.push(n);
    } else {
      const rowYs: number[] = [];
      for (let sc = 0; sc < series.subcolumns.length; sc++) {
        const y = getEffectiveCellValue(table, {
          columnId: series.id,
          subcolumnIndex: sc,
          rowIndex: r,
        });
        if (typeof y === 'number' && Number.isFinite(y)) {
          rowYs.push(y);
        }
      }
      if (rowYs.length === 0) continue;

      let rowSd: number | null = null;
      if (rowYs.length >= 2) {
        let sum = 0;
        for (const yv of rowYs) sum += yv;
        const mean = sum / rowYs.length;
        let ss = 0;
        for (const yv of rowYs) {
          const d = yv - mean;
          ss += d * d;
        }
        const sdVal = Math.sqrt(ss / (rowYs.length - 1));
        if (Number.isFinite(sdVal) && sdVal > 0) {
          rowSd = sdVal;
          positiveRowSds.push(sdVal);
        }
      }

      for (const yv of rowYs) {
        xs.push(x);
        ys.push(yv);
        repRowSdSlots.push(rowSd);
      }
    }
  }

  let replicateSds: number[] | undefined;
  if (!isSummary && positiveRowSds.length > 0) {
    const sorted = [...positiveRowSds].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const fallbackSd =
      sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
    replicateSds = repRowSdSlots.map((sdVal) => (sdVal !== null ? sdVal : fallbackSd));
  }

  return {
    xs,
    ys,
    ...(isSummary ? { sd: sds, nReplicates: nReps } : replicateSds ? { sd: replicateSds } : {}),
  };
}

function buildNlregFitOptionsFromSpec(spec?: Partial<NonlinearRegressionSpec>): {
  constraints?: Record<string, { fixed?: number; min?: number; max?: number }>;
  initialValues?: Record<string, number>;
  weighting?: WeightingMode;
  robustLoss?: RobustLossMode;
  routQ?: number;
  confidenceLevel?: number;
} {
  if (!spec) return {};
  const constraints: Record<string, { fixed?: number; min?: number; max?: number }> = {};
  const initialValues: Record<string, number> = {};
  if (spec.constraints) {
    for (const [paramName, c] of Object.entries(spec.constraints)) {
      if (c.initialGuess !== undefined && Number.isFinite(c.initialGuess)) {
        initialValues[paramName] = c.initialGuess;
      }
      if (c.mode === 'fixed' && c.value !== undefined && Number.isFinite(c.value)) {
        constraints[paramName] = { fixed: c.value };
      } else if (c.mode === 'bounded' || c.mode === 'shared') {
        if (c.min !== undefined || c.max !== undefined) {
          constraints[paramName] = {
            ...(c.min !== undefined ? { min: c.min } : {}),
            ...(c.max !== undefined ? { max: c.max } : {}),
          };
        }
      }
    }
  }
  const alpha =
    typeof spec.alpha === 'number' && Number.isFinite(spec.alpha) ? spec.alpha : undefined;
  const routQ =
    typeof spec.routQPercent === 'number' && Number.isFinite(spec.routQPercent)
      ? spec.routQPercent / 100
      : undefined;
  const robustLoss = spec.robustLoss ?? (routQ !== undefined ? 'lorentzian' : undefined);
  return {
    ...(Object.keys(constraints).length > 0 ? { constraints } : {}),
    ...(Object.keys(initialValues).length > 0 ? { initialValues } : {}),
    ...(spec.weighting ? { weighting: spec.weighting } : {}),
    ...(robustLoss ? { robustLoss } : {}),
    ...(routQ !== undefined ? { routQ } : {}),
    ...(alpha !== undefined && alpha > 0 && alpha < 1 ? { confidenceLevel: 1 - alpha } : {}),
  };
}

function applyCellUpdate(
  table: DataTable,
  columnId: string,
  subcolumnIndex: number,
  rowIndex: number,
  value: number | string | null,
): void {
  if (
    !Number.isInteger(subcolumnIndex) ||
    subcolumnIndex < 0 ||
    subcolumnIndex > MAX_UPDATE_SUBCOLUMN_INDEX
  ) {
    throw new Error(
      `Invalid subcolumnIndex ${String(subcolumnIndex)}: must be an integer between 0 and ${MAX_UPDATE_SUBCOLUMN_INDEX}`,
    );
  }
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex > MAX_UPDATE_ROW_INDEX) {
    throw new Error(
      `Invalid rowIndex ${String(rowIndex)}: must be an integer between 0 and ${MAX_UPDATE_ROW_INDEX}`,
    );
  }
  const numVal: number | null = typeof value === 'number' && Number.isFinite(value) ? value : null;
  const censoredAnn =
    typeof value === 'string' && numVal === null ? parseCensoredCellText(value) : null;
  const syncNumericAnnotation = (ref: CellRef) => {
    if (censoredAnn) {
      table.cellAnnotations = upsertCellAnnotation(table.cellAnnotations, {
        cellRef: ref,
        ...censoredAnn,
      });
    } else if (table.cellAnnotations) {
      const nextAnns = removeCellAnnotation(table.cellAnnotations, ref);
      if (nextAnns) table.cellAnnotations = nextAnns;
      else delete table.cellAnnotations;
    }
  };
  switch (table.kind) {
    case 'xy': {
      if (columnId === '__x__') {
        while (table.xValues.length < rowIndex) table.xValues.push(null);
        table.xValues[rowIndex] = numVal;
        syncNumericAnnotation({ columnId: '__x__', subcolumnIndex: 0, rowIndex });
        return;
      }
      const ser = table.series.find((s) => s.id === columnId);
      if (!ser) throw new Error(`XY series "${columnId}" not found`);
      while (ser.subcolumns.length <= subcolumnIndex) ser.subcolumns.push([]);
      const subCol = ser.subcolumns[subcolumnIndex]!;
      while (subCol.length < rowIndex) subCol.push(null);
      subCol[rowIndex] = numVal;
      syncNumericAnnotation({ columnId, subcolumnIndex, rowIndex });
      table.subcolumnCount = Math.max(
        table.subcolumnCount,
        ...table.series.map((s) => s.subcolumns.length),
      );
      return;
    }
    case 'column': {
      const col = table.columns.find((c) => c.id === columnId);
      if (!col) throw new Error(`Column "${columnId}" not found`);
      while (col.values.length < rowIndex) col.values.push(null);
      col.values[rowIndex] = numVal;
      syncNumericAnnotation({ columnId, subcolumnIndex: 0, rowIndex });
      return;
    }
    case 'grouped': {
      const grp = table.groups.find((g) => g.id === columnId);
      if (!grp) throw new Error(`Group "${columnId}" not found`);
      while (grp.subcolumns.length <= subcolumnIndex) grp.subcolumns.push([]);
      const subCol = grp.subcolumns[subcolumnIndex]!;
      while (subCol.length < rowIndex) subCol.push(null);
      subCol[rowIndex] = numVal;
      syncNumericAnnotation({ columnId, subcolumnIndex, rowIndex });
      table.subcolumnCount = Math.max(
        table.subcolumnCount,
        ...table.groups.map((g) => g.subcolumns.length),
      );
      return;
    }
    case 'nested': {
      const grp = table.groups.find((g) => g.id === columnId);
      if (!grp || !grp.replicates[subcolumnIndex]) {
        throw new Error(`Nested replicate (${columnId}, ${subcolumnIndex}) not found`);
      }
      const vals = grp.replicates[subcolumnIndex]!.values;
      while (vals.length < rowIndex) vals.push(null);
      vals[rowIndex] = numVal;
      syncNumericAnnotation({ columnId, subcolumnIndex, rowIndex });
      return;
    }
    case 'contingency': {
      const col = table.columns.find((c) => c.id === columnId);
      if (!col) throw new Error(`Contingency column "${columnId}" not found`);
      while (col.counts.length < rowIndex) col.counts.push(null);
      col.counts[rowIndex] = numVal;
      syncNumericAnnotation({ columnId, subcolumnIndex: 0, rowIndex });
      return;
    }
    case 'survival': {
      const arm = table.arms.find((a) => a.id === columnId);
      if (!arm) throw new Error(`Survival arm "${columnId}" not found`);
      if (subcolumnIndex === 1) {
        while (arm.status.length < rowIndex) arm.status.push(null);
        arm.status[rowIndex] = numVal === 0 || numVal === 1 ? numVal : null;
        syncNumericAnnotation({ columnId, subcolumnIndex: 1, rowIndex });
      } else {
        while (arm.times.length < rowIndex) arm.times.push(null);
        arm.times[rowIndex] = numVal;
        syncNumericAnnotation({ columnId, subcolumnIndex: 0, rowIndex });
      }
      return;
    }
    case 'parts_of_whole': {
      if (columnId === 'values' || columnId === 'slices') {
        const slice = table.slices[rowIndex];
        if (!slice) {
          throw new Error(`Slice at rowIndex ${rowIndex} not found in table "${table.id}"`);
        }
        slice.value = numVal;
        syncNumericAnnotation({ columnId: 'values', subcolumnIndex: 0, rowIndex });
        return;
      }
      const sliceIdx = table.slices.findIndex((s) => s.id === columnId);
      if (sliceIdx < 0) throw new Error(`Slice "${columnId}" not found`);
      table.slices[sliceIdx]!.value = numVal;
      syncNumericAnnotation({ columnId: 'values', subcolumnIndex: 0, rowIndex: sliceIdx });
      return;
    }
    case 'multiple_variables': {
      const col = table.columns.find((c) => c.id === columnId);
      if (!col) throw new Error(`Column "${columnId}" not found`);
      while (col.values.length < rowIndex) col.values.push(null);
      if (col.kind === 'numeric') {
        col.values[rowIndex] = numVal;
        syncNumericAnnotation({ columnId, subcolumnIndex: 0, rowIndex });
      } else {
        col.values[rowIndex] = value;
      }
      return;
    }
  }
}

function parseStrictUnitInterval(raw: unknown, fieldName: string, toolName: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw >= 1) {
    throw new Error(
      `Invalid ${fieldName} "${String(raw)}" for ${toolName}: expected finite number strictly between 0 and 1`,
    );
  }
  return raw;
}

function parseOptionalAlpha(
  args: Record<string, unknown>,
  toolName: string,
): number | undefined {
  let alpha: number | undefined;
  if (args.alpha !== undefined) {
    alpha = parseStrictUnitInterval(args.alpha, 'alpha', toolName);
  }
  if (args.confidenceLevel !== undefined) {
    const conf = parseStrictUnitInterval(args.confidenceLevel, 'confidenceLevel', toolName);
    if (alpha === undefined) {
      alpha = Number((1 - conf).toPrecision(12));
    }
  }
  return alpha;
}

function validateAnalysisSpec(candidate: unknown, toolName: string): AnalysisSpec {
  const parsed = AnalysisSpecSchema.safeParse(candidate);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((iss) => `${iss.path.join('.') || '(root)'}: ${iss.message}`)
      .join('; ');
    throw new Error(`Invalid parameters for ${toolName}: ${detail}`);
  }
  return parsed.data;
}

function normalizeAndValidateTransformSteps(rawSteps: unknown): TransformStep[] {
  if (!Array.isArray(rawSteps)) {
    throw new Error('apply_transform requires "steps" to be an array of TransformStep objects');
  }
  const validated: TransformStep[] = [];
  for (let idx = 0; idx < rawSteps.length; idx++) {
    const raw = rawSteps[idx];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`Invalid transform step at index ${idx}: expected an object`);
    }
    const rec = { ...(raw as Record<string, unknown>) };
    if (typeof rec.id !== 'string' || rec.id.trim().length === 0) {
      rec.id = `step-${idx + 1}`;
    }
    if (rec.kind === 'normalize_0_100') {
      if (rec.mode !== undefined) {
        if (rec.mode === 'min_max') {
          if (rec.zeroDef === undefined) rec.zeroDef = 'smallest_in_series';
          if (rec.hundredDef === undefined) rec.hundredDef = 'largest_in_series';
        } else if (rec.mode === 'global_min_max') {
          if (rec.zeroDef === undefined) rec.zeroDef = 'smallest_in_table';
          if (rec.hundredDef === undefined) rec.hundredDef = 'largest_in_table';
        } else {
          throw new Error(
            `Invalid normalize_0_100 mode "${String(rec.mode)}": expected "min_max" or "global_min_max"`,
          );
        }
        delete rec.mode;
      }
      if (rec.zeroDef === undefined) rec.zeroDef = 'smallest_in_series';
      if (rec.hundredDef === undefined) rec.hundredDef = 'largest_in_series';
    } else if ((rec.kind === 'log10' || rec.kind === 'ln') && rec.target === undefined) {
      rec.target = 'y';
    } else if (rec.kind === 'baseline_subtract') {
      if (rec.mode === undefined) rec.mode = 'subtract';
      if (rec.baselineSource === undefined) rec.baselineSource = 'first_row';
    } else if (rec.kind === 'fold_change' && rec.controlSource === undefined) {
      rec.controlSource = 'first_column';
    }
    const parsed = TransformStepSchema.safeParse(rec);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .slice(0, 5)
        .map((iss) => `${iss.path.join('.') || '(root)'}: ${iss.message}`)
        .join('; ');
      throw new Error(`Invalid transform step at index ${idx}: ${detail}`);
    }
    validated.push(parsed.data);
  }
  return validated;
}

function isCellRefInBounds(table: DataTable, ref: CellRef): boolean {
  if (
    !Number.isInteger(ref.subcolumnIndex) ||
    ref.subcolumnIndex < 0 ||
    !Number.isInteger(ref.rowIndex) ||
    ref.rowIndex < 0
  ) {
    return false;
  }
  switch (table.kind) {
    case 'column': {
      const col = table.columns.find((c) => c.id === ref.columnId);
      return Boolean(col && ref.subcolumnIndex === 0 && ref.rowIndex < col.values.length);
    }
    case 'multiple_variables': {
      const col = table.columns.find((c) => c.id === ref.columnId);
      return Boolean(col && ref.subcolumnIndex === 0 && ref.rowIndex < col.values.length);
    }
    case 'xy': {
      if (ref.columnId === '__x__') {
        return ref.subcolumnIndex === 0 && ref.rowIndex < table.xValues.length;
      }
      const ser = table.series.find((s) => s.id === ref.columnId);
      const sub = ser?.subcolumns[ref.subcolumnIndex];
      return Boolean(sub && ref.rowIndex < sub.length);
    }
    case 'grouped': {
      const grp = table.groups.find((g) => g.id === ref.columnId);
      const sub = grp?.subcolumns[ref.subcolumnIndex];
      return Boolean(sub && ref.rowIndex < sub.length);
    }
    case 'nested': {
      const grp = table.groups.find((g) => g.id === ref.columnId);
      if (grp) {
        const rep = grp.replicates[ref.subcolumnIndex];
        return Boolean(rep && ref.rowIndex < rep.values.length);
      }
      for (const g of table.groups) {
        const rep = g.replicates.find((r) => r.id === ref.columnId);
        if (rep) {
          return ref.subcolumnIndex === 0 && ref.rowIndex < rep.values.length;
        }
      }
      return false;
    }
    case 'contingency': {
      const col = table.columns.find((c) => c.id === ref.columnId);
      return Boolean(col && ref.subcolumnIndex === 0 && ref.rowIndex < col.counts.length);
    }
    case 'survival': {
      const arm = table.arms.find((a) => a.id === ref.columnId);
      if (!arm) return false;
      if (ref.subcolumnIndex === 0) return ref.rowIndex < arm.times.length;
      if (ref.subcolumnIndex === 1) return ref.rowIndex < arm.status.length;
      return false;
    }
    case 'parts_of_whole': {
      if (ref.subcolumnIndex !== 0) return false;
      if (ref.columnId === 'values' || ref.columnId === 'slices') {
        return ref.rowIndex < table.slices.length;
      }
      const idx = table.slices.findIndex((s) => s.id === ref.columnId);
      return idx >= 0 && (ref.rowIndex === 0 || ref.rowIndex === idx);
    }
  }
}

function allocateUniqueId(baseId: string, used: Set<string>): string {
  if (!used.has(baseId)) {
    used.add(baseId);
    return baseId;
  }
  const match = /^(.*)-(\d+)$/.exec(baseId);
  if (match) {
    const prefix = match[1]!;
    let n = Number(match[2]!) + 1;
    while (used.has(`${prefix}-${n}`)) n++;
    const next = `${prefix}-${n}`;
    used.add(next);
    return next;
  }
  let n = 2;
  while (used.has(`${baseId}-${n}`)) n++;
  const next = `${baseId}-${n}`;
  used.add(next);
  return next;
}

function deduplicateImportedWorkspaceIds(
  existing: SigCurveWorkspace,
  imported: SigCurveWorkspace,
  instrument?: LoadedInstrumentMetadata,
): { workspace: SigCurveWorkspace; instrument?: LoadedInstrumentMetadata } {
  const cloned = deepCloneJson(imported);
  const usedSourceIds = new Set<string>([
    ...existing.tables.map((t) => t.id),
    ...existing.transforms.map((tr) => tr.id),
  ]);
  const usedAnalysisIds = new Set<string>(existing.analyses.map((a) => a.id));
  const usedPlotIds = new Set<string>(existing.plots.map((p) => p.id));
  const usedLayoutIds = new Set<string>(existing.layouts.map((l) => l.id));

  const sourceIdMap = new Map<string, string>();
  const analysisIdMap = new Map<string, string>();
  const plotIdMap = new Map<string, string>();
  const layoutIdMap = new Map<string, string>();

  const tables: DataTable[] = cloned.tables.map((tbl) => {
    const nextId = allocateUniqueId(tbl.id, usedSourceIds);
    sourceIdMap.set(tbl.id, nextId);
    return { ...tbl, id: nextId };
  });

  const transforms: TransformNode[] = cloned.transforms.map((tr) => {
    const nextId = allocateUniqueId(tr.id, usedSourceIds);
    sourceIdMap.set(tr.id, nextId);
    return { ...tr, id: nextId };
  });
  for (const tr of transforms) {
    tr.sourceId = sourceIdMap.get(tr.sourceId) ?? tr.sourceId;
  }

  const analyses: AnalysisNode[] = cloned.analyses.map((an) => {
    const nextId = allocateUniqueId(an.id, usedAnalysisIds);
    analysisIdMap.set(an.id, nextId);
    return {
      ...an,
      id: nextId,
      sourceId: sourceIdMap.get(an.sourceId) ?? an.sourceId,
    };
  });

  const plots: PlotSpec[] = cloned.plots.map((pl) => {
    const nextId = allocateUniqueId(pl.id, usedPlotIds);
    plotIdMap.set(pl.id, nextId);
    return {
      ...pl,
      id: nextId,
      sourceId: sourceIdMap.get(pl.sourceId) ?? pl.sourceId,
      analysisIds: pl.analysisIds.map((aid) => analysisIdMap.get(aid) ?? aid),
      brackets: pl.brackets.map((b) => ({
        ...b,
        ...(b.sourceAnalysisId
          ? { sourceAnalysisId: analysisIdMap.get(b.sourceAnalysisId) ?? b.sourceAnalysisId }
          : {}),
      })),
      annotations: pl.annotations.map((ann) => ({
        ...ann,
        ...(ann.sourceAnalysisId
          ? { sourceAnalysisId: analysisIdMap.get(ann.sourceAnalysisId) ?? ann.sourceAnalysisId }
          : {}),
      })),
    };
  });

  const layouts: LayoutSpec[] = cloned.layouts.map((ly) => {
    const nextId = allocateUniqueId(ly.id, usedLayoutIds);
    layoutIdMap.set(ly.id, nextId);
    return {
      ...ly,
      id: nextId,
      panels: ly.panels.map((panel) => ({
        ...panel,
        plotId: plotIdMap.get(panel.plotId) ?? panel.plotId,
      })),
    };
  });

  const remappedInstrument: LoadedInstrumentMetadata | undefined = instrument
    ? {
        ...instrument,
        primaryTableId: sourceIdMap.get(instrument.primaryTableId) ?? instrument.primaryTableId,
        primaryPlotId: plotIdMap.get(instrument.primaryPlotId) ?? instrument.primaryPlotId,
        ...(instrument.primaryLayoutId
          ? {
              primaryLayoutId:
                layoutIdMap.get(instrument.primaryLayoutId) ?? instrument.primaryLayoutId,
            }
          : {}),
      }
    : undefined;

  return {
    workspace: {
      ...cloned,
      tables,
      transforms,
      analyses,
      plots,
      layouts,
    },
    ...(remappedInstrument ? { instrument: remappedInstrument } : {}),
  };
}

function validateAiPatchTargets(
  workspace: SigCurveWorkspace,
  patch: ReturnType<typeof parseAiPatchResponse>,
): void {
  const tableIds = new Set(workspace.tables.map((t) => t.id));
  const transformIds = new Set(workspace.transforms.map((tr) => tr.id));
  const plotIds = new Set(workspace.plots.map((p) => p.id));

  for (const action of patch.actions) {
    if ('tableId' in action && typeof action.tableId === 'string' && action.tableId.length > 0) {
      if (action.op === 'run_fit') {
        if (!tableIds.has(action.tableId)) {
          throw new Error(`Table "${action.tableId}" not found in workspace`);
        }
      } else if (!tableIds.has(action.tableId) && !transformIds.has(action.tableId)) {
        throw new Error(`Table or transform "${action.tableId}" not found in workspace`);
      }
    }
    if (
      'plotId' in action &&
      typeof action.plotId === 'string' &&
      action.plotId.length > 0 &&
      action.plotId !== 'all'
    ) {
      if (!plotIds.has(action.plotId)) {
        throw new Error(`Plot "${action.plotId}" not found in workspace`);
      }
    }
  }
}

function normalizeAiPatchRunFitIds(
  workspace: SigCurveWorkspace,
  preExistingAnalysisIds: ReadonlySet<string>,
): SigCurveWorkspace {
  const usedIds = new Set<string>(preExistingAnalysisIds);
  const renamedBySourceAndOld = new Map<string, string>();
  let changed = false;

  const analyses = workspace.analyses.map((an) => {
    if (preExistingAnalysisIds.has(an.id)) {
      return an;
    }
    const isUnscopedAiFit =
      an.spec.kind === 'nonlinear_regression' &&
      an.id === `an-ai-fit-${an.spec.equationId}`;
    if (!isUnscopedAiFit && !usedIds.has(an.id)) {
      usedIds.add(an.id);
      return an;
    }
    const desiredBase =
      an.spec.kind === 'nonlinear_regression'
        ? `an-ai-fit-${an.sourceId}-${an.spec.equationId}`
        : `${an.id}-${an.sourceId}`;
    const nextId = allocateUniqueId(desiredBase, usedIds);
    renamedBySourceAndOld.set(`${an.sourceId}::${an.id}`, nextId);
    changed = true;
    return { ...an, id: nextId };
  });

  if (!changed) return workspace;

  const plots = workspace.plots.map((p) => ({
    ...p,
    analysisIds: p.analysisIds.map(
      (aid) => renamedBySourceAndOld.get(`${p.sourceId}::${aid}`) ?? aid,
    ),
  }));

  return {
    ...workspace,
    analyses,
    plots,
  };
}

/**
 * Start line-delimited JSON-RPC 2.0 MCP server on stdin/stdout.
 */
export function startStdioMcpServer(
  options: McpServerOptions & {
    input?: NodeJS.ReadableStream;
    output?: NodeJS.WritableStream;
    onClose?: () => void | Promise<void>;
  } = {},
): SigCurveMcpEngine {
  const engine = new SigCurveMcpEngine(options);
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
  });

  let queue = Promise.resolve();

  rl.on('line', (line) => {
    queue = queue.then(async () => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let req: unknown;
      try {
        req = JSON.parse(trimmed);
      } catch {
        const errResp: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON' },
        };
        output.write(JSON.stringify(errResp) + '\n');
        return;
      }
      const resp = await engine.handleRequestAsync(req);
      if (resp) {
        output.write(JSON.stringify(resp) + '\n');
      }
    });
  });

  rl.on('close', () => {
    void queue.finally(async () => {
      engine.disconnectClient();
      await options.onClose?.();
    });
  });

  return engine;
}

export { listEquations };
export type { NonlinearRegressionResult };
