/**
 * Zod Runtime Validation Schemas for `.sigcurve.json` v1.0.0
 *
 * Mirrors `types.ts` 1-to-1 with compile-time `satisfies z.ZodType<...>` checks.
 */

import { z } from 'zod';
import {
  SIGCURVE_SCHEMA_VERSION,
  type AnalysisNode,
  type AnalysisResult,
  type AnalysisSpec,
  type CellAnnotation,
  type CellExclusion,
  type ComputedWorkspaceSnapshot,
  type DataTable,
  type GuardrailDiagnostic,
  type LayoutSpec,
  type MethodSignature,
  type ParityStatus,
  type PlotSpec,
  type PostHocResult,
  type PostHocSpec,
  type ProvenanceEntry,
  type ReproducibilityLock,
  type SigCurveWorkspace,
  type StudyDesign,
  type TransformNode,
  type TransformStep,
} from './types.js';

export const MetadataValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const MetadataMapSchema = z.record(z.string(), MetadataValueSchema);

export const CellValueSchema = z.number().finite().nullable();

// ============================================================================
// 1. Non-Destructive Cell Exclusions
// ============================================================================

export const ExclusionSourceSchema = z.enum(['manual', 'rout', 'grubbs']);

export const CellRefSchema = z
  .object({
    columnId: z.string().min(1),
    subcolumnIndex: z.number().int().min(0),
    rowIndex: z.number().int().min(0),
  })
  .strict();

export const CellExclusionSchema = z
  .object({
    id: z.string().min(1),
    cellRef: CellRefSchema,
    active: z.boolean(),
    source: ExclusionSourceSchema,
    ruleDetail: z.string().optional(),
    reason: z.string(),
    timestamp: z.string().min(1),
  })
  .strict() satisfies z.ZodType<CellExclusion>;

export const CellAnnotationKindSchema = z.enum([
  'left_censored',
  'right_censored',
  'non_numeric',
]);

export const CensorOperatorSchema = z.enum(['<', '<=', '>', '>=']);

export const CellAnnotationSchema = z
  .object({
    cellRef: CellRefSchema,
    rawText: z.string().min(1),
    kind: CellAnnotationKindSchema,
    operator: CensorOperatorSchema.optional(),
    limit: z.number().finite().optional(),
  })
  .strict() satisfies z.ZodType<CellAnnotation>;

// ============================================================================
// 2. All 8 Data Table Archetypes
// ============================================================================

export const TableKindSchema = z.enum([
  'xy',
  'column',
  'grouped',
  'nested',
  'contingency',
  'survival',
  'parts_of_whole',
  'multiple_variables',
]);

export const SubcolumnFormatSchema = z.enum([
  'replicates',
  'mean_sd_n',
  'mean_sem_n',
  'mean_ci_n',
]);

export const XColumnFormatSchema = z.enum(['numbers', 'mean_sd', 'mean_sem', 'mean_ci']);

export const XScaleModeSchema = z.enum(['linear', 'log10']);

export const StudyDesignSampleRoleSchema = z.enum([
  'test',
  'control_baseline',
  'control_treatment',
  'fmo',
  'unstained',
  'qc_anchor',
  'excluded',
]);

export const StudyDesignSampleSchema = z
  .object({
    sampleId: z.string().min(1).max(128),
    unitId: z.string().min(1).max(128),
    condition: z.string().min(1).max(128),
    batch: z.string().max(128).optional(),
    cage: z.string().max(128).optional(),
    timepoint: z.string().max(128).optional(),
    technicalRepOf: z.string().max(128).optional(),
    role: StudyDesignSampleRoleSchema.optional(),
    exclusionReason: z.string().max(256).optional(),
  })
  .strict();

export const StudyDesignSchema = z
  .object({
    schemaVersion: z.literal('design.v1').optional(),
    experimentalUnit: z.string().min(1).max(128),
    unitVsCondition: z.enum(['nested', 'crossed']),
    source: z.enum(['user_confirmed', 'inferred_from_filename']),
    samples: z.array(StudyDesignSampleSchema).min(1),
  })
  .strict() satisfies z.ZodType<StudyDesign>;

const BaseDataTableShape = {
  id: z.string().min(1),
  name: z.string().min(1),
  notes: z.string().optional(),
  sourceFile: z.string().optional(),
  rowTitles: z.array(z.string()).optional(),
  exclusions: z.array(CellExclusionSchema),
  cellAnnotations: z.array(CellAnnotationSchema).optional(),
  design: StudyDesignSchema.optional(),
  metadata: MetadataMapSchema.optional(),
};

export const XYSeriesColumnSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  subcolumns: z.array(z.array(CellValueSchema)),
  subcolumnLabels: z.array(z.string()).optional(),
  color: z.string().optional(),
});

export const XYTableSchema = z.object({
  ...BaseDataTableShape,
  kind: z.literal('xy'),
  xTitle: z.string().optional(),
  xUnits: z.string().optional(),
  xScale: XScaleModeSchema.optional(),
  xFormat: XColumnFormatSchema,
  xValues: z.array(CellValueSchema),
  xError: z.array(CellValueSchema).optional(),
  xErrorUpper: z.array(CellValueSchema).optional(),
  yTitle: z.string().optional(),
  yUnits: z.string().optional(),
  subcolumnFormat: SubcolumnFormatSchema,
  subcolumnCount: z.number().int().min(1),
  series: z.array(XYSeriesColumnSchema),
});

export const NumericDataColumnSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  values: z.array(CellValueSchema),
  color: z.string().optional(),
});

export const ColumnTableSchema = z.object({
  ...BaseDataTableShape,
  kind: z.literal('column'),
  yTitle: z.string().optional(),
  yUnits: z.string().optional(),
  matchedRows: z.boolean().optional(),
  columns: z.array(NumericDataColumnSchema),
});

export const GroupedDataColumnSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  subcolumns: z.array(z.array(CellValueSchema)),
  subcolumnLabels: z.array(z.string()).optional(),
  color: z.string().optional(),
});

export const RepeatedMeasuresConfigSchema = z.object({
  rowFactor: z.boolean().optional(),
  columnFactor: z.boolean().optional(),
  subjectIds: z.array(z.string()).optional(),
});

export const GroupedTableSchema = z.object({
  ...BaseDataTableShape,
  kind: z.literal('grouped'),
  rowFactorName: z.string().optional(),
  columnFactorName: z.string().optional(),
  yTitle: z.string().optional(),
  yUnits: z.string().optional(),
  rowLabels: z.array(z.string()),
  subcolumnFormat: SubcolumnFormatSchema,
  subcolumnCount: z.number().int().min(1),
  repeatedMeasures: RepeatedMeasuresConfigSchema.optional(),
  groups: z.array(GroupedDataColumnSchema),
});

export const NestedBioReplicateSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  batchId: z.string().optional(),
  values: z.array(CellValueSchema),
});

export const NestedGroupColumnSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  color: z.string().optional(),
  replicates: z.array(NestedBioReplicateSchema),
});

export const NestedTableSchema = z.object({
  ...BaseDataTableShape,
  kind: z.literal('nested'),
  yTitle: z.string().optional(),
  yUnits: z.string().optional(),
  groupFactorName: z.string().optional(),
  bioReplicateLabel: z.string().optional(),
  groups: z.array(NestedGroupColumnSchema),
});

export const ContingencyColumnSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  counts: z.array(CellValueSchema),
});

export const ContingencyTableSchema = z.object({
  ...BaseDataTableShape,
  kind: z.literal('contingency'),
  rowFactorName: z.string().optional(),
  columnFactorName: z.string().optional(),
  rowLabels: z.array(z.string()),
  columns: z.array(ContingencyColumnSchema),
});

export const SurvivalEventStatusSchema = z.union([z.literal(0), z.literal(1), z.null()]);

export const SurvivalArmColumnSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  times: z.array(CellValueSchema),
  status: z.array(SurvivalEventStatusSchema),
  color: z.string().optional(),
});

export const SurvivalTableSchema = z.object({
  ...BaseDataTableShape,
  kind: z.literal('survival'),
  timeTitle: z.string().optional(),
  timeUnits: z.string().optional(),
  arms: z.array(SurvivalArmColumnSchema),
});

export const PartsSliceSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  value: CellValueSchema,
  color: z.string().optional(),
});

export const PartsOfWholeTableSchema = z.object({
  ...BaseDataTableShape,
  kind: z.literal('parts_of_whole'),
  valueTitle: z.string().optional(),
  valueUnits: z.string().optional(),
  slices: z.array(PartsSliceSchema),
});

export const MultiVarColumnSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  kind: z.enum(['numeric', 'categorical', 'ordinal', 'id']),
  units: z.string().optional(),
  values: z.array(z.union([z.number().finite(), z.string(), z.null()])),
  levels: z.array(z.string()).optional(),
});

export const MultipleVariablesTableSchema = z.object({
  ...BaseDataTableShape,
  kind: z.literal('multiple_variables'),
  columns: z.array(MultiVarColumnSchema),
});

export const DataTableSchema = z.discriminatedUnion('kind', [
  XYTableSchema,
  ColumnTableSchema,
  GroupedTableSchema,
  NestedTableSchema,
  ContingencyTableSchema,
  SurvivalTableSchema,
  PartsOfWholeTableSchema,
  MultipleVariablesTableSchema,
]) satisfies z.ZodType<DataTable>;

// ============================================================================
// 3. Transform Pipeline
// ============================================================================

export const TransformTargetAxisSchema = z.enum(['x', 'y', 'both', 'columns']);

export const CensoredSubstitutionRuleSchema = z.enum([
  'exclude',
  'half_limit',
  'limit_div_sqrt2',
  'limit',
  'zero',
  'constant',
]);

export const TransformStepSchema = z.discriminatedUnion('kind', [
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('log10'),
      target: TransformTargetAxisSchema,
      columnIds: z.array(z.string()).optional(),
      offset: z.number().finite().optional(),
      multiplier: z.number().finite().optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('ln'),
      target: TransformTargetAxisSchema,
      columnIds: z.array(z.string()).optional(),
      offset: z.number().finite().optional(),
      multiplier: z.number().finite().optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('normalize_0_100'),
      zeroDef: z.enum([
        'smallest_in_series',
        'smallest_overall',
        'first_row',
        'column_mean',
        'constant',
      ]),
      zeroValue: z.number().finite().optional(),
      zeroColumnId: z.string().optional(),
      hundredDef: z.enum([
        'largest_in_series',
        'largest_overall',
        'last_row',
        'column_mean',
        'constant',
      ]),
      hundredValue: z.number().finite().optional(),
      hundredColumnId: z.string().optional(),
      outputScale: z.enum(['percent', 'fraction']).optional(),
      columnIds: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('baseline_subtract'),
      mode: z.enum(['subtract', 'ratio', 'percent_change']),
      baselineSource: z.enum(['first_row', 'row_index', 'column_mean', 'constant']),
      baselineRowIndex: z.number().int().min(0).optional(),
      baselineColumnId: z.string().optional(),
      baselineValue: z.number().finite().optional(),
      columnIds: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('fold_change'),
      controlSource: z.enum(['first_column', 'column_id', 'first_row', 'constant']),
      controlColumnId: z.string().optional(),
      controlValue: z.number().finite().optional(),
      log2Output: z.boolean().optional(),
      columnIds: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('ddCt'),
      referenceGeneColumnId: z.string().optional(),
      referenceGeneRowLabel: z.string().optional(),
      calibratorColumnId: z.string().optional(),
      calibratorGroupName: z.string().optional(),
      efficiency: z.number().positive().optional(),
      outputMode: z.enum(['fold_change', 'log2_fold_change', 'delta_ct', 'delta_delta_ct']).optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('prune_rows'),
      mode: z.enum(['every_kth', 'range', 'drop_missing', 'x_range']),
      step: z.number().int().min(1).optional(),
      startRow: z.number().int().min(0).optional(),
      endRow: z.number().int().min(0).optional(),
      minX: z.number().finite().optional(),
      maxX: z.number().finite().optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('formula_col'),
      targetColumnId: z.string().optional(),
      outputColumnName: z.string().min(1),
      expression: z.string().min(1),
      variables: z.record(z.string(), z.string()).optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1),
      kind: z.literal('handle_censored'),
      leftRule: CensoredSubstitutionRuleSchema,
      leftFallbackLimit: z.number().finite().optional(),
      rightRule: CensoredSubstitutionRuleSchema.optional(),
      rightFallbackLimit: z.number().finite().optional(),
      columnIds: z.array(z.string()).optional(),
      includeX: z.boolean().optional(),
    })
    .strict(),
]) satisfies z.ZodType<TransformStep>;

export const TransformNodeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sourceId: z.string().min(1),
  steps: z.array(TransformStepSchema),
  enabled: z.boolean(),
}) satisfies z.ZodType<TransformNode>;

// ============================================================================
// 4. Analyses (Specs & Results)
// ============================================================================

export const SignificanceStarsSchema = z.enum(['ns', '*', '**', '***', '****']);

export const PostHocMethodSchema = z.enum([
  'tukey',
  'dunnett',
  'sidak',
  'holm_sidak',
  'bonferroni',
  'games_howell',
  'dunnett_t3',
  'dunn',
  'bh_fdr',
  'bky_fdr',
]);

export const PostHocFamilySchema = z.enum([
  'all_pairs',
  'vs_control',
  'selected_pairs',
  'within_rows',
  'within_columns',
]);

export const PostHocSpecSchema = z
  .object({
    method: PostHocMethodSchema,
    family: PostHocFamilySchema.optional(),
    controlGroupId: z.string().optional(),
    selectedPairs: z.array(z.tuple([z.string(), z.string()])).optional(),
    alpha: z.number().gt(0).lt(1).optional(),
    fdrQ: z.number().gt(0).lt(1).optional(),
  })
  .strict() satisfies z.ZodType<PostHocSpec>;

export const PostHocComparisonSchema = z.object({
  id: z.string().min(1),
  groupAId: z.string(),
  groupAName: z.string(),
  groupBId: z.string(),
  groupBName: z.string(),
  sliceLabel: z.string().optional(),
  meanDiff: z.number(),
  se: z.number().optional(),
  statistic: z.number(),
  statisticName: z.enum(['q', 't', 'z', 'D']),
  df: z.number().optional(),
  ciLower: z.number().optional(),
  ciUpper: z.number().optional(),
  rawPValue: z.number().optional(),
  adjustedPValue: z.number(),
  isQValue: z.boolean().optional(),
  significant: z.boolean(),
  stars: SignificanceStarsSchema,
});

export const PostHocResultSchema = z.object({
  method: PostHocMethodSchema,
  family: PostHocFamilySchema,
  alpha: z.number(),
  comparisons: z.array(PostHocComparisonSchema),
}) satisfies z.ZodType<PostHocResult>;

export const SphericityCorrectionSchema = z.enum([
  'none',
  'geisser_greenhouse',
  'huynh_feldt',
]);

export const EquationIdSchema = z.enum([
  'log_agonist_4pl',
  'log_inhibitor_4pl',
  'log_agonist_3pl',
  'log_inhibitor_3pl',
  'log_agonist_4pl_norm',
  'log_inhibitor_4pl_norm',
  'log_agonist_3pl_norm',
  'log_inhibitor_3pl_norm',
  'agonist_4pl',
  'inhibitor_4pl',
  'asymmetric_5pl',
  'biphasic_dose_response',
  'bell_shaped_dose_response',
  'gaddum_schild',
  'michaelis_menten',
  'allosteric_sigmoidal',
  'competitive_inhibition',
  'noncompetitive_inhibition',
  'uncompetitive_inhibition',
  'mixed_inhibition',
  'substrate_inhibition',
  'kcat',
  'morrison_tight_binding',
  'one_site_specific',
  'one_site_total',
  'two_site_specific',
  'one_site_fit_ki',
  'two_site_fit_ki',
  'association_kinetics',
  'dissociation_kinetics',
  'one_phase_decay',
  'two_phase_decay',
  'one_phase_association',
  'two_phase_association',
  'plateau_then_decay',
  'plateau_then_association',
  'exponential_growth',
  'logistic_growth',
  'gompertz_growth',
  'richards_growth',
  'gaussian_peak',
  'lorentzian_peak',
  'linear',
  'quadratic',
  'cubic',
  'deming',
  'passing_bablok',
  'custom',
]);

export const ParameterConstraintModeSchema = z.enum(['free', 'fixed', 'shared', 'bounded']);

export const ParameterConstraintSchema = z
  .object({
    mode: ParameterConstraintModeSchema,
    value: z.number().finite().optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    initialGuess: z.number().finite().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.mode === 'fixed' && (typeof val.value !== 'number' || !Number.isFinite(val.value))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'ParameterConstraint with mode="fixed" requires a finite numeric "value".',
      });
    }
    if (val.mode === 'bounded') {
      if (val.min === undefined && val.max === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['min'],
          message:
            'ParameterConstraint with mode="bounded" requires at least one of "min" or "max".',
        });
      }
      if (val.min !== undefined && val.max !== undefined && val.min > val.max) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['min'],
          message: `ParameterConstraint min (${val.min}) cannot exceed max (${val.max}).`,
        });
      }
    }
  });

export const WeightingModeSchema = z.enum(['none', '1/Y', '1/Y2', '1/X', '1/X2', '1/SD2']);
export const RobustLossModeSchema = z.enum(['none', 'lorentzian', 'huber', 'tukey']);
export const ConfidenceIntervalMethodSchema = z.enum(['profile_likelihood', 'asymptotic']);
export const TailDirectionSchema = z.enum(['two_sided', 'greater', 'less']);

export const AnalysisSpecSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('descriptive'),
      alpha: z.number().gt(0).lt(1).optional(),
      ciLevel: z.number().gt(0).lt(1).optional(),
      columnIds: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('assumptions'),
      alpha: z.number().gt(0).lt(1).optional(),
      columnIds: z.array(z.string()).optional(),
      tests: z
        .array(
          z.enum([
            'shapiro_wilk',
            'dagostino_pearson',
            'anderson_darling',
            'lognormality',
            'brown_forsythe',
            'levene',
            'bartlett',
          ]),
        )
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('outliers'),
      method: z.enum(['rout', 'grubbs']),
      qPercent: z.number().gt(0).lte(50).optional(),
      alpha: z.number().gt(0).lt(1).optional(),
      columnIds: z.array(z.string()).optional(),
      autoExclude: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('one_sample_test'),
      method: z.enum(['one_sample_t', 'wilcoxon_signed_rank']),
      hypotheticalMean: z.number().finite(),
      alpha: z.number().gt(0).lt(1).optional(),
      tail: TailDirectionSchema.optional(),
      columnIds: z.array(z.string()).optional(),
      continuityCorrection: z.boolean().optional(),
      zeroHandling: z.enum(['wilcoxon', 'pratt']).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('two_sample_test'),
      method: z.enum([
        'student_t',
        'welch_t',
        'paired_t',
        'ratio_paired_t',
        'mann_whitney',
        'wilcoxon_signed_rank',
      ]),
      groupAId: z.string().optional(),
      groupBId: z.string().optional(),
      alpha: z.number().gt(0).lt(1).optional(),
      tail: TailDirectionSchema.optional(),
      continuityCorrection: z.boolean().optional(),
      zeroHandling: z.enum(['wilcoxon', 'pratt']).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('one_way_anova'),
      method: z.enum([
        'ordinary',
        'welch',
        'brown_forsythe',
        'rm_one_way',
        'kruskal_wallis',
        'friedman',
      ]),
      sphericityCorrection: SphericityCorrectionSchema.optional(),
      postHoc: PostHocSpecSchema.optional(),
      alpha: z.number().gt(0).lt(1).optional(),
      columnIds: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('two_way_anova'),
      method: z.enum(['ordinary_type3', 'rm_row', 'rm_column', 'rm_both']),
      sphericityCorrection: SphericityCorrectionSchema.optional(),
      postHoc: PostHocSpecSchema.optional(),
      alpha: z.number().gt(0).lt(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('reml_mixed'),
      design: z.enum(['one_way_rm', 'two_way_rm_row', 'two_way_rm_column', 'two_way_rm_both']),
      dfMethod: z.enum(['satterthwaite', 'geisser_greenhouse']).optional(),
      postHoc: PostHocSpecSchema.optional(),
      alpha: z.number().gt(0).lt(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('nested_model'),
      method: z.enum(['nested_t', 'nested_one_way_anova']),
      postHoc: PostHocSpecSchema.optional(),
      alpha: z.number().gt(0).lt(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('contingency'),
      method: z.enum(['fisher_exact', 'chi_square', 'chi_square_trend']),
      yatesCorrection: z.boolean().optional(),
      ciMethod: z.enum(['baptista_pike', 'woolf']).optional(),
      alpha: z.number().gt(0).lt(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('survival'),
      comparisonTest: z.enum(['log_rank', 'gehan_breslow_wilcoxon', 'log_rank_trend']).optional(),
      ciType: z.enum(['log_log', 'asymptotic']).optional(),
      alpha: z.number().gt(0).lt(1).optional(),
      riskTableTimes: z.array(z.number().finite()).optional(),
      trendScores: z.array(z.number().finite()).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('roc'),
      controlColumnId: z.string().optional(),
      caseColumnId: z.string().optional(),
      curves: z
        .array(
          z
            .object({
              id: z.string().min(1),
              name: z.string(),
              controlColumnId: z.string().min(1),
              caseColumnId: z.string().min(1),
            })
            .strict(),
        )
        .optional(),
      seMethod: z.enum(['delong', 'hanley_mcneil']).optional(),
      direction: z.enum(['higher_is_positive', 'lower_is_positive', 'auto']).optional(),
      alpha: z.number().gt(0).lt(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('correlation'),
      method: z.enum(['pearson', 'spearman', 'kendall']),
      columnIds: z.array(z.string()).optional(),
      fdrAdjust: z.boolean().optional(),
      alpha: z.number().gt(0).lt(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('pca'),
      columnIds: z.array(z.string()).optional(),
      standardize: z.boolean().optional(),
      maxComponents: z.number().int().min(1).optional(),
      groupColumnId: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('nonlinear_regression'),
      equationId: EquationIdSchema,
      customExpression: z.string().optional(),
      seriesIds: z.array(z.string()).optional(),
      constraints: z.record(z.string(), ParameterConstraintSchema).optional(),
      weighting: WeightingModeSchema.optional(),
      robustLoss: RobustLossModeSchema.optional(),
      routQPercent: z.number().gt(0).lte(50).optional(),
      ciMethod: ConfidenceIntervalMethodSchema.optional(),
      alpha: z.number().gt(0).lt(1).optional(),
      compareWith: z
        .object({
          mode: z.enum(['null_equation', 'shared_parameters']),
          nullEquationId: EquationIdSchema.optional(),
          sharedParams: z.array(z.string()).optional(),
          method: z.enum(['extra_ss_f', 'aicc']).optional(),
        })
        .strict()
        .superRefine((val, ctx) => {
          if (val.mode === 'null_equation' && !val.nullEquationId) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['nullEquationId'],
              message: 'compareWith mode="null_equation" requires "nullEquationId".',
            });
          }
          if (
            val.mode === 'shared_parameters' &&
            (!Array.isArray(val.sharedParams) || val.sharedParams.length === 0)
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['sharedParams'],
              message:
                'compareWith mode="shared_parameters" requires a non-empty "sharedParams" array.',
            });
          }
        })
        .optional(),
      interpolateUnknowns: z
        .object({
          direction: z.enum(['x_from_y', 'y_from_x']),
          values: z.array(z.number().finite()),
        })
        .strict()
        .optional(),
      demingVarianceRatio: z.number().positive().optional(),
    })
    .strict(),
]) satisfies z.ZodType<AnalysisSpec>;

export const AnalysisNodeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sourceId: z.string().min(1),
  spec: AnalysisSpecSchema,
  enabled: z.boolean(),
}) satisfies z.ZodType<AnalysisNode>;

// --- AnalysisResult Schemas ---

export const DescriptiveSummarySchema = z.object({
  groupId: z.string(),
  groupName: z.string(),
  n: z.number().int().min(0),
  missing: z.number().int().min(0),
  excluded: z.number().int().min(0),
  mean: z.number(),
  sd: z.number(),
  sem: z.number(),
  median: z.number(),
  q1: z.number(),
  q3: z.number(),
  iqr: z.number(),
  min: z.number(),
  max: z.number(),
  ciLower: z.number(),
  ciUpper: z.number(),
  geometricMean: z.number().nullable().optional(),
  geometricSdFactor: z.number().nullable().optional(),
  cvPercent: z.number().nullable().optional(),
  skewness: z.number().nullable().optional(),
  kurtosis: z.number().nullable().optional(),
});

const AnovaTableRowSchema = z.object({
  source: z.string(),
  ss: z.number(),
  df: z.number(),
  ms: z.number(),
  f: z.number().optional(),
  pValue: z.number().optional(),
  correctedDf: z.number().optional(),
  correctedPValue: z.number().optional(),
});

const IntervalEstimateSchema = z.object({
  estimate: z.number(),
  ciLower: z.number(),
  ciUpper: z.number(),
  method: z.string().optional(),
});

export const ParityStatusSchema = z.enum([
  'exact',
  'documented_variant',
  'sigcurve_enhanced',
]) satisfies z.ZodType<ParityStatus>;

export const MethodSignatureSchema = z.object({
  algorithmId: z.string().min(1),
  displayName: z.string().min(1),
  variant: z.string().min(1),
  formulaSummary: z.string().min(1),
  citation: z.string().min(1),
  rEquivalent: z.string().min(1),
  pythonEquivalent: z.string().min(1),
  prismParityStatus: ParityStatusSchema,
  prismParityNote: z.string().min(1),
  knownDivergences: z.array(z.string()),
}) satisfies z.ZodType<MethodSignature>;

export const AnalysisResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('descriptive'),
    alpha: z.number(),
    ciLevel: z.number(),
    groups: z.array(DescriptiveSummarySchema),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('assumptions'),
    alpha: z.number(),
    perGroup: z.array(
      z.object({
        groupId: z.string(),
        groupName: z.string(),
        n: z.number().int().min(0),
        shapiroWilk: z.object({ w: z.number(), pValue: z.number(), passed: z.boolean() }).optional(),
        dagostinoPearson: z
          .object({ k2: z.number(), pValue: z.number(), passed: z.boolean() })
          .optional(),
        andersonDarling: z
          .object({ a2: z.number(), pValue: z.number(), passed: z.boolean() })
          .optional(),
        lognormality: z
          .object({
            aiccNormal: z.number(),
            aiccLognormal: z.number(),
            preferred: z.enum(['normal', 'lognormal', 'indeterminate']),
            relativeLikelihood: z.number(),
          })
          .optional(),
        qqPoints: z.array(z.object({ theoretical: z.number(), observed: z.number() })),
      }),
    ),
    homoscedasticity: z
      .object({
        brownForsythe: z
          .object({ f: z.number(), df1: z.number(), df2: z.number(), pValue: z.number(), passed: z.boolean() })
          .optional(),
        levene: z
          .object({ f: z.number(), df1: z.number(), df2: z.number(), pValue: z.number(), passed: z.boolean() })
          .optional(),
        bartlett: z
          .object({ chi2: z.number(), df: z.number(), pValue: z.number(), passed: z.boolean() })
          .optional(),
      })
      .optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('outliers'),
    method: z.enum(['rout', 'grubbs']),
    qPercent: z.number().optional(),
    alpha: z.number().optional(),
    perGroup: z.array(
      z.object({
        groupId: z.string(),
        groupName: z.string(),
        n: z.number().int().min(0),
        robustMean: z.number().optional(),
        rsdr: z.number().optional(),
        detected: z.array(
          z.object({
            rowIndex: z.number().int().min(0),
            subcolumnIndex: z.number().int().min(0),
            value: z.number(),
            score: z.number(),
            pValue: z.number(),
            qValue: z.number().optional(),
            flagged: z.boolean(),
          }),
        ),
      }),
    ),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('one_sample_test'),
    method: z.enum(['one_sample_t', 'wilcoxon_signed_rank']),
    alpha: z.number(),
    tail: TailDirectionSchema,
    results: z.array(
      z.object({
        groupId: z.string(),
        groupName: z.string(),
        n: z.number().int().min(0),
        hypotheticalMean: z.number(),
        sampleEstimate: z.number(),
        difference: z.number(),
        ciLower: z.number(),
        ciUpper: z.number(),
        statistic: z.number(),
        statisticName: z.enum(['t', 'W']),
        df: z.number().optional(),
        pValue: z.number(),
        exact: z.boolean().optional(),
        effectSize: z.object({
          cohensD: z.number().optional(),
          hedgesG: z.number().optional(),
          rankBiserialR: z.number().optional(),
        }),
        significant: z.boolean(),
        stars: SignificanceStarsSchema,
      }),
    ),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('two_sample_test'),
    method: z.enum([
      'student_t',
      'welch_t',
      'paired_t',
      'ratio_paired_t',
      'mann_whitney',
      'wilcoxon_signed_rank',
    ]),
    alpha: z.number(),
    tail: TailDirectionSchema,
    groupAId: z.string(),
    groupAName: z.string(),
    groupBId: z.string(),
    groupBName: z.string(),
    nA: z.number().int().min(0),
    nB: z.number().int().min(0),
    estimateA: z.number(),
    estimateB: z.number(),
    difference: z.number(),
    differenceLabel: z.string(),
    se: z.number().optional(),
    ciLower: z.number(),
    ciUpper: z.number(),
    statistic: z.number(),
    statisticName: z.enum(['t', 'U', 'W']),
    df: z.number().optional(),
    pValue: z.number(),
    exact: z.boolean().optional(),
    significant: z.boolean(),
    stars: SignificanceStarsSchema,
    effectSize: z.object({
      cohensD: z.number().optional(),
      hedgesG: z.number().optional(),
      rankBiserialR: z.number().optional(),
      geometricMeanRatio: z.number().optional(),
      geometricCiLower: z.number().optional(),
      geometricCiUpper: z.number().optional(),
    }),
    fTestVariance: z
      .object({ f: z.number(), df1: z.number(), df2: z.number(), pValue: z.number() })
      .optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('one_way_anova'),
    method: z.enum([
      'ordinary',
      'welch',
      'brown_forsythe',
      'rm_one_way',
      'kruskal_wallis',
      'friedman',
    ]),
    alpha: z.number(),
    table: z.array(AnovaTableRowSchema),
    omnibus: z.object({
      statistic: z.number(),
      statisticName: z.enum(['F', 'W', 'H', 'Q']),
      df1: z.number(),
      df2: z.number().optional(),
      pValue: z.number(),
      significant: z.boolean(),
      stars: SignificanceStarsSchema,
    }),
    sphericity: z
      .object({
        epsilonGG: z.number(),
        epsilonHF: z.number(),
        appliedCorrection: SphericityCorrectionSchema,
      })
      .optional(),
    effectSize: z
      .object({
        etaSquared: z.number().optional(),
        partialEtaSquared: z.number().optional(),
        omegaSquared: z.number().optional(),
        epsilonSquared: z.number().optional(),
        kendallW: z.number().optional(),
      })
      .optional(),
    groupSummaries: z.array(DescriptiveSummarySchema),
    postHoc: PostHocResultSchema.optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('two_way_anova'),
    method: z.enum(['ordinary_type3', 'rm_row', 'rm_column', 'rm_both']),
    alpha: z.number(),
    ssType: z.enum(['III', 'II']),
    table: z.array(AnovaTableRowSchema),
    effects: z.array(
      z.object({
        source: z.enum(['row_factor', 'column_factor', 'interaction', 'subject', 'residual']),
        label: z.string(),
        ss: z.number(),
        df: z.number(),
        ms: z.number(),
        f: z.number().optional(),
        pValue: z.number().optional(),
        partialEtaSquared: z.number().optional(),
        epsilonGG: z.number().optional(),
        epsilonHF: z.number().optional(),
        significant: z.boolean().optional(),
        stars: SignificanceStarsSchema.optional(),
      }),
    ),
    cellSummaries: z.array(
      z.object({
        rowLabel: z.string(),
        groupId: z.string(),
        groupName: z.string(),
        summary: DescriptiveSummarySchema,
      }),
    ),
    postHoc: PostHocResultSchema.optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('reml_mixed'),
    design: z.enum(['one_way_rm', 'two_way_rm_row', 'two_way_rm_column', 'two_way_rm_both']),
    dfMethod: z.enum(['satterthwaite', 'geisser_greenhouse']),
    alpha: z.number(),
    converged: z.boolean(),
    singularBoundary: z.boolean(),
    iterations: z.number().int().min(0),
    remlLogLik: z.number(),
    aic: z.number(),
    bic: z.number(),
    varianceComponents: z.array(
      z.object({
        name: z.string(),
        variance: z.number(),
        sd: z.number(),
        percentOfTotal: z.number(),
        atBoundary: z.boolean(),
      }),
    ),
    fixedEffects: z.array(
      z.object({
        source: z.string(),
        f: z.number(),
        dfNum: z.number(),
        dfDen: z.number(),
        pValue: z.number(),
        significant: z.boolean(),
        stars: SignificanceStarsSchema,
      }),
    ),
    marginalMeans: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        estimate: z.number(),
        se: z.number(),
        df: z.number(),
        ciLower: z.number(),
        ciUpper: z.number(),
      }),
    ),
    postHoc: PostHocResultSchema.optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('nested_model'),
    method: z.enum(['nested_t', 'nested_one_way_anova']),
    alpha: z.number(),
    converged: z.boolean(),
    singularBoundary: z.boolean(),
    betweenBioVariance: z.number(),
    withinTechVariance: z.number(),
    icc: z.number(),
    fixedEffect: z.object({
      statistic: z.number(),
      statisticName: z.enum(['t', 'F']),
      dfNum: z.number(),
      dfDen: z.number(),
      pValue: z.number(),
      difference: z.number().optional(),
      se: z.number().optional(),
      ciLower: z.number().optional(),
      ciUpper: z.number().optional(),
      significant: z.boolean(),
      stars: SignificanceStarsSchema,
    }),
    groupSummaries: z.array(
      z.object({
        groupId: z.string(),
        groupName: z.string(),
        nBioReplicates: z.number().int().min(0),
        nTechTotal: z.number().int().min(0),
        bioMeans: z.array(
          z.object({
            replicateId: z.string(),
            replicateName: z.string(),
            batchId: z.string().optional(),
            mean: z.number(),
            sd: z.number(),
            n: z.number().int().min(0),
          }),
        ),
        grandMean: z.number(),
        se: z.number(),
        ciLower: z.number(),
        ciUpper: z.number(),
      }),
    ),
    postHoc: PostHocResultSchema.optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('contingency'),
    method: z.enum(['fisher_exact', 'chi_square', 'chi_square_trend']),
    alpha: z.number(),
    rows: z.number().int().min(1),
    cols: z.number().int().min(1),
    totalN: z.number().int().min(0),
    statistic: z.number().optional(),
    df: z.number().optional(),
    pValue: z.number(),
    exact: z.boolean(),
    significant: z.boolean(),
    stars: SignificanceStarsSchema,
    expectedCounts: z.array(z.array(z.number())),
    effectSizes: z
      .object({
        oddsRatio: IntervalEstimateSchema.extend({
          method: z.enum(['baptista_pike', 'woolf']),
        }).optional(),
        relativeRisk: IntervalEstimateSchema.optional(),
        attributableRisk: IntervalEstimateSchema.optional(),
        sensitivity: IntervalEstimateSchema.optional(),
        specificity: IntervalEstimateSchema.optional(),
      })
      .optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('survival'),
    alpha: z.number(),
    comparisonTest: z.enum(['log_rank', 'gehan_breslow_wilcoxon', 'log_rank_trend']),
    curves: z.array(
      z.object({
        armId: z.string(),
        armName: z.string(),
        nTotal: z.number().int().min(0),
        nEvents: z.number().int().min(0),
        nCensored: z.number().int().min(0),
        medianSurvival: z.number().nullable(),
        medianCiLower: z.number().nullable(),
        medianCiUpper: z.number().nullable(),
        points: z.array(
          z.object({
            time: z.number(),
            survival: z.number(),
            se: z.number(),
            ciLower: z.number(),
            ciUpper: z.number(),
            atRisk: z.number().int().min(0),
            events: z.number().int().min(0),
            censored: z.number().int().min(0),
          }),
        ),
      }),
    ),
    riskTable: z.object({
      times: z.array(z.number()),
      arms: z.array(
        z.object({
          armId: z.string(),
          armName: z.string(),
          atRisk: z.array(z.number().int().min(0)),
        }),
      ),
    }),
    comparison: z
      .object({
        test: z.enum(['log_rank', 'gehan_breslow_wilcoxon', 'log_rank_trend']),
        chi2: z.number(),
        df: z.number(),
        pValue: z.number(),
        significant: z.boolean(),
        stars: SignificanceStarsSchema,
      })
      .optional(),
    hazardRatio: z
      .object({
        armAId: z.string(),
        armBId: z.string(),
        mantelHaenszel: z.object({ hr: z.number(), ciLower: z.number(), ciUpper: z.number() }),
        logRank: z.object({ hr: z.number(), ciLower: z.number(), ciUpper: z.number() }),
      })
      .optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('roc'),
    alpha: z.number(),
    seMethod: z.enum(['delong', 'hanley_mcneil']),
    curves: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        nControl: z.number().int().min(0),
        nCase: z.number().int().min(0),
        auc: z.number(),
        se: z.number(),
        ciLower: z.number(),
        ciUpper: z.number(),
        pValue: z.number(),
        optimalCutoff: z.object({
          threshold: z.number(),
          sensitivity: z.number(),
          specificity: z.number(),
          youdenJ: z.number(),
        }),
        points: z.array(
          z.object({
            threshold: z.number(),
            sensitivity: z.number(),
            specificity: z.number(),
            fpr: z.number(),
            sensCiLower: z.number(),
            sensCiUpper: z.number(),
            specCiLower: z.number(),
            specCiUpper: z.number(),
          }),
        ),
      }),
    ),
    comparison: z
      .object({
        curveAId: z.string(),
        curveBId: z.string(),
        aucDiff: z.number(),
        seDiff: z.number(),
        z: z.number(),
        pValue: z.number(),
        significant: z.boolean(),
        stars: SignificanceStarsSchema,
        paired: z.boolean().optional(),
      })
      .optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('correlation'),
    method: z.enum(['pearson', 'spearman', 'kendall']),
    alpha: z.number(),
    variableIds: z.array(z.string()),
    variableNames: z.array(z.string()),
    rMatrix: z.array(z.array(z.number().nullable())),
    pMatrix: z.array(z.array(z.number().nullable())),
    qMatrix: z.array(z.array(z.number().nullable())).optional(),
    nMatrix: z.array(z.array(z.number().int().min(0))),
    pairs: z.array(
      z.object({
        varAId: z.string(),
        varBId: z.string(),
        varAName: z.string(),
        varBName: z.string(),
        n: z.number().int().min(0),
        r: z.number(),
        rSquared: z.number().optional(),
        pValue: z.number(),
        qValue: z.number().optional(),
        ciLower: z.number().optional(),
        ciUpper: z.number().optional(),
        significant: z.boolean(),
        stars: SignificanceStarsSchema,
      }),
    ),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('pca'),
    standardize: z.boolean(),
    nSamples: z.number().int().min(0),
    nVariables: z.number().int().min(0),
    variableIds: z.array(z.string()),
    variableNames: z.array(z.string()),
    sampleLabels: z.array(z.string()),
    sampleGroups: z.array(z.string().nullable()).optional(),
    eigenvalues: z.array(z.number()),
    varianceExplained: z.array(z.number()),
    cumulativeVariance: z.array(z.number()),
    scores: z.array(z.array(z.number())),
    loadings: z.array(z.array(z.number())),
    methodSignature: MethodSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('nonlinear_regression'),
    equationId: EquationIdSchema,
    equationName: z.string(),
    equationFormula: z.string(),
    weighting: WeightingModeSchema,
    robustLoss: RobustLossModeSchema,
    ciMethod: ConfidenceIntervalMethodSchema,
    alpha: z.number(),
    isGlobalFit: z.boolean(),
    fits: z.array(
      z.object({
        seriesId: z.string(),
        seriesName: z.string(),
        converged: z.boolean(),
        ambiguous: z.boolean(),
        iterations: z.number().int().min(0),
        stopReason: z.string().optional(),
        conditionNumber: z.number().nullable().optional(),
        illConditioned: z.boolean().optional(),
        rank: z.number().int().min(0).optional(),
        fitQualityFlags: z
          .object({
            nonConvergent: z.boolean(),
            ambiguous: z.boolean(),
            illConditioned: z.boolean(),
            zeroDegreesOfFreedom: z.boolean(),
            ec50OutsideDataRange: z.boolean(),
            unboundedParameters: z.array(z.string()),
            wideCIParameters: z.array(
              z.object({
                name: z.string(),
                span: z.number(),
                threshold: z.number(),
                units: z.enum(['log10', 'linear']),
              }),
            ),
            parametersAtBound: z.array(
              z.object({
                name: z.string(),
                bound: z.enum(['min', 'max']),
              }),
            ),
            warnings: z.array(z.string()),
          })
          .optional(),
        nPoints: z.number().int().min(0),
        nExcluded: z.number().int().min(0),
        df: z.number(),
        ssr: z.number(),
        syx: z.number(),
        rSquared: z.number(),
        adjustedRSquared: z.number(),
        aicc: z.number(),
        parameters: z.array(
          z.object({
            name: z.string(),
            value: z.number(),
            se: z.number().nullable(),
            ciLower: z.number().nullable(),
            ciUpper: z.number().nullable(),
            ciStatus: z.enum([
              'bounded',
              'lower_unbounded',
              'upper_unbounded',
              'unbounded',
              'fixed',
            ]),
            constraint: ParameterConstraintModeSchema,
            atBound: z.enum(['none', 'min', 'max']).optional(),
            derived: z.boolean().optional(),
          }),
        ),
        derivedMetrics: z
          .record(
            z.string(),
            z.object({
              value: z.number(),
              ciLower: z.number().nullable().optional(),
              ciUpper: z.number().nullable().optional(),
              ciStatus: z
                .enum(['bounded', 'lower_unbounded', 'upper_unbounded', 'unbounded', 'fixed'])
                .optional(),
              units: z.string().optional(),
            }),
          )
          .optional(),
        covarianceMatrix: z.array(z.array(z.number())).optional(),
        correlationMatrix: z.array(z.array(z.number())).optional(),
        maxOffDiagCorr: z.number().optional(),
        runsTest: z
          .object({
            nRuns: z.number().int(),
            expectedRuns: z.number(),
            pValue: z.number(),
            deviatesFromModel: z.boolean(),
          })
          .optional(),
        residuals: z.array(
          z.object({
            x: z.number(),
            yObserved: z.number(),
            yPredicted: z.number(),
            residual: z.number(),
            weight: z.number(),
            rowIndex: z.number().int().min(0),
            subcolumnIndex: z.number().int().min(0),
            outlierFlagged: z.boolean().optional(),
          }),
        ),
        curvePoints: z.array(
          z.object({
            x: z.number(),
            y: z.number(),
            ciLower: z.number().optional(),
            ciUpper: z.number().optional(),
          }),
        ),
        interpolated: z
          .array(
            z.object({
              input: z.number(),
              output: z.number().nullable(),
              ciLower: z.number().nullable().optional(),
              ciUpper: z.number().nullable().optional(),
            }),
          )
          .optional(),
      }),
    ),
    globalFit: z
      .object({
        converged: z.boolean(),
        ssr: z.number(),
        df: z.number(),
        rSquared: z.number(),
        aicc: z.number(),
        sharedParameters: z.array(z.string()),
      })
      .optional(),
    modelComparison: z
      .object({
        preferredModel: z.enum(['alternative', 'null']),
        method: z.enum(['extra_ss_f', 'aicc']),
        fStatistic: z.number().optional(),
        dfNum: z.number().optional(),
        dfDen: z.number().optional(),
        pValue: z.number().optional(),
        deltaAicc: z.number(),
        probabilityAlternative: z.number(),
        summary: z.string(),
      })
      .optional(),
    methodSignature: MethodSignatureSchema.optional(),
  }),
]) satisfies z.ZodType<AnalysisResult>;

// ============================================================================
// 5. PlotSpec & LayoutSpec
// ============================================================================

export const PlotKindSchema = z.enum([
  'xy',
  'column',
  'grouped',
  'superplot',
  'survival',
  'roc',
  'contingency',
  'parts_of_whole',
  'heatmap',
  'pca_biplot',
  'qq',
]);

export const ColumnRepresentationSchema = z.enum([
  'points_mean_sd',
  'points_mean_sem',
  'points_median_iqr',
  'bar_points_sd',
  'bar_points_sem',
  'bar_only',
  'box_points',
  'violin_points',
  'raincloud',
  'superplot',
  'before_after',
]);

export const ErrorBarStyleSchema = z.enum(['sd', 'sem', 'ci95', 'iqr', 'range', 'none']);

export const PaletteIdSchema = z.enum([
  'okabe_ito',
  'viridis',
  'nature_npg',
  'science_aaas',
  'lancet',
  'prism_classic',
  'tol_bright',
  'grayscale',
  'custom',
]);

export const CvdSimulationModeSchema = z.enum([
  'none',
  'protanopia',
  'deuteranopia',
  'tritanopia',
  'achromatopsia',
]);

export const PlotMarkerShapeSchema = z.enum([
  'circle',
  'square',
  'triangle',
  'triangle-down',
  'diamond',
  'cross',
  'plus',
]);

export const BarFillPatternSchema = z.enum([
  'solid',
  'open',
  'diagonal_right',
  'diagonal_left',
  'crosshatch',
  'horizontal',
  'vertical',
  'dots',
]);

export const JournalPresetIdSchema = z.enum([
  'nature-1col',
  'nature-1.5col',
  'nature-2col',
  'cell-1col',
  'cell-2col',
  'science-1col',
  'science-2col',
  'pnas-1col',
  'pnas-2col',
  'elife-1col',
  'elife-2col',
  'presentation-16x9',
  'custom',
]);

export const AxisSpecSchema = z.object({
  title: z.string(),
  scale: z.enum(['linear', 'log10', 'log2', 'ln']),
  min: z.number().finite().nullable().optional(),
  max: z.number().finite().nullable().optional(),
  tickStep: z.number().positive().nullable().optional(),
  tickFormat: z.enum(['auto', 'scientific', 'power10', 'integer', 'percent']).optional(),
  showMinorTicks: z.boolean().optional(),
  axisBreak: z
    .object({
      start: z.number().finite(),
      end: z.number().finite(),
      gapMm: z.number().positive().optional(),
    })
    .optional(),
  showGrid: z.boolean().optional(),
  reverse: z.boolean().optional(),
});

export const SignificanceBracketOverrideSchema = z.object({
  id: z.string().min(1),
  sourceAnalysisId: z.string().optional(),
  comparisonId: z.string().optional(),
  groupAId: z.string(),
  groupBId: z.string(),
  sliceLabel: z.string().optional(),
  labelMode: z.enum(['stars', 'exact_p', 'both', 'custom']),
  customLabel: z.string().optional(),
  pValue: z.number().optional(),
  visible: z.boolean(),
  yMmOffset: z.number().finite().optional(),
  yData: z.number().finite().optional(),
  xShiftMm: z.number().finite().optional(),
  tipHeightMm: z.number().positive().optional(),
});

export const LegendSpecSchema = z.object({
  visible: z.boolean(),
  position: z.enum([
    'top_right',
    'top_left',
    'bottom_right',
    'bottom_left',
    'outside_right',
    'outside_top',
    'custom',
  ]),
  offsetMm: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
  fontSizePt: z.number().positive().optional(),
  frame: z.boolean().optional(),
});

export const PlotAnnotationSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['text', 'callout', 'arrow', 'curve_params']),
  text: z.string(),
  xMm: z.number().finite(),
  yMm: z.number().finite(),
  anchorSpace: z.enum(['mm', 'data']).optional(),
  xData: z.number().finite().optional(),
  yData: z.number().finite().optional(),
  targetXMm: z.number().finite().optional(),
  targetYMm: z.number().finite().optional(),
  sourceAnalysisId: z.string().optional(),
  fontSizePt: z.number().positive().optional(),
  bold: z.boolean().optional(),
  color: z.string().optional(),
  boxFill: z.string().optional(),
  boxStroke: z.string().optional(),
});

export const ReferenceLineSpecSchema = z.object({
  id: z.string().min(1),
  axis: z.enum(['x', 'y']),
  value: z.number().finite(),
  label: z.string().optional(),
  color: z.string().optional(),
  dashArray: z.string().optional(),
  strokeWidthPt: z.number().positive().optional(),
});

export const InsetZoomSpecSchema = z.object({
  id: z.string().min(1),
  xRange: z.tuple([z.number().finite(), z.number().finite()]),
  yRange: z.tuple([z.number().finite(), z.number().finite()]),
  boxMm: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  showConnectors: z.boolean().optional(),
});

export const SeriesStyleOverrideSchema = z.object({
  seriesId: z.string().min(1),
  label: z.string().optional(),
  color: z.string().optional(),
  fillOpacity: z.number().min(0).max(1).optional(),
  fillPattern: BarFillPatternSchema.optional(),
  symbol: PlotMarkerShapeSchema.optional(),
  symbolSizePt: z.number().positive().optional(),
  lineStyle: z.enum(['solid', 'dashed', 'dotted', 'none']).optional(),
  lineWidthPt: z.number().min(0).optional(),
  visible: z.boolean().optional(),
});

export const PlotSpecSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  kind: PlotKindSchema,
  sourceId: z.string().min(1),
  analysisIds: z.array(z.string()),
  representation: ColumnRepresentationSchema,
  errorBar: ErrorBarStyleSchema,
  palette: PaletteIdSchema,
  customColors: z.array(z.string()).optional(),
  cvdSimulation: CvdSimulationModeSchema.optional(),
  widthMm: z.number().positive(),
  heightMm: z.number().positive(),
  journalPreset: JournalPresetIdSchema.optional(),
  fontFamily: z.string().optional(),
  fontSizePt: z.number().positive().optional(),
  xAxis: AxisSpecSchema,
  yAxis: AxisSpecSchema,
  showExcludedPoints: z.boolean().optional(),
  showConfidenceBands: z.boolean().optional(),
  autoBrackets: z.boolean().optional(),
  defaultBracketLabelMode: z.enum(['stars', 'exact_p', 'both']).optional(),
  seriesStyles: z.array(SeriesStyleOverrideSchema),
  brackets: z.array(SignificanceBracketOverrideSchema),
  legend: LegendSpecSchema,
  annotations: z.array(PlotAnnotationSchema),
  referenceLines: z.array(ReferenceLineSpecSchema),
  insets: z.array(InsetZoomSpecSchema),
  superplot: z
    .object({
      showTechDots: z.boolean(),
      techDotOpacity: z.number().min(0).max(1),
      techDotSizePt: z.number().positive(),
      bioMeanSizePt: z.number().positive(),
      colorBy: z.enum(['batch', 'group']),
      showConnectingLines: z.boolean().optional(),
    })
    .optional(),
  survival: z
    .object({
      showCensorTicks: z.boolean(),
      showConfidenceBand: z.boolean(),
      showRiskTable: z.boolean(),
      showMedianLines: z.boolean(),
      showLogRankP: z.boolean(),
      showHazardRatio: z.boolean(),
    })
    .optional(),
}) satisfies z.ZodType<PlotSpec>;

export const PanelLabelStyleSchema = z.enum([
  'lowercase-bold',
  'uppercase-bold',
  'uppercase-regular',
  'lowercase-regular',
  'none',
]);

export const LayoutPanelSchema = z
  .object({
    id: z.string().min(1),
    plotId: z.string().min(1),
    label: z.string().optional(),
    xMm: z.number().finite(),
    yMm: z.number().finite(),
    widthMm: z.number().positive(),
    heightMm: z.number().positive(),
    zIndex: z.number().int().optional(),
  })
  .strict();

export const LayoutSpecSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  journalPreset: JournalPresetIdSchema,
  widthMm: z.number().positive(),
  heightMm: z.number().positive(),
  marginMm: z.object({
    top: z.number().min(0),
    right: z.number().min(0),
    bottom: z.number().min(0),
    left: z.number().min(0),
  }),
  panelLabelStyle: PanelLabelStyleSchema,
  panelLabelFontSizePt: z.number().positive(),
  backgroundColor: z.string().optional(),
  panels: z.array(LayoutPanelSchema),
  sharedAnnotations: z.array(PlotAnnotationSchema).optional(),
}) satisfies z.ZodType<LayoutSpec>;

// ============================================================================
// 6. Guardrails, Provenance & Workspace Root
// ============================================================================

export const GuardrailDiagnosticSchema = z.object({
  id: z.string().min(1),
  code: z.enum([
    'small_n_bar_hides_points',
    'suspected_pseudoreplication',
    'normality_violation',
    'homoscedasticity_violation',
    'unbounded_profile_ci',
    'collinear_parameters',
    'singular_reml_boundary',
    'rout_outliers_detected',
    'exclusions_active',
    'censored_values_present',
    'sem_vs_sd_caution',
    'low_sample_size',
    'ambiguous_fit',
    'concentration_scale_warning',
  ]),
  severity: z.enum(['info', 'warning', 'critical']),
  targetType: z.enum(['table', 'analysis', 'plot', 'layout', 'workspace']),
  targetId: z.string().min(1),
  title: z.string(),
  message: z.string(),
  citation: z.string().optional(),
  quickFix: z
    .object({
      id: z.string().min(1),
      label: z.string(),
      actionType: z.enum([
        'set_plot_style',
        'convert_to_nested_superplot',
        'switch_analysis_method',
        'constrain_parameter',
        'switch_equation',
        'apply_rout_exclusions',
        'switch_error_bars',
      ]),
      payload: z.record(z.string(), z.unknown()),
    })
    .optional(),
}) satisfies z.ZodType<GuardrailDiagnostic>;

export const ProvenanceScopeSchema = z.enum([
  'raw_data',
  'exclusion',
  'transform',
  'analysis',
  'styling',
  'layout',
  'export',
  'snapshot',
  'metadata',
  'unknown',
]);

export const ProvenanceChannelSchema = z.enum([
  'ui',
  'ai-patch',
  'ai-mcp',
  'auto-analyze',
  'cli',
  'importer',
  'handoff',
]);

export const ProvenanceEntrySchema = z.object({
  id: z.string().min(1),
  timestamp: z.string().min(1),
  actor: z.enum(['user', 'agent', 'system', 'importer']),
  action: z.string().min(1),
  targetId: z.string().optional(),
  summary: z.string(),
  scope: ProvenanceScopeSchema.optional(),
  channel: ProvenanceChannelSchema.optional(),
  details: z.record(z.string(), z.unknown()).optional(),
}) satisfies z.ZodType<ProvenanceEntry>;

const SHA256_HEX_SCHEMA = z.string().regex(/^[0-9a-f]{64}$/);
const RESERVED_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeDigestRecordSchema() {
  return z
    .record(z.string().min(1).max(200), SHA256_HEX_SCHEMA)
    .refine(
      (obj) => {
        const keys = Object.keys(obj);
        return keys.length <= 500 && keys.every((k) => !RESERVED_RECORD_KEYS.has(k));
      },
      { message: 'Invalid or oversized digest map in reproducibilityLock' },
    );
}

const NumericSummaryMapSchema = z
  .record(
    z.string().min(1).max(200),
    z
      .record(z.string().min(1).max(200), z.number().nullable())
      .refine((inner) => Object.keys(inner).length <= 500, {
        message: 'Oversized numeric summary entry in reproducibilityLock',
      }),
  )
  .refine(
    (obj) => {
      const keys = Object.keys(obj);
      return keys.length <= 500 && keys.every((k) => !RESERVED_RECORD_KEYS.has(k));
    },
    { message: 'Invalid or oversized numericSummaries in reproducibilityLock' },
  );

export const ReproducibilityLockSchema = z
  .object({
    schemaVersion: z.literal('sigcurve-repro-lock-v1'),
    lockedAt: z
      .string()
      .min(1)
      .max(64)
      .refine((s) => !Number.isNaN(Date.parse(s)), { message: 'lockedAt must be a valid ISO timestamp' }),
    engineVersion: z.string().min(1).max(64),
    rawDataSha256: SHA256_HEX_SCHEMA,
    transformsSha256: SHA256_HEX_SCHEMA.optional(),
    analysisSpecsSha256: SHA256_HEX_SCHEMA.optional(),
    analysisSpecDigests: safeDigestRecordSchema().optional(),
    resultsSha256: SHA256_HEX_SCHEMA,
    analysisDigests: safeDigestRecordSchema(),
    numericSummaries: NumericSummaryMapSchema.optional(),
    erroredAnalysisIds: z.array(z.string().min(1).max(200)).max(500).optional(),
    disabledAnalysisIds: z.array(z.string().min(1).max(200)).max(500).optional(),
    provenanceCountAtLock: z.number().int().min(0).max(100000).optional(),
    provenancePrefixSha256: SHA256_HEX_SCHEMA.optional(),
    note: z.string().max(500).optional(),
  })
  .strict() satisfies z.ZodType<ReproducibilityLock>;

export const WorkspaceNoteSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  body: z.string(),
  constants: z.record(z.string(), z.string()).optional(),
});

export const ComputedWorkspaceSnapshotSchema = z.object({
  evaluatedAt: z.string().min(1),
  engineVersion: z.string().min(1),
  derivedTables: z.record(z.string(), DataTableSchema),
  results: z.record(z.string(), AnalysisResultSchema),
  diagnostics: z.array(GuardrailDiagnosticSchema),
  methodsParagraphs: z.record(z.string(), z.string()).optional(),
}) satisfies z.ZodType<ComputedWorkspaceSnapshot>;

export const SigCurveWorkspaceSchema = z.object({
  schemaVersion: z.literal(SIGCURVE_SCHEMA_VERSION),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  metadata: MetadataMapSchema.optional(),
  notes: z.array(WorkspaceNoteSchema).optional(),
  tables: z.array(DataTableSchema),
  transforms: z.array(TransformNodeSchema),
  analyses: z.array(AnalysisNodeSchema),
  plots: z.array(PlotSpecSchema),
  layouts: z.array(LayoutSpecSchema),
  provenance: z.array(ProvenanceEntrySchema),
  reproducibilityLock: ReproducibilityLockSchema.optional(),
  computedSnapshot: ComputedWorkspaceSnapshotSchema.optional(),
}) satisfies z.ZodType<SigCurveWorkspace>;
