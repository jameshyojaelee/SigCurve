/**
 * Reviewer #2 Pre-Submission Study Integrity Audit Engine (`auditStudyIntegrity`).
 *
 * Evaluates a complete `SigCurveWorkspace` across 10 concrete journal peer-review
 * criteria (Nature / Cell / Science / eLife / PLOS reporting standards):
 *  1. Pseudoreplication risk
 *  2. Bar-only hiding small-n distributions (Weissgerber)
 *  3. Normality / homoscedasticity mismatch vs chosen parametric test
 *  4. Multiple-comparison / uncorrected multiplicity
 *  5. Non-destructive exclusion & ROUT audit completeness
 *  6. Nonlinear convergence / unbounded profile-likelihood CI / parameter collinearity
 *  7. Singular REML variance components & missing-cell RM ANOVA mismatch
 *  8. Underpowered sample sizes (n < 3)
 *  9. Missing effect sizes or exact/profile confidence intervals
 * 10. Colorblind-safe palette & publication figure sizing readiness
 *
 * Pure TypeScript (zero DOM, zero Node builtins, zero `eval`).
 */

import { evaluateWorkspace } from '../dag/index.js';
import {
  getEffectiveCellValue,
  getEffectiveNumericValues,
  type AnalysisNode,
  type AnalysisResult,
  type ColumnTable,
  type DataTable,
  type GroupedTable,
  type JournalPresetId,
  type NestedModelResult,
  type NestedTable,
  type NonlinearRegressionResult,
  type OneWayAnovaResult,
  type OutliersAnalysisResult,
  type PaletteId,
  type PlotSpec,
  type PostHocMethod,
  type RemlMixedResult,
  type SigCurveWorkspace,
  type SurvivalAnalysisResult,
  type TwoSampleTestResult,
} from '../schema/index.js';
import { BUILTIN_JOURNAL_ARTBOARDS } from '../scene/multi-panel.js';
import {
  brownForsytheTest,
  routOutliers,
  shapiroWilk,
} from '../stats/index.js';

export type IntegritySeverity = 'critical' | 'warning' | 'info';
export type IntegrityGrade = 'A' | 'B' | 'C' | 'D' | 'F';

export type IntegrityCategory =
  | 'pseudoreplication'
  | 'visualization'
  | 'assumptions'
  | 'multiplicity'
  | 'outliers_audit'
  | 'nonlinear_fit'
  | 'mixed_model'
  | 'sample_size'
  | 'reporting'
  | 'publication_readiness';

export interface IntegrityIssue {
  readonly id: string;
  readonly severity: IntegritySeverity;
  readonly category: IntegrityCategory;
  readonly targetType: 'table' | 'analysis' | 'plot' | 'workspace';
  readonly targetId: string;
  readonly title: string;
  readonly detail: string;
  readonly citation?: string;
  readonly fixLabel?: string;
  /** True when `applyFix` is safe to run automatically without altering raw experimental data. */
  readonly safeAutoFix?: boolean;
  readonly applyFix?: (workspace: SigCurveWorkspace) => SigCurveWorkspace;
}

export interface IntegrityCriterionSummary {
  readonly index: number;
  readonly category: IntegrityCategory;
  readonly label: string;
  readonly status: 'pass' | 'warning' | 'critical';
  readonly issueCount: number;
}

export interface StudyIntegrityAudit {
  readonly score: number;
  readonly grade: IntegrityGrade;
  readonly criticalCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly passedChecks: readonly string[];
  readonly criteria: readonly IntegrityCriterionSummary[];
  readonly issues: readonly IntegrityIssue[];
  readonly summaryMarkdown: string;
}

export interface SafeIntegrityFixesResult {
  readonly workspace: SigCurveWorkspace;
  readonly appliedFixIds: readonly string[];
  readonly appliedFixLabels: readonly string[];
  readonly beforeScore: number;
  readonly afterScore: number;
  readonly beforeGrade: IntegrityGrade;
  readonly afterGrade: IntegrityGrade;
  readonly auditAfter: StudyIntegrityAudit;
}

const TEN_CRITERIA: ReadonlyArray<{ index: number; category: IntegrityCategory; label: string }> = [
  { index: 1, category: 'pseudoreplication', label: 'Pseudoreplication & hierarchical structure' },
  { index: 2, category: 'visualization', label: 'Data distribution transparency (Weissgerber)' },
  { index: 3, category: 'assumptions', label: 'Normality & homoscedasticity alignment' },
  { index: 4, category: 'multiplicity', label: 'Multiple-comparison & FDR control' },
  { index: 5, category: 'outliers_audit', label: 'Non-destructive exclusion & ROUT audit' },
  { index: 6, category: 'nonlinear_fit', label: 'Nonlinear convergence, profile CIs & collinearity' },
  { index: 7, category: 'mixed_model', label: 'REML variance components & missing-cell RM handling' },
  { index: 8, category: 'sample_size', label: 'Minimum biological sample size (n >= 3)' },
  { index: 9, category: 'reporting', label: 'Effect sizes & asymmetrical confidence intervals' },
  { index: 10, category: 'publication_readiness', label: 'Colorblind-safe palette & journal figure sizing' },
];

const NON_COLORBLIND_PALETTES = new Set<PaletteId>(['prism_classic', 'lancet', 'science_aaas']);

function scoreToGrade(score: number): IntegrityGrade {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

function updateAnalysis(
  ws: SigCurveWorkspace,
  analysisId: string,
  updater: (node: AnalysisNode) => AnalysisNode,
): SigCurveWorkspace {
  const now = new Date().toISOString();
  const next: SigCurveWorkspace = {
    ...ws,
    updatedAt: now,
    analyses: ws.analyses.map((a) => (a.id === analysisId ? updater(a) : a)),
  };
  const ev = evaluateWorkspace(next, { now });
  return { ...next, computedSnapshot: ev.snapshot };
}

function updatePlot(
  ws: SigCurveWorkspace,
  plotId: string,
  updater: (plot: PlotSpec) => PlotSpec,
): SigCurveWorkspace {
  const now = new Date().toISOString();
  return {
    ...ws,
    updatedAt: now,
    plots: ws.plots.map((p) => (p.id === plotId ? updater(p) : p)),
  };
}

function extractGroupArrays(
  table: DataTable,
  columnIds?: readonly string[],
): Array<{ id: string; name: string; values: number[] }> {
  const filter = columnIds && columnIds.length > 0 ? new Set(columnIds) : null;
  if (table.kind === 'column') {
    return table.columns
      .filter((c) => !filter || filter.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, values: getEffectiveNumericValues(table, c.id, 0) }));
  }
  if (table.kind === 'grouped') {
    return table.groups
      .filter((g) => !filter || filter.has(g.id))
      .map((g) => {
        const vals: number[] = [];
        for (let s = 0; s < g.subcolumns.length; s++) {
          vals.push(...getEffectiveNumericValues(table, g.id, s));
        }
        return { id: g.id, name: g.name, values: vals };
      });
  }
  return [];
}

function getGroupSampleSizes(table: DataTable): number[] {
  switch (table.kind) {
    case 'column':
      return table.columns.map((c) => getEffectiveNumericValues(table, c.id, 0).length);
    case 'grouped':
      return table.groups.map((g) => {
        let total = 0;
        for (let s = 0; s < g.subcolumns.length; s++) {
          total += getEffectiveNumericValues(table, g.id, s).length;
        }
        return total;
      });
    case 'nested':
      return table.groups.map((g) => g.replicates.length);
    default:
      return [];
  }
}

function groupedHasMissingCells(table: GroupedTable): boolean {
  for (const g of table.groups) {
    for (let sub = 0; sub < g.subcolumns.length; sub++) {
      for (let r = 0; r < table.rowLabels.length; r++) {
        const v = getEffectiveCellValue(table, { columnId: g.id, subcolumnIndex: sub, rowIndex: r });
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          return true;
        }
      }
    }
  }
  return false;
}

function isRedGreenCollision(colors: readonly string[] | undefined): boolean {
  if (!colors || colors.length < 2) return false;
  let hasRed = false;
  let hasGreen = false;
  for (const hex of colors) {
    const clean = hex.trim().replace(/^#/, '');
    if (clean.length < 6) continue;
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (r > 170 && g < 90 && b < 90) hasRed = true;
    if (g > 140 && r < 95 && b < 95) hasGreen = true;
  }
  return hasRed && hasGreen;
}

function chooseDefaultPresetForWidth(widthMm: number): JournalPresetId {
  if (widthMm <= 102) return 'nature-1col';
  if (widthMm <= 145) return 'nature-1.5col';
  return 'nature-2col';
}

function formatMarkdownReport(
  workspace: SigCurveWorkspace,
  score: number,
  grade: IntegrityGrade,
  criteria: readonly IntegrityCriterionSummary[],
  issues: readonly IntegrityIssue[],
): string {
  const lines: string[] = [];
  lines.push(`# Reviewer #2 Pre-Submission Integrity Audit — ${workspace.name}`);
  lines.push('');
  lines.push(
    `**Integrity Score:** ${score}/100 (Grade **${grade}**) · **Critical:** ${issues.filter((i) => i.severity === 'critical').length} · **Warnings:** ${issues.filter((i) => i.severity === 'warning').length} · **Notes:** ${issues.filter((i) => i.severity === 'info').length}`,
  );
  lines.push('');
  lines.push('## 10-Point Peer-Review Checklist');
  for (const c of criteria) {
    const badge = c.status === 'pass' ? 'PASS' : c.status === 'critical' ? 'CRITICAL' : 'WARN';
    lines.push(`- [${badge}] **${c.index}. ${c.label}**${c.issueCount > 0 ? ` (${c.issueCount} finding${c.issueCount === 1 ? '' : 's'})` : ''}`);
  }
  if (issues.length > 0) {
    lines.push('');
    lines.push('## Findings & Actionable Fixes');
    for (const iss of issues) {
      const sev = iss.severity.toUpperCase();
      const cite = iss.citation ? ` — *${iss.citation}*` : '';
      const fix = iss.fixLabel ? ` → **Quick Fix:** ${iss.fixLabel}` : '';
      lines.push(`- **[${sev}] ${iss.title}**: ${iss.detail}${cite}${fix}`);
    }
  }
  return lines.join('\n');
}

/**
 * Audit a full SigCurveWorkspace across all 10 journal peer-review criteria.
 */
export function auditStudyIntegrity(workspace: SigCurveWorkspace): StudyIntegrityAudit {
  const evalRes = evaluateWorkspace(workspace, { generateMethods: false });
  const { resolvedTables } = evalRes;
  const { results, diagnostics } = evalRes.snapshot;

  const issues: IntegrityIssue[] = [];
  let seq = 0;
  const nextId = (prefix: string) => `r2-${prefix}-${++seq}`;

  // ==========================================================================
  // 1. Pseudoreplication Risk
  // ==========================================================================
  for (const diag of diagnostics) {
    if (diag.code === 'suspected_pseudoreplication') {
      const tbl = workspace.tables.find((t) => t.id === diag.targetId);
      const meta = tbl?.metadata ?? {};
      const explicitHierarchy =
        (typeof meta.plateCount === 'number' && meta.plateCount > 1) ||
        (typeof meta.bioReplicates === 'number' &&
          meta.bioReplicates >= 2 &&
          typeof meta.technicalReplicates === 'number' &&
          meta.technicalReplicates >= 2);
      issues.push({
        id: nextId('pseudo'),
        severity: explicitHierarchy ? 'critical' : 'warning',
        category: 'pseudoreplication',
        targetType: 'table',
        targetId: diag.targetId,
        title: diag.title,
        detail: diag.message,
        citation: diag.citation ?? 'Lord et al. (2020) J Cell Biol 219(6):e202001064',
      });
    }
  }

  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const src = resolvedTables[node.sourceId];
    if (src?.kind === 'nested' && (node.spec.kind === 'two_sample_test' || node.spec.kind === 'one_way_anova')) {
      const nt = src as NestedTable;
      const targetMethod = nt.groups.length <= 2 ? 'nested_t' : 'nested_one_way_anova';
      issues.push({
        id: nextId('nested-flat'),
        severity: 'critical',
        category: 'pseudoreplication',
        targetType: 'analysis',
        targetId: node.id,
        title: 'Flat analysis pools technical replicates in a Nested table',
        detail: `Analysis "${node.name}" applies ${node.spec.kind.replace('_', ' ')} to hierarchical Nested table "${nt.name}", treating technical sub-samples as independent biological replicates.`,
        citation: 'Lord et al. (2020) J Cell Biol 219(6):e202001064',
        fixLabel: targetMethod === 'nested_t' ? 'Switch to Nested t-test (REML)' : 'Switch to Nested 1-Way ANOVA (REML + Tukey)',
        safeAutoFix: true,
        applyFix: (ws) =>
          updateAnalysis(ws, node.id, (n) => ({
            ...n,
            name: targetMethod === 'nested_t' ? 'Nested t-test (REML)' : 'Nested 1-Way ANOVA (REML + Tukey)',
            spec: {
              kind: 'nested_model',
              method: targetMethod,
              alpha: 'alpha' in n.spec && n.spec.alpha !== undefined ? n.spec.alpha : 0.05,
              ...(targetMethod === 'nested_one_way_anova'
                ? { postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 } }
                : {}),
            },
          })),
      });
    }
  }

  for (const plot of workspace.plots) {
    const src = resolvedTables[plot.sourceId];
    if (src?.kind === 'nested' && plot.kind !== 'superplot' && plot.representation !== 'superplot') {
      issues.push({
        id: nextId('nested-plot'),
        severity: 'warning',
        category: 'pseudoreplication',
        targetType: 'plot',
        targetId: plot.id,
        title: 'Nested dataset not plotted as a SuperPlot',
        detail: `Plot "${plot.name}" visualizes Nested table "${src.name}" without distinguishing biological replicate means from technical observations.`,
        citation: 'Lord et al. (2020) J Cell Biol 219(6):e202001064',
        fixLabel: 'Switch Plot to SuperPlot',
        safeAutoFix: true,
        applyFix: (ws) =>
          updatePlot(ws, plot.id, (p) => ({
            ...p,
            kind: 'superplot',
            representation: 'superplot',
            errorBar: 'sd',
            superplot: p.superplot ?? {
              showTechDots: true,
              techDotOpacity: 0.35,
              techDotSizePt: 2.5,
              bioMeanSizePt: 5.5,
              colorBy: 'batch',
              showConnectingLines: false,
            },
          })),
      });
    }
  }

  // ==========================================================================
  // 2. Bar-Only Hiding Small-n Distributions (Weissgerber) & SEM Caution
  // ==========================================================================
  for (const plot of workspace.plots) {
    const src = resolvedTables[plot.sourceId];
    const sizes = src ? getGroupSampleSizes(src).filter((n) => n > 0) : [];
    const maxN = sizes.length > 0 ? Math.max(...sizes) : 0;
    const minN = sizes.length > 0 ? Math.min(...sizes) : 0;

    if (
      plot.representation === 'bar_only' &&
      (plot.kind === 'column' || plot.kind === 'grouped') &&
      (sizes.length === 0 || maxN <= 20 || minN <= 20)
    ) {
      issues.push({
        id: nextId('weissgerber'),
        severity: sizes.length > 0 && minN <= 10 ? 'critical' : 'warning',
        category: 'visualization',
        targetType: 'plot',
        targetId: plot.id,
        title: 'Bar-only chart conceals small-n continuous data distribution',
        detail: `Plot "${plot.name}" renders dynamite bars without individual observations (${sizes.length > 0 ? `n = ${minN === maxN ? maxN : `${minN}–${maxN}`}` : 'continuous data'}). Show all data points overlaid with Mean ± SD.`,
        citation: 'Weissgerber et al. (2015) PLOS Biology 13(4):e1002128',
        fixLabel: 'Switch to Individual Points + Mean ± SD',
        safeAutoFix: true,
        applyFix: (ws) =>
          updatePlot(ws, plot.id, (p) => ({
            ...p,
            representation: 'points_mean_sd',
            errorBar: 'sd',
          })),
      });
    }

    if (
      plot.errorBar === 'sem' ||
      plot.representation === 'points_mean_sem' ||
      plot.representation === 'bar_points_sem'
    ) {
      issues.push({
        id: nextId('sem'),
        severity: 'info',
        category: 'visualization',
        targetType: 'plot',
        targetId: plot.id,
        title: 'SEM error bars shown instead of SD',
        detail: `Plot "${plot.name}" uses SEM error bars, which understate sample spread compared to SD or 95% CI.`,
        citation: 'Cumming, Fidler & Vaux (2007) J Cell Biol 177(1):7–11',
        fixLabel: 'Switch Error Bars to SD',
        safeAutoFix: true,
        applyFix: (ws) =>
          updatePlot(ws, plot.id, (p) => ({
            ...p,
            errorBar: 'sd',
            representation:
              p.representation === 'bar_points_sem'
                ? 'bar_points_sd'
                : p.representation === 'points_mean_sem'
                  ? 'points_mean_sd'
                  : p.representation,
          })),
      });
    }
  }

  // ==========================================================================
  // 3. Normality / Homoscedasticity Mismatch vs Chosen Parametric Test
  // ==========================================================================
  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const src = resolvedTables[node.sourceId];
    const res = results[node.id];
    if (!src || !res) continue;

    if (res.kind === 'two_sample_test') {
      const r2 = res as TwoSampleTestResult;
      const isParametric =
        r2.method === 'student_t' ||
        r2.method === 'welch_t' ||
        r2.method === 'paired_t' ||
        r2.method === 'ratio_paired_t';
      if (isParametric && (src.kind === 'column' || src.kind === 'grouped')) {
        const groups = extractGroupArrays(src, [r2.groupAId, r2.groupBId]);
        const failedNorm: string[] = [];
        let severeNorm = false;

        if (r2.method === 'paired_t' && src.kind === 'column') {
          const colA = (src as ColumnTable).columns.find((c) => c.id === r2.groupAId);
          const colB = (src as ColumnTable).columns.find((c) => c.id === r2.groupBId);
          if (colA && colB) {
            const diffs: number[] = [];
            const nRows = Math.max(colA.values.length, colB.values.length);
            for (let r = 0; r < nRows; r++) {
              const va = getEffectiveCellValue(src, { columnId: colA.id, subcolumnIndex: 0, rowIndex: r });
              const vb = getEffectiveCellValue(src, { columnId: colB.id, subcolumnIndex: 0, rowIndex: r });
              if (typeof va === 'number' && typeof vb === 'number') diffs.push(vb - va);
            }
            if (diffs.length >= 3 && diffs.length <= 5000) {
              const sw = shapiroWilk(diffs, r2.alpha);
              if (!sw.passed) {
                failedNorm.push(`paired differences (W = ${sw.w.toFixed(3)}, p = ${sw.pValue.toFixed(4)})`);
                if (sw.pValue < 0.005) severeNorm = true;
              }
            }
          }
        } else {
          for (const g of groups) {
            if (g.values.length >= 3 && g.values.length <= 5000) {
              const sw = shapiroWilk(g.values, r2.alpha);
              if (Number.isFinite(sw.pValue) && !sw.passed) {
                failedNorm.push(`${g.name} (W = ${sw.w.toFixed(3)}, p = ${sw.pValue.toFixed(4)})`);
                if (sw.pValue < 0.005) severeNorm = true;
              }
            }
          }
        }

        if (failedNorm.length > 0) {
          const nextMethod =
            r2.method === 'paired_t' || r2.method === 'ratio_paired_t'
              ? 'wilcoxon_signed_rank'
              : 'mann_whitney';
          issues.push({
            id: nextId('norm-2s'),
            severity: severeNorm ? 'critical' : 'warning',
            category: 'assumptions',
            targetType: 'analysis',
            targetId: node.id,
            title: 'Normality assumption violated for parametric two-sample test',
            detail: `Shapiro-Wilk rejected Gaussianity for ${failedNorm.join(', ')} under "${node.name}" (${r2.method}).`,
            citation: 'Shapiro & Wilk (1965) Biometrika 52(3–4):591–611',
            fixLabel: nextMethod === 'wilcoxon_signed_rank' ? 'Switch to Wilcoxon Signed-Rank Test' : 'Switch to Mann-Whitney U Test',
            safeAutoFix: true,
            applyFix: (ws) =>
              updateAnalysis(ws, node.id, (n) =>
                n.spec.kind === 'two_sample_test'
                  ? { ...n, spec: { ...n.spec, method: nextMethod } }
                  : n,
              ),
          });
        } else if (r2.method === 'student_t' && groups.length >= 2) {
          const bf = brownForsytheTest(
            groups.map((g) => g.values),
            r2.alpha,
          );
          const fFail = r2.fTestVariance !== undefined && r2.fTestVariance.pValue < r2.alpha;
          const bfFail = Number.isFinite(bf.pValue) && !bf.passed;
          if (fFail || bfFail) {
            issues.push({
              id: nextId('homo-2s'),
              severity: 'warning',
              category: 'assumptions',
              targetType: 'analysis',
              targetId: node.id,
              title: "Equal-variance Student's t-test used with unequal variances",
              detail: `Analysis "${node.name}" assumes homoscedasticity, but variance equality failed (${bfFail ? `Brown-Forsythe p = ${bf.pValue.toFixed(4)}` : `F-test p = ${r2.fTestVariance!.pValue.toFixed(4)}`}).`,
              citation: 'Delacre, Lakens & Leys (2017) Int Rev Soc Psychol 30(1):92–101',
              fixLabel: "Switch to Welch's t-test",
              safeAutoFix: true,
              applyFix: (ws) =>
                updateAnalysis(ws, node.id, (n) =>
                  n.spec.kind === 'two_sample_test'
                    ? { ...n, spec: { ...n.spec, method: 'welch_t' } }
                    : n,
                ),
            });
          }
        }
      }
    }

    if (res.kind === 'one_way_anova') {
      const rAov = res as OneWayAnovaResult;
      if ((rAov.method === 'ordinary' || rAov.method === 'rm_one_way') && (src.kind === 'column' || src.kind === 'grouped')) {
        const colIds = node.spec.kind === 'one_way_anova' ? node.spec.columnIds : undefined;
        const groups = extractGroupArrays(src, colIds);
        const failedNorm: string[] = [];
        let severeNorm = false;
        for (const g of groups) {
          if (g.values.length >= 3 && g.values.length <= 5000) {
            const sw = shapiroWilk(g.values, rAov.alpha);
            if (Number.isFinite(sw.pValue) && !sw.passed) {
              failedNorm.push(`${g.name} (p = ${sw.pValue.toFixed(4)})`);
              if (sw.pValue < 0.005) severeNorm = true;
            }
          }
        }
        if (failedNorm.length > 0) {
          const nextMethod = rAov.method === 'rm_one_way' ? 'friedman' : 'kruskal_wallis';
          issues.push({
            id: nextId('norm-aov'),
            severity: severeNorm ? 'critical' : 'warning',
            category: 'assumptions',
            targetType: 'analysis',
            targetId: node.id,
            title: 'Normality assumption violated for parametric 1-Way ANOVA',
            detail: `Shapiro-Wilk rejected normality in ${failedNorm.join(', ')} under "${node.name}".`,
            citation: 'Shapiro & Wilk (1965) Biometrika 52(3–4):591–611',
            fixLabel: nextMethod === 'friedman' ? "Switch to Friedman Test + Dunn's" : "Switch to Kruskal-Wallis + Dunn's",
            safeAutoFix: true,
            applyFix: (ws) =>
              updateAnalysis(ws, node.id, (n) =>
                n.spec.kind === 'one_way_anova'
                  ? {
                      ...n,
                      spec: {
                        ...n.spec,
                        method: nextMethod,
                        postHoc: { method: 'dunn', family: 'all_pairs', alpha: n.spec.alpha ?? 0.05 },
                      },
                    }
                  : n,
              ),
          });
        } else if (rAov.method === 'ordinary' && groups.length >= 2) {
          const bf = brownForsytheTest(
            groups.map((g) => g.values),
            rAov.alpha,
          );
          if (Number.isFinite(bf.pValue) && !bf.passed) {
            issues.push({
              id: nextId('homo-aov'),
              severity: 'warning',
              category: 'assumptions',
              targetType: 'analysis',
              targetId: node.id,
              title: 'Unequal group variances in Ordinary 1-Way ANOVA',
              detail: `Brown-Forsythe test rejected equal variances (p = ${bf.pValue.toFixed(4)}) for "${node.name}".`,
              citation: 'Welch (1951) Biometrika 38:330–336',
              fixLabel: "Switch to Welch's ANOVA + Games-Howell",
              safeAutoFix: true,
              applyFix: (ws) =>
                updateAnalysis(ws, node.id, (n) =>
                  n.spec.kind === 'one_way_anova'
                    ? {
                        ...n,
                        spec: {
                          ...n.spec,
                          method: 'welch',
                          postHoc: { method: 'games_howell', family: 'all_pairs', alpha: n.spec.alpha ?? 0.05 },
                        },
                      }
                    : n,
                ),
            });
          }
        }
      }
    }
  }

  // ==========================================================================
  // 4. Multiple-Comparison / Uncorrected Multiplicity
  // ==========================================================================
  const twoSampleBySource = new Map<string, AnalysisNode[]>();
  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    if (node.spec.kind === 'two_sample_test') {
      const list = twoSampleBySource.get(node.sourceId) ?? [];
      list.push(node);
      twoSampleBySource.set(node.sourceId, list);
    }
  }
  for (const [sourceId, nodes] of twoSampleBySource.entries()) {
    const src = resolvedTables[sourceId];
    const groupCount = src?.kind === 'column' ? src.columns.length : src?.kind === 'grouped' ? src.groups.length : 0;
    if (nodes.length >= 2 && groupCount >= 3) {
      const fwer = (1 - Math.pow(0.95, nodes.length)) * 100;
      issues.push({
        id: nextId('mult-ttests'),
        severity: 'critical',
        category: 'multiplicity',
        targetType: 'table',
        targetId: sourceId,
        title: `Multiple uncorrected pairwise t-tests on ${groupCount}-group table`,
        detail: `${nodes.length} separate two-sample tests run on "${src?.name ?? sourceId}" inflate family-wise Type I error to ~${fwer.toFixed(1)}% at alpha = 0.05. Use 1-Way ANOVA (or Kruskal-Wallis) with post-hoc multiplicity adjustment.`,
        citation: 'Bender & Lange (2001) J Clin Epidemiol 54(4):343–349',
      });
    }
  }

  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const res = results[node.id];
    if (!res) continue;

    if (node.spec.kind === 'one_way_anova' && res.kind === 'one_way_anova' && res.groupSummaries.length >= 3 && !node.spec.postHoc) {
      const recMethod: PostHocMethod =
        node.spec.method === 'kruskal_wallis' || node.spec.method === 'friedman'
          ? 'dunn'
          : node.spec.method === 'welch' || node.spec.method === 'brown_forsythe'
            ? 'games_howell'
            : 'tukey';
      issues.push({
        id: nextId('mult-posthoc'),
        severity: 'warning',
        category: 'multiplicity',
        targetType: 'analysis',
        targetId: node.id,
        title: 'Multi-group ANOVA missing multiplicity-adjusted post-hoc comparisons',
        detail: `Analysis "${node.name}" tests ${res.groupSummaries.length} groups without post-hoc pairwise multiplicity control.`,
        fixLabel: `Add ${recMethod.replace('_', '-')} post-hoc adjustment`,
        safeAutoFix: true,
        applyFix: (ws) =>
          updateAnalysis(ws, node.id, (n) =>
            n.spec.kind === 'one_way_anova'
              ? { ...n, spec: { ...n.spec, postHoc: { method: recMethod, family: 'all_pairs', alpha: n.spec.alpha ?? 0.05 } } }
              : n,
          ),
      });
    }

    if (node.spec.kind === 'nested_model' && node.spec.method === 'nested_one_way_anova' && !node.spec.postHoc) {
      issues.push({
        id: nextId('mult-nested'),
        severity: 'warning',
        category: 'multiplicity',
        targetType: 'analysis',
        targetId: node.id,
        title: 'Nested 1-Way ANOVA missing post-hoc multiplicity adjustment',
        detail: `Analysis "${node.name}" lacks adjusted pairwise group contrasts (e.g. Tukey HSD).`,
        fixLabel: 'Add Tukey HSD post-hoc comparisons',
        safeAutoFix: true,
        applyFix: (ws) =>
          updateAnalysis(ws, node.id, (n) =>
            n.spec.kind === 'nested_model'
              ? { ...n, spec: { ...n.spec, postHoc: { method: 'tukey', family: 'all_pairs', alpha: n.spec.alpha ?? 0.05 } } }
              : n,
          ),
      });
    }

    if (node.spec.kind === 'correlation' && res.kind === 'correlation' && res.pairs.length >= 3 && !node.spec.fdrAdjust) {
      issues.push({
        id: nextId('mult-corr'),
        severity: 'warning',
        category: 'multiplicity',
        targetType: 'analysis',
        targetId: node.id,
        title: `Uncorrected correlation matrix (${res.pairs.length} pairs)`,
        detail: `Correlation analysis "${node.name}" evaluates ${res.pairs.length} pairs without Benjamini-Hochberg FDR adjustment.`,
        citation: 'Benjamini & Hochberg (1995) JRSS-B 57(1):289–300',
        fixLabel: 'Enable Benjamini-Hochberg FDR adjustment',
        safeAutoFix: true,
        applyFix: (ws) =>
          updateAnalysis(ws, node.id, (n) =>
            n.spec.kind === 'correlation' ? { ...n, spec: { ...n.spec, fdrAdjust: true } } : n,
          ),
      });
    }
  }

  // ==========================================================================
  // 5. Non-Destructive Exclusion & ROUT Audit Completeness
  // ==========================================================================
  for (const table of workspace.tables) {
    const undocumented = table.exclusions.filter((ex) => ex.active && ex.reason.trim().length < 5);
    if (undocumented.length > 0) {
      issues.push({
        id: nextId('excl-reason'),
        severity: 'warning',
        category: 'outliers_audit',
        targetType: 'table',
        targetId: table.id,
        title: `${undocumented.length} active exclusion${undocumented.length === 1 ? '' : 's'} missing documented rationale`,
        detail: `Table "${table.name}" masks ${undocumented.length} cell${undocumented.length === 1 ? '' : 's'} without a scientific exclusion justification (e.g. pipetting artifact, ROUT Q=1%).`,
        citation: 'Motulsky & Brown (2006) BMC Bioinformatics 7:123',
      });
    }

    // Direct ROUT screening for continuous Column tables (catches unreviewed gross outliers)
    if (table.kind === 'column') {
      let flaggedCount = 0;
      const flaggedGroups: string[] = [];
      for (const c of table.columns) {
        const vals = getEffectiveNumericValues(table, c.id, 0);
        if (vals.length >= 5) {
          const r = routOutliers(vals, 1.0);
          if (r.outlierIndices.length > 0) {
            flaggedCount += r.outlierIndices.length;
            flaggedGroups.push(c.name);
          }
        }
      }
      if (flaggedCount > 0) {
        issues.push({
          id: nextId('rout-unreviewed'),
          severity: 'warning',
          category: 'outliers_audit',
          targetType: 'table',
          targetId: table.id,
          title: `${flaggedCount} unreviewed ROUT outlier${flaggedCount === 1 ? '' : 's'} (Q = 1%)`,
          detail: `ROUT screening detected ${flaggedCount} extreme point${flaggedCount === 1 ? '' : 's'} in ${flaggedGroups.join(', ')} of "${table.name}". Verify raw records and either retain transparently or exclude non-destructively with rationale.`,
          citation: 'Motulsky & Brown (2006) BMC Bioinformatics 7:123',
          safeAutoFix: false,
        });
      }
    }
  }

  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const res = results[node.id];
    if (res?.kind === 'outliers') {
      const rOut = res as OutliersAnalysisResult;
      const nFlagged = rOut.perGroup.reduce((a, g) => a + g.detected.filter((d) => d.flagged).length, 0);
      if (nFlagged > 0) {
        issues.push({
          id: nextId('out-node'),
          severity: 'warning',
          category: 'outliers_audit',
          targetType: 'analysis',
          targetId: node.id,
          title: `${nFlagged} candidate outlier${nFlagged === 1 ? '' : 's'} awaiting audit disposition`,
          detail: `Outlier analysis "${node.name}" flagged ${nFlagged} observation${nFlagged === 1 ? '' : 's'} not yet excluded or documented.`,
          citation: 'Motulsky & Brown (2006) BMC Bioinformatics 7:123',
          safeAutoFix: false,
        });
      }
    }
  }

  // ==========================================================================
  // 6. Nonlinear Convergence, Unbounded Profile-Likelihood CI & Collinearity
  // ==========================================================================
  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const res = results[node.id];
    if (res?.kind !== 'nonlinear_regression') continue;
    const rNl = res as NonlinearRegressionResult;

    const failedSeries = rNl.fits.filter((f) => !f.converged || f.ambiguous);
    if (failedSeries.length > 0) {
      issues.push({
        id: nextId('nl-conv'),
        severity: 'critical',
        category: 'nonlinear_fit',
        targetType: 'analysis',
        targetId: node.id,
        title: `Ambiguous or non-converged nonlinear fit (${failedSeries.length}/${rNl.fits.length} series)`,
        detail: `Series ${failedSeries.map((f) => f.seriesName).join(', ')} in "${node.name}" failed convergence or had a rank-deficient Jacobian. Do not report unconstrained EC50/IC50 values without fixing model constraints.`,
        citation: 'Motulsky & Christopoulos (2004) Fitting Models to Biological Data',
      });
    }

    const unbounded: string[] = [];
    let maxCorr = 0;
    for (const f of rNl.fits) {
      if (f.maxOffDiagCorr !== undefined && f.maxOffDiagCorr > maxCorr) maxCorr = f.maxOffDiagCorr;
      for (const p of f.parameters) {
        if (
          p.ciStatus === 'unbounded' ||
          p.ciStatus === 'lower_unbounded' ||
          p.ciStatus === 'upper_unbounded'
        ) {
          unbounded.push(`${p.name} (${f.seriesName})`);
        }
      }
    }
    if (unbounded.length > 0) {
      issues.push({
        id: nextId('nl-unbounded'),
        severity: 'warning',
        category: 'nonlinear_fit',
        targetType: 'analysis',
        targetId: node.id,
        title: `Unbounded profile-likelihood 95% CI on ${unbounded.length} parameter${unbounded.length === 1 ? '' : 's'}`,
        detail: `Data in "${node.name}" do not bound ${unbounded.slice(0, 4).join(', ')}${unbounded.length > 4 ? ', …' : ''}. Collect fuller upper/lower asymptotes, constrain known baselines, or select a simpler model.`,
        citation: 'Motulsky & Christopoulos (2004) Fitting Models to Biological Data',
      });
    }

    if (maxCorr > 0.99) {
      issues.push({
        id: nextId('nl-collinear'),
        severity: 'warning',
        category: 'nonlinear_fit',
        targetType: 'analysis',
        targetId: node.id,
        title: `Severe parameter collinearity (|r| = ${maxCorr.toFixed(4)})`,
        detail: `Parameter covariance matrix in "${node.name}" exhibits |r| > 0.99, indicating over-parameterization.`,
      });
    }
  }

  // ==========================================================================
  // 7. Singular REML Variance Components & Missing-Cell RM ANOVA Mismatch
  // ==========================================================================
  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const res = results[node.id];
    const src = resolvedTables[node.sourceId];

    if (res?.kind === 'reml_mixed') {
      const rReml = res as RemlMixedResult;
      if (!rReml.converged) {
        issues.push({
          id: nextId('reml-conv'),
          severity: 'critical',
          category: 'mixed_model',
          targetType: 'analysis',
          targetId: node.id,
          title: 'REML mixed-effects optimization did not converge',
          detail: `Mixed-effects model "${node.name}" reached iteration cap without full REML convergence.`,
        });
      }
      if (rReml.singularBoundary) {
        issues.push({
          id: nextId('reml-singular'),
          severity: 'warning',
          category: 'mixed_model',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Singular REML random-effect variance (boundary = 0)',
          detail: `Random-effect variance converged to 0 in "${node.name}". Fixed-effect tests remain valid, but disclose the boundary estimate in Methods.`,
        });
      }
    }

    if (res?.kind === 'nested_model') {
      const rNest = res as NestedModelResult;
      if (rNest.singularBoundary) {
        issues.push({
          id: nextId('nest-singular'),
          severity: 'info',
          category: 'mixed_model',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Nested REML between-replicate variance at zero boundary',
          detail: `In "${node.name}", ICC = ${(rNest.icc * 100).toFixed(1)}% (between-replicate σ² ≈ 0). Retain the nested model to respect experimental hierarchy.`,
        });
      }
    }

    if (
      node.spec.kind === 'two_way_anova' &&
      node.spec.method !== 'ordinary_type3' &&
      src?.kind === 'grouped' &&
      groupedHasMissingCells(src)
    ) {
      const targetDesign =
        node.spec.method === 'rm_both'
          ? 'two_way_rm_both'
          : node.spec.method === 'rm_column'
            ? 'two_way_rm_column'
            : 'two_way_rm_row';
      issues.push({
        id: nextId('rm-missing'),
        severity: 'critical',
        category: 'mixed_model',
        targetType: 'analysis',
        targetId: node.id,
        title: 'Classic 2-Way RM ANOVA used on table with missing cells',
        detail: `Table "${src.name}" has missing longitudinal observations; standard RM ANOVA drops incomplete subjects. Switch to REML Mixed-Effects with Satterthwaite df.`,
        fixLabel: 'Switch to REML Mixed-Effects Model',
        safeAutoFix: true,
        applyFix: (ws) =>
          updateAnalysis(ws, node.id, (n) =>
            n.spec.kind === 'two_way_anova'
              ? {
                  ...n,
                  name: `${n.name} (REML Mixed)`,
                  spec: {
                    kind: 'reml_mixed',
                    design: targetDesign,
                    dfMethod: 'satterthwaite',
                    postHoc: n.spec.postHoc ?? { method: 'sidak', family: 'within_rows', alpha: n.spec.alpha ?? 0.05 },
                    alpha: n.spec.alpha ?? 0.05,
                  },
                }
              : n,
          ),
      });
    }
  }

  // ==========================================================================
  // 8. Underpowered Sample Size (n < 3)
  // ==========================================================================
  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const res = results[node.id];
    if (!res) continue;

    if (res.kind === 'two_sample_test' && (res.nA < 3 || res.nB < 3)) {
      issues.push({
        id: nextId('lown-2s'),
        severity: 'critical',
        category: 'sample_size',
        targetType: 'analysis',
        targetId: node.id,
        title: `Underpowered sample size (n = ${res.nA} vs ${res.nB})`,
        detail: `Analysis "${node.name}" has fewer than 3 observations in at least one group; normality cannot be verified and variance estimates are unstable.`,
        citation: 'Vaux, Fidler & Cumming (2012) EMBO Reports 13(4):291–296',
      });
    } else if (res.kind === 'one_way_anova') {
      const small = res.groupSummaries.filter((g) => g.n < 3);
      if (small.length > 0) {
        issues.push({
          id: nextId('lown-aov'),
          severity: small.length === res.groupSummaries.length ? 'critical' : 'warning',
          category: 'sample_size',
          targetType: 'analysis',
          targetId: node.id,
          title: `Underpowered ANOVA group${small.length === 1 ? '' : 's'} (n < 3)`,
          detail: `${small.map((g) => `${g.groupName} (n=${g.n})`).join(', ')} in "${node.name}" have fewer than 3 independent replicates.`,
          citation: 'Vaux, Fidler & Cumming (2012) EMBO Reports 13(4):291–296',
        });
      }
    } else if (res.kind === 'nested_model') {
      const smallBio = res.groupSummaries.filter((g) => g.nBioReplicates < 3);
      if (smallBio.length > 0) {
        issues.push({
          id: nextId('lown-nested'),
          severity: 'warning',
          category: 'sample_size',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Fewer than 3 biological replicates in Nested model',
          detail: `${smallBio.map((g) => `${g.groupName} (n_bio=${g.nBioReplicates})`).join(', ')} in "${node.name}" limit nested REML denominator df.`,
          citation: 'Lord et al. (2020) J Cell Biol 219(6):e202001064',
        });
      }
    } else if (res.kind === 'nonlinear_regression') {
      const lowDf = res.fits.filter((f) => f.df <= 2);
      if (lowDf.length > 0) {
        issues.push({
          id: nextId('lowdf-nl'),
          severity: 'warning',
          category: 'sample_size',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Very low degrees of freedom (df <= 2) in curve fit',
          detail: `Series ${lowDf.map((f) => `${f.seriesName} (df=${f.df})`).join(', ')} in "${node.name}" have too few points relative to free parameters.`,
        });
      }
    } else if (res.kind === 'survival') {
      const rSurv = res as SurvivalAnalysisResult;
      const smallArms = rSurv.curves.filter((c) => c.nTotal < 5);
      if (smallArms.length > 0) {
        issues.push({
          id: nextId('lown-surv'),
          severity: 'warning',
          category: 'sample_size',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Small survival cohort arm(s) (n < 5)',
          detail: `${smallArms.map((a) => `${a.armName} (n=${a.nTotal})`).join(', ')} in "${node.name}" yield wide Kaplan-Meier confidence intervals.`,
        });
      }
    }
  }

  // ==========================================================================
  // 9. Missing Effect Sizes or Exact/Profile Confidence Intervals
  // ==========================================================================
  if (workspace.tables.length > 0 && workspace.analyses.filter((a) => a.enabled).length === 0) {
    issues.push({
      id: nextId('no-analyses'),
      severity: 'warning',
      category: 'reporting',
      targetType: 'workspace',
      targetId: workspace.id,
      title: 'No active statistical analyses configured',
      detail: `Workspace contains ${workspace.tables.length} data table${workspace.tables.length === 1 ? '' : 's'} without any inferential analysis, effect size, or confidence interval report. Run Auto-Analyze to populate complete statistics.`,
      citation: 'Wasserstein, Schirm & Lazar (2019) Am Stat 73(sup1):1–19',
    });
  }

  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const res = results[node.id];

    if (node.spec.kind === 'nonlinear_regression' && node.spec.ciMethod === 'asymptotic') {
      issues.push({
        id: nextId('ci-wald'),
        severity: 'warning',
        category: 'reporting',
        targetType: 'analysis',
        targetId: node.id,
        title: 'Symmetric asymptotic Wald CIs used on nonlinear regression',
        detail: `Analysis "${node.name}" uses symmetric asymptotic CIs instead of asymmetrical profile-likelihood CIs (which preserve monotonicity on LogEC50/IC50).`,
        citation: 'Motulsky & Christopoulos (2004)',
        fixLabel: 'Switch to Profile-Likelihood 95% CIs',
        safeAutoFix: true,
        applyFix: (ws) =>
          updateAnalysis(ws, node.id, (n) =>
            n.spec.kind === 'nonlinear_regression'
              ? { ...n, spec: { ...n.spec, ciMethod: 'profile_likelihood' } }
              : n,
          ),
      });
    }

    if (node.spec.kind === 'survival' && node.spec.ciType === 'asymptotic') {
      issues.push({
        id: nextId('ci-surv'),
        severity: 'warning',
        category: 'reporting',
        targetType: 'analysis',
        targetId: node.id,
        title: 'Asymptotic linear CIs used on Kaplan-Meier survival curves',
        detail: `Analysis "${node.name}" uses symmetric Greenwood CIs that can exceed [0, 1]. Switch to asymmetric log-log CIs.`,
        fixLabel: 'Switch to Asymmetric Log-Log 95% CIs',
        safeAutoFix: true,
        applyFix: (ws) =>
          updateAnalysis(ws, node.id, (n) =>
            n.spec.kind === 'survival' ? { ...n, spec: { ...n.spec, ciType: 'log_log' } } : n,
          ),
      });
    }

    if (node.spec.kind === 'contingency' && node.spec.ciMethod === 'woolf') {
      issues.push({
        id: nextId('ci-or'),
        severity: 'info',
        category: 'reporting',
        targetType: 'analysis',
        targetId: node.id,
        title: 'Woolf logit OR CI used instead of exact Baptista-Pike CI',
        detail: `Analysis "${node.name}" uses asymptotic Woolf intervals; Baptista-Pike exact conditional CIs remain accurate for small cell counts.`,
        fixLabel: 'Switch to Baptista-Pike Exact OR CIs',
        safeAutoFix: true,
        applyFix: (ws) =>
          updateAnalysis(ws, node.id, (n) =>
            n.spec.kind === 'contingency' ? { ...n, spec: { ...n.spec, ciMethod: 'baptista_pike' } } : n,
          ),
      });
    }

    if (res?.kind === 'two_sample_test') {
      const missingCi = !Number.isFinite(res.ciLower) || !Number.isFinite(res.ciUpper);
      const missingEff =
        res.effectSize.cohensD === undefined &&
        res.effectSize.hedgesG === undefined &&
        res.effectSize.rankBiserialR === undefined &&
        res.effectSize.geometricMeanRatio === undefined;
      if (missingCi || missingEff) {
        issues.push({
          id: nextId('ci-2s'),
          severity: 'warning',
          category: 'reporting',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Missing finite effect size or 95% CI on two-sample test',
          detail: `Analysis "${node.name}" could not compute finite interval bounds or effect size (check zero-variance or n < 2 groups).`,
          citation: 'Gardner & Altman (1986) BMJ 292:746–750',
        });
      }
    }
  }

  for (const plot of workspace.plots) {
    if (plot.kind === 'survival' && plot.survival && (!plot.survival.showConfidenceBand || !plot.survival.showRiskTable)) {
      issues.push({
        id: nextId('surv-reporting'),
        severity: 'warning',
        category: 'reporting',
        targetType: 'plot',
        targetId: plot.id,
        title: 'Survival figure omits 95% confidence band or Number-at-Risk table',
        detail: `Biomedical journals (NEJM, Lancet, Nature Medicine) require both 95% confidence bands and aligned Number-at-Risk tables on Kaplan-Meier plots ("${plot.name}").`,
        fixLabel: 'Enable 95% CI Band & Number-at-Risk Table',
        safeAutoFix: true,
        applyFix: (ws) =>
          updatePlot(ws, plot.id, (p) => ({
            ...p,
            showConfidenceBands: true,
            survival: {
              showCensorTicks: p.survival?.showCensorTicks ?? true,
              showConfidenceBand: true,
              showRiskTable: true,
              showMedianLines: p.survival?.showMedianLines ?? true,
              showLogRankP: p.survival?.showLogRankP ?? true,
              showHazardRatio: p.survival?.showHazardRatio ?? true,
            },
          })),
      });
    }
  }

  // ==========================================================================
  // 10. Colorblind Palette & Publication Figure Sizing Readiness
  // ==========================================================================
  if (workspace.tables.length > 0 && workspace.plots.length === 0) {
    issues.push({
      id: nextId('no-plots'),
      severity: 'info',
      category: 'publication_readiness',
      targetType: 'workspace',
      targetId: workspace.id,
      title: 'No publication figures configured in workspace',
      detail: 'Add at least one physical-millimeter figure specification to validate typography, palette accessibility, and layout.',
    });
  }

  for (const plot of workspace.plots) {
    const badPalette =
      NON_COLORBLIND_PALETTES.has(plot.palette) ||
      (plot.palette === 'custom' && isRedGreenCollision(plot.customColors));

    if (badPalette) {
      issues.push({
        id: nextId('palette'),
        severity: 'warning',
        category: 'publication_readiness',
        targetType: 'plot',
        targetId: plot.id,
        title: `Non-colorblind-safe palette ("${plot.palette}") on "${plot.name}"`,
        detail: `Palette "${plot.palette}" contains red-green pairs that collapse under deuteranopia/protanopia (~8% of male readers). Switch to Okabe-Ito.`,
        citation: 'Okabe & Ito (2008); Crameri et al. (2020) Nat Commun 11:5444',
        fixLabel: 'Switch Palette to Okabe-Ito',
        safeAutoFix: true,
        applyFix: (ws) =>
          updatePlot(ws, plot.id, (p) => ({
            ...p,
            palette: 'okabe_ito',
          })),
      });
    }

    const badPreset = !plot.journalPreset || plot.journalPreset === 'custom';
    const badWidth = plot.widthMm < 45 || plot.widthMm > 210;
    const badFont = plot.fontSizePt !== undefined && (plot.fontSizePt < 5.5 || plot.fontSizePt > 14);
    if (badPreset || badWidth || badFont) {
      const targetPreset = chooseDefaultPresetForWidth(plot.widthMm);
      const dims = BUILTIN_JOURNAL_ARTBOARDS[targetPreset] ?? BUILTIN_JOURNAL_ARTBOARDS['nature-1col']!;
      issues.push({
        id: nextId('sizing'),
        severity: badWidth || badFont ? 'warning' : 'info',
        category: 'publication_readiness',
        targetType: 'plot',
        targetId: plot.id,
        title: `Figure "${plot.name}" lacks standard physical journal sizing`,
        detail: `Current dimensions ${plot.widthMm}×${plot.heightMm} mm (${plot.journalPreset ?? 'unset'}, ${plot.fontSizePt ?? 7} pt) do not match a standard journal column specification.`,
        fixLabel: `Apply ${targetPreset} (${dims.widthMm} × ${dims.heightMm} mm, 7 pt)`,
        safeAutoFix: true,
        applyFix: (ws) =>
          updatePlot(ws, plot.id, (p) => ({
            ...p,
            journalPreset: targetPreset,
            widthMm: dims.widthMm,
            heightMm: p.kind === 'survival' ? Math.max(dims.heightMm, 78) : dims.heightMm,
            fontSizePt: 7,
          })),
      });
    }
  }

  // Compute score, grade, passedChecks, and 10-criterion summary
  const criticalCount = issues.filter((i) => i.severity === 'critical').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;

  const penalty = criticalCount * 20 + warningCount * 8 + infoCount * 2;
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade = scoreToGrade(score);

  const criteria: IntegrityCriterionSummary[] = TEN_CRITERIA.map((c) => {
    const catIssues = issues.filter((i) => i.category === c.category);
    const hasCrit = catIssues.some((i) => i.severity === 'critical');
    const hasWarn = catIssues.some((i) => i.severity === 'warning');
    return {
      index: c.index,
      category: c.category,
      label: c.label,
      status: hasCrit ? 'critical' : hasWarn ? 'warning' : 'pass',
      issueCount: catIssues.length,
    };
  });

  const passedChecks = criteria.filter((c) => c.status === 'pass').map((c) => c.label);
  const summaryMarkdown = formatMarkdownReport(workspace, score, grade, criteria, issues);

  return {
    score,
    grade,
    criticalCount,
    warningCount,
    infoCount,
    passedChecks,
    criteria,
    issues,
    summaryMarkdown,
  };
}

/**
 * Sequentially apply all safe, non-destructive methodological & publication-readiness
 * fixes identified by `auditStudyIntegrity(workspace)` without ever deleting or
 * silently excluding raw experimental observations.
 */
export function applyAllSafeIntegrityFixes(workspace: SigCurveWorkspace): SafeIntegrityFixesResult {
  const before = auditStudyIntegrity(workspace);
  const appliedFixIds: string[] = [];
  const appliedFixLabels: string[] = [];

  let current = workspace;
  const seenAnalysisMethodMutations = new Set<string>();

  for (const issue of before.issues) {
    if (!issue.applyFix || issue.safeAutoFix === false) continue;
    // Prevent conflicting double-mutation of the exact same analysis method/kind in one pass
    if (
      issue.targetType === 'analysis' &&
      (issue.category === 'assumptions' ||
        issue.category === 'pseudoreplication' ||
        issue.category === 'mixed_model')
    ) {
      if (seenAnalysisMethodMutations.has(issue.targetId)) continue;
      seenAnalysisMethodMutations.add(issue.targetId);
    }

    current = issue.applyFix(current);
    appliedFixIds.push(issue.id);
    appliedFixLabels.push(issue.fixLabel ?? issue.title);
  }

  const now = new Date().toISOString();
  if (appliedFixIds.length > 0) {
    const withProv: SigCurveWorkspace = {
      ...current,
      updatedAt: now,
      provenance: [
        ...current.provenance,
        {
          id: `prov-r2-fixes-${current.provenance.length + 1}`,
          timestamp: now,
          actor: 'system',
          action: 'apply_safe_integrity_fixes',
          scope: 'analysis',
          channel: 'auto-analyze',
          targetId: current.id,
          summary: `Applied ${appliedFixIds.length} Reviewer #2 safe integrity fix${appliedFixIds.length === 1 ? '' : 'es'}: ${appliedFixLabels.join('; ')}`,
          details: { appliedFixIds, appliedFixLabels },
        },
      ],
    };
    const ev = evaluateWorkspace(withProv, { now });
    current = { ...withProv, computedSnapshot: ev.snapshot };
  }

  const auditAfter = auditStudyIntegrity(current);

  return {
    workspace: current,
    appliedFixIds,
    appliedFixLabels,
    beforeScore: before.score,
    afterScore: auditAfter.score,
    beforeGrade: before.grade,
    afterGrade: auditAfter.grade,
    auditAfter,
  };
}
