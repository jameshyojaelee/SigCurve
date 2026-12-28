/**
 * Survival Analysis Suite:
 * - Kaplan-Meier product-limit survival curve S_hat(t) with censoring ticks
 * - Greenwood standard error
 * - Asymmetric log-log 95% confidence bands (matching R survival::survfit(conf.type="log-log"))
 * - Brookmeyer-Crowley (1982) median survival 95% CI
 * - Number-at-risk table aligned to axis ticks
 * - Log-rank (Mantel-Cox) & Gehan-Breslow-Wilcoxon 2-arm, k-arm, and log-rank trend tests
 *   (matches R survival::survdiff and Python lifelines to < 1e-12)
 * - Mantel-Haenszel (Peto) & Log-rank Hazard Ratios + 95% CIs (matching GraphPad Prism)
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  chi2Sf,
  matFrom2D,
  matVecMul,
  normalQuantile,
  pseudoInverse,
  vecDot,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  SurvivalAnalysisResult,
  SurvivalCurvePoint,
  SurvivalCurveResult,
} from '../schema/types.js';

export interface SurvivalArmInput {
  id: string;
  name: string;
  times: ArrayLike<number | null | undefined>;
  /** 1 = event occurred, 0 = right-censored. */
  status: ArrayLike<number | null | undefined>;
}

export interface KaplanMeierOptions {
  armId?: string;
  armName?: string;
  alpha?: number;
  ciType?: 'log_log' | 'asymptotic';
}

export interface SurvivalComparisonResult {
  test: 'log_rank' | 'gehan_breslow_wilcoxon' | 'log_rank_trend';
  chi2: number;
  df: number;
  pValue: number;
  significant: boolean;
  stars: ReturnType<typeof formatSignificanceStars>;
  observed: number[];
  expected: number[];
}

export interface HazardRatioPairResult {
  armAId: string;
  armBId: string;
  mantelHaenszel: { hr: number; ciLower: number; ciUpper: number };
  logRank: { hr: number; ciLower: number; ciUpper: number };
}

function cleanSurvivalPairs(
  times: ArrayLike<number | null | undefined>,
  status: ArrayLike<number | null | undefined>,
): { t: Float64Array; e: Uint8Array } {
  if (times.length !== status.length) {
    throw new RangeError(
      `Survival times and status arrays must have equal length (got ${times.length} vs ${status.length})`,
    );
  }
  const len = times.length;
  const tBuf = new Float64Array(len);
  const eBuf = new Uint8Array(len);
  let k = 0;
  for (let i = 0; i < len; i++) {
    const ti = times[i];
    const ei = status[i];
    const tMissing = ti === null || ti === undefined || (typeof ti === 'number' && Number.isNaN(ti));
    const eMissing = ei === null || ei === undefined || (typeof ei === 'number' && Number.isNaN(ei));
    if (tMissing && eMissing) {
      continue;
    }
    if (!tMissing && (typeof ti !== 'number' || !Number.isFinite(ti) || ti < 0)) {
      throw new RangeError(
        `Survival time at index ${i} must be a finite non-negative number (got ${String(ti)})`,
      );
    }
    if (!eMissing && ei !== 0 && ei !== 1) {
      throw new RangeError(
        `Survival status at index ${i} must be 0 (censored) or 1 (event) (got ${String(ei)})`,
      );
    }
    if (tMissing || eMissing) {
      continue;
    }
    tBuf[k] = ti;
    eBuf[k] = ei;
    k++;
  }
  return {
    t: k === len ? tBuf : tBuf.subarray(0, k),
    e: k === len ? eBuf : eBuf.subarray(0, k),
  };
}

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

/**
 * Exact Kaplan-Meier estimator with Greenwood SE, asymmetric log-log confidence bands,
 * and Brookmeyer-Crowley median survival & 95% CI.
 */
export function kaplanMeier(
  times: ArrayLike<number | null | undefined>,
  status: ArrayLike<number | null | undefined>,
  options: KaplanMeierOptions = {},
): SurvivalCurveResult {
  const armId = options.armId ?? 'arm-1';
  const armName = options.armName ?? armId;
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const ciType = options.ciType ?? 'log_log';
  const zCrit = normalQuantile(1 - alpha / 2);

  const { t, e } = cleanSurvivalPairs(times, status);
  const nTotal = t.length;
  let nEvents = 0;
  let nCensored = 0;
  for (let i = 0; i < nTotal; i++) {
    if (e[i] === 1) nEvents++;
    else nCensored++;
  }

  if (nTotal === 0) {
    return {
      armId,
      armName,
      nTotal: 0,
      nEvents: 0,
      nCensored: 0,
      medianSurvival: null,
      medianCiLower: null,
      medianCiUpper: null,
      points: [],
    };
  }

  // Sort observations by ascending time
  const order = new Int32Array(nTotal);
  for (let i = 0; i < nTotal; i++) order[i] = i;
  order.sort((a, b) => t[a]! - t[b]!);

  const points: SurvivalCurvePoint[] = [];
  let surv = 1;
  let gwSum = 0;
  let atRisk = nTotal;
  let idx = 0;

  while (idx < nTotal) {
    const curT = t[order[idx]!]!;
    let dEv = 0;
    let cEv = 0;
    while (idx < nTotal && t[order[idx]!]! === curT) {
      if (e[order[idx]!] === 1) dEv++;
      else cEv++;
      idx++;
    }

    if (dEv > 0) {
      surv *= (atRisk - dEv) / atRisk;
      if (atRisk > dEv) {
        gwSum += dEv / (atRisk * (atRisk - dEv));
      } else {
        gwSum = Infinity;
      }
    }

    const se =
      surv > 0 && Number.isFinite(gwSum)
        ? surv * Math.sqrt(gwSum)
        : 0;

    let ciLower: number;
    let ciUpper: number;
    if (surv === 1) {
      ciLower = 1;
      ciUpper = 1;
    } else if (surv <= 0 || !Number.isFinite(gwSum)) {
      ciLower = 0;
      ciUpper = 0;
    } else if (ciType === 'log_log') {
      const seLogS = Math.sqrt(gwSum);
      const seLogLog = seLogS / Math.abs(Math.log(surv));
      ciLower = Math.pow(surv, Math.exp(zCrit * seLogLog));
      ciUpper = Math.pow(surv, Math.exp(-zCrit * seLogLog));
    } else {
      ciLower = Math.max(0, surv - zCrit * se);
      ciUpper = Math.min(1, surv + zCrit * se);
    }

    points.push({
      time: curT,
      survival: surv,
      se,
      ciLower,
      ciUpper,
      atRisk,
      events: dEv,
      censored: cEv,
    });

    atRisk -= dEv + cEv;
  }

  // Exact median survival (matches R survival::survfit midpoint rule when S(t) hits 0.5 exactly)
  let medianSurvival: number | null = null;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i]!;
    if (Math.abs(pt.survival - 0.5) <= 1e-14) {
      // Find next point where survival strictly drops below 0.5
      let nextDropTime: number | null = null;
      for (let j = i + 1; j < points.length; j++) {
        if (points[j]!.survival < 0.5 - 1e-14) {
          nextDropTime = points[j]!.time;
          break;
        }
      }
      // If S(t) hits 0.5 and never strictly drops below 0.5 (remaining subjects right-censored),
      // the median is not reached (matches R survival::survfit returning NA).
      medianSurvival =
        nextDropTime !== null ? 0.5 * (pt.time + nextDropTime) : null;
      break;
    }
    if (pt.survival < 0.5) {
      medianSurvival = pt.time;
      break;
    }
  }

  // Brookmeyer-Crowley (1982) median survival 95% CI from log-log confidence band inversion.
  // Skip points where survival === 0 (undefined Greenwood SE; matches R survival::survfit).
  let medianCiLower: number | null = null;
  let medianCiUpper: number | null = null;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i]!;
    if (pt.survival <= 0) continue;
    if (medianCiLower === null && pt.ciLower <= 0.5 + 1e-14) {
      medianCiLower = pt.time;
    }
    if (medianCiUpper === null && pt.ciUpper <= 0.5 + 1e-14) {
      medianCiUpper = pt.time;
    }
  }

  return {
    armId,
    armName,
    nTotal,
    nEvents,
    nCensored,
    medianSurvival,
    medianCiLower,
    medianCiUpper,
    points,
  };
}

/**
 * Generates a number-at-risk table at specified or auto-chosen nice time ticks.
 */
export function buildNumberAtRiskTable(
  arms: readonly SurvivalArmInput[],
  riskTableTimes?: readonly number[],
): SurvivalAnalysisResult['riskTable'] {
  const cleaned = arms.map((a) => ({
    id: a.id,
    name: a.name,
    ...cleanSurvivalPairs(a.times, a.status),
  }));

  let times: number[];
  if (riskTableTimes && riskTableTimes.length > 0) {
    times = [...riskTableTimes];
  } else {
    let maxT = 0;
    for (const a of cleaned) {
      for (let i = 0; i < a.t.length; i++) {
        if (a.t[i]! > maxT) maxT = a.t[i]!;
      }
    }
    if (maxT <= 0) {
      times = [0];
    } else {
      const nTicks = 5;
      const rawStep = maxT / nTicks;
      const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const norm = rawStep / mag;
      const niceMult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
      const step = niceMult * mag;
      times = [];
      for (let v = 0; v <= maxT * (1 + 1e-9); v += step) {
        times.push(Number(v.toPrecision(10)));
      }
    }
  }

  const armRows = cleaned.map((a) => {
    const atRisk = times.map((tk) => {
      let c = 0;
      for (let i = 0; i < a.t.length; i++) {
        if (a.t[i]! >= tk) c++;
      }
      return c;
    });
    return { armId: a.id, armName: a.name, atRisk };
  });

  return { times, arms: armRows };
}

/** Visit event times in ascending order, advancing each arm once through its sorted observations. */
function forEachRiskSet(
  arms: readonly SurvivalArmInput[],
  visit: (atRisk: Float64Array, events: Float64Array, totalAtRisk: number, totalEvents: number) => void,
): void {
  const groups = arms.map((arm) => {
    const { t, e } = cleanSurvivalPairs(arm.times, arm.status);
    const eventTimes = e.includes(1) ? t.filter((_, i) => e[i] === 1).sort() : new Float64Array();
    return { times: t, eventTimes, firstAtRisk: 0, nextEvent: 0 };
  });
  if (groups.every((g) => g.eventTimes.length === 0)) return;
  // cleanSurvivalPairs owns these buffers, so sorting does not change the input.
  for (const group of groups) group.times.sort();

  const atRisk = new Float64Array(arms.length);
  const events = new Float64Array(arms.length);
  for (;;) {
    let time = Infinity;
    for (const g of groups) {
      if (g.nextEvent < g.eventTimes.length) time = Math.min(time, g.eventTimes[g.nextEvent]!);
    }
    if (time === Infinity) break;

    let totalAtRisk = 0;
    let totalEvents = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]!;
      // Subjects censored at this time are still at risk for all events tied with them.
      while (g.firstAtRisk < g.times.length && g.times[g.firstAtRisk]! < time) g.firstAtRisk++;
      const start = g.nextEvent;
      while (g.nextEvent < g.eventTimes.length && g.eventTimes[g.nextEvent] === time) g.nextEvent++;
      atRisk[i] = g.times.length - g.firstAtRisk;
      events[i] = g.nextEvent - start;
      totalAtRisk += atRisk[i]!;
      totalEvents += events[i]!;
    }
    visit(atRisk, events, totalAtRisk, totalEvents);
  }
}

/**
 * Exact K-arm Log-rank (Mantel-Cox), Gehan-Breslow-Wilcoxon, or Log-rank test for trend.
 * Matches R survival::survdiff(rho = 0) and Python lifelines (logrank & wilcoxon) to < 1e-12.
 */
export function compareSurvivalCurves(
  arms: readonly SurvivalArmInput[],
  options: {
    test?: 'log_rank' | 'gehan_breslow_wilcoxon' | 'log_rank_trend';
    scores?: readonly number[];
    alpha?: number;
  } = {},
): SurvivalComparisonResult {
  const test = options.test ?? 'log_rank';
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const K = arms.length;

  if (K < 2) {
    return {
      test,
      chi2: NaN,
      df: 0,
      pValue: NaN,
      significant: false,
      stars: 'ns',
      observed: [],
      expected: [],
    };
  }

  const U = new Float64Array(K);
  const V: number[][] = Array.from({ length: K }, () => new Array<number>(K).fill(0));
  const obsTot = new Float64Array(K);
  const expTot = new Float64Array(K);

  forEachRiskSet(arms, (ng, dg, N, D) => {
    const w = test === 'gehan_breslow_wilcoxon' ? N : 1;

    for (let g = 0; g < K; g++) {
      const eg = (ng[g]! * D) / N;
      obsTot[g] = obsTot[g]! + dg[g]!;
      expTot[g] = expTot[g]! + eg;
      U[g] = U[g]! + w * (dg[g]! - eg);
    }

    if (N > 1) {
      const factor = (w * w * D * (N - D)) / (N * N * (N - 1));
      for (let a = 0; a < K; a++) {
        for (let b = 0; b < K; b++) {
          V[a]![b] = V[a]![b]! + factor * ng[a]! * ((a === b ? N : 0) - ng[b]!);
        }
      }
    }
  });

  let chi2 = 0;
  let df: number;

  if (test === 'log_rank_trend') {
    df = 1;
    if (options.scores !== undefined) {
      let validScores = options.scores.length === K;
      if (validScores) {
        for (let a = 0; a < K; a++) {
          if (!Number.isFinite(options.scores[a]!)) {
            validScores = false;
            break;
          }
        }
      }
      if (!validScores) {
        return {
          test,
          chi2: NaN,
          df: 1,
          pValue: NaN,
          significant: false,
          stars: 'ns',
          observed: Array.from(obsTot),
          expected: Array.from(expTot),
        };
      }
    }
    const scores = options.scores
      ? Float64Array.from(options.scores)
      : Float64Array.from({ length: K }, (_, i) => i + 1);

    // Guard zero-variance (constant) trend scores against 0/0 float64 roundoff
    let minS = scores[0]!;
    let maxS = scores[0]!;
    for (let a = 1; a < K; a++) {
      const sa = scores[a]!;
      if (sa < minS) minS = sa;
      if (sa > maxS) maxS = sa;
    }

    if (maxS <= minS) {
      chi2 = 0;
    } else {
      // Shift- and scale-invariant score normalization: anchor at scores[0] and divide by
      // span = maxS - minS (prescaling by 0.5 if maxS - minS overflows float64) so molar
      // doses (1e-12..1e-9) and huge scores (1e160..1e308) match exact chi-squared.
      const rawSpan = maxS - minS;
      const prescale = Number.isFinite(rawSpan) ? 1 : 0.5;
      const span = prescale === 1 ? rawSpan : maxS * 0.5 - minS * 0.5;
      const s0 = scores[0]! * prescale;
      const scaled = new Float64Array(K);
      let deltaSum = 0;
      for (let a = 0; a < K; a++) {
        const d = (scores[a]! * prescale - s0) / span;
        scaled[a] = d;
        deltaSum += d;
      }
      const meanDelta = deltaSum / K;
      const centered = new Float64Array(K);
      for (let a = 0; a < K; a++) {
        centered[a] = scaled[a]! - meanDelta;
      }

      const num = vecDot(centered, U);
      let den = 0;
      let traceScale = 0;
      for (let a = 0; a < K; a++) {
        const ca = centered[a]!;
        traceScale += ca * ca * Math.abs(V[a]![a]!);
        for (let b = 0; b < K; b++) {
          den += ca * V[a]![b]! * centered[b]!;
        }
      }
      const eps = 1e-12 * traceScale;
      chi2 = traceScale > 0 && den > eps ? (num * num) / den : 0;
    }
  } else {
    let activeArms = 0;
    for (let a = 0; a < K; a++) {
      if (expTot[a]! > 0) activeArms++;
    }
    df = Math.max(0, activeArms - 1);
    if (K === 2) {
      const v00 = V[0]![0]!;
      chi2 = v00 > 0 ? (U[0]! * U[0]!) / v00 : 0;
    } else {
      const uRed = new Float64Array(K - 1);
      const vRedArr: number[][] = [];
      for (let a = 0; a < K - 1; a++) {
        uRed[a] = U[a]!;
        vRedArr.push(V[a]!.slice(0, K - 1));
      }
      const vPinV = pseudoInverse(matFrom2D(vRedArr));
      const sol = matVecMul(vPinV, uRed);
      chi2 = Math.max(0, vecDot(uRed, sol));
    }
  }

  const pValue = df > 0 ? chi2Sf(chi2, df) : 1;

  return {
    test,
    chi2,
    df,
    pValue,
    significant: pValue < alpha,
    stars: formatSignificanceStars(pValue),
    observed: Array.from(obsTot),
    expected: Array.from(expTot),
  };
}

/**
 * Computes Mantel-Haenszel (Peto) and Log-rank Hazard Ratios with 95% CIs between two arms (A / B).
 * Matches GraphPad Prism's survival Hazard Ratio report.
 */
export function survivalHazardRatios(
  armA: SurvivalArmInput,
  armB: SurvivalArmInput,
  alpha = 0.05,
): HazardRatioPairResult {
  assertValidAlpha(alpha);
  const z = normalQuantile(1 - alpha / 2);

  let oA = 0;
  let oB = 0;
  let eA = 0;
  let eB = 0;
  let V = 0;

  forEachRiskSet([armA, armB], (ng, dg, N, D) => {
    const nA = ng[0]!;
    const nB = ng[1]!;
    oA += dg[0]!;
    oB += dg[1]!;
    eA += (nA * D) / N;
    eB += (nB * D) / N;
    if (N > 1) {
      V += (nA * nB * D * (N - D)) / (N * N * (N - 1));
    }
  });

  // Mantel-Haenszel (Peto) HR = exp((O_A - E_A) / V)
  // Guard |logHr| > 700 (which occurs on extreme 1-event overlap with tiny variance V ~ 1e-16)
  // so float64 exp() does not silently overflow finite estimates into Infinity/0.
  let mhHr = NaN;
  let mhLo = NaN;
  let mhHi = NaN;
  if (V > 1e-12) {
    const logHr = (oA - eA) / V;
    const se = 1 / Math.sqrt(V);
    if (Number.isFinite(logHr) && Math.abs(logHr) <= 700) {
      mhHr = Math.exp(logHr);
      const loExp = logHr - z * se;
      const hiExp = logHr + z * se;
      mhLo = loExp < -700 ? 0 : loExp > 700 ? Infinity : Math.exp(loExp);
      mhHi = hiExp < -700 ? 0 : hiExp > 700 ? Infinity : Math.exp(hiExp);
    }
  }

  // Log-rank HR = (O_A / E_A) / (O_B / E_B)
  let lrHr = NaN;
  let lrLo = NaN;
  let lrHi = NaN;
  if (eA > 0 && eB > 0 && oA > 0 && oB > 0) {
    lrHr = (oA / eA) / (oB / eB);
    const logLr = Math.log(lrHr);
    const seLr = Math.sqrt(1 / eA + 1 / eB);
    lrLo = Math.exp(logLr - z * seLr);
    lrHi = Math.exp(logLr + z * seLr);
  }

  return {
    armAId: armA.id,
    armBId: armB.id,
    mantelHaenszel: { hr: mhHr, ciLower: mhLo, ciUpper: mhHi },
    logRank: { hr: lrHr, ciLower: lrLo, ciUpper: lrHi },
  };
}

/**
 * High-level schema-aligned survival analysis runner.
 */
export function runSurvivalAnalysis(
  arms: readonly SurvivalArmInput[],
  options: {
    comparisonTest?: 'log_rank' | 'gehan_breslow_wilcoxon' | 'log_rank_trend';
    trendScores?: readonly number[];
    ciType?: 'log_log' | 'asymptotic';
    alpha?: number;
    riskTableTimes?: readonly number[];
  } = {},
): SurvivalAnalysisResult {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const comparisonTest = options.comparisonTest ?? 'log_rank';
  const ciType = options.ciType ?? 'log_log';

  const curves = arms.map((arm) =>
    kaplanMeier(arm.times, arm.status, {
      armId: arm.id,
      armName: arm.name,
      alpha,
      ciType,
    }),
  );

  const riskTable = buildNumberAtRiskTable(arms, options.riskTableTimes);

  let comparison: SurvivalAnalysisResult['comparison'];
  if (arms.length >= 2) {
    const cmp = compareSurvivalCurves(arms, {
      test: comparisonTest,
      scores: options.trendScores,
      alpha,
    });
    comparison = {
      test: cmp.test,
      chi2: cmp.chi2,
      df: cmp.df,
      pValue: cmp.pValue,
      significant: cmp.significant,
      stars: cmp.stars,
    };
  }

  const hazardRatio =
    arms.length === 2 ? survivalHazardRatios(arms[0]!, arms[1]!, alpha) : undefined;

  return {
    kind: 'survival',
    alpha,
    comparisonTest,
    curves,
    riskTable,
    comparison,
    hazardRatio,
  };
}
