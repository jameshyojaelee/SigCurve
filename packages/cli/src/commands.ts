import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyAllSafeIntegrityFixes,
  auditStudyIntegrity,
  autoAnalyzeTable,
  compareModels,
  countActiveExclusions,
  createEmptyWorkspace,
  evaluateAnalysisNode,
  evaluateWorkspace,
  fitNonlinear,
  formatSelfTestCertificateJson,
  formatSelfTestCertificateMarkdown,
  generateWorkspaceMethodsSection,
  runScientificSelfTest,
  type AnalysisNode,
  type AnalysisSpec,
  type AutoAnalyzeOptions,
  type ConfidenceIntervalMethod,
  type EquationId,
  type JournalPresetId,
  type NonlinearRegressionSpec,
  type PostHocMethod,
  type RobustLossMode,
  type SigCurveWorkspace,
  type TableKind,
  type WeightingMode,
} from '@sigcurve/stat-core';
import {
  autoDetectTidyMapping,
  buildAiSubscriptionContextPack,
  buildNotionDatabaseRowPayload,
  diffWorkspaces,
  ejectToPythonScript,
  ejectToRScript,
  ELN_FORMAT_CATALOG,
  exportElnPackage,
  exportNotionMarkdown,
  exportReproducibleCodeBundle,
  exportSceneToEps,
  exportSceneToPdf,
  exportSceneToPng,
  exportSceneToSvg,
  exportSceneToTiff,
  formatWorkspaceDiffMarkdown,
  getFixtureWorkspace,
  importFromNotionTable,
  pivotTidyCsvToPrismTable,
  publishNotionDatabaseRow,
  publishWorkspaceToNotion,
  type ElnExportOptions,
  type ElnFormat,
  type InstrumentId,
  type NotionPlotAttachment,
  type TidyColumnMapping,
  type TidyTargetKind,
} from '@sigcurve/stat-data';
import {
  buildSceneForWorkspace,
  loadWorkspaceFromPath,
  pushWsBridgeEvent,
  resolveWsBridgeEndpoint,
  runMcpCli,
  saveWorkspaceToPath,
  SIGCURVE_TOOL_DEFINITIONS,
  writeFileAtomicSafe,
  type LoadedInstrumentMetadata,
} from '@sigcurve/mcp-server';
import {
  ALL_AGENT_TARGETS,
  installAgentConfigs,
  runGitInit,
  type AgentTarget,
} from './agent-configs.js';

export const CLI_VERSION = '0.2.0';
export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;
export const EXIT_VERIFY_FAIL = 3;

export class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = EXIT_ERROR) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  notionFetch?: typeof fetch;
}

const DEFAULT_IO: CliIo = {
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
};

const VALUE_FLAGS = new Set([
  'test',
  'posthoc',
  'alpha',
  'table',
  'table-kind',
  'model',
  'ci',
  'rout',
  'weighting',
  'robust',
  'null',
  'alt',
  'method',
  'plot',
  'layout',
  'journal',
  'format',
  'dpi',
  'out',
  'lang',
  'analysis',
  'fixture',
  'target',
  'config-dir',
  'parent-page',
  'database',
  'append-page',
  'embed-url',
  'title',
  'title-property',
  'notes',
  'author',
  'engine',
  'intent',
  'min-score',
  'ws-port',
  'ws-url',
  'port',
  'token',
  'workspace-root',
  'value-col',
  'group-col',
  'x-col',
  'batch-col',
  'goal',
  'assistant',
  'instrument',
]);

export interface ParsedCliArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
  json: boolean;
  sync: boolean;
  quiet: boolean;
  wsHost: string;
  wsPort: number;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (arg === '-v') {
      flags.version = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      if (eq > 0) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
      } else if (VALUE_FLAGS.has(body)) {
        if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
          throw new CliError(`Missing value for --${body}`, EXIT_USAGE);
        }
        flags[body] = argv[++i];
      } else {
        flags[body] = true;
      }
      continue;
    }
    positionals.push(arg);
  }

  const command = positionals.shift() ?? (flags.version ? 'version' : 'help');
  const wsPortRaw = typeof flags['ws-port'] === 'string' ? Number(flags['ws-port']) : undefined;
  const wsUrl = typeof flags['ws-url'] === 'string' ? flags['ws-url'] : undefined;
  const endpoint = resolveWsBridgeEndpoint({
    port: wsPortRaw !== undefined && Number.isInteger(wsPortRaw) ? wsPortRaw : undefined,
    wsUrl,
  });

  return {
    command,
    positionals,
    flags,
    json: Boolean(flags.json),
    sync: Boolean(flags.sync),
    quiet: Boolean(flags.quiet),
    wsHost: endpoint.host,
    wsPort: endpoint.port,
  };
}

function flagStr(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' ? v : undefined;
}

function flagNum(flags: Record<string, string | boolean>, key: string): number | undefined {
  const s = flagStr(flags, key);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) {
    throw new CliError(`Invalid numeric value for --${key}: "${s}"`, EXIT_USAGE);
  }
  return n;
}

function loadInputWorkspace(
  parsed: ParsedCliArgs,
  positionalIndex = 0,
): {
  workspace: SigCurveWorkspace;
  sourceLabel: string;
  detectedFormat: string;
  warnings: string[];
  instrument?: LoadedInstrumentMetadata;
} {
  const fixtureId = flagStr(parsed.flags, 'fixture');
  if (fixtureId) {
    const ws = getFixtureWorkspace(fixtureId);
    if (!ws) throw new CliError(`Unknown fixture "${fixtureId}"`, EXIT_USAGE);
    return { workspace: ws, sourceLabel: `fixture:${fixtureId}`, detectedFormat: 'fixture', warnings: [] };
  }
  const filePath = parsed.positionals[positionalIndex];
  if (!filePath) {
    throw new CliError(`Missing input file path for "${parsed.command}"`, EXIT_USAGE);
  }
  if (!fs.existsSync(filePath)) {
    throw new CliError(`Input file not found: "${filePath}"`, EXIT_ERROR);
  }
  const loaded = loadWorkspaceFromPath(filePath, {
    tableKind: flagStr(parsed.flags, 'table-kind') as TableKind | undefined,
    adapterId: flagStr(parsed.flags, 'instrument') as InstrumentId | undefined,
  });
  return {
    workspace: loaded.workspace,
    sourceLabel: path.resolve(filePath),
    detectedFormat: loaded.detectedFormat,
    warnings: loaded.warnings,
    instrument: loaded.instrument,
  };
}

function buildAnalysisSpecFromFlag(
  testName: string,
  table: SigCurveWorkspace['tables'][number],
  flags: Record<string, string | boolean>,
): AnalysisSpec {
  const alpha = flagNum(flags, 'alpha') ?? 0.05;
  const postHocMethod = flagStr(flags, 'posthoc') as PostHocMethod | undefined;
  const postHoc = postHocMethod ? { method: postHocMethod, alpha } : undefined;
  const norm = testName.trim().toLowerCase().replace(/-/g, '_');

  switch (norm) {
    case 'descriptive':
      return { kind: 'descriptive', alpha };
    case 'assumptions':
    case 'normality':
      return { kind: 'assumptions', alpha };
    case 'rout':
    case 'outliers':
      return { kind: 'outliers', method: 'rout', qPercent: flagNum(flags, 'rout') ?? 1.0, alpha };
    case 'grubbs':
      return { kind: 'outliers', method: 'grubbs', alpha };
    case 'one_sample_t':
      return { kind: 'one_sample_test', method: 'one_sample_t', hypotheticalMean: 0, alpha };
    case 'student_t':
    case 't_test':
    case 'ttest':
      return { kind: 'two_sample_test', method: 'student_t', alpha };
    case 'welch_t':
    case 'welch':
      return { kind: 'two_sample_test', method: 'welch_t', alpha };
    case 'paired_t':
      return { kind: 'two_sample_test', method: 'paired_t', alpha };
    case 'ratio_paired_t':
      return { kind: 'two_sample_test', method: 'ratio_paired_t', alpha };
    case 'mann_whitney':
      return { kind: 'two_sample_test', method: 'mann_whitney', alpha };
    case 'wilcoxon':
    case 'wilcoxon_signed_rank':
      return { kind: 'two_sample_test', method: 'wilcoxon_signed_rank', alpha };
    case 'one_way_anova':
    case 'anova':
      return { kind: 'one_way_anova', method: 'ordinary', alpha, ...(postHoc ? { postHoc } : {}) };
    case 'welch_anova':
      return { kind: 'one_way_anova', method: 'welch', alpha, ...(postHoc ? { postHoc } : {}) };
    case 'kruskal':
    case 'kruskal_wallis':
      return { kind: 'one_way_anova', method: 'kruskal_wallis', alpha, ...(postHoc ? { postHoc } : {}) };
    case 'friedman':
      return { kind: 'one_way_anova', method: 'friedman', alpha, ...(postHoc ? { postHoc } : {}) };
    case 'two_way_anova':
      return { kind: 'two_way_anova', method: 'ordinary_type3', alpha, ...(postHoc ? { postHoc } : {}) };
    case 'reml':
    case 'reml_mixed':
      return { kind: 'reml_mixed', design: 'two_way_rm_row', alpha, ...(postHoc ? { postHoc } : {}) };
    case 'nested_t':
      return { kind: 'nested_model', method: 'nested_t', alpha };
    case 'nested_anova':
    case 'nested_one_way_anova':
      return { kind: 'nested_model', method: 'nested_one_way_anova', alpha, ...(postHoc ? { postHoc } : {}) };
    case 'fisher':
    case 'fisher_exact':
    case 'contingency':
      return { kind: 'contingency', method: 'fisher_exact', ciMethod: 'baptista_pike', alpha };
    case 'chi_square':
      return { kind: 'contingency', method: 'chi_square', alpha };
    case 'survival':
    case 'km':
    case 'kaplan_meier':
    case 'log_rank':
      return { kind: 'survival', comparisonTest: 'log_rank', ciType: 'log_log', alpha };
    case 'roc':
      return { kind: 'roc', seMethod: 'delong', alpha };
    case 'correlation':
    case 'pearson':
      return { kind: 'correlation', method: 'pearson', fdrAdjust: true, alpha };
    case 'spearman':
      return { kind: 'correlation', method: 'spearman', fdrAdjust: true, alpha };
    case 'kendall':
      return { kind: 'correlation', method: 'kendall', fdrAdjust: true, alpha };
    case 'pca':
      return { kind: 'pca', standardize: true };
    default:
      if (table.kind === 'survival') return { kind: 'survival', comparisonTest: 'log_rank', alpha };
      if (table.kind === 'nested') return { kind: 'nested_model', method: 'nested_one_way_anova', alpha };
      if (table.kind === 'grouped') return { kind: 'two_way_anova', method: 'ordinary_type3', alpha };
      throw new CliError(`Unsupported --test specification "${testName}"`, EXIT_USAGE);
  }
}

function renderFigureBytes(
  workspace: SigCurveWorkspace,
  options: {
    plotId?: string;
    layoutId?: string;
    journalPreset?: JournalPresetId;
    format: 'svg' | 'pdf' | 'eps' | 'png' | 'tiff';
    dpi: number;
  },
): { bytes: Uint8Array | string; widthMm: number; heightMm: number; targetId: string } {
  const { scene, targetId } = buildSceneForWorkspace(workspace, {
    plotId: options.plotId,
    layoutId: options.layoutId,
    journalPreset: options.journalPreset,
  });

  let bytes: Uint8Array | string;
  switch (options.format) {
    case 'svg':
      bytes = exportSceneToSvg(scene);
      break;
    case 'pdf':
      bytes = exportSceneToPdf(scene);
      break;
    case 'eps':
      bytes = exportSceneToEps(scene);
      break;
    case 'png':
      bytes = exportSceneToPng(scene, { dpi: options.dpi });
      break;
    case 'tiff':
      bytes = exportSceneToTiff(scene, { dpi: options.dpi });
      break;
  }

  return { bytes, widthMm: scene.widthMm, heightMm: scene.heightMm, targetId };
}

function printHelp(io: CliIo): void {
  io.stdout(
    [
      `SigCurve CLI v${CLI_VERSION} — Local-first biostatistics, nonlinear regression & publication graphing`,
      '',
      'Usage: sigcurve <command> [args] [flags]',
      '',
      'Commands:',
      '  inspect <file>                         Inspect .sigcurve.json, Prism .pzfx/.prism tables, .xlsx, CSV/TSV, or lab instrument files',
      '  auto <file> [--apply] [--out <ws>]     Auto-detect lab instrument or run assumption-aware analysis + publication plot',
      '  audit <file> [--min-score 80]          Reviewer #2 integrity CI gate (exit 0 pass / 3 critical or < threshold)',
      '  analyze <file> --test <spec>           Run statistical tests, REML mixed models, survival, ROC, PCA + methods',
      '  fit <file> --model <eq>                Fit nonlinear regression (4PL/5PL/kinetics/global + profile CIs)',
      '  compare <file> --null <e1> --alt <e2>  Compare nonlinear models via extra-SS F-test and AICc',
      '  plot <file> --out <fig.svg|pdf|...>    Render publication SVG, PDF 1.4, EPS, or 300/600 DPI PNG/TIFF',
      '  batch <template.sigcurve.json> <in...> Apply template analyses & plots across multiple input files',
      '  convert <in> <out>                     Convert lab instrument exports, .sigcurve.json, Prism .pzfx/.prism tables, .xlsx, .csv',
      '  eject <file> --lang r|python           Export standalone reproducible R or Python script',
      '  bundle <file> --out <repro.zip>        Export reproducible .zip (data.csv, R, Python, SVG, methods, batch, README)',
      '  pivot <tidy.csv> [--target <kind>]     Auto-pivot tidy R/pandas CSV to Prism xy|column|grouped|nested workspace',
      '  ai-context <file> [--out <prompt.md>]  Build zero-API-key context pack for Claude.ai / ChatGPT / Gemini web',
      '  verify                                 Run NIST StRD + R/SciPy self-test battery (exit 0 pass / 3 fail)',
      '  diff <a.sigcurve.json> <b.sigcurve.json> Semantic workspace diff (cells, exclusions, parameter/p deltas)',
      '  git-init [dir]                         Configure Git semantic diff driver for .sigcurve.json/.pzfx/.prism',
      '  eln export <file> --format <fmt>       Export to notion|obsidian|benchling|elabftw|ro-crate|quarto|jupyter|latex',
      '  notion export|publish|publish-db|import Notion Markdown, Page/Database Row publish ($NOTION_TOKEN), or table import',
      '  mcp [--stdio | --http --port 47842]    Launch SigCurve MCP server (37 tools, 10 resources, 7 prompts)',
      '  install-agent <target|all>             Configure 11 AI clients atomically with timestamped .bak backups',
      '  schema [tool]                          Print JSON Schema & MCP annotations for CLI/MCP tools',
      '',
      'Global flags: --json  --sync  --ws-port <port>  --ws-url <url>  --quiet',
      '',
    ].join('\n'),
  );
}

export async function runCli(argv: readonly string[], io: CliIo = DEFAULT_IO): Promise<number> {
  // Pass `mcp` subcommand directly without mangling MCP flags
  if (argv[0] === 'mcp') {
    await runMcpCli([...argv.slice(1)]);
    return EXIT_OK;
  }

  const parsed = parseCliArgs(argv);
  const emit = (payload: unknown, humanText?: string) => {
    if (parsed.json) {
      io.stdout(JSON.stringify(payload, null, 2) + '\n');
    } else if (!parsed.quiet && humanText !== undefined) {
      io.stdout(humanText.endsWith('\n') ? humanText : `${humanText}\n`);
    }
  };

  if (parsed.command === 'help' || parsed.flags.help) {
    printHelp(io);
    return EXIT_OK;
  }

  if (parsed.command === 'version' || parsed.flags.version) {
    emit({ name: 'sigcurve', version: CLI_VERSION }, `sigcurve v${CLI_VERSION}`);
    return EXIT_OK;
  }

  switch (parsed.command) {
    case 'inspect': {
      const { workspace, sourceLabel, detectedFormat, warnings, instrument } = loadInputWorkspace(parsed);
      const evalRes = evaluateWorkspace(workspace);
      const out = {
        source: sourceLabel,
        detectedFormat,
        ...(instrument ? { instrument } : {}),
        schemaVersion: workspace.schemaVersion,
        id: workspace.id,
        name: workspace.name,
        tables: workspace.tables.map((t) => ({
          id: t.id,
          name: t.name,
          kind: t.kind,
          activeExclusions: countActiveExclusions(t),
        })),
        transforms: workspace.transforms.length,
        analyses: workspace.analyses.map((a) => ({ id: a.id, name: a.name, kind: a.spec.kind })),
        plots: workspace.plots.map((p) => ({
          id: p.id,
          name: p.name,
          kind: p.kind,
          representation: p.representation,
          widthMm: p.widthMm,
          heightMm: p.heightMm,
        })),
        layouts: workspace.layouts.length,
        diagnostics: evalRes.snapshot.diagnostics,
        warnings,
      };
      emit(
        out,
        `SigCurve Inspect (${detectedFormat}): ${workspace.name}\n` +
          (instrument
            ? `  Instrument: ${instrument.displayName} · ${instrument.recipeLabel}${
                instrument.autoExcludedCount > 0
                  ? ` (${instrument.autoExcludedCount} QC flag(s) auto-excluded)`
                  : ''
              }\n`
            : '') +
          `  Tables (${workspace.tables.length}): ${workspace.tables.map((t) => `${t.name} [${t.kind}]`).join(', ')}\n` +
          `  Analyses: ${workspace.analyses.length} | Plots: ${workspace.plots.length} | Layouts: ${workspace.layouts.length} | Diagnostics: ${evalRes.snapshot.diagnostics.length}`,
      );
      return EXIT_OK;
    }

    case 'auto': {
      const { workspace, sourceLabel, detectedFormat, instrument } = loadInputWorkspace(parsed);
      const tableId = flagStr(parsed.flags, 'table') ?? instrument?.primaryTableId ?? workspace.tables[0]?.id;
      if (!tableId) {
        throw new CliError('Workspace contains no tables to auto-analyze', EXIT_ERROR);
      }

      const autoOpts: AutoAnalyzeOptions = {
        ...(flagNum(parsed.flags, 'alpha') !== undefined ? { alpha: flagNum(parsed.flags, 'alpha') } : {}),
        ...(parsed.flags.nonparametric ? { preferNonparametric: true } : {}),
        ...(flagStr(parsed.flags, 'intent')
          ? { intent: flagStr(parsed.flags, 'intent') as AutoAnalyzeOptions['intent'] }
          : {}),
        ...(flagNum(parsed.flags, 'rout') !== undefined
          ? { routQPercent: flagNum(parsed.flags, 'rout') }
          : {}),
        ...(flagStr(parsed.flags, 'journal')
          ? { journalPreset: flagStr(parsed.flags, 'journal') as JournalPresetId }
          : {}),
      };

      const analysis = autoAnalyzeTable(workspace, tableId, autoOpts);
      const outPath = flagStr(parsed.flags, 'out');
      const shouldApply = Boolean(parsed.flags.apply) || Boolean(outPath) || parsed.sync;
      let updatedWorkspace = workspace;

      if (shouldApply) {
        updatedWorkspace = analysis.applyToWorkspace(workspace);
        const evalRes = evaluateWorkspace(updatedWorkspace);
        updatedWorkspace = { ...updatedWorkspace, computedSnapshot: evalRes.snapshot };
      }

      let resolvedOutPath: string | undefined;
      if (outPath) {
        resolvedOutPath = path.resolve(outPath);
        saveWorkspaceToPath(updatedWorkspace, resolvedOutPath);
      }

      if (parsed.sync) {
        const timestamp = new Date().toISOString();
        const summary = `CLI auto-analyzed "${tableId}" -> ${analysis.analysisName}: ${analysis.headlineSummary}`;
        await pushWsBridgeEvent(
          {
            type: 'workspace:update',
            timestamp,
            payload: {
              agentAction: 'auto_analyze_study',
              summary,
              tableId: analysis.tableId,
              analysisId: analysis.analysisNode.id,
              plotId: instrument?.primaryPlotId ?? analysis.optimalPlotSpec.id,
              workspace: updatedWorkspace,
            },
          },
          { host: parsed.wsHost, port: parsed.wsPort },
        );
        await pushWsBridgeEvent(
          {
            type: 'agent_activity',
            timestamp,
            payload: {
              tool: 'auto_analyze_study',
              summary,
              timestamp,
              tableId: analysis.tableId,
              plotId: instrument?.primaryPlotId ?? analysis.optimalPlotSpec.id,
            },
          },
          { host: parsed.wsHost, port: parsed.wsPort },
        );
      }

      const { applyToWorkspace: _applyFn, ...serializable } = analysis;
      const out = {
        ok: true,
        source: sourceLabel,
        detectedFormat,
        ...(instrument ? { instrument } : {}),
        applied: shouldApply,
        plotsCount: updatedWorkspace.plots.length,
        layoutsCount: updatedWorkspace.layouts.length,
        ...(resolvedOutPath ? { outPath: resolvedOutPath } : {}),
        ...serializable,
      };
      emit(
        out,
        (instrument ? `Instrument: ${instrument.displayName} (${instrument.recipeLabel})\n` : '') +
          `Auto-Analyze (${analysis.tableKind}): ${analysis.analysisName}\n` +
          `  Headline: ${analysis.headlineSummary}\n` +
          `  Rationale: ${analysis.rationale}\n` +
          (resolvedOutPath ? `  Saved workspace -> ${resolvedOutPath}\n` : '') +
          `  Methods: ${analysis.methodsParagraph}`,
      );
      return EXIT_OK;
    }

    case 'audit': {
      const { workspace, sourceLabel } = loadInputWorkspace(parsed);
      const minScore = flagNum(parsed.flags, 'min-score') ?? 80;
      const evalRes = evaluateWorkspace(workspace);
      let targetWs: SigCurveWorkspace = { ...workspace, computedSnapshot: evalRes.snapshot };

      let appliedFixIds: readonly string[] = [];
      let beforeScore: number | undefined;
      if (parsed.flags.fix) {
        const fixRes = applyAllSafeIntegrityFixes(targetWs);
        beforeScore = fixRes.beforeScore;
        appliedFixIds = fixRes.appliedFixIds;
        const postEval = evaluateWorkspace(fixRes.workspace);
        targetWs = { ...fixRes.workspace, computedSnapshot: postEval.snapshot };
        const outPath = flagStr(parsed.flags, 'out');
        if (outPath) {
          saveWorkspaceToPath(targetWs, path.resolve(outPath));
        }
      }

      const audit = auditStudyIntegrity(targetWs);
      const passed = audit.criticalCount === 0 && audit.score >= minScore;
      const out = {
        ok: passed,
        passed,
        source: sourceLabel,
        minScore,
        score: audit.score,
        grade: audit.grade,
        criticalCount: audit.criticalCount,
        warningCount: audit.warningCount,
        infoCount: audit.infoCount,
        passedChecks: audit.passedChecks,
        ...(beforeScore !== undefined ? { beforeScore, appliedFixIds } : {}),
        criteria: audit.criteria,
        issues: audit.issues.map(({ applyFix, ...rest }) => ({
          ...rest,
          hasAutoFix: typeof applyFix === 'function',
        })),
        summaryMarkdown: audit.summaryMarkdown,
      };

      emit(
        out,
        `SigCurve Reviewer #2 Audit: ${passed ? 'PASS' : 'FAIL'} — Score ${audit.score}/100 (Grade ${audit.grade}, threshold ${minScore}, critical: ${audit.criticalCount}, warnings: ${audit.warningCount})\n\n${audit.summaryMarkdown}`,
      );
      return passed ? EXIT_OK : EXIT_VERIFY_FAIL;
    }

    case 'analyze': {
      const { workspace, sourceLabel } = loadInputWorkspace(parsed);
      const tableId = flagStr(parsed.flags, 'table') ?? workspace.tables[0]?.id;
      const table = workspace.tables.find((t) => t.id === tableId);
      if (!table) throw new CliError('Workspace contains no matching table to analyze', EXIT_ERROR);

      const testFlag = flagStr(parsed.flags, 'test');
      let analysisNode: AnalysisNode;
      if (testFlag) {
        analysisNode = {
          id: `cli-an-${testFlag}`,
          name: `CLI Analysis (${testFlag})`,
          sourceId: table.id,
          enabled: true,
          spec: buildAnalysisSpecFromFlag(testFlag, table, parsed.flags),
        };
        workspace.analyses.push(analysisNode);
      } else if (workspace.analyses.length > 0) {
        analysisNode = workspace.analyses[0]!;
      } else {
        analysisNode = {
          id: 'cli-an-descriptive',
          name: 'Descriptive Statistics',
          sourceId: table.id,
          enabled: true,
          spec: { kind: 'descriptive', alpha: flagNum(parsed.flags, 'alpha') ?? 0.05 },
        };
        workspace.analyses.push(analysisNode);
      }

      const evalRes = evaluateWorkspace(workspace);
      const result = evalRes.snapshot.results[analysisNode.id] ?? evaluateAnalysisNode(analysisNode, table);
      const methods = generateWorkspaceMethodsSection(
        workspace,
        { ...evalRes.snapshot.results, [analysisNode.id]: result },
        evalRes.resolvedTables,
      );

      if (parsed.sync) {
        await pushWsBridgeEvent(
          { type: 'analysis:complete', payload: { analysisId: analysisNode.id, result } },
          { host: parsed.wsHost, port: parsed.wsPort },
        );
      }

      const out = {
        source: sourceLabel,
        tableId: table.id,
        analysisId: analysisNode.id,
        kind: result.kind,
        result,
        diagnostics: evalRes.snapshot.diagnostics,
        methodsParagraph: methods.perAnalysis[analysisNode.id] ?? methods.fullText,
      };
      emit(out, `Analysis "${analysisNode.name}" (${result.kind}) complete.\n${out.methodsParagraph}`);
      return EXIT_OK;
    }

    case 'fit': {
      const { workspace, sourceLabel } = loadInputWorkspace(parsed);
      const tableId = flagStr(parsed.flags, 'table') ?? workspace.tables.find((t) => t.kind === 'xy')?.id ?? workspace.tables[0]?.id;
      const table = workspace.tables.find((t) => t.id === tableId);
      if (!table) throw new CliError('No table available for curve fitting', EXIT_ERROR);

      const rawModel = flagStr(parsed.flags, 'model') ?? 'log_inhibitor_4pl';
      const equationId = (
        rawModel === '4pl'
          ? 'log_inhibitor_4pl'
          : rawModel === '5pl'
            ? 'asymmetric_5pl'
            : rawModel === '3pl'
              ? 'log_inhibitor_3pl'
              : rawModel === 'mm'
                ? 'michaelis_menten'
                : rawModel
      ) as EquationId;
      const ciArg = flagStr(parsed.flags, 'ci');
      const ciMethod: ConfidenceIntervalMethod =
        ciArg === 'asymptotic' ? 'asymptotic' : 'profile_likelihood';
      const routQ = flagNum(parsed.flags, 'rout');

      const spec: NonlinearRegressionSpec = {
        kind: 'nonlinear_regression',
        equationId,
        ciMethod,
        alpha: flagNum(parsed.flags, 'alpha') ?? 0.05,
        ...(flagStr(parsed.flags, 'weighting')
          ? { weighting: flagStr(parsed.flags, 'weighting') as WeightingMode }
          : {}),
        ...(flagStr(parsed.flags, 'robust')
          ? { robustLoss: flagStr(parsed.flags, 'robust') as RobustLossMode }
          : {}),
        ...(routQ !== undefined ? { routQPercent: routQ } : {}),
      };
      const node: AnalysisNode = {
        id: `cli-fit-${equationId}`,
        name: `Fit (${equationId})`,
        sourceId: table.id,
        spec,
        enabled: true,
      };
      workspace.analyses.push(node);
      const evalRes = evaluateWorkspace(workspace);
      const result = evalRes.snapshot.results[node.id] ?? evaluateAnalysisNode(node, table);

      if (parsed.sync) {
        await pushWsBridgeEvent(
          { type: 'curve:fit', payload: { analysisId: node.id, equationId, result } },
          { host: parsed.wsHost, port: parsed.wsPort },
        );
      }

      const out = {
        source: sourceLabel,
        tableId: table.id,
        equationId,
        ciMethod,
        result,
        diagnostics: evalRes.snapshot.diagnostics,
      };
      emit(out, `Fitted ${equationId} on "${table.name}" (CI: ${ciMethod}).`);
      return EXIT_OK;
    }

    case 'compare': {
      const { workspace, sourceLabel } = loadInputWorkspace(parsed);
      const table = workspace.tables.find((t) => t.kind === 'xy');
      if (!table || table.kind !== 'xy' || table.series.length === 0) {
        throw new CliError('compare requires an XY table with at least one Y series', EXIT_ERROR);
      }
      const nullEq = (flagStr(parsed.flags, 'null') ?? 'log_inhibitor_3pl') as EquationId;
      const altEq = (flagStr(parsed.flags, 'alt') ?? 'log_inhibitor_4pl') as EquationId;
      const ser = table.series[0]!;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let r = 0; r < table.xValues.length; r++) {
        const x = table.xValues[r];
        if (typeof x !== 'number' || !Number.isFinite(x)) continue;
        for (let sc = 0; sc < ser.subcolumns.length; sc++) {
          const y = ser.subcolumns[sc]?.[r];
          if (typeof y === 'number' && Number.isFinite(y)) {
            xs.push(x);
            ys.push(y);
          }
        }
      }
      const fitNull = fitNonlinear(xs, ys, nullEq);
      const fitAlt = fitNonlinear(xs, ys, altEq);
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
        method: flagStr(parsed.flags, 'method') as 'extra_ss_f' | 'aicc' | undefined,
        alpha: flagNum(parsed.flags, 'alpha') ?? 0.05,
      });
      const out = { source: sourceLabel, nullModel: nullEq, altModel: altEq, comparison: cmp };
      emit(out, cmp.summary);
      return EXIT_OK;
    }

    case 'plot': {
      const { workspace, sourceLabel } = loadInputWorkspace(parsed);
      const outPath = flagStr(parsed.flags, 'out');
      const explicitFmt = flagStr(parsed.flags, 'format')?.toLowerCase();
      const lowerOut = (outPath ?? '').toLowerCase();
      const format = (
        explicitFmt ??
        (lowerOut.endsWith('.pdf')
          ? 'pdf'
          : lowerOut.endsWith('.eps')
            ? 'eps'
            : lowerOut.endsWith('.png')
              ? 'png'
              : lowerOut.endsWith('.tif') || lowerOut.endsWith('.tiff')
                ? 'tiff'
                : 'svg')
      ) as 'svg' | 'pdf' | 'eps' | 'png' | 'tiff';
      const dpi = flagNum(parsed.flags, 'dpi') ?? 300;
      const rendered = renderFigureBytes(workspace, {
        plotId: flagStr(parsed.flags, 'plot'),
        layoutId: flagStr(parsed.flags, 'layout'),
        journalPreset: flagStr(parsed.flags, 'journal') as JournalPresetId | undefined,
        format,
        dpi,
      });

      if (outPath) {
        const absOut = path.resolve(outPath);
        writeFileAtomicSafe(absOut, rendered.bytes);
        const bytesWritten =
          typeof rendered.bytes === 'string'
            ? Buffer.byteLength(rendered.bytes, 'utf8')
            : rendered.bytes.byteLength;
        const out = {
          ok: true,
          source: sourceLabel,
          outPath: absOut,
          format,
          targetId: rendered.targetId,
          widthMm: rendered.widthMm,
          heightMm: rendered.heightMm,
          bytesWritten,
        };
        emit(out, `Exported ${format.toUpperCase()} (${rendered.widthMm}x${rendered.heightMm} mm) -> ${absOut}`);
        return EXIT_OK;
      }

      if (typeof rendered.bytes === 'string' && !parsed.json) {
        io.stdout(rendered.bytes);
        return EXIT_OK;
      }
      const b64 =
        typeof rendered.bytes === 'string'
          ? Buffer.from(rendered.bytes, 'utf8').toString('base64')
          : Buffer.from(rendered.bytes).toString('base64');
      emit({
        ok: true,
        source: sourceLabel,
        format,
        targetId: rendered.targetId,
        widthMm: rendered.widthMm,
        heightMm: rendered.heightMm,
        base64: b64,
      });
      return EXIT_OK;
    }

    case 'batch': {
      const templatePath = parsed.positionals[0];
      const inputs = parsed.positionals.slice(1);
      if (!templatePath || inputs.length === 0) {
        throw new CliError('Usage: sigcurve batch <template.sigcurve.json> <input1> [input2 ...]', EXIT_USAGE);
      }
      const templateLoaded = loadWorkspaceFromPath(templatePath);
      const templateWs = templateLoaded.workspace;
      const outDir = path.resolve(flagStr(parsed.flags, 'out') ?? './sigcurve-batch-out');
      fs.mkdirSync(outDir, { recursive: true });
      const figFormat = (flagStr(parsed.flags, 'format')?.toLowerCase() ?? 'svg') as
        | 'svg'
        | 'pdf'
        | 'eps'
        | 'png'
        | 'tiff';
      const dpi = flagNum(parsed.flags, 'dpi') ?? 300;

      const items: Array<{
        input: string;
        workspaceOut: string;
        figureOut: string;
        analysesRun: number;
        diagnostics: number;
      }> = [];

      for (const inputPath of inputs) {
        const loaded = loadWorkspaceFromPath(inputPath);
        const primaryTable = loaded.workspace.tables[0];
        if (!primaryTable) {
          throw new CliError(`Batch input "${inputPath}" contains no tables`, EXIT_ERROR);
        }
        const templatePrimaryId = templateWs.tables[0]?.id;
        const remappedWs: SigCurveWorkspace = {
          ...templateWs,
          id: `batch-${path.basename(inputPath, path.extname(inputPath))}`,
          name: `${templateWs.name} — ${path.basename(inputPath)}`,
          tables: loaded.workspace.tables,
          transforms: templateWs.transforms.map((tr) => ({
            ...tr,
            sourceId: tr.sourceId === templatePrimaryId ? primaryTable.id : tr.sourceId,
          })),
          analyses: templateWs.analyses.map((an) => ({
            ...an,
            sourceId: an.sourceId === templatePrimaryId ? primaryTable.id : an.sourceId,
          })),
          plots: templateWs.plots.map((pl) => ({
            ...pl,
            sourceId: pl.sourceId === templatePrimaryId ? primaryTable.id : pl.sourceId,
          })),
        };
        const evalRes = evaluateWorkspace(remappedWs);
        const evaluatedWs: SigCurveWorkspace = {
          ...remappedWs,
          computedSnapshot: evalRes.snapshot,
        };

        const stem = path.basename(inputPath, path.extname(inputPath));
        const wsOut = path.join(outDir, `${stem}.sigcurve.json`);
        saveWorkspaceToPath(evaluatedWs, wsOut, { format: 'sigcurve' });

        const figOut = path.join(outDir, `${stem}.${figFormat}`);
        const rendered = renderFigureBytes(evaluatedWs, { format: figFormat, dpi });
        writeFileAtomicSafe(figOut, rendered.bytes);

        items.push({
          input: path.resolve(inputPath),
          workspaceOut: wsOut,
          figureOut: figOut,
          analysesRun: evalRes.evaluatedAnalysisIds.length,
          diagnostics: evalRes.snapshot.diagnostics.length,
        });
      }

      const out = { ok: true, template: path.resolve(templatePath), outDir, processed: items.length, items };
      emit(out, `Batch processed ${items.length} file(s) -> ${outDir}`);
      return EXIT_OK;
    }

    case 'convert': {
      const inPath = parsed.positionals[0];
      const outPath = parsed.positionals[1];
      if (!inPath || !outPath) {
        throw new CliError('Usage: sigcurve convert <input> <output>', EXIT_USAGE);
      }
      const loaded = loadWorkspaceFromPath(inPath, {
        tableKind: flagStr(parsed.flags, 'table-kind') as TableKind | undefined,
        adapterId: flagStr(parsed.flags, 'instrument') as InstrumentId | undefined,
      });
      const absOut = path.resolve(outPath);
      const saved = saveWorkspaceToPath(loaded.workspace, absOut, {
        format: flagStr(parsed.flags, 'format') as
          | 'sigcurve'
          | 'pzfx'
          | 'prism'
          | 'xlsx'
          | 'csv'
          | 'tsv'
          | undefined,
        tableId: flagStr(parsed.flags, 'table'),
        stripComputedSnapshot: Boolean(parsed.flags['no-cache']),
      });
      const out = {
        ok: true,
        input: path.resolve(inPath),
        inputFormat: loaded.detectedFormat,
        ...(loaded.instrument ? { instrument: loaded.instrument } : {}),
        output: absOut,
        outputFormat: saved.format,
        tables: loaded.workspace.tables.length,
        plots: loaded.workspace.plots.length,
        layouts: loaded.workspace.layouts.length,
        bytesWritten: saved.bytesWritten,
        warnings: loaded.warnings,
      };
      emit(
        out,
        `Converted ${loaded.instrument ? `${loaded.instrument.displayName} (${loaded.detectedFormat})` : loaded.detectedFormat} -> ${saved.format} (${absOut}, ${saved.bytesWritten} bytes)`,
      );
      return EXIT_OK;
    }

    case 'eject': {
      const { workspace, sourceLabel } = loadInputWorkspace(parsed);
      const lang = (flagStr(parsed.flags, 'lang') ?? 'r').toLowerCase();
      if (lang !== 'r' && lang !== 'python' && lang !== 'py') {
        throw new CliError(`--lang must be "r" or "python", got "${lang}"`, EXIT_USAGE);
      }
      const opts = {
        tableId: flagStr(parsed.flags, 'table'),
        analysisId: flagStr(parsed.flags, 'analysis'),
        plotId: flagStr(parsed.flags, 'plot'),
      };
      const code =
        lang === 'r' ? ejectToRScript(workspace, opts) : ejectToPythonScript(workspace, opts);
      const outPath = flagStr(parsed.flags, 'out');
      if (outPath) {
        const absOut = path.resolve(outPath);
        writeFileAtomicSafe(absOut, code);
        emit(
          { ok: true, source: sourceLabel, language: lang === 'r' ? 'r' : 'python', outPath: absOut },
          `Ejected ${lang === 'r' ? 'R' : 'Python'} script -> ${absOut}`,
        );
        return EXIT_OK;
      }
      emit({ ok: true, source: sourceLabel, language: lang === 'r' ? 'r' : 'python', code }, code);
      return EXIT_OK;
    }

    case 'bundle': {
      const { workspace, sourceLabel } = loadInputWorkspace(parsed);
      const bundle = exportReproducibleCodeBundle(workspace, {
        tableId: flagStr(parsed.flags, 'table'),
        analysisId: flagStr(parsed.flags, 'analysis'),
        plotId: flagStr(parsed.flags, 'plot'),
        layoutId: flagStr(parsed.flags, 'layout'),
        title: flagStr(parsed.flags, 'title'),
        author: flagStr(parsed.flags, 'author'),
        includeWorkspaceJson: !parsed.flags['no-workspace'],
      });

      const outPath = flagStr(parsed.flags, 'out');
      if (outPath) {
        const absOut = path.resolve(outPath);
        writeFileAtomicSafe(absOut, bundle.bytes);
        const out = {
          ok: true,
          source: sourceLabel,
          outPath: absOut,
          filename: bundle.filename,
          mimeType: bundle.mimeType,
          bytesWritten: bundle.bytes.byteLength,
          files: bundle.files,
          summary: bundle.summary,
        };
        emit(
          out,
          `Exported reproducible bundle (${bundle.files.length} files, ${bundle.bytes.byteLength} bytes) -> ${absOut}`,
        );
        return EXIT_OK;
      }

      if (!parsed.json) {
        throw new CliError(
          'Usage: sigcurve bundle <file> --out <repro.zip> [--json]',
          EXIT_USAGE,
        );
      }

      emit({
        ok: true,
        source: sourceLabel,
        filename: bundle.filename,
        mimeType: bundle.mimeType,
        byteLength: bundle.bytes.byteLength,
        base64: Buffer.from(bundle.bytes).toString('base64'),
        files: bundle.files,
        summary: bundle.summary,
      });
      return EXIT_OK;
    }

    case 'pivot': {
      const inPath = parsed.positionals[0];
      if (!inPath) {
        throw new CliError(
          'Usage: sigcurve pivot <tidy.csv> [--target xy|column|grouped|nested] [--out <ws.sigcurve.json>] [--json]',
          EXIT_USAGE,
        );
      }
      if (!fs.existsSync(inPath)) {
        throw new CliError(`Input CSV file not found: "${inPath}"`, EXIT_ERROR);
      }

      const rawTarget = flagStr(parsed.flags, 'target')?.trim().toLowerCase();
      if (
        rawTarget !== undefined &&
        rawTarget !== 'xy' &&
        rawTarget !== 'column' &&
        rawTarget !== 'grouped' &&
        rawTarget !== 'nested'
      ) {
        throw new CliError(
          `--target must be one of xy|column|grouped|nested, got "${rawTarget}"`,
          EXIT_USAGE,
        );
      }

      const csvText = fs.readFileSync(inPath, 'utf8');
      const detected = autoDetectTidyMapping(csvText);
      const baseName = path.basename(inPath, path.extname(inPath));
      const mapping: Partial<TidyColumnMapping> = {
        ...detected.mapping,
        ...(rawTarget ? { targetKind: rawTarget as TidyTargetKind } : {}),
        ...(flagStr(parsed.flags, 'value-col')
          ? { valueColumn: flagStr(parsed.flags, 'value-col') }
          : {}),
        ...(flagStr(parsed.flags, 'group-col')
          ? { groupColumn: flagStr(parsed.flags, 'group-col') }
          : {}),
        ...(flagStr(parsed.flags, 'x-col')
          ? { xOrRowColumn: flagStr(parsed.flags, 'x-col') }
          : {}),
        ...(flagStr(parsed.flags, 'batch-col')
          ? { batchOrReplicateColumn: flagStr(parsed.flags, 'batch-col') }
          : {}),
        tableName: flagStr(parsed.flags, 'title') ?? baseName,
      };

      const table = pivotTidyCsvToPrismTable(csvText, mapping);
      const ws = createEmptyWorkspace({
        id: `ws-pivot-${crypto.randomBytes(3).toString('hex')}`,
        name: table.name,
      });
      ws.tables.push(table);
      const evalRes = evaluateWorkspace(ws);
      const evaluatedWs: SigCurveWorkspace = { ...ws, computedSnapshot: evalRes.snapshot };

      const outPath = flagStr(parsed.flags, 'out');
      let resolvedOutPath: string | undefined;
      if (outPath) {
        resolvedOutPath = path.resolve(outPath);
        saveWorkspaceToPath(evaluatedWs, resolvedOutPath);
      }

      if (parsed.sync) {
        const timestamp = new Date().toISOString();
        const summary = `CLI pivoted tidy CSV "${path.basename(inPath)}" into ${table.kind} table "${table.name}"`;
        await pushWsBridgeEvent(
          {
            type: 'table:update',
            timestamp,
            payload: {
              agentAction: 'pivot_tidy_csv',
              summary,
              tableId: table.id,
              kind: table.kind,
              workspace: evaluatedWs,
            },
          },
          { host: parsed.wsHost, port: parsed.wsPort },
        );
        await pushWsBridgeEvent(
          {
            type: 'agent_activity',
            timestamp,
            payload: {
              tool: 'pivot_tidy_csv',
              summary,
              timestamp,
              tableId: table.id,
            },
          },
          { host: parsed.wsHost, port: parsed.wsPort },
        );
      }

      const out = {
        ok: true,
        source: path.resolve(inPath),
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
        mappingUsed: mapping,
        ...(resolvedOutPath ? { outPath: resolvedOutPath } : {}),
        workspace: evaluatedWs,
      };
      emit(
        out,
        `Pivoted tidy CSV (${detected.rowCount} rows) -> ${table.kind} table "${table.name}" (${table.id})${resolvedOutPath ? ` -> ${resolvedOutPath}` : ''}`,
      );
      return EXIT_OK;
    }

    case 'ai-context': {
      const { workspace, sourceLabel } = loadInputWorkspace(parsed);
      const pack = buildAiSubscriptionContextPack(workspace, {
        userGoal: flagStr(parsed.flags, 'goal'),
        targetAssistant: flagStr(parsed.flags, 'assistant'),
        tableId: flagStr(parsed.flags, 'table'),
        plotId: flagStr(parsed.flags, 'plot'),
      });

      const outPath = flagStr(parsed.flags, 'out');
      if (outPath) {
        const absOut = path.resolve(outPath);
        writeFileAtomicSafe(absOut, pack.prompt);
        emit(
          {
            ok: true,
            source: sourceLabel,
            outPath: absOut,
            charCount: pack.charCount,
            snapshot: pack.snapshot,
          },
          `Exported AI subscription context pack (${pack.charCount} chars, Reviewer #2 ${pack.snapshot.reviewerScore}/100 ${pack.snapshot.reviewerGrade}) -> ${absOut}`,
        );
        return EXIT_OK;
      }

      emit(
        {
          ok: true,
          source: sourceLabel,
          charCount: pack.charCount,
          snapshot: pack.snapshot,
          prompt: pack.prompt,
        },
        pack.prompt,
      );
      return EXIT_OK;
    }

    case 'verify': {
      const report = runScientificSelfTest();
      const format = (flagStr(parsed.flags, 'format') ?? 'json').toLowerCase();
      const outPath = flagStr(parsed.flags, 'out');
      if (outPath) {
        const content =
          format === 'markdown' || outPath.toLowerCase().endsWith('.md')
            ? formatSelfTestCertificateMarkdown(report)
            : formatSelfTestCertificateJson(report);
        writeFileAtomicSafe(path.resolve(outPath), content);
      }
      const human =
        format === 'markdown'
          ? formatSelfTestCertificateMarkdown(report)
          : `SigCurve Scientific Self-Test: ${report.passed ? 'PASS' : 'FAIL'} (${report.passedChecks}/${report.totalChecks} checks passed, ${report.failedChecks} failed, ${report.totalElapsedMs.toFixed(1)} ms)`;
      emit(report, human);
      return report.passed ? EXIT_OK : EXIT_VERIFY_FAIL;
    }

    case 'diff': {
      const pathA = parsed.positionals[0];
      const pathB = parsed.positionals[1];
      if (!pathA || !pathB) {
        throw new CliError('Usage: sigcurve diff <before.sigcurve.json> <after.sigcurve.json>', EXIT_USAGE);
      }
      const wsA = loadWorkspaceFromPath(pathA).workspace;
      const wsB = loadWorkspaceFromPath(pathB).workspace;
      const diff = diffWorkspaces(wsA, wsB);
      const md = formatWorkspaceDiffMarkdown(diff);
      emit(diff, md);
      return EXIT_OK;
    }

    case 'git-init': {
      const targetDir = parsed.positionals[0] ?? '.';
      const res = runGitInit(targetDir);
      emit(
        { ok: true, ...res },
        `Configured SigCurve Git semantic diff driver in ${res.dir} (${res.gitattributesPath})`,
      );
      return EXIT_OK;
    }

    case 'eln': {
      const action = parsed.positionals[0];
      if (action === 'formats') {
        emit(
          { ok: true, count: ELN_FORMAT_CATALOG.length, formats: ELN_FORMAT_CATALOG },
          ELN_FORMAT_CATALOG.map((f) => `  ${f.id.padEnd(14)} ${f.extension.padEnd(16)} ${f.name}`).join('\n'),
        );
        return EXIT_OK;
      }
      if (action !== 'export') {
        throw new CliError(
          'Usage: sigcurve eln export <file> --format notion|obsidian|benchling|elabftw|ro-crate|quarto|jupyter|latex [--out <path>] [--json]',
          EXIT_USAGE,
        );
      }

      const { workspace, sourceLabel } = loadInputWorkspace(parsed, 1);
      const outPath = flagStr(parsed.flags, 'out');
      const rawFormat = flagStr(parsed.flags, 'format');
      const inferredFormat = (() => {
        if (rawFormat) return rawFormat;
        const lowerOut = (outPath ?? '').toLowerCase();
        if (lowerOut.endsWith('.eln')) return 'ro-crate-eln';
        if (lowerOut.endsWith('.qmd')) return 'quarto';
        if (lowerOut.endsWith('.ipynb')) return 'jupyter';
        if (lowerOut.endsWith('.tex')) return 'latex';
        if (lowerOut.endsWith('.benchling.html')) return 'benchling';
        if (lowerOut.endsWith('.elabftw.json')) return 'elabftw';
        return undefined;
      })();

      if (!inferredFormat) {
        throw new CliError(
          'Missing --format for `sigcurve eln export` (expected: notion|obsidian|benchling|elabftw|ro-crate|quarto|jupyter|latex)',
          EXIT_USAGE,
        );
      }

      const evalRes = evaluateWorkspace(workspace);
      const evaluatedWs: SigCurveWorkspace = { ...workspace, computedSnapshot: evalRes.snapshot };
      const methods = generateWorkspaceMethodsSection(
        evaluatedWs,
        evalRes.snapshot.results,
        evalRes.resolvedTables,
        { softwareVersion: CLI_VERSION },
      );

      const elnOpts: ElnExportOptions = {
        title: flagStr(parsed.flags, 'title'),
        notes: flagStr(parsed.flags, 'notes'),
        author: flagStr(parsed.flags, 'author'),
        plotId: flagStr(parsed.flags, 'plot'),
        layoutId: flagStr(parsed.flags, 'layout'),
        methodsParagraph: methods.fullText,
        quartoEngine: flagStr(parsed.flags, 'engine') as 'r' | 'python' | 'both' | undefined,
        embedUrl: flagStr(parsed.flags, 'embed-url'),
        notionDatabaseId: flagStr(parsed.flags, 'database'),
        pngDpi: flagNum(parsed.flags, 'dpi'),
      };

      const pkg = exportElnPackage(evaluatedWs, inferredFormat as ElnFormat, elnOpts);

      if (outPath) {
        const absOut = path.resolve(outPath);
        const primary: Uint8Array | string = pkg.bytes ?? pkg.text ?? '';
        writeFileAtomicSafe(absOut, primary);
        const bytesWritten =
          typeof primary === 'string' ? Buffer.byteLength(primary, 'utf8') : primary.byteLength;

        const attachmentPaths: string[] = [];
        if (pkg.attachments && !parsed.flags['no-attachments']) {
          const outDir = path.dirname(absOut);
          for (const [attName, attData] of Object.entries(pkg.attachments)) {
            const safeBase = path.basename(attName);
            if (!safeBase || safeBase !== attName) continue;
            const attOut = path.join(outDir, safeBase);
            writeFileAtomicSafe(attOut, attData);
            attachmentPaths.push(attOut);
          }
        }

        const out = {
          ok: true,
          source: sourceLabel,
          format: pkg.format,
          filename: pkg.filename,
          mimeType: pkg.mimeType,
          outPath: absOut,
          bytesWritten,
          attachmentPaths,
        };
        emit(
          out,
          `Exported ELN (${pkg.format}) -> ${absOut} (${bytesWritten} bytes${attachmentPaths.length > 0 ? `, +${attachmentPaths.length} attachment(s)` : ''})`,
        );
        return EXIT_OK;
      }

      if (!parsed.json && !pkg.bytes && pkg.text !== undefined) {
        io.stdout(pkg.text.endsWith('\n') ? pkg.text : `${pkg.text}\n`);
        return EXIT_OK;
      }

      const out = {
        ok: true,
        source: sourceLabel,
        format: pkg.format,
        filename: pkg.filename,
        mimeType: pkg.mimeType,
        ...(pkg.bytes
          ? {
              byteLength: pkg.bytes.byteLength,
              base64: Buffer.from(pkg.bytes).toString('base64'),
            }
          : { text: pkg.text }),
        ...(pkg.attachments
          ? {
              attachments: Object.fromEntries(
                Object.entries(pkg.attachments).map(([k, v]) => [
                  k,
                  typeof v === 'string'
                    ? { type: 'text', byteLength: Buffer.byteLength(v, 'utf8') }
                    : { type: 'base64', byteLength: v.byteLength },
                ]),
              ),
            }
          : {}),
      };
      emit(out, `Exported ELN (${pkg.format}, ${pkg.filename})`);
      return EXIT_OK;
    }

    case 'notion': {
      const action = parsed.positionals[0];
      if (
        action !== 'export' &&
        action !== 'publish' &&
        action !== 'publish-db' &&
        action !== 'import'
      ) {
        throw new CliError(
          'Usage: sigcurve notion <export|publish|publish-db|import> <file> [flags]',
          EXIT_USAGE,
        );
      }

      if (action === 'import') {
        const inPath = parsed.positionals[1];
        if (!inPath) {
          throw new CliError(
            'Usage: sigcurve notion import <md-or-json> [--out <ws.sigcurve.json>] [--json]',
            EXIT_USAGE,
          );
        }
        if (!fs.existsSync(inPath)) {
          throw new CliError(`Notion import file not found: "${inPath}"`, EXIT_ERROR);
        }
        const rawText = fs.readFileSync(inPath, 'utf8');
        const preferredKind = flagStr(parsed.flags, 'table-kind') as
          | 'auto'
          | 'xy'
          | 'column'
          | 'multiple_variables'
          | undefined;
        const table = importFromNotionTable(rawText, {
          tableName: flagStr(parsed.flags, 'title') ?? path.basename(inPath, path.extname(inPath)),
          preferredKind,
        });
        const ws = createEmptyWorkspace({
          id: `ws-notion-${crypto.randomBytes(3).toString('hex')}`,
          name: table.name,
        });
        ws.tables.push(table);
        const evalRes = evaluateWorkspace(ws);
        const evaluatedWs: SigCurveWorkspace = { ...ws, computedSnapshot: evalRes.snapshot };

        const outPath = flagStr(parsed.flags, 'out');
        let resolvedOutPath: string | undefined;
        if (outPath) {
          resolvedOutPath = path.resolve(outPath);
          saveWorkspaceToPath(evaluatedWs, resolvedOutPath);
        }

        if (parsed.sync) {
          const timestamp = new Date().toISOString();
          const summary = `CLI imported Notion ${table.kind} table "${table.name}"`;
          await pushWsBridgeEvent(
            {
              type: 'table:update',
              timestamp,
              payload: {
                agentAction: 'notion_import',
                summary,
                tableId: table.id,
                kind: table.kind,
                workspace: evaluatedWs,
              },
            },
            { host: parsed.wsHost, port: parsed.wsPort },
          );
          await pushWsBridgeEvent(
            {
              type: 'agent_activity',
              timestamp,
              payload: {
                tool: 'notion_import',
                summary,
                timestamp,
                tableId: table.id,
              },
            },
            { host: parsed.wsHost, port: parsed.wsPort },
          );
        }

        const out = {
          ok: true,
          source: path.resolve(inPath),
          tableId: table.id,
          name: table.name,
          kind: table.kind,
          ...(resolvedOutPath ? { outPath: resolvedOutPath } : {}),
          workspace: evaluatedWs,
        };
        emit(
          out,
          `Imported Notion ${table.kind} table "${table.name}" (${table.id})${resolvedOutPath ? ` -> ${resolvedOutPath}` : ''}`,
        );
        return EXIT_OK;
      }

      const { workspace, sourceLabel } = loadInputWorkspace(parsed, 1);
      const evalRes = evaluateWorkspace(workspace);
      const evaluatedWs: SigCurveWorkspace = { ...workspace, computedSnapshot: evalRes.snapshot };
      const methods = generateWorkspaceMethodsSection(
        evaluatedWs,
        evalRes.snapshot.results,
        evalRes.resolvedTables,
      );
      const reportInput = {
        workspace: evaluatedWs,
        title: flagStr(parsed.flags, 'title') ?? evaluatedWs.name,
        notes: flagStr(parsed.flags, 'notes'),
        embedUrl: flagStr(parsed.flags, 'embed-url'),
        methodsParagraph: methods.fullText,
      };

      if (action === 'export') {
        const md = exportNotionMarkdown(reportInput);
        const outPath = flagStr(parsed.flags, 'out');
        if (outPath) {
          const absOut = path.resolve(outPath);
          writeFileAtomicSafe(absOut, md);
          emit({ ok: true, source: sourceLabel, outPath: absOut, bytes: Buffer.byteLength(md, 'utf8') }, `Exported Notion Markdown -> ${absOut}`);
          return EXIT_OK;
        }
        emit({ ok: true, source: sourceLabel, markdown: md }, md);
        return EXIT_OK;
      }

      if (action === 'publish-db') {
        const databaseId = flagStr(parsed.flags, 'database');
        if (!databaseId) {
          throw new CliError(
            'Usage: sigcurve notion publish-db <file> --database <id> [--plots] [--dry-run] [--json]',
            EXIT_USAGE,
          );
        }
        const commonOpts = {
          databaseId,
          title: reportInput.title,
          notes: reportInput.notes,
          embedUrl: reportInput.embedUrl,
          methodsParagraph: reportInput.methodsParagraph,
          titlePropertyName: flagStr(parsed.flags, 'title-property'),
        };

        if (parsed.flags['dry-run']) {
          const built = buildNotionDatabaseRowPayload(evaluatedWs, commonOpts);
          emit(
            {
              ok: true,
              dryRun: true,
              source: sourceLabel,
              databaseId,
              includePlots: Boolean(parsed.flags.plots),
              propertiesPreview: built.propertiesPreview,
              totalBlocks: built.totalBlocks,
              imagePlaceholders: built.imagePlaceholders,
            },
            `[dry-run] Ready to publish Database Row "${reportInput.title}" to Notion DB ${databaseId} (${built.totalBlocks} blocks).`,
          );
          return EXIT_OK;
        }

        const token = process.env.NOTION_TOKEN ?? process.env.SIGCURVE_NOTION_TOKEN;
        if (!token || token.trim().length === 0) {
          throw new CliError(
            'Missing NOTION_TOKEN environment variable for `sigcurve notion publish-db`',
            EXIT_ERROR,
          );
        }
        const plots: NotionPlotAttachment[] = [];
        if (parsed.flags.plots && evaluatedWs.plots.length > 0) {
          for (const p of evaluatedWs.plots.slice(0, 4)) {
            const { scene } = buildSceneForWorkspace(evaluatedWs, { plotId: p.id });
            plots.push({
              filename: `${p.id}.png`,
              caption: p.title ?? p.name,
              pngBytes: exportSceneToPng(scene, { dpi: 150 }),
            });
          }
        }
        const pubRes = await publishNotionDatabaseRow(evaluatedWs, {
          ...commonOpts,
          token,
          plots,
          fetchImpl: io.notionFetch,
        });
        emit(
          { ok: true, source: sourceLabel, ...pubRes },
          `Published Notion Database Row: ${pubRes.url ?? pubRes.pageId}`,
        );
        return EXIT_OK;
      }

      // notion publish
      const parentPageId = flagStr(parsed.flags, 'parent-page');
      const databaseId = flagStr(parsed.flags, 'database');
      const appendToPageId = flagStr(parsed.flags, 'append-page');
      if (parsed.flags['dry-run']) {
        const md = exportNotionMarkdown(reportInput);
        emit(
          {
            ok: true,
            dryRun: true,
            source: sourceLabel,
            target: { parentPageId, databaseId, appendToPageId },
            includePlots: Boolean(parsed.flags.plots),
            markdownLength: md.length,
          },
          `[dry-run] Ready to publish "${reportInput.title}" to Notion (${md.length} chars).`,
        );
        return EXIT_OK;
      }

      const token = process.env.NOTION_TOKEN ?? process.env.SIGCURVE_NOTION_TOKEN;
      if (!token || token.trim().length === 0) {
        throw new CliError('Missing NOTION_TOKEN environment variable for `sigcurve notion publish`', EXIT_ERROR);
      }
      const plots: NotionPlotAttachment[] = [];
      if (parsed.flags.plots && evaluatedWs.plots.length > 0) {
        for (const p of evaluatedWs.plots.slice(0, 4)) {
          const { scene } = buildSceneForWorkspace(evaluatedWs, { plotId: p.id });
          plots.push({
            filename: `${p.id}.png`,
            caption: p.title ?? p.name,
            pngBytes: exportSceneToPng(scene, { dpi: 150 }),
          });
        }
      }
      const pubRes = await publishWorkspaceToNotion(reportInput, {
        token,
        parentPageId,
        databaseId,
        appendToPageId,
        plots,
        fetchImpl: io.notionFetch,
      });
      emit({ ok: true, source: sourceLabel, ...pubRes }, `Published Notion ELN page: ${pubRes.url ?? pubRes.pageId}`);
      return EXIT_OK;
    }

    case 'install-agent': {
      const rawTarget = flagStr(parsed.flags, 'target') ?? parsed.positionals[0];
      if (!rawTarget) {
        throw new CliError(
          `Specify an agent target or "all". Supported: ${ALL_AGENT_TARGETS.join(', ')}`,
          EXIT_USAGE,
        );
      }
      const targets: AgentTarget[] =
        rawTarget === 'all'
          ? [...ALL_AGENT_TARGETS]
          : rawTarget.split(',').map((t) => {
              const norm = t.trim().toLowerCase() as AgentTarget;
              if (!ALL_AGENT_TARGETS.includes(norm)) {
                throw new CliError(
                  `Unknown agent target "${t}". Supported: ${ALL_AGENT_TARGETS.join(', ')}`,
                  EXIT_USAGE,
                );
              }
              return norm;
            });

      const results = installAgentConfigs({
        targets,
        dryRun: Boolean(parsed.flags['dry-run']),
        configDir: flagStr(parsed.flags, 'config-dir'),
      });
      const summaryLines = results.map(
        (r) => `  [${r.action}] ${r.target} (${r.format}) -> ${r.configPath}${r.backupPath ? ` (backup: ${r.backupPath})` : ''}`,
      );
      emit({ ok: true, count: results.length, results }, `SigCurve AI Agent Configs (${results.length}):\n${summaryLines.join('\n')}`);
      return EXIT_OK;
    }

    case 'schema': {
      const toolName = parsed.positionals[0];
      if (toolName) {
        const def = SIGCURVE_TOOL_DEFINITIONS.find((t) => t.name === toolName);
        if (!def) {
          throw new CliError(`Unknown tool "${toolName}"`, EXIT_USAGE);
        }
        io.stdout(JSON.stringify(def, null, 2) + '\n');
        return EXIT_OK;
      }
      io.stdout(
        JSON.stringify(
          {
            server: 'sigcurve-mcp',
            version: CLI_VERSION,
            toolCount: SIGCURVE_TOOL_DEFINITIONS.length,
            tools: SIGCURVE_TOOL_DEFINITIONS,
          },
          null,
          2,
        ) + '\n',
      );
      return EXIT_OK;
    }

    default:
      throw new CliError(`Unknown command "${parsed.command}". Run "sigcurve --help" for usage.`, EXIT_USAGE);
  }
}
