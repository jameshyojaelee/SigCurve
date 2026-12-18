/**
 * Standalone Reproducible R Script Ejector (`ggplot2` + `ggprism` + `drc` / `emmeans` / `survival` / `pROC`).
 *
 * Compiles any `SigCurveWorkspace` (table, non-destructive exclusions, analysis spec, and plot spec)
 * into a clean, self-contained, manuscript-ready R script with exact physical `mm` `ggsave()` dimensions.
 * Gracefully degrades optional packages (`ggprism`, `drc`) with idiomatic `ggplot2`/`nls` fallbacks
 * so scripts execute cleanly in both full Prism-R environments and minimal R installations.
 */

import {
  isCellExcluded,
  type AnalysisNode,
  type ColumnTable,
  type DataTable,
  type GroupedTable,
  type NestedTable,
  type PlotSpec,
  type SigCurveWorkspace,
  type SurvivalTable,
  type XYTable,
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

function rComment(s: string): string {
  return s.replace(/[\r\n\u2028\u2029]+/g, ' ');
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
            excluded.push(isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r }));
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
            excluded.push(isCellExcluded(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r }));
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
          if (isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r })) continue;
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
    } else if (spec?.kind !== 'two_sample_test') {
      optional.push('emmeans');
    }
  }
  return { required, optional };
}

function buildAnalysisBlockR(table: DataTable, analysis?: AnalysisNode): string[] {
  const lines: string[] = ['', '# --- Statistical Analysis ---'];
  const spec = analysis?.spec;

  if (table.kind === 'xy' && (!spec || spec.kind === 'nonlinear_regression')) {
    const eqId = spec?.kind === 'nonlinear_regression' ? spec.equationId : 'log_inhibitor_4pl';
    if (eqId === 'michaelis_menten' || eqId === 'one_site_specific') {
      const p1 = eqId === 'michaelis_menten' ? 'Vmax' : 'Bmax';
      const p2 = eqId === 'michaelis_menten' ? 'Km' : 'Kd';
      lines.push(
        `# Nonlinear regression (${eqId}: Y = ${p1} * X / (${p2} + X))`,
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s, ]',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        '  fit_s <- tryCatch(',
        `    nls(y ~ ${p1} * x / (${p2} + x), data = sub,`,
        `        start = list(${p1} = max(sub$y) * 1.1, ${p2} = median(sub$x[sub$x > 0]))),`,
        '    error = function(e) NULL',
        '  )',
        '  if (!is.null(fit_s)) {',
        `    cat(sprintf("Series %s fit: ${p1} = %.3f, ${p2} = %.4f\\n", s, coef(fit_s)[${rStr(p1)}], coef(fit_s)[${rStr(p2)}]))`,
        '    data.frame(x = x_seq, y_fit = predict(fit_s, newdata = data.frame(x = x_seq)), series = factor(s, levels = levels(df$series)))',
        '  } else {',
        '    data.frame(x = x_seq, y_fit = approx(sub$x, sub$y, xout = x_seq, rule = 2)$y, series = factor(s, levels = levels(df$series)))',
        '  }',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
      );
      return lines;
    }

    if (eqId === 'one_phase_decay') {
      lines.push(
        '# Nonlinear regression (one_phase_decay: Y = (Y0 - Plateau) * exp(-K * X) + Plateau)',
        'pred_list <- lapply(levels(df$series), function(s) {',
        '  sub <- df[df$series == s, ]',
        '  x_seq <- seq(min(sub$x), max(sub$x), length.out = 160)',
        '  fit_s <- tryCatch(',
        '    nls(y ~ (Y0 - Plateau) * exp(-K * x) + Plateau, data = sub,',
        '        start = list(Y0 = max(sub$y), Plateau = min(sub$y), K = log(2) / max(1e-6, median(sub$x)))),',
        '    error = function(e) NULL',
        '  )',
        '  if (!is.null(fit_s)) {',
        '    k_val <- coef(fit_s)["K"]',
        '    cat(sprintf("Series %s fit: Y0 = %.2f, Plateau = %.2f, K = %.4f, t1/2 = %.3f\\n", s, coef(fit_s)["Y0"], coef(fit_s)["Plateau"], k_val, log(2) / k_val))',
        '    data.frame(x = x_seq, y_fit = predict(fit_s, newdata = data.frame(x = x_seq)), series = factor(s, levels = levels(df$series)))',
        '  } else {',
        '    data.frame(x = x_seq, y_fit = approx(sub$x, sub$y, xout = x_seq, rule = 2)$y, series = factor(s, levels = levels(df$series)))',
        '  }',
        '})',
        'pred_grid <- do.call(rbind, pred_list)',
      );
      return lines;
    }

    const is5pl = eqId === 'asymmetric_5pl';
    lines.push(
      `# Nonlinear regression (${eqId})`,
      'if (requireNamespace("drc", quietly = TRUE)) {',
      `  fit <- drc::drm(y ~ 10^x, curveid = series, data = df, fct = ${is5pl ? 'drc::LL.5()' : 'drc::LL.4()'})`,
      '  print(summary(fit))',
      '  pred_grid <- expand.grid(x = seq(min(df$x), max(df$x), length.out = 120), series = levels(df$series))',
      '  pred_grid$y_fit <- predict(fit, newdata = data.frame(x = 10^pred_grid$x, series = pred_grid$series))',
      '} else {',
      '  # Zero-extra-dependency 4PL nls() fallback per series',
      '  pred_list <- lapply(levels(df$series), function(s) {',
      '    sub <- df[df$series == s, ]',
      '    x_seq <- seq(min(sub$x), max(sub$x), length.out = 120)',
      '    fit_s <- tryCatch(',
      '      nls(y ~ bottom + (top - bottom) / (1 + 10^((log_ic50 - x) * hill)),',
      '          data = sub,',
      '          start = list(bottom = min(sub$y), top = max(sub$y), log_ic50 = median(sub$x), hill = -1.0)),',
      '      error = function(e) NULL',
      '    )',
      '    if (!is.null(fit_s)) {',
      '      cat(sprintf("Series %s fit: LogIC50 = %.4f (IC50 = %.3e)\\n", s, coef(fit_s)["log_ic50"], 10^coef(fit_s)["log_ic50"]))',
      '      data.frame(x = x_seq, y_fit = predict(fit_s, newdata = data.frame(x = x_seq)), series = factor(s, levels = levels(df$series)))',
      '    } else {',
      '      data.frame(x = x_seq, y_fit = approx(sub$x, sub$y, xout = x_seq, rule = 2)$y, series = factor(s, levels = levels(df$series)))',
      '    }',
      '  })',
      '  pred_grid <- do.call(rbind, pred_list)',
      '}',
    );
    return lines;
  }

  if (table.kind === 'contingency') {
    lines.push(
      'print(ct_mat)',
      'fish <- fisher.test(ct_mat)',
      'print(fish)',
    );
    return lines;
  }

  if (table.kind === 'survival') {
    lines.push(
      'library(survival)',
      'if (nrow(df) > 0) {',
      '  km_fit <- survfit(Surv(time, status) ~ arm, data = df, conf.type = "log-log")',
      '  print(km_fit)',
      '  if (nlevels(droplevels(df$arm)) >= 2) {',
      '    lr_test <- survdiff(Surv(time, status) ~ arm, data = df)',
      '    lr_p <- pchisq(lr_test$chisq, df = length(lr_test$n) - 1, lower.tail = FALSE)',
      '    cat(sprintf("Log-rank (Mantel-Cox) chi2 = %.4f, p = %.4g\\n", lr_test$chisq, lr_p))',
      '  } else {',
      '    cat("Single survival arm present; log-rank comparison skipped.\\n")',
      '  }',
      '}',
    );
    return lines;
  }

  if (table.kind === 'nested') {
    lines.push(
      'bio_means <- aggregate(value ~ condition + bio_replicate, data = df, FUN = mean)',
      'if (requireNamespace("nlme", quietly = TRUE)) {',
      '  nested_fit <- nlme::lme(value ~ condition, random = ~ 1 | bio_replicate, data = df, method = "REML")',
      '  print(anova(nested_fit))',
      '} else {',
      '  print(summary(aov(value ~ condition, data = bio_means)))',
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
      lines.push(
        'if (nrow(df) > 0 && requireNamespace("nlme", quietly = TRUE)) {',
        '  reml_fit <- nlme::lme(value ~ row_factor * col_factor, random = ~ 1 | subject, data = df, method = "REML", na.action = na.omit)',
        '  print(anova(reml_fit))',
        '  if (requireNamespace("emmeans", quietly = TRUE)) {',
        '    print(emmeans::emmeans(reml_fit, pairwise ~ col_factor | row_factor, adjust = "sidak"))',
        '  }',
        '}',
      );
    } else {
      lines.push(
        'if (nrow(df) > 0 && nlevels(droplevels(df$row_factor)) >= 2 && nlevels(droplevels(df$col_factor)) >= 2) {',
        '  options(contrasts = c("contr.sum", "contr.poly"))',
        '  fit_lm <- lm(value ~ row_factor * col_factor, data = df)',
        '  if (requireNamespace("car", quietly = TRUE)) {',
        '    print(car::Anova(fit_lm, type = 3))',
        '  } else {',
        '    print(summary(aov(fit_lm)))',
        '  }',
        '}',
      );
    }
    return lines;
  }

  if (table.kind === 'column') {
    if (spec?.kind === 'roc') {
      lines.push(
        'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2 && requireNamespace("pROC", quietly = TRUE)) {',
        '  lvls <- levels(droplevels(df$group))',
        '  roc_obj <- pROC::roc(response = df$group, predictor = df$value, levels = lvls[1:2], direction = "<", quiet = TRUE)',
        '  cat(sprintf("ROC AUC = %.4f (95%% CI: %.4f - %.4f)\\n", as.numeric(pROC::auc(roc_obj)), pROC::ci.auc(roc_obj)[1], pROC::ci.auc(roc_obj)[3]))',
        '}',
      );
    } else if (spec?.kind === 'two_sample_test') {
      if (spec.method === 'ratio_paired_t') {
        lines.push(
          'lvls <- levels(droplevels(df$group))',
          'if (length(lvls) >= 2) {',
          '  g1 <- df[df$group == lvls[1], ]',
          '  g2 <- df[df$group == lvls[2], ]',
          '  paired <- merge(g1, g2, by = "subject", suffixes = c("_a", "_b"))',
          '  res_t <- t.test(log(paired$value_b), log(paired$value_a), paired = TRUE)',
          '  cat(sprintf("Ratio paired t-test: geom. mean ratio = %.4f, t = %.4f, p = %.4g\\n", exp(unname(res_t$estimate)), unname(res_t$statistic), res_t$p.value))',
          '}',
        );
      } else if (spec.method === 'paired_t') {
        lines.push(
          'lvls <- levels(droplevels(df$group))',
          'if (length(lvls) >= 2) {',
          '  g1 <- df[df$group == lvls[1], ]',
          '  g2 <- df[df$group == lvls[2], ]',
          '  paired <- merge(g1, g2, by = "subject", suffixes = c("_a", "_b"))',
          '  res_t <- t.test(paired$value_b, paired$value_a, paired = TRUE)',
          '  print(res_t)',
          '}',
        );
      } else {
        lines.push(
          'lvls <- levels(droplevels(df$group))',
          'if (length(lvls) >= 2) {',
          '  res_t <- t.test(value ~ group, data = df[df$group %in% lvls[1:2], ], var.equal = FALSE)',
          '  print(res_t)',
          '}',
        );
      }
    } else {
      lines.push(
        'if (nrow(df) > 0 && nlevels(droplevels(df$group)) >= 2) {',
        '  fit_aov <- aov(value ~ group, data = df)',
        '  print(summary(fit_aov))',
        '  print(TukeyHSD(fit_aov))',
        '  if (requireNamespace("emmeans", quietly = TRUE)) {',
        '    print(emmeans::emmeans(fit_aov, pairwise ~ group, adjust = "tukey"))',
        '  }',
        '}',
      );
    }
    return lines;
  }

  return lines;
}

function buildPlotBlockR(
  table: DataTable,
  plot: PlotSpec | undefined,
  paletteHex: readonly string[],
  defaultOutFile: string,
): string[] {
  const widthMm = plot?.widthMm ?? 89;
  const heightMm = plot?.heightMm ?? 65;
  const title = rSafeLabel(plot?.title ?? table.name);
  const xLabel = rSafeLabel(plot?.xAxis?.title || (table.kind === 'xy' ? (table.xTitle ?? 'X') : table.kind === 'survival' ? (table.timeTitle ?? 'Time') : ''));
  const yLabel = rSafeLabel(plot?.yAxis?.title || ('yTitle' in table && table.yTitle ? table.yTitle : table.kind === 'survival' ? 'Survival Probability' : 'Value'));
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
    'cat(sprintf("Saved figure to %s (%.1f x %.1f mm)\\n", out_file, ' + widthMm + ', ' + heightMm + '))',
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
    workspace.analyses[0];

  if (!table) {
    throw new Error('Cannot eject R script: workspace contains no data tables');
  }

  const pal = getPalette(plot?.palette ?? 'okabe_ito');
  const activeExclusions = table.exclusions.filter((e) => e.active);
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
    '',
    '# --- Inline Reproducible Dataset ---',
  ];

  const dataBlock = buildInlineDataFrameR(table);
  const analysisBlock = buildAnalysisBlockR(table, analysis);
  const plotBlock = buildPlotBlockR(table, plot, pal.colors, outFile);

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
