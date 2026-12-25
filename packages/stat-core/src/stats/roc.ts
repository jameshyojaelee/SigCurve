/**
 * Receiver Operating Characteristic (ROC) Curve Analysis:
 * - Exact trapezoidal AUC (equivalent to Mann-Whitney U / (m*n))
 * - Fast O((m+n) log(m+n)) exact DeLong (1988) / Sun & Xu (2014) structural-component SE
 * - Hanley & McNeil (1982) SE option
 * - Exact Wilson 95% CIs on sensitivity & specificity at every threshold
 * - Youden's J optimal cutoff
 * - Exact paired & unpaired 2-curve DeLong AUC comparison test (matches R pROC::roc.test)
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import { normalQuantile, normalSf, welfordMeanM2 } from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  RocAnalysisResult,
  RocCurvePoint,
  RocCurveResult,
} from '../schema/types.js';
import { cleanFinite, computeRanks } from './descriptive.js';

export interface WilsonCiResult {
  proportion: number;
  ciLower: number;
  ciUpper: number;
}

export interface DeLongComponents {
  auc: number;
  v10: Float64Array; // case placements (length m)
  v01: Float64Array; // control placements (length n)
  variance: number;
  se: number;
}

export interface RocOptions {
  id?: string;
  name?: string;
  seMethod?: 'delong' | 'hanley_mcneil';
  direction?: 'higher_is_positive' | 'lower_is_positive' | 'auto';
  alpha?: number;
}

export interface DeLongComparisonResult {
  aucA: number;
  aucB: number;
  seA: number;
  seB: number;
  aucDiff: number;
  seDiff: number;
  z: number;
  pValue: number;
  significant: boolean;
  stars: ReturnType<typeof formatSignificanceStars>;
  paired: boolean;
}

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

/**
 * Exact Wilson score confidence interval for a binomial proportion k / n.
 */
export function wilsonCI(
  successes: number,
  total: number,
  alpha = 0.05,
): WilsonCiResult {
  assertValidAlpha(alpha);
  if (
    !Number.isFinite(successes) ||
    !Number.isFinite(total) ||
    total <= 0 ||
    successes < 0 ||
    successes > total
  ) {
    return { proportion: NaN, ciLower: NaN, ciUpper: NaN };
  }
  const p = successes / total;
  const z = normalQuantile(1 - alpha / 2);
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half =
    (z / denom) * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));
  return {
    proportion: p,
    ciLower: Math.max(0, center - half),
    ciUpper: Math.min(1, center + half),
  };
}

/**
 * Fast exact DeLong (1988) structural placement components via Sun & Xu (2014) midranks.
 * O((m+n) log(m+n)), zero approximation, matches R pROC::var(..., method="delong") to < 1e-14.
 */
export function computeDeLongComponents(
  controls: ArrayLike<number>,
  cases: ArrayLike<number>,
): DeLongComponents {
  const neg = cleanFinite(controls);
  const pos = cleanFinite(cases);
  const n = neg.length;
  const m = pos.length;

  if (m === 0 || n === 0) {
    return {
      auc: NaN,
      v10: new Float64Array(0),
      v01: new Float64Array(0),
      variance: NaN,
      se: NaN,
    };
  }

  const combined = new Float64Array(m + n);
  combined.set(pos, 0);
  combined.set(neg, m);

  const rAll = computeRanks(combined).ranks;
  const rPos = computeRanks(pos).ranks;
  const rNeg = computeRanks(neg).ranks;

  const v10 = new Float64Array(m);
  let sumV10 = 0;
  for (let i = 0; i < m; i++) {
    const v = (rAll[i]! - rPos[i]!) / n;
    v10[i] = v;
    sumV10 += v;
  }

  const v01 = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    v01[j] = 1 - (rAll[m + j]! - rNeg[j]!) / m;
  }

  const auc = sumV10 / m;
  if (m < 2 || n < 2) {
    return {
      auc,
      v10,
      v01,
      variance: NaN,
      se: NaN,
    };
  }
  const s10 = welfordMeanM2(v10).m2 / (m - 1);
  const s01 = welfordMeanM2(v01).m2 / (n - 1);
  const variance = Math.max(0, s10 / m + s01 / n);

  return {
    auc,
    v10,
    v01,
    variance,
    se: Math.sqrt(variance),
  };
}

/**
 * Hanley & McNeil (1982) standard error of ROC AUC.
 * Reflects AUC < 0.5 to (1 - AUC) before applying the negative-exponential Q1/Q2
 * approximations so nCase stays paired with Q1 and nControl with Q2 (preserving
 * directional invariance SE(1 - AUC) === SE(AUC)).
 */
export function hanleyMcNeilSE(auc: number, nControl: number, nCase: number): number {
  if (
    !Number.isFinite(nControl) ||
    !Number.isFinite(nCase) ||
    !Number.isFinite(auc) ||
    nControl <= 0 ||
    nCase <= 0 ||
    auc < 0 ||
    auc > 1
  ) {
    return NaN;
  }
  const a = auc < 0.5 ? 1 - auc : auc;
  const q1 = a / (2 - a);
  const q2 = (2 * a * a) / (1 + a);
  const v =
    (a * (1 - a) +
      (nCase - 1) * (q1 - a * a) +
      (nControl - 1) * (q2 - a * a)) /
    (nCase * nControl);
  return Math.sqrt(Math.max(0, v));
}

/**
 * Computes full ROC curve, exact trapezoidal/DeLong AUC, SE, CI, p-value,
 * Wilson CIs on sensitivity/specificity, and Youden's J optimal cutoff.
 */
export function computeRocCurve(
  controls: ArrayLike<number>,
  cases: ArrayLike<number>,
  options: RocOptions = {},
): RocCurveResult {
  const id = options.id ?? 'roc-1';
  const name = options.name ?? id;
  const seMethod = options.seMethod ?? 'delong';
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const direction = options.direction ?? 'higher_is_positive';

  const negRaw = cleanFinite(controls);
  const posRaw = cleanFinite(cases);
  const nControl = negRaw.length;
  const nCase = posRaw.length;

  if (nControl === 0 || nCase === 0) {
    return {
      id,
      name,
      nControl,
      nCase,
      auc: NaN,
      se: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      pValue: NaN,
      optimalCutoff: { threshold: NaN, sensitivity: NaN, specificity: NaN, youdenJ: NaN },
      points: [],
    };
  }

  let flip = direction === 'lower_is_positive';
  if (direction === 'auto') {
    const prelim = computeDeLongComponents(negRaw, posRaw);
    if (prelim.auc < 0.5) flip = true;
  }

  const neg = new Float64Array(nControl);
  const pos = new Float64Array(nCase);
  for (let j = 0; j < nControl; j++) neg[j] = flip ? -negRaw[j]! : negRaw[j]!;
  for (let i = 0; i < nCase; i++) pos[i] = flip ? -posRaw[i]! : posRaw[i]!;

  const dl = computeDeLongComponents(neg, pos);
  const auc = dl.auc;
  const se = seMethod === 'hanley_mcneil' ? hanleyMcNeilSE(auc, nControl, nCase) : dl.se;

  const zCrit = normalQuantile(1 - alpha / 2);
  const ciLower = Math.max(0, auc - zCrit * se);
  const ciUpper = Math.min(1, auc + zCrit * se);

  // Two-sided p-value testing H0: AUC = 0.5 using exact Mann-Whitney null SE
  // (or Hanley-McNeil null SE = sqrt((m + n + 1) / (12 * m * n)), tie-adjusted)
  const allScores = new Float64Array(nCase + nControl);
  allScores.set(pos, 0);
  allScores.set(neg, nCase);
  const N = nCase + nControl;
  const { tieCorrectionSum } = computeRanks(allScores);
  const varNull =
    (N + 1 - tieCorrectionSum / (N * (N - 1))) / (12 * nCase * nControl);
  const seNull = Math.sqrt(Math.max(0, varNull));
  const pValue =
    seNull > 0 ? Math.min(1, 2 * normalSf(Math.abs(auc - 0.5) / seNull)) : auc === 0.5 ? 1 : 0;

  // Build ROC points sorted from highest threshold (sens=0, spec=1) to lowest (sens=1, spec=0)
  const sortedPos = Float64Array.from(pos).sort();
  const sortedNeg = Float64Array.from(neg).sort();

  // Unique sorted score values descending
  const uniqSet = new Set<number>();
  for (let i = 0; i < nCase; i++) uniqSet.add(sortedPos[i]!);
  for (let j = 0; j < nControl; j++) uniqSet.add(sortedNeg[j]!);
  const uniqAsc = Array.from(uniqSet).sort((a, b) => a - b);

  // Midpoint thresholds matching Prism / pROC convention: +Inf, overflow-safe midpoints, -Inf
  const thresholds: number[] = [Infinity];
  for (let i = uniqAsc.length - 1; i > 0; i--) {
    const hi = uniqAsc[i]!;
    const lo = uniqAsc[i - 1]!;
    const mid =
      Math.abs(hi) < 1e300 && Math.abs(lo) < 1e300
        ? 0.5 * (hi + lo)
        : 0.5 * hi + 0.5 * lo;
    thresholds.push(mid);
  }
  thresholds.push(-Infinity);

  // Count elements >= thr using binary search on sorted ascending arrays
  const countGe = (arr: Float64Array, thr: number): number => {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid]! < thr) lo = mid + 1;
      else hi = mid;
    }
    return arr.length - lo;
  };

  const points: RocCurvePoint[] = [];
  let bestJ = -Infinity;
  let optimalCutoff = {
    threshold: NaN,
    sensitivity: 0,
    specificity: 0,
    youdenJ: -Infinity,
  };

  for (const thr of thresholds) {
    const tp = countGe(sortedPos, thr);
    const fp = countGe(sortedNeg, thr);
    const tn = nControl - fp;
    const sensW = wilsonCI(tp, nCase, alpha);
    const specW = wilsonCI(tn, nControl, alpha);
    const reportedThr = flip ? -thr : thr;

    const pt: RocCurvePoint = {
      threshold: reportedThr,
      sensitivity: sensW.proportion,
      specificity: specW.proportion,
      fpr: 1 - specW.proportion,
      sensCiLower: sensW.ciLower,
      sensCiUpper: sensW.ciUpper,
      specCiLower: specW.ciLower,
      specCiUpper: specW.ciUpper,
    };
    points.push(pt);

    const youdenJ = sensW.proportion + specW.proportion - 1;
    // Include +-Infinity endpoints so strictly sub-chance markers achieve J = 0
    // (matching R pROC) and all-tied curves stay in-grid, while preferring finite
    // thresholds when tied at the same Youden's J.
    const isBetter =
      youdenJ > bestJ ||
      (youdenJ === bestJ &&
        !Number.isFinite(optimalCutoff.threshold) &&
        Number.isFinite(reportedThr));
    if (isBetter) {
      bestJ = youdenJ;
      optimalCutoff = {
        threshold: reportedThr,
        sensitivity: sensW.proportion,
        specificity: specW.proportion,
        youdenJ,
      };
    }
  }

  return {
    id,
    name,
    nControl,
    nCase,
    auc,
    se,
    ciLower,
    ciUpper,
    pValue,
    optimalCutoff,
    points,
  };
}

/**
 * Exact paired 2-curve DeLong AUC comparison test on shared subjects
 * (`labels` in {0, 1}, `scoresA`, `scoresB`).
 * Matches R pROC::roc.test(r1, r2, method = "delong", paired = TRUE) to < 1e-12.
 */
export function compareRocCurvesDeLongPaired(
  labels: ArrayLike<number>,
  scoresA: ArrayLike<number>,
  scoresB: ArrayLike<number>,
  alpha = 0.05,
): DeLongComparisonResult {
  assertValidAlpha(alpha);
  if (labels.length !== scoresA.length || labels.length !== scoresB.length) {
    throw new RangeError(
      `Paired ROC DeLong comparison requires equal-length arrays (got labels=${labels.length}, scoresA=${scoresA.length}, scoresB=${scoresB.length})`,
    );
  }
  const posA: number[] = [];
  const negA: number[] = [];
  const posB: number[] = [];
  const negB: number[] = [];

  const len = labels.length;
  for (let i = 0; i < len; i++) {
    const lbl = labels[i]!;
    const sa = scoresA[i]!;
    const sb = scoresB[i]!;
    if (!Number.isFinite(sa) || !Number.isFinite(sb)) continue;
    if (lbl === 1) {
      posA.push(sa);
      posB.push(sb);
    } else if (lbl === 0) {
      negA.push(sa);
      negB.push(sb);
    }
  }

  const m = posA.length;
  const n = negA.length;
  const dlA = computeDeLongComponents(negA, posA);
  const dlB = computeDeLongComponents(negB, posB);

  // Compute variance of (AUC_A - AUC_B) directly from paired placement differences
  // d10 = v10_A - v10_B and d01 = v01_A - v01_B to avoid catastrophic cancellation
  // in varA + varB - 2*covAB (guaranteeing exact seDiff === 0 on identical curves).
  let varDiff = NaN;
  if (m >= 2 && n >= 2) {
    const d10 = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      d10[i] = dlA.v10[i]! - dlB.v10[i]!;
    }
    const d01 = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      d01[j] = dlA.v01[j]! - dlB.v01[j]!;
    }
    const sDiff10 = welfordMeanM2(d10).m2 / (m - 1);
    const sDiff01 = welfordMeanM2(d01).m2 / (n - 1);
    varDiff = Math.max(0, sDiff10 / m + sDiff01 / n);
  }
  const seDiff = Math.sqrt(varDiff);
  const aucDiff = dlA.auc - dlB.auc;
  if (!Number.isFinite(aucDiff) || !Number.isFinite(seDiff)) {
    return {
      aucA: dlA.auc,
      aucB: dlB.auc,
      seA: dlA.se,
      seB: dlB.se,
      aucDiff: NaN,
      seDiff: NaN,
      z: NaN,
      pValue: NaN,
      significant: false,
      stars: 'ns',
      paired: true,
    };
  }
  let z: number;
  let pValue: number;
  if (seDiff > 0) {
    z = aucDiff / seDiff;
    pValue = Math.min(1, 2 * normalSf(Math.abs(z)));
  } else if (aucDiff === 0) {
    z = 0;
    pValue = 1;
  } else {
    // Degenerate zero-variance structural difference (e.g. m=2, n=2 complete separation vs constant):
    // refuse to fabricate z = +-Infinity, p = 0.
    z = NaN;
    pValue = NaN;
  }

  return {
    aucA: dlA.auc,
    aucB: dlB.auc,
    seA: dlA.se,
    seB: dlB.se,
    aucDiff,
    seDiff,
    z,
    pValue,
    significant: Number.isFinite(pValue) && pValue < alpha,
    stars: formatSignificanceStars(pValue),
    paired: true,
  };
}

/**
 * Unpaired 2-curve DeLong AUC comparison test on independent cohorts.
 */
export function compareRocCurvesDeLongUnpaired(
  controlsA: ArrayLike<number>,
  casesA: ArrayLike<number>,
  controlsB: ArrayLike<number>,
  casesB: ArrayLike<number>,
  alpha = 0.05,
): DeLongComparisonResult {
  assertValidAlpha(alpha);
  const dlA = computeDeLongComponents(controlsA, casesA);
  const dlB = computeDeLongComponents(controlsB, casesB);
  const seDiff = Math.sqrt(Math.max(0, dlA.variance + dlB.variance));
  const aucDiff = dlA.auc - dlB.auc;
  if (!Number.isFinite(aucDiff) || !Number.isFinite(seDiff)) {
    return {
      aucA: dlA.auc,
      aucB: dlB.auc,
      seA: dlA.se,
      seB: dlB.se,
      aucDiff: NaN,
      seDiff: NaN,
      z: NaN,
      pValue: NaN,
      significant: false,
      stars: 'ns',
      paired: false,
    };
  }
  let z: number;
  let pValue: number;
  if (seDiff > 0) {
    z = aucDiff / seDiff;
    pValue = Math.min(1, 2 * normalSf(Math.abs(z)));
  } else if (aucDiff === 0) {
    z = 0;
    pValue = 1;
  } else {
    z = NaN;
    pValue = NaN;
  }

  return {
    aucA: dlA.auc,
    aucB: dlB.auc,
    seA: dlA.se,
    seB: dlB.se,
    aucDiff,
    seDiff,
    z,
    pValue,
    significant: Number.isFinite(pValue) && pValue < alpha,
    stars: formatSignificanceStars(pValue),
    paired: false,
  };
}

function resolveCurveFlip(
  controls: ArrayLike<number>,
  cases: ArrayLike<number>,
  direction: 'higher_is_positive' | 'lower_is_positive' | 'auto',
): boolean {
  if (direction === 'lower_is_positive') return true;
  if (direction === 'auto') {
    const prelim = computeDeLongComponents(controls, cases);
    return Number.isFinite(prelim.auc) && prelim.auc < 0.5;
  }
  return false;
}

function extractFinitePairs(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
): { a: Float64Array; b: Float64Array } {
  const len = Math.min(a.length, b.length);
  const outA: number[] = [];
  const outB: number[] = [];
  for (let i = 0; i < len; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    if (Number.isFinite(va) && Number.isFinite(vb)) {
      outA.push(va);
      outB.push(vb);
    }
  }
  return { a: Float64Array.from(outA), b: Float64Array.from(outB) };
}

function applySign(arr: Float64Array, flip: boolean): Float64Array {
  if (!flip) return arr;
  const out = new Float64Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = -arr[i]!;
  return out;
}

/**
 * High-level schema-aligned ROC analysis runner for 1 or more curves (with automatic 2-curve DeLong comparison).
 */
export function runRocAnalysis(
  curvesInput: ReadonlyArray<{
    id: string;
    name: string;
    controls: ArrayLike<number>;
    cases: ArrayLike<number>;
  }>,
  options: {
    seMethod?: 'delong' | 'hanley_mcneil';
    direction?: 'higher_is_positive' | 'lower_is_positive' | 'auto';
    alpha?: number;
    pairedComparison?: boolean;
  } = {},
): RocAnalysisResult {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const seMethod = options.seMethod ?? 'delong';
  const direction = options.direction ?? 'higher_is_positive';

  if (options.pairedComparison === true && curvesInput.length >= 2) {
    const a = curvesInput[0]!;
    const b = curvesInput[1]!;
    if (a.controls.length !== b.controls.length || a.cases.length !== b.cases.length) {
      throw new RangeError(
        `Paired ROC comparison requires equal-length control (${a.controls.length} vs ${b.controls.length}) and case (${a.cases.length} vs ${b.cases.length}) arrays`,
      );
    }
  }

  const curves = curvesInput.map((c) =>
    computeRocCurve(c.controls, c.cases, {
      id: c.id,
      name: c.name,
      seMethod,
      direction,
      alpha,
    }),
  );

  let comparison: RocAnalysisResult['comparison'];
  if (curvesInput.length >= 2) {
    const a = curvesInput[0]!;
    const b = curvesInput[1]!;
    const isPaired = options.pairedComparison === true;

    let cmp: DeLongComparisonResult;
    if (isPaired) {
      // Perform paired listwise deletion BEFORE resolving direction='auto' orientation
      // so missing-partner rows cannot flip one curve's sign relative to the other.
      const ctrlPairs = extractFinitePairs(a.controls, b.controls);
      const casePairs = extractFinitePairs(a.cases, b.cases);
      const flipA = resolveCurveFlip(ctrlPairs.a, casePairs.a, direction);
      const flipB = resolveCurveFlip(ctrlPairs.b, casePairs.b, direction);
      const aCtrl = applySign(ctrlPairs.a, flipA);
      const bCtrl = applySign(ctrlPairs.b, flipB);
      const aCase = applySign(casePairs.a, flipA);
      const bCase = applySign(casePairs.b, flipB);

      const nCtrl = aCtrl.length;
      const nCase = aCase.length;
      const labels = new Int32Array(nCtrl + nCase);
      labels.fill(1, nCtrl);
      const sA = new Float64Array(nCtrl + nCase);
      const sB = new Float64Array(nCtrl + nCase);
      sA.set(aCtrl, 0);
      sA.set(aCase, nCtrl);
      sB.set(bCtrl, 0);
      sB.set(bCase, nCtrl);
      cmp = compareRocCurvesDeLongPaired(labels, sA, sB, alpha);
    } else {
      const flipA = resolveCurveFlip(a.controls, a.cases, direction);
      const flipB = resolveCurveFlip(b.controls, b.cases, direction);
      const aCtrl = applySign(cleanFinite(a.controls), flipA);
      const aCase = applySign(cleanFinite(a.cases), flipA);
      const bCtrl = applySign(cleanFinite(b.controls), flipB);
      const bCase = applySign(cleanFinite(b.cases), flipB);
      cmp = compareRocCurvesDeLongUnpaired(aCtrl, aCase, bCtrl, bCase, alpha);
    }

    comparison = {
      curveAId: a.id,
      curveBId: b.id,
      aucDiff: cmp.aucDiff,
      seDiff: cmp.seDiff,
      z: cmp.z,
      pValue: cmp.pValue,
      significant: cmp.significant,
      stars: cmp.stars,
      paired: cmp.paired,
    };
  }

  return {
    kind: 'roc',
    alpha,
    seMethod,
    curves,
    comparison,
  };
}
