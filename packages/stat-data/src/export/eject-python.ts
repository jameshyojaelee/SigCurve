/**
 * Standalone Reproducible Python Script Ejector
 * (`numpy` + `pandas` + `scipy` + `matplotlib` + optional `statsmodels` / `lifelines`).
 *
 * Compiles any `SigCurveWorkspace` into a clean, executable scientific Python script
 * honoring non-destructive exclusions, exact physical `mm` `figsize=(W/25.4, H/25.4)`,
 * publication Arial/Helvetica typography, `points_mean_sd` defaults, and exact hex palettes.
 */

import {
  isCellExcluded,
  type AnalysisNode,
  type DataTable,
  type PlotSpec,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core/schema';
import { getPalette } from '../catalogs/palettes.js';

export interface EjectPythonOptions {
  tableId?: string;
  analysisId?: string;
  plotId?: string;
  defaultOutputFile?: string;
}

/** Convert Unicode subscripts into Matplotlib mathtext so Arial/Helvetica emit zero missing-glyph warnings. */
function pyLabelStr(s: string): string {
  const mapped = s
    .replaceAll('₁₀', '$_{10}$')
    .replaceAll('₂', '$_2$')
    .replaceAll('₀', '$_0$')
    .replaceAll('₁', '$_1$');
  return JSON.stringify(mapped);
}

function pyComment(s: string): string {
  return s.replace(/[\r\n\u2028\u2029]+/g, ' ');
}

function pyStr(s: string): string {
  return JSON.stringify(s);
}

function pyNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'np.nan';
  return String(v);
}

function uniqueStrings(arr: readonly string[]): string[] {
  return Array.from(new Set(arr));
}

function buildInlineDataPython(table: DataTable): string[] {
  const lines: string[] = [];
  switch (table.kind) {
    case 'xy': {
      const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
      if (isSummary) {
        const isAsymCi =
          table.subcolumnFormat === 'mean_ci_n' &&
          table.series.some((s) => s.subcolumns.length >= 4);
        const records: string[] = [];
        for (const s of table.series) {
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const mean = s.subcolumns[0]?.[r];
            if (x === null || mean === null || mean === undefined) continue;
            const ex = isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
            if (isAsymCi) {
              records.push(
                `    {"x": ${pyNum(x)}, "y": ${pyNum(mean)}, "ci_lower": ${pyNum(s.subcolumns[1]?.[r])}, "ci_upper": ${pyNum(s.subcolumns[2]?.[r])}, "n": ${pyNum(s.subcolumns[3]?.[r])}, "series": ${pyStr(s.name)}, "excluded": ${ex ? 'True' : 'False'}},`,
              );
            } else {
              records.push(
                `    {"x": ${pyNum(x)}, "y": ${pyNum(mean)}, "err": ${pyNum(s.subcolumns[1]?.[r])}, "n": ${pyNum(s.subcolumns[2]?.[r])}, "series": ${pyStr(s.name)}, "excluded": ${ex ? 'True' : 'False'}},`,
              );
            }
          }
        }
        const cols = isAsymCi
          ? '["x", "y", "ci_lower", "ci_upper", "n", "series", "excluded"]'
          : '["x", "y", "err", "n", "series", "excluded"]';
        lines.push(
          `# Pre-summarized XY table (${table.subcolumnFormat})`,
          'df_raw = pd.DataFrame([',
          ...records,
          `], columns=${cols})`,
          ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
          'df = df_raw[~df_raw["excluded"]].copy()',
          `series_order = [${uniqueStrings(table.series.map((s) => s.name)).map(pyStr).join(', ')}]`,
        );
        break;
      }

      const records: string[] = [];
      for (const s of table.series) {
        for (let sc = 0; sc < s.subcolumns.length; sc++) {
          const vals = s.subcolumns[sc];
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const y = vals[r];
            if (x === null || y === null || y === undefined) continue;
            const ex = isCellExcluded(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r });
            records.push(
              `    {"x": ${pyNum(x)}, "y": ${pyNum(y)}, "series": ${pyStr(s.name)}, "replicate": ${sc + 1}, "excluded": ${ex ? 'True' : 'False'}},`,
            );
          }
        }
      }
      lines.push(
        'df_raw = pd.DataFrame([',
        ...records,
        '], columns=["x", "y", "series", "replicate", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `series_order = [${uniqueStrings(table.series.map((s) => s.name)).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'column': {
      const records: string[] = [];
      for (const col of table.columns) {
        for (let r = 0; r < col.values.length; r++) {
          const v = col.values[r];
          if (v === null || v === undefined) continue;
          const ex = isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          records.push(
            `    {"group": ${pyStr(col.name)}, "value": ${pyNum(v)}, "subject": ${r + 1}, "excluded": ${ex ? 'True' : 'False'}},`,
          );
        }
      }
      lines.push(
        'df_raw = pd.DataFrame([',
        ...records,
        '], columns=["group", "value", "subject", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `group_order = [${uniqueStrings(table.columns.map((c) => c.name)).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'grouped': {
      const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
      if (isSummary) {
        const records: string[] = [];
        for (const g of table.groups) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const mean = g.subcolumns[0]?.[r];
            if (mean === null || mean === undefined) continue;
            const ex = isCellExcluded(table, { columnId: g.id, subcolumnIndex: 0, rowIndex: r });
            records.push(
              `    {"row_factor": ${pyStr(table.rowLabels[r])}, "col_factor": ${pyStr(g.name)}, "value": ${pyNum(mean)}, "err": ${pyNum(g.subcolumns[1]?.[r])}, "n": ${pyNum(g.subcolumns[2]?.[r])}, "excluded": ${ex ? 'True' : 'False'}},`,
            );
          }
        }
        lines.push(
          `# Pre-summarized Grouped table (${table.subcolumnFormat})`,
          'df_raw = pd.DataFrame([',
          ...records,
          '], columns=["row_factor", "col_factor", "value", "err", "n", "excluded"])',
          ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
          'df = df_raw[~df_raw["excluded"]].copy()',
          `row_order = [${uniqueStrings(table.rowLabels).map(pyStr).join(', ')}]`,
          `col_order = [${uniqueStrings(table.groups.map((g) => g.name)).map(pyStr).join(', ')}]`,
        );
        break;
      }

      const records: string[] = [];
      for (const g of table.groups) {
        for (let sc = 0; sc < g.subcolumns.length; sc++) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const v = g.subcolumns[sc]?.[r];
            if (v === null || v === undefined) continue;
            const ex = isCellExcluded(table, { columnId: g.id, subcolumnIndex: sc, rowIndex: r });
            records.push(
              `    {"row_factor": ${pyStr(table.rowLabels[r])}, "col_factor": ${pyStr(g.name)}, "subject": ${pyStr(`${g.id}_S${sc + 1}`)}, "value": ${pyNum(v)}, "excluded": ${ex ? 'True' : 'False'}},`,
            );
          }
        }
      }
      lines.push(
        'df_raw = pd.DataFrame([',
        ...records,
        '], columns=["row_factor", "col_factor", "subject", "value", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `row_order = [${uniqueStrings(table.rowLabels).map(pyStr).join(', ')}]`,
        `col_order = [${uniqueStrings(table.groups.map((g) => g.name)).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'nested': {
      const records: string[] = [];
      for (const g of table.groups) {
        for (let ri = 0; ri < g.replicates.length; ri++) {
          const rep = g.replicates[ri];
          for (let r = 0; r < rep.values.length; r++) {
            const v = rep.values[r];
            if (v === null || v === undefined) continue;
            const ex = isCellExcluded(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r });
            records.push(
              `    {"condition": ${pyStr(g.name)}, "bio_replicate": ${pyStr(rep.batchId ?? rep.name)}, "value": ${pyNum(v)}, "excluded": ${ex ? 'True' : 'False'}},`,
            );
          }
        }
      }
      lines.push(
        'df_raw = pd.DataFrame([',
        ...records,
        '], columns=["condition", "bio_replicate", "value", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `condition_order = [${uniqueStrings(table.groups.map((g) => g.name)).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'survival': {
      const records: string[] = [];
      for (const arm of table.arms) {
        const len = Math.min(arm.times.length, arm.status.length);
        for (let r = 0; r < len; r++) {
          if (arm.times[r] === null || arm.status[r] === null) continue;
          if (isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r })) continue;
          records.push(
            `    {"arm": ${pyStr(arm.name)}, "time": ${pyNum(arm.times[r])}, "status": ${pyNum(arm.status[r])}},`,
          );
        }
      }
      lines.push(
        'df = pd.DataFrame([',
        ...records,
        '], columns=["arm", "time", "status"])',
        `arm_order = [${uniqueStrings(table.arms.map((a) => a.name)).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'contingency': {
      const records: string[] = [];
      for (const col of table.columns) {
        for (let r = 0; r < table.rowLabels.length; r++) {
          const c = col.counts[r];
          if (c === null || c === undefined) continue;
          records.push(
            `    {"outcome": ${pyStr(table.rowLabels[r])}, "group": ${pyStr(col.name)}, "count": ${pyNum(c)}},`,
          );
        }
      }
      lines.push(
        'df = pd.DataFrame([',
        ...records,
        '], columns=["outcome", "group", "count"])',
        `outcome_order = [${uniqueStrings(table.rowLabels).map(pyStr).join(', ')}]`,
        `group_order = [${uniqueStrings(table.columns.map((c) => c.name)).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'parts_of_whole': {
      const records = table.slices.map(
        (s) => `    {"slice": ${pyStr(s.label)}, "value": ${pyNum(s.value)}},`,
      );
      lines.push('df = pd.DataFrame([', ...records, '], columns=["slice", "value"])');
      break;
    }

    case 'multiple_variables': {
      const nRows = table.columns.reduce((m, c) => Math.max(m, c.values.length), 0);
      const records: string[] = [];
      for (let r = 0; r < nRows; r++) {
        const fields = table.columns.map((col) => {
          const v = col.values[r];
          const formatted =
            v === null || v === undefined
              ? 'None'
              : typeof v === 'number'
                ? pyNum(v)
                : pyStr(String(v));
          return `${pyStr(col.name)}: ${formatted}`;
        });
        records.push(`    {${fields.join(', ')}},`);
      }
      const cols = `[${table.columns.map((c) => pyStr(c.name)).join(', ')}]`;
      lines.push('df = pd.DataFrame([', ...records, `], columns=${cols})`);
      break;
    }

    default:
      lines.push('df = pd.DataFrame()');
      break;
  }
  return lines;
}

function buildAnalysisAndPlotPython(
  table: DataTable,
  analysis: AnalysisNode | undefined,
  plot: PlotSpec | undefined,
  paletteHex: readonly string[],
  defaultOutFile: string,
): string[] {
  const widthMm = plot?.widthMm ?? 89;
  const heightMm = plot?.heightMm ?? 65;
  const title = plot?.title ?? table.name;
  const xLabel =
    plot?.xAxis?.title ||
    (table.kind === 'xy' ? (table.xTitle ?? 'X') : table.kind === 'survival' ? (table.timeTitle ?? 'Time') : '');
  const yLabel =
    plot?.yAxis?.title ||
    ('yTitle' in table && table.yTitle ? table.yTitle : table.kind === 'survival' ? 'Survival (%)' : 'Value');

  const lines: string[] = [
    '',
    `PALETTE = [${paletteHex.map(pyStr).join(', ')}]`,
    `WIDTH_MM = ${widthMm}`,
    `HEIGHT_MM = ${heightMm}`,
    '',
    'plt.rcParams.update({',
    '    "font.family": "sans-serif",',
    '    "font.sans-serif": ["Arial", "Helvetica", "DejaVu Sans"],',
    '    "font.size": 7,',
    '    "axes.titlesize": 9,',
    '    "axes.labelsize": 8,',
    '    "xtick.labelsize": 7,',
    '    "ytick.labelsize": 7,',
    '    "legend.fontsize": 7,',
    '    "axes.linewidth": 0.625,',
    '    "axes.spines.top": False,',
    '    "axes.spines.right": False,',
    '})',
    '',
    'fig, ax = plt.subplots(figsize=(WIDTH_MM / 25.4, HEIGHT_MM / 25.4), dpi=300)',
  ];

  const spec = analysis?.spec;

  if (table.kind === 'xy') {
    const eqId = spec?.kind === 'nonlinear_regression' ? spec.equationId : 'log_inhibitor_4pl';
    const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
    const isAsymCi =
      table.subcolumnFormat === 'mean_ci_n' &&
      table.series.some((s) => s.subcolumns.length >= 4);
    const plotPointLines = isSummary
      ? isAsymCi
        ? [
            '    yerr_low = np.clip(sub["y"] - sub["ci_lower"].fillna(sub["y"]), 0, None)',
            '    yerr_high = np.clip(sub["ci_upper"].fillna(sub["y"]) - sub["y"], 0, None)',
            '    ax.errorbar(sub["x"], sub["y"], yerr=[yerr_low, yerr_high],',
            '                fmt="o", color=color, markersize=3.5, elinewidth=0.75, capsize=2.5, label=name)',
          ]
        : [
            '    ax.errorbar(sub["x"], sub["y"], yerr=sub["err"].fillna(0),',
            '                fmt="o", color=color, markersize=3.5, elinewidth=0.75, capsize=2.5, label=name)',
          ]
      : [
          '    summary = sub.groupby("x")["y"].agg(["mean", "std"]).reset_index()',
          '    ax.errorbar(summary["x"], summary["mean"], yerr=summary["std"].fillna(0),',
          '                fmt="o", color=color, markersize=3.5, elinewidth=0.75, capsize=2.5, label=name)',
        ];

    if (eqId === 'michaelis_menten' || eqId === 'one_site_specific') {
      const p1 = eqId === 'michaelis_menten' ? 'Vmax' : 'Bmax';
      const p2 = eqId === 'michaelis_menten' ? 'Km' : 'Kd';
      lines.push(
        '',
        `def model_hyperbola(x, ${p1.toLowerCase()}, ${p2.toLowerCase()}):`,
        `    return (${p1.toLowerCase()} * x) / (${p2.toLowerCase()} + x)`,
        '',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        '    if len(sub) >= 2:',
        '        x_fit = np.linspace(sub["x"].min(), sub["x"].max(), 200)',
        '        pos_x = sub["x"][sub["x"] > 0]',
        '        p0 = [sub["y"].max() * 1.1, float(np.median(pos_x)) if len(pos_x) > 0 else 1.0]',
        '        popt, _ = optimize.curve_fit(model_hyperbola, sub["x"].to_numpy(), sub["y"].to_numpy(), p0=p0, bounds=(0, np.inf), maxfev=10000)',
        `        print(f"{name}: ${p1}={popt[0]:.3f}, ${p2}={popt[1]:.4f}")`,
        '        ax.plot(x_fit, model_hyperbola(x_fit, *popt), color=color, linewidth=1.5)',
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else if (eqId === 'one_phase_decay') {
      lines.push(
        '',
        'def model_decay(x, y0, plateau, k):',
        '    return (y0 - plateau) * np.exp(-k * x) + plateau',
        '',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        '    if len(sub) >= 3:',
        '        x_fit = np.linspace(sub["x"].min(), sub["x"].max(), 200)',
        '        p0 = [sub["y"].max(), sub["y"].min(), np.log(2) / max(1e-6, float(np.median(sub["x"])))]',
        '        popt, _ = optimize.curve_fit(model_decay, sub["x"].to_numpy(), sub["y"].to_numpy(), p0=p0, maxfev=10000)',
        '        print(f"{name}: Y0={popt[0]:.2f}, Plateau={popt[1]:.2f}, K={popt[2]:.4f}, HalfLife={np.log(2) / popt[2]:.3f}")',
        '        ax.plot(x_fit, model_decay(x_fit, *popt), color=color, linewidth=1.5)',
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else {
      const is5pl = eqId === 'asymmetric_5pl';
      if (is5pl) {
        lines.push(
          '',
          'def model_5pl(x, bottom, top, log_ic50, hill, asym):',
          '    return bottom + (top - bottom) / np.power(1.0 + np.power(10.0, (log_ic50 - x) * hill), asym)',
        );
      } else {
        lines.push(
          '',
          'def model_4pl(x, bottom, top, log_ic50, hill):',
          '    return bottom + (top - bottom) / (1.0 + np.power(10.0, (log_ic50 - x) * hill))',
        );
      }
      lines.push(
        '',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        `    if len(sub) >= ${is5pl ? 5 : 4}:`,
        '        x_fit = np.linspace(sub["x"].min(), sub["x"].max(), 200)',
        is5pl
          ? '        p0 = [sub["y"].min(), sub["y"].max(), np.median(sub["x"]), 1.0 if sub["y"].iloc[-1] >= sub["y"].iloc[0] else -1.0, 1.0]'
          : '        p0 = [sub["y"].min(), sub["y"].max(), np.median(sub["x"]), 1.0 if sub["y"].iloc[-1] >= sub["y"].iloc[0] else -1.0]',
        is5pl
          ? '        popt, _ = optimize.curve_fit(model_5pl, sub["x"].to_numpy(), sub["y"].to_numpy(), p0=p0, maxfev=10000)'
          : '        popt, _ = optimize.curve_fit(model_4pl, sub["x"].to_numpy(), sub["y"].to_numpy(), p0=p0, maxfev=10000)',
        '        print(f"{name}: Bottom={popt[0]:.2f}, Top={popt[1]:.2f}, LogIC50={popt[2]:.4f}, IC50={10**popt[2]:.3e}, Hill={popt[3]:.3f}")',
        is5pl
          ? '        ax.plot(x_fit, model_5pl(x_fit, *popt), color=color, linewidth=1.5)'
          : '        ax.plot(x_fit, model_4pl(x_fit, *popt), color=color, linewidth=1.5)',
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    }
  } else if (table.kind === 'contingency') {
    lines.push(
      '',
      'ct = df.pivot(index="outcome", columns="group", values="count").reindex(index=outcome_order, columns=group_order).fillna(0)',
      'print(ct)',
      'if ct.shape == (2, 2):',
      '    odds_ratio, p_val = stats.fisher_exact(ct.to_numpy())',
      '    print(f"Fisher exact test: OR = {odds_ratio:.4f}, p = {p_val:.4g}")',
      'else:',
      '    chi2, p_val, dof, _ = stats.chi2_contingency(ct.to_numpy())',
      '    print(f"Chi-square test: chi2 = {chi2:.4f}, df = {dof}, p = {p_val:.4g}")',
      '',
      'bottom = np.zeros(len(group_order))',
      'for oi, outcome_name in enumerate(outcome_order):',
      '    vals = ct.loc[outcome_name].to_numpy(dtype=float)',
      '    ax.bar(range(len(group_order)), vals, bottom=bottom, color=PALETTE[oi % len(PALETTE)], width=0.55, label=outcome_name)',
      '    bottom += vals',
      'ax.set_xticks(range(len(group_order)))',
      'ax.set_xticklabels(group_order)',
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      'ax.set_ylabel("Count")',
      'ax.legend(frameon=False)',
    );
  } else if (table.kind === 'survival') {
    lines.push(
      '',
      'from lifelines import KaplanMeierFitter',
      'from lifelines.statistics import multivariate_logrank_test',
      '',
      'for idx, arm_name in enumerate(arm_order):',
      '    sub = df[df["arm"] == arm_name]',
      '    if len(sub) == 0:',
      '        continue',
      '    color = PALETTE[idx % len(PALETTE)]',
      '    kmf = KaplanMeierFitter()',
      '    kmf.fit(sub["time"], event_observed=sub["status"], label=arm_name)',
      '    sf = kmf.survival_function_[arm_name] * 100.0',
      '    ci = kmf.confidence_interval_ * 100.0',
      '    ax.step(sf.index, sf.values, where="post", color=color, linewidth=1.5, label=arm_name)',
      '    ax.fill_between(ci.index, ci.iloc[:, 0], ci.iloc[:, 1], step="post", color=color, alpha=0.15)',
      '    print(f"{arm_name}: median survival = {kmf.median_survival_time_}")',
      '',
      'if df["arm"].dropna().nunique() >= 2:',
      '    lr = multivariate_logrank_test(df["time"], df["arm"], df["status"])',
      '    print(f"Log-rank test: chi2 = {lr.test_statistic:.4f}, p = {lr.p_value:.4g}")',
      'ax.set_ylim(0, 102)',
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_xlabel(${pyLabelStr(xLabel || 'Time')})`,
      'ax.set_ylabel("Survival (%)")',
      'if len(df) > 0:',
      '    ax.legend(frameon=False)',
    );
  } else if (table.kind === 'nested') {
    lines.push(
      '',
      'bio_means = df.groupby(["condition", "bio_replicate"], as_index=False)["value"].mean()',
      'bio_groups = [bio_means[bio_means["condition"] == c]["value"].to_numpy() for c in condition_order]',
      'bio_groups_valid = [g for g in bio_groups if len(g) > 0]',
      'if len(bio_groups_valid) >= 2:',
      '    f_stat, p_val = stats.f_oneway(*bio_groups_valid)',
      '    print(f"Biological-replicate 1-way ANOVA: F = {f_stat:.4f}, p = {p_val:.4g}")',
      '',
      'replicates = list(dict.fromkeys(df["bio_replicate"]))',
      'rng = np.random.default_rng(42)',
      'for ci, cond in enumerate(condition_order):',
      '    sub = df[df["condition"] == cond]',
      '    for ri, rep in enumerate(replicates):',
      '        rsub = sub[sub["bio_replicate"] == rep]["value"].to_numpy()',
      '        color = PALETTE[ri % len(PALETTE)]',
      '        jitter = rng.uniform(-0.18, 0.18, size=len(rsub))',
      '        ax.scatter(ci + jitter, rsub, color=color, alpha=0.30, s=12, edgecolors="none")',
      '        if len(rsub) > 0:',
      '            ax.scatter(ci, np.mean(rsub), color=color, s=36, edgecolors="white", linewidths=0.75, zorder=5, label=rep if ci == 0 else None)',
      '    bm = bio_means[bio_means["condition"] == cond]["value"].to_numpy()',
      '    if len(bm) > 0:',
      '        ax.hlines(np.mean(bm), ci - 0.22, ci + 0.22, color="#111114", linewidth=1.2, zorder=6)',
      '    if len(bm) > 1:',
      '        ax.errorbar(ci, np.mean(bm), yerr=np.std(bm, ddof=1), color="#111114", elinewidth=0.9, capsize=3, zorder=6)',
      '',
      'ax.set_xticks(range(len(condition_order)))',
      'ax.set_xticklabels(condition_order)',
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_ylabel(${pyLabelStr(yLabel)})`,
      'ax.legend(frameon=False)',
    );
  } else if (table.kind === 'grouped') {
    const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
    lines.push(
      '',
      'n_cols = len(col_order)',
      'rng = np.random.default_rng(42)',
      'for ci, c_name in enumerate(col_order):',
      '    color = PALETTE[ci % len(PALETTE)]',
      '    offset = (ci - (n_cols - 1) / 2.0) * (0.65 / max(1, n_cols))',
      '    for ri, r_name in enumerate(row_order):',
      '        sub = df[(df["row_factor"] == r_name) & (df["col_factor"] == c_name)]',
      '        if len(sub) == 0:',
      '            continue',
      '        x_pos = ri + offset',
      ...(isSummary
        ? [
            '        ax.errorbar(x_pos, sub["value"].iloc[0], yerr=float(sub["err"].fillna(0).iloc[0]),',
            '                    fmt="o", color=color, markersize=4.5, elinewidth=0.85, capsize=2.5, label=c_name if ri == 0 else None)',
          ]
        : [
            '        vals = sub["value"].to_numpy()',
            '        jitter = rng.uniform(-0.06, 0.06, size=len(vals))',
            '        ax.scatter(x_pos + jitter, vals, color=color, alpha=0.85, s=14, edgecolors="white", linewidths=0.3, label=c_name if ri == 0 else None)',
            '        ax.hlines(np.mean(vals), x_pos - 0.1, x_pos + 0.1, color="#111114", linewidth=1.0)',
            '        if len(vals) > 1:',
            '            ax.errorbar(x_pos, np.mean(vals), yerr=np.std(vals, ddof=1), color="#111114", elinewidth=0.75, capsize=2)',
          ]),
      '',
      'ax.set_xticks(range(len(row_order)))',
      'ax.set_xticklabels(row_order)',
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_xlabel(${pyLabelStr(xLabel || table.rowFactorName || '')})`,
      `ax.set_ylabel(${pyLabelStr(yLabel)})`,
      'if len(df) > 0:',
      '    ax.legend(frameon=False)',
    );
  } else if (table.kind === 'parts_of_whole') {
    const valLabel = table.valueTitle || yLabel || 'Value';
    lines.push(
      '',
      'colors = [PALETTE[i % len(PALETTE)] for i in range(len(df))]',
      'ax.bar(range(len(df)), df["value"].fillna(0).to_numpy(dtype=float), color=colors, width=0.6)',
      'ax.set_xticks(range(len(df)))',
      'ax.set_xticklabels(df["slice"].astype(str).tolist())',
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_ylabel(${pyLabelStr(valLabel)})`,
    );
  } else if (table.kind === 'multiple_variables') {
    lines.push(
      '',
      'num_cols = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c])]',
      'if len(num_cols) >= 2 and len(df) > 0:',
      '    ax.scatter(df[num_cols[0]], df[num_cols[1]], color=PALETTE[0], s=18, alpha=0.85)',
      '    ax.set_xlabel(str(num_cols[0]))',
      '    ax.set_ylabel(str(num_cols[1]))',
      'elif len(num_cols) == 1 and len(df) > 0:',
      '    ax.scatter(range(len(df)), df[num_cols[0]], color=PALETTE[0], s=18, alpha=0.85)',
      '    ax.set_xlabel("Observation")',
      '    ax.set_ylabel(str(num_cols[0]))',
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
    );
  } else {
    // Column default (`points_mean_sd` — individual points overlaid on Mean ± SD) or `before_after`
    const isPairedRatio = spec?.kind === 'two_sample_test' && spec.method === 'ratio_paired_t';
    const isPaired = spec?.kind === 'two_sample_test' && spec.method === 'paired_t';
    const isBeforeAfter = plot?.representation === 'before_after';
    lines.push(
      '',
      'groups_data = [df[df["group"] == g]["value"].to_numpy() for g in group_order]',
      ...(isPairedRatio
        ? [
            'if len(groups_data) >= 2 and len(groups_data[0]) == len(groups_data[1]):',
            '    log_diff = np.log(groups_data[1]) - np.log(groups_data[0])',
            '    t_stat, p_val = stats.ttest_1samp(log_diff, 0.0)',
            '    print(f"Ratio paired t-test: geom. mean ratio = {np.exp(np.mean(log_diff)):.4f}, t = {t_stat:.4f}, p = {p_val:.4g}")',
          ]
        : isPaired
          ? [
              'if len(groups_data) >= 2 and len(groups_data[0]) == len(groups_data[1]):',
              '    t_stat, p_val = stats.ttest_rel(groups_data[1], groups_data[0])',
              '    print(f"Paired t-test: t = {t_stat:.4f}, p = {p_val:.4g}")',
            ]
          : [
              'valid_groups = [g for g in groups_data if len(g) >= 2]',
              'if len(valid_groups) == 2:',
              '    t_stat, p_val = stats.ttest_ind(valid_groups[0], valid_groups[1], equal_var=False)',
              '    print(f"Welch t-test: t = {t_stat:.4f}, p = {p_val:.4g}")',
              'elif len(valid_groups) >= 3:',
              '    f_stat, p_val = stats.f_oneway(*valid_groups)',
              '    print(f"1-Way ANOVA: F = {f_stat:.4f}, p = {p_val:.4g}")',
            ]),
      '',
      ...(isBeforeAfter
        ? [
            'if len(groups_data) >= 2:',
            '    n_pairs = min(len(groups_data[0]), len(groups_data[1]))',
            '    for i in range(n_pairs):',
            '        ax.plot([0, 1], [groups_data[0][i], groups_data[1][i]], color="#9CA3AF", linewidth=0.8, alpha=0.75, zorder=2)',
            'for gi, g_name in enumerate(group_order):',
            '    vals = groups_data[gi]',
            '    color = PALETTE[gi % len(PALETTE)]',
            '    ax.scatter(np.full(len(vals), gi), vals, color=color, alpha=0.9, s=22, edgecolors="white", linewidths=0.4, zorder=4)',
          ]
        : [
            'rng = np.random.default_rng(42)',
            'for gi, g_name in enumerate(group_order):',
            '    vals = groups_data[gi]',
            '    color = PALETTE[gi % len(PALETTE)]',
            '    jitter = rng.uniform(-0.16, 0.16, size=len(vals))',
            '    ax.scatter(gi + jitter, vals, color=color, alpha=0.85, s=16, edgecolors="white", linewidths=0.3)',
            '    if len(vals) > 0:',
            '        ax.hlines(np.mean(vals), gi - 0.22, gi + 0.22, color="#111114", linewidth=1.0)',
            '    if len(vals) > 1:',
            '        ax.errorbar(gi, np.mean(vals), yerr=np.std(vals, ddof=1), color="#111114", elinewidth=0.75, capsize=3)',
          ]),
      '',
      'ax.set_xticks(range(len(group_order)))',
      'ax.set_xticklabels(group_order)',
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_xlabel(${pyLabelStr(xLabel)})`,
      `ax.set_ylabel(${pyLabelStr(yLabel)})`,
    );
  }

  lines.push(
    '',
    'fig.tight_layout()',
    `out_path = sys.argv[1] if len(sys.argv) >= 2 else ${pyStr(defaultOutFile)}`,
    'fig.savefig(out_path)',
    'print(f"Saved figure to {out_path} ({WIDTH_MM} x {HEIGHT_MM} mm)")',
    'print(f"Versions: Python {sys.version.split()[0]}, numpy {np.__version__}, pandas {pd.__version__}, scipy {scipy.__version__}, matplotlib {matplotlib.__version__}")',
  );
  return lines;
}

/**
 * Compile a `SigCurveWorkspace` into a standalone reproducible Python script.
 */
export function ejectToPythonScript(
  workspace: SigCurveWorkspace,
  options: EjectPythonOptions = {},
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
    throw new Error('Cannot eject Python script: workspace contains no data tables');
  }

  const pal = getPalette(plot?.palette ?? 'okabe_ito');
  const activeExclusions = table.exclusions.filter((e) => e.active);
  const pipPackages =
    table.kind === 'survival'
      ? ['numpy', 'pandas', 'scipy', 'matplotlib', 'lifelines']
      : ['numpy', 'pandas', 'scipy', 'matplotlib'];

  const header: string[] = [
    '#!/usr/bin/env python3',
    '# =============================================================================',
    `# SigCurve Reproducible Python Script — ${pyComment(workspace.name)}`,
    `# Table: ${pyComment(table.name)} (${table.kind})`,
    ...(analysis ? [`# Analysis: ${pyComment(analysis.name)} (${analysis.spec.kind})`] : []),
    `# Palette: ${pyComment(pal.name)} | Physical Size: ${plot?.widthMm ?? 89} x ${plot?.heightMm ?? 65} mm`,
    `# pip install ${pipPackages.join(' ')}`,
    `# Run: python3 analysis.py [${pyComment(options.defaultOutputFile ?? 'sigcurve_figure.svg')}]`,
    ...(activeExclusions.length > 0
      ? [`# Non-destructive exclusions (${activeExclusions.length}) documented and filtered cleanly.`]
      : ['# Active exclusions: none']),
    '# =============================================================================',
    '',
    'import sys',
    'import numpy as np',
    'import pandas as pd',
    'import scipy',
    'from scipy import optimize, stats',
    'import matplotlib',
    'matplotlib.use("Agg")',
    'import matplotlib.pyplot as plt',
    '',
  ];

  const dataBlock = buildInlineDataPython(table);
  const analysisPlotBlock = buildAnalysisAndPlotPython(
    table,
    analysis,
    plot,
    pal.colors,
    options.defaultOutputFile ?? 'sigcurve_figure.svg',
  );

  return [...header, ...dataBlock, ...analysisPlotBlock, ''].join('\n');
}
