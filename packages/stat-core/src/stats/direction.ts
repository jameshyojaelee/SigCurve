import type { TailDirection, TwoSampleTestSpec } from '../schema/types.js';

export interface TwoSampleDirection {
  /** What the reported difference (or ratio) is, e.g. "Control - Drug". */
  difference: string;
  /** What a one-sided test looks for, e.g. "Control > Drug". Null for a two-sided test. */
  alternative: string | null;
}

/**
 * Says which way a two-sample test points, in the names of its groups.
 *
 * Unpaired methods compare A with B. The three paired methods subtract A from B,
 * so with the same two groups "greater" means A > B for a Welch test and B > A for a paired one.
 */
export function describeTwoSampleDirection(
  method: TwoSampleTestSpec['method'],
  tail: TailDirection | undefined,
  groupAName: string,
  groupBName: string,
): TwoSampleDirection {
  // Names that are blank or the same on both sides say nothing, so fall back to the picker's labels.
  const distinct = groupAName.trim() !== groupBName.trim();
  const a = (distinct && groupAName.trim()) || 'Group A';
  const b = (distinct && groupBName.trim()) || 'Group B';
  const paired = method === 'paired_t' || method === 'ratio_paired_t' || method === 'wilcoxon_signed_rank';
  const [first, second] = paired ? [b, a] : [a, b];
  return {
    difference: `${first} ${method === 'ratio_paired_t' ? '/' : '-'} ${second}`,
    alternative: tail === 'greater' ? `${first} > ${second}` : tail === 'less' ? `${first} < ${second}` : null,
  };
}
