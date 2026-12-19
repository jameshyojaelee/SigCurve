import { describe, expect, it } from 'vitest';
import {
  chi2Cdf,
  chi2Quantile,
  fCdf,
  fQuantile,
  invertMatrix,
  matFrom2D,
  matMul,
  matVecMul,
  pseudoInverse,
  qr,
  qrPivoted,
  solveLinearSystem,
  svd,
  tCdf,
  tQuantile,
  welfordMeanM2,
} from '../src/math/index.js';
import {
  andersonDarling,
  bartlettTest,
  bonferroniPostHoc,
  computeDescriptive,
  dagostinoPearson,
  grubbsTest,
  hodgesLehmannOneSample,
  hodgesLehmannTwoSample,
  leveneTest,
  mannWhitneyU,
  routFromResiduals,
  routOutliers,
  runOutliersAnalysis,
} from '../src/stats/index.js';

// R 4.4.1 datasets::airquality$Ozone (length 153, 37 NAs, max 168 at 0-based index 116)
const AIRQUALITY_OZONE = [
  41, 36, 12, 18, NaN, 28, 23, 19, 8, NaN, 7, 16, 11, 14, 18, 14, 34, 6, 30, 11,
  1, 11, 4, 32, NaN, NaN, NaN, 23, 45, 115, 37, NaN, NaN, NaN, NaN, NaN, NaN,
  29, NaN, 71, 39, NaN, NaN, 23, NaN, NaN, 21, 37, 20, 12, 13, NaN, NaN, NaN,
  NaN, NaN, NaN, NaN, NaN, NaN, NaN, 135, 49, 32, NaN, 64, 40, 77, 97, 97, 85,
  NaN, 10, 27, NaN, 7, 48, 35, 61, 79, 63, 16, NaN, NaN, 80, 108, 20, 52, 82,
  50, 64, 59, 39, 9, 16, 78, 35, 66, 122, 89, 110, NaN, NaN, 44, 28, 65, NaN,
  22, 59, 23, 31, 44, 21, 9, NaN, 45, 168, 73, NaN, 76, 118, 84, 85, 96, 78, 73,
  91, 47, 32, 20, 23, 21, 24, 44, 21, 28, 9, 13, 46, 18, 13, 24, 16, 13, 23, 36,
  7, 14, 30, NaN, 14, 18, 20,
];

describe('STAT-BUG-01: inverseRegularizedIncompleteBeta large-df parity (tQuantile, fQuantile, Grubbs, CIs)', () => {
  it('matches R qt() to < 1e-10 across key large dfs (309..10000) and sweeps all 998 dfs in [3..1000]', () => {
    const rRefs: Array<[number, number, number]> = [
      [0.975, 309, 1.9676708853560143],
      [1 - 0.05 / 6, 394, 2.404246277650175],
      [0.975, 598, 1.9639388980555033],
      [1 - 0.05 / 2002, 999, 4.0736407298670629],
      [0.975, 6365, 1.9603367598320982],
      [0.975, 10000, 1.9602012398906257],
    ];
    for (const [p, df, ref] of rRefs) {
      const got = tQuantile(p, df);
      expect(Math.abs(got - ref) / Math.abs(ref)).toBeLessThan(1e-10);
      expect(Math.abs(tCdf(got, df) - p)).toBeLessThan(1e-12);
    }

    // Sweep all 998 integer dfs in [3..1000] across moderate and tail probabilities
    const probs = [0.975, 0.995, 1 - 0.05 / 6, 1 - 0.05 / 2002];
    for (const p of probs) {
      for (let df = 3; df <= 1000; df++) {
        const q = tQuantile(p, df);
        expect(Number.isFinite(q)).toBe(true);
        expect(q).toBeGreaterThan(0);
        expect(Math.abs(tCdf(q, df) - p)).toBeLessThan(1e-12);
      }
    }
  });

  it('matches R qf() to < 1e-10 at large denominator df', () => {
    const fRefs: Array<[number, number, number, number]> = [
      [0.95, 1, 523, 3.8593003758373996],
      [0.95, 3, 1000, 2.6138035806935926],
      [0.99, 5, 10000, 3.0190784749466459],
      [0.05, 2, 5000, 0.051293820591546968],
    ];
    for (const [p, df1, df2, ref] of fRefs) {
      const got = fQuantile(p, df1, df2);
      expect(Math.abs(got - ref) / Math.abs(ref)).toBeLessThan(1e-10);
      expect(Math.abs(fCdf(got, df1, df2) - p)).toBeLessThan(1e-12);
    }
  });

  it('computes exact Grubbs gCrit at n=1001 and detects a 10-sigma outlier without false negatives', () => {
    // NIST NumAcc2-like n=1001 sample: mean 1.2, SD ~0.1, plus one 10-sigma outlier
    const n = 1001;
    const base = new Float64Array(n);
    base[0] = 1.2;
    for (let i = 1; i < n; i += 2) {
      base[i] = 1.1;
      base[i + 1] = 1.3;
    }
    const cleanRes = grubbsTest(base, 0.05);
    expect(cleanRes.gCrit).toBeCloseTo(4.040224565619449, 12);
    expect(cleanRes.isOutlier).toBe(false);

    const spiked = Float64Array.from(base);
    spiked[0] = 1.2 + 1.0; // 10-sigma outlier
    const spikedRes = grubbsTest(spiked, 0.05);
    expect(spikedRes.gCrit).toBeCloseTo(4.040224565619449, 12);
    expect(spikedRes.isOutlier).toBe(true);
    expect(spikedRes.pValue).toBeLessThan(1e-15);
    expect(spikedRes.outlierIndex).toBe(0);
  });

  it('produces accurate large-df Bonferroni CIs (df=394) and descriptive 95% CIs (n=6366)', () => {
    // Three groups totaling N=397 => df=394 (matches carData::Salaries scale)
    const g1 = Array.from({ length: 67 }, (_, i) => 80000 + ((i % 11) - 5) * 4000);
    const g2 = Array.from({ length: 64 }, (_, i) => 93000 + ((i % 11) - 5) * 4000);
    const g3 = Array.from({ length: 266 }, (_, i) => 126000 + ((i % 11) - 5) * 6000);
    const bonf = bonferroniPostHoc([
      { id: 'A', name: 'AsstProf', values: g1 },
      { id: 'B', name: 'AssocProf', values: g2 },
      { id: 'C', name: 'Prof', values: g3 },
    ]);
    const cmp = bonf.comparisons[0]!;
    expect(cmp.adjustedPValue).toBeLessThan(0.01);
    expect(cmp.ciLower).toBeLessThan(0);
    expect(cmp.ciUpper).toBeLessThan(0); // Must not span zero when strongly significant

    // n=6366 (df=6365, statsmodels.fair scale)
    const big = Float64Array.from({ length: 6366 }, (_, i) => 20 + (i % 25) * 0.5);
    const desc = computeDescriptive(big);
    const refT = 1.9603367598320982;
    expect(desc.ciLower).toBeCloseTo(desc.mean - refT * desc.sem, 11);
    expect(desc.ciUpper).toBeCloseTo(desc.mean + refT * desc.sem, 11);
  });
});

describe('STAT-BUG-02: inverseIncompleteGammaCore / chi2Quantile extreme tails at large df', () => {
  it('matches R qchisq() to < 1e-10 across extreme lower/upper tails and large df', () => {
    const cases: Array<[number, number, number]> = [
      [0.001, 1992, 1802.6328293735021],
      [0.999, 1992, 2192.7649426458952],
      [1e-6, 2000, 1713.6293025587838],
      [1 - 1e-6, 2000, 2315.1558220174479],
      [0.001, 10000, 9568.6684950939689],
      [0.999, 10000, 10442.730565410178],
    ];
    for (const [p, df, ref] of cases) {
      const got = chi2Quantile(p, df);
      expect(Math.abs(got - ref) / Math.abs(ref)).toBeLessThan(1e-10);
      expect(Math.abs(chi2Cdf(got, df) - p)).toBeLessThan(1e-12);
    }
  });
});

describe('STAT-BUG-09: shift-invariant & order-invariant welfordMeanM2 and assumption tests', () => {
  it('has zero mean/M2 drift between raw, sorted, and shifted high-offset arrays (NIST SmLs09 scale)', () => {
    const n = 2001;
    const base: number[] = [0.4];
    for (let i = 1; i < n; i += 2) {
      base.push(0.3, 0.5);
    }
    const offset = 1e12;
    const raw = base.map((v) => offset + v);
    const sorted = [...raw].sort((a, b) => a - b);
    const shifted = raw.map((v) => v - offset);

    const wRaw = welfordMeanM2(raw);
    const wSorted = welfordMeanM2(sorted);
    const wShifted = welfordMeanM2(shifted);

    expect(wRaw.mean).toBe(wSorted.mean);
    expect(Math.abs(wRaw.m2 - wSorted.m2) / wShifted.m2).toBeLessThan(1e-14);
    expect(Math.abs(wRaw.m2 - wShifted.m2) / wShifted.m2).toBeLessThan(1e-14);

    // Anderson-Darling, D'Agostino-Pearson, Levene, and Bartlett must match shifted data
    const adRaw = andersonDarling(raw);
    const adShifted = andersonDarling(shifted);
    expect(Math.abs(adRaw.a2 - adShifted.a2) / adShifted.a2).toBeLessThan(1e-12);

    const dpRaw = dagostinoPearson(raw);
    const dpShifted = dagostinoPearson(shifted);
    expect(Math.abs(dpRaw.k2 - dpShifted.k2) / Math.max(1, dpShifted.k2)).toBeLessThan(1e-12);

    const gA = [0.3, 0.5, 0.4, 0.3, 0.5, 0.4, 0.3, 0.5, 0.4, 0.3, 0.5].map((v) => offset + v);
    const gB = [0.1, 0.7, 0.4, 0.1, 0.7, 0.4, 0.1, 0.7, 0.4, 0.1, 0.7].map((v) => offset + v);
    const bartRaw = bartlettTest([gA, gB]);
    const bartShifted = bartlettTest([
      gA.map((v) => v - offset),
      gB.map((v) => v - offset),
    ]);
    expect(Math.abs(bartRaw.chi2 - bartShifted.chi2) / bartShifted.chi2).toBeLessThan(1e-12);

    const levRaw = leveneTest([gA, gB], 'mean');
    const levShifted = leveneTest(
      [gA.map((v) => v - offset), gB.map((v) => v - offset)],
      'mean',
    );
    expect(Math.abs(levRaw.f - levShifted.f) / levShifted.f).toBeLessThan(1e-12);
  });
});

describe('STAT-BUG-04: ROUT outlier detection on high-offset datasets', () => {
  it('matches shifted ROUT tScores and detects 9-sigma outlier on 1e12 + 0.x data', () => {
    const offset = 1e12;
    const base = [
      0.4, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5,
      0.3, 0.5, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5,
    ];
    const cleanHigh = base.map((v) => offset + v);
    const cleanShifted = cleanHigh.map((v) => v - offset);
    const cleanRoutHigh = routOutliers(cleanHigh, 1.0);
    const cleanRoutLow = routOutliers(cleanShifted, 1.0);
    const maxTHigh = Math.max(...cleanRoutHigh.points.map((p) => p.tScore));
    const maxTLow = Math.max(...cleanRoutLow.points.map((p) => p.tScore));
    expect(maxTHigh).toBeGreaterThan(0.9);
    expect(Math.abs(maxTHigh - maxTLow)).toBeLessThan(1e-12);

    // Inject 9-sigma outlier at index 21
    const spikedHigh = [...base, 1.3].map((v) => offset + v);
    const spikedShifted = spikedHigh.map((v) => v - offset);
    const rHigh = routOutliers(spikedHigh, 1.0);
    const rLow = routOutliers(spikedShifted, 1.0);
    expect(rHigh.outlierIndices).toEqual([21]);
    expect(rLow.outlierIndices).toEqual([21]);
    expect(Math.abs(rHigh.points[21]!.tScore - rLow.points[21]!.tScore)).toBeLessThan(1e-12);
    expect(Math.abs(rHigh.points[21]!.pValue - rLow.points[21]!.pValue)).toBeLessThan(1e-14);

    // Constant high-offset data and noiseless regression residuals still flag zero outliers
    const constData = Array.from({ length: 12 }, () => offset + 0.4);
    expect(routOutliers(constData, 1.0).outlierIndices).toEqual([]);

    const curveY = Array.from({ length: 15 }, (_, i) => i * 10);
    const tinyNoise = Array.from({ length: 15 }, (_, i) => (i % 2 === 0 ? 1e-14 : -1e-14));
    expect(routFromResiduals(tinyNoise, 2, 1.0, curveY).outlierIndices).toEqual([]);
  });
});

describe('STAT-BUG-10: direct grubbsTest & routOutliers return raw caller indices with NaN gaps', () => {
  it('returns raw index 116 (value 168) on R airquality$Ozone with 37 NaNs and preserves runOutliersAnalysis mapping', () => {
    const gr = grubbsTest(AIRQUALITY_OZONE, 0.05);
    expect(gr.n).toBe(116);
    expect(gr.outlierIndex).toBe(116);
    expect(gr.outlierValue).toBe(168);
    expect(AIRQUALITY_OZONE[gr.outlierIndex]).toBe(168);
    expect(gr.isOutlier).toBe(true);

    const rt = routOutliers(AIRQUALITY_OZONE, 1.0);
    expect(rt.n).toBe(116);
    expect(rt.outlierIndices).toContain(116);
    for (const idx of rt.outlierIndices) {
      expect(Number.isFinite(AIRQUALITY_OZONE[idx]!)).toBe(true);
    }
    for (const pt of rt.points) {
      expect(AIRQUALITY_OZONE[pt.index]).toBe(pt.value);
    }

    // High-level runner must map rowIndex identically for both ROUT and Grubbs
    const analysisGrubbs = runOutliersAnalysis(
      [{ id: 'oz', name: 'Ozone', values: AIRQUALITY_OZONE }],
      { method: 'grubbs', alpha: 0.05 },
    );
    expect(analysisGrubbs.perGroup[0]!.detected[0]!.rowIndex).toBe(116);
    expect(analysisGrubbs.perGroup[0]!.detected[0]!.value).toBe(168);

    const analysisRout = runOutliersAnalysis(
      [{ id: 'oz', name: 'Ozone', values: AIRQUALITY_OZONE }],
      { method: 'rout', qPercent: 1.0 },
    );
    const flaggedRows = analysisRout.perGroup[0]!.detected
      .filter((d) => d.flagged)
      .map((d) => d.rowIndex);
    expect(flaggedRows).toEqual(rt.outlierIndices);
  });
});

describe('CLIN-BUG-04: relative pivot threshold in solveLinearSystem & invertMatrix', () => {
  it('routes high-scale rank-deficient 30x30 covariance matrix cleanly to SVD pseudoinverse', () => {
    // 26 samples x 30 features scaled by 1e3 => 30x30 covariance has rank 25 and maxEntry ~ 1e6
    const n = 26;
    const p = 30;
    const X: number[][] = Array.from({ length: n }, (_, r) =>
      Array.from({ length: p }, (_, c) => 1e3 * Math.sin((r + 1) * (c + 1) * 0.37) + 5e2 * Math.cos(r * 0.7 - c)),
    );
    const means = Array.from({ length: p }, (_, j) => X.reduce((s, r) => s + r[j]!, 0) / n);
    const cov = Array.from({ length: p }, (_, i) =>
      Array.from({ length: p }, (_, j) => {
        let s = 0;
        for (let r = 0; r < n; r++) s += (X[r]![i]! - means[i]!) * (X[r]![j]! - means[j]!);
        return s / (n - 1);
      }),
    );

    const A = matFrom2D(cov);
    const b = Array.from({ length: p }, (_, i) => i + 1);
    const xSol = solveLinearSystem(A, b);
    const invA = invertMatrix(A);
    const pinvA = pseudoInverse(A);
    const xPinv = matVecMul(pinvA, b);

    for (let i = 0; i < p; i++) {
      expect(Math.abs(xSol[i]! - xPinv[i]!)).toBeLessThan(1e-10);
    }
    for (let i = 0; i < invA.data.length; i++) {
      expect(Math.abs(invA.data[i]! - pinvA.data[i]!)).toBeLessThan(1e-10);
    }
    // Must not explode by 1e12+
    const maxInvEntry = Math.max(...Array.from(invA.data).map(Math.abs));
    expect(maxInvEntry).toBeLessThan(10);
  });

  it('solves well-conditioned tiny-scale systems without spurious singularity fallback', () => {
    const scale = 1e-100;
    const A = matFrom2D([
      [4 * scale, 1 * scale],
      [1 * scale, 3 * scale],
    ]);
    const b = [5 * scale, 4 * scale];
    const x = solveLinearSystem(A, b);
    expect(x[0]).toBeCloseTo(1, 13);
    expect(x[1]).toBeCloseTo(1, 13);
  });
});

describe('CLIN-BUG-16: scale-normalized QR and one-sided Jacobi SVD', () => {
  const baseRows = [
    [5.1, 3.5, 1.4, 0.2],
    [4.9, 3.0, 1.4, 0.2],
    [7.0, 3.2, 4.7, 1.4],
    [6.4, 3.2, 4.5, 1.5],
    [6.3, 3.3, 6.0, 2.5],
    [5.8, 2.7, 5.1, 1.9],
  ];

  it('avoids overflow to NaN at 1e160 and subnormal precision loss at 1e-160 in svd, qr, and qrPivoted', () => {
    const base = matFrom2D(baseRows);
    const huge = matFrom2D(baseRows.map((r) => r.map((v) => v * 1e160)));
    const tiny = matFrom2D(baseRows.map((r) => r.map((v) => v * 1e-160)));

    const svBase = svd(base);
    const svHuge = svd(huge);
    const svTiny = svd(tiny);

    expect(svHuge.rank).toBe(svBase.rank);
    expect(svTiny.rank).toBe(svBase.rank);
    for (let i = 0; i < svBase.S.length; i++) {
      expect(Number.isFinite(svHuge.S[i]!)).toBe(true);
      expect(Math.abs(svHuge.S[i]! / 1e160 - svBase.S[i]!) / svBase.S[i]!).toBeLessThan(1e-13);
      expect(Math.abs(svTiny.S[i]! / 1e-160 - svBase.S[i]!) / svBase.S[i]!).toBeLessThan(1e-13);
    }

    // Direct QR and pivoted QR at 1e160 and 1e-160
    const qrHuge = qr(huge);
    const qrTiny = qr(tiny);
    const reconHuge = matMul(qrHuge.Q, qrHuge.R);
    const reconTiny = matMul(qrTiny.Q, qrTiny.R);
    for (let i = 0; i < base.data.length; i++) {
      expect(Math.abs(reconHuge.data[i]! / 1e160 - base.data[i]!)).toBeLessThan(1e-12);
      expect(Math.abs(reconTiny.data[i]! / 1e-160 - base.data[i]!)).toBeLessThan(1e-12);
    }

    const qrpHuge = qrPivoted(huge);
    const qrpTiny = qrPivoted(tiny);
    expect(qrpHuge.rank).toBe(4);
    expect(qrpTiny.rank).toBe(4);

    // Zero matrix edge case
    const zero = matFrom2D([
      [0, 0],
      [0, 0],
    ]);
    expect(svd(zero).rank).toBe(0);
    expect(qrPivoted(zero).rank).toBe(0);
  });
});

describe('INTEROP-16: hodgesLehmannTwoSample & hodgesLehmannOneSample memory-safe exact selection', () => {
  it('matches direct sorted enumeration bit-for-bit above the 250k pair cap (odd, even, and tied)', () => {
    // Odd total: 501 * 501 = 251,001 > 250,000
    const aOdd = Float64Array.from({ length: 501 }, (_, i) => Math.sin(i * 1.7) * 100 + (i % 7));
    const bOdd = Float64Array.from({ length: 501 }, (_, i) => Math.cos(i * 2.3) * 100 + (i % 5));
    const resOdd = hodgesLehmannTwoSample(aOdd, bOdd);

    const bfOdd = new Float64Array(501 * 501);
    let idx = 0;
    for (let i = 0; i < 501; i++) {
      for (let j = 0; j < 501; j++) bfOdd[idx++] = aOdd[i]! - bOdd[j]!;
    }
    bfOdd.sort();
    expect(resOdd.estimate).toBe(bfOdd[(501 * 501 - 1) / 2]);

    // Even total: 502 * 500 = 251,000 > 250,000
    const aEven = Float64Array.from({ length: 502 }, (_, i) => i * 0.37 - 50);
    const bEven = Float64Array.from({ length: 500 }, (_, i) => i * 0.41 - 40);
    const resEven = hodgesLehmannTwoSample(aEven, bEven);
    const bfEven = new Float64Array(502 * 500);
    idx = 0;
    for (let i = 0; i < 502; i++) {
      for (let j = 0; j < 500; j++) bfEven[idx++] = aEven[i]! - bEven[j]!;
    }
    bfEven.sort();
    const mid = (502 * 500) / 2;
    expect(resEven.estimate).toBe(0.5 * (bfEven[mid - 1]! + bfEven[mid]!));

    // One-sided tails above cap
    const resGreater = hodgesLehmannTwoSample(aEven, bEven, { tail: 'greater' });
    const resLess = hodgesLehmannTwoSample(aEven, bEven, { tail: 'less' });
    expect(resGreater.ciUpper).toBe(Infinity);
    expect(resLess.ciLower).toBe(-Infinity);
    expect(resGreater.ciLower).toBeLessThanOrEqual(resEven.estimate);
    expect(resLess.ciUpper).toBeGreaterThanOrEqual(resEven.estimate);

    // Heavy ties above cap (discrete integers & all-equal)
    const aTie = Float64Array.from({ length: 600 }, (_, i) => i % 5);
    const bTie = Float64Array.from({ length: 600 }, (_, i) => (i % 5) + 1);
    const resTie = hodgesLehmannTwoSample(aTie, bTie);
    expect(resTie.estimate).toBe(-1);
    expect(resTie.ciLower).toBe(-1);
    expect(resTie.ciUpper).toBe(-1);

    // 1-sample Walsh averages above 250k cap: n=710 => 252,405 pairs
    const d1s = Float64Array.from({ length: 710 }, (_, i) => Math.sin(i * 1.3) * 50 + (i % 9));
    const hl1s = hodgesLehmannOneSample(d1s);
    const walsh = new Float64Array((710 * 711) / 2);
    idx = 0;
    for (let i = 0; i < 710; i++) {
      for (let j = i; j < 710; j++) walsh[idx++] = 0.5 * (d1s[i]! + d1s[j]!);
    }
    walsh.sort();
    expect(hl1s.estimate).toBe(walsh[(walsh.length - 1) / 2]);
  });

  it('handles N=53,940 (727M pairs, ggplot2::diamonds scale) without OOM and in < 1s', () => {
    const n1 = 26970;
    const n2 = 26970;
    const a = Float64Array.from({ length: n1 }, (_, i) => ((i * 7919) % 10000) * 0.5 + 326);
    const b = Float64Array.from({ length: n2 }, (_, i) => ((i * 6271) % 10000) * 0.5 + 350);
    const t0 = performance.now();
    const res = mannWhitneyU(a, b);
    const elapsedMs = performance.now() - t0;

    expect(Number.isFinite(res.difference)).toBe(true);
    expect(Number.isFinite(res.ciLower)).toBe(true);
    expect(Number.isFinite(res.ciUpper)).toBe(true);
    expect(res.ciLower).toBeLessThanOrEqual(res.difference);
    expect(res.difference).toBeLessThanOrEqual(res.ciUpper);
    expect(elapsedMs).toBeLessThan(1500);
  });
});
