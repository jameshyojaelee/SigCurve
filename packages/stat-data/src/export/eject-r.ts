/**
 * Standalone Reproducible R Script Ejector (`ggplot2` + `ggprism` + `drc` / `emmeans` / `survival` / `pROC`).
 *
 * Compiles any `SigCurveWorkspace` (table, non-destructive exclusions, analysis spec, and plot spec)
 * into a clean, self-contained, manuscript-ready R script with exact physical `mm` `ggsave()` dimensions,
 * verified `MethodSignature` provenance headers, and exact biostatistics parity (F-threshold
 * profile-likelihood CIs, true LogEC50 5PL, Pratt Wilcoxon, Type III ANOVA, Baptista-Pike OR CI,
 * exact Dunnett quadrature, DeLong ROC SE, and Mantel-Haenszel + Log-rank Hazard Ratios).
 * Gracefully degrades optional packages (`ggprism`, `drc`, `car`, `emmeans`, `pROC`) with exact
 * base-R fallbacks so scripts execute cleanly in both full Prism-R and minimal R environments.
 */

import {
  computeRawDataSha256,
  getMethodSignatureForAnalysis,
  SIGCURVE_ENGINE_VERSION,
  stripRichTextMarkup,
  type MethodSignature,
} from '@sigcurve/stat-core';
import {
  isCellExcluded,
  summarizeCellAnnotations,
  type AnalysisNode,
  type ColumnTable,
  type DataTable,
  type PlotSpec,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core/schema';
import { getPalette } from '../catalogs/palettes.js';
import {
  disambiguateFrameLabels,
  multipleVariablesFrameLabels,
  scriptTickLabels,
  selectedNumericFrameLabels,
} from './eject-python.js';
import {
  disambiguateScriptLabels,
  resolveScriptSource,
  scriptColumnLabels,
  scriptColumnPair,
  scriptComparison,
  scriptPostHoc,
  toSchemaEquationId,
  withDistinctLevels,
} from './script-source.js';

/** R function for the exact two-sided Dunnett p value. */
const DUNNETT_HELPER_R = [
  'dunnett_exact_p_r <- function(t_abs, lambdas, df) {',
  '  # Exact deterministic Dunnett multivariate-t p-value (handles unequal n, avoids emmeans dunnettx approximation)',
  '  rt <- sqrt(1 - lambdas^2)',
  '  log_c <- 0.5 * df * log(0.5 * df) - lgamma(0.5 * df)',
  '  inner_z <- function(z, s) {',
  '    vapply(z, function(zi) {',
  '      hi <- (t_abs * s + lambdas * zi) / rt; lo <- (-t_abs * s + lambdas * zi) / rt',
  '      q <- pmin(pmax(pnorm(-hi) + pnorm(lo), 0), 1 - 1e-15)',
  '      (-expm1(sum(log1p(-q)))) * dnorm(zi)',
  '    }, numeric(1))',
  '  }',
  '  outer_s <- function(s_vec) {',
  '    vapply(s_vec, function(s) {',
  '      if (s <= 0) return(0)',
  '      iv <- integrate(inner_z, -8, 8, s = s, rel.tol = 1e-9, abs.tol = 1e-12)$value',
  '      iv * exp(log(2) + log_c + (df - 1) * log(s) - 0.5 * df * s^2)',
  '    }, numeric(1))',
  '  }',
  '  val <- integrate(outer_s, 0, Inf, rel.tol = 1e-8, abs.tol = 1e-12)$value',
  '  max(0, min(1, val))',
  '}',
];

export interface EjectROptions {
  tableId?: string;
  analysisId?: string;
  plotId?: string;
  defaultOutputFile?: string;
}

/** Drop rich-text markup, then normalize Unicode subscripts/dashes for R base pdf()/quartz() Type1 devices without mbcsToSbcs warnings. */
function rSafeLabel(s: string): string {
  return stripRichTextMarkup(s)
    .replaceAll('₁', '1')
    .replaceAll('₀', '0')
    .replaceAll('₂', '2')
    .replaceAll('–', '-')
    .replaceAll('—', '-')
    .replaceAll('−', '-');
}

/** Strictly sanitize any text placed inside an R `#` comment (zero newline code injection). */
function rComment(s: string): string {
  return String(s).replace(/[\r\n\u2028\u2029\x00]+/g, ' ').trim();
}

function rStr(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r\n|\r|\n/g, '\\n')}"`;
}

function rNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'NA_real_';
  return String(v);
}

function rVecStr(arr: readonly string[]): string {
  if (arr.length === 0) return 'character(0)';
  return `c(${arr.map(rStr).join(', ')})`;
}

function rVecStrOrNA(arr: readonly (string | null | undefined)[]): string {
  if (arr.length === 0) return 'character(0)';
  return `c(${arr.map((v) => (v === null || v === undefined ? 'NA_character_' : rStr(v))).join(', ')})`;
}

function formatCiPctR(alpha: number | undefined): string {
  const a = typeof alpha === 'number' && Number.isFinite(alpha) && alpha > 0 && alpha < 1 ? alpha : 0.05;
  const pct = Math.round((1 - a) * 10000) / 100;
  return Number.isInteger(pct) ? String(pct) : String(pct);
}

function isPartsOfWholeSliceExcludedR(table: Extract<DataTable, { kind: 'parts_of_whole' }>, rowIndex: number): boolean {
  const slice = table.slices[rowIndex];
  if (!slice) return false;
  return (
    isCellExcluded(table, { columnId: 'values', subcolumnIndex: 0, rowIndex }) ||
    isCellExcluded(table, { columnId: 'slices', subcolumnIndex: 0, rowIndex }) ||
    isCellExcluded(table, { columnId: slice.id, subcolumnIndex: 0, rowIndex: 0 }) ||
    isCellExcluded(table, { columnId: slice.id, subcolumnIndex: 0, rowIndex })
  );
}

function rVecUniqueLevels(arr: readonly string[]): string {
  const uniq = Array.from(new Set(arr));
  if (uniq.length === 0) return 'character(0)';
  return `unique(${rVecStr(uniq)})`;
}

function rVecNum(arr: readonly (number | null | undefined)[]): string {
  if (arr.length === 0) return 'numeric(0)';
  return `c(${arr.map(rNum).join(', ')})`;
}

function rVecBool(arr: readonly boolean[]): string {
  if (arr.length === 0) return 'logical(0)';
  return `c(${arr.map((b) => (b ? 'TRUE' : 'FALSE')).join(', ')})`;
}

function mapTailToR(tail: string | undefined): string {
  if (tail === 'greater') return 'greater';
  if (tail === 'less') return 'less';
  return 'two.sided';
}

function resolveProvenanceFromWorkspaceR(
  workspace: SigCurveWorkspace,
  analysis: AnalysisNode,
): MethodSignature {
  const res = workspace.computedSnapshot?.results[analysis.id];
  return res?.methodSignature ?? getMethodSignatureForAnalysis(analysis.spec, res);
}

function buildMethodProvenanceHeaderR(
  workspace: SigCurveWorkspace,
  analyses: readonly AnalysisNode[],
): string[] {
  if (analyses.length === 0) return [];
  const lines: string[] = [
    '# -----------------------------------------------------------------------------',
    '# Method Provenance & Parity',
  ];
  for (const an of analyses) {
    const sig = resolveProvenanceFromWorkspaceR(workspace, an);
    lines.push(
      `# Analysis: ${rComment(an.name)} (${rComment(an.spec.kind)})`,
      `#   Method: ${rComment(sig.displayName)} [${rComment(sig.algorithmId)}]`,
      `#   Variant: ${rComment(sig.variant)}`,
      `#   Citation: ${rComment(sig.citation)}`,
      `#   Prism Parity: ${rComment(sig.prismParityStatus)} — ${rComment(sig.prismParityNote)}`,
    );
    if (sig.knownDivergences.length > 0) {
      lines.push('#   Known Divergences:');
      for (const div of sig.knownDivergences) {
        lines.push(`#     - ${rComment(div)}`);
      }
    }
  }
  lines.push('# -----------------------------------------------------------------------------');
  return lines;
}

function buildInlineDataFrameR(table: DataTable, analysis?: AnalysisNode): string[] {
  const lines: string[] = [];
  switch (table.kind) {
    case 'xy': {
      const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
      if (isSummary) {
        const xs: (number | null)[] = [];
        const ys: (number | null)[] = [];
        const errs: (number | null)[] = [];
        const errUppers: (number | null)[] = [];
        const ns: (number | null)[] = [];
        const seriesNames: string[] = [];
        const excluded: boolean[] = [];
        const isAsymCi =
          table.subcolumnFormat === 'mean_ci_n' &&
          table.series.some((s) => s.subcolumns.length >= 4);

        const seriesLabels = disambiguateScriptLabels(table.series.map((s) => s.name));
        for (let si = 0; si < table.series.length; si++) {
          const s = table.series[si]!;
          const sLabel = seriesLabels[si]!;
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const mean = s.subcolumns[0]?.[r];
            if (x === null || mean === null || mean === undefined) continue;
            xs.push(x);
            ys.push(mean);
            errs.push(s.subcolumns[1]?.[r] ?? null);
            if (isAsymCi) {
              errUppers.push(s.subcolumns[2]?.[r] ?? null);
              ns.push(s.subcolumns[3]?.[r] ?? null);
            } else {
              ns.push(s.subcolumns[2]?.[r] ?? null);
            }
            seriesNames.push(sLabel);
            excluded.push(
              isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
                isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r }),
            );
          }
        }
        lines.push(
          `# Pre-summarized XY table (${table.subcolumnFormat}): subcolumns are summary statistics, not raw replicates`,
          'df_raw <- data.frame(',
          `  x = ${rVecNum(xs)},`,
          `  y = ${rVecNum(ys)},`,
          ...(isAsymCi
            ? [`  ci_lower = ${rVecNum(errs)},`, `  ci_upper = ${rVecNum(errUppers)},`]
            : [`  err = ${rVecNum(errs)},`]),
          `  n = ${rVecNum(ns)},`,
          `  series = factor(${rVecStr(seriesNames)}, levels = ${rVecUniqueLevels(seriesLabels)}),`,
          `  excluded = ${rVecBool(excluded)}`,
          ')',
          'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
        );
        break;
      }

      const seriesLabels = disambiguateScriptLabels(table.series.map((s) => s.name));
      const xs: (number | null)[] = [];
      const ys: (number | null)[] = [];
      const seriesNames: string[] = [];
      const reps: number[] = [];
      const excluded: boolean[] = [];

      for (let si = 0; si < table.series.length; si++) {
        const s = table.series[si]!;
        const sLabel = seriesLabels[si]!;
        for (let sc = 0; sc < s.subcolumns.length; sc++) {
          const vals = s.subcolumns[sc];
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const y = vals[r];
            if (x === null || y === null || y === undefined) continue;
            xs.push(x);
            ys.push(y);
            seriesNames.push(sLabel);
            reps.push(sc + 1);
            excluded.push(
              isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
                isCellExcluded(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r }),
            );
          }
        }
      }
      lines.push(
        'df_raw <- data.frame(',
        `  x = ${rVecNum(xs)},`,
        `  y = ${rVecNum(ys)},`,
        `  series = factor(${rVecStr(seriesNames)}, levels = ${rVecUniqueLevels(seriesLabels)}),`,
        `  replicate = ${rVecNum(reps)},`,
        `  excluded = ${rVecBool(excluded)}`,
        ')',
        'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
      );
      break;
    }

    case 'column': {
      const labels = scriptColumnLabels(table, analysis);
      const columnIndices: number[] | undefined = analysis?.spec.kind === 'two_sample_test' ? [] : undefined;
      const groups: string[] = [];
      const vals: (number | null)[] = [];
      const rowIds: number[] = [];
      const excluded: boolean[] = [];
      for (const [i, col] of table.columns.entries()) {
        for (let r = 0; r < col.values.length; r++) {
          const v = col.values[r];
          if (v === null || v === undefined) continue;
          groups.push(labels[i]!);
          columnIndices?.push(i + 1);
          vals.push(v);
          rowIds.push(r + 1);
          excluded.push(isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r }));
        }
      }
      lines.push(
        'df_raw <- data.frame(',
        ...(columnIndices ? [`  column_index = ${rVecNum(columnIndices)},`] : []),
        `  group = factor(${rVecStr(groups)}, levels = ${rVecUniqueLevels(labels)}),`,
        `  value = ${rVecNum(vals)},`,
        `  subject = factor(${rVecNum(rowIds)}),`,
        `  excluded = ${rVecBool(excluded)}`,
        ')',
        'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
      );
      break;
    }

    case 'grouped': {
      const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
      if (isSummary) {
        const isAsymCi =
          table.subcolumnFormat === 'mean_ci_n' &&
          table.groups.some((g) => g.subcolumns.length >= 4);
        const rows: string[] = [];
        const groups: string[] = [];
        const vals: (number | null)[] = [];
        const errs: (number | null)[] = [];
        const errUppers: (number | null)[] = [];
        const ns: (number | null)[] = [];
        const excluded: boolean[] = [];
        for (const g of table.groups) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const mean = g.subcolumns[0]?.[r];
            if (mean === null || mean === undefined) continue;
            rows.push(table.rowLabels[r]);
            groups.push(g.name);
            vals.push(mean);
            errs.push(g.subcolumns[1]?.[r] ?? null);
            if (isAsymCi) {
              errUppers.push(g.subcolumns[2]?.[r] ?? null);
              ns.push(g.subcolumns[3]?.[r] ?? null);
            } else {
              ns.push(g.subcolumns[2]?.[r] ?? null);
            }
            excluded.push(isCellExcluded(table, { columnId: g.id, subcolumnIndex: 0, rowIndex: r }));
          }
        }
        lines.push(
          `# Pre-summarized Grouped table (${table.subcolumnFormat})`,
          'df_raw <- data.frame(',
          `  row_factor = factor(${rVecStr(rows)}, levels = ${rVecUniqueLevels(table.rowLabels)}),`,
          `  col_factor = factor(${rVecStr(groups)}, levels = ${rVecUniqueLevels(table.groups.map((g) => g.name))}),`,
          `  value = ${rVecNum(vals)},`,
          ...(isAsymCi
            ? [`  ci_lower = ${rVecNum(errs)},`, `  ci_upper = ${rVecNum(errUppers)},`]
            : [`  err = ${rVecNum(errs)},`]),
          `  n = ${rVecNum(ns)},`,
          `  excluded = ${rVecBool(excluded)}`,
          ')',
          'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
        );
        break;
      }

      const rows: string[] = [];
      const groups: string[] = [];
      const subjects: string[] = [];
      const vals: (number | null)[] = [];
      const excluded: boolean[] = [];
      for (let gIdx = 0; gIdx < table.groups.length; gIdx++) {
        const g = table.groups[gIdx];
        for (let sc = 0; sc < g.subcolumns.length; sc++) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const v = g.subcolumns[sc]?.[r];
            if (v === null || v === undefined) continue;
            rows.push(table.rowLabels[r]);
            groups.push(g.name);
            subjects.push(`${g.id}_S${sc + 1}`);
            vals.push(v);
            excluded.push(isCellExcluded(table, { columnId: g.id, subcolumnIndex: sc, rowIndex: r }));
          }
        }
      }
      lines.push(
        'df_raw <- data.frame(',
        `  row_factor = factor(${rVecStr(rows)}, levels = ${rVecUniqueLevels(table.rowLabels)}),`,
        `  col_factor = factor(${rVecStr(groups)}, levels = ${rVecUniqueLevels(table.groups.map((g) => g.name))}),`,
        `  subject = factor(${rVecStr(subjects)}),`,
        `  value = ${rVecNum(vals)},`,
        `  excluded = ${rVecBool(excluded)}`,
        ')',
        'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
      );
      break;
    }

    case 'nested': {
      const groups: string[] = [];
      const repIds: string[] = [];
      const batches: string[] = [];
      const vals: (number | null)[] = [];
      const excluded: boolean[] = [];
      for (const g of table.groups) {
        for (let ri = 0; ri < g.replicates.length; ri++) {
          const rep = g.replicates[ri];
          const repKey = rep.id || `${g.id}_rep${ri + 1}`;
          const batchLabel = rep.batchId ?? rep.name;
          for (let r = 0; r < rep.values.length; r++) {
            const v = rep.values[r];
            if (v === null || v === undefined) continue;
            groups.push(g.name);
            repIds.push(repKey);
            batches.push(batchLabel);
            vals.push(v);
            excluded.push(
              isCellExcluded(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r }) ||
                isCellExcluded(table, { columnId: rep.id, subcolumnIndex: 0, rowIndex: r }),
            );
          }
        }
      }
      lines.push(
        'df_raw <- data.frame(',
        `  condition = factor(${rVecStr(groups)}, levels = ${rVecUniqueLevels(table.groups.map((g) => g.name))}),`,
        `  bio_replicate = factor(${rVecStr(repIds)}),`,
        `  batch = factor(${rVecStr(batches)}, levels = ${rVecUniqueLevels(batches)}),`,
        `  value = ${rVecNum(vals)},`,
        `  excluded = ${rVecBool(excluded)}`,
        ')',
        'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
      );
      break;
    }

    case 'survival': {
      const armLabels = disambiguateScriptLabels(table.arms.map((a) => a.name));
      const arms: string[] = [];
      const times: (number | null)[] = [];
      const statuses: (number | null)[] = [];
      for (let ai = 0; ai < table.arms.length; ai++) {
        const arm = table.arms[ai]!;
        const armLabel = armLabels[ai]!;
        const len = Math.min(arm.times.length, arm.status.length);
        for (let r = 0; r < len; r++) {
          if (arm.times[r] === null || arm.status[r] === null) continue;
          if (
            isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r }) ||
            isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r })
          ) {
            continue;
          }
          arms.push(armLabel);
          times.push(arm.times[r]);
          statuses.push(arm.status[r]);
        }
      }
      lines.push(
        'df <- data.frame(',
        `  arm = factor(${rVecStr(arms)}, levels = ${rVecUniqueLevels(armLabels)}),`,
        `  time = ${rVecNum(times)},`,
        `  status = ${rVecNum(statuses)}`,
        ')',
      );
      break;
    }

    case 'contingency': {
      const uniqueRowLabels = disambiguateFrameLabels(table.rowLabels);
      const uniqueColLabels = disambiguateFrameLabels(table.columns.map((c) => c.name));
      const rows: string[] = [];
      const cols: string[] = [];
      const counts: (number | null)[] = [];
      const excluded: boolean[] = [];
      const matFlat: number[] = [];
      for (let r = 0; r < table.rowLabels.length; r++) {
        for (let cIdx = 0; cIdx < table.columns.length; cIdx++) {
          const col = table.columns[cIdx]!;
          const rawC = col.counts[r];
          const ex = isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          const eff = !ex && typeof rawC === 'number' && Number.isFinite(rawC) ? rawC : 0;
          matFlat.push(eff);
          if (rawC === null || rawC === undefined) continue;
          rows.push(uniqueRowLabels[r]!);
          cols.push(uniqueColLabels[cIdx]!);
          counts.push(rawC);
          excluded.push(ex);
        }
      }
      lines.push(
        'df_raw <- data.frame(',
        `  outcome = factor(${rVecStr(rows)}, levels = ${rVecUniqueLevels(uniqueRowLabels)}),`,
        `  group = factor(${rVecStr(cols)}, levels = ${rVecUniqueLevels(uniqueColLabels)}),`,
        `  count = ${rVecNum(counts)},`,
        `  excluded = ${rVecBool(excluded)}`,
        ')',
        'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
        `ct_mat_full <- matrix(${rVecNum(matFlat)}, nrow = ${table.rowLabels.length}, ncol = ${table.columns.length}, byrow = TRUE, dimnames = list(${rVecStr(uniqueRowLabels)}, ${rVecStr(uniqueColLabels)}))`,
        'ct_mat <- ct_mat_full[rowSums(ct_mat_full) > 0, colSums(ct_mat_full) > 0, drop = FALSE]',
      );
      break;
    }

    case 'parts_of_whole': {
      const labels = table.slices.map((s) => s.label);
      const vals = table.slices.map((s) => s.value);
      const excluded = table.slices.map((_, r) => isPartsOfWholeSliceExcludedR(table, r));
      lines.push(
        'df_raw <- data.frame(',
        `  slice = factor(${rVecStr(labels)}, levels = ${rVecUniqueLevels(labels)}),`,
        `  value = ${rVecNum(vals)},`,
        `  excluded = ${rVecBool(excluded)}`,
        ')',
        'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
      );
      break;
    }

    case 'multiple_variables': {
      if (table.columns.length === 0) {
        lines.push('df <- data.frame()');
      } else {
        const maxLen = Math.max(0, ...table.columns.map((c) => c.values.length));
        const colNames = multipleVariablesFrameLabels(table);
        const colLines = table.columns.map((col, idx) => {
          const colName = colNames[idx]!;
          const paddedIndices = Array.from({ length: maxLen }, (_, r) => r);
          const vec =
            col.kind === 'numeric'
              ? rVecNum(
                  paddedIndices.map((r) => {
                    const v = col.values[r];
                    if (isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })) {
                      return null;
                    }
                    return typeof v === 'number' && Number.isFinite(v) ? v : null;
                  }),
                )
              : rVecStrOrNA(
                  paddedIndices.map((r) => {
                    const v = col.values[r];
                    if (
                      isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r }) ||
                      v === null ||
                      v === undefined
                    ) {
                      return null;
                    }
                    return String(v);
                  }),
                );
          return `  ${rStr(colName)} = ${vec}${idx < table.columns.length - 1 ? ',' : ''}`;
        });
        lines.push(
          'df <- as.data.frame(list(',
          ...colLines,
          '), check.names = FALSE, stringsAsFactors = FALSE)',
        );
      }
      break;
    }
  }
  return lines;
}

function collectRequiredRPackages(table: DataTable, analysis?: AnalysisNode): {
  required: string[];
  optional: string[];
} {
  const required = ['ggplot2'];
  const optional = ['ggprism'];
  const spec = analysis?.spec;

  if (table.kind === 'xy') {
    const eqId = spec?.kind === 'nonlinear_regression' ? spec.equationId : undefined;
    if (
      eqId === 'log_inhibitor_4pl' ||
      eqId === 'log_agonist_4pl' ||
      eqId === 'log_inhibitor_3pl' ||
      eqId === 'log_agonist_3pl' ||
      eqId === 'log_inhibitor_4pl_norm' ||
      eqId === 'log_agonist_4pl_norm' ||
      eqId === 'log_inhibitor_3pl_norm' ||
      eqId === 'log_agonist_3pl_norm' ||
      eqId === 'agonist_4pl' ||
      eqId === 'inhibitor_4pl' ||
      eqId === 'asymmetric_5pl'
    ) {
      optional.push('drc');
    }
  } else if (table.kind === 'survival') {
    required.push('survival');
  } else if (table.kind === 'nested') {
    optional.push('nlme');
  } else if (table.kind === 'grouped') {
    if (spec?.kind === 'reml_mixed') {
      optional.push('nlme', 'emmeans');
    } else {
      optional.push('car', 'emmeans');
    }
  } else if (table.kind === 'column') {
    if (spec?.kind === 'roc') {
      optional.push('pROC');
    } else if (spec?.kind === 'reml_mixed') {
      optional.push('nlme', 'emmeans');
    } else if (spec?.kind !== 'two_sample_test' && spec?.kind !== 'outliers') {
      optional.push('emmeans');
    }
  }
  return { required, optional };
}

/** Pure base-R multistart nonlinear optimizer + exact F-threshold profile-likelihood CI helper. */
function emitProfileLikelihoodHelpersR(): string[] {
  return [
    'compute_weights_r <- function(x, y, mode = "none", sub_df = NULL, subcol_fmt = "replicates") {',
    '  if (mode == "none") return(rep(1, length(y)))',
    '  if (mode %in% c("1/Y", "1/Y2", "1/Y^2")) {',
    '    ay <- abs(y); pos <- ay[ay > max(ay) * 1e-12]',
    '    fl <- if (length(pos) > 0) min(pos) else 1e-12',
    '    d <- pmax(ay, fl)',
    '    return(if (grepl("2", mode)) 1 / (d^2) else 1 / d)',
    '  }',
    '  if (mode %in% c("1/X", "1/X2", "1/X^2")) {',
    '    ax <- abs(x); pos <- ax[ax > max(ax) * 1e-12]',
    '    fl <- if (length(pos) > 0) min(pos) else 1e-12',
    '    d <- pmax(ax, fl)',
    '    return(if (grepl("2", mode)) 1 / (d^2) else 1 / d)',
    '  }',
    '  if (mode %in% c("1/SD2", "1/SD^2")) {',
    '    n_obs <- length(y)',
    '    sd_vec <- rep(1, n_obs); n_vec <- rep(1, n_obs)',
    '    if (!is.null(sub_df) && subcol_fmt != "replicates") {',
    '      if ("n" %in% names(sub_df)) {',
    '        nv <- as.numeric(sub_df$n)',
    '        n_vec <- ifelse(is.finite(nv) & nv >= 1, nv, 1)',
    '      }',
    '      if (subcol_fmt == "mean_sd_n" && "err" %in% names(sub_df)) {',
    '        sd_vec <- abs(as.numeric(sub_df$err))',
    '      } else if (subcol_fmt == "mean_sem_n" && "err" %in% names(sub_df)) {',
    '        sd_vec <- abs(as.numeric(sub_df$err)) * sqrt(n_vec)',
    '      } else if (subcol_fmt == "mean_ci_n") {',
    '        hw <- if ("ci_lower" %in% names(sub_df) && "ci_upper" %in% names(sub_df)) 0.5 * abs(as.numeric(sub_df$ci_upper) - as.numeric(sub_df$ci_lower)) else if ("err" %in% names(sub_df)) abs(as.numeric(sub_df$err)) else rep(1, n_obs)',
    '        t_q <- ifelse(n_vec > 1, qt(0.975, df = pmax(1, n_vec - 1)), 1.959963984540054)',
    '        sd_vec <- (hw / t_q) * sqrt(n_vec)',
    '      }',
    '    } else {',
    '      ux <- unique(x)',
    '      for (xv in ux) {',
    '        idx <- which(x == xv)',
    '        if (length(idx) >= 2L) {',
    '          s_x <- stats::sd(y[idx])',
    '          if (is.finite(s_x) && s_x > 0) sd_vec[idx] <- s_x',
    '        }',
    '      }',
    '    }',
    '    safe_sd <- pmax(ifelse(is.finite(sd_vec) & sd_vec > 0, sd_vec, 1), 1e-30)',
    '    return(n_vec / (safe_sd^2))',
    '  }',
    '  rep(1, length(y))',
    '}',
    'estimate_x_cross_r <- function(x, y) {',
    '  ux <- sort(unique(x))',
    '  by <- vapply(ux, function(v) mean(y[x == v]), numeric(1))',
    '  ym <- 0.5 * (min(y) + max(y))',
    '  if (length(ux) >= 2) {',
    '    for (k in seq_len(length(ux) - 1)) {',
    '      if ((by[k] - ym) * (by[k + 1] - ym) <= 0 && by[k] != by[k + 1]) {',
    '        return(ux[k] + ((ym - by[k]) / (by[k + 1] - by[k])) * (ux[k + 1] - ux[k]))',
    '      }',
    '    }',
    '  }',
    '  ux[which.min(abs(by - ym))]',
    '}',
    'fit_nl_multistart_r <- function(model_fn, x, y, starts, lower, upper, w = rep(1, length(y)), fixed_vals = rep(NA_real_, length(lower)), robust_loss = "none") {',
    '  p_total <- length(lower)',
    '  is_fixed <- is.finite(fixed_vals)',
    '  free_idx <- which(!is_fixed)',
    '  expand_par <- function(free_p) {',
    '    full <- fixed_vals',
    '    if (length(free_idx) > 0L) full[free_idx] <- free_p',
    '    full',
    '  }',
    '  if (length(free_idx) == 0L) {',
    '    pred <- model_fn(x, fixed_vals)',
    '    ss <- if (any(!is.finite(pred))) 1e300 else sum(w * (y - pred)^2)',
    '    return(list(par = fixed_vals, value = ss, weights = w, free_idx = integer(0)))',
    '  }',
    '  lb_f <- lower[free_idx]; ub_f <- upper[free_idx]',
    '  run_weighted <- function(w_cur, st_list) {',
    '    sse_fn <- function(free_p) {',
    '      pred <- model_fn(x, expand_par(free_p))',
    '      if (any(!is.finite(pred))) return(1e300)',
    '      sum(w_cur * (y - pred)^2)',
    '    }',
    '    best <- NULL',
    '    for (st_full in st_list) {',
    '      st <- pmin(pmax(st_full[free_idx], lb_f), ub_f)',
    '      ps <- pmax(abs(st), 0.1)',
    '      fit <- tryCatch(',
    '        optim(st, sse_fn, method = "L-BFGS-B", lower = lb_f, upper = ub_f,',
    '              control = list(maxit = 2000, factr = 1e-12, pgtol = 1e-12, parscale = ps)),',
    '        error = function(e) NULL',
    '      )',
    '      if (!is.null(fit) && is.finite(fit$value) && fit$value < 1e290) {',
    '        ps2 <- pmax(abs(fit$par), 0.1)',
    '        fit2 <- tryCatch(',
    '          optim(fit$par, sse_fn, method = "L-BFGS-B", lower = lb_f, upper = ub_f,',
    '                control = list(maxit = 2000, factr = 1e-14, pgtol = 1e-14, parscale = ps2)),',
    '          error = function(e) fit',
    '        )',
    '        if (is.finite(fit2$value) && fit2$value <= fit$value) fit <- fit2',
    '        if (all(fit$par > lb_f + 1e-6 & fit$par < ub_f - 1e-6)) {',
    '          fit3 <- tryCatch(',
    '            optim(fit$par, sse_fn, method = "BFGS", control = list(maxit = 1000, reltol = 1e-14, parscale = ps2)),',
    '            error = function(e) fit',
    '          )',
    '          if (is.finite(fit3$value) && fit3$value < fit$value && all(fit3$par >= lb_f & fit3$par <= ub_f)) fit <- fit3',
    '        }',
    '        if (is.null(best) || fit$value < best$value) best <- fit',
    '      }',
    '    }',
    '    best',
    '  }',
    '  best <- run_weighted(w, starts)',
    '  if (is.null(best)) return(NULL)',
    '  eff_w <- w',
    '  if (robust_loss %in% c("lorentzian", "huber", "tukey") && length(y) > length(free_idx)) {',
    '    cur_par <- expand_par(best$par)',
    '    n_obs <- length(y); df_r <- max(1L, n_obs - length(free_idx))',
    '    y_scale <- max(abs(y) * sqrt(pmax(w, 0)), na.rm = TRUE)',
    '    for (outer_it in seq_len(20L)) {',
    '      res_w <- abs((y - model_fn(x, cur_par)) * sqrt(pmax(w, 0)))',
    '      p68 <- as.numeric(stats::quantile(res_w, probs = 0.6826894921370858, type = 7, names = FALSE))',
    '      rsdr <- p68 * (n_obs / df_r)',
    '      sc <- max(rsdr, max(1e-300, max(y_scale, max(res_w)) * 1e-12))',
    '      u <- res_w / sc',
    '      w_rob <- if (robust_loss == "lorentzian") 1 / (1 + u * u) else if (robust_loss == "huber") ifelse(u <= 1.345, 1, 1.345 / u) else ifelse(u >= 4.685, 1e-12, pmax((1 - (u / 4.685)^2)^2, 1e-12))',
    '      eff_w <- w * w_rob',
    '      step_fit <- run_weighted(eff_w, list(cur_par))',
    '      if (is.null(step_fit)) break',
    '      next_par <- expand_par(step_fit$par)',
    '      rel_chg <- max(abs(next_par - cur_par) / pmax(abs(cur_par), 1.0))',
    '      cur_par <- next_par; best <- step_fit',
    '      if (rel_chg < 1e-9) break',
    '    }',
    '    return(list(par = cur_par, value = sum(eff_w * (y - model_fn(x, cur_par))^2), weights = eff_w, free_idx = free_idx))',
    '  }',
    '  full_par <- expand_par(best$par)',
    '  list(par = full_par, value = best$value, weights = eff_w, free_idx = free_idx)',
    '}',
    'wald_se_r <- function(model_fn, x, y, par_hat, w = rep(1, length(y)), fixed_vals = rep(NA_real_, length(par_hat))) {',
    '  n <- length(x); p_all <- length(par_hat)',
    '  free_idx <- which(!is.finite(fixed_vals))',
    '  p <- length(free_idx); df <- n - p',
    '  out <- rep(NA_real_, p_all)',
    '  if (p == 0L || df <= 0L) return(out)',
    '  sw <- sqrt(w)',
    '  ss <- sum(w * (y - model_fn(x, par_hat))^2)',
    '  mse <- ss / df',
    '  J <- matrix(0, nrow = n, ncol = p)',
    '  for (k in seq_len(p)) {',
    '    j <- free_idx[k]',
    '    h <- 1e-6 * max(abs(par_hat[j]), 1.0)',
    '    p_hi <- par_hat; p_hi[j] <- p_hi[j] + h',
    '    p_lo <- par_hat; p_lo[j] <- p_lo[j] - h',
    '    J[, k] <- sw * (model_fn(x, p_hi) - model_fn(x, p_lo)) / (2 * h)',
    '  }',
    '  cov_m <- tryCatch(mse * solve(crossprod(J)), error = function(e) NULL)',
    '  if (is.null(cov_m)) return(out)',
    '  d <- diag(cov_m)',
    '  out[free_idx] <- ifelse(is.finite(d) & d >= 0, sqrt(d), NA_real_)',
    '  out',
    '}',
    'profile_ci_r <- function(model_fn, x, y, par_hat, se_hat, param_idx, lower, upper, alpha = 0.05, w = rep(1, length(y)), fixed_vals = rep(NA_real_, length(par_hat))) {',
    '  # Exact asymmetrical F-threshold profile-likelihood CI (matching SigCurve & Prism):',
    '  #   SS_profile(theta_j) = SS_min * (1 + F_{1, df, 1 - alpha} / df)',
    '  est <- par_hat[param_idx]',
    '  if (is.finite(fixed_vals[param_idx])) return(list(lower = est, upper = est, waldLower = est, waldUpper = est))',
    '  free_all <- which(!is.finite(fixed_vals))',
    '  n <- length(x); p <- length(free_all); df <- n - p',
    '  se <- if (length(se_hat) >= param_idx) se_hat[param_idx] else NA_real_',
    '  t_crit <- if (df > 0) qt(1 - alpha / 2, df) else NA_real_',
    '  w_lo <- if (is.finite(se) && is.finite(t_crit)) est - t_crit * se else NA_real_',
    '  w_hi <- if (is.finite(se) && is.finite(t_crit)) est + t_crit * se else NA_real_',
    '  ss_min <- sum(w * (y - model_fn(x, par_hat))^2)',
    '  if (df <= 0 || !is.finite(ss_min)) return(list(lower = NA_real_, upper = NA_real_, waldLower = w_lo, waldUpper = w_hi))',
    '  if (ss_min <= 1e-30) return(list(lower = est, upper = est, waldLower = est, waldUpper = est))',
    '  ss_target <- ss_min * (1 + qf(1 - alpha, 1, df) / df)',
    '  nuis_idx <- setdiff(free_all, param_idx)',
    '  best_nuis <- par_hat[nuis_idx]',
    '  n_lb <- lower[nuis_idx]; n_ub <- upper[nuis_idx]',
    '  eval_prof <- function(val, warm) {',
    '    if (length(nuis_idx) == 0) {',
    '      full <- par_hat; full[param_idx] <- val',
    '      pred <- model_fn(x, full)',
    '      ss <- if (any(!is.finite(pred))) Inf else sum(w * (y - pred)^2)',
    '      return(list(ss = ss, par = warm))',
    '    }',
    '    fn <- function(nuis) {',
    '      full <- par_hat; full[param_idx] <- val; full[nuis_idx] <- nuis',
    '      pred <- model_fn(x, full)',
    '      if (any(!is.finite(pred))) return(1e300)',
    '      sum(w * (y - pred)^2)',
    '    }',
    '    best_ss <- Inf; best_par <- best_nuis',
    '    for (st in list(pmin(pmax(warm, n_lb), n_ub), pmin(pmax(best_nuis, n_lb), n_ub))) {',
    '      ps <- pmax(abs(st), 0.1)',
    '      res <- tryCatch(',
    '        optim(st, fn, method = "L-BFGS-B", lower = n_lb, upper = n_ub,',
    '              control = list(maxit = 600, factr = 1e-12, pgtol = 1e-12, parscale = ps)),',
    '        error = function(e) NULL',
    '      )',
    '      if (!is.null(res) && is.finite(res$value) && res$value < 1e290 && res$value < best_ss) {',
    '        best_ss <- res$value; best_par <- res$par',
    '      }',
    '    }',
    '    if (is.finite(best_ss)) list(ss = best_ss, par = best_par) else list(ss = Inf, par = warm)',
    '  }',
    '  scale <- max(abs(est), if (is.finite(se) && se > 0) se else 0, 1e-6)',
    '  init_step <- if (is.finite(se) && se > 0) min(max(0.35 * se, 1e-6 * scale), 5 * scale) else 0.05 * scale',
    '  max_exc <- max(1e5 * scale, if (is.finite(se) && se > 0) 500 * se else 1e5 * scale)',
    '  delta_ss <- max(ss_target - ss_min, 1e-30)',
    '  trace <- function(dir) {',
    '    hard <- if (dir < 0) lower[param_idx] else upper[param_idx]',
    '    if (is.finite(hard) && dir * (hard - est) <= 1e-12 * max(abs(hard), scale)) return(NA_real_)',
    '    prev_v <- est; prev_ss <- ss_min; prev_nuis <- best_nuis',
    '    step <- init_step; flat <- 0L',
    '    for (it in seq_len(40)) {',
    '      trial_v <- prev_v + dir * step',
    '      hit_b <- FALSE',
    '      if (is.finite(hard) && dir * (trial_v - hard) >= 0) { trial_v <- hard; hit_b <- TRUE }',
    '      if (abs(trial_v - est) > max_exc) trial_v <- est + dir * max_exc',
    '      out <- eval_prof(trial_v, prev_nuis)',
    '      if (!is.finite(out$ss)) {',
    '        sub_s <- 0.5 * (trial_v - prev_v); rec <- FALSE',
    '        for (bt in seq_len(10)) {',
    '          cand <- prev_v + sub_s; out2 <- eval_prof(cand, prev_nuis)',
    '          if (is.finite(out2$ss)) { trial_v <- cand; out <- out2; hit_b <- FALSE; rec <- TRUE; break }',
    '          sub_s <- sub_s * 0.5',
    '        }',
    '        if (!rec) return(NA_real_)',
    '      }',
    '      if (out$ss >= ss_target) {',
    '        # Use interior bracket nuisance (prev_nuis) + best_nuis; never let extreme outer endpoint poison uniroot!',
    '        anchor_nuis <- prev_nuis',
    '        obj <- function(v) eval_prof(v, anchor_nuis)$ss - ss_target',
    '        lo_v <- min(prev_v, trial_v); hi_v <- max(prev_v, trial_v)',
    '        return(tryCatch(uniroot(obj, c(lo_v, hi_v), tol = 1e-8)$root, error = function(e) 0.5 * (lo_v + hi_v)))',
    '      }',
    '      if (hit_b || abs(trial_v - est) >= max_exc * (1 - 1e-9)) return(NA_real_)',
    '      if (abs(trial_v - est) > 20 * scale && (out$ss - prev_ss) / delta_ss < 1e-6) {',
    '        flat <- flat + 1L; if (flat >= 4L) return(NA_real_)',
    '      } else flat <- 0L',
    '      prev_v <- trial_v; prev_ss <- out$ss; prev_nuis <- out$par',
    '      step <- step * 1.8',
    '    }',
    '    NA_real_',
    '  }',
    '  list(lower = trace(-1), upper = trace(1), waldLower = w_lo, waldUpper = w_hi)',
    '}',
  ];
}

function buildNlConstraintPatchR(
  paramNames: readonly string[],
  constraints: Record<string, { mode: string; value?: number; min?: number; max?: number; initialGuess?: number }> | undefined,
): string[] {
  const p = paramNames.length;
  const fixedArr: (number | null)[] = Array.from({ length: p }, () => null);
  const patchLines: string[] = [];
  if (constraints) {
    for (let i = 0; i < p; i++) {
      const c = constraints[paramNames[i]!];
      if (!c) continue;
      const idx = i + 1;
      if (c.mode === 'fixed' && typeof c.value === 'number' && Number.isFinite(c.value)) {
        fixedArr[i] = c.value;
        patchLines.push(`    lb[${idx}] <- ${c.value}; ub[${idx}] <- ${c.value}`);
      } else if (c.mode === 'bounded') {
        if (typeof c.min === 'number' && Number.isFinite(c.min)) {
          patchLines.push(`    lb[${idx}] <- max(lb[${idx}], ${c.min})`);
        }
        if (typeof c.max === 'number' && Number.isFinite(c.max)) {
          patchLines.push(`    ub[${idx}] <- min(ub[${idx}], ${c.max})`);
        }
      }
      if (typeof c.initialGuess === 'number' && Number.isFinite(c.initialGuess)) {
        patchLines.push(`    starts <- lapply(starts, function(st) { st[${idx}] <- ${c.initialGuess}; st })`);
      }
    }
  }
  return [
    `    fixed_vals <- ${rVecNum(fixedArr)}`,
    ...patchLines,
  ];
}

function buildAnalysisBlockR(table: DataTable, analysis?: AnalysisNode): string[] {
  const lines: string[] = ['', '# --- Statistical Analysis ---', 'parity_summary <- list()'];
  const spec = analysis?.spec;

  if (table.kind === 'xy') {
    if (!spec) {
      lines.push(
        'pred_grid <- data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series)))',
        'message("No analysis exported for this XY table. Plot only.")',
      );
      return lines;
    }
    if (spec.kind !== 'nonlinear_regression') {
      lines.push(
        'pred_grid <- data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series)))',
        `message(${rStr(`XY analysis (${spec.kind}) is not fitted as a curve by the R exporter. Plot only.`)})`,
      );
      return lines;
    }

    const eqId = toSchemaEquationId(spec.equationId);
    const alpha = spec.alpha ?? 0.05;
    const ciPct = formatCiPctR(alpha);
    const weighting = spec.weighting ?? 'none';
    const robustLoss = spec.robustLoss ?? (spec.routQPercent !== undefined ? 'lorentzian' : 'none');
    const subcolFmt = table.subcolumnFormat ?? 'replicates';
    const constraints = spec.constraints;
    const hasFixedOrBounded = Boolean(
      constraints &&
        Object.values(constraints).some((c) => c && (c.mode === 'fixed' || c.mode === 'bounded')),
    );

    if (eqId === 'linear') {
      lines.push(
        ...emitProfileLikelihoodHelpersR(),
        '# Simple linear regression (Y = Slope * X + YIntercept)',
        'fit_records <- list()',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s & is.finite(df$x) & is.finite(df$y), , drop = FALSE]',
        '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        '  if (nrow(sub) >= 2 && length(unique(sub$x)) >= 2) {',
        `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)}, sub_df = sub, subcol_fmt = ${rStr(subcolFmt)})`,
        ...(hasFixedOrBounded || robustLoss !== 'none'
          ? [
              '    model_fn <- function(x, p) p[1] * x + p[2]',
              '    lm0 <- lm(y ~ x, data = sub, weights = w)',
              '    c0 <- coef(lm0)',
              '    starts <- list(c(unname(c0[2]), unname(c0[1])))',
              '    lb <- c(-Inf, -Inf); ub <- c(Inf, Inf)',
              ...buildNlConstraintPatchR(['Slope', 'YIntercept'], constraints),
              `    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, lb, ub, w, fixed_vals = fixed_vals, robust_loss = ${rStr(robustLoss)})`,
              '    if (!is.null(fit_s)) {',
              '      w_eff <- fit_s$weights',
              '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w_eff, fixed_vals = fixed_vals)',
              '      slope <- fit_s$par[1]; y_int <- fit_s$par[2]',
              '      ssr <- sum(w_eff * (sub$y - model_fn(sub$x, fit_s$par))^2)',
              '      y_bar_w <- sum(w_eff * sub$y) / sum(w_eff)',
              '      sst <- sum(w_eff * (sub$y - y_bar_w)^2)',
              '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
              '      df_res <- max(0L, nrow(sub) - length(fit_s$free_idx))',
              '      syx <- if (df_res > 0) sqrt(ssr / df_res) else NA_real_',
              '      x_int <- if (is.finite(slope) && abs(slope) > 1e-15) -y_int / slope else NA_real_',
              `      ci_sl <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, 1L, lb, ub, alpha = ${alpha}, w = w_eff, fixed_vals = fixed_vals)`,
              `      ci_in <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, 2L, lb, ub, alpha = ${alpha}, w = w_eff, fixed_vals = fixed_vals)`,
              '      p_out <- list(',
              '        Slope = list(value = slope, se = se_s[1], ciLower = ci_sl$lower, ciUpper = ci_sl$upper, profileCiLower = ci_sl$lower, profileCiUpper = ci_sl$upper, waldCiLower = ci_sl$waldLower, waldCiUpper = ci_sl$waldUpper),',
              '        YIntercept = list(value = y_int, se = se_s[2], ciLower = ci_in$lower, ciUpper = ci_in$upper, profileCiLower = ci_in$lower, profileCiUpper = ci_in$upper, waldCiLower = ci_in$waldLower, waldCiUpper = ci_in$waldUpper)',
              '      )',
              '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, syx = syx, df = df_res, xIntercept = x_int, parameters = p_out)',
              '      cat(sprintf("Series %s linear fit: Y = %.6g * X + %.6g, R2 = %.5f\\n", s, slope, y_int, r2))',
              '      return(data.frame(x = x_seq, y_fit = y_int + slope * x_seq, series = factor(s, levels = levels(df$series))))',
              '    }',
            ]
          : [
              '    fit_lm <- lm(y ~ x, data = sub, weights = w)',
              '    sm_lm <- summary(fit_lm)',
              '    print(sm_lm)',
              '    coefs <- coef(fit_lm)',
              '    y_int <- unname(coefs[1]); slope <- unname(coefs[2])',
              `    ci_mat <- suppressWarnings(confint(fit_lm, level = ${1 - alpha}))`,
              '    se_int <- if (nrow(sm_lm$coefficients) >= 1) sm_lm$coefficients[1, "Std. Error"] else NA_real_',
              '    se_slope <- if (nrow(sm_lm$coefficients) >= 2) sm_lm$coefficients[2, "Std. Error"] else NA_real_',
              '    p_slope <- if (nrow(sm_lm$coefficients) >= 2) sm_lm$coefficients[2, "Pr(>|t|)"] else NA_real_',
              '    ssr <- sum(w * residuals(fit_lm)^2)',
              '    y_bar_w <- sum(w * sub$y) / sum(w)',
              '    sst <- sum(w * (sub$y - y_bar_w)^2)',
              '    r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
              '    df_res <- df.residual(fit_lm)',
              '    syx <- if (df_res > 0) sqrt(ssr / df_res) else NA_real_',
              '    x_int <- if (is.finite(slope) && abs(slope) > 1e-15) -y_int / slope else NA_real_',
              '    p_out <- list(',
              '      Slope = list(value = slope, se = se_slope, ciLower = unname(ci_mat[2, 1]), ciUpper = unname(ci_mat[2, 2]), profileCiLower = unname(ci_mat[2, 1]), profileCiUpper = unname(ci_mat[2, 2]), waldCiLower = unname(ci_mat[2, 1]), waldCiUpper = unname(ci_mat[2, 2])),',
              '      YIntercept = list(value = y_int, se = se_int, ciLower = unname(ci_mat[1, 1]), ciUpper = unname(ci_mat[1, 2]), profileCiLower = unname(ci_mat[1, 1]), profileCiUpper = unname(ci_mat[1, 2]), waldCiLower = unname(ci_mat[1, 1]), waldCiUpper = unname(ci_mat[1, 2]))',
              '    )',
              '    fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, syx = syx, df = df_res, xIntercept = x_int, slopePValue = p_slope, parameters = p_out)',
              '    cat(sprintf("Series %s linear fit: Y = %.6g * X + %.6g, R2 = %.5f, p(slope) = %.6g\\n", s, slope, y_int, r2, p_slope))',
              '    return(data.frame(x = x_seq, y_fit = y_int + slope * x_seq, series = factor(s, levels = levels(df$series))))',
            ]),
        '  }',
        '  data.frame(x = x_seq, y_fit = rep(mean(sub$y), length(x_seq)), series = factor(s, levels = levels(df$series)))',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
        'parity_summary <- list(analysisKind = "nonlinear_regression", equationId = "linear", fits = fit_records)',
      );
      return lines;
    }

    if (eqId === 'deming') {
      const lambda = spec.demingVarianceRatio ?? 1.0;
      lines.push(
        `# Deming Type II Linear Regression (variance ratio lambda = sigma_y^2 / sigma_x^2 = ${lambda}, Linnet jackknife SEs)`,
        'deming_core_r <- function(x, y, lambda = 1.0) {',
        '  mx <- mean(x); my <- mean(y)',
        '  dx <- x - mx; dy <- y - my',
        '  sxx <- sum(dx * dx); syy <- sum(dy * dy); sxy <- sum(dx * dy)',
        '  d <- syy - lambda * sxx',
        '  if (abs(sxy) <= 1e-300) {',
        '    slope <- if (d > 0) Inf else 0',
        '  } else {',
        '    disc <- sqrt(d * d + 4 * lambda * sxy * sxy)',
        '    slope <- if (d >= 0) (d + disc) / (2 * sxy) else (2 * lambda * sxy) / (disc - d)',
        '  }',
        '  intercept <- if (is.finite(slope)) my - slope * mx else NA_real_',
        '  ss_w <- if (is.finite(slope)) max(0, (syy - 2 * slope * sxy + slope * slope * sxx) / (slope * slope + lambda)) else NA_real_',
        '  list(slope = slope, intercept = intercept, sxx = sxx, syy = syy, sxy = sxy, ssWeighted = ss_w)',
        '}',
        'deming_fit_r <- function(x, y, lambda = 1.0, alpha = 0.05) {',
        '  ok <- is.finite(x) & is.finite(y)',
        '  x <- x[ok]; y <- y[ok]; n <- length(x)',
        '  if (n < 3L) return(NULL)',
        '  core <- deming_core_r(x, y, lambda)',
        '  slope <- core$slope; intercept <- core$intercept',
        '  df_d <- n - 2L; denom <- slope * slope + lambda; ss_w <- core$ssWeighted',
        '  sigma_x <- sqrt(max(0, ss_w / df_d)); sigma_y <- sqrt(max(0, lambda * ss_w / df_d))',
        '  syx <- sqrt(max(0, (ss_w * denom) / df_d))',
        '  r_val <- if (core$sxx > 0 && core$syy > 0) core$sxy / sqrt(core$sxx * core$syy) else 0',
        '  jb <- numeric(n); ja <- numeric(n)',
        '  for (i in seq_len(n)) {',
        '    sf <- deming_core_r(x[-i], y[-i], lambda)',
        '    jb[i] <- sf$slope; ja[i] <- sf$intercept',
        '  }',
        '  fac <- (n - 1) / n',
        '  slope_se <- sqrt(max(0, fac * sum((jb - mean(jb))^2)))',
        '  int_se <- sqrt(max(0, fac * sum((ja - mean(ja))^2)))',
        '  t_crit <- qt(1 - 0.5 * alpha, df = df_d)',
        '  slope_ci <- c(slope - t_crit * slope_se, slope + t_crit * slope_se)',
        '  int_ci <- c(intercept - t_crit * int_se, intercept + t_crit * int_se)',
        '  x_int <- if (is.finite(slope) && abs(slope) > 1e-15) -intercept / slope else NA_real_',
        '  list(n = n, df = df_d, lambda = lambda, slope = slope, slopeSE = slope_se, slopeCI = slope_ci, intercept = intercept, interceptSE = int_se, interceptCI = int_ci, xIntercept = x_int, sigmaX = sigma_x, sigmaY = sigma_y, ssWeighted = ss_w, syx = syx, rSquared = r_val * r_val)',
        '}',
        'fit_records <- list()',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s & is.finite(df$x) & is.finite(df$y), , drop = FALSE]',
        '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        `  dm <- deming_fit_r(sub$x, sub$y, lambda = ${lambda}, alpha = ${alpha})`,
        '  if (!is.null(dm)) {',
        '    p_out <- list(',
        '      Slope = list(value = dm$slope, se = dm$slopeSE, ciLower = dm$slopeCI[1], ciUpper = dm$slopeCI[2], profileCiLower = dm$slopeCI[1], profileCiUpper = dm$slopeCI[2], waldCiLower = dm$slopeCI[1], waldCiUpper = dm$slopeCI[2]),',
        '      YIntercept = list(value = dm$intercept, se = dm$interceptSE, ciLower = dm$interceptCI[1], ciUpper = dm$interceptCI[2], profileCiLower = dm$interceptCI[1], profileCiUpper = dm$interceptCI[2], waldCiLower = dm$interceptCI[1], waldCiUpper = dm$interceptCI[2])',
        '    )',
        '    fit_records[[length(fit_records) + 1]] <<- list(series = s, lambda = dm$lambda, rSquared = dm$rSquared, ssr = dm$ssWeighted, syx = dm$syx, df = dm$df, xIntercept = dm$xIntercept, sigmaX = dm$sigmaX, sigmaY = dm$sigmaY, parameters = p_out)',
        `    cat(sprintf("Series %s Deming fit (lambda=%.4g): Slope = %.6g (SE=%.4g, ${ciPct}%% CI [%.4g, %.4g]), YIntercept = %.6g (SE=%.4g, ${ciPct}%% CI [%.4g, %.4g])\\n", s, dm$lambda, dm$slope, dm$slopeSE, dm$slopeCI[1], dm$slopeCI[2], dm$intercept, dm$interceptSE, dm$interceptCI[1], dm$interceptCI[2]))`,
        '    return(data.frame(x = x_seq, y_fit = dm$intercept + dm$slope * x_seq, series = factor(s, levels = levels(df$series))))',
        '  }',
        '  data.frame(x = x_seq, y_fit = rep(mean(sub$y), length(x_seq)), series = factor(s, levels = levels(df$series)))',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
        `parity_summary <- list(analysisKind = "nonlinear_regression", equationId = "deming", lambda = ${lambda}, fits = fit_records)`,
      );
      return lines;
    }

    if (eqId === 'passing_bablok') {
      lines.push(
        '# Passing-Bablok (1983) Nonparametric Method-Comparison Regression + CUSUM Linearity Test',
        'kolmogorov_survival_r <- function(x) {',
        '  if (!(x > 0)) return(1.0)',
        '  if (x > 5) return(0.0)',
        '  k <- seq_len(100)',
        '  terms <- exp(-2 * k * k * x * x)',
        '  signs <- ifelse(k %% 2L == 1L, 1, -1)',
        '  max(0, min(1, 2 * sum(signs * terms)))',
        '}',
        'passing_bablok_fit_r <- function(x, y, alpha = 0.05) {',
        '  ok <- is.finite(x) & is.finite(y)',
        '  x <- x[ok]; y <- y[ok]; n <- length(x)',
        '  if (n < 3L) return(NULL)',
        '  ord <- order(x, y); xs <- x[ord]; ys <- y[ord]',
        '  slopes <- numeric(0); offset_k <- 0L',
        '  for (i in seq_len(n - 1L)) {',
        '    dx <- xs[(i + 1L):n] - xs[i]',
        '    dy <- ys[(i + 1L):n] - ys[i]',
        '    keep <- !(dx == 0 & dy == 0)',
        '    if (!any(keep)) next',
        '    dx <- dx[keep]; dy <- dy[keep]',
        '    s_ij <- ifelse(dx == 0, ifelse(dy > 0, Inf, -Inf), dy / dx)',
        '    s_ij <- s_ij[s_ij != -1]',
        '    if (length(s_ij) == 0L) next',
        '    offset_k <- offset_k + sum(s_ij < -1)',
        '    slopes <- c(slopes, s_ij)',
        '  }',
        '  N <- length(slopes)',
        '  if (N == 0L) return(NULL)',
        '  slopes <- sort(slopes)',
        '  if (N %% 2L == 1L) {',
        '    idx <- min(N, max(1L, (N + 1L) %/% 2L + offset_k))',
        '    slope <- slopes[idx]',
        '  } else {',
        '    idx1 <- min(N, max(1L, N %/% 2L + offset_k))',
        '    idx2 <- min(N, max(1L, N %/% 2L + 1L + offset_k))',
        '    slope <- 0.5 * (slopes[idx1] + slopes[idx2])',
        '  }',
        '  z_crit <- qnorm(1 - 0.5 * alpha)',
        '  c_gamma <- z_crit * sqrt((n * (n - 1) * (2 * n + 5)) / 18)',
        '  m1 <- as.integer(floor((N - c_gamma) / 2 + 0.5))',
        '  m2 <- N - m1 + 1L',
        '  idx_lo <- m1 + offset_k; idx_hi <- m2 + offset_k',
        '  slope_lo <- if (idx_lo >= 1L && idx_lo <= N && is.finite(slopes[idx_lo])) slopes[idx_lo] else NA_real_',
        '  slope_hi <- if (idx_hi >= 1L && idx_hi <= N && is.finite(slopes[idx_hi])) slopes[idx_hi] else NA_real_',
        '  intercept <- median(y - slope * x)',
        '  int_lo <- NA_real_; int_hi <- NA_real_',
        '  if (is.finite(slope_lo) && is.finite(slope_hi)) {',
        '    a1 <- median(y - slope_hi * x); a2 <- median(y - slope_lo * x)',
        '    int_lo <- min(a1, a2); int_hi <- max(a1, a2)',
        '  }',
        '  fitted_y <- intercept + slope * x',
        '  resids <- y - fitted_y',
        '  ssr <- sum(resids^2); df_pb <- max(n - 2L, 0L)',
        '  syx <- if (df_pb > 0L) sqrt(ssr / df_pb) else NA_real_',
        '  eps_line <- 1e-12 * max(1, abs(intercept))',
        '  n_above <- sum(resids > eps_line); n_below <- sum(resids < -eps_line)',
        '  h_stat <- 0; cusum_p <- 1',
        '  if (n_above > 0L && n_below > 0L && is.finite(slope) && abs(slope) > 1e-15) {',
        '    pos_s <- sqrt(n_below / n_above); neg_s <- -sqrt(n_above / n_below)',
        '    scores <- ifelse(resids > eps_line, pos_s, ifelse(resids < -eps_line, neg_s, 0))',
        '    dists <- (y + x / slope - intercept) / sqrt(1 + 1 / (slope * slope))',
        '    ord_d <- order(dists)',
        '    h_stat <- max(abs(cumsum(scores[ord_d]))) / sqrt(n_above + n_below)',
        '    cusum_p <- kolmogorov_survival_r(h_stat)',
        '  }',
        '  list(n = n, validSlopeCount = N, offsetK = offset_k, df = df_pb, ssr = ssr, syx = syx, slope = slope, slopeCI = c(slope_lo, slope_hi), intercept = intercept, interceptCI = c(int_lo, int_hi), cusumH = h_stat, cusumPValue = cusum_p)',
        '}',
        'fit_records <- list()',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s & is.finite(df$x) & is.finite(df$y), , drop = FALSE]',
        '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        `  pb <- passing_bablok_fit_r(sub$x, sub$y, alpha = ${alpha})`,
        '  if (!is.null(pb)) {',
        '    p_out <- list(',
        '      Slope = list(value = pb$slope, ciLower = pb$slopeCI[1], ciUpper = pb$slopeCI[2], profileCiLower = pb$slopeCI[1], profileCiUpper = pb$slopeCI[2]),',
        '      YIntercept = list(value = pb$intercept, ciLower = pb$interceptCI[1], ciUpper = pb$interceptCI[2], profileCiLower = pb$interceptCI[1], profileCiUpper = pb$interceptCI[2])',
        '    )',
        '    fit_records[[length(fit_records) + 1]] <<- list(series = s, nPoints = pb$n, validSlopeCount = pb$validSlopeCount, offsetK = pb$offsetK, ssr = pb$ssr, syx = pb$syx, df = pb$df, cusumH = pb$cusumH, cusumPValue = pb$cusumPValue, parameters = p_out)',
        `    cat(sprintf("Series %s Passing-Bablok fit: Slope = %.6g (${ciPct}%% CI [%.4g, %.4g]), YIntercept = %.6g (${ciPct}%% CI [%.4g, %.4g]), CUSUM H = %.4f (p = %.4g)\\n", s, pb$slope, pb$slopeCI[1], pb$slopeCI[2], pb$intercept, pb$interceptCI[1], pb$interceptCI[2], pb$cusumH, pb$cusumPValue))`,
        '    return(data.frame(x = x_seq, y_fit = pb$intercept + pb$slope * x_seq, series = factor(s, levels = levels(df$series))))',
        '  }',
        '  data.frame(x = x_seq, y_fit = rep(mean(sub$y), length(x_seq)), series = factor(s, levels = levels(df$series)))',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
        'parity_summary <- list(analysisKind = "nonlinear_regression", equationId = "passing_bablok", fits = fit_records)',
      );
      return lines;
    }

    lines.push(...emitProfileLikelihoodHelpersR());

    if (eqId === 'quadratic' || eqId === 'cubic') {
      const isCubic = eqId === 'cubic';
      const pNames = isCubic ? ['B0', 'B1', 'B2', 'B3'] : ['B0', 'B1', 'B2'];
      const minPts = isCubic ? 4 : 3;
      lines.push(
        `# Polynomial regression (${eqId}: Y = B0 + B1*X + B2*X^2${isCubic ? ' + B3*X^3' : ''})`,
        isCubic
          ? 'model_fn <- function(x, p) p[1] + p[2] * x + p[3] * x^2 + p[4] * x^3'
          : 'model_fn <- function(x, p) p[1] + p[2] * x + p[3] * x^2',
        'fit_records <- list()',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s & is.finite(df$x) & is.finite(df$y), , drop = FALSE]',
        '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        `  if (nrow(sub) >= ${minPts}) {`,
        `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)}, sub_df = sub, subcol_fmt = ${rStr(subcolFmt)})`,
        isCubic
          ? '    lm_init <- lm(y ~ x + I(x^2) + I(x^3), data = sub, weights = w)'
          : '    lm_init <- lm(y ~ x + I(x^2), data = sub, weights = w)',
        '    c0 <- coef(lm_init); c0[!is.finite(c0)] <- 0',
        '    starts <- list(unname(c0))',
        `    lb <- rep(-Inf, ${pNames.length}); ub <- rep(Inf, ${pNames.length})`,
        ...buildNlConstraintPatchR(pNames, constraints),
        `    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, lb, ub, w, fixed_vals = fixed_vals, robust_loss = ${rStr(robustLoss)})`,
        '    if (!is.null(fit_s)) {',
        '      w_eff <- fit_s$weights',
        '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w_eff, fixed_vals = fixed_vals)',
        '      y_bar_w <- sum(w_eff * sub$y) / sum(w_eff)',
        '      ssr <- sum(w_eff * (sub$y - model_fn(sub$x, fit_s$par))^2)',
        '      sst <- sum(w_eff * (sub$y - y_bar_w)^2)',
        '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
        `      pnames <- ${rVecStr(pNames)}`,
        '      p_out <- list()',
        '      for (j in seq_along(pnames)) {',
        `        ci <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, j, lb, ub, alpha = ${alpha}, w = w_eff, fixed_vals = fixed_vals)`,
        '        p_out[[pnames[j]]] <- list(value = fit_s$par[j], se = se_s[j], profileCiLower = ci$lower, profileCiUpper = ci$upper, waldCiLower = ci$waldLower, waldCiUpper = ci$waldUpper)',
        '      }',
        '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, df = max(0L, nrow(sub) - length(fit_s$free_idx)), parameters = p_out)',
        `      cat(sprintf("Series %s ${eqId} fit: R2 = %.5f\\n", s, r2))`,
        '      return(data.frame(x = x_seq, y_fit = model_fn(x_seq, fit_s$par), series = factor(s, levels = levels(df$series))))',
        '    }',
        '  }',
        '  data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series)))',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
        `parity_summary <- list(analysisKind = "nonlinear_regression", equationId = ${rStr(eqId)}, fits = fit_records)`,
      );
      return lines;
    }

    if (eqId === 'michaelis_menten' || eqId === 'one_site_specific') {
      const p1 = eqId === 'michaelis_menten' ? 'Vmax' : 'Bmax';
      const p2 = eqId === 'michaelis_menten' ? 'Km' : 'Kd';
      lines.push(
        `# Nonlinear regression (${eqId}: Y = ${p1} * X / (${p2} + X))`,
        'model_fn <- function(x, p) (p[1] * x) / (p[2] + x)',
        'fit_records <- list()',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s, , drop = FALSE]',
        '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        '  if (nrow(sub) >= 2) {',
        `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)}, sub_df = sub, subcol_fmt = ${rStr(subcolFmt)})`,
        '    pos_x <- sub$x[sub$x > 0]',
        '    km0 <- if (length(pos_x) > 0) median(pos_x) else 1.0',
        '    vm0 <- max(max(sub$y) * 1.1, 1e-6)',
        '    starts <- list(c(vm0, km0), c(vm0, max(km0 * 0.25, 1e-6)), c(vm0, km0 * 3.0))',
        '    lb <- c(0, 0); ub <- c(Inf, Inf)',
        ...buildNlConstraintPatchR([p1, p2], constraints),
        `    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, lb, ub, w, fixed_vals = fixed_vals, robust_loss = ${rStr(robustLoss)})`,
        '    if (!is.null(fit_s)) {',
        '      w_eff <- fit_s$weights',
        '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w_eff, fixed_vals = fixed_vals)',
        '      y_bar_w <- sum(w_eff * sub$y) / sum(w_eff)',
        '      ssr <- sum(w_eff * (sub$y - model_fn(sub$x, fit_s$par))^2)',
        '      sst <- sum(w_eff * (sub$y - y_bar_w)^2)',
        '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
        `      pnames <- c(${rStr(p1)}, ${rStr(p2)})`,
        '      p_out <- list()',
        '      for (j in seq_along(pnames)) {',
        `        ci <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, j, lb, ub, alpha = ${alpha}, w = w_eff, fixed_vals = fixed_vals)`,
        '        p_out[[pnames[j]]] <- list(value = fit_s$par[j], profileCiLower = ci$lower, profileCiUpper = ci$upper, waldCiLower = ci$waldLower, waldCiUpper = ci$waldUpper)',
        '      }',
        '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, df = max(0L, nrow(sub) - length(fit_s$free_idx)), parameters = p_out)',
        `      cat(sprintf("Series %s fit: ${p1} = %.3f, ${p2} = %.4f, R2 = %.5f\\n", s, fit_s$par[1], fit_s$par[2], r2))`,
        '      return(data.frame(x = x_seq, y_fit = model_fn(x_seq, fit_s$par), series = factor(s, levels = levels(df$series))))',
        '    }',
        '  }',
        '  data.frame(x = x_seq, y_fit = approx(sub$x, sub$y, xout = x_seq, rule = 2)$y, series = factor(s, levels = levels(df$series)))',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
        `parity_summary <- list(analysisKind = "nonlinear_regression", equationId = ${rStr(eqId)}, fits = fit_records)`,
      );
      return lines;
    }

    if (eqId === 'one_phase_decay' || eqId === 'one_phase_association') {
      const isAssoc = eqId === 'one_phase_association';
      lines.push(
        isAssoc
          ? '# Nonlinear regression (one_phase_association: Y = Y0 + (Plateau - Y0) * (1 - exp(-K * X)))'
          : '# Nonlinear regression (one_phase_decay: Y = (Y0 - Plateau) * exp(-K * X) + Plateau)',
        isAssoc
          ? 'model_fn <- function(x, p) p[1] + (p[2] - p[1]) * (1 - exp(-p[3] * x))'
          : 'model_fn <- function(x, p) (p[1] - p[2]) * exp(-p[3] * x) + p[2]',
        'fit_records <- list()',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s, , drop = FALSE]',
        '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        '  if (nrow(sub) >= 3) {',
        `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)}, sub_df = sub, subcol_fmt = ${rStr(subcolFmt)})`,
        '    k0 <- log(2) / max(1e-6, median(abs(sub$x)))',
        isAssoc
          ? '    starts <- list(c(min(sub$y), max(sub$y), k0), c(min(sub$y), max(sub$y), k0 * 0.3), c(min(sub$y), max(sub$y), k0 * 3.0))'
          : '    starts <- list(c(max(sub$y), min(sub$y), k0), c(max(sub$y), min(sub$y), k0 * 0.3), c(max(sub$y), min(sub$y), k0 * 3.0))',
        '    lb <- c(-Inf, -Inf, 0); ub <- c(Inf, Inf, Inf)',
        ...buildNlConstraintPatchR(['Y0', 'Plateau', 'K'], constraints),
        `    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, lb, ub, w, fixed_vals = fixed_vals, robust_loss = ${rStr(robustLoss)})`,
        '    if (!is.null(fit_s)) {',
        '      w_eff <- fit_s$weights',
        '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w_eff, fixed_vals = fixed_vals)',
        '      y_bar_w <- sum(w_eff * sub$y) / sum(w_eff)',
        '      ssr <- sum(w_eff * (sub$y - model_fn(sub$x, fit_s$par))^2)',
        '      sst <- sum(w_eff * (sub$y - y_bar_w)^2)',
        '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
        '      pnames <- c("Y0", "Plateau", "K")',
        '      p_out <- list()',
        '      for (j in seq_along(pnames)) {',
        `        ci <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, j, lb, ub, alpha = ${alpha}, w = w_eff, fixed_vals = fixed_vals)`,
        '        p_out[[pnames[j]]] <- list(value = fit_s$par[j], profileCiLower = ci$lower, profileCiUpper = ci$upper, waldCiLower = ci$waldLower, waldCiUpper = ci$waldUpper)',
        '      }',
        '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, df = max(0L, nrow(sub) - length(fit_s$free_idx)), parameters = p_out)',
        '      cat(sprintf("Series %s fit: Y0 = %.2f, Plateau = %.2f, K = %.4f, t1/2 = %.3f, R2 = %.5f\\n", s, fit_s$par[1], fit_s$par[2], fit_s$par[3], log(2) / fit_s$par[3], r2))',
        '      return(data.frame(x = x_seq, y_fit = model_fn(x_seq, fit_s$par), series = factor(s, levels = levels(df$series))))',
        '    }',
        '  }',
        '  data.frame(x = x_seq, y_fit = approx(sub$x, sub$y, xout = x_seq, rule = 2)$y, series = factor(s, levels = levels(df$series)))',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
        `parity_summary <- list(analysisKind = "nonlinear_regression", equationId = ${rStr(eqId)}, fits = fit_records)`,
      );
      return lines;
    }

    if (eqId === 'exponential_growth' || eqId === 'gaussian_peak') {
      const isGauss = eqId === 'gaussian_peak';
      const pNames = isGauss ? ['Amplitude', 'Mean', 'SD'] : ['Y0', 'k'];
      const minPts = isGauss ? 3 : 2;
      lines.push(
        isGauss
          ? '# Nonlinear regression (gaussian_peak: Y = Amplitude * exp(-0.5 * ((X - Mean) / SD)^2))'
          : '# Nonlinear regression (exponential_growth: Y = Y0 * exp(k * X))',
        isGauss
          ? 'model_fn <- function(x, p) p[1] * exp(-0.5 * ((x - p[2]) / p[3])^2)'
          : 'model_fn <- function(x, p) p[1] * exp(pmin(pmax(p[2] * x, -700), 700))',
        'fit_records <- list()',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s, , drop = FALSE]',
        '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        `  if (nrow(sub) >= ${minPts}) {`,
        `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)}, sub_df = sub, subcol_fmt = ${rStr(subcolFmt)})`,
        ...(isGauss
          ? [
              '    pk_i <- which.max(sub$y); amp0 <- sub$y[pk_i]; mu0 <- sub$x[pk_i]; sd0 <- max(1e-6, stats::sd(sub$x) * 0.5)',
              '    starts <- list(c(amp0, mu0, sd0), c(amp0, mu0, sd0 * 0.4), c(amp0, mu0, sd0 * 2.0))',
              '    lb <- c(-Inf, -Inf, 1e-9); ub <- c(Inf, Inf, Inf)',
            ]
          : [
              '    pos_y <- sub$y > 0',
              '    k0 <- if (sum(pos_y) >= 2L) unname(coef(lm(log(sub$y[pos_y]) ~ sub$x[pos_y]))[2]) else 0.1',
              '    y0_est <- if (sum(pos_y) >= 2L) exp(unname(coef(lm(log(sub$y[pos_y]) ~ sub$x[pos_y]))[1])) else max(min(sub$y), 1e-6)',
              '    if (!is.finite(k0)) k0 <- 0.1; if (!is.finite(y0_est)) y0_est <- 1.0',
              '    starts <- list(c(y0_est, k0), c(max(abs(y0_est), 1e-6), 0.1))',
              '    lb <- c(-Inf, -Inf); ub <- c(Inf, Inf)',
            ]),
        ...buildNlConstraintPatchR(pNames, constraints),
        `    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, lb, ub, w, fixed_vals = fixed_vals, robust_loss = ${rStr(robustLoss)})`,
        '    if (!is.null(fit_s)) {',
        '      w_eff <- fit_s$weights',
        '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w_eff, fixed_vals = fixed_vals)',
        '      y_bar_w <- sum(w_eff * sub$y) / sum(w_eff)',
        '      ssr <- sum(w_eff * (sub$y - model_fn(sub$x, fit_s$par))^2)',
        '      sst <- sum(w_eff * (sub$y - y_bar_w)^2)',
        '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
        `      pnames <- ${rVecStr(pNames)}`,
        '      p_out <- list()',
        '      for (j in seq_along(pnames)) {',
        `        ci <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, j, lb, ub, alpha = ${alpha}, w = w_eff, fixed_vals = fixed_vals)`,
        '        p_out[[pnames[j]]] <- list(value = fit_s$par[j], profileCiLower = ci$lower, profileCiUpper = ci$upper, waldCiLower = ci$waldLower, waldCiUpper = ci$waldUpper)',
        '      }',
        '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, df = max(0L, nrow(sub) - length(fit_s$free_idx)), parameters = p_out)',
        `      cat(sprintf("Series %s ${eqId} fit: R2 = %.5f\\n", s, r2))`,
        '      return(data.frame(x = x_seq, y_fit = model_fn(x_seq, fit_s$par), series = factor(s, levels = levels(df$series))))',
        '    }',
        '  }',
        '  data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series)))',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
        `parity_summary <- list(analysisKind = "nonlinear_regression", equationId = ${rStr(eqId)}, fits = fit_records)`,
      );
      return lines;
    }

    const SUPPORTED_DR_EQS = new Set([
      'log_inhibitor_4pl',
      'log_agonist_4pl',
      'log_inhibitor_3pl',
      'log_agonist_3pl',
      'log_inhibitor_4pl_norm',
      'log_agonist_4pl_norm',
      'log_inhibitor_3pl_norm',
      'log_agonist_3pl_norm',
      'agonist_4pl',
      'inhibitor_4pl',
      'asymmetric_5pl',
    ]);

    if (!SUPPORTED_DR_EQS.has(eqId)) {
      lines.push(
        'pred_grid <- data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series)))',
        `# Equation "${rComment(eqId)}" is not supported by the standalone R exporter.`,
        `# Observed data are plotted without fabricating a 4PL curve fit.`,
        `message(${rStr(`Equation "${eqId}" is not supported by the R exporter; plotting observed data without fabricating a 4PL fit.`)})`,
      );
      return lines;
    }

    const isLinearConc4pl = eqId === 'agonist_4pl' || eqId === 'inhibitor_4pl';
    const is5pl = eqId === 'asymmetric_5pl';
    const isAgonist =
      eqId === 'log_agonist_4pl' ||
      eqId === 'log_agonist_3pl' ||
      eqId === 'log_agonist_4pl_norm' ||
      eqId === 'log_agonist_3pl_norm' ||
      eqId === 'agonist_4pl' ||
      is5pl;
    const midpointName = isLinearConc4pl ? (isAgonist ? 'EC50' : 'IC50') : (isAgonist ? 'LogEC50' : 'LogIC50');
    const derivedMidName = isAgonist ? 'EC50' : 'IC50';
    const is3pl = eqId === 'log_inhibitor_3pl' || eqId === 'log_agonist_3pl';
    const isNorm4pl = eqId === 'log_inhibitor_4pl_norm' || eqId === 'log_agonist_4pl_norm';
    const isNorm3pl = eqId === 'log_inhibitor_3pl_norm' || eqId === 'log_agonist_3pl_norm';
    const minPts = is5pl ? 5 : is3pl ? 3 : isNorm4pl ? 2 : isNorm3pl ? 1 : 4;
    const paramNames = is5pl
      ? ['Bottom', 'Top', 'LogEC50', 'HillSlope', 'S']
      : is3pl
        ? ['Bottom', 'Top', midpointName]
        : isNorm4pl
          ? [midpointName, 'HillSlope']
          : isNorm3pl
            ? [midpointName]
            : ['Bottom', 'Top', midpointName, 'HillSlope'];
    const midIdx = paramNames.indexOf(midpointName) + 1;

    if (is5pl) {
      lines.push(
        '# Exact LogEC50-parameterized 5PL (matching SigCurve & Prism; NOT drc::LL.5() LogXb!)',
        '#   X_b = LogEC50 + (1 / HillSlope) * log10(2^(1/S) - 1)',
        'log10_2_inv_s_m1 <- function(s) { t <- log(2) / s; if (t > 35) t / log(10) else log10(expm1(t)) }',
        'model_fn <- function(x, p) {',
        '  s <- p[5]; hill <- p[4]',
        '  if (s <= 0 || abs(hill) < 1e-12) return(rep(NA_real_, length(x)))',
        '  log_xb <- p[3] + log10_2_inv_s_m1(s) / hill',
        '  t <- (log_xb - x) * hill * log(10)',
        '  l1p <- pmax(t, 0) + log1p(exp(-abs(t)))',
        '  p[1] + (p[2] - p[1]) * exp(-s * l1p)',
        '}',
      );
    } else if (isLinearConc4pl) {
      lines.push(
        `# Nonlinear regression (${eqId}, linear concentration X)`,
        isAgonist
          ? 'model_fn <- function(x, p) { if (p[3] <= 0 || p[4] <= 0) return(rep(NA_real_, length(x))); ifelse(x <= 0, p[1], p[1] + (p[2] - p[1]) / (1 + exp(pmin(pmax((log(p[3]) - log(x)) * p[4], -700), 700)))) }'
          : 'model_fn <- function(x, p) { if (p[3] <= 0 || p[4] <= 0) return(rep(NA_real_, length(x))); ifelse(x <= 0, p[2], p[1] + (p[2] - p[1]) / (1 + exp(pmin(pmax((log(x) - log(p[3])) * p[4], -700), 700)))) }',
      );
    } else if (is3pl) {
      const fixedHill = isAgonist ? 1.0 : -1.0;
      lines.push(
        `# Nonlinear regression (${eqId}, HillSlope = ${fixedHill})`,
        `model_fn <- function(x, p) p[1] + (p[2] - p[1]) / (1 + exp(pmin(pmax((p[3] - x) * (${fixedHill}) * log(10), -700), 700)))`,
      );
    } else if (isNorm4pl) {
      lines.push(
        `# Nonlinear regression (${eqId}, Bottom = 0, Top = 100)`,
        'model_fn <- function(x, p) 100 / (1 + exp(pmin(pmax((p[1] - x) * p[2] * log(10), -700), 700)))',
      );
    } else if (isNorm3pl) {
      const fixedHill = isAgonist ? 1.0 : -1.0;
      lines.push(
        `# Nonlinear regression (${eqId}, Bottom = 0, Top = 100, HillSlope = ${fixedHill})`,
        `model_fn <- function(x, p) 100 / (1 + exp(pmin(pmax((p[1] - x) * (${fixedHill}) * log(10), -700), 700)))`,
      );
    } else {
      lines.push(
        `# Nonlinear regression (${eqId})`,
        'model_fn <- function(x, p) p[1] + (p[2] - p[1]) / (1 + exp(pmin(pmax((p[3] - x) * p[4] * log(10), -700), 700)))',
      );
    }

    lines.push(
      ...(!isLinearConc4pl
        ? [
            'if (requireNamespace("drc", quietly = TRUE) && nrow(df) >= 4) {',
            `  # Reference drc::drm fit when installed (note: drc::LL.5 reports inflection Xb, not LogEC50)`,
            `  try({ drc_ref <- drc::drm(y ~ 10^x, curveid = series, data = df, fct = ${is5pl ? 'drc::LL.5()' : 'drc::LL.4()'}); print(summary(drc_ref)) }, silent = TRUE)`,
            '}',
          ]
        : []),
      'fit_records <- list()',
      'pred_list <- lapply(levels(df$series), function(s) {',
      '  sub <- df[df$series == s, , drop = FALSE]',
      '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
      '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
      `  if (nrow(sub) >= ${minPts}) {`,
      `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)}, sub_df = sub, subcol_fmt = ${rStr(subcolFmt)})`,
      '    ord <- order(sub$x)',
      '    en <- max(1L, min(3L, as.integer(ceiling(nrow(sub) * 0.15))))',
      '    sign_h <- if (mean(sub$y[tail(ord, en)]) >= mean(sub$y[head(ord, en)])) 1.0 else -1.0',
      '    xc <- estimate_x_cross_r(sub$x, sub$y)',
      '    qs <- as.numeric(quantile(sub$x, c(0.25, 0.5, 0.75)))',
      '    y_min <- min(sub$y); y_max <- max(sub$y)',
      '    starts <- list()',
      ...(is5pl
        ? [
            '    for (x0 in c(xc, qs)) for (a0 in c(0.35, 1.0, 2.8)) for (h0 in c(1.0 * sign_h, 2.5 * sign_h)) starts[[length(starts) + 1]] <- c(y_min, y_max, x0, h0, a0)',
            '    lb <- c(-Inf, -Inf, -Inf, -Inf, 1e-4); ub <- c(Inf, Inf, Inf, Inf, 1e4)',
          ]
        : isLinearConc4pl
          ? [
              '    pos_x <- sub$x[sub$x > 0]; xc_pos <- max(if (xc > 0) xc else if (length(pos_x) > 0) median(pos_x) else 1.0, 1e-12)',
              '    for (x0 in unique(c(xc_pos, pmax(qs, 1e-12)))) for (h0 in c(0.7, 1.2, 2.5)) starts[[length(starts) + 1]] <- c(y_min, y_max, x0, h0)',
              '    lb <- c(-Inf, -Inf, 1e-15, 1e-6); ub <- c(Inf, Inf, Inf, Inf)',
            ]
          : is3pl
            ? [
                '    for (x0 in c(xc, qs)) starts[[length(starts) + 1]] <- c(y_min, y_max, x0)',
                '    lb <- c(-Inf, -Inf, -Inf); ub <- c(Inf, Inf, Inf)',
              ]
            : isNorm4pl
              ? [
                  '    for (x0 in c(xc, qs)) for (h0 in c(0.6 * sign_h, 1.5 * sign_h, 3.0 * sign_h)) starts[[length(starts) + 1]] <- c(x0, h0)',
                  '    lb <- c(-Inf, -Inf); ub <- c(Inf, Inf)',
                ]
              : isNorm3pl
                ? [
                    '    for (x0 in c(xc, qs)) starts[[length(starts) + 1]] <- c(x0)',
                    '    lb <- c(-Inf); ub <- c(Inf)',
                  ]
                : [
                    '    for (x0 in c(xc, qs)) for (h0 in c(0.6 * sign_h, 1.5 * sign_h, 3.0 * sign_h)) starts[[length(starts) + 1]] <- c(y_min, y_max, x0, h0)',
                    '    lb <- c(-Inf, -Inf, -Inf, -Inf); ub <- c(Inf, Inf, Inf, Inf)',
                  ]),
      ...buildNlConstraintPatchR(paramNames, constraints),
      `    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, lb, ub, w, fixed_vals = fixed_vals, robust_loss = ${rStr(robustLoss)})`,
      '    if (!is.null(fit_s)) {',
      ...(!is5pl && !is3pl && !isNorm4pl && !isNorm3pl && !isLinearConc4pl && !hasFixedOrBounded
        ? [
            '      # Canonicalize unconstrained symmetric 4PL mirror basin so Bottom <= Top',
            '      if (fit_s$par[1] > fit_s$par[2]) {',
            '        fit_s$par <- c(fit_s$par[2], fit_s$par[1], fit_s$par[3], -fit_s$par[4])',
            '      }',
          ]
        : []),
      '      w_eff <- fit_s$weights',
      '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w_eff, fixed_vals = fixed_vals)',
      '      y_bar_w <- sum(w_eff * sub$y) / sum(w_eff)',
      '      ssr <- sum(w_eff * (sub$y - model_fn(sub$x, fit_s$par))^2)',
      '      sst <- sum(w_eff * (sub$y - y_bar_w)^2)',
      '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
      `      pnames <- ${rVecStr(paramNames)}`,
      '      p_out <- list()',
      '      for (j in seq_along(pnames)) {',
      `        ci <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, j, lb, ub, alpha = ${alpha}, w = w_eff, fixed_vals = fixed_vals)`,
      '        p_out[[pnames[j]]] <- list(value = fit_s$par[j], profileCiLower = ci$lower, profileCiUpper = ci$upper, waldCiLower = ci$waldLower, waldCiUpper = ci$waldUpper)',
      '      }',
      '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, df = max(0L, nrow(sub) - length(fit_s$free_idx)), parameters = p_out)',
      `      mid_p <- p_out[[${rStr(midpointName)}]]`,
      isLinearConc4pl
        ? `      cat(sprintf("Series %s fit: ${midpointName} = %.4g, R2 = %.5f; Profile ${ciPct}%% CI = [%.4g, %.4g]\\n", s, fit_s$par[${midIdx}], r2, mid_p$profileCiLower, mid_p$profileCiUpper))`
        : `      cat(sprintf("Series %s fit: ${midpointName} = %.4f (${derivedMidName} = %.3e), R2 = %.5f; Profile ${ciPct}%% CI = [%.4f, %.4f]\\n", s, fit_s$par[${midIdx}], 10^fit_s$par[${midIdx}], r2, mid_p$profileCiLower, mid_p$profileCiUpper))`,
      '      return(data.frame(x = x_seq, y_fit = model_fn(x_seq, fit_s$par), series = factor(s, levels = levels(df$series))))',
      '    }',
      '  }',
      '  data.frame(x = x_seq, y_fit = approx(sub$x, sub$y, xout = x_seq, rule = 2)$y, series = factor(s, levels = levels(df$series)))',
      '})',
      'pred_grid <- do.call(rbind, pred_list)',
      `parity_summary <- list(analysisKind = "nonlinear_regression", equationId = ${rStr(eqId)}, fits = fit_records)`,
    );
    return lines;
  }

  if (table.kind === 'contingency') {
    const method = spec?.kind === 'contingency' ? spec.method : 'fisher_exact';
    const alpha = spec?.kind === 'contingency' ? (spec.alpha ?? 0.05) : 0.05;
    const ciPct = formatCiPctR(alpha);
    const yates = spec?.kind === 'contingency' ? Boolean(spec.yatesCorrection) : false;

    lines.push(
      'baptista_pike_or_ci_r <- function(a, b, c_val, d, alpha = 0.05) {',
      '  # Exact Baptista-Pike (1977) conditional OR CI (matches SigCurve & Prism; differs from fisher.test() central Cornfield CI and Woolf logit CI)',
      '  a <- round(a); b <- round(b); c_val <- round(c_val); d <- round(d)',
      '  n1 <- a + b; n2 <- c_val + d; m1 <- a + c_val',
      '  lo_k <- max(0, m1 - n2); hi_k <- min(n1, m1)',
      '  ks <- seq(lo_k, hi_k)',
      '  log_comb <- lfactorial(n1) - lfactorial(ks) - lfactorial(n1 - ks) + lfactorial(n2) - lfactorial(m1 - ks) - lfactorial(n2 - (m1 - ks))',
      '  a_idx <- a - lo_k + 1',
      '  two_sided_p <- function(log_psi) {',
      '    lw <- log_comb + ks * log_psi; lw <- lw - max(lw)',
      '    probs <- exp(lw); probs <- probs / sum(probs)',
      '    p_obs <- probs[a_idx]',
      '    sum(probs[probs <= p_obs * (1 + 1e-12)])',
      '  }',
      '  or_anchor <- if (a > 0 && b > 0 && c_val > 0 && d > 0) (a * d) / (b * c_val) else 1.0',
      '  anchor <- log(max(or_anchor, 1e-12))',
      '  ci_lo <- if (a <= lo_k) 0 else {',
      '    hi_lp <- anchor; while (two_sided_p(hi_lp) < alpha && hi_lp < 60) hi_lp <- hi_lp + 1',
      '    lo_lp <- hi_lp - 1; while (two_sided_p(lo_lp) > alpha && lo_lp > -60) lo_lp <- lo_lp - 2',
      '    if (two_sided_p(lo_lp) > alpha) 0 else {',
      '      for (it in seq_len(80)) { mid <- 0.5 * (lo_lp + hi_lp); if (two_sided_p(mid) < alpha) lo_lp <- mid else hi_lp <- mid }',
      '      exp(0.5 * (lo_lp + hi_lp))',
      '    }',
      '  }',
      '  ci_hi <- if (a >= hi_k) Inf else {',
      '    lo_lp <- anchor; while (two_sided_p(lo_lp) < alpha && lo_lp > -60) lo_lp <- lo_lp - 1',
      '    hi_lp <- lo_lp + 1; while (two_sided_p(hi_lp) > alpha && hi_lp < 60) hi_lp <- hi_lp + 2',
      '    if (two_sided_p(hi_lp) > alpha) Inf else {',
      '      for (it in seq_len(80)) { mid <- 0.5 * (lo_lp + hi_lp); if (two_sided_p(mid) < alpha) hi_lp <- mid else lo_lp <- mid }',
      '      exp(0.5 * (lo_lp + hi_lp))',
      '    }',
      '  }',
      '  c(ci_lo, ci_hi)',
      '}',
      'woolf_or_ci_r <- function(a, b, c_val, d, alpha = 0.05) {',
      '  adj <- if (a == 0 || b == 0 || c_val == 0 || d == 0) 0.5 else 0',
      '  aa <- a + adj; bb <- b + adj; cc <- c_val + adj; dd <- d + adj',
      '  lor <- log((aa * dd) / (bb * cc)); se <- sqrt(1/aa + 1/bb + 1/cc + 1/dd); z <- qnorm(1 - alpha / 2)',
      '  c(exp(lor - z * se), exp(lor + z * se))',
      '}',
      ...(method === 'chi_square_trend'
        ? [
            'cochran_armitage_trend_r <- function(mat) {',
            '  R <- nrow(mat); C <- ncol(mat)',
            '  if (R == 2L) {',
            '    x_row <- as.numeric(mat[1, ]); n_col <- as.numeric(mat[1, ] + mat[2, ])',
            '  } else if (C == 2L) {',
            '    x_row <- as.numeric(mat[, 1]); n_col <- as.numeric(mat[, 1] + mat[, 2])',
            '  } else {',
            '    stop("Cochran-Armitage trend test requires a 2xC or Rx2 contingency table")',
            '  }',
            '  K <- length(x_row); s <- seq_len(K)',
            '  N <- sum(n_col); X <- sum(x_row)',
            '  if (N <= 0 || X == 0 || X == N || K < 2L) return(list(chi2 = 0, z = 0, df = 1L, pValue = 1))',
            '  p_hat <- X / N; s_bar <- sum(n_col * s) / N',
            '  ds <- s - s_bar',
            '  num <- sum((x_row - n_col * p_hat) * ds)',
            '  denom <- p_hat * (1 - p_hat) * sum(n_col * ds * ds)',
            '  z_v <- if (denom > 0) num / sqrt(denom) else 0',
            '  chi2_v <- z_v * z_v',
            '  list(chi2 = chi2_v, z = z_v, df = 1L, pValue = pchisq(chi2_v, df = 1L, lower.tail = FALSE))',
            '}',
          ]
        : []),
      'print(ct_mat)',
      ...(method === 'chi_square_trend'
        ? [
            'ca <- cochran_armitage_trend_r(ct_mat)',
            'cat(sprintf("Cochran-Armitage chi-square for trend: chi2 = %.4f, z = %.4f, df = 1, p = %.6g\\n", ca$chi2, ca$z, ca$pValue))',
            'parity_summary <- list(analysisKind = "contingency", method = "chi_square_trend", chi2 = ca$chi2, z = ca$z, df = 1L, pValue = ca$pValue)',
          ]
        : [
            'if (all(dim(ct_mat) == c(2L, 2L))) {',
            '  a <- as.numeric(ct_mat[1, 1]); b <- as.numeric(ct_mat[1, 2]); c_val <- as.numeric(ct_mat[2, 1]); d <- as.numeric(ct_mat[2, 2])',
            '  or_sample <- if (b == 0 || c_val == 0) (if (a == 0 || d == 0) NA_real_ else Inf) else (a * d) / (b * c_val)',
            `  bp_ci <- baptista_pike_or_ci_r(a, b, c_val, d, alpha = ${alpha})`,
            `  wf_ci <- woolf_or_ci_r(a, b, c_val, d, alpha = ${alpha})`,
            `  cat(sprintf("Sample OR = %.4f; Baptista-Pike ${ciPct}%% CI = [%.4f, %.4f] (vs Woolf [%.4f, %.4f])\\n", or_sample, bp_ci[1], bp_ci[2], wf_ci[1], wf_ci[2]))`,
            ...(method === 'chi_square'
              ? [
                  `  cs <- suppressWarnings(chisq.test(ct_mat, correct = ${yates ? 'TRUE' : 'FALSE'}))`,
                  '  print(cs)',
                  '  parity_summary <- list(analysisKind = "contingency", method = "chi_square", chi2 = unname(cs$statistic), df = unname(cs$parameter), pValue = cs$p.value, oddsRatio = or_sample, baptistaPikeCi = list(bp_ci[1], bp_ci[2]), woolfCi = list(wf_ci[1], wf_ci[2]))',
                ]
              : [
                  '  fish <- fisher.test(ct_mat)',
                  '  print(fish)',
                  `  parity_summary <- list(analysisKind = "contingency", method = ${rStr(method)}, pValue = fish$p.value, oddsRatio = or_sample, baptistaPikeCi = list(bp_ci[1], bp_ci[2]), woolfCi = list(wf_ci[1], wf_ci[2]))`,
                ]),
            '} else {',
            ...(method === 'fisher_exact'
              ? [
                  '  fish <- fisher.test(ct_mat)',
                  '  print(fish)',
                  '  cat(sprintf("Fisher-Freeman-Halton exact test (R x C): p = %.6g\\n", fish$p.value))',
                  '  parity_summary <- list(analysisKind = "contingency", method = "fisher_exact", exact = TRUE, pValue = fish$p.value)',
                ]
              : [
                  '  cs <- suppressWarnings(chisq.test(ct_mat, correct = FALSE))',
                  '  print(cs)',
                  `  parity_summary <- list(analysisKind = "contingency", method = ${rStr(method)}, chi2 = unname(cs$statistic), df = unname(cs$parameter), pValue = cs$p.value)`,
                ]),
            '}',
          ]),
    );
    return lines;
  }

  if (table.kind === 'survival') {
    const cmpTest = spec?.kind === 'survival' ? (spec.comparisonTest ?? 'log_rank') : 'log_rank';
    const ciType = spec?.kind === 'survival' ? (spec.ciType ?? 'log_log') : 'log_log';
    const alpha = spec?.kind === 'survival' ? (spec.alpha ?? 0.05) : 0.05;
    const ciPct = formatCiPctR(alpha);
    const isGehan = cmpTest === 'gehan_breslow_wilcoxon';
    const isTrend = cmpTest === 'log_rank_trend';
    const trendScoresExpr =
      spec?.kind === 'survival' && spec.trendScores && spec.trendScores.length > 0
        ? rVecNum(spec.trendScores)
        : 'NULL';
    const rConfType = ciType === 'asymptotic' ? 'plain' : 'log-log';

    lines.push(
      'library(survival)',
      'survival_hazard_ratios_r <- function(t_a, e_a, t_b, e_b, alpha = 0.05) {',
      `  # Exact Mantel-Haenszel (Peto) and Log-rank Hazard Ratios with ${ciPct}% CIs (matches SigCurve & Prism)`,
      '  z <- qnorm(1 - alpha / 2)',
      '  ev_times <- sort(unique(c(t_a[e_a == 1], t_b[e_b == 1])))',
      '  o_a <- 0; o_b <- 0; e_exp_a <- 0; e_exp_b <- 0; v_sum <- 0',
      '  for (et in ev_times) {',
      '    na <- sum(t_a >= et); da <- sum(t_a == et & e_a == 1)',
      '    nb <- sum(t_b >= et); db <- sum(t_b == et & e_b == 1)',
      '    nt <- na + nb; dt <- da + db',
      '    if (nt == 0 || dt == 0) next',
      '    o_a <- o_a + da; o_b <- o_b + db',
      '    e_exp_a <- e_exp_a + (na * dt) / nt; e_exp_b <- e_exp_b + (nb * dt) / nt',
      '    if (nt > 1) v_sum <- v_sum + (na * nb * dt * (nt - dt)) / (nt * nt * (nt - 1))',
      '  }',
      '  mh <- if (v_sum > 0) { lh <- (o_a - e_exp_a) / v_sum; se <- 1 / sqrt(v_sum); list(hr = exp(lh), ciLower = exp(lh - z * se), ciUpper = exp(lh + z * se)) } else list(hr = NA_real_, ciLower = NA_real_, ciUpper = NA_real_)',
      '  lr <- if (e_exp_a > 0 && e_exp_b > 0 && o_a > 0 && o_b > 0) { h <- (o_a / e_exp_a) / (o_b / e_exp_b); se <- sqrt(1/e_exp_a + 1/e_exp_b); list(hr = h, ciLower = exp(log(h) - z * se), ciUpper = exp(log(h) + z * se)) } else list(hr = NA_real_, ciLower = NA_real_, ciUpper = NA_real_)',
      '  list(mantelHaenszel = mh, logRank = lr)',
      '}',
      ...(isGehan
        ? [
            'gehan_breslow_r <- function(df_surv) {',
            '  # Exact Gehan-Breslow-Wilcoxon test with risk-set weights w_i = N_i (matches SigCurve, Prism & lifelines;',
            '  # NOTE: survival::survdiff(rho = 1) is Peto-Peto, NOT Gehan-Breslow-Wilcoxon!)',
            '  arms <- levels(droplevels(df_surv$arm)); K <- length(arms)',
            '  ev_times <- sort(unique(df_surv$time[df_surv$status == 1]))',
            '  U <- numeric(K); V <- matrix(0, K, K)',
            '  for (et in ev_times) {',
            '    ng <- vapply(arms, function(a) sum(df_surv$arm == a & df_surv$time >= et), numeric(1))',
            '    dg <- vapply(arms, function(a) sum(df_surv$arm == a & df_surv$time == et & df_surv$status == 1), numeric(1))',
            '    N <- sum(ng); D <- sum(dg); if (N <= 1 || D == 0) next',
            '    U <- U + N * (dg - ng * D / N)',
            '    fac <- (N * N * D * (N - D)) / (N * N * (N - 1))',
            '    for (a in seq_len(K)) for (b in seq_len(K)) V[a, b] <- V[a, b] + fac * ng[a] * ((if (a == b) N else 0) - ng[b])',
            '  }',
            '  df_g <- K - 1L',
            '  chi2 <- if (K == 2) (if (V[1, 1] > 0) U[1]^2 / V[1, 1] else 0) else as.numeric(t(U[-K]) %*% solve(V[-K, -K, drop = FALSE], U[-K]))',
            '  list(chi2 = chi2, df = df_g, pValue = pchisq(chi2, df = df_g, lower.tail = FALSE))',
            '}',
          ]
        : isTrend
          ? [
              'log_rank_trend_r <- function(df_surv, scores = NULL) {',
              '  # Exact mean-centered Log-rank test for trend (df = 1, matches SigCurve & Prism)',
              '  arms <- levels(droplevels(df_surv$arm)); K <- length(arms)',
              '  sc <- if (!is.null(scores) && length(scores) == K) as.numeric(scores) else seq_len(K)',
              '  ev_times <- sort(unique(df_surv$time[df_surv$status == 1]))',
              '  U <- numeric(K); V <- matrix(0, K, K)',
              '  for (et in ev_times) {',
              '    ng <- vapply(arms, function(a) sum(df_surv$arm == a & df_surv$time >= et), numeric(1))',
              '    dg <- vapply(arms, function(a) sum(df_surv$arm == a & df_surv$time == et & df_surv$status == 1), numeric(1))',
              '    N <- sum(ng); D <- sum(dg); if (N == 0 || D == 0) next',
              '    U <- U + (dg - ng * D / N)',
              '    if (N > 1) {',
              '      fac <- (D * (N - D)) / (N * N * (N - 1))',
              '      for (a in seq_len(K)) for (b in seq_len(K)) V[a, b] <- V[a, b] + fac * ng[a] * ((if (a == b) N else 0) - ng[b])',
              '    }',
              '  }',
              '  if (max(sc) - min(sc) <= 0) return(list(chi2 = 0, df = 1L, pValue = 1))',
              '  s0 <- sc[1]; sc_c <- (sc - s0) - mean(sc - s0)',
              '  num <- sum(sc_c * U)',
              '  den <- as.numeric(t(sc_c) %*% V %*% sc_c)',
              '  eps <- max(1e-15, 1e-12 * sum(sc_c^2 * abs(diag(V))))',
              '  chi2 <- if (den > eps) (num * num) / den else 0',
              '  list(chi2 = chi2, df = 1L, pValue = pchisq(chi2, df = 1L, lower.tail = FALSE))',
              '}',
            ]
          : []),
      'if (nrow(df) > 0) {',
      `  km_fit <- survfit(Surv(time, status) ~ arm, data = df, conf.type = ${rStr(rConfType)}, conf.int = ${1 - alpha})`,
      '  print(km_fit)',
      '  km_tab <- summary(km_fit)$table',
      '  if (is.null(dim(km_tab))) {',
      '    km_tab <- matrix(km_tab, nrow = 1, dimnames = list(paste0("arm=", levels(droplevels(df$arm))[1]), names(km_tab)))',
      '  }',
      '  arms_summary <- list()',
      '  active_arms <- levels(droplevels(df$arm))',
      '  for (i in seq_along(active_arms)) {',
      '    aname <- active_arms[i]',
      '    sub <- df[df$arm == aname, , drop = FALSE]',
      '    row_v <- km_tab[i, ]',
      '    lcl_col <- grep("LCL$", names(row_v), value = TRUE)[1]',
      '    ucl_col <- grep("UCL$", names(row_v), value = TRUE)[1]',
      '    med_lo <- if (!is.na(lcl_col)) unname(row_v[lcl_col]) else NA_real_',
      '    med_hi <- if (!is.na(ucl_col)) unname(row_v[ucl_col]) else NA_real_',
      '    arms_summary[[i]] <- list(arm = aname, n = nrow(sub), events = sum(sub$status == 1), medianSurvival = unname(row_v["median"]), medianCiLower = med_lo, medianCiUpper = med_hi)',
      '  }',
      '  comparison_out <- NULL',
      '  hr_out <- NULL',
      '  if (length(active_arms) >= 2) {',
      ...(isGehan
        ? [
            '    gb_res <- gehan_breslow_r(df)',
            '    cat(sprintf("Gehan-Breslow-Wilcoxon chi2 = %.4f, df = %d, p = %.6g\\n", gb_res$chi2, gb_res$df, gb_res$pValue))',
            '    comparison_out <- gb_res',
          ]
        : isTrend
          ? [
              `    lrt_res <- log_rank_trend_r(df, scores = ${trendScoresExpr})`,
              '    cat(sprintf("Log-rank test for trend chi2 = %.4f, df = %d, p = %.6g\\n", lrt_res$chi2, lrt_res$df, lrt_res$pValue))',
              '    comparison_out <- lrt_res',
            ]
          : [
              '    lr_test <- survdiff(Surv(time, status) ~ arm, data = df)',
              '    lr_df <- length(lr_test$n) - 1L',
              '    lr_p <- pchisq(lr_test$chisq, df = lr_df, lower.tail = FALSE)',
              '    cat(sprintf("Log-rank (Mantel-Cox) chi2 = %.4f, df = %d, p = %.6g\\n", lr_test$chisq, lr_df, lr_p))',
              '    comparison_out <- list(chi2 = unname(lr_test$chisq), df = lr_df, pValue = lr_p)',
            ]),
      '    if (length(active_arms) == 2) {',
      '      s1 <- df[df$arm == active_arms[1], , drop = FALSE]',
      '      s2 <- df[df$arm == active_arms[2], , drop = FALSE]',
      `      hr_out <- survival_hazard_ratios_r(s1$time, s1$status, s2$time, s2$status, alpha = ${alpha})`,
      '      cat(sprintf("Mantel-Haenszel HR = %.4f; Log-rank HR = %.4f\\n", hr_out$mantelHaenszel$hr, hr_out$logRank$hr))',
      '    }',
      '  } else {',
      '    cat("Single survival arm present; log-rank comparison skipped.\\n")',
      '  }',
      `  parity_summary <- list(analysisKind = "survival", comparisonTest = ${rStr(cmpTest)}, ciType = ${rStr(ciType)}, arms = arms_summary, comparison = comparison_out, hazardRatio = hr_out)`,
      '}',
    );
    return lines;
  }

  if (table.kind === 'nested') {
    lines.push(
      'bio_means <- aggregate(value ~ condition + bio_replicate + batch, data = df, FUN = mean)',
      '# Nest bio_replicate strictly within condition so distinct mice sharing batchId never collapse',
      'df$bio_rep_nested <- interaction(df$condition, df$bio_replicate, drop = TRUE)',
      'nested_f <- NA_real_; nested_p <- NA_real_; nested_df_den <- NA_real_',
      'if (requireNamespace("nlme", quietly = TRUE)) {',
      '  nested_fit <- nlme::lme(value ~ condition, random = ~ 1 | bio_rep_nested, data = df, method = "REML")',
      '  an_n <- anova(nested_fit)',
      '  print(an_n)',
      '  if ("condition" %in% rownames(an_n)) {',
      '    nested_f <- an_n["condition", "F-value"]',
      '    nested_p <- an_n["condition", "p-value"]',
      '    nested_df_den <- an_n["condition", "denDF"]',
      '  }',
      '} else {',
      '  print(summary(aov(value ~ condition, data = bio_means)))',
      '}',
      'if (nlevels(droplevels(bio_means$condition)) >= 2) {',
      '  bm_sm <- summary(aov(value ~ condition, data = bio_means))[[1]]',
      '  parity_summary <- list(analysisKind = "nested_model", nestedRemlF = nested_f, nestedRemlDenDf = nested_df_den, nestedRemlPValue = nested_p, bioAnovaF = bm_sm[1, "F value"], bioAnovaPValue = bm_sm[1, "Pr(>F)"])',
      '}',
    );
    return lines;
  }

  if (table.kind === 'grouped') {
    const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
    if (isSummary) {
      lines.push('print(df)');
      return lines;
    }
    if (spec?.kind === 'reml_mixed') {
      const design = spec.design;
      lines.push(
        'if (nrow(df) > 0 && requireNamespace("nlme", quietly = TRUE)) {',
        '  options(contrasts = c("contr.sum", "contr.poly"))',
        '  df_reml <- df',
        '  df_reml$cell <- interaction(df_reml$row_factor, df_reml$col_factor, drop = TRUE)',
        ...(design === 'two_way_rm_column'
          ? ['  df_reml$reml_subj <- factor(paste0(df_reml$row_factor, "::", sub("^.*_", "", as.character(df_reml$subject))))']
          : design === 'two_way_rm_both'
            ? ['  df_reml$reml_subj <- factor(sub("^.*_", "", as.character(df_reml$subject)))']
            : ['  df_reml$reml_subj <- df_reml$subject']),
        '  # Cell-means parameterization (0 + cell) matches SigCurve / lme4 REML logLik identically',
        '  reml_cell <- nlme::lme(value ~ 0 + cell, random = ~ 1 | reml_subj, data = df_reml, method = "REML", na.action = na.omit)',
        '  vc <- nlme::VarCorr(reml_cell)',
        '  var_subj <- as.numeric(vc[1, "Variance"]); var_res <- as.numeric(vc[2, "Variance"])',
        '  reml_fit <- nlme::lme(value ~ row_factor * col_factor, random = ~ 1 | reml_subj, data = df_reml, method = "REML", na.action = na.omit)',
        '  print(anova(reml_fit, type = "marginal"))',
        '  if (requireNamespace("emmeans", quietly = TRUE)) {',
        '    print(emmeans::emmeans(reml_fit, pairwise ~ col_factor | row_factor, adjust = "sidak"))',
        '  }',
        `  parity_summary <- list(analysisKind = "reml_mixed", design = ${rStr(design)}, converged = TRUE, logLik = as.numeric(logLik(reml_cell)), varSubject = var_subj, varResidual = var_res)`,
        '}',
      );
    } else if (
      spec?.kind === 'two_way_anova' &&
      (spec.method === 'rm_row' || spec.method === 'rm_column' || spec.method === 'rm_both')
    ) {
      const rmMethod = spec.method;
      const sphCorr = spec.sphericityCorrection ?? 'geisser_greenhouse';
      lines.push(
        `# Exact 2-Way Repeated-Measures ANOVA (${rmMethod}, Type III Helmert multivariate formulation + GG/HF sphericity)`,
        'helmert_ortho_r <- function(k) {',
        '  q <- k - 1L; C <- matrix(0, nrow = q, ncol = k)',
        '  for (ri in seq_len(q)) { nrm <- sqrt(ri * (ri + 1)); C[ri, seq_len(ri)] <- 1 / nrm; C[ri, ri + 1L] <- -ri / nrm }',
        '  C',
        '}',
        'sphericity_from_ssp_r <- function(E, df_err) {',
        '  q <- nrow(E); if (q <= 1L) return(list(epsGG = 1.0, epsHF = 1.0))',
        '  tr_e <- sum(diag(E)); tr2 <- sum(E * E)',
        '  eps_gg <- max(1 / q, min(1.0, if (tr2 > 0) (tr_e^2) / (q * tr2) else 1.0))',
        '  hf_den <- q * (df_err - q * eps_gg)',
        '  eps_hf <- max(eps_gg, min(1.0, if (hf_den > 0) ((df_err + 1) * q * eps_gg - 2) / hf_den else eps_gg))',
        '  list(epsGG = eps_gg, epsHF = eps_hf)',
        '}',
        `sph_corr <- ${rStr(sphCorr)}`,
        'row_lvls <- levels(droplevels(df$row_factor))',
        'col_lvls <- levels(droplevels(df$col_factor))',
        'R_n <- length(row_lvls); C_n <- length(col_lvls)',
        ...(rmMethod === 'rm_both'
          ? [
              'df$subj_idx <- sub("^.*_", "", as.character(df$subject))',
              's_ids <- unique(df$subj_idx)',
              'Y_rows <- list()',
              'for (sid in s_ids) {',
              '  sub <- df[df$subj_idx == sid & is.finite(df$value), , drop = FALSE]',
              '  vec <- numeric(R_n * C_n); ok <- TRUE',
              '  for (a in seq_len(R_n)) for (b in seq_len(C_n)) {',
              '    v <- sub$value[as.character(sub$row_factor) == row_lvls[a] & as.character(sub$col_factor) == col_lvls[b]]',
              '    if (length(v) != 1L) { ok <- FALSE; break }',
              '    vec[(a - 1L) * C_n + b] <- v[1]',
              '  }',
              '  if (ok) Y_rows[[length(Y_rows) + 1L]] <- vec',
              '}',
              'N_s <- length(Y_rows)',
              'if (N_s >= 2L && R_n >= 2L && C_n >= 2L) {',
              '  Y <- do.call(rbind, Y_rows)',
              '  Y <- Y - Y[1, 1]',
              '  CR <- helmert_ortho_r(R_n); CC <- helmert_ortho_r(C_n)',
              '  uR <- matrix(1 / sqrt(R_n), nrow = 1L, ncol = R_n)',
              '  uC <- matrix(1 / sqrt(C_n), nrow = 1L, ncol = C_n)',
              '  eval_eff <- function(M) {',
              '    Z <- Y %*% t(M); q <- nrow(M)',
              '    zm <- colMeans(Z); ss_e <- N_s * sum(zm^2)',
              '    Zc <- sweep(Z, 2L, zm, "-"); E <- crossprod(Zc); ss_r <- sum(diag(E))',
              '    df1 <- q; df2 <- q * (N_s - 1L)',
              '    fv <- if (ss_r > 0) (ss_e / df1) / (ss_r / df2) else if (ss_e == 0) 0 else Inf',
              '    sp <- sphericity_from_ssp_r(E, N_s - 1L)',
              '    ae <- if (sph_corr == "geisser_greenhouse") sp$epsGG else if (sph_corr == "huynh_feldt") sp$epsHF else 1.0',
              '    pv <- if (is.finite(fv)) pf(fv, df1 * ae, df2 * ae, lower.tail = FALSE) else if (fv == Inf) 0 else 1',
              '    list(ss = ss_e, df = df1 * ae, dfRaw = df1, dfError = df2 * ae, f = fv, pValue = pv, epsilonGG = sp$epsGG, epsilonHF = sp$epsHF)',
              '  }',
              '  eff_row <- eval_eff(kronecker(CR, uC))',
              '  eff_col <- eval_eff(kronecker(uR, CC))',
              '  eff_int <- eval_eff(kronecker(CR, CC))',
              '  cat(sprintf("2-Way RM ANOVA (both factors, n=%d): Row F=%.4f (p=%.6g), Col F=%.4f (p=%.6g), Int F=%.4f (p=%.6g)\\n", N_s, eff_row$f, eff_row$pValue, eff_col$f, eff_col$pValue, eff_int$f, eff_int$pValue))',
              '  parity_summary <- list(analysisKind = "two_way_anova", method = "rm_both", ssType = "III", effects = list(row_factor = eff_row, column_factor = eff_col, interaction = eff_int))',
              '}',
            ]
          : [
              // rm_row: row_factor is within-subjects, col_factor is between-subjects (subject = df$subject)
              // rm_column: col_factor is within-subjects, row_factor is between-subjects (subject = row_factor::sub_idx)
              ...(rmMethod === 'rm_row'
                ? [
                    'within_lvls <- row_lvls; between_lvls <- col_lvls',
                    'df$rm_subj <- as.character(df$subject)',
                    'df$within_f <- as.character(df$row_factor)',
                    'df$between_f <- as.character(df$col_factor)',
                  ]
                : [
                    'within_lvls <- col_lvls; between_lvls <- row_lvls',
                    'df$rm_subj <- paste0(as.character(df$row_factor), "::", sub("^.*_", "", as.character(df$subject)))',
                    'df$within_f <- as.character(df$col_factor)',
                    'df$between_f <- as.character(df$row_factor)',
                  ]),
              'W_n <- length(within_lvls); G_n <- length(between_lvls)',
              's_ids <- unique(df$rm_subj)',
              'Y_rows <- list(); bg_vec <- character(0)',
              'for (sid in s_ids) {',
              '  sub <- df[df$rm_subj == sid & is.finite(df$value), , drop = FALSE]',
              '  if (nrow(sub) != W_n) next',
              '  bg <- unique(sub$between_f); if (length(bg) != 1L || !(bg %in% between_lvls)) next',
              '  idx_w <- match(within_lvls, sub$within_f); if (any(is.na(idx_w))) next',
              '  Y_rows[[length(Y_rows) + 1L]] <- sub$value[idx_w]',
              '  bg_vec <- c(bg_vec, bg)',
              '}',
              'N_s <- length(Y_rows)',
              'if (N_s > G_n && G_n >= 2L && W_n >= 2L) {',
              '  Y <- do.call(rbind, Y_rows)',
              '  Y <- Y - Y[1, 1]',
              '  bg_f <- factor(bg_vec, levels = between_lvls)',
              '  options(contrasts = c("contr.sum", "contr.poly"))',
              '  XB <- model.matrix(~ bg_f)',
              '  XtX_inv <- solve(crossprod(XB))',
              '  df_subj <- N_s - G_n; df_bet <- G_n - 1L',
              '  y_proj <- rowMeans(Y) * sqrt(W_n)',
              '  fit_b <- lm.fit(XB, y_proj); ss_subj <- sum(fit_b$residuals^2)',
              '  red_b <- lm.fit(XB[, 1L, drop = FALSE], y_proj); ss_bet <- max(0, sum(red_b$residuals^2) - ss_subj)',
              '  f_bet <- if (ss_subj > 0) (ss_bet / df_bet) / (ss_subj / df_subj) else if (ss_bet == 0) 0 else Inf',
              '  p_bet <- if (is.finite(f_bet)) pf(f_bet, df_bet, df_subj, lower.tail = FALSE) else if (f_bet == Inf) 0 else 1',
              '  C_h <- helmert_ortho_r(W_n); q_w <- W_n - 1L',
              '  Z <- Y %*% t(C_h)',
              '  Bhat <- XtX_inv %*% crossprod(XB, Z)',
              '  Resid <- Z - XB %*% Bhat',
              '  E_ssp <- crossprod(Resid)',
              '  ss_werr <- sum(diag(E_ssp)); df_werr <- q_w * df_subj; ms_werr <- ss_werr / df_werr',
              '  ss_w <- sum(Bhat[1L, ]^2) / XtX_inv[1L, 1L]',
              '  covG_inv <- solve(XtX_inv[-1L, -1L, drop = FALSE])',
              '  BG <- Bhat[-1L, , drop = FALSE]',
              '  ss_int <- max(0, sum(diag(t(BG) %*% covG_inv %*% BG)))',
              '  df_w <- q_w; df_int <- (G_n - 1L) * q_w',
              '  f_w <- if (ms_werr > 0) (ss_w / df_w) / ms_werr else if (ss_w == 0) 0 else Inf',
              '  f_int <- if (ms_werr > 0) (ss_int / df_int) / ms_werr else if (ss_int == 0) 0 else Inf',
              '  sp <- sphericity_from_ssp_r(E_ssp, df_subj)',
              '  ae <- if (sph_corr == "geisser_greenhouse") sp$epsGG else if (sph_corr == "huynh_feldt") sp$epsHF else 1.0',
              '  p_w <- if (is.finite(f_w)) pf(f_w, df_w * ae, df_werr * ae, lower.tail = FALSE) else if (f_w == Inf) 0 else 1',
              '  p_int <- if (is.finite(f_int)) pf(f_int, df_int * ae, df_werr * ae, lower.tail = FALSE) else if (f_int == Inf) 0 else 1',
              '  eff_bet <- list(ss = ss_bet, df = df_bet, dfError = df_subj, f = f_bet, pValue = p_bet)',
              '  eff_w <- list(ss = ss_w, df = df_w * ae, dfRaw = df_w, dfError = df_werr * ae, f = f_w, pValue = p_w, epsilonGG = sp$epsGG, epsilonHF = sp$epsHF)',
              '  eff_int <- list(ss = ss_int, df = df_int * ae, dfRaw = df_int, dfError = df_werr * ae, f = f_int, pValue = p_int, epsilonGG = sp$epsGG, epsilonHF = sp$epsHF)',
              ...(rmMethod === 'rm_row'
                ? [
                    '  cat(sprintf("2-Way RM ANOVA (rm_row, n=%d): Row(within) F=%.4f (p=%.6g), Col(between) F=%.4f (p=%.6g), Int F=%.4f (p=%.6g)\\n", N_s, f_w, p_w, f_bet, p_bet, f_int, p_int))',
                    '  parity_summary <- list(analysisKind = "two_way_anova", method = "rm_row", ssType = "III", effects = list(row_factor = eff_w, column_factor = eff_bet, interaction = eff_int))',
                  ]
                : [
                    '  cat(sprintf("2-Way RM ANOVA (rm_column, n=%d): Row(between) F=%.4f (p=%.6g), Col(within) F=%.4f (p=%.6g), Int F=%.4f (p=%.6g)\\n", N_s, f_bet, p_bet, f_w, p_w, f_int, p_int))',
                    '  parity_summary <- list(analysisKind = "two_way_anova", method = "rm_column", ssType = "III", effects = list(row_factor = eff_bet, column_factor = eff_w, interaction = eff_int))',
                  ]),
              '}',
            ]),
      );
    } else if (!spec || spec.kind === 'two_way_anova') {
      lines.push(
        '# Exact Type III Sums of Squares 2-Way ANOVA (sum-to-zero contrasts, matches SigCurve & Prism on unbalanced designs)',
        'if (nrow(df) > 0 && nlevels(droplevels(df$row_factor)) >= 2 && nlevels(droplevels(df$col_factor)) >= 2) {',
        '  options(contrasts = c("contr.sum", "contr.poly"))',
        '  fit_lm <- lm(value ~ row_factor * col_factor, data = df)',
        '  if (requireNamespace("car", quietly = TRUE)) {',
        '    aov3 <- car::Anova(fit_lm, type = 3)',
        '    print(aov3)',
        '    row_entry <- function(rn) list(ss = aov3[rn, "Sum Sq"], df = aov3[rn, "Df"], f = aov3[rn, "F value"], pValue = aov3[rn, "Pr(>F)"])',
        '    parity_summary <- list(',
        '      analysisKind = "two_way_anova",',
        '      method = "ordinary_type3",',
        '      ssType = "III",',
        '      effects = list(',
        '        row_factor = row_entry("row_factor"),',
        '        column_factor = row_entry("col_factor"),',
        '        interaction = row_entry("row_factor:col_factor"),',
        '        residual = list(ss = aov3["Residuals", "Sum Sq"], df = aov3["Residuals", "Df"])',
        '      )',
        '    )',
        '  } else {',
        '    # Pure base-R QR Type III SS fallback when car is not installed',
        '    X <- model.matrix(fit_lm); asn <- attr(X, "assign"); yv <- df$value',
        '    ss_res <- sum(residuals(fit_lm)^2); df_res <- df.residual(fit_lm); ms_res <- ss_res / df_res',
        '    t3_term <- function(tid) {',
        '      red <- lm.fit(X[, asn != tid, drop = FALSE], yv)',
        '      ss <- max(0, sum(red$residuals^2) - ss_res); dft <- sum(asn == tid); fv <- (ss / dft) / ms_res',
        '      list(ss = ss, df = dft, f = fv, pValue = pf(fv, dft, df_res, lower.tail = FALSE))',
        '    }',
        '    parity_summary <- list(analysisKind = "two_way_anova", method = "ordinary_type3", ssType = "III", effects = list(row_factor = t3_term(1L), column_factor = t3_term(2L), interaction = t3_term(3L), residual = list(ss = ss_res, df = df_res)))',
        '    print(summary(aov(fit_lm)))',
        '  }',
        '}',
      );
    } else {
      lines.push('message("This grouped analysis is not supported by the R exporter. Plot only.")');
    }
    return lines;
  }

  if (table.kind === 'column') {
    const colTable = table as ColumnTable;
    const colLabels = scriptColumnLabels(colTable, analysis);
    const findColName = (id: string | undefined, fallbackIdx: number): string => {
      if (id) {
        const idx = colTable.columns.findIndex((c) => c.id === id);
        if (idx >= 0) return colLabels[idx] ?? colTable.columns[idx]!.name;
      }
      return colLabels[fallbackIdx] ?? colTable.columns[fallbackIdx]?.name ?? '';
    };
    const selectColLabels = (columnIds?: readonly string[]): string[] =>
      columnIds && columnIds.length > 0
        ? colTable.columns
            .map((c, idx) => (columnIds.includes(c.id) ? colLabels[idx]! : null))
            .filter((v): v is string => v !== null)
        : [...colLabels];

    if (spec?.kind === 'roc') {
      const seMethod = spec.seMethod ?? 'delong';
      const direction = spec.direction ?? 'higher_is_positive';
      const alpha = spec.alpha ?? 0.05;
      const targets =
        spec.curves && spec.curves.length > 0
          ? spec.curves.map((c) => ({
              name: c.name,
              ctrl: findColName(c.controlColumnId, 0),
              cas: findColName(c.caseColumnId, 1),
            }))
          : [
              {
                name: `${findColName(spec.caseColumnId, 1)} vs ${findColName(spec.controlColumnId, 0)}`,
                ctrl: findColName(spec.controlColumnId, 0),
                cas: findColName(spec.caseColumnId, 1),
              },
            ];

      lines.push(
        'delong_roc_r <- function(ctrl, cas, direction = "higher_is_positive", se_method = "delong", alpha = 0.05) {',
        '  ctrl <- ctrl[is.finite(ctrl)]; cas <- cas[is.finite(cas)]',
        '  m <- length(cas); n <- length(ctrl)',
        '  comp <- function(c_v, p_v) {',
        '    r_all <- rank(c(p_v, c_v), ties.method = "average")',
        '    r_pos <- rank(p_v, ties.method = "average"); r_neg <- rank(c_v, ties.method = "average")',
        '    v10 <- (r_all[seq_len(length(p_v))] - r_pos) / length(c_v)',
        '    v01 <- 1 - (r_all[(length(p_v) + 1):length(r_all)] - r_neg) / length(p_v)',
        '    auc_v <- mean(v10)',
        '    s10 <- if (length(p_v) > 1) var(v10) else 0; s01 <- if (length(c_v) > 1) var(v01) else 0',
        '    var_v <- max(0, s10 / length(p_v) + s01 / length(c_v))',
        '    list(auc = auc_v, se = sqrt(var_v), variance = var_v, v10 = v10, v01 = v01)',
        '  }',
        '  flip <- direction == "lower_is_positive"',
        '  if (direction == "auto" && comp(ctrl, cas)$auc < 0.5) flip <- TRUE',
        '  cs <- if (flip) -ctrl else ctrl; ps <- if (flip) -cas else cas',
        '  dl <- comp(cs, ps); auc_v <- dl$auc; se_v <- dl$se',
        '  if (se_method == "delong" && requireNamespace("pROC", quietly = TRUE)) {',
        '    roc_obj <- pROC::roc(controls = cs, cases = ps, direction = "<", quiet = TRUE)',
        '    auc_v <- as.numeric(pROC::auc(roc_obj))',
        '    se_v <- sqrt(as.numeric(pROC::var(roc_obj, method = "delong")))',
        '  } else if (se_method == "hanley_mcneil") {',
        '    q1 <- auc_v / (2 - auc_v); q2 <- (2 * auc_v^2) / (1 + auc_v)',
        '    se_v <- sqrt(max(0, (auc_v * (1 - auc_v) + (m - 1) * (q1 - auc_v^2) + (n - 1) * (q2 - auc_v^2)) / (m * n)))',
        '  }',
        '  z <- qnorm(1 - alpha / 2)',
        '  ci_lo <- max(0, auc_v - z * se_v); ci_hi <- min(1, auc_v + z * se_v)',
        '  uniq <- sort(unique(c(cs, ps)))',
        '  thrs <- c(Inf, rev(0.5 * (uniq[-1] + uniq[-length(uniq)])), -Inf)',
        '  tpr <- vapply(thrs, function(t) mean(ps >= t), numeric(1))',
        '  fpr <- vapply(thrs, function(t) mean(cs >= t), numeric(1))',
        '  list(auc = auc_v, se = se_v, variance = dl$variance, v10 = dl$v10, v01 = dl$v01, ciLower = ci_lo, ciUpper = ci_hi, fpr = fpr, tpr = tpr)',
        '}',
        'compare_roc_delong_r <- function(dl_a, dl_b, paired = FALSE) {',
        '  auc_diff <- dl_a$auc - dl_b$auc',
        '  cov_ab <- 0',
        '  if (paired && length(dl_a$v10) == length(dl_b$v10) && length(dl_a$v01) == length(dl_b$v01)) {',
        '    m <- length(dl_a$v10); n <- length(dl_a$v01)',
        '    c10 <- if (m > 1) sum((dl_a$v10 - dl_a$auc) * (dl_b$v10 - dl_b$auc)) / (m - 1) else 0',
        '    c01 <- if (n > 1) sum((dl_a$v01 - dl_a$auc) * (dl_b$v01 - dl_b$auc)) / (n - 1) else 0',
        '    cov_ab <- (if (m > 0) c10 / m else 0) + (if (n > 0) c01 / n else 0)',
        '  }',
        '  se_diff <- sqrt(max(0, dl_a$variance + dl_b$variance - 2 * cov_ab))',
        '  z <- if (se_diff > 0) auc_diff / se_diff else if (auc_diff == 0) 0 else sign(auc_diff) * Inf',
        '  p_val <- if (is.finite(z)) min(1, 2 * pnorm(abs(z), lower.tail = FALSE)) else if (z == 0) 1 else 0',
        '  list(aucDiff = auc_diff, seDiff = se_diff, z = z, pValue = p_val, paired = paired)',
        '}',
        `roc_targets <- list(${targets.map((t) => `list(name = ${rStr(t.name)}, ctrl = ${rStr(t.ctrl)}, cas = ${rStr(t.cas)})`).join(', ')})`,
        'roc_curves_out <- list()',
        'roc_dl_list <- list()',
        'roc_plot_list <- list()',
        'for (i in seq_along(roc_targets)) {',
        '  tgt <- roc_targets[[i]]',
        '  cv <- df$value[df$group == tgt$ctrl]; pv <- df$value[df$group == tgt$cas]',
        '  if (length(cv) == 0 || length(pv) == 0) next',
        `  rr <- delong_roc_r(cv, pv, direction = ${rStr(direction)}, se_method = ${rStr(seMethod)}, alpha = ${alpha})`,
        '  roc_dl_list[[length(roc_dl_list) + 1]] <- rr',
        '  roc_curves_out[[length(roc_curves_out) + 1]] <- list(name = tgt$name, auc = rr$auc, se = rr$se, ciLower = rr$ciLower, ciUpper = rr$ciUpper)',
        '  roc_plot_list[[length(roc_plot_list) + 1]] <- data.frame(fpr = rr$fpr, tpr = rr$tpr, curve = tgt$name)',
        `  cat(sprintf("ROC (%s): AUC = %.4f, DeLong SE = %.4f, ${formatCiPctR(alpha)}%% CI = [%.4f, %.4f]\\n", tgt$name, rr$auc, rr$se, rr$ciLower, rr$ciUpper))`,
        '}',
        'roc_cmp_out <- NULL; roc_paired_cmp_out <- NULL',
        'if (length(roc_dl_list) >= 2) {',
        '  roc_cmp_out <- compare_roc_delong_r(roc_dl_list[[1]], roc_dl_list[[2]], paired = FALSE)',
        '  cat(sprintf("2-Curve DeLong comparison (unpaired): diff = %.4f, SE = %.4f, z = %.4f, p = %.6g\\n", roc_cmp_out$aucDiff, roc_cmp_out$seDiff, roc_cmp_out$z, roc_cmp_out$pValue))',
        '  if (length(roc_dl_list[[1]]$v10) == length(roc_dl_list[[2]]$v10) && length(roc_dl_list[[1]]$v01) == length(roc_dl_list[[2]]$v01)) {',
        '    roc_paired_cmp_out <- compare_roc_delong_r(roc_dl_list[[1]], roc_dl_list[[2]], paired = TRUE)',
        '    cat(sprintf("2-Curve DeLong comparison (paired):   diff = %.4f, SE = %.4f, z = %.4f, p = %.6g\\n", roc_paired_cmp_out$aucDiff, roc_paired_cmp_out$seDiff, roc_paired_cmp_out$z, roc_paired_cmp_out$pValue))',
        '  }',
        '}',
        'roc_plot_df <- if (length(roc_plot_list) > 0) do.call(rbind, roc_plot_list) else data.frame(fpr = numeric(0), tpr = numeric(0), curve = character(0))',
        `parity_summary <- list(analysisKind = "roc", seMethod = ${rStr(seMethod)}, curves = roc_curves_out, comparison = roc_cmp_out, pairedComparison = roc_paired_cmp_out)`,
      );
    } else if (spec?.kind === 'one_sample_test') {
      const method = spec.method;
      const mu0 = spec.hypotheticalMean;
      const alpha = spec.alpha ?? 0.05;
      const ciPct = formatCiPctR(alpha);
      const alt = mapTailToR(spec.tail);
      const cc = spec.continuityCorrection !== false;
      const zh = spec.zeroHandling ?? 'wilcoxon';
      const targetCols = selectColLabels(spec.columnIds);

      lines.push(
        `# One-sample test (${method}, hypotheticalMean = ${mu0}, alternative = ${alt}, alpha = ${alpha})`,
        `os_cols <- ${rVecStr(targetCols)}`,
        'os_results <- list()',
        ...(method === 'wilcoxon_signed_rank' && zh === 'pratt'
          ? [
              `wilcoxon_pratt_1s_r <- function(d, correct = ${cc ? 'TRUE' : 'FALSE'}, alternative = ${rStr(alt)}) {`,
              '  n <- length(d); n_zero <- sum(d == 0); nz <- d[d != 0]',
              '  if (length(nz) == 0) return(list(statistic = 0, p.value = 1))',
              '  r_all <- rank(abs(d), ties.method = "average")',
              '  w_plus <- sum(r_all[d > 0])',
              '  tc <- table(abs(nz)); tie_sum <- sum(as.numeric(tc)^3 - as.numeric(tc))',
              '  mu <- (n * (n + 1) - n_zero * (n_zero + 1)) / 4',
              '  v <- (n * (n + 1) * (2 * n + 1) - n_zero * (n_zero + 1) * (2 * n_zero + 1)) / 24 - tie_sum / 48',
              '  sigma <- sqrt(max(0, v)); cc_v <- if (correct) 0.5 else 0',
              '  if (sigma <= 0) return(list(statistic = w_plus, p.value = 1))',
              '  p <- if (alternative == "two.sided") min(1, 2 * pnorm(max(0, abs(w_plus - mu) - cc_v) / sigma, lower.tail = FALSE)) else if (alternative == "greater") pnorm((w_plus - mu - cc_v) / sigma, lower.tail = FALSE) else pnorm((w_plus - mu + cc_v) / sigma)',
              '  list(statistic = w_plus, p.value = p)',
              '}',
            ]
          : []),
        'for (gname in os_cols) {',
        '  vals <- df$value[as.character(df$group) == gname & is.finite(df$value)]',
        ...(method === 'one_sample_t'
          ? [
              '  if (length(vals) >= 2L) {',
              `    res_os <- t.test(vals, mu = ${mu0}, alternative = ${rStr(alt)}, conf.level = ${1 - alpha})`,
              '    print(res_os)',
              `    cat(sprintf("One-sample t-test [%s vs %g]: mean = %.4f, t = %.4f, df = %.0f, p = %.6g, ${ciPct}%% CI = [%.4f, %.4f]\\n", gname, ${mu0}, mean(vals), unname(res_os$statistic), unname(res_os$parameter), res_os$p.value, res_os$conf.int[1], res_os$conf.int[2]))`,
              '    os_results[[length(os_results) + 1L]] <- list(group = gname, n = length(vals), mean = mean(vals), t = unname(res_os$statistic), df = unname(res_os$parameter), pValue = res_os$p.value, ciLower = res_os$conf.int[1], ciUpper = res_os$conf.int[2])',
              '  }',
            ]
          : zh === 'pratt'
            ? [
                '  if (length(vals) >= 1L) {',
                `    diffs <- vals - ${mu0}`,
                '    res_w <- wilcoxon_pratt_1s_r(diffs)',
                `    cat(sprintf("One-sample Wilcoxon (Pratt) [%s vs %g]: W+ = %.1f, p = %.6g\\n", gname, ${mu0}, res_w$statistic, res_w$p.value))`,
                '    os_results[[length(os_results) + 1L]] <- list(group = gname, n = length(vals), median = median(vals), statistic = unname(res_w$statistic), pValue = res_w$p.value)',
                '  }',
              ]
            : [
                '  if (length(vals) >= 1L) {',
                `    diffs <- vals - ${mu0}; nz <- diffs[diffs != 0]`,
                '    if (length(nz) == 0L) { w_s <- 0; p_v <- 1 } else {',
                '      has_ties <- length(unique(abs(nz))) < length(nz)',
                '      use_exact <- (length(nz) == length(diffs)) && !has_ties && length(nz) <= 20L',
                `      res_w <- wilcox.test(vals, mu = ${mu0}, exact = use_exact, correct = ${cc ? 'TRUE' : 'FALSE'}, alternative = ${rStr(alt)})`,
                '      w_s <- unname(res_w$statistic); p_v <- res_w$p.value',
                '    }',
                `    cat(sprintf("One-sample Wilcoxon [%s vs %g]: W+ = %.1f, p = %.6g\\n", gname, ${mu0}, w_s, p_v))`,
                '    os_results[[length(os_results) + 1L]] <- list(group = gname, n = length(vals), median = median(vals), statistic = w_s, pValue = p_v)',
                '  }',
              ]),
        '}',
        `parity_summary <- list(analysisKind = "one_sample_test", method = ${rStr(method)}, hypotheticalMean = ${mu0}, perGroup = os_results)`,
      );
    } else if (spec?.kind === 'two_sample_test') {
      const pair = scriptColumnPair(colTable, spec);
      const alt = mapTailToR(spec.tail);
      const alpha = spec.alpha ?? 0.05;
      const cc = spec.continuityCorrection !== false;

      if (!('error' in pair)) lines.push(`cat(${rStr(scriptComparison(colTable, spec, pair))}, "\\n", sep = "")`);
      if ('error' in pair) {
        const reason = `Two-sample comparison not exported: ${pair.error}`;
        lines.push(`message(${rStr(reason)})`);
      } else if (spec.method === 'ratio_paired_t') {
        lines.push(
          `g1 <- df[df$column_index == ${pair.a}, , drop = FALSE]`,
          `g2 <- df[df$column_index == ${pair.b}, , drop = FALSE]`,
          'paired <- merge(g1, g2, by = "subject", suffixes = c("_a", "_b"))',
          'paired <- paired[paired$value_a > 0 & paired$value_b > 0, , drop = FALSE]',
          'if (nrow(paired) >= 2) {',
          `  res_t <- t.test(log(paired$value_b), log(paired$value_a), paired = TRUE, alternative = ${rStr(alt)}, conf.level = ${1 - alpha})`,
          '  cat(sprintf("Ratio paired t-test: geom. mean ratio = %.4f, t = %.4f, df = %.0f, p = %.6g\\n", exp(unname(res_t$estimate)), unname(res_t$statistic), unname(res_t$parameter), res_t$p.value))',
          '  parity_summary <- list(analysisKind = "two_sample_test", method = "ratio_paired_t", t = unname(res_t$statistic), df = unname(res_t$parameter), pValue = res_t$p.value, meanDiff = unname(res_t$estimate), ciLower = res_t$conf.int[1], ciUpper = res_t$conf.int[2], geometricMeanRatio = exp(unname(res_t$estimate)))',
          '}',
        );
      } else if (spec.method === 'paired_t') {
        lines.push(
          `g1 <- df[df$column_index == ${pair.a}, , drop = FALSE]`,
          `g2 <- df[df$column_index == ${pair.b}, , drop = FALSE]`,
          'paired <- merge(g1, g2, by = "subject", suffixes = c("_a", "_b"))',
          'if (nrow(paired) >= 2) {',
          `  res_t <- t.test(paired$value_b, paired$value_a, paired = TRUE, alternative = ${rStr(alt)}, conf.level = ${1 - alpha})`,
          '  print(res_t)',
          '  parity_summary <- list(analysisKind = "two_sample_test", method = "paired_t", t = unname(res_t$statistic), df = unname(res_t$parameter), pValue = res_t$p.value, meanDiff = unname(res_t$estimate), ciLower = res_t$conf.int[1], ciUpper = res_t$conf.int[2])',
          '}',
        );
      } else if (spec.method === 'wilcoxon_signed_rank') {
        const zh = spec.zeroHandling ?? 'wilcoxon';
        lines.push(
          `g1 <- df[df$column_index == ${pair.a}, , drop = FALSE]`,
          `g2 <- df[df$column_index == ${pair.b}, , drop = FALSE]`,
          'paired <- merge(g1, g2, by = "subject", suffixes = c("_a", "_b"))',
          'if (nrow(paired) >= 1) {',
          '  diffs <- paired$value_b - paired$value_a',
          ...(zh === 'pratt'
            ? [
                '  # Pratt (1959) zero-handling: ranks zeros before dropping (base R wilcox.test() drops zeros!)',
                `  wilcoxon_pratt_r <- function(d, correct = ${cc ? 'TRUE' : 'FALSE'}, alternative = ${rStr(alt)}) {`,
                '    n <- length(d); n_zero <- sum(d == 0); nz <- d[d != 0]',
                '    if (length(nz) == 0) return(list(statistic = 0, p.value = 1))',
                '    r_all <- rank(abs(d), ties.method = "average")',
                '    w_plus <- sum(r_all[d > 0])',
                '    tc <- table(abs(nz)); tie_sum <- sum(as.numeric(tc)^3 - as.numeric(tc))',
                '    mu <- (n * (n + 1) - n_zero * (n_zero + 1)) / 4',
                '    v <- (n * (n + 1) * (2 * n + 1) - n_zero * (n_zero + 1) * (2 * n_zero + 1)) / 24 - tie_sum / 48',
                '    sigma <- sqrt(max(0, v)); cc_v <- if (correct) 0.5 else 0',
                '    if (sigma <= 0) return(list(statistic = w_plus, p.value = 1))',
                '    p <- if (alternative == "two.sided") min(1, 2 * pnorm(max(0, abs(w_plus - mu) - cc_v) / sigma, lower.tail = FALSE)) else if (alternative == "greater") pnorm((w_plus - mu - cc_v) / sigma, lower.tail = FALSE) else pnorm((w_plus - mu + cc_v) / sigma)',
                '    list(statistic = w_plus, p.value = p)',
                '  }',
                '  res_w <- wilcoxon_pratt_r(diffs)',
                '  cat(sprintf("Wilcoxon signed-rank (Pratt zero-handling): W+ = %.1f, p = %.6g\\n", res_w$statistic, res_w$p.value))',
                '  parity_summary <- list(analysisKind = "two_sample_test", method = "wilcoxon_signed_rank", zeroHandling = "pratt", statistic = unname(res_w$statistic), pValue = res_w$p.value)',
              ]
            : [
                '  nz <- diffs[diffs != 0]',
                '  if (length(nz) == 0) {',
                '    w_stat <- 0; p_val <- 1',
                '  } else {',
                '    has_ties <- length(unique(abs(nz))) < length(nz)',
                '    use_exact <- (length(nz) == length(diffs)) && !has_ties && length(nz) <= 20',
                `    res_w <- wilcox.test(paired$value_b, paired$value_a, paired = TRUE, exact = use_exact, correct = ${cc ? 'TRUE' : 'FALSE'}, alternative = ${rStr(alt)})`,
                '    print(res_w)',
                '    w_stat <- unname(res_w$statistic); p_val <- res_w$p.value',
                '  }',
                '  parity_summary <- list(analysisKind = "two_sample_test", method = "wilcoxon_signed_rank", zeroHandling = "wilcoxon", statistic = w_stat, pValue = p_val)',
              ]),
          '}',
        );
      } else if (spec.method === 'mann_whitney') {
        lines.push(
          `va <- df$value[df$column_index == ${pair.a}]`,
          `vb <- df$value[df$column_index == ${pair.b}]`,
          'if (length(va) >= 1 && length(vb) >= 1) {',
          '  comb <- c(va, vb)',
          '  has_ties <- length(unique(comb)) < length(comb)',
          '  use_exact <- !has_ties && length(va) <= 20 && length(vb) <= 20',
          `  res_u <- wilcox.test(va, vb, exact = use_exact, correct = ${cc ? 'TRUE' : 'FALSE'}, alternative = ${rStr(alt)})`,
          '  print(res_u)',
          '  parity_summary <- list(analysisKind = "two_sample_test", method = "mann_whitney", statistic = unname(res_u$statistic), pValue = res_u$p.value)',
          '}',
        );
      } else if (spec.method === 'student_t') {
        lines.push(
          `va <- df$value[df$column_index == ${pair.a}]`,
          `vb <- df$value[df$column_index == ${pair.b}]`,
          'if (length(va) >= 2 && length(vb) >= 2) {',
          `  res_t <- t.test(va, vb, var.equal = TRUE, alternative = ${rStr(alt)}, conf.level = ${1 - alpha})`,
          '  print(res_t)',
          '  parity_summary <- list(analysisKind = "two_sample_test", method = "student_t", t = unname(res_t$statistic), df = unname(res_t$parameter), pValue = res_t$p.value, meanDiff = mean(va) - mean(vb), ciLower = res_t$conf.int[1], ciUpper = res_t$conf.int[2])',
          '}',
        );
      } else {
        // welch_t
        lines.push(
          `va <- df$value[df$column_index == ${pair.a}]`,
          `vb <- df$value[df$column_index == ${pair.b}]`,
          'if (length(va) >= 2 && length(vb) >= 2) {',
          `  res_t <- t.test(va, vb, var.equal = FALSE, alternative = ${rStr(alt)}, conf.level = ${1 - alpha})`,
          '  print(res_t)',
          '  parity_summary <- list(analysisKind = "two_sample_test", method = "welch_t", t = unname(res_t$statistic), df = unname(res_t$parameter), pValue = res_t$p.value, meanDiff = mean(va) - mean(vb), ciLower = res_t$conf.int[1], ciUpper = res_t$conf.int[2])',
          '}',
        );
      }
    } else if (spec?.kind === 'reml_mixed') {
      lines.push(
        'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2 && requireNamespace("nlme", quietly = TRUE)) {',
        '  # Cell-means parameterization (0 + group) matches SigCurve / lme4 REML logLik identically',
        '  reml_cell <- nlme::lme(value ~ 0 + group, random = ~ 1 | subject, data = df, method = "REML", na.action = na.omit)',
        '  vc <- nlme::VarCorr(reml_cell)',
        '  var_subj <- as.numeric(vc[1, "Variance"]); var_res <- as.numeric(vc[2, "Variance"])',
        '  reml_int <- nlme::lme(value ~ group, random = ~ 1 | subject, data = df, method = "REML", na.action = na.omit)',
        '  an_r <- anova(reml_int)',
        '  print(an_r)',
        '  f_v <- an_r["group", "F-value"]; df_n <- an_r["group", "numDF"]; df_d <- an_r["group", "denDF"]; p_v <- an_r["group", "p-value"]',
        '  cat(sprintf("1-Way RM REML: F(%d, %.1f) = %.4f, p = %.6g, varSubject = %.4f, varResidual = %.4f, logLik = %.4f\\n", df_n, df_d, f_v, p_v, var_subj, var_res, as.numeric(logLik(reml_cell))))',
        '  parity_summary <- list(analysisKind = "reml_mixed", design = "one_way_rm", converged = TRUE, f = f_v, dfNum = df_n, dfDen = df_d, pValue = p_v, logLik = as.numeric(logLik(reml_cell)), varSubject = var_subj, varResidual = var_res)',
        '}',
      );
    } else if (spec?.kind === 'outliers') {
      const method = spec.method;
      const qPercent = spec.qPercent ?? 1.0;
      const alpha = spec.alpha ?? 0.05;
      const selectedCols = selectColLabels(spec.columnIds);

      if (method === 'rout') {
        lines.push(
          `# Motulsky & Brown (2006) ROUT Outlier Detection (Lorentzian robust fit + RSDR + BH-FDR, Q = ${qPercent}%)`,
          'fit_lorentzian_loc_r <- function(x, init_mu, scale_v) {',
          '  inv_s <- 1 / scale_v',
          '  eval_loss <- function(mu) sum(log1p(((x - mu) * inv_s)^2))',
          '  mu <- init_mu; loss <- eval_loss(mu)',
          '  for (it in seq_len(60L)) {',
          '    r <- (x - mu) * inv_s; w <- 1 / (1 + r * r)',
          '    ws <- sum(w); if (ws <= 0) break',
          '    next_mu <- sum(w * x) / ws',
          '    next_loss <- eval_loss(next_mu)',
          '    diff_v <- abs(next_mu - mu)',
          '    if (next_loss <= loss) { mu <- next_mu; loss <- next_loss }',
          '    if (diff_v <= 1e-13 * max(1, abs(mu))) break',
          '  }',
          '  for (it in seq_len(30L)) {',
          '    r <- (x - mu) * inv_s; d <- 1 + r * r',
          '    grad <- sum((-2 * r * inv_s) / d)',
          '    hess <- sum((2 * (1 - r * r) * inv_s * inv_s) / (d * d))',
          '    if (abs(grad) <= 1e-14 * inv_s * length(x)) break',
          '    if (hess <= 1e-12 * inv_s * inv_s) break',
          '    step <- -grad / hess; accepted <- FALSE',
          '    for (ls in seq_len(12L)) {',
          '      cand <- mu + step; cand_loss <- eval_loss(cand)',
          '      if (cand_loss <= loss) { mu <- cand; loss <- cand_loss; accepted <- TRUE; break }',
          '      step <- step * 0.5',
          '    }',
          '    if (!accepted || abs(step) <= 1e-14 * max(1, abs(mu))) break',
          '  }',
          '  mu',
          '}',
          'rout_outliers_r <- function(x, row_indices, q_percent = 1.0) {',
          '  n <- length(x); df_r <- n - 1L',
          '  if (n < 3L) {',
          '    loc <- if (n > 0L) median(x) else NA_real_',
          '    return(list(n = n, location = loc, rsdr = 0, flagged = rep(FALSE, n), tScores = rep(0, n), pValues = rep(1, n), qValues = rep(1, n), rowIndices = row_indices))',
          '  }',
          '  med <- median(x); mad_v <- median(abs(x - med))',
          '  scale_v <- if (mad_v > 0) mad_v / 0.6744897501960817 else stats::sd(x)',
          '  if (!is.finite(scale_v) || scale_v <= 0) {',
          '    return(list(n = n, location = med, rsdr = 0, flagged = rep(FALSE, n), tScores = rep(0, n), pValues = rep(1, n), qValues = rep(1, n), rowIndices = row_indices))',
          '  }',
          '  loc <- fit_lorentzian_loc_r(x, med, scale_v)',
          '  res <- x - loc; abs_res <- abs(res)',
          '  p68 <- as.numeric(stats::quantile(abs_res, probs = 0.6826894921370858, type = 7, names = FALSE))',
          '  rsdr <- p68 * (n / df_r)',
          '  scale_floor <- max(1e-300, max(abs(x), abs_res) * 1e-12)',
          '  if (max(abs_res) <= scale_floor) {',
          '    return(list(n = n, location = loc, rsdr = rsdr, flagged = rep(FALSE, n), tScores = rep(0, n), pValues = rep(1, n), qValues = rep(1, n), rowIndices = row_indices))',
          '  }',
          '  eff_rsdr <- max(rsdr, scale_floor)',
          '  t_scores <- abs_res / eff_rsdr',
          '  p_vals <- pmin(1, 2 * pt(t_scores, df = df_r, lower.tail = FALSE))',
          '  ord <- order(abs_res)',
          '  q_vals <- numeric(n); min_q <- 1.0',
          '  for (pos in seq_len(n)) {',
          '    idx <- ord[pos]; rank_top <- n - pos + 1L',
          '    q_raw <- (p_vals[idx] * n) / rank_top',
          '    if (q_raw < min_q) min_q <- q_raw',
          '    q_vals[idx] <- min(1.0, min_q)',
          '  }',
          '  q_frac <- q_percent / 100',
          '  start_pos <- max(1L, as.integer(floor(0.7 * n)) + 1L)',
          '  first_pos <- 0L',
          '  if (start_pos <= n) {',
          '    for (pos in seq(n, start_pos, by = -1L)) {',
          '      rank_top <- n - pos + 1L',
          '      alpha_i <- (q_frac * rank_top) / n',
          '      if (p_vals[ord[pos]] <= alpha_i) first_pos <- pos',
          '    }',
          '  }',
          '  flagged <- rep(FALSE, n)',
          '  if (first_pos > 0L) flagged[ord[first_pos:n]] <- TRUE',
          '  list(n = n, location = loc, rsdr = rsdr, flagged = flagged, tScores = t_scores, pValues = p_vals, qValues = q_vals, rowIndices = row_indices)',
          '}',
          `out_target_cols <- ${rVecStr(selectedCols)}`,
          'out_groups <- list(); out_plot_list <- list(); out_center_list <- list()',
          'for (gname in out_target_cols) {',
          '  sub <- df[as.character(df$group) == gname & is.finite(df$value), , drop = FALSE]',
          '  if (nrow(sub) == 0L) next',
          '  r_idx <- as.integer(as.character(sub$subject)) - 1L',
          `  rr <- rout_outliers_r(sub$value, r_idx, q_percent = ${qPercent})`,
          '  det_list <- lapply(seq_len(rr$n), function(k) list(rowIndex = rr$rowIndices[k], value = sub$value[k], score = rr$tScores[k], pValue = rr$pValues[k], qValue = rr$qValues[k], flagged = rr$flagged[k]))',
          '  fl_vals <- sub$value[rr$flagged]; fl_rows <- rr$rowIndices[rr$flagged]',
          '  out_groups[[length(out_groups) + 1L]] <- list(group = gname, n = rr$n, robustMean = rr$location, rsdr = rr$rsdr, outlierCount = length(fl_vals), flaggedCount = length(fl_vals), flaggedValues = as.list(unname(fl_vals)), flaggedIndices = as.list(unname(fl_rows)), detected = det_list)',
          '  out_plot_list[[length(out_plot_list) + 1L]] <- data.frame(group = factor(rep(gname, rr$n), levels = out_target_cols), value = sub$value, status = ifelse(rr$flagged, "Outlier", "Normal"))',
          '  out_center_list[[length(out_center_list) + 1L]] <- data.frame(group = factor(gname, levels = out_target_cols), center = rr$location, spread = rr$rsdr)',
          `  cat(sprintf("ROUT (Q=%g%%) [%s]: n=%d, robustMean=%.4f, RSDR=%.4f, flagged=%d%s\\n", ${qPercent}, gname, rr$n, rr$location, rr$rsdr, length(fl_vals), if (length(fl_vals) > 0L) paste0(" (", paste(signif(fl_vals, 6), collapse = ", "), ")") else ""))`,
          '}',
          'outlier_plot_df <- if (length(out_plot_list) > 0L) do.call(rbind, out_plot_list) else data.frame(group = factor(character(0)), value = numeric(0), status = character(0))',
          'outlier_center_df <- if (length(out_center_list) > 0L) do.call(rbind, out_center_list) else data.frame(group = factor(character(0)), center = numeric(0), spread = numeric(0))',
          `parity_summary <- list(analysisKind = "outliers", method = "rout", qPercent = ${qPercent}, perGroup = out_groups)`,
        );
      } else {
        lines.push(
          `# Grubbs' ESD Outlier Test (two-sided, alpha = ${alpha})`,
          'grubbs_test_r <- function(x, row_indices, alpha = 0.05) {',
          '  n <- length(x)',
          '  if (n < 3L) return(list(n = n, mean = if (n > 0L) mean(x) else NA_real_, sd = NA_real_, g = 0, gCrit = NA_real_, outlierPos = NA_integer_, outlierRowIndex = NA_integer_, outlierValue = NA_real_, pValue = 1, isOutlier = FALSE))',
          '  m <- mean(x); s <- stats::sd(x)',
          '  if (!is.finite(s) || s <= 0) return(list(n = n, mean = m, sd = 0, g = 0, gCrit = NA_real_, outlierPos = NA_integer_, outlierRowIndex = NA_integer_, outlierValue = NA_real_, pValue = 1, isOutlier = FALSE))',
          '  devs <- abs(x - m); idx <- which.max(devs)',
          '  g_stat <- devs[idx] / s',
          '  t_crit <- qt(1 - alpha / (2 * n), df = n - 2L)',
          '  g_crit <- ((n - 1) / sqrt(n)) * sqrt((t_crit^2) / (n - 2 + t_crit^2))',
          '  max_g2 <- ((n - 1)^2) / n',
          '  denom <- max(1e-300, max_g2 - g_stat^2)',
          '  t_obs <- sqrt(max(0, ((n - 2) * g_stat^2) / denom))',
          '  p_val <- min(1, 2 * n * pt(t_obs, df = n - 2L, lower.tail = FALSE))',
          '  is_out <- g_stat > g_crit',
          '  list(n = n, mean = m, sd = s, g = g_stat, gCrit = g_crit, outlierPos = idx, outlierRowIndex = row_indices[idx], outlierValue = x[idx], pValue = p_val, isOutlier = is_out)',
          '}',
          `out_target_cols <- ${rVecStr(selectedCols)}`,
          'out_groups <- list(); out_plot_list <- list(); out_center_list <- list()',
          'for (gname in out_target_cols) {',
          '  sub <- df[as.character(df$group) == gname & is.finite(df$value), , drop = FALSE]',
          '  if (nrow(sub) == 0L) next',
          '  r_idx <- as.integer(as.character(sub$subject)) - 1L',
          `  gr <- grubbs_test_r(sub$value, r_idx, alpha = ${alpha})`,
          '  flagged_vec <- rep(FALSE, nrow(sub))',
          '  det_list <- list()',
          '  if (!is.na(gr$outlierPos)) {',
          '    flagged_vec[gr$outlierPos] <- gr$isOutlier',
          '    det_list[[1L]] <- list(rowIndex = gr$outlierRowIndex, value = gr$outlierValue, score = gr$g, pValue = gr$pValue, flagged = gr$isOutlier)',
          '  }',
          '  fl_vals <- sub$value[flagged_vec]; fl_rows <- r_idx[flagged_vec]',
          '  out_groups[[length(out_groups) + 1L]] <- list(group = gname, n = gr$n, mean = gr$mean, sd = gr$sd, g = gr$g, gCrit = gr$gCrit, pValue = gr$pValue, isOutlier = gr$isOutlier, outlierCount = length(fl_vals), flaggedCount = length(fl_vals), flaggedValues = as.list(unname(fl_vals)), flaggedIndices = as.list(unname(fl_rows)), detected = det_list)',
          '  out_plot_list[[length(out_plot_list) + 1L]] <- data.frame(group = factor(rep(gname, nrow(sub)), levels = out_target_cols), value = sub$value, status = ifelse(flagged_vec, "Outlier", "Normal"))',
          '  out_center_list[[length(out_center_list) + 1L]] <- data.frame(group = factor(gname, levels = out_target_cols), center = gr$mean, spread = if (is.finite(gr$sd)) gr$sd else 0)',
          `  cat(sprintf("Grubbs (alpha=%g) [%s]: n=%d, G=%.4f (Gcrit=%.4f), p=%.6g, outlier=%s\\n", ${alpha}, gname, gr$n, gr$g, gr$gCrit, gr$pValue, if (gr$isOutlier) sprintf("TRUE (%.6g)", gr$outlierValue) else "FALSE"))`,
          '}',
          'outlier_plot_df <- if (length(out_plot_list) > 0L) do.call(rbind, out_plot_list) else data.frame(group = factor(character(0)), value = numeric(0), status = character(0))',
          'outlier_center_df <- if (length(out_center_list) > 0L) do.call(rbind, out_center_list) else data.frame(group = factor(character(0)), center = numeric(0), spread = numeric(0))',
          `parity_summary <- list(analysisKind = "outliers", method = "grubbs", alpha = ${alpha}, perGroup = out_groups)`,
        );
      }
    } else if (spec?.kind === 'one_way_anova' && spec.method === 'rm_one_way') {
      const sphCorr = spec.sphericityCorrection ?? 'geisser_greenhouse';
      const { method: postHocMethod, omitted } = scriptPostHoc(spec);
      if (omitted) lines.push(`message(${rStr(omitted)})`);
      const postHocFamily =
        spec.postHoc?.family ?? (postHocMethod === 'dunnett' ? 'vs_control' : 'all_pairs');
      const alpha = spec.alpha ?? 0.05;
      const fdrQ = spec.postHoc?.fdrQ ?? alpha;
      const selectedCols = selectColLabels(spec.columnIds);
      const ctrlName = spec.postHoc?.controlGroupId
        ? findColName(spec.postHoc.controlGroupId, 0)
        : (selectedCols[0] ?? '');

      lines.push(
        `# 1-Way Repeated-Measures ANOVA (subject error stratum + exact GG & Lecoutre HF sphericity, correction = ${sphCorr})`,
        `rm_levels <- ${rVecStr(selectedCols)}`,
        'df_rm_sub <- df[as.character(df$group) %in% rm_levels & is.finite(df$value), , drop = FALSE]',
        'df_rm_sub$group <- factor(as.character(df_rm_sub$group), levels = rm_levels)',
        'subj_ids <- unique(as.character(df_rm_sub$subject))',
        'k_rm <- length(rm_levels)',
        'Y_rows <- list(); complete_subjs <- character(0)',
        'for (sid in subj_ids) {',
        '  s_sub <- df_rm_sub[as.character(df_rm_sub$subject) == sid, , drop = FALSE]',
        '  if (nrow(s_sub) == k_rm && length(unique(as.character(s_sub$group))) == k_rm) {',
        '    ord_g <- match(rm_levels, as.character(s_sub$group))',
        '    vals <- s_sub$value[ord_g]',
        '    if (all(is.finite(vals))) {',
        '      Y_rows[[length(Y_rows) + 1L]] <- vals',
        '      complete_subjs <- c(complete_subjs, sid)',
        '    }',
        '  }',
        '}',
        'n_subj <- length(complete_subjs)',
        'if (n_subj >= 2L && k_rm >= 2L) {',
        '  Y_mat <- do.call(rbind, Y_rows)',
        '  colnames(Y_mat) <- rm_levels',
        '  df_rm <- df_rm_sub[as.character(df_rm_sub$subject) %in% complete_subjs, , drop = FALSE]',
        '  df_rm$subject <- factor(as.character(df_rm$subject), levels = complete_subjs)',
        '  fit_rm <- aov(value ~ group + Error(subject / group), data = df_rm)',
        '  sm_rm <- summary(fit_rm)',
        '  print(sm_rm)',
        '  within_tbl <- sm_rm[["Error: subject:group"]][[1]]',
        '  ss_cond <- unname(within_tbl["group", "Sum Sq"])',
        '  df1_raw <- unname(within_tbl["group", "Df"])',
        '  ss_err <- unname(within_tbl["Residuals", "Sum Sq"])',
        '  df2_raw <- unname(within_tbl["Residuals", "Df"])',
        '  ms_err <- unname(within_tbl["Residuals", "Mean Sq"])',
        '  f_val <- unname(within_tbl["group", "F value"])',
        '  # Exact Geisser-Greenhouse & Lecoutre (1991) Huynh-Feldt sphericity via orthonormal Helmert contrasts',
        '  q_sph <- k_rm - 1L',
        '  if (q_sph <= 1L) {',
        '    eps_gg <- 1.0; eps_hf <- 1.0',
        '  } else {',
        '    C_h <- matrix(0, nrow = q_sph, ncol = k_rm)',
        '    for (ri in seq_len(q_sph)) {',
        '      nrm <- sqrt(ri * (ri + 1))',
        '      C_h[ri, seq_len(ri)] <- 1 / nrm',
        '      C_h[ri, ri + 1L] <- -ri / nrm',
        '    }',
        '    Yc <- scale(Y_mat, center = TRUE, scale = FALSE)',
        '    Z_mat <- Yc %*% t(C_h)',
        '    E_ssp <- crossprod(Z_mat)',
        '    tr_e <- sum(diag(E_ssp)); tr_e2 <- sum(E_ssp * E_ssp)',
        '    raw_gg <- if (tr_e2 > 0) (tr_e * tr_e) / (q_sph * tr_e2) else 1.0',
        '    eps_gg <- max(1 / q_sph, min(1.0, raw_gg))',
        '    df_s <- n_subj - 1',
        '    hf_num <- (df_s + 1) * q_sph * eps_gg - 2',
        '    hf_den <- q_sph * (df_s - q_sph * eps_gg)',
        '    raw_hf <- if (hf_den > 0) hf_num / hf_den else eps_gg',
        '    eps_hf <- max(eps_gg, min(1.0, raw_hf))',
        '  }',
        '  p_uncorr <- if (is.finite(f_val)) pf(f_val, df1_raw, df2_raw, lower.tail = FALSE) else if (f_val == Inf) 0 else 1',
        '  p_gg <- if (is.finite(f_val)) pf(f_val, df1_raw * eps_gg, df2_raw * eps_gg, lower.tail = FALSE) else if (f_val == Inf) 0 else 1',
        '  p_hf <- if (is.finite(f_val)) pf(f_val, df1_raw * eps_hf, df2_raw * eps_hf, lower.tail = FALSE) else if (f_val == Inf) 0 else 1',
        `  sph_corr <- ${rStr(sphCorr)}`,
        '  active_eps <- if (sph_corr == "geisser_greenhouse") eps_gg else if (sph_corr == "huynh_feldt") eps_hf else 1.0',
        '  active_p <- if (sph_corr == "geisser_greenhouse") p_gg else if (sph_corr == "huynh_feldt") p_hf else p_uncorr',
        '  df1_eff <- df1_raw * active_eps; df2_eff <- df2_raw * active_eps',
        '  cat(sprintf("1-Way RM ANOVA (n=%d subjects, k=%d conditions): F(%.3f, %.3f) = %.4f, p(%s) = %.6g [uncorr p=%.6g, GG eps=%.4f p=%.6g, HF eps=%.4f p=%.6g]\\n", n_subj, k_rm, df1_eff, df2_eff, f_val, sph_corr, active_p, p_uncorr, eps_gg, p_gg, eps_hf, p_hf))',
        ...(postHocMethod
          ? [
              '  # Within-subjects pairwise post-hoc using MS_error and df2_raw',
              '  ms_c <- colMeans(Y_mat)',
              `  ctrl_idx <- match(${rStr(ctrlName)}, rm_levels); if (is.na(ctrl_idx)) ctrl_idx <- 1L`,
              '  pairs_i <- integer(0); pairs_j <- integer(0)',
              ...(postHocFamily === 'vs_control'
                ? ['  for (i in seq_len(k_rm)) if (i != ctrl_idx) { pairs_i <- c(pairs_i, i); pairs_j <- c(pairs_j, ctrl_idx) }']
                : ['  for (i in seq_len(k_rm - 1L)) for (j in (i + 1L):k_rm) { pairs_i <- c(pairs_i, i); pairs_j <- c(pairs_j, j) }']),
              '  m_cmp <- length(pairs_i)',
              '  diffs <- numeric(m_cmp); stats_v <- numeric(m_cmp); raw_ps <- numeric(m_cmp); adj_ps <- rep(1, m_cmp)',
              `  ph_method <- ${rStr(postHocMethod)}`,
              ...(postHocMethod === 'dunnett' ? DUNNETT_HELPER_R.map((line) => `  ${line}`) : []),
              '  se_rm <- sqrt(ms_err * (2 / n_subj))',
              '  for (idx_ in seq_len(m_cmp)) {',
              '    i <- pairs_i[idx_]; j <- pairs_j[idx_]',
              '    diffs[idx_] <- ms_c[i] - ms_c[j]',
              '    if (ph_method == "tukey") {',
              '      q_v <- if (se_rm > 0) abs(diffs[idx_]) / sqrt(ms_err / n_subj) else 0',
              '      stats_v[idx_] <- q_v; raw_ps[idx_] <- ptukey(q_v, k_rm, df2_raw, lower.tail = FALSE); adj_ps[idx_] <- raw_ps[idx_]',
              '    } else {',
              '      t_v <- if (se_rm > 0) diffs[idx_] / se_rm else 0',
              '      stats_v[idx_] <- t_v; raw_ps[idx_] <- min(1, 2 * pt(abs(t_v), df = df2_raw, lower.tail = FALSE))',
              '    }',
              '  }',
              '  if (ph_method == "bonferroni") {',
              '    adj_ps <- pmin(1, m_cmp * raw_ps)',
              '  } else if (ph_method == "sidak") {',
              '    adj_ps <- ifelse(raw_ps >= 1, 1, pmin(1, pmax(0, -expm1(m_cmp * log1p(-raw_ps)))))',
              '  } else if (ph_method == "holm_sidak") {',
              '    ord_p <- order(raw_ps); run_max <- 0',
              '    for (rk in seq_len(m_cmp)) {',
              '      ix <- ord_p[rk]; pv <- raw_ps[ix]',
              '      val <- if (pv >= 1) 1 else if (pv <= 0) 0 else min(1, -expm1((m_cmp - rk + 1) * log1p(-pv)))',
              '      run_max <- max(run_max, val); adj_ps[ix] <- run_max',
              '    }',
              '  } else if (ph_method %in% c("bh_fdr", "bky_fdr")) {',
              '    bh <- p.adjust(raw_ps, method = "BH")',
              '    if (ph_method == "bh_fdr") adj_ps <- bh else {',
              `      q_tgt <- ${fdrQ}; q_prime <- q_tgt / (1 + q_tgt); ord_p <- order(raw_ps)`,
              '      hits <- which(raw_ps[ord_p] <= (seq_len(m_cmp) / m_cmp) * q_prime)',
              '      r1 <- if (length(hits) > 0L) max(hits) else 0L; m0 <- m_cmp - r1',
              '      adj_ps <- pmin(1, bh * ((if (m0 == 0L) m_cmp else m0) / m_cmp) * (1 + q_tgt))',
              '    }',
              '  }',
              ...(postHocMethod === 'dunnett'
                ? ['  adj_ps <- vapply(stats_v, function(t_v) dunnett_exact_p_r(abs(t_v), rep(sqrt(0.5), m_cmp), df2_raw), numeric(1))']
                : []),
              '  ph_out <- lapply(seq_len(m_cmp), function(idx_) list(groupA = rm_levels[pairs_i[idx_]], groupB = rm_levels[pairs_j[idx_]], meanDiff = diffs[idx_], statistic = stats_v[idx_], rawPValue = raw_ps[idx_], adjustedPValue = adj_ps[idx_]))',
              '  parity_summary <- list(analysisKind = "one_way_anova", method = "rm_one_way", f = f_val, df1 = df1_eff, df2 = df2_eff, df1Raw = df1_raw, df2Raw = df2_raw, pValue = active_p, uncorrectedPValue = p_uncorr, ggPValue = p_gg, hfPValue = p_hf, epsilonGG = eps_gg, epsilonHF = eps_hf, sphericityCorrection = sph_corr, nSubjects = n_subj, postHocMethod = ph_method, postHoc = ph_out)',
            ]
          : [
              '  parity_summary <- list(analysisKind = "one_way_anova", method = "rm_one_way", f = f_val, df1 = df1_eff, df2 = df2_eff, df1Raw = df1_raw, df2Raw = df2_raw, pValue = active_p, uncorrectedPValue = p_uncorr, ggPValue = p_gg, hfPValue = p_hf, epsilonGG = eps_gg, epsilonHF = eps_hf, sphericityCorrection = sph_corr, nSubjects = n_subj)',
            ]),
        '}',
      );
    } else if (spec?.kind === 'one_way_anova' && spec.method === 'kruskal_wallis') {
      const { method: kwPostHoc, omitted } = scriptPostHoc(spec);
      if (omitted) lines.push(`message(${rStr(omitted)})`);
      const kwFamily = spec.postHoc?.family ?? 'all_pairs';
      const ctrlName = findColName(spec.postHoc?.controlGroupId, 0);
      const selectedCols = selectColLabels(spec.columnIds);
      lines.push(
        `kw_cols <- ${rVecStr(selectedCols)}`,
        'df_kw <- df[as.character(df$group) %in% kw_cols, , drop = FALSE]',
        'df_kw$group <- factor(as.character(df_kw$group), levels = kw_cols)',
        'if (nrow(df_kw) > 0 && nlevels(droplevels(df_kw$group)) >= 2) {',
        '  kw <- kruskal.test(value ~ group, data = df_kw)',
        '  print(kw)',
        ...(kwPostHoc === 'dunn'
          ? [
              '  lvls <- levels(droplevels(df_kw$group)); k_g <- length(lvls); N_tot <- nrow(df_kw)',
              '  rk <- rank(df_kw$value, ties.method = "average")',
              '  tc <- table(df_kw$value); tie_sum <- sum(as.numeric(tc)^3 - as.numeric(tc))',
              '  base_var <- (N_tot * (N_tot + 1)) / 12 - tie_sum / (12 * (N_tot - 1))',
              '  mr <- vapply(lvls, function(g) mean(rk[df_kw$group == g]), numeric(1))',
              '  ns <- vapply(lvls, function(g) sum(df_kw$group == g), numeric(1))',
              `  ctrl_idx <- match(${rStr(ctrlName)}, lvls); if (is.na(ctrl_idx)) ctrl_idx <- 1L`,
              '  pairs_i <- integer(0); pairs_j <- integer(0)',
              ...(kwFamily === 'vs_control'
                ? ['  for (i in seq_len(k_g)) if (i != ctrl_idx) { pairs_i <- c(pairs_i, i); pairs_j <- c(pairs_j, ctrl_idx) }']
                : ['  for (i in seq_len(k_g - 1)) for (j in (i + 1):k_g) { pairs_i <- c(pairs_i, i); pairs_j <- c(pairs_j, j) }']),
              '  m_cmp <- length(pairs_i); ph_out <- list()',
              '  for (idx_ in seq_len(m_cmp)) {',
              '    i <- pairs_i[idx_]; j <- pairs_j[idx_]',
              '    dr <- mr[i] - mr[j]; sr <- sqrt(max(0, base_var * (1 / ns[i] + 1 / ns[j])))',
              '    zr <- if (sr > 0) dr / sr else 0; rp <- min(1, 2 * pnorm(abs(zr), lower.tail = FALSE))',
              '    ph_out[[length(ph_out) + 1]] <- list(groupA = lvls[i], groupB = lvls[j], meanDiff = dr, statistic = zr, rawPValue = rp, adjustedPValue = min(1, m_cmp * rp))',
              '  }',
              '  parity_summary <- list(analysisKind = "one_way_anova", method = "kruskal_wallis", statistic = unname(kw$statistic), df1 = unname(kw$parameter), pValue = kw$p.value, postHocMethod = "dunn", postHoc = ph_out)',
            ]
          : [
              '  parity_summary <- list(analysisKind = "one_way_anova", method = "kruskal_wallis", statistic = unname(kw$statistic), df1 = unname(kw$parameter), pValue = kw$p.value)',
            ]),
        '}',
      );
    } else if (spec?.kind === 'one_way_anova' && spec.method === 'welch') {
      const { method: welchPostHoc, omitted } = scriptPostHoc(spec);
      if (omitted) lines.push(`message(${rStr(omitted)})`);
      const selectedCols = selectColLabels(spec.columnIds);
      lines.push(
        `welch_cols <- ${rVecStr(selectedCols)}`,
        'df_w <- df[as.character(df$group) %in% welch_cols, , drop = FALSE]',
        'df_w$group <- factor(as.character(df_w$group), levels = welch_cols)',
        'if (nrow(df_w) > 0 && nlevels(droplevels(df_w$group)) >= 2) {',
        '  wt <- oneway.test(value ~ group, data = df_w, var.equal = FALSE)',
        '  print(wt)',
        ...(welchPostHoc === 'games_howell'
          ? [
              '  lvls <- levels(droplevels(df_w$group)); k_g <- length(lvls)',
              '  ph_out <- list()',
              '  for (i in seq_len(k_g - 1)) for (j in (i + 1):k_g) {',
              '    vi <- df_w$value[df_w$group == lvls[i]]; vj <- df_w$value[df_w$group == lvls[j]]',
              '    diff_v <- mean(vi) - mean(vj); va <- var(vi) / length(vi); vb <- var(vj) / length(vj); se2 <- va + vb',
              '    df_ij <- if (se2 > 0) (se2^2) / (va^2 / (length(vi) - 1) + vb^2 / (length(vj) - 1)) else (length(vi) + length(vj) - 2)',
              '    q_v <- if (se2 > 0) abs(diff_v) / sqrt(0.5 * se2) else 0',
              '    adj_p <- ptukey(q_v, k_g, df_ij, lower.tail = FALSE)',
              '    ph_out[[length(ph_out) + 1]] <- list(groupA = lvls[i], groupB = lvls[j], meanDiff = diff_v, statistic = q_v, df = df_ij, adjustedPValue = adj_p)',
              '  }',
              '  parity_summary <- list(analysisKind = "one_way_anova", method = "welch", f = unname(wt$statistic), df1 = unname(wt$parameter[1]), df2 = unname(wt$parameter[2]), pValue = wt$p.value, postHocMethod = "games_howell", postHoc = ph_out)',
            ]
          : [
              '  parity_summary <- list(analysisKind = "one_way_anova", method = "welch", f = unname(wt$statistic), df1 = unname(wt$parameter[1]), df2 = unname(wt$parameter[2]), pValue = wt$p.value)',
            ]),
        '}',
      );
    } else if (spec?.kind === 'one_way_anova' && spec.method === 'ordinary') {
      const { method: postHocMethod, omitted } = scriptPostHoc(spec);
      if (omitted) lines.push(`message(${rStr(omitted)})`);
      const postHocFamily = spec.postHoc?.family ?? (postHocMethod === 'dunnett' ? 'vs_control' : 'all_pairs');
      const alpha = spec.alpha ?? 0.05;
      const fdrQ = spec.postHoc?.fdrQ ?? alpha;
      const effPostHoc = omitted ? undefined : (postHocMethod ?? 'tukey');
      const ctrlName = findColName(spec.postHoc?.controlGroupId, 0);
      const selectedCols = selectColLabels(spec.columnIds);
      lines.push(
        `aov_cols <- ${rVecStr(selectedCols)}`,
        'df_aov <- df[as.character(df$group) %in% aov_cols, , drop = FALSE]',
        'df_aov$group <- factor(as.character(df_aov$group), levels = aov_cols)',
      );

      if (!effPostHoc) {
        lines.push(
          'if (nrow(df_aov) > 0 && nlevels(droplevels(df_aov$group)) >= 2) {',
          '  sm <- summary(aov(value ~ group, data = df_aov))[[1]]',
          '  print(sm)',
          '  parity_summary <- list(analysisKind = "one_way_anova", method = "ordinary", f = sm[1, "F value"], df1 = sm[1, "Df"], df2 = sm[2, "Df"], pValue = sm[1, "Pr(>F)"])',
          '}',
        );
      } else if (effPostHoc === 'dunnett') {
        lines.push(
          ...DUNNETT_HELPER_R,
          'if (nrow(df_aov) > 0 && nlevels(droplevels(df_aov$group)) >= 2) {',
          '  fit_aov <- aov(value ~ group, data = df_aov)',
          '  sm <- summary(fit_aov)[[1]]',
          '  print(sm)',
          '  df1 <- sm[1, "Df"]; df2 <- sm[2, "Df"]; mse <- sm[2, "Mean Sq"]',
          '  lvls <- levels(droplevels(df_aov$group))',
          `  ctrl_idx <- match(${rStr(ctrlName)}, lvls); if (is.na(ctrl_idx)) ctrl_idx <- 1L`,
          '  ns <- vapply(lvls, function(g) sum(df_aov$group == g), numeric(1))',
          '  ms <- vapply(lvls, function(g) mean(df_aov$value[df_aov$group == g]), numeric(1))',
          '  trt_idx <- setdiff(seq_along(lvls), ctrl_idx)',
          '  lambdas <- sqrt(ns[trt_idx] / (ns[ctrl_idx] + ns[trt_idx]))',
          '  ph_out <- list()',
          '  for (k_i in seq_along(trt_idx)) {',
          '    i <- trt_idx[k_i]',
          '    diff_v <- ms[i] - ms[ctrl_idx]',
          '    se_v <- sqrt(mse * (1 / ns[i] + 1 / ns[ctrl_idx]))',
          '    t_v <- if (se_v > 0) diff_v / se_v else 0',
          '    adj_p <- dunnett_exact_p_r(abs(t_v), lambdas, df2)',
          '    ph_out[[k_i]] <- list(groupA = lvls[i], groupB = lvls[ctrl_idx], meanDiff = diff_v, statistic = t_v, adjustedPValue = adj_p)',
          '    cat(sprintf("  Dunnett %s vs %s: diff = %.4f, t = %.4f, adj.p = %.6g\\n", lvls[i], lvls[ctrl_idx], diff_v, t_v, adj_p))',
          '  }',
          '  if (requireNamespace("emmeans", quietly = TRUE)) {',
          '    print(emmeans::contrast(emmeans::emmeans(fit_aov, ~ group), method = "trt.vs.ctrl", ref = ctrl_idx))',
          '  }',
          '  parity_summary <- list(analysisKind = "one_way_anova", method = "ordinary", f = sm[1, "F value"], df1 = df1, df2 = df2, pValue = sm[1, "Pr(>F)"], postHocMethod = "dunnett", postHoc = ph_out)',
          '}',
        );
      } else if (effPostHoc === 'tukey') {
        lines.push(
          'if (nrow(df_aov) > 0 && nlevels(droplevels(df_aov$group)) >= 2) {',
          '  fit_aov <- aov(value ~ group, data = df_aov)',
          '  sm <- summary(fit_aov)[[1]]',
          '  print(sm)',
          '  tk <- TukeyHSD(fit_aov)',
          '  print(tk)',
          '  if (requireNamespace("emmeans", quietly = TRUE)) {',
          '    print(emmeans::emmeans(fit_aov, pairwise ~ group, adjust = "tukey"))',
          '  }',
          '  lvls <- levels(droplevels(df_aov$group))',
          '  tk_mat <- tk$group',
          '  ph_out <- list()',
          '  for (i in seq_len(length(lvls) - 1)) {',
          '    for (j in (i + 1):length(lvls)) {',
          '      rn <- paste0(lvls[j], "-", lvls[i])',
          '      if (rn %in% rownames(tk_mat)) {',
          '        ph_out[[length(ph_out) + 1]] <- list(groupA = lvls[i], groupB = lvls[j], meanDiff = -unname(tk_mat[rn, "diff"]), adjustedPValue = unname(tk_mat[rn, "p adj"]))',
          '      }',
          '    }',
          '  }',
          '  parity_summary <- list(analysisKind = "one_way_anova", method = "ordinary", f = sm[1, "F value"], df1 = sm[1, "Df"], df2 = sm[2, "Df"], pValue = sm[1, "Pr(>F)"], postHocMethod = "tukey", postHoc = ph_out)',
          '}',
        );
      } else if (effPostHoc === 'games_howell') {
        lines.push(
          'if (nrow(df_aov) > 0 && nlevels(droplevels(df_aov$group)) >= 2) {',
          '  fit_aov <- aov(value ~ group, data = df_aov)',
          '  sm <- summary(fit_aov)[[1]]',
          '  print(sm)',
          '  lvls <- levels(droplevels(df_aov$group)); k_g <- length(lvls)',
          '  ph_out <- list()',
          '  for (i in seq_len(k_g - 1)) for (j in (i + 1):k_g) {',
          '    vi <- df_aov$value[df_aov$group == lvls[i]]; vj <- df_aov$value[df_aov$group == lvls[j]]',
          '    diff_v <- mean(vi) - mean(vj); va <- var(vi) / length(vi); vb <- var(vj) / length(vj); se2 <- va + vb',
          '    df_ij <- if (se2 > 0) (se2^2) / (va^2 / (length(vi) - 1) + vb^2 / (length(vj) - 1)) else (length(vi) + length(vj) - 2)',
          '    q_v <- if (se2 > 0) abs(diff_v) / sqrt(0.5 * se2) else 0',
          '    adj_p <- ptukey(q_v, k_g, df_ij, lower.tail = FALSE)',
          '    ph_out[[length(ph_out) + 1]] <- list(groupA = lvls[i], groupB = lvls[j], meanDiff = diff_v, statistic = q_v, df = df_ij, adjustedPValue = adj_p)',
          '  }',
          '  parity_summary <- list(analysisKind = "one_way_anova", method = "ordinary", f = sm[1, "F value"], df1 = sm[1, "Df"], df2 = sm[2, "Df"], pValue = sm[1, "Pr(>F)"], postHocMethod = "games_howell", postHoc = ph_out)',
          '}',
        );
      } else {
        // Pooled-MSE pairwise t-tests with exact Bonferroni / Sidak / Holm-Sidak / BH-FDR / BKY-FDR adjustment
        lines.push(
          'if (nrow(df_aov) > 0 && nlevels(droplevels(df_aov$group)) >= 2) {',
          '  fit_aov <- aov(value ~ group, data = df_aov)',
          '  sm <- summary(fit_aov)[[1]]',
          '  print(sm)',
          '  df1 <- sm[1, "Df"]; df2 <- sm[2, "Df"]; mse <- sm[2, "Mean Sq"]',
          '  lvls <- levels(droplevels(df_aov$group)); k_g <- length(lvls)',
          `  ctrl_idx <- match(${rStr(ctrlName)}, lvls); if (is.na(ctrl_idx)) ctrl_idx <- 1L`,
          '  ns <- vapply(lvls, function(g) sum(df_aov$group == g), numeric(1))',
          '  ms <- vapply(lvls, function(g) mean(df_aov$value[df_aov$group == g]), numeric(1))',
          '  pairs_i <- integer(0); pairs_j <- integer(0)',
          ...(postHocFamily === 'vs_control'
            ? ['  for (i in seq_len(k_g)) if (i != ctrl_idx) { pairs_i <- c(pairs_i, i); pairs_j <- c(pairs_j, ctrl_idx) }']
            : ['  for (i in seq_len(k_g - 1)) for (j in (i + 1):k_g) { pairs_i <- c(pairs_i, i); pairs_j <- c(pairs_j, j) }']),
          '  m_cmp <- length(pairs_i)',
          '  diffs <- numeric(m_cmp); ts <- numeric(m_cmp); raw_ps <- numeric(m_cmp)',
          '  for (idx_ in seq_len(m_cmp)) {',
          '    i <- pairs_i[idx_]; j <- pairs_j[idx_]',
          '    diffs[idx_] <- ms[i] - ms[j]',
          '    se_v <- sqrt(mse * (1 / ns[i] + 1 / ns[j]))',
          '    ts[idx_] <- if (se_v > 0) diffs[idx_] / se_v else 0',
          '    raw_ps[idx_] <- min(1, 2 * pt(abs(ts[idx_]), df = df2, lower.tail = FALSE))',
          '  }',
          `  ph_method <- ${rStr(effPostHoc)}`,
          '  adj_ps <- rep(1, m_cmp)',
          '  if (ph_method == "bonferroni") {',
          '    adj_ps <- pmin(1, m_cmp * raw_ps)',
          '  } else if (ph_method == "sidak") {',
          '    adj_ps <- ifelse(raw_ps >= 1, 1, pmin(1, pmax(0, -expm1(m_cmp * log1p(-raw_ps)))))',
          '  } else if (ph_method == "holm_sidak") {',
          '    ord <- order(raw_ps); run_max <- 0',
          '    for (rk in seq_len(m_cmp)) {',
          '      ix <- ord[rk]; p <- raw_ps[ix]',
          '      val <- if (p >= 1) 1 else if (p <= 0) 0 else min(1, -expm1((m_cmp - rk + 1) * log1p(-p)))',
          '      run_max <- max(run_max, val); adj_ps[ix] <- run_max',
          '    }',
          '  } else if (ph_method %in% c("bh_fdr", "bky_fdr")) {',
          '    bh <- p.adjust(raw_ps, method = "BH")',
          '    if (ph_method == "bh_fdr") {',
          '      adj_ps <- bh',
          '    } else {',
          `      q_tgt <- ${fdrQ}; q_prime <- q_tgt / (1 + q_tgt); ord <- order(raw_ps)`,
          '      hits <- which(raw_ps[ord] <= (seq_len(m_cmp) / m_cmp) * q_prime)',
          '      r1 <- if (length(hits) > 0) max(hits) else 0L; m0 <- m_cmp - r1',
          '      adj_ps <- pmin(1, bh * ((if (m0 == 0L) m_cmp else m0) / m_cmp) * (1 + q_tgt))',
          '    }',
          '  }',
          '  ph_out <- list()',
          '  for (idx_ in seq_len(m_cmp)) {',
          '    i <- pairs_i[idx_]; j <- pairs_j[idx_]',
          '    ph_out[[idx_]] <- list(groupA = lvls[i], groupB = lvls[j], meanDiff = diffs[idx_], statistic = ts[idx_], rawPValue = raw_ps[idx_], adjustedPValue = adj_ps[idx_])',
          '    cat(sprintf("  %s %s vs %s: diff = %.4f, t = %.4f, adj.p = %.6g\\n", ph_method, lvls[i], lvls[j], diffs[idx_], ts[idx_], adj_ps[idx_]))',
          '  }',
          '  parity_summary <- list(analysisKind = "one_way_anova", method = "ordinary", f = sm[1, "F value"], df1 = df1, df2 = df2, pValue = sm[1, "Pr(>F)"], postHocMethod = ph_method, postHoc = ph_out)',
          '}',
        );
      }
    } else {
      lines.push(spec
        ? 'message("This column analysis is not supported by the R exporter. Plot only.")'
        : 'message("No analysis exported for this column table. Plot only.")');
    }
    return lines;
  }

  if (table.kind === 'multiple_variables') {
    if (spec?.kind === 'correlation') {
      const method = spec.method ?? 'pearson';
      const fdrAdjust = spec.fdrAdjust ?? true;
      const alpha = spec.alpha ?? 0.05;
      const numCols = selectedNumericFrameLabels(table, spec.columnIds);

      lines.push(
        `# Pairwise Correlation Analysis (${method}, alpha = ${alpha}, BH-FDR = ${fdrAdjust ? 'TRUE' : 'FALSE'})`,
        `corr_vars <- ${rVecStr(numCols)}`,
        `corr_method <- ${rStr(method)}`,
        `corr_alpha <- ${alpha}`,
        `corr_fdr <- ${fdrAdjust ? 'TRUE' : 'FALSE'}`,
        'p_vars <- length(corr_vars)',
        'r_mat <- matrix(NA_real_, nrow = p_vars, ncol = p_vars, dimnames = list(corr_vars, corr_vars))',
        'p_mat <- matrix(NA_real_, nrow = p_vars, ncol = p_vars, dimnames = list(corr_vars, corr_vars))',
        'n_mat <- matrix(0L, nrow = p_vars, ncol = p_vars, dimnames = list(corr_vars, corr_vars))',
        'pair_meta <- list()',
        'if (p_vars >= 1L && nrow(df) > 0L) {',
        '  for (i in seq_len(p_vars)) {',
        '    xi_all <- as.numeric(df[[corr_vars[i]]])',
        '    n_i <- sum(is.finite(xi_all))',
        '    n_mat[i, i] <- n_i',
        '    r_mat[i, i] <- if (n_i >= 2L) 1.0 else NA_real_',
        '    p_mat[i, i] <- if (n_i >= 3L) 0.0 else NA_real_',
        '    if (i < p_vars) {',
        '      for (j in (i + 1L):p_vars) {',
        '        xj_all <- as.numeric(df[[corr_vars[j]]])',
        '        ok <- is.finite(xi_all) & is.finite(xj_all)',
        '        x_c <- xi_all[ok]; y_c <- xj_all[ok]; n_ij <- length(x_c)',
        '        n_mat[i, j] <- n_ij; n_mat[j, i] <- n_ij',
        '        r_ij <- NA_real_; p_ij <- NA_real_; ci_lo <- NA_real_; ci_hi <- NA_real_',
        '        if (n_ij >= 2L && stats::sd(x_c) > 0 && stats::sd(y_c) > 0) {',
        '          if (corr_method == "pearson") {',
        '            r_ij <- max(-1, min(1, stats::cor(x_c, y_c, method = "pearson")))',
        '            if (n_ij >= 3L) {',
        '              if (abs(r_ij) >= 1) { p_ij <- 0 } else {',
        '                t_s <- r_ij * sqrt((n_ij - 2) / (1 - r_ij^2))',
        '                p_ij <- min(1, 2 * pt(abs(t_s), df = n_ij - 2, lower.tail = FALSE))',
        '              }',
        '            }',
        '            if (n_ij >= 4L) {',
        '              if (abs(r_ij) >= 1) { ci_lo <- r_ij; ci_hi <- r_ij } else {',
        '                zr <- atanh(r_ij); half <- qnorm(1 - corr_alpha / 2) / sqrt(n_ij - 3)',
        '                ci_lo <- tanh(zr - half); ci_hi <- tanh(zr + half)',
        '              }',
        '            }',
        '          } else if (corr_method == "spearman") {',
        '            rx <- rank(x_c, ties.method = "average"); ry <- rank(y_c, ties.method = "average")',
        '            if (stats::sd(rx) > 0 && stats::sd(ry) > 0) {',
        '              r_ij <- max(-1, min(1, stats::cor(rx, ry, method = "pearson")))',
        '              if (n_ij >= 3L) {',
        '                if (abs(r_ij) >= 1) { p_ij <- 0 } else {',
        '                  t_s <- r_ij * sqrt((n_ij - 2) / (1 - r_ij^2))',
        '                  p_ij <- min(1, 2 * pt(abs(t_s), df = n_ij - 2, lower.tail = FALSE))',
        '                }',
        '              }',
        '              if (n_ij >= 4L) {',
        '                if (abs(r_ij) >= 1) { ci_lo <- r_ij; ci_hi <- r_ij } else {',
        '                  zr <- atanh(r_ij); half <- qnorm(1 - corr_alpha / 2) * sqrt((1 + (r_ij^2) / 2) / (n_ij - 3))',
        '                  ci_lo <- tanh(zr - half); ci_hi <- tanh(zr + half)',
        '                }',
        '              }',
        '            }',
        '          } else {',
        '            ct <- suppressWarnings(stats::cor.test(x_c, y_c, method = "kendall", exact = FALSE))',
        '            r_ij <- unname(ct$estimate); p_ij <- ct$p.value',
        '            if (n_ij >= 3L) {',
        '              if (abs(r_ij) >= 1) { ci_lo <- r_ij; ci_hi <- r_ij } else {',
        '                jk <- suppressWarnings(vapply(seq_len(n_ij), function(k) stats::cor(x_c[-k], y_c[-k], method = "kendall"), numeric(1)))',
        '                if (all(is.finite(jk))) {',
        '                  se_tau <- sqrt(max(0, ((n_ij - 1) / n_ij) * sum((jk - mean(jk))^2)))',
        '                } else {',
        '                  z_s <- unname(ct$statistic)',
        '                  se_tau <- if (is.finite(z_s) && abs(z_s) > 1e-12) abs(r_ij / z_s) else 0',
        '                }',
        '                zc <- qnorm(1 - corr_alpha / 2)',
        '                ci_lo <- max(-1, r_ij - zc * se_tau); ci_hi <- min(1, r_ij + zc * se_tau)',
        '              }',
        '            }',
        '          }',
        '        }',
        '        r_mat[i, j] <- r_ij; r_mat[j, i] <- r_ij',
        '        p_mat[i, j] <- p_ij; p_mat[j, i] <- p_ij',
        '        pair_meta[[length(pair_meta) + 1L]] <- list(i = i, j = j, varA = corr_vars[i], varB = corr_vars[j], n = n_ij, r = r_ij, rSquared = r_ij^2, pValue = p_ij, ciLower = ci_lo, ciUpper = ci_hi)',
        '      }',
        '    }',
        '  }',
        '}',
        'q_mat <- NULL',
        'if (corr_fdr && length(pair_meta) > 0L) {',
        '  q_mat <- matrix(NA_real_, nrow = p_vars, ncol = p_vars, dimnames = list(corr_vars, corr_vars))',
        '  diag(q_mat) <- 0.0',
        '  raw_ps <- vapply(pair_meta, function(pm) pm$pValue, numeric(1))',
        '  fin_idx <- which(is.finite(raw_ps))',
        '  if (length(fin_idx) > 0L) {',
        '    q_fin <- p.adjust(raw_ps[fin_idx], method = "BH")',
        '    for (k in seq_along(fin_idx)) {',
        '      pm_i <- fin_idx[k]; qv <- q_fin[k]',
        '      pair_meta[[pm_i]]$qValue <- qv',
        '      q_mat[pair_meta[[pm_i]]$i, pair_meta[[pm_i]]$j] <- qv',
        '      q_mat[pair_meta[[pm_i]]$j, pair_meta[[pm_i]]$i] <- qv',
        '    }',
        '  }',
        '}',
        'cat("Correlation matrix (", corr_method, "):\\n", sep = "")',
        'print(round(r_mat, 4))',
        'pair_records <- lapply(pair_meta, function(pm) {',
        '  rec <- list(varA = pm$varA, varB = pm$varB, n = pm$n, r = pm$r, rSquared = pm$rSquared, pValue = pm$pValue, ciLower = pm$ciLower, ciUpper = pm$ciUpper)',
        '  if (!is.null(pm$qValue)) rec$qValue <- pm$qValue',
        '  rec',
        '})',
        'mat_to_rows <- function(M) lapply(seq_len(nrow(M)), function(i) as.list(unname(M[i, ])))',
        'parity_summary <- list(',
        '  analysisKind = "correlation",',
        '  method = corr_method,',
        '  alpha = corr_alpha,',
        '  fdrAdjust = corr_fdr,',
        '  variables = as.list(corr_vars),',
        '  rMatrix = if (p_vars > 0L) mat_to_rows(r_mat) else list(),',
        '  pMatrix = if (p_vars > 0L) mat_to_rows(p_mat) else list(),',
        '  qMatrix = if (!is.null(q_mat) && p_vars > 0L) mat_to_rows(q_mat) else NULL,',
        '  nMatrix = if (p_vars > 0L) mat_to_rows(n_mat) else list(),',
        '  pairs = pair_records',
        ')',
      );
      return lines;
    }

    if (spec?.kind === 'pca') {
      const standardize = spec.standardize ?? true;
      const numCols = selectedNumericFrameLabels(table, spec.columnIds);
      const groupColName = spec.groupColumnId
        ? multipleVariablesFrameLabels(table)[
            table.columns.findIndex((c) => c.id === spec.groupColumnId)
          ]
        : undefined;
      const maxCompExpr =
        spec.maxComponents !== undefined ? String(Math.max(1, Math.floor(spec.maxComponents))) : 'NULL';

      lines.push(
        `# Principal Component Analysis (prcomp, center = TRUE, scale. = ${standardize ? 'TRUE' : 'FALSE'})`,
        `pca_vars <- ${rVecStr(numCols)}`,
        `pca_standardize <- ${standardize ? 'TRUE' : 'FALSE'}`,
        `pca_max_comp <- ${maxCompExpr}`,
        `pca_group_col <- ${groupColName ? rStr(groupColName) : 'NULL'}`,
        'pca_score_df <- data.frame()',
        'pca_load_df <- data.frame()',
        'pca_var_exp <- numeric(0)',
        'if (length(pca_vars) >= 1L && nrow(df) >= 2L) {',
        '  X_df <- df[, pca_vars, drop = FALSE]',
        '  X_mat <- as.matrix(X_df)',
        '  storage.mode(X_mat) <- "double"',
        '  cc <- apply(X_mat, 1L, function(row) all(is.finite(row)))',
        '  X_clean <- X_mat[cc, , drop = FALSE]',
        '  if (nrow(X_clean) >= 2L) {',
        '    col_sds <- apply(X_clean, 2L, stats::sd)',
        '    if (pca_standardize && any(!is.finite(col_sds) | col_sds <= 0)) {',
        '      X_proc <- scale(X_clean, center = TRUE, scale = FALSE)',
        '      nz <- is.finite(col_sds) & col_sds > 0',
        '      X_proc[, nz] <- sweep(X_proc[, nz, drop = FALSE], 2L, col_sds[nz], "/")',
        '      X_proc[, !nz] <- 0',
        '      pca_fit <- stats::prcomp(X_proc, center = FALSE, scale. = FALSE)',
        '    } else {',
        '      pca_fit <- stats::prcomp(X_clean, center = TRUE, scale. = pca_standardize)',
        '    }',
        '    print(summary(pca_fit))',
        '    eigs_all <- pca_fit$sdev^2',
        '    total_var <- sum(eigs_all)',
        '    var_exp_all <- if (total_var > 0) eigs_all / total_var else rep(0, length(eigs_all))',
        '    cum_var_all <- pmin(1.0, cumsum(var_exp_all))',
        '    n_comp <- if (!is.null(pca_max_comp)) min(length(eigs_all), as.integer(pca_max_comp)) else length(eigs_all)',
        '    rot <- pca_fit$rotation[, seq_len(n_comp), drop = FALSE]',
        '    scr <- pca_fit$x[, seq_len(n_comp), drop = FALSE]',
        '    # Deterministic sign convention: largest-magnitude loading entry in each PC is positive',
        '    for (ci in seq_len(n_comp)) {',
        '      col_v <- rot[, ci]',
        '      mi <- which.max(abs(col_v))',
        '      if (length(mi) == 1L && col_v[mi] < 0) {',
        '        rot[, ci] <- -rot[, ci]',
        '        scr[, ci] <- -scr[, ci]',
        '      }',
        '    }',
        '    pca_var_exp <- var_exp_all',
        '    pca_score_df <- as.data.frame(scr)',
        '    if (!is.null(pca_group_col) && pca_group_col %in% names(df)) {',
        '      pca_score_df$.group <- factor(as.character(df[[pca_group_col]][cc]))',
        '    }',
        '    if (n_comp >= 2L) {',
        '      pca_load_df <- data.frame(variable = pca_vars, PC1 = rot[, 1L], PC2 = rot[, 2L], stringsAsFactors = FALSE)',
        '    }',
        '    mat_to_rows <- function(M) lapply(seq_len(nrow(M)), function(i) as.list(unname(M[i, ])))',
        '    parity_summary <- list(',
        '      analysisKind = "pca",',
        '      standardize = pca_standardize,',
        '      nSamples = nrow(X_clean),',
        '      nVariables = ncol(X_clean),',
        '      variables = as.list(pca_vars),',
        '      eigenvalues = as.list(unname(eigs_all[seq_len(n_comp)])),',
        '      varianceExplained = as.list(unname(var_exp_all[seq_len(n_comp)])),',
        '      cumulativeVariance = as.list(unname(cum_var_all[seq_len(n_comp)])),',
        '      loadings = mat_to_rows(rot),',
        '      scores = mat_to_rows(scr)',
        '    )',
        '  }',
        '}',
      );
      return lines;
    }

    if (spec?.kind === 'outliers') {
      const method = spec.method;
      const qPercent = spec.qPercent ?? 1.0;
      const alpha = spec.alpha ?? 0.05;
      const selectedCols = selectedNumericFrameLabels(table, spec.columnIds);

      if (method === 'rout') {
        lines.push(
          `# Motulsky & Brown (2006) ROUT Outlier Detection on Multiple Variables (Q = ${qPercent}%)`,
          'fit_lorentzian_loc_r <- function(x, init_mu, scale_v) {',
          '  inv_s <- 1 / scale_v',
          '  eval_loss <- function(mu) sum(log1p(((x - mu) * inv_s)^2))',
          '  mu <- init_mu; loss <- eval_loss(mu)',
          '  for (it in seq_len(60L)) {',
          '    r <- (x - mu) * inv_s; w <- 1 / (1 + r * r)',
          '    ws <- sum(w); if (ws <= 0) break',
          '    next_mu <- sum(w * x) / ws; next_loss <- eval_loss(next_mu)',
          '    diff_v <- abs(next_mu - mu)',
          '    if (next_loss <= loss) { mu <- next_mu; loss <- next_loss }',
          '    if (diff_v <= 1e-13 * max(1, abs(mu))) break',
          '  }',
          '  for (it in seq_len(30L)) {',
          '    r <- (x - mu) * inv_s; d <- 1 + r * r',
          '    grad <- sum((-2 * r * inv_s) / d)',
          '    hess <- sum((2 * (1 - r * r) * inv_s * inv_s) / (d * d))',
          '    if (abs(grad) <= 1e-14 * inv_s * length(x) || hess <= 1e-12 * inv_s * inv_s) break',
          '    step <- -grad / hess; accepted <- FALSE',
          '    for (ls in seq_len(12L)) {',
          '      cand <- mu + step; cand_loss <- eval_loss(cand)',
          '      if (cand_loss <= loss) { mu <- cand; loss <- cand_loss; accepted <- TRUE; break }',
          '      step <- step * 0.5',
          '    }',
          '    if (!accepted || abs(step) <= 1e-14 * max(1, abs(mu))) break',
          '  }',
          '  mu',
          '}',
          'rout_outliers_r <- function(x, row_indices, q_percent = 1.0) {',
          '  n <- length(x); df_r <- n - 1L',
          '  if (n < 3L) return(list(n = n, location = if (n > 0L) median(x) else NA_real_, rsdr = 0, flagged = rep(FALSE, n), tScores = rep(0, n), pValues = rep(1, n), qValues = rep(1, n), rowIndices = row_indices))',
          '  med <- median(x); mad_v <- median(abs(x - med))',
          '  scale_v <- if (mad_v > 0) mad_v / 0.6744897501960817 else stats::sd(x)',
          '  if (!is.finite(scale_v) || scale_v <= 0) return(list(n = n, location = med, rsdr = 0, flagged = rep(FALSE, n), tScores = rep(0, n), pValues = rep(1, n), qValues = rep(1, n), rowIndices = row_indices))',
          '  loc <- fit_lorentzian_loc_r(x, med, scale_v)',
          '  abs_res <- abs(x - loc)',
          '  p68 <- as.numeric(stats::quantile(abs_res, probs = 0.6826894921370858, type = 7, names = FALSE))',
          '  rsdr <- p68 * (n / df_r)',
          '  scale_floor <- max(1e-300, max(abs(x), abs_res) * 1e-12)',
          '  if (max(abs_res) <= scale_floor) return(list(n = n, location = loc, rsdr = rsdr, flagged = rep(FALSE, n), tScores = rep(0, n), pValues = rep(1, n), qValues = rep(1, n), rowIndices = row_indices))',
          '  t_scores <- abs_res / max(rsdr, scale_floor)',
          '  p_vals <- pmin(1, 2 * pt(t_scores, df = df_r, lower.tail = FALSE))',
          '  ord <- order(abs_res); q_vals <- numeric(n); min_q <- 1.0',
          '  for (pos in seq_len(n)) { idx <- ord[pos]; q_raw <- (p_vals[idx] * n) / (n - pos + 1L); if (q_raw < min_q) min_q <- q_raw; q_vals[idx] <- min(1.0, min_q) }',
          '  q_frac <- q_percent / 100; start_pos <- max(1L, as.integer(floor(0.7 * n)) + 1L); first_pos <- 0L',
          '  if (start_pos <= n) for (pos in seq(n, start_pos, by = -1L)) if (p_vals[ord[pos]] <= (q_frac * (n - pos + 1L)) / n) first_pos <- pos',
          '  flagged <- rep(FALSE, n); if (first_pos > 0L) flagged[ord[first_pos:n]] <- TRUE',
          '  list(n = n, location = loc, rsdr = rsdr, flagged = flagged, tScores = t_scores, pValues = p_vals, qValues = q_vals, rowIndices = row_indices)',
          '}',
          `out_target_cols <- ${rVecStr(selectedCols)}`,
          'out_groups <- list(); out_plot_list <- list(); out_center_list <- list()',
          'for (cname in out_target_cols) {',
          '  if (!(cname %in% names(df))) next',
          '  raw_v <- suppressWarnings(as.numeric(df[[cname]]))',
          '  ok <- is.finite(raw_v)',
          '  vals <- raw_v[ok]; r_idx <- which(ok) - 1L',
          '  if (length(vals) == 0L) next',
          `  rr <- rout_outliers_r(vals, r_idx, q_percent = ${qPercent})`,
          '  det_list <- lapply(seq_len(rr$n), function(k) list(rowIndex = rr$rowIndices[k], value = vals[k], score = rr$tScores[k], pValue = rr$pValues[k], qValue = rr$qValues[k], flagged = rr$flagged[k]))',
          '  fl_vals <- vals[rr$flagged]; fl_rows <- rr$rowIndices[rr$flagged]',
          '  out_groups[[length(out_groups) + 1L]] <- list(group = cname, n = rr$n, robustMean = rr$location, rsdr = rr$rsdr, outlierCount = length(fl_vals), flaggedCount = length(fl_vals), flaggedValues = as.list(unname(fl_vals)), flaggedIndices = as.list(unname(fl_rows)), detected = det_list)',
          '  out_plot_list[[length(out_plot_list) + 1L]] <- data.frame(group = factor(rep(cname, rr$n), levels = out_target_cols), value = vals, status = ifelse(rr$flagged, "Outlier", "Normal"))',
          '  out_center_list[[length(out_center_list) + 1L]] <- data.frame(group = factor(cname, levels = out_target_cols), center = rr$location, spread = rr$rsdr)',
          `  cat(sprintf("ROUT (Q=%g%%) [%s]: n=%d, robustMean=%.4f, RSDR=%.4f, flagged=%d%s\\n", ${qPercent}, cname, rr$n, rr$location, rr$rsdr, length(fl_vals), if (length(fl_vals) > 0L) paste0(" (", paste(signif(fl_vals, 6), collapse = ", "), ")") else ""))`,
          '}',
          'outlier_plot_df <- if (length(out_plot_list) > 0L) do.call(rbind, out_plot_list) else data.frame(group = factor(character(0)), value = numeric(0), status = character(0))',
          'outlier_center_df <- if (length(out_center_list) > 0L) do.call(rbind, out_center_list) else data.frame(group = factor(character(0)), center = numeric(0), spread = numeric(0))',
          `parity_summary <- list(analysisKind = "outliers", method = "rout", qPercent = ${qPercent}, perGroup = out_groups)`,
        );
      } else {
        lines.push(
          `# Grubbs' ESD Outlier Test on Multiple Variables (two-sided, alpha = ${alpha})`,
          'grubbs_test_r <- function(x, row_indices, alpha = 0.05) {',
          '  n <- length(x)',
          '  if (n < 3L) return(list(n = n, mean = if (n > 0L) mean(x) else NA_real_, sd = NA_real_, g = 0, gCrit = NA_real_, outlierPos = NA_integer_, outlierRowIndex = NA_integer_, outlierValue = NA_real_, pValue = 1, isOutlier = FALSE))',
          '  m <- mean(x); s <- stats::sd(x)',
          '  if (!is.finite(s) || s <= 0) return(list(n = n, mean = m, sd = 0, g = 0, gCrit = NA_real_, outlierPos = NA_integer_, outlierRowIndex = NA_integer_, outlierValue = NA_real_, pValue = 1, isOutlier = FALSE))',
          '  devs <- abs(x - m); idx <- which.max(devs); g_stat <- devs[idx] / s',
          '  t_crit <- qt(1 - alpha / (2 * n), df = n - 2L)',
          '  g_crit <- ((n - 1) / sqrt(n)) * sqrt((t_crit^2) / (n - 2 + t_crit^2))',
          '  t_obs <- sqrt(max(0, ((n - 2) * g_stat^2) / max(1e-300, ((n - 1)^2) / n - g_stat^2)))',
          '  p_val <- min(1, 2 * n * pt(t_obs, df = n - 2L, lower.tail = FALSE))',
          '  list(n = n, mean = m, sd = s, g = g_stat, gCrit = g_crit, outlierPos = idx, outlierRowIndex = row_indices[idx], outlierValue = x[idx], pValue = p_val, isOutlier = g_stat > g_crit)',
          '}',
          `out_target_cols <- ${rVecStr(selectedCols)}`,
          'out_groups <- list(); out_plot_list <- list(); out_center_list <- list()',
          'for (cname in out_target_cols) {',
          '  if (!(cname %in% names(df))) next',
          '  raw_v <- suppressWarnings(as.numeric(df[[cname]]))',
          '  ok <- is.finite(raw_v); vals <- raw_v[ok]; r_idx <- which(ok) - 1L',
          '  if (length(vals) == 0L) next',
          `  gr <- grubbs_test_r(vals, r_idx, alpha = ${alpha})`,
          '  flagged_vec <- rep(FALSE, length(vals)); det_list <- list()',
          '  if (!is.na(gr$outlierPos)) {',
          '    flagged_vec[gr$outlierPos] <- gr$isOutlier',
          '    det_list[[1L]] <- list(rowIndex = gr$outlierRowIndex, value = gr$outlierValue, score = gr$g, pValue = gr$pValue, flagged = gr$isOutlier)',
          '  }',
          '  fl_vals <- vals[flagged_vec]; fl_rows <- r_idx[flagged_vec]',
          '  out_groups[[length(out_groups) + 1L]] <- list(group = cname, n = gr$n, mean = gr$mean, sd = gr$sd, g = gr$g, gCrit = gr$gCrit, pValue = gr$pValue, isOutlier = gr$isOutlier, outlierCount = length(fl_vals), flaggedCount = length(fl_vals), flaggedValues = as.list(unname(fl_vals)), flaggedIndices = as.list(unname(fl_rows)), detected = det_list)',
          '  out_plot_list[[length(out_plot_list) + 1L]] <- data.frame(group = factor(rep(cname, length(vals)), levels = out_target_cols), value = vals, status = ifelse(flagged_vec, "Outlier", "Normal"))',
          '  out_center_list[[length(out_center_list) + 1L]] <- data.frame(group = factor(cname, levels = out_target_cols), center = gr$mean, spread = if (is.finite(gr$sd)) gr$sd else 0)',
          `  cat(sprintf("Grubbs (alpha=%g) [%s]: n=%d, G=%.4f (Gcrit=%.4f), p=%.6g, outlier=%s\\n", ${alpha}, cname, gr$n, gr$g, gr$gCrit, gr$pValue, if (gr$isOutlier) sprintf("TRUE (%.6g)", gr$outlierValue) else "FALSE"))`,
          '}',
          'outlier_plot_df <- if (length(out_plot_list) > 0L) do.call(rbind, out_plot_list) else data.frame(group = factor(character(0)), value = numeric(0), status = character(0))',
          'outlier_center_df <- if (length(out_center_list) > 0L) do.call(rbind, out_center_list) else data.frame(group = factor(character(0)), center = numeric(0), spread = numeric(0))',
          `parity_summary <- list(analysisKind = "outliers", method = "grubbs", alpha = ${alpha}, perGroup = out_groups)`,
        );
      }
      return lines;
    }
  }

  return lines;
}

function buildPlotBlockR(
  table: DataTable,
  analysis: AnalysisNode | undefined,
  plot: PlotSpec | undefined,
  paletteHex: readonly string[],
  defaultOutFile: string,
): string[] {
  const widthMm = plot?.widthMm ?? 89;
  const heightMm = plot?.heightMm ?? 65;
  const title = rSafeLabel(plot?.title ?? table.name);
  const xLabel = rSafeLabel(
    plot?.xAxis?.title ||
      (table.kind === 'xy' ? (table.xTitle ?? 'X') : table.kind === 'survival' ? (table.timeTitle ?? 'Time') : ''),
  );
  const yLabel = rSafeLabel(
    plot?.yAxis?.title ||
      ('yTitle' in table && table.yTitle ? table.yTitle : table.kind === 'survival' ? 'Survival Probability' : 'Value'),
  );
  const palVec = rVecStr(paletteHex);
  // Tick/legend text is converted by the scales only: factor levels and parity keys stay raw.
  const markupLabels = Array.from(new Set(scriptTickLabels(table, analysis))).filter(
    (label) => stripRichTextMarkup(label) !== label,
  );
  const hasMarkup = markupLabels.length > 0;
  const scaleLabels = hasMarkup ? ', labels = disp_lab' : '';
  const xScale = hasMarkup ? ['  scale_x_discrete(labels = disp_lab) +'] : [];
  const disp = (expr: string): string => (hasMarkup ? `disp_lab(${expr})` : expr);

  const lines: string[] = [
    '',
    '# --- Publication Figure (ggplot2 + ggprism) ---',
    'library(ggplot2)',
    'set.seed(42)',
    `palette_hex <- ${palVec}`,
    'expand_palette <- function(pal, n) {',
    '  n <- max(1L, as.integer(n))',
    '  if (n <= length(pal)) pal[seq_len(n)] else grDevices::colorRampPalette(pal)(n)',
    '}',
    'pub_theme <- if (requireNamespace("ggprism", quietly = TRUE)) {',
    '  ggprism::theme_prism(base_size = 8, base_family = "sans")',
    '} else {',
    '  theme_classic(base_size = 8, base_family = "sans") +',
    '    theme(axis.line = element_line(linewidth = 0.45, lineend = "square"),',
    '          axis.ticks = element_line(linewidth = 0.45))',
    '}',
    'mean_sd_df <- function(x) {',
    '  x <- x[is.finite(x)]',
    '  m <- if (length(x) > 0) mean(x) else NA_real_',
    '  s <- if (length(x) > 1) stats::sd(x) else 0',
    '  data.frame(y = m, ymin = m - s, ymax = m + s)',
    '}',
    ...(hasMarkup
      ? [
          '# Display text for labels with sub/superscript markup (factor levels stay raw)',
          `display_from <- ${rVecStr(markupLabels)}`,
          `display_to <- ${rVecStr(markupLabels.map(rSafeLabel))}`,
          'disp_lab <- function(x) {',
          '  x <- as.character(x); i <- match(x, display_from)',
          '  ifelse(is.na(i), x, display_to[i])',
          '}',
        ]
      : []),
  ];

  if (table.kind === 'xy') {
    const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
    const isAsymCi =
      table.subcolumnFormat === 'mean_ci_n' &&
      table.series.some((s) => s.subcolumns.length >= 4);
    lines.push(
      'p <- ggplot(df, aes(x = x, y = y, color = series)) +',
      ...(isSummary
        ? [
            isAsymCi
              ? '  geom_errorbar(aes(ymin = ci_lower, ymax = ci_upper), width = 0.12, linewidth = 0.45) +'
              : '  geom_errorbar(aes(ymin = y - ifelse(is.na(err), 0, err), ymax = y + ifelse(is.na(err), 0, err)), width = 0.12, linewidth = 0.45) +',
          ]
        : []),
      '  geom_point(size = 1.6, alpha = 0.85) +',
      `  scale_color_manual(values = expand_palette(palette_hex, length(levels(df$series)))${scaleLabels}) +`,
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel)}, y = ${rStr(yLabel)}, color = NULL) +`,
      '  pub_theme',
      'if (exists("pred_grid") && is.data.frame(pred_grid) && nrow(pred_grid) > 0L) {',
      '  p <- p + geom_line(data = pred_grid, aes(x = x, y = y_fit, color = series), linewidth = 0.7)',
      '}',
    );
  } else if (table.kind === 'survival') {
    lines.push(
      'if (nrow(df) > 0) {',
      '  arm_vec <- if (!is.null(km_fit$strata)) {',
      '    rep(sub("^arm=", "", names(km_fit$strata)), km_fit$strata)',
      '  } else {',
      '    rep(as.character(df$arm[1]), length(km_fit$time))',
      '  }',
      '  km_df <- data.frame(',
      '    time = km_fit$time,',
      '    surv = km_fit$surv * 100,',
      '    lower = km_fit$lower * 100,',
      '    upper = km_fit$upper * 100,',
      '    arm = factor(arm_vec, levels = levels(df$arm))',
      '  )',
      '} else {',
      '  km_df <- data.frame(time = numeric(0), surv = numeric(0), lower = numeric(0), upper = numeric(0), arm = factor(character(0)))',
      '}',
      'surv_pal <- expand_palette(palette_hex, length(levels(df$arm)))',
      'p <- ggplot(km_df, aes(x = time, y = surv, color = arm, fill = arm)) +',
      '  geom_step(linewidth = 0.7) +',
      `  scale_color_manual(values = surv_pal${scaleLabels}) +`,
      `  scale_fill_manual(values = surv_pal${scaleLabels}) +`,
      '  ylim(0, 100) +',
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel || 'Time')}, y = "Survival (%)", color = NULL) +`,
      '  pub_theme',
    );
  } else if (table.kind === 'nested') {
    lines.push(
      'n_batch <- max(1L, length(unique(df$batch)))',
      'bio_colors <- expand_palette(palette_hex, n_batch)',
      'bio_shapes <- rep(c(16L, 17L, 15L, 18L, 1L, 2L, 0L, 5L), length.out = n_batch)',
      'p <- ggplot(df, aes(x = condition, y = value)) +',
      ...xScale,
      '  geom_jitter(aes(color = batch), width = 0.16, height = 0, size = 1.2, alpha = 0.35) +',
      '  geom_point(data = bio_means, aes(color = batch, shape = batch), size = 3.0, stroke = 0.6) +',
      '  stat_summary(data = bio_means, fun = mean, geom = "crossbar", width = 0.42, linewidth = 0.5, color = "#111114") +',
      '  stat_summary(data = bio_means, fun.data = mean_sd_df, geom = "errorbar", width = 0.2, linewidth = 0.45, color = "#111114") +',
      `  scale_color_manual(values = bio_colors${scaleLabels}) +`,
      `  scale_shape_manual(values = bio_shapes${scaleLabels}) +`,
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel || 'Treatment')}, y = ${rStr(yLabel)}, color = NULL, shape = NULL) +`,
      '  pub_theme',
      'if (n_batch > 10L) p <- p + theme(legend.position = "none")',
    );
  } else if (table.kind === 'grouped') {
    const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
    const isAsymCi =
      table.subcolumnFormat === 'mean_ci_n' &&
      table.groups.some((g) => g.subcolumns.length >= 4);
    if (isSummary) {
      lines.push(
        'pd <- position_dodge(width = 0.72)',
        'p <- ggplot(df, aes(x = row_factor, y = value, color = col_factor)) +',
        ...xScale,
        '  geom_point(position = pd, size = 2.2) +',
        isAsymCi
          ? '  geom_errorbar(aes(ymin = ci_lower, ymax = ci_upper), width = 0.22, linewidth = 0.45, position = pd) +'
          : '  geom_errorbar(aes(ymin = value - ifelse(is.na(err), 0, err), ymax = value + ifelse(is.na(err), 0, err)), width = 0.22, linewidth = 0.45, position = pd) +',
        `  scale_color_manual(values = expand_palette(palette_hex, length(levels(df$col_factor)))${scaleLabels}) +`,
        `  labs(title = ${rStr(title)}, x = ${rStr(xLabel || rSafeLabel(table.rowFactorName || 'Factor'))}, y = ${rStr(yLabel)}, color = NULL) +`,
        '  pub_theme',
      );
    } else {
      lines.push(
        'pd <- position_dodge(width = 0.72)',
        'p <- ggplot(df, aes(x = row_factor, y = value, color = col_factor)) +',
        ...xScale,
        '  geom_point(position = position_jitterdodge(jitter.width = 0.12, dodge.width = 0.72), size = 1.5, alpha = 0.85) +',
        '  stat_summary(fun = mean, geom = "crossbar", width = 0.45, linewidth = 0.45, position = pd) +',
        '  stat_summary(fun.data = mean_sd_df, geom = "errorbar", width = 0.22, linewidth = 0.4, position = pd) +',
        `  scale_color_manual(values = expand_palette(palette_hex, length(levels(df$col_factor)))${scaleLabels}) +`,
        `  labs(title = ${rStr(title)}, x = ${rStr(xLabel || rSafeLabel(table.rowFactorName || 'Factor'))}, y = ${rStr(yLabel)}, color = NULL) +`,
        '  pub_theme',
      );
    }
  } else if (table.kind === 'contingency') {
    lines.push(
      'p <- ggplot(df, aes(x = group, y = count, fill = outcome)) +',
      ...xScale,
      '  geom_col(width = 0.6) +',
      `  scale_fill_manual(values = expand_palette(palette_hex, length(levels(df$outcome)))${scaleLabels}) +`,
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel)}, y = "Count", fill = NULL) +`,
      '  pub_theme',
    );
  } else if (table.kind === 'parts_of_whole') {
    const valLabel = rSafeLabel(table.valueTitle || yLabel || 'Value');
    lines.push(
      'p <- ggplot(df, aes(x = slice, y = value, fill = slice)) +',
      ...xScale,
      '  geom_col(width = 0.65) +',
      `  scale_fill_manual(values = expand_palette(palette_hex, max(1L, nrow(df)))${scaleLabels}) +`,
      `  labs(title = ${rStr(title)}, x = "", y = ${rStr(valLabel)}, fill = NULL) +`,
      '  pub_theme + theme(legend.position = "none")',
    );
  } else if (table.kind === 'multiple_variables') {
    if (analysis?.spec.kind === 'correlation') {
      lines.push(
        'if (length(corr_vars) >= 2L && nrow(df) > 0L) {',
        '  hm_df <- expand.grid(var1 = corr_vars, var2 = rev(corr_vars), stringsAsFactors = FALSE)',
        '  hm_df$r <- mapply(function(a, b) r_mat[a, b], hm_df$var1, hm_df$var2)',
        '  hm_df$var1 <- factor(hm_df$var1, levels = corr_vars)',
        '  hm_df$var2 <- factor(hm_df$var2, levels = rev(corr_vars))',
        '  hm_df$label <- ifelse(is.finite(hm_df$r), sprintf("%.2f", hm_df$r), "")',
        '  p <- ggplot(hm_df, aes(x = var1, y = var2, fill = r)) +',
        ...(hasMarkup
          ? ['    scale_x_discrete(labels = disp_lab) + scale_y_discrete(labels = disp_lab) +']
          : []),
        '    geom_tile(color = "#FFFFFF", linewidth = 0.5) +',
        '    geom_text(aes(label = label), size = 2.4, color = "#111114") +',
        '    scale_fill_gradient2(low = "#2563EB", mid = "#FFFFFF", high = "#DC2626", midpoint = 0, limits = c(-1, 1), na.value = "#E5E7EB", name = "r") +',
        '    coord_fixed() +',
        `    labs(title = ${rStr(title)}, x = NULL, y = NULL) +`,
        '    pub_theme + theme(axis.text.x = element_text(angle = 35, hjust = 1))',
        '} else {',
        `  p <- ggplot() + labs(title = ${rStr(title)}) + pub_theme`,
        '}',
      );
    } else if (analysis?.spec.kind === 'pca') {
      lines.push(
        'if (nrow(pca_score_df) > 0L && ncol(pca_score_df) >= 2L && "PC2" %in% names(pca_score_df)) {',
        '  x_pc_lbl <- sprintf("PC1 (%.1f%%)", pca_var_exp[1L] * 100)',
        '  y_pc_lbl <- sprintf("PC2 (%.1f%%)", pca_var_exp[2L] * 100)',
        '  if (".group" %in% names(pca_score_df)) {',
        '    n_grp <- length(levels(pca_score_df$.group))',
        '    p <- ggplot(pca_score_df, aes(x = PC1, y = PC2, color = .group)) +',
        '      geom_hline(yintercept = 0, linetype = "dashed", color = "#D1D5DB", linewidth = 0.35) +',
        '      geom_vline(xintercept = 0, linetype = "dashed", color = "#D1D5DB", linewidth = 0.35) +',
        '      geom_point(size = 1.8, alpha = 0.85) +',
        `      scale_color_manual(values = expand_palette(palette_hex, n_grp)${scaleLabels}) +`,
        `      labs(title = ${rStr(title)}, x = x_pc_lbl, y = y_pc_lbl, color = NULL) +`,
        '      pub_theme',
        '  } else {',
        '    p <- ggplot(pca_score_df, aes(x = PC1, y = PC2)) +',
        '      geom_hline(yintercept = 0, linetype = "dashed", color = "#D1D5DB", linewidth = 0.35) +',
        '      geom_vline(xintercept = 0, linetype = "dashed", color = "#D1D5DB", linewidth = 0.35) +',
        '      geom_point(color = palette_hex[1L], size = 1.8, alpha = 0.85) +',
        `      labs(title = ${rStr(title)}, x = x_pc_lbl, y = y_pc_lbl) +`,
        '      pub_theme',
        '  }',
        '  if (nrow(pca_load_df) > 0L && nrow(pca_load_df) <= 12L) {',
        '    sc_rad <- max(abs(c(pca_score_df$PC1, pca_score_df$PC2)), na.rm = TRUE)',
        '    ld_rad <- max(sqrt(pca_load_df$PC1^2 + pca_load_df$PC2^2), na.rm = TRUE)',
        '    if (is.finite(sc_rad) && is.finite(ld_rad) && ld_rad > 0) {',
        '      arr_s <- 0.72 * sc_rad / ld_rad',
        '      pca_load_df$xend <- pca_load_df$PC1 * arr_s',
        '      pca_load_df$yend <- pca_load_df$PC2 * arr_s',
        '      p <- p + geom_segment(data = pca_load_df, aes(x = 0, y = 0, xend = xend, yend = yend), inherit.aes = FALSE, color = "#374151", linewidth = 0.4, arrow = grid::arrow(length = grid::unit(1.5, "mm"))) +',
        `        geom_text(data = pca_load_df, aes(x = xend * 1.08, y = yend * 1.08, label = ${disp('variable')}), inherit.aes = FALSE, size = 2.1, color = "#111114")`,
        '    }',
        '  }',
        '} else if (nrow(pca_score_df) > 0L && "PC1" %in% names(pca_score_df)) {',
        '  pca_score_df$idx <- seq_len(nrow(pca_score_df))',
        '  p <- ggplot(pca_score_df, aes(x = idx, y = PC1)) +',
        '    geom_point(color = palette_hex[1L], size = 1.8, alpha = 0.85) +',
        `    labs(title = ${rStr(title)}, x = "Sample", y = sprintf("PC1 (%.1f%%)", pca_var_exp[1L] * 100)) +`,
        '    pub_theme',
        '} else {',
        `  p <- ggplot() + labs(title = ${rStr(title)}) + pub_theme`,
        '}',
      );
    } else if (analysis?.spec.kind === 'outliers') {
      lines.push(
        'p <- ggplot(outlier_plot_df, aes(x = group, y = value)) +',
        ...xScale,
        '  geom_jitter(aes(color = status, shape = status), width = 0.14, height = 0, size = 2.0, alpha = 0.9) +',
        '  geom_crossbar(data = outlier_center_df, aes(x = group, y = center, ymin = center, ymax = center), width = 0.42, linewidth = 0.5, color = "#111114", inherit.aes = FALSE) +',
        '  geom_errorbar(data = outlier_center_df, aes(x = group, ymin = center - spread, ymax = center + spread), width = 0.2, linewidth = 0.45, color = "#111114", inherit.aes = FALSE) +',
        '  scale_color_manual(values = c("Normal" = palette_hex[1L], "Outlier" = "#DC2626")) +',
        '  scale_shape_manual(values = c("Normal" = 16L, "Outlier" = 18L)) +',
        `  labs(title = ${rStr(title)}, x = NULL, y = ${rStr(yLabel)}, color = NULL, shape = NULL) +`,
        '  pub_theme',
      );
    } else {
      lines.push(
        'num_cols <- names(df)[vapply(df, is.numeric, logical(1))]',
        'if (length(num_cols) >= 2 && nrow(df) > 0) {',
        '  plot_df <- data.frame(x_var = df[[num_cols[1]]], y_var = df[[num_cols[2]]])',
        '  p <- ggplot(plot_df, aes(x = x_var, y = y_var)) +',
        '    geom_point(color = palette_hex[1], size = 1.8, alpha = 0.85) +',
        `    labs(title = ${rStr(title)}, x = ${disp('num_cols[1]')}, y = ${disp('num_cols[2]')}) +`,
        '    pub_theme',
        '} else if (length(num_cols) == 1 && nrow(df) > 0) {',
        '  plot_df <- data.frame(idx = seq_len(nrow(df)), y_var = df[[num_cols[1]]])',
        '  p <- ggplot(plot_df, aes(x = idx, y = y_var)) +',
        '    geom_point(color = palette_hex[1], size = 1.8, alpha = 0.85) +',
        `    labs(title = ${rStr(title)}, x = "Observation", y = ${disp('num_cols[1]')}) +`,
        '    pub_theme',
        '} else {',
        `  p <- ggplot() + labs(title = ${rStr(title)}) + pub_theme`,
        '}',
      );
    }
  } else if (analysis?.spec.kind === 'roc') {
    lines.push(
      'p <- ggplot(roc_plot_df, aes(x = fpr, y = tpr, color = curve)) +',
      '  geom_abline(slope = 1, intercept = 0, linetype = "dashed", color = "#9CA3AF", linewidth = 0.4) +',
      '  geom_line(linewidth = 0.75) +',
      `  scale_color_manual(values = expand_palette(palette_hex, length(unique(roc_plot_df$curve)))${scaleLabels}) +`,
      '  xlim(0, 1) + ylim(0, 1) +',
      `  labs(title = ${rStr(title)}, x = "1 - Specificity (FPR)", y = "Sensitivity (TPR)", color = NULL) +`,
      '  pub_theme',
    );
  } else if (analysis?.spec.kind === 'outliers') {
    lines.push(
      'p <- ggplot(outlier_plot_df, aes(x = group, y = value)) +',
      ...xScale,
      '  geom_jitter(aes(color = status, shape = status), width = 0.14, height = 0, size = 2.0, alpha = 0.9) +',
      '  geom_crossbar(data = outlier_center_df, aes(x = group, y = center, ymin = center, ymax = center), width = 0.42, linewidth = 0.5, color = "#111114", inherit.aes = FALSE) +',
      '  geom_errorbar(data = outlier_center_df, aes(x = group, ymin = center - spread, ymax = center + spread), width = 0.2, linewidth = 0.45, color = "#111114", inherit.aes = FALSE) +',
      '  scale_color_manual(values = c("Normal" = palette_hex[1L], "Outlier" = "#DC2626")) +',
      '  scale_shape_manual(values = c("Normal" = 16L, "Outlier" = 18L)) +',
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel)}, y = ${rStr(yLabel)}, color = NULL, shape = NULL) +`,
      '  pub_theme',
    );
  } else {
    // Column default: `points_mean_sd` (individual observations overlaid on Mean ± SD)
    if (plot?.representation === 'before_after') {
      lines.push(
        'p <- ggplot(df, aes(x = group, y = value, group = subject)) +',
        ...xScale,
        '  geom_line(color = "#9CA3AF", linewidth = 0.45, alpha = 0.75) +',
        '  geom_point(aes(color = group), size = 2.0, alpha = 0.9) +',
        `  scale_color_manual(values = expand_palette(palette_hex, length(levels(df$group)))${scaleLabels}) +`,
        `  labs(title = ${rStr(title)}, x = ${rStr(xLabel)}, y = ${rStr(yLabel)}) +`,
        '  pub_theme + theme(legend.position = "none")',
      );
    } else {
      lines.push(
        'p <- ggplot(df, aes(x = group, y = value, color = group)) +',
        ...xScale,
        '  geom_jitter(width = 0.16, height = 0, size = 1.8, alpha = 0.85) +',
        '  stat_summary(fun = mean, geom = "crossbar", width = 0.44, linewidth = 0.5, color = "#111114") +',
        '  stat_summary(fun.data = mean_sd_df, geom = "errorbar", width = 0.22, linewidth = 0.45, color = "#111114") +',
        `  scale_color_manual(values = expand_palette(palette_hex, length(levels(df$group)))${scaleLabels}) +`,
        `  labs(title = ${rStr(title)}, x = ${rStr(xLabel)}, y = ${rStr(yLabel)}) +`,
        '  pub_theme + theme(legend.position = "none")',
      );
    }
  }

  lines.push(
    '',
    'args <- commandArgs(trailingOnly = TRUE)',
    `out_file <- if (length(args) >= 1) args[1] else ${rStr(defaultOutFile)}`,
    `ggsave(out_file, plot = p, width = ${widthMm}, height = ${heightMm}, units = "mm")`,
    `cat(sprintf("Saved figure to %s (%.1f x %.1f mm)\\n", out_file, ${widthMm}, ${heightMm}))`,
    '',
    '# --- SigCurve Parity Summary ---',
    'sigcurve_to_json <- function(x) {',
    '  esc <- function(s) {',
    '    s <- gsub("\\\\", "\\\\\\\\", s, fixed = TRUE)',
    '    s <- gsub("\\"", "\\\\\\"", s, fixed = TRUE)',
    '    s <- gsub("\\r", "\\\\r", s, fixed = TRUE)',
    '    s <- gsub("\\n", "\\\\n", s, fixed = TRUE)',
    '    gsub("\\t", "\\\\t", s, fixed = TRUE)',
    '  }',
    '  if (is.null(x)) return("null")',
    '  if (is.list(x)) {',
    '    if (length(x) == 0) return(if (!is.null(names(x))) "{}" else "[]")',
    '    nms <- names(x)',
    '    if (!is.null(nms) && all(nzchar(nms))) {',
    '      parts <- mapply(function(k, v) paste0("\\"", esc(k), "\\":", sigcurve_to_json(v)), nms, x, SIMPLIFY = TRUE)',
    '      return(paste0("{", paste(parts, collapse = ","), "}"))',
    '    }',
    '    parts <- vapply(x, sigcurve_to_json, character(1))',
    '    return(paste0("[", paste(parts, collapse = ","), "]"))',
    '  }',
    '  if (length(x) > 1) {',
    '    return(paste0("[", paste(vapply(as.list(x), sigcurve_to_json, character(1)), collapse = ","), "]"))',
    '  }',
    '  if (is.na(x)) return("null")',
    '  if (is.logical(x)) return(if (x) "true" else "false")',
    '  if (is.numeric(x)) return(if (is.finite(x)) sprintf("%.12g", x) else "null")',
    '  paste0("\\"", esc(as.character(x)), "\\"")',
    '}',
    'if (length(parity_summary) > 0) {',
    '  cat("SIGCURVE_PARITY_JSON: ", sigcurve_to_json(parity_summary), "\\n", sep = "")',
    '}',
    '',
    '# --- Reproducibility Session Info ---',
    'print(sessionInfo())',
  );
  return lines;
}

/**
 * Compile a `SigCurveWorkspace` into a standalone reproducible R script.
 */
export function ejectToRScript(
  workspace: SigCurveWorkspace,
  options: EjectROptions = {},
): string {
  const { table: source, plot, analysis, relevantAnalyses, input } = resolveScriptSource(workspace, options);
  const table = withDistinctLevels(source);
  const pal = getPalette(plot?.palette ?? 'okabe_ito');
  const activeExclusions = table.exclusions.filter((e) => e.active);
  const annSummary = summarizeCellAnnotations(table);
  const censSubCount =
    typeof table.metadata?.censoredSubstitutedCount === 'number'
      ? table.metadata.censoredSubstitutedCount
      : 0;
  const censCommentLines: string[] = [];
  if (censSubCount > 0) {
    const leftRule = typeof table.metadata?.censoredLeftRule === 'string' ? table.metadata.censoredLeftRule : 'exclude';
    const rightRule = typeof table.metadata?.censoredRightRule === 'string' ? table.metadata.censoredRightRule : 'exclude';
    censCommentLines.push(
      `# Censored values substituted prior to analysis (${censSubCount} cell(s); left=${rComment(leftRule)}, right=${rComment(rightRule)}).`,
    );
  }
  if (annSummary.total > 0) {
    const sampleStr = annSummary.samples.length > 0 ? ` (${annSummary.samples.map(rComment).join(', ')})` : '';
    censCommentLines.push(
      `# Preserved censored/non-numeric annotations omitted from numeric stats: ${annSummary.total}${sampleStr}`,
    );
  }
  const { required, optional } = collectRequiredRPackages(table, analysis);
  const allPkgs = [...required, ...optional];
  const outFile = options.defaultOutputFile ?? 'sigcurve_figure.pdf';

  const dataDigestShort = computeRawDataSha256(workspace).slice(0, 12);
  const header: string[] = [
    '# =============================================================================',
    `# SigCurve Reproducible R Script — ${rComment(workspace.name)}`,
    `# Engine: SigCurve v${SIGCURVE_ENGINE_VERSION} | Canonical Table Digest: ${dataDigestShort}`,
    `# Table: ${rComment(table.name)} (${table.kind})`,
    ...(input ? [`# Transformed from: ${rComment(input.name)}`] : []),
    ...(analysis ? [`# Analysis: ${rComment(analysis.name)} (${analysis.spec.kind})`] : []),
    `# Palette: ${rComment(pal.name)} | Size: ${plot?.widthMm ?? 89} x ${plot?.heightMm ?? 65} mm`,
    `# Packages: ${allPkgs.join(', ')}`,
    `# Install: install.packages(${rVecStr(allPkgs)})`,
    `# Run: Rscript analysis.R [${rComment(outFile)}]`,
    ...(activeExclusions.length > 0
      ? [
          `# Non-destructive exclusions (${activeExclusions.length}): ${activeExclusions
            .map((e) => `[${rComment(e.cellRef.columnId)}, sub ${e.cellRef.subcolumnIndex}, row ${e.cellRef.rowIndex}: ${rComment(e.reason)}]`)
            .join('; ')}`,
        ]
      : ['# Active exclusions: none']),
    ...censCommentLines,
    '# =============================================================================',
    ...buildMethodProvenanceHeaderR(workspace, relevantAnalyses),
    '',
    '# --- Inline Reproducible Dataset ---',
  ];

  const dataBlock = buildInlineDataFrameR(table, analysis);
  const analysisBlock = buildAnalysisBlockR(table, analysis);
  const plotBlock = buildPlotBlockR(table, analysis, plot, pal.colors, outFile);

  return [...header, ...dataBlock, ...analysisBlock, ...plotBlock, ''].join('\n');
}

/**
 * Generate a compact, self-contained tidy inline DataFrame snippet (`tibble(...)` in R
 * or `pd.DataFrame(...)` in Python) for pasting straight into RStudio, Quarto, or Jupyter.
 */
export function exportTidyDataFrameSnippet(
  table: DataTable,
  language: 'r' | 'python' = 'r',
): string {
  const activeExclusions = table.exclusions.filter((e) => e.active).length;

  if (language === 'python') {
    const pyStrLocal = (s: string) => JSON.stringify(s);
    const pyNumLocal = (v: number | null | undefined) =>
      v === null || v === undefined || !Number.isFinite(v) ? 'np.nan' : String(v);
    const pyListStr = (arr: readonly string[]) => `[${arr.map(pyStrLocal).join(', ')}]`;
    const pyListStrOrNone = (arr: readonly (string | null | undefined)[]) =>
      `[${arr.map((v) => (v === null || v === undefined ? 'None' : pyStrLocal(v))).join(', ')}]`;
    const pyListNum = (arr: readonly (number | null | undefined)[]) =>
      `[${arr.map(pyNumLocal).join(', ')}]`;
    const pyListBool = (arr: readonly boolean[]) =>
      `[${arr.map((b) => (b ? 'True' : 'False')).join(', ')}]`;

    const lines: string[] = [
      `# SigCurve Tidy DataFrame — ${rComment(table.name)} (${table.kind})`,
      'import numpy as np',
      'import pandas as pd',
      '',
    ];

    switch (table.kind) {
      case 'xy': {
        const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
        if (isSummary) {
          const isAsymCi =
            table.subcolumnFormat === 'mean_ci_n' &&
            table.series.some((s) => s.subcolumns.length >= 4);
          const xs: (number | null)[] = [];
          const ys: (number | null)[] = [];
          const errs: (number | null)[] = [];
          const errUppers: (number | null)[] = [];
          const ns: (number | null)[] = [];
          const series: string[] = [];
          const excluded: boolean[] = [];
          for (const s of table.series) {
            for (let r = 0; r < table.xValues.length; r++) {
              const x = table.xValues[r];
              const y = s.subcolumns[0]?.[r];
              if (x === null || y === null || y === undefined) continue;
              xs.push(x);
              ys.push(y);
              errs.push(s.subcolumns[1]?.[r] ?? null);
              if (isAsymCi) {
                errUppers.push(s.subcolumns[2]?.[r] ?? null);
                ns.push(s.subcolumns[3]?.[r] ?? null);
              } else {
                ns.push(s.subcolumns[2]?.[r] ?? null);
              }
              series.push(s.name);
              excluded.push(
                isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
                  isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r }),
              );
            }
          }
          lines.push(
            'df_raw = pd.DataFrame({',
            `    "x": ${pyListNum(xs)},`,
            `    "y": ${pyListNum(ys)},`,
            ...(isAsymCi
              ? [`    "ci_lower": ${pyListNum(errs)},`, `    "ci_upper": ${pyListNum(errUppers)},`]
              : [`    "err": ${pyListNum(errs)},`]),
            `    "n": ${pyListNum(ns)},`,
            `    "series": ${pyListStr(series)},`,
            `    "excluded": ${pyListBool(excluded)},`,
            '})',
            'df = df_raw[~df_raw["excluded"]].copy()',
          );
          break;
        }
        const xs: (number | null)[] = [];
        const ys: (number | null)[] = [];
        const series: string[] = [];
        const reps: number[] = [];
        const excluded: boolean[] = [];
        for (const s of table.series) {
          for (let sc = 0; sc < s.subcolumns.length; sc++) {
            for (let r = 0; r < table.xValues.length; r++) {
              const x = table.xValues[r];
              const y = s.subcolumns[sc]?.[r];
              if (x === null || y === null || y === undefined) continue;
              xs.push(x);
              ys.push(y);
              series.push(s.name);
              reps.push(sc + 1);
              excluded.push(
                isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
                  isCellExcluded(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r }),
              );
            }
          }
        }
        lines.push(
          'df_raw = pd.DataFrame({',
          `    "x": ${pyListNum(xs)},`,
          `    "y": ${pyListNum(ys)},`,
          `    "series": ${pyListStr(series)},`,
          `    "replicate": ${pyListNum(reps)},`,
          `    "excluded": ${pyListBool(excluded)},`,
          '})',
          'df = df_raw[~df_raw["excluded"]].copy()',
        );
        break;
      }

      case 'column': {
        const groups: string[] = [];
        const vals: (number | null)[] = [];
        const subjects: number[] = [];
        const excluded: boolean[] = [];
        for (const col of table.columns) {
          for (let r = 0; r < col.values.length; r++) {
            const v = col.values[r];
            if (v === null || v === undefined) continue;
            groups.push(col.name);
            vals.push(v);
            subjects.push(r + 1);
            excluded.push(isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r }));
          }
        }
        lines.push(
          'df_raw = pd.DataFrame({',
          `    "group": ${pyListStr(groups)},`,
          `    "value": ${pyListNum(vals)},`,
          `    "subject": ${pyListNum(subjects)},`,
          `    "excluded": ${pyListBool(excluded)},`,
          '})',
          'df = df_raw[~df_raw["excluded"]].copy()',
        );
        break;
      }

      case 'grouped': {
        const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
        if (isSummary) {
          const isAsymCi =
            table.subcolumnFormat === 'mean_ci_n' &&
            table.groups.some((g) => g.subcolumns.length >= 4);
          const rows: string[] = [];
          const cols: string[] = [];
          const vals: (number | null)[] = [];
          const errs: (number | null)[] = [];
          const errUppers: (number | null)[] = [];
          const ns: (number | null)[] = [];
          const excluded: boolean[] = [];
          for (const g of table.groups) {
            for (let r = 0; r < table.rowLabels.length; r++) {
              const v = g.subcolumns[0]?.[r];
              if (v === null || v === undefined) continue;
              rows.push(table.rowLabels[r]);
              cols.push(g.name);
              vals.push(v);
              errs.push(g.subcolumns[1]?.[r] ?? null);
              if (isAsymCi) {
                errUppers.push(g.subcolumns[2]?.[r] ?? null);
                ns.push(g.subcolumns[3]?.[r] ?? null);
              } else {
                ns.push(g.subcolumns[2]?.[r] ?? null);
              }
              excluded.push(isCellExcluded(table, { columnId: g.id, subcolumnIndex: 0, rowIndex: r }));
            }
          }
          lines.push(
            'df_raw = pd.DataFrame({',
            `    "row_factor": ${pyListStr(rows)},`,
            `    "col_factor": ${pyListStr(cols)},`,
            `    "value": ${pyListNum(vals)},`,
            ...(isAsymCi
              ? [`    "ci_lower": ${pyListNum(errs)},`, `    "ci_upper": ${pyListNum(errUppers)},`]
              : [`    "err": ${pyListNum(errs)},`]),
            `    "n": ${pyListNum(ns)},`,
            `    "excluded": ${pyListBool(excluded)},`,
            '})',
            'df = df_raw[~df_raw["excluded"]].copy()',
          );
          break;
        }
        const rows: string[] = [];
        const cols: string[] = [];
        const subjects: string[] = [];
        const vals: (number | null)[] = [];
        const excluded: boolean[] = [];
        for (const g of table.groups) {
          for (let sc = 0; sc < g.subcolumns.length; sc++) {
            for (let r = 0; r < table.rowLabels.length; r++) {
              const v = g.subcolumns[sc]?.[r];
              if (v === null || v === undefined) continue;
              rows.push(table.rowLabels[r]);
              cols.push(g.name);
              subjects.push(`${g.id}_S${sc + 1}`);
              vals.push(v);
              excluded.push(isCellExcluded(table, { columnId: g.id, subcolumnIndex: sc, rowIndex: r }));
            }
          }
        }
        lines.push(
          'df_raw = pd.DataFrame({',
          `    "row_factor": ${pyListStr(rows)},`,
          `    "col_factor": ${pyListStr(cols)},`,
          `    "subject": ${pyListStr(subjects)},`,
          `    "value": ${pyListNum(vals)},`,
          `    "excluded": ${pyListBool(excluded)},`,
          '})',
          'df = df_raw[~df_raw["excluded"]].copy()',
        );
        break;
      }

      case 'nested': {
        const conds: string[] = [];
        const reps: string[] = [];
        const batches: string[] = [];
        const vals: (number | null)[] = [];
        const excluded: boolean[] = [];
        for (const g of table.groups) {
          for (let ri = 0; ri < g.replicates.length; ri++) {
            const rep = g.replicates[ri];
            const repKey = rep.id || `${g.id}_rep${ri + 1}`;
            const batchLabel = rep.batchId ?? rep.name;
            for (let r = 0; r < rep.values.length; r++) {
              const v = rep.values[r];
              if (v === null || v === undefined) continue;
              conds.push(g.name);
              reps.push(repKey);
              batches.push(batchLabel);
              vals.push(v);
              excluded.push(
                isCellExcluded(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r }) ||
                  isCellExcluded(table, { columnId: rep.id, subcolumnIndex: 0, rowIndex: r }),
              );
            }
          }
        }
        lines.push(
          'df_raw = pd.DataFrame({',
          `    "condition": ${pyListStr(conds)},`,
          `    "bio_replicate": ${pyListStr(reps)},`,
          `    "batch": ${pyListStr(batches)},`,
          `    "value": ${pyListNum(vals)},`,
          `    "excluded": ${pyListBool(excluded)},`,
          '})',
          'df = df_raw[~df_raw["excluded"]].copy()',
        );
        break;
      }

      case 'survival': {
        const arms: string[] = [];
        const times: (number | null)[] = [];
        const statuses: (number | null)[] = [];
        for (const arm of table.arms) {
          const len = Math.min(arm.times.length, arm.status.length);
          for (let r = 0; r < len; r++) {
            if (arm.times[r] === null || arm.status[r] === null) continue;
            if (
              isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r }) ||
              isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r })
            ) {
              continue;
            }
            arms.push(arm.name);
            times.push(arm.times[r]);
            statuses.push(arm.status[r]);
          }
        }
        lines.push(
          'df = pd.DataFrame({',
          `    "arm": ${pyListStr(arms)},`,
          `    "time": ${pyListNum(times)},`,
          `    "status": ${pyListNum(statuses)},`,
          '})',
        );
        break;
      }

      case 'contingency': {
        const rows: string[] = [];
        const cols: string[] = [];
        const counts: (number | null)[] = [];
        const excluded: boolean[] = [];
        for (const col of table.columns) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const c = col.counts[r];
            if (c === null || c === undefined) continue;
            rows.push(table.rowLabels[r]);
            cols.push(col.name);
            counts.push(c);
            excluded.push(isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r }));
          }
        }
        lines.push(
          'df_raw = pd.DataFrame({',
          `    "outcome": ${pyListStr(rows)},`,
          `    "group": ${pyListStr(cols)},`,
          `    "count": ${pyListNum(counts)},`,
          `    "excluded": ${pyListBool(excluded)},`,
          '})',
          'df = df_raw[~df_raw["excluded"]].copy()',
        );
        break;
      }

      case 'parts_of_whole': {
        const excluded = table.slices.map((_, r) => isPartsOfWholeSliceExcludedR(table, r));
        lines.push(
          'df_raw = pd.DataFrame({',
          `    "slice": ${pyListStr(table.slices.map((s) => s.label))},`,
          `    "value": ${pyListNum(table.slices.map((s) => s.value))},`,
          `    "excluded": ${pyListBool(excluded)},`,
          '})',
          'df = df_raw[~df_raw["excluded"]].copy()',
        );
        break;
      }

      case 'multiple_variables': {
        const maxLen = Math.max(0, ...table.columns.map((c) => c.values.length));
        const colNames = multipleVariablesFrameLabels(table);
        const rowIndices = Array.from({ length: maxLen }, (_, r) => r);
        lines.push('df = pd.DataFrame({');
        for (let idx = 0; idx < table.columns.length; idx++) {
          const col = table.columns[idx]!;
          const listStr =
            col.kind === 'numeric'
              ? pyListNum(
                  rowIndices.map((r) => {
                    const v = col.values[r];
                    if (isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })) {
                      return null;
                    }
                    return typeof v === 'number' && Number.isFinite(v) ? v : null;
                  }),
                )
              : pyListStrOrNone(
                  rowIndices.map((r) => {
                    const v = col.values[r];
                    if (
                      isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r }) ||
                      v === null ||
                      v === undefined
                    ) {
                      return null;
                    }
                    return String(v);
                  }),
                );
          lines.push(`    ${pyStrLocal(colNames[idx]!)}: ${listStr},`);
        }
        lines.push('})');
        break;
      }
    }

    if (activeExclusions > 0) {
      lines.push(`# Active non-destructive exclusions filtered out: ${activeExclusions}`);
    }
    return lines.join('\n') + '\n';
  }

  // R tidy tibble(...) snippet (avoid passing `check.names = FALSE` as a bogus tibble column)
  const rawLines = buildInlineDataFrameR(table).map((line) =>
    line
      .replace(/^df_raw <- data\.frame\(/, 'df_raw <- tibble::tibble(')
      .replace(/^df <- data\.frame\(/, 'df <- tibble::tibble(')
      .replace(/^df <- as\.data\.frame\(list\(/, 'df <- tibble::as_tibble(list(')
      .replace(/^\), check\.names = FALSE, stringsAsFactors = FALSE\)$/, '))'),
  );
  const headerLines = [
    `# SigCurve Tidy Tibble — ${rComment(table.name)} (${table.kind})`,
    'library(tibble)',
    '',
  ];
  const footerLines =
    activeExclusions > 0
      ? [`# Active non-destructive exclusions filtered out: ${activeExclusions}`]
      : [];
  return [...headerLines, ...rawLines, ...footerLines].join('\n') + '\n';
}
