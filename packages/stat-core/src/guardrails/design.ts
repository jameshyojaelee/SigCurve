/**
 * OSI v2 `design.v1` Scientific Design Gate & Pseudoreplication Guard.
 *
 * Enforces:
 * - `source: "inferred_from_filename"` may prefill UI only and NEVER unlocks statistical p-values.
 * - Nested designs (`unitVsCondition: "nested"`) cannot have the same `unitId` across multiple conditions.
 * - Technical replicates (`technicalRepOf` or repeated `unitId` rows inside a condition) must not
 *   inflate biological `n` on flat column analyses.
 * - Crossed designs (`unitVsCondition: "crossed"`) emit guidance when paired/RM structure would be lost.
 */

import type { AnalysisSpec, DataTable, StudyDesign } from '../schema/index.js';

export type DesignValidationCode =
  | 'DESIGN_UNCONFIRMED'
  | 'DESIGN_CROSSED_CONFLICT'
  | 'DESIGN_PSEUDOREPLICATION_REFUSED'
  | 'DESIGN_INSUFFICIENT_UNITS';

export interface StudyDesignSummary {
  readonly experimentalUnit: string;
  readonly unitVsCondition: 'nested' | 'crossed';
  readonly source: 'user_confirmed' | 'inferred_from_filename';
  readonly distinctBiologicalUnits: number;
  readonly biologicalUnitCountByCondition: Record<string, number>;
  readonly technicalSampleCountByCondition: Record<string, number>;
  readonly crossedUnitIds: string[];
  readonly hasTechnicalReplicates: boolean;
}

export interface StudyDesignValidationResult {
  readonly ok: boolean;
  readonly status: 'confirmed' | 'refused';
  readonly code?: DesignValidationCode;
  readonly message?: string;
  readonly warnings: string[];
  readonly biologicalUnitCountByCondition: Record<string, number>;
  readonly technicalSampleCountByCondition: Record<string, number>;
  readonly crossedUnitIds: string[];
  readonly hasTechnicalReplicates: boolean;
  readonly designSummary: StudyDesignSummary;
}

const INFERENTIAL_PVALUE_KINDS = new Set<AnalysisSpec['kind']>([
  'one_sample_test',
  'two_sample_test',
  'one_way_anova',
  'two_way_anova',
  'reml_mixed',
  'nested_model',
  'contingency',
  'survival',
]);

const PAIRED_OR_RM_TWO_SAMPLE_METHODS = new Set([
  'paired_t',
  'ratio_paired_t',
  'wilcoxon_signed_rank',
]);

const PAIRED_OR_RM_ANOVA_METHODS = new Set(['rm_one_way', 'friedman']);

export function isInferentialAnalysisSpec(spec: AnalysisSpec): boolean {
  return INFERENTIAL_PVALUE_KINDS.has(spec.kind);
}

/**
 * Validate an OSI v2 `StudyDesign` (`design.v1`) against a `DataTable` and `AnalysisSpec`
 * prior to emitting inferential p-values.
 */
export function validateStudyDesignForInference(
  design: StudyDesign,
  table: DataTable,
  spec: AnalysisSpec,
): StudyDesignValidationResult {
  const warnings: string[] = [];
  const activeSamples = design.samples.filter((s) => s.role !== 'excluded');

  const unitsByCondition = new Map<string, Set<string>>();
  const samplesByCondition = new Map<string, number>();
  const conditionsByUnit = new Map<string, Set<string>>();
  const sampleCountPerUnitCondition = new Map<string, number>();
  let hasExplicitTechRep = false;

  for (const s of activeSamples) {
    if (s.technicalRepOf) hasExplicitTechRep = true;

    let condUnits = unitsByCondition.get(s.condition);
    if (!condUnits) {
      condUnits = new Set<string>();
      unitsByCondition.set(s.condition, condUnits);
    }
    condUnits.add(s.unitId);

    samplesByCondition.set(s.condition, (samplesByCondition.get(s.condition) ?? 0) + 1);

    let unitConds = conditionsByUnit.get(s.unitId);
    if (!unitConds) {
      unitConds = new Set<string>();
      conditionsByUnit.set(s.unitId, unitConds);
    }
    unitConds.add(s.condition);

    const ucKey = `${s.condition}\u0000${s.unitId}`;
    sampleCountPerUnitCondition.set(ucKey, (sampleCountPerUnitCondition.get(ucKey) ?? 0) + 1);
  }

  const biologicalUnitCountByCondition: Record<string, number> = {};
  const technicalSampleCountByCondition: Record<string, number> = {};
  for (const [cond, units] of unitsByCondition.entries()) {
    biologicalUnitCountByCondition[cond] = units.size;
    technicalSampleCountByCondition[cond] = samplesByCondition.get(cond) ?? 0;
  }

  const crossedUnitIds: string[] = [];
  for (const [unitId, conds] of conditionsByUnit.entries()) {
    if (conds.size > 1) crossedUnitIds.push(unitId);
  }

  let hasRepeatedWithinUnit = false;
  for (const count of sampleCountPerUnitCondition.values()) {
    if (count > 1) {
      hasRepeatedWithinUnit = true;
      break;
    }
  }
  const hasTechnicalReplicates = hasExplicitTechRep || hasRepeatedWithinUnit;
  const designSummary: StudyDesignSummary = {
    experimentalUnit: design.experimentalUnit,
    unitVsCondition: design.unitVsCondition,
    source: design.source,
    distinctBiologicalUnits: conditionsByUnit.size,
    biologicalUnitCountByCondition,
    technicalSampleCountByCondition,
    crossedUnitIds,
    hasTechnicalReplicates,
  };

  const isInferential = isInferentialAnalysisSpec(spec);

  // 1. Filename-inferred designs may prefill UI only and NEVER unlock p-values.
  if (isInferential && design.source === 'inferred_from_filename') {
    return {
      ok: false,
      status: 'refused',
      code: 'DESIGN_UNCONFIRMED',
      message:
        'Refused inferential p-value: experimental design has source="inferred_from_filename". Confirm biological unit/condition assignments (source="user_confirmed") before running hypothesis tests.',
      warnings,
      biologicalUnitCountByCondition,
      technicalSampleCountByCondition,
      crossedUnitIds,
      hasTechnicalReplicates,
      designSummary,
    };
  }

  // 2. Nested designs cannot share the same biological unit across multiple conditions.
  if (design.unitVsCondition === 'nested' && crossedUnitIds.length > 0) {
    return {
      ok: false,
      status: 'refused',
      code: 'DESIGN_CROSSED_CONFLICT',
      message: `Design conflict: unitVsCondition="nested" but biological unit(s) [${crossedUnitIds.slice(0, 5).join(', ')}] appear in multiple conditions. Set unitVsCondition="crossed" and use a paired/RM analysis, or assign distinct biological unit IDs.`,
      warnings,
      biologicalUnitCountByCondition,
      technicalSampleCountByCondition,
      crossedUnitIds,
      hasTechnicalReplicates,
      designSummary,
    };
  }

  // 3. Refuse pseudoreplication whenever technical replicates exist and are analyzed without a hierarchical model
  //    across Column, Grouped (2-way ANOVA), Survival, or Multiple-Variables tables.
  const modelsHierarchicalReplicates =
    spec.kind === 'nested_model' ||
    (spec.kind === 'reml_mixed' && table.kind === 'nested');
  const poolsTechnicalObservations =
    table.kind === 'column' ||
    table.kind === 'grouped' ||
    table.kind === 'survival' ||
    table.kind === 'multiple_variables';

  if (
    isInferential &&
    hasTechnicalReplicates &&
    poolsTechnicalObservations &&
    !modelsHierarchicalReplicates &&
    spec.kind !== 'contingency'
  ) {
    return {
      ok: false,
      status: 'refused',
      code: 'DESIGN_PSEUDOREPLICATION_REFUSED',
      message: `Refused ${spec.kind} on ${table.kind} table with technical replicates: pooling technical observations within ${design.experimentalUnit} biological units inflates biological n (pseudoreplication). Pivot to a NestedTable (by unitId) and run nested_model / hierarchical REML, or aggregate technical replicates to biological unit means first.`,
      warnings,
      biologicalUnitCountByCondition,
      technicalSampleCountByCondition,
      crossedUnitIds,
      hasTechnicalReplicates,
      designSummary,
    };
  }

  // 4. Enforce minimum independent biological units (n_bio >= 2 per condition) on variance/rank inferential tests.
  const requiresMinTwoBioUnits =
    spec.kind === 'one_sample_test' ||
    spec.kind === 'two_sample_test' ||
    spec.kind === 'one_way_anova' ||
    spec.kind === 'two_way_anova' ||
    spec.kind === 'nested_model' ||
    spec.kind === 'reml_mixed' ||
    spec.kind === 'survival';

  if (isInferential && requiresMinTwoBioUnits) {
    const condEntries = Object.entries(biologicalUnitCountByCondition);
    const underReplicated = condEntries.filter(([, nBio]) => nBio < 2);
    if (condEntries.length === 0 || underReplicated.length > 0) {
      const badSummary =
        condEntries.length === 0
          ? 'no non-excluded biological units'
          : underReplicated.map(([c, n]) => `${c} (n_bio = ${n})`).join(', ');
      return {
        ok: false,
        status: 'refused',
        code: 'DESIGN_INSUFFICIENT_UNITS',
        message: `Refused inferential test (${spec.kind}): at least 2 independent ${design.experimentalUnit} biological units per condition are required to estimate within-condition biological variance, but found ${badSummary}.`,
        warnings,
        biologicalUnitCountByCondition,
        technicalSampleCountByCondition,
        crossedUnitIds,
        hasTechnicalReplicates,
        designSummary,
      };
    }

    for (const [cond, nBio] of condEntries) {
      if (nBio === 2) {
        warnings.push(
          `Underpowered biological replication: condition "${cond}" has only n_bio = 2 independent ${design.experimentalUnit} units; variance estimates and inferential power are severely limited.`,
        );
      }
    }
  }

  // 5. Warn if a crossed (paired/RM) design is analyzed with an unpaired test that discards donor pairing.
  if (isInferential && design.unitVsCondition === 'crossed' && crossedUnitIds.length >= 2) {
    if (spec.kind === 'two_sample_test' && !PAIRED_OR_RM_TWO_SAMPLE_METHODS.has(spec.method)) {
      warnings.push(
        `Crossed design has ${crossedUnitIds.length} paired ${design.experimentalUnit} unit(s) across conditions, but "${spec.method}" treats samples as unpaired. Consider paired_t, ratio_paired_t, or wilcoxon_signed_rank to preserve pairing.`,
      );
    } else if (spec.kind === 'one_way_anova' && !PAIRED_OR_RM_ANOVA_METHODS.has(spec.method)) {
      warnings.push(
        `Crossed design has ${crossedUnitIds.length} repeated ${design.experimentalUnit} unit(s) across conditions, but "${spec.method}" ignores subject pairing. Consider rm_one_way, friedman, or reml_mixed.`,
      );
    }
  }

  return {
    ok: true,
    status: 'confirmed',
    warnings,
    biologicalUnitCountByCondition,
    technicalSampleCountByCondition,
    crossedUnitIds,
    hasTechnicalReplicates,
    designSummary,
  };
}
