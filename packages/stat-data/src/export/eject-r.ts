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
  getMethodSignatureForAnalysis,
  type MethodSignature,
} from '@sigcurve/stat-core';
import {
  isCellExcluded,
  type AnalysisNode,
  type ColumnTable,
  type DataTable,
  type PlotSpec,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core/schema';
import { getPalette } from '../catalogs/palettes.js';

export interface EjectROptions {
  tableId?: string;
  analysisId?: string;
  plotId?: string;
  defaultOutputFile?: string;
}

/** Normalize Unicode subscripts/dashes for R base pdf()/quartz() Type1 devices without mbcsToSbcs warnings. */
function rSafeLabel(s: string): string {
  return s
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

function resolveRelevantAnalysesR(
  workspace: SigCurveWorkspace,
  table: DataTable,
  plot: PlotSpec | undefined,
  primary: AnalysisNode | undefined,
): AnalysisNode[] {
  const out: AnalysisNode[] = [];
  const seen = new Set<string>();
  const add = (an: AnalysisNode | undefined): void => {
    if (!an || seen.has(an.id)) return;
    seen.add(an.id);
    out.push(an);
  };
  add(primary);
  if (plot) {
    for (const id of plot.analysisIds) {
      add(workspace.analyses.find((a) => a.id === id));
    }
  }
  for (const an of workspace.analyses) {
    if (an.sourceId === table.id) add(an);
  }
  return out;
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

function buildInlineDataFrameR(table: DataTable): string[] {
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

        for (const s of table.series) {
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
            seriesNames.push(s.name);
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
          `  series = factor(${rVecStr(seriesNames)}, levels = ${rVecUniqueLevels(table.series.map((s) => s.name))}),`,
          `  excluded = ${rVecBool(excluded)}`,
          ')',
          'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
        );
        break;
      }

      const xs: (number | null)[] = [];
      const ys: (number | null)[] = [];
      const seriesNames: string[] = [];
      const reps: number[] = [];
      const excluded: boolean[] = [];

      for (const s of table.series) {
        for (let sc = 0; sc < s.subcolumns.length; sc++) {
          const vals = s.subcolumns[sc];
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const y = vals[r];
            if (x === null || y === null || y === undefined) continue;
            xs.push(x);
            ys.push(y);
            seriesNames.push(s.name);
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
        `  series = factor(${rVecStr(seriesNames)}, levels = ${rVecUniqueLevels(table.series.map((s) => s.name))}),`,
        `  replicate = ${rVecNum(reps)},`,
        `  excluded = ${rVecBool(excluded)}`,
        ')',
        'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
      );
      break;
    }

    case 'column': {
      const groups: string[] = [];
      const vals: (number | null)[] = [];
      const rowIds: number[] = [];
      const excluded: boolean[] = [];
      for (const col of table.columns) {
        for (let r = 0; r < col.values.length; r++) {
          const v = col.values[r];
          if (v === null || v === undefined) continue;
          groups.push(col.name);
          vals.push(v);
          rowIds.push(r + 1);
          excluded.push(isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r }));
        }
      }
      lines.push(
        'df_raw <- data.frame(',
        `  group = factor(${rVecStr(groups)}, levels = ${rVecUniqueLevels(table.columns.map((c) => c.name))}),`,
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
        const rows: string[] = [];
        const groups: string[] = [];
        const vals: (number | null)[] = [];
        const errs: (number | null)[] = [];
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
            ns.push(g.subcolumns[2]?.[r] ?? null);
            excluded.push(isCellExcluded(table, { columnId: g.id, subcolumnIndex: 0, rowIndex: r }));
          }
        }
        lines.push(
          `# Pre-summarized Grouped table (${table.subcolumnFormat})`,
          'df_raw <- data.frame(',
          `  row_factor = factor(${rVecStr(rows)}, levels = ${rVecUniqueLevels(table.rowLabels)}),`,
          `  col_factor = factor(${rVecStr(groups)}, levels = ${rVecUniqueLevels(table.groups.map((g) => g.name))}),`,
          `  value = ${rVecNum(vals)},`,
          `  err = ${rVecNum(errs)},`,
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
      const reps: string[] = [];
      const vals: (number | null)[] = [];
      const excluded: boolean[] = [];
      for (const g of table.groups) {
        for (let ri = 0; ri < g.replicates.length; ri++) {
          const rep = g.replicates[ri];
          for (let r = 0; r < rep.values.length; r++) {
            const v = rep.values[r];
            if (v === null || v === undefined) continue;
            groups.push(g.name);
            reps.push(rep.batchId ?? rep.name);
            vals.push(v);
            excluded.push(isCellExcluded(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r }));
          }
        }
      }
      lines.push(
        'df_raw <- data.frame(',
        `  condition = factor(${rVecStr(groups)}, levels = ${rVecUniqueLevels(table.groups.map((g) => g.name))}),`,
        `  bio_replicate = factor(${rVecStr(reps)}),`,
        `  value = ${rVecNum(vals)},`,
        `  excluded = ${rVecBool(excluded)}`,
        ')',
        'df <- df_raw[!df_raw$excluded, , drop = FALSE]',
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
        'df <- data.frame(',
        `  arm = factor(${rVecStr(arms)}, levels = ${rVecUniqueLevels(table.arms.map((a) => a.name))}),`,
        `  time = ${rVecNum(times)},`,
        `  status = ${rVecNum(statuses)}`,
        ')',
      );
      break;
    }

    case 'contingency': {
      const rows: string[] = [];
      const cols: string[] = [];
      const counts: (number | null)[] = [];
      for (const col of table.columns) {
        for (let r = 0; r < table.rowLabels.length; r++) {
          const c = col.counts[r];
          if (c === null || c === undefined) continue;
          rows.push(table.rowLabels[r]);
          cols.push(col.name);
          counts.push(c);
        }
      }
      lines.push(
        'df <- data.frame(',
        `  outcome = factor(${rVecStr(rows)}, levels = ${rVecUniqueLevels(table.rowLabels)}),`,
        `  group = factor(${rVecStr(cols)}, levels = ${rVecUniqueLevels(table.columns.map((c) => c.name))}),`,
        `  count = ${rVecNum(counts)}`,
        ')',
        'ct_mat <- xtabs(count ~ outcome + group, data = df)',
      );
      break;
    }

    case 'parts_of_whole': {
      const labels = table.slices.map((s) => s.label);
      const vals = table.slices.map((s) => s.value);
      lines.push(
        'df <- data.frame(',
        `  slice = factor(${rVecStr(labels)}, levels = ${rVecUniqueLevels(labels)}),`,
        `  value = ${rVecNum(vals)}`,
        ')',
      );
      break;
    }

    case 'multiple_variables': {
      if (table.columns.length === 0) {
        lines.push('df <- data.frame()');
      } else {
        const colLines = table.columns.map((col, idx) => {
          const colName = col.name || `col_${idx + 1}`;
          const vec =
            col.kind === 'numeric'
              ? rVecNum(col.values.map((v) => (typeof v === 'number' ? v : null)))
              : rVecStr(col.values.map((v) => (v === null || v === undefined ? '' : String(v))));
          return `  ${rStr(colName)} = ${vec},`;
        });
        lines.push('df <- data.frame(', ...colLines, '  check.names = FALSE', ')');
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
    const eqId = spec?.kind === 'nonlinear_regression' ? spec.equationId : 'log_inhibitor_4pl';
    if (eqId !== 'michaelis_menten' && eqId !== 'one_site_specific' && eqId !== 'one_phase_decay') {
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
    } else if (spec?.kind !== 'two_sample_test') {
      optional.push('emmeans');
    }
  }
  return { required, optional };
}

/** Pure base-R multistart nonlinear optimizer + exact F-threshold profile-likelihood CI helper. */
function emitProfileLikelihoodHelpersR(): string[] {
  return [
    'compute_weights_r <- function(x, y, mode = "none") {',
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
    'fit_nl_multistart_r <- function(model_fn, x, y, starts, lower, upper, w = rep(1, length(y))) {',
    '  sse_fn <- function(par) {',
    '    pred <- model_fn(x, par)',
    '    if (any(!is.finite(pred))) return(1e300)',
    '    sum(w * (y - pred)^2)',
    '  }',
    '  best <- NULL',
    '  for (st in starts) {',
    '    ps <- pmax(abs(st), 0.1)',
    '    fit <- tryCatch(',
    '      optim(st, sse_fn, method = "L-BFGS-B", lower = lower, upper = upper,',
    '            control = list(maxit = 2000, factr = 1e-12, pgtol = 1e-12, parscale = ps)),',
    '      error = function(e) NULL',
    '    )',
    '    if (!is.null(fit) && is.finite(fit$value) && fit$value < 1e290) {',
    '      ps2 <- pmax(abs(fit$par), 0.1)',
    '      fit2 <- tryCatch(',
    '        optim(fit$par, sse_fn, method = "L-BFGS-B", lower = lower, upper = upper,',
    '              control = list(maxit = 2000, factr = 1e-14, pgtol = 1e-14, parscale = ps2)),',
    '        error = function(e) fit',
    '      )',
    '      if (is.finite(fit2$value) && fit2$value <= fit$value) fit <- fit2',
    '      if (all(fit$par > lower + 1e-6 & fit$par < upper - 1e-6)) {',
    '        fit3 <- tryCatch(',
    '          optim(fit$par, sse_fn, method = "BFGS", control = list(maxit = 1000, reltol = 1e-14, parscale = ps2)),',
    '          error = function(e) fit',
    '        )',
    '        if (is.finite(fit3$value) && fit3$value < fit$value && all(fit3$par >= lower & fit3$par <= upper)) fit <- fit3',
    '      }',
    '      if (is.null(best) || fit$value < best$value) best <- fit',
    '    }',
    '  }',
    '  best',
    '}',
    'wald_se_r <- function(model_fn, x, y, par_hat, w = rep(1, length(y))) {',
    '  n <- length(x); p <- length(par_hat); df <- n - p',
    '  if (df <= 0) return(rep(NA_real_, p))',
    '  sw <- sqrt(w)',
    '  ss <- sum(w * (y - model_fn(x, par_hat))^2)',
    '  mse <- ss / df',
    '  J <- matrix(0, nrow = n, ncol = p)',
    '  for (j in seq_len(p)) {',
    '    h <- 1e-6 * max(abs(par_hat[j]), 1.0)',
    '    p_hi <- par_hat; p_hi[j] <- p_hi[j] + h',
    '    p_lo <- par_hat; p_lo[j] <- p_lo[j] - h',
    '    J[, j] <- sw * (model_fn(x, p_hi) - model_fn(x, p_lo)) / (2 * h)',
    '  }',
    '  cov_m <- tryCatch(mse * solve(crossprod(J)), error = function(e) NULL)',
    '  if (is.null(cov_m)) return(rep(NA_real_, p))',
    '  d <- diag(cov_m)',
    '  ifelse(is.finite(d) & d >= 0, sqrt(d), NA_real_)',
    '}',
    'profile_ci_r <- function(model_fn, x, y, par_hat, se_hat, param_idx, lower, upper, alpha = 0.05, w = rep(1, length(y))) {',
    '  # Exact asymmetrical F-threshold profile-likelihood CI (matching SigCurve & Prism):',
    '  #   SS_profile(theta_j) = SS_min * (1 + F_{1, df, 1 - alpha} / df)',
    '  n <- length(x); p <- length(par_hat); df <- n - p',
    '  est <- par_hat[param_idx]',
    '  se <- if (length(se_hat) >= param_idx) se_hat[param_idx] else NA_real_',
    '  t_crit <- if (df > 0) qt(1 - alpha / 2, df) else NA_real_',
    '  w_lo <- if (is.finite(se) && is.finite(t_crit)) est - t_crit * se else NA_real_',
    '  w_hi <- if (is.finite(se) && is.finite(t_crit)) est + t_crit * se else NA_real_',
    '  ss_min <- sum(w * (y - model_fn(x, par_hat))^2)',
    '  if (df <= 0 || !is.finite(ss_min)) return(list(lower = NA_real_, upper = NA_real_, waldLower = w_lo, waldUpper = w_hi))',
    '  if (ss_min <= 1e-30) return(list(lower = est, upper = est, waldLower = est, waldUpper = est))',
    '  ss_target <- ss_min * (1 + qf(1 - alpha, 1, df) / df)',
    '  nuis_idx <- setdiff(seq_len(p), param_idx)',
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

function buildAnalysisBlockR(table: DataTable, analysis?: AnalysisNode): string[] {
  const lines: string[] = ['', '# --- Statistical Analysis ---', 'parity_summary <- list()'];
  const spec = analysis?.spec;

  if (table.kind === 'xy' && (!spec || spec.kind === 'nonlinear_regression')) {
    const eqId = spec?.kind === 'nonlinear_regression' ? spec.equationId : 'log_inhibitor_4pl';
    const alpha = spec?.kind === 'nonlinear_regression' ? (spec.alpha ?? 0.05) : 0.05;
    const weighting = spec?.kind === 'nonlinear_regression' ? (spec.weighting ?? 'none') : 'none';

    lines.push(...emitProfileLikelihoodHelpersR());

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
        `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)})`,
        '    pos_x <- sub$x[sub$x > 0]',
        '    km0 <- if (length(pos_x) > 0) median(pos_x) else 1.0',
        '    vm0 <- max(max(sub$y) * 1.1, 1e-6)',
        '    starts <- list(c(vm0, km0), c(vm0, max(km0 * 0.25, 1e-6)), c(vm0, km0 * 3.0))',
        '    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, c(0, 0), c(Inf, Inf), w)',
        '    if (!is.null(fit_s)) {',
        '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w)',
        '      y_bar_w <- sum(w * sub$y) / sum(w)',
        '      ssr <- sum(w * (sub$y - model_fn(sub$x, fit_s$par))^2)',
        '      sst <- sum(w * (sub$y - y_bar_w)^2)',
        '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
        `      pnames <- c(${rStr(p1)}, ${rStr(p2)})`,
        '      p_out <- list()',
        '      for (j in seq_along(pnames)) {',
        `        ci <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, j, c(0, 0), c(Inf, Inf), alpha = ${alpha}, w = w)`,
        '        p_out[[pnames[j]]] <- list(value = fit_s$par[j], profileCiLower = ci$lower, profileCiUpper = ci$upper, waldCiLower = ci$waldLower, waldCiUpper = ci$waldUpper)',
        '      }',
        '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, df = nrow(sub) - 2L, parameters = p_out)',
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

    if (eqId === 'one_phase_decay') {
      lines.push(
        '# Nonlinear regression (one_phase_decay: Y = (Y0 - Plateau) * exp(-K * X) + Plateau)',
        'model_fn <- function(x, p) (p[1] - p[2]) * exp(-p[3] * x) + p[2]',
        'fit_records <- list()',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s, , drop = FALSE]',
        '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        '  if (nrow(sub) >= 3) {',
        `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)})`,
        '    k0 <- log(2) / max(1e-6, median(sub$x))',
        '    starts <- list(c(max(sub$y), min(sub$y), k0), c(max(sub$y), min(sub$y), k0 * 0.3), c(max(sub$y), min(sub$y), k0 * 3.0))',
        '    lb <- c(-Inf, -Inf, 0); ub <- c(Inf, Inf, Inf)',
        '    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, lb, ub, w)',
        '    if (!is.null(fit_s)) {',
        '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w)',
        '      y_bar_w <- sum(w * sub$y) / sum(w)',
        '      ssr <- sum(w * (sub$y - model_fn(sub$x, fit_s$par))^2)',
        '      sst <- sum(w * (sub$y - y_bar_w)^2)',
        '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
        '      pnames <- c("Y0", "Plateau", "K")',
        '      p_out <- list()',
        '      for (j in seq_along(pnames)) {',
        `        ci <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, j, lb, ub, alpha = ${alpha}, w = w)`,
        '        p_out[[pnames[j]]] <- list(value = fit_s$par[j], profileCiLower = ci$lower, profileCiUpper = ci$upper, waldCiLower = ci$waldLower, waldCiUpper = ci$waldUpper)',
        '      }',
        '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, df = nrow(sub) - 3L, parameters = p_out)',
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

    const is5pl = eqId === 'asymmetric_5pl';
    const isAgonist =
      eqId === 'log_agonist_4pl' ||
      eqId === 'log_agonist_3pl' ||
      eqId === 'log_agonist_4pl_norm' ||
      eqId === 'log_agonist_3pl_norm' ||
      is5pl;
    const midpointName = isAgonist ? 'LogEC50' : 'LogIC50';
    const derivedMidName = isAgonist ? 'EC50' : 'IC50';
    const is3pl = eqId === 'log_inhibitor_3pl' || eqId === 'log_agonist_3pl';
    const isNorm4pl = eqId === 'log_inhibitor_4pl_norm' || eqId === 'log_agonist_4pl_norm';
    const minPts = is5pl ? 5 : is3pl ? 3 : isNorm4pl ? 2 : 4;
    const paramNames = is5pl
      ? ['Bottom', 'Top', 'LogEC50', 'HillSlope', 'S']
      : is3pl
        ? ['Bottom', 'Top', midpointName]
        : isNorm4pl
          ? [midpointName, 'HillSlope']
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
    } else {
      lines.push(
        `# Nonlinear regression (${eqId})`,
        'model_fn <- function(x, p) p[1] + (p[2] - p[1]) / (1 + exp(pmin(pmax((p[3] - x) * p[4] * log(10), -700), 700)))',
      );
    }

    lines.push(
      'if (requireNamespace("drc", quietly = TRUE) && nrow(df) >= 4) {',
      `  # Reference drc::drm fit when installed (note: drc::LL.5 reports inflection Xb, not LogEC50)`,
      `  try({ drc_ref <- drc::drm(y ~ 10^x, curveid = series, data = df, fct = ${is5pl ? 'drc::LL.5()' : 'drc::LL.4()'}); print(summary(drc_ref)) }, silent = TRUE)`,
      '}',
      'fit_records <- list()',
      'pred_list <- lapply(levels(df$series), function(s) {',
      '  sub <- df[df$series == s, , drop = FALSE]',
      '  if (nrow(sub) == 0) return(data.frame(x = numeric(0), y_fit = numeric(0), series = factor(character(0), levels = levels(df$series))))',
      '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
      `  if (nrow(sub) >= ${minPts}) {`,
      `    w <- compute_weights_r(sub$x, sub$y, ${rStr(weighting)})`,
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
            : [
                '    for (x0 in c(xc, qs)) for (h0 in c(0.6 * sign_h, 1.5 * sign_h, 3.0 * sign_h)) starts[[length(starts) + 1]] <- c(y_min, y_max, x0, h0)',
                '    lb <- c(-Inf, -Inf, -Inf, -Inf); ub <- c(Inf, Inf, Inf, Inf)',
              ]),
      '    fit_s <- fit_nl_multistart_r(model_fn, sub$x, sub$y, starts, lb, ub, w)',
      '    if (!is.null(fit_s)) {',
      ...(!is5pl && !is3pl && !isNorm4pl
        ? [
            '      # Canonicalize unconstrained symmetric 4PL mirror basin so Bottom <= Top',
            '      if (fit_s$par[1] > fit_s$par[2]) {',
            '        fit_s$par <- c(fit_s$par[2], fit_s$par[1], fit_s$par[3], -fit_s$par[4])',
            '      }',
          ]
        : []),
      '      se_s <- wald_se_r(model_fn, sub$x, sub$y, fit_s$par, w)',
      '      y_bar_w <- sum(w * sub$y) / sum(w)',
      '      ssr <- sum(w * (sub$y - model_fn(sub$x, fit_s$par))^2)',
      '      sst <- sum(w * (sub$y - y_bar_w)^2)',
      '      r2 <- if (sst > 0) 1 - ssr / sst else if (ssr == 0) 1 else 0',
      `      pnames <- ${rVecStr(paramNames)}`,
      '      p_out <- list()',
      '      for (j in seq_along(pnames)) {',
      `        ci <- profile_ci_r(model_fn, sub$x, sub$y, fit_s$par, se_s, j, lb, ub, alpha = ${alpha}, w = w)`,
      '        p_out[[pnames[j]]] <- list(value = fit_s$par[j], profileCiLower = ci$lower, profileCiUpper = ci$upper, waldCiLower = ci$waldLower, waldCiUpper = ci$waldUpper)',
      '      }',
      '      fit_records[[length(fit_records) + 1]] <<- list(series = s, rSquared = r2, ssr = ssr, df = nrow(sub) - length(pnames), parameters = p_out)',
      `      mid_p <- p_out[[${rStr(midpointName)}]]`,
      `      cat(sprintf("Series %s fit: ${midpointName} = %.4f (${derivedMidName} = %.3e), R2 = %.5f; Profile 95%% CI = [%.4f, %.4f]\\n", s, fit_s$par[${midIdx}], 10^fit_s$par[${midIdx}], r2, mid_p$profileCiLower, mid_p$profileCiUpper))`,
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
      'print(ct_mat)',
      'fish <- fisher.test(ct_mat)',
      'print(fish)',
      'if (all(dim(ct_mat) == c(2L, 2L))) {',
      '  a <- as.numeric(ct_mat[1, 1]); b <- as.numeric(ct_mat[1, 2]); c_val <- as.numeric(ct_mat[2, 1]); d <- as.numeric(ct_mat[2, 2])',
      '  or_sample <- if (b == 0 || c_val == 0) (if (a == 0 || d == 0) NA_real_ else Inf) else (a * d) / (b * c_val)',
      `  bp_ci <- baptista_pike_or_ci_r(a, b, c_val, d, alpha = ${alpha})`,
      `  wf_ci <- woolf_or_ci_r(a, b, c_val, d, alpha = ${alpha})`,
      '  cat(sprintf("Sample OR = %.4f; Baptista-Pike 95%% CI = [%.4f, %.4f] (vs Woolf [%.4f, %.4f])\\n", or_sample, bp_ci[1], bp_ci[2], wf_ci[1], wf_ci[2]))',
      ...(method === 'chi_square'
        ? [
            `  cs <- suppressWarnings(chisq.test(ct_mat, correct = ${yates ? 'TRUE' : 'FALSE'}))`,
            '  print(cs)',
            '  parity_summary <- list(analysisKind = "contingency", method = "chi_square", chi2 = unname(cs$statistic), df = unname(cs$parameter), pValue = cs$p.value, oddsRatio = or_sample, baptistaPikeCi = list(bp_ci[1], bp_ci[2]), woolfCi = list(wf_ci[1], wf_ci[2]))',
          ]
        : [
            `  parity_summary <- list(analysisKind = "contingency", method = ${rStr(method)}, pValue = fish$p.value, oddsRatio = or_sample, baptistaPikeCi = list(bp_ci[1], bp_ci[2]), woolfCi = list(wf_ci[1], wf_ci[2]))`,
          ]),
      '} else {',
      ...(method === 'fisher_exact'
        ? [
            '  cat(sprintf("Fisher-Freeman-Halton exact test (R x C): p = %.6g\\n", fish$p.value))',
            '  parity_summary <- list(analysisKind = "contingency", method = "fisher_exact", exact = TRUE, pValue = fish$p.value)',
          ]
        : [
            '  cs <- suppressWarnings(chisq.test(ct_mat, correct = FALSE))',
            '  print(cs)',
            `  parity_summary <- list(analysisKind = "contingency", method = ${rStr(method)}, chi2 = unname(cs$statistic), df = unname(cs$parameter), pValue = cs$p.value)`,
          ]),
      '}',
    );
    return lines;
  }

  if (table.kind === 'survival') {
    const cmpTest = spec?.kind === 'survival' ? (spec.comparisonTest ?? 'log_rank') : 'log_rank';
    const alpha = spec?.kind === 'survival' ? (spec.alpha ?? 0.05) : 0.05;
    const isGehan = cmpTest === 'gehan_breslow_wilcoxon';
    lines.push(
      'library(survival)',
      'survival_hazard_ratios_r <- function(t_a, e_a, t_b, e_b, alpha = 0.05) {',
      '  # Exact Mantel-Haenszel (Peto) and Log-rank Hazard Ratios with 95% CIs (matches SigCurve & Prism)',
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
        : []),
      'if (nrow(df) > 0) {',
      `  km_fit <- survfit(Surv(time, status) ~ arm, data = df, conf.type = "log-log", conf.int = ${1 - alpha})`,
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
      `  parity_summary <- list(analysisKind = "survival", comparisonTest = ${rStr(cmpTest)}, arms = arms_summary, comparison = comparison_out, hazardRatio = hr_out)`,
      '}',
    );
    return lines;
  }

  if (table.kind === 'nested') {
    lines.push(
      'bio_means <- aggregate(value ~ condition + bio_replicate, data = df, FUN = mean)',
      '# Nest bio_replicate strictly within condition so repeated replicate names ("Rep 1..3") never fit a crossed model',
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
    } else {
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
    }
    return lines;
  }

  if (table.kind === 'column') {
    const colTable = table as ColumnTable;
    const findColName = (id: string | undefined, fallbackIdx: number): string => {
      if (id) {
        const hit = colTable.columns.find((c) => c.id === id);
        if (hit) return hit.name;
      }
      return colTable.columns[fallbackIdx]?.name ?? '';
    };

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
        '  cat(sprintf("ROC (%s): AUC = %.4f, DeLong SE = %.4f, 95%% CI = [%.4f, %.4f]\\n", tgt$name, rr$auc, rr$se, rr$ciLower, rr$ciUpper))',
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
    } else if (spec?.kind === 'two_sample_test') {
      const gAName = findColName(spec.groupAId, 0);
      const gBName = findColName(spec.groupBId, 1);
      const alt = mapTailToR(spec.tail);
      const alpha = spec.alpha ?? 0.05;
      const cc = spec.continuityCorrection !== false;

      if (spec.method === 'ratio_paired_t') {
        lines.push(
          `g1 <- df[df$group == ${rStr(gAName)}, , drop = FALSE]`,
          `g2 <- df[df$group == ${rStr(gBName)}, , drop = FALSE]`,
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
          `g1 <- df[df$group == ${rStr(gAName)}, , drop = FALSE]`,
          `g2 <- df[df$group == ${rStr(gBName)}, , drop = FALSE]`,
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
          `g1 <- df[df$group == ${rStr(gAName)}, , drop = FALSE]`,
          `g2 <- df[df$group == ${rStr(gBName)}, , drop = FALSE]`,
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
          `va <- df$value[df$group == ${rStr(gAName)}]`,
          `vb <- df$value[df$group == ${rStr(gBName)}]`,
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
          `va <- df$value[df$group == ${rStr(gAName)}]`,
          `vb <- df$value[df$group == ${rStr(gBName)}]`,
          'if (length(va) >= 2 && length(vb) >= 2) {',
          `  res_t <- t.test(va, vb, var.equal = TRUE, alternative = ${rStr(alt)}, conf.level = ${1 - alpha})`,
          '  print(res_t)',
          '  parity_summary <- list(analysisKind = "two_sample_test", method = "student_t", t = unname(res_t$statistic), df = unname(res_t$parameter), pValue = res_t$p.value, meanDiff = mean(va) - mean(vb), ciLower = res_t$conf.int[1], ciUpper = res_t$conf.int[2])',
          '}',
        );
      } else {
        // welch_t
        lines.push(
          `va <- df$value[df$group == ${rStr(gAName)}]`,
          `vb <- df$value[df$group == ${rStr(gBName)}]`,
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
    } else if (spec?.kind === 'one_way_anova' && spec.method === 'kruskal_wallis') {
      const kwPostHoc = spec.postHoc?.method;
      lines.push(
        'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2) {',
        '  kw <- kruskal.test(value ~ group, data = df)',
        '  print(kw)',
        ...(kwPostHoc === 'dunn'
          ? [
              '  lvls <- levels(droplevels(df$group)); k_g <- length(lvls); N_tot <- nrow(df)',
              '  rk <- rank(df$value, ties.method = "average")',
              '  tc <- table(df$value); tie_sum <- sum(as.numeric(tc)^3 - as.numeric(tc))',
              '  base_var <- (N_tot * (N_tot + 1)) / 12 - tie_sum / (12 * (N_tot - 1))',
              '  mr <- vapply(lvls, function(g) mean(rk[df$group == g]), numeric(1))',
              '  ns <- vapply(lvls, function(g) sum(df$group == g), numeric(1))',
              '  m_cmp <- k_g * (k_g - 1) / 2; ph_out <- list()',
              '  for (i in seq_len(k_g - 1)) for (j in (i + 1):k_g) {',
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
      lines.push(
        'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2) {',
        '  wt <- oneway.test(value ~ group, data = df, var.equal = FALSE)',
        '  print(wt)',
        '  parity_summary <- list(analysisKind = "one_way_anova", method = "welch", f = unname(wt$statistic), df1 = unname(wt$parameter[1]), df2 = unname(wt$parameter[2]), pValue = wt$p.value)',
        '}',
      );
    } else {
      const postHocMethod = spec?.kind === 'one_way_anova' ? spec.postHoc?.method : undefined;
      const postHocFamily =
        spec?.kind === 'one_way_anova'
          ? (spec.postHoc?.family ?? (postHocMethod === 'dunnett' ? 'vs_control' : 'all_pairs'))
          : 'all_pairs';
      const alpha = spec?.kind === 'one_way_anova' ? (spec.alpha ?? 0.05) : 0.05;
      const fdrQ = spec?.kind === 'one_way_anova' ? (spec.postHoc?.fdrQ ?? alpha) : alpha;
      const effPostHoc = postHocMethod ?? 'tukey';
      const ctrlName =
        spec?.kind === 'one_way_anova' && spec.postHoc?.controlGroupId
          ? findColName(spec.postHoc.controlGroupId, 0)
          : (colTable.columns[0]?.name ?? '');

      if (effPostHoc === 'dunnett') {
        lines.push(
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
          'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2) {',
          '  fit_aov <- aov(value ~ group, data = df)',
          '  sm <- summary(fit_aov)[[1]]',
          '  print(sm)',
          '  df1 <- sm[1, "Df"]; df2 <- sm[2, "Df"]; mse <- sm[2, "Mean Sq"]',
          '  lvls <- levels(droplevels(df$group))',
          `  ctrl_idx <- match(${rStr(ctrlName)}, lvls); if (is.na(ctrl_idx)) ctrl_idx <- 1L`,
          '  ns <- vapply(lvls, function(g) sum(df$group == g), numeric(1))',
          '  ms <- vapply(lvls, function(g) mean(df$value[df$group == g]), numeric(1))',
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
          'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2) {',
          '  fit_aov <- aov(value ~ group, data = df)',
          '  sm <- summary(fit_aov)[[1]]',
          '  print(sm)',
          '  tk <- TukeyHSD(fit_aov)',
          '  print(tk)',
          '  if (requireNamespace("emmeans", quietly = TRUE)) {',
          '    print(emmeans::emmeans(fit_aov, pairwise ~ group, adjust = "tukey"))',
          '  }',
          '  lvls <- levels(droplevels(df$group))',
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
          'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2) {',
          '  fit_aov <- aov(value ~ group, data = df)',
          '  sm <- summary(fit_aov)[[1]]',
          '  print(sm)',
          '  lvls <- levels(droplevels(df$group)); k_g <- length(lvls)',
          '  ph_out <- list()',
          '  for (i in seq_len(k_g - 1)) for (j in (i + 1):k_g) {',
          '    vi <- df$value[df$group == lvls[i]]; vj <- df$value[df$group == lvls[j]]',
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
          'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2) {',
          '  fit_aov <- aov(value ~ group, data = df)',
          '  sm <- summary(fit_aov)[[1]]',
          '  print(sm)',
          '  df1 <- sm[1, "Df"]; df2 <- sm[2, "Df"]; mse <- sm[2, "Mean Sq"]',
          '  lvls <- levels(droplevels(df$group)); k_g <- length(lvls)',
          `  ctrl_idx <- match(${rStr(ctrlName)}, lvls); if (is.na(ctrl_idx)) ctrl_idx <- 1L`,
          '  ns <- vapply(lvls, function(g) sum(df$group == g), numeric(1))',
          '  ms <- vapply(lvls, function(g) mean(df$value[df$group == g]), numeric(1))',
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
          '      adj_ps <- if (m0 == 0L) rep(0, m_cmp) else pmin(1, bh * (m0 / m_cmp) * (1 + q_tgt))',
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
    }
    return lines;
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

  const lines: string[] = [
    '',
    '# --- Publication Figure (ggplot2 + ggprism) ---',
    'library(ggplot2)',
    `palette_hex <- ${palVec}`,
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
      '  geom_line(data = pred_grid, aes(x = x, y = y_fit, color = series), linewidth = 0.7) +',
      '  scale_color_manual(values = palette_hex) +',
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel)}, y = ${rStr(yLabel)}, color = NULL) +`,
      '  pub_theme',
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
      'p <- ggplot(km_df, aes(x = time, y = surv, color = arm, fill = arm)) +',
      '  geom_step(linewidth = 0.7) +',
      '  scale_color_manual(values = palette_hex) +',
      '  scale_fill_manual(values = palette_hex) +',
      '  ylim(0, 100) +',
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel || 'Time')}, y = "Survival (%)", color = NULL) +`,
      '  pub_theme',
    );
  } else if (table.kind === 'nested') {
    lines.push(
      'p <- ggplot(df, aes(x = condition, y = value)) +',
      '  geom_jitter(aes(color = bio_replicate), width = 0.16, height = 0, size = 1.2, alpha = 0.35) +',
      '  geom_point(data = bio_means, aes(color = bio_replicate, shape = bio_replicate), size = 3.0, stroke = 0.6) +',
      '  stat_summary(data = bio_means, fun = mean, geom = "crossbar", width = 0.42, linewidth = 0.5, color = "#111114") +',
      '  stat_summary(data = bio_means, fun.data = mean_sd_df, geom = "errorbar", width = 0.2, linewidth = 0.45, color = "#111114") +',
      '  scale_color_manual(values = palette_hex) +',
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel || 'Treatment')}, y = ${rStr(yLabel)}, color = NULL, shape = NULL) +`,
      '  pub_theme',
    );
  } else if (table.kind === 'grouped') {
    const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
    if (isSummary) {
      lines.push(
        'pd <- position_dodge(width = 0.72)',
        'p <- ggplot(df, aes(x = row_factor, y = value, color = col_factor)) +',
        '  geom_point(position = pd, size = 2.2) +',
        '  geom_errorbar(aes(ymin = value - ifelse(is.na(err), 0, err), ymax = value + ifelse(is.na(err), 0, err)), width = 0.22, linewidth = 0.45, position = pd) +',
        '  scale_color_manual(values = palette_hex) +',
        `  labs(title = ${rStr(title)}, x = ${rStr(xLabel || table.rowFactorName || 'Factor')}, y = ${rStr(yLabel)}, color = NULL) +`,
        '  pub_theme',
      );
    } else {
      lines.push(
        'pd <- position_dodge(width = 0.72)',
        'p <- ggplot(df, aes(x = row_factor, y = value, color = col_factor)) +',
        '  geom_point(position = position_jitterdodge(jitter.width = 0.12, dodge.width = 0.72), size = 1.5, alpha = 0.85) +',
        '  stat_summary(fun = mean, geom = "crossbar", width = 0.45, linewidth = 0.45, position = pd) +',
        '  stat_summary(fun.data = mean_sd_df, geom = "errorbar", width = 0.22, linewidth = 0.4, position = pd) +',
        '  scale_color_manual(values = palette_hex) +',
        `  labs(title = ${rStr(title)}, x = ${rStr(xLabel || table.rowFactorName || 'Factor')}, y = ${rStr(yLabel)}, color = NULL) +`,
        '  pub_theme',
      );
    }
  } else if (table.kind === 'contingency') {
    lines.push(
      'p <- ggplot(df, aes(x = group, y = count, fill = outcome)) +',
      '  geom_col(width = 0.6) +',
      '  scale_fill_manual(values = palette_hex) +',
      `  labs(title = ${rStr(title)}, x = ${rStr(xLabel)}, y = "Count", fill = NULL) +`,
      '  pub_theme',
    );
  } else if (table.kind === 'parts_of_whole') {
    const valLabel = rSafeLabel(table.valueTitle || yLabel || 'Value');
    lines.push(
      'p <- ggplot(df, aes(x = slice, y = value, fill = slice)) +',
      '  geom_col(width = 0.65) +',
      '  scale_fill_manual(values = rep(palette_hex, length.out = max(1, nrow(df)))) +',
      `  labs(title = ${rStr(title)}, x = "", y = ${rStr(valLabel)}, fill = NULL) +`,
      '  pub_theme + theme(legend.position = "none")',
    );
  } else if (table.kind === 'multiple_variables') {
    lines.push(
      'num_cols <- names(df)[vapply(df, is.numeric, logical(1))]',
      'if (length(num_cols) >= 2 && nrow(df) > 0) {',
      '  plot_df <- data.frame(x_var = df[[num_cols[1]]], y_var = df[[num_cols[2]]])',
      '  p <- ggplot(plot_df, aes(x = x_var, y = y_var)) +',
      '    geom_point(color = palette_hex[1], size = 1.8, alpha = 0.85) +',
      `    labs(title = ${rStr(title)}, x = num_cols[1], y = num_cols[2]) +`,
      '    pub_theme',
      '} else if (length(num_cols) == 1 && nrow(df) > 0) {',
      '  plot_df <- data.frame(idx = seq_len(nrow(df)), y_var = df[[num_cols[1]]])',
      '  p <- ggplot(plot_df, aes(x = idx, y = y_var)) +',
      '    geom_point(color = palette_hex[1], size = 1.8, alpha = 0.85) +',
      `    labs(title = ${rStr(title)}, x = "Observation", y = num_cols[1]) +`,
      '    pub_theme',
      '} else {',
      `  p <- ggplot() + labs(title = ${rStr(title)}) + pub_theme`,
      '}',
    );
  } else if (analysis?.spec.kind === 'roc') {
    lines.push(
      'p <- ggplot(roc_plot_df, aes(x = fpr, y = tpr, color = curve)) +',
      '  geom_abline(slope = 1, intercept = 0, linetype = "dashed", color = "#9CA3AF", linewidth = 0.4) +',
      '  geom_line(linewidth = 0.75) +',
      '  scale_color_manual(values = palette_hex) +',
      '  xlim(0, 1) + ylim(0, 1) +',
      `  labs(title = ${rStr(title)}, x = "1 - Specificity (FPR)", y = "Sensitivity (TPR)", color = NULL) +`,
      '  pub_theme',
    );
  } else {
    // Column default: `points_mean_sd` (individual observations overlaid on Mean ± SD)
    if (plot?.representation === 'before_after') {
      lines.push(
        'p <- ggplot(df, aes(x = group, y = value, group = subject)) +',
        '  geom_line(color = "#9CA3AF", linewidth = 0.45, alpha = 0.75) +',
        '  geom_point(aes(color = group), size = 2.0, alpha = 0.9) +',
        '  scale_color_manual(values = palette_hex) +',
        `  labs(title = ${rStr(title)}, x = ${rStr(xLabel)}, y = ${rStr(yLabel)}) +`,
        '  pub_theme + theme(legend.position = "none")',
      );
    } else {
      lines.push(
        'p <- ggplot(df, aes(x = group, y = value, color = group)) +',
        '  geom_jitter(width = 0.16, height = 0, size = 1.8, alpha = 0.85) +',
        '  stat_summary(fun = mean, geom = "crossbar", width = 0.44, linewidth = 0.5, color = "#111114") +',
        '  stat_summary(fun.data = mean_sd_df, geom = "errorbar", width = 0.22, linewidth = 0.45, color = "#111114") +',
        '  scale_color_manual(values = palette_hex) +',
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
    'sessionInfo()',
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
  const plot =
    (options.plotId ? workspace.plots.find((p) => p.id === options.plotId) : undefined) ??
    workspace.plots[0];
  const table =
    (options.tableId ? workspace.tables.find((t) => t.id === options.tableId) : undefined) ??
    (plot ? workspace.tables.find((t) => t.id === plot.sourceId) : undefined) ??
    workspace.tables[0];
  const analysis =
    (options.analysisId ? workspace.analyses.find((a) => a.id === options.analysisId) : undefined) ??
    (plot?.analysisIds[0] ? workspace.analyses.find((a) => a.id === plot.analysisIds[0]) : undefined) ??
    (table ? workspace.analyses.find((a) => a.sourceId === table.id) : undefined) ??
    workspace.analyses[0];

  if (!table) {
    throw new Error('Cannot eject R script: workspace contains no data tables');
  }

  const pal = getPalette(plot?.palette ?? 'okabe_ito');
  const activeExclusions = table.exclusions.filter((e) => e.active);
  const relevantAnalyses = resolveRelevantAnalysesR(workspace, table, plot, analysis);
  const { required, optional } = collectRequiredRPackages(table, analysis);
  const allPkgs = [...required, ...optional];
  const outFile = options.defaultOutputFile ?? 'sigcurve_figure.pdf';

  const header: string[] = [
    '# =============================================================================',
    `# SigCurve Reproducible R Script — ${rComment(workspace.name)}`,
    `# Table: ${rComment(table.name)} (${table.kind})`,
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
    '# =============================================================================',
    ...buildMethodProvenanceHeaderR(workspace, relevantAnalyses),
    '',
    '# --- Inline Reproducible Dataset ---',
  ];

  const dataBlock = buildInlineDataFrameR(table);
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
              excluded.push(isCellExcluded(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r }));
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
        const vals: (number | null)[] = [];
        const excluded: boolean[] = [];
        for (const g of table.groups) {
          for (let ri = 0; ri < g.replicates.length; ri++) {
            const rep = g.replicates[ri];
            for (let r = 0; r < rep.values.length; r++) {
              const v = rep.values[r];
              if (v === null || v === undefined) continue;
              conds.push(g.name);
              reps.push(rep.batchId ?? rep.name);
              vals.push(v);
              excluded.push(isCellExcluded(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r }));
            }
          }
        }
        lines.push(
          'df_raw = pd.DataFrame({',
          `    "condition": ${pyListStr(conds)},`,
          `    "bio_replicate": ${pyListStr(reps)},`,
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
            if (isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r })) continue;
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
        for (const col of table.columns) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const c = col.counts[r];
            if (c === null || c === undefined) continue;
            rows.push(table.rowLabels[r]);
            cols.push(col.name);
            counts.push(c);
          }
        }
        lines.push(
          'df = pd.DataFrame({',
          `    "outcome": ${pyListStr(rows)},`,
          `    "group": ${pyListStr(cols)},`,
          `    "count": ${pyListNum(counts)},`,
          '})',
        );
        break;
      }

      case 'parts_of_whole': {
        lines.push(
          'df = pd.DataFrame({',
          `    "slice": ${pyListStr(table.slices.map((s) => s.label))},`,
          `    "value": ${pyListNum(table.slices.map((s) => s.value))},`,
          '})',
        );
        break;
      }

      case 'multiple_variables': {
        lines.push('df = pd.DataFrame({');
        for (const col of table.columns) {
          const listStr =
            col.kind === 'numeric'
              ? pyListNum(col.values.map((v) => (typeof v === 'number' ? v : null)))
              : pyListStr(col.values.map((v) => (v === null || v === undefined ? '' : String(v))));
          lines.push(`    ${pyStrLocal(col.name)}: ${listStr},`);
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

  // R tidy tibble(...) snippet
  const rawLines = buildInlineDataFrameR(table).map((line) =>
    line.replace(/^df_raw <- data\.frame\(/, 'df_raw <- tibble::tibble(')
      .replace(/^df <- data\.frame\(/, 'df <- tibble::tibble('),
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
