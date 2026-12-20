import { describe, expect, it } from 'vitest';
import { fisherExact2x2 } from '../src/index.js';

describe('Fisher exact probability ordering', () => {
  it('includes the other equally likely table after exchanging the columns', () => {
    // With equal column totals, 0, 1, 7 and 8 successes are at least as extreme as 7.
    const choose = (n: number, k: number) => {
      let value = 1n;
      for (let i = 1; i <= k; i++) value = value * BigInt(n - k + i) / BigInt(i);
      return value;
    };
    const expected = Number(2n * (choose(1120, 8) + 1120n * choose(1120, 7))) / Number(choose(2240, 8));
    const a = fisherExact2x2(7, 1, 1113, 1119);
    const b = fisherExact2x2(1, 7, 1119, 1113);
    expect(a.pValue).toBeCloseTo(expected, 13);
    expect(b.pValue).toBeCloseTo(expected, 13);
    expect(a.pLess).toBeCloseTo(b.pGreater, 13);
    expect(a.pGreater).toBeCloseTo(b.pLess, 13);
  });

  it('includes both adjacent modes even with unequal margins', () => {
    expect(fisherExact2x2(248, 332, 498, 663).pValue).toBe(1);
    expect(fisherExact2x2(249, 331, 497, 664).pValue).toBe(1);
  });

  it('preserves a small tail and excludes the more likely opposite endpoint', () => {
    // For row 1 of size one, only the observed table is this unlikely.
    const r = fisherExact2x2(1, 0, 0, 999999);
    expect(r.pValue).toBeCloseTo(1e-6, 17);
    expect(r.pGreater).toBeCloseTo(1e-6, 17);
    expect(r.pLess).toBe(1);
  });

  it('excludes a strictly more likely table even when the probabilities nearly tie', () => {
    // The mirror is strictly more probable in either orientation.
    const expected = 1e12 / (2e12 + 1);
    expect(fisherExact2x2(1, 0, 999999999999, 1000000000001).pValue).toBeCloseTo(expected, 14);
    expect(fisherExact2x2(0, 1, 1000000000001, 999999999999).pValue).toBeCloseTo(expected, 14);
    expect(fisherExact2x2(1, 999999999999, 0, 1000000000001).pValue).toBeCloseTo(expected, 14);
    expect(fisherExact2x2(0, 1000000000001, 1, 999999999999).pValue).toBeCloseTo(expected, 14);
    // Here the weights of k = 0 and k = 2 differ by only two after cancellation.
    const nonAdjacent = fisherExact2x2(2, 1, 1336138, 2314262);
    expect(nonAdjacent.pValue).toBeCloseTo(0.30384743768705874, 14);
  });

  it('does not turn rounded subnormal weights into artificial ties', () => {
    // For equal margins the two-sided tail is twice the sum of
    // C(50000,k)^2 / C(100000,50000) from zero through the observed count.
    const tiny = fisherExact2x2(22000, 28000, 28000, 22000);
    expect(Math.abs(tiny.pValue - 9.5590241e-316)).toBeLessThanOrEqual(Number.MIN_VALUE);
    const belowRange = fisherExact2x2(21500, 28500, 28500, 21500);
    expect(belowRange).toMatchObject({ pValue: 0, pLess: 0, pGreater: 1 });
  });

  it('refuses a total outside safe integer arithmetic', () => {
    expect(() => fisherExact2x2(Number.MAX_SAFE_INTEGER, 1, 1, 0)).toThrow();
    expect(() => fisherExact2x2(Infinity, 2, 1, 0)).toThrow();
  });

  it('returns one for all three tails on a singleton support', () => {
    expect(fisherExact2x2(0, 0, 5, 6)).toMatchObject({ pLess: 1, pGreater: 1, pValue: 1 });
  });
});
