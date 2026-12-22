/**
 * Links saved bracket edits to live two-sample results.
 *
 * A two-sample comparison has an ID that includes its direction (`two-A-B`). Swapping the groups
 * changes the ID, but it is still a bracket over the same two groups, so its saved position, label
 * and visibility must follow it.
 */

import type {
  AnalysisResult,
  SignificanceBracketOverride,
  TwoSampleTestResult,
} from '../schema/index.js';

type GroupPair = Pick<TwoSampleTestResult, 'groupAId' | 'groupBId'>;

export function twoSampleComparisonId({ groupAId, groupBId }: GroupPair): string {
  return `two-${groupAId}-${groupBId}`;
}

function reversedComparisonId({ groupAId, groupBId }: GroupPair): string {
  return twoSampleComparisonId({ groupAId: groupBId, groupBId: groupAId });
}

/**
 * Order-insensitive key for a group pair. The slice is included because within-row and
 * within-column post-hoc tests repeat the same pair.
 */
export function canonicalBracketPairKey(groupAId: string, groupBId: string, sliceLabel?: string): string {
  const pair = groupAId <= groupBId ? `${groupAId}::${groupBId}` : `${groupBId}::${groupAId}`;
  return sliceLabel ? `${pair}::${sliceLabel}` : pair;
}

export interface TwoSampleBracketLinks {
  /** The saved edit that applies to this result, if there is one. */
  overrideFor(result: TwoSampleTestResult): SignificanceBracketOverride | undefined;
  /** The live result this saved edit belongs to. Undefined for hand-made and unlinked brackets. */
  resultFor(override: SignificanceBracketOverride): TwoSampleTestResult | undefined;
}

/**
 * An edit saved in the result's own direction always wins. An edit saved in the other direction is
 * used only when no live result has that direction, so two one-sided tests of the same pair (A > B
 * and B > A) stay separate.
 */
export function linkTwoSampleBrackets(
  results: readonly AnalysisResult[] | undefined,
  overrides: readonly SignificanceBracketOverride[] | undefined,
): TwoSampleBracketLinks {
  const resultById = new Map<string, TwoSampleTestResult>();
  for (const result of results ?? []) {
    if (result.kind !== 'two_sample_test') continue;
    const id = twoSampleComparisonId(result);
    if (!resultById.has(id)) resultById.set(id, result);
  }
  const resultByReversedId = new Map<string, TwoSampleTestResult>();
  for (const result of resultById.values()) {
    resultByReversedId.set(reversedComparisonId(result), result);
  }
  const overrideById = new Map<string, SignificanceBracketOverride>();
  for (const override of overrides ?? []) {
    overrideById.set(override.comparisonId ?? override.id, override);
  }

  const resultFor = (override: SignificanceBracketOverride): TwoSampleTestResult | undefined => {
    const id = override.comparisonId ?? override.id;
    const exact = resultById.get(id);
    if (exact) return exact;
    const reversed = resultByReversedId.get(id);
    if (!reversed) return undefined;
    // IDs are joined with hyphens and may contain them, so check the stored groups when present.
    // A bracket that was only dragged is saved with blank groups.
    const pair = [reversed.groupAId, reversed.groupBId];
    const isSamePair = [override.groupAId, override.groupBId].every((g) => !g || pair.includes(g));
    return isSamePair ? reversed : undefined;
  };

  return {
    resultFor,
    overrideFor(result) {
      const exact = overrideById.get(twoSampleComparisonId(result));
      if (exact) return exact;
      const reversed = overrideById.get(reversedComparisonId(result));
      const target = reversed && resultFor(reversed);
      return target && twoSampleComparisonId(target) === twoSampleComparisonId(result)
        ? reversed
        : undefined;
    },
  };
}
