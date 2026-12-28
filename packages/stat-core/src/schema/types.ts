/**
 * Canonical `.sigcurve.json` v1.0.0 Schema Types
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Shared source of truth across `@sigcurve/stat-core`, `@sigcurve/stat-data`,
 * `@sigcurve/mcp-server`, `@sigcurve/cli`, and `@sigcurve/web`.
 */

export const SIGCURVE_SCHEMA_VERSION = '1.0.0' as const;
export type SigCurveSchemaVersion = typeof SIGCURVE_SCHEMA_VERSION;

export type MetadataValue = string | number | boolean | null;
export type MetadataMap = Record<string, MetadataValue>;

// ============================================================================
// 1. Non-Destructive Cell Exclusions & Audit Trail
// ============================================================================

export type ExclusionSource = 'manual' | 'rout' | 'grubbs';

export interface CellRef {
  /** Column / series / group / arm / slice ID (or '__x__' for XY X column). */
  columnId: string;
  /** 0-based subcolumn index (replicate index, bio-replicate index for nested, or 0). */
  subcolumnIndex: number;
  /** 0-based row index (or technical observation index for nested tables). */
  rowIndex: number;
}

export interface CellExclusion {
  id: string;
  cellRef: CellRef;
  /** Toggling flips live recomputation without deleting audit history. */
  active: boolean;
  source: ExclusionSource;
  /** Optional algorithmic diagnostic (e.g. "ROUT (Q = 1.0%, residual z = 4.82)"). */
  ruleDetail?: string;
  /** User or algorithm rationale recorded in provenance and Methods Paragraph. */
  reason: string;
  /** ISO-8601 timestamp. */
  timestamp: string;
}

export type CellAnnotationKind = 'left_censored' | 'right_censored' | 'non_numeric';

export type CensorOperator = '<' | '<=' | '>' | '>=';

export interface CellAnnotation {
  cellRef: CellRef;
  /** Original literal cell text preserved verbatim (e.g. "<3.2", "<=0.05", ">100", "BLQ", "ND"). */
  rawText: string;
  kind: CellAnnotationKind;
  /** Comparison operator when rawText encodes a numeric bound (e.g. "<", "<=", ">", ">="). */
  operator?: CensorOperator;
  /** Parsed finite numeric bound when present (e.g. 3.2 for "<3.2"). */
  limit?: number;
}

// ============================================================================
// 2. The 8 Prism-Compatible Data Table Archetypes
// ============================================================================

export type TableKind =
  | 'xy'
  | 'column'
  | 'grouped'
  | 'nested'
  | 'contingency'
  | 'survival'
  | 'parts_of_whole'
  | 'multiple_variables';

export type CellValue = number | null;

export type SubcolumnFormat =
  | 'replicates'
  | 'mean_sd_n'
  | 'mean_sem_n'
  | 'mean_ci_n';

export type XColumnFormat = 'numbers' | 'mean_sd' | 'mean_sem' | 'mean_ci';

/** Concentration / X-axis scale contract for dose-response validation (`P0-SC-7`). */
export type XScaleMode = 'linear' | 'log10';

export type StudyDesignSampleRole =
  | 'test'
  | 'control_baseline'
  | 'control_treatment'
  | 'fmo'
  | 'unstained'
  | 'qc_anchor'
  | 'excluded';

export interface StudyDesignSample {
  sampleId: string;
  unitId: string;
  condition: string;
  batch?: string;
  cage?: string;
  timepoint?: string;
  technicalRepOf?: string;
  role?: StudyDesignSampleRole;
  exclusionReason?: string;
}

/**
 * OSI v2 `design.v1` experimental design contract preventing filename-only inference
 * and pseudoreplication collapse across nested vs. crossed biological units.
 */
export interface StudyDesign {
  schemaVersion?: 'design.v1';
  experimentalUnit: string;
  unitVsCondition: 'nested' | 'crossed';
  source: 'user_confirmed' | 'inferred_from_filename';
  samples: StudyDesignSample[];
}

export interface BaseDataTable {
  id: string;
  name: string;
  kind: TableKind;
  notes?: string;
  sourceFile?: string;
  rowTitles?: string[];
  exclusions: CellExclusion[];
  /** Preserved non-numeric / censored cell text (e.g. "<3.2", ">100", "BLQ", "ND") keyed by CellRef. */
  cellAnnotations?: CellAnnotation[];
  design?: StudyDesign;
  metadata?: MetadataMap;
}

export interface XYSeriesColumn {
  id: string;
  name: string;
  /** Indexed as subcolumns[subcolumnIndex][rowIndex]. */
  subcolumns: CellValue[][];
  subcolumnLabels?: string[];
  color?: string;
}

export interface XYTable extends BaseDataTable {
  kind: 'xy';
  xTitle?: string;
  xUnits?: string;
  /** Optional explicit X scale (`linear` vs `log10`) to prevent double-log or linear-on-log4PL fits. */
  xScale?: XScaleMode;
  xFormat: XColumnFormat;
  xValues: CellValue[];
  /** Optional X error values (SD / SEM / lower CI error) for Deming or X error bars. */
  xError?: CellValue[];
  /** Optional asymmetric upper X error values. */
  xErrorUpper?: CellValue[];
  yTitle?: string;
  yUnits?: string;
  subcolumnFormat: SubcolumnFormat;
  subcolumnCount: number;
  series: XYSeriesColumn[];
}

export interface NumericDataColumn {
  id: string;
  name: string;
  values: CellValue[];
  color?: string;
}

export interface ColumnTable extends BaseDataTable {
  kind: 'column';
  yTitle?: string;
  yUnits?: string;
  /** True when rows represent matched subjects (paired t, 1-way RM ANOVA, Friedman). */
  matchedRows?: boolean;
  columns: NumericDataColumn[];
}

export interface GroupedDataColumn {
  id: string;
  name: string;
  /** Indexed as subcolumns[subcolumnIndex][rowIndex]. */
  subcolumns: CellValue[][];
  subcolumnLabels?: string[];
  color?: string;
}

export interface RepeatedMeasuresConfig {
  rowFactor?: boolean;
  columnFactor?: boolean;
  subjectIds?: string[];
}

export interface GroupedTable extends BaseDataTable {
  kind: 'grouped';
  rowFactorName?: string;
  columnFactorName?: string;
  yTitle?: string;
  yUnits?: string;
  rowLabels: string[];
  subcolumnFormat: SubcolumnFormat;
  subcolumnCount: number;
  repeatedMeasures?: RepeatedMeasuresConfig;
  groups: GroupedDataColumn[];
}

export interface NestedBioReplicate {
  id: string;
  name: string;
  /** Optional shared experiment/donor/batch ID for SuperPlot color matching across groups. */
  batchId?: string;
  /** Technical observations within this biological replicate. */
  values: CellValue[];
}

export interface NestedGroupColumn {
  id: string;
  name: string;
  color?: string;
  replicates: NestedBioReplicate[];
}

export interface NestedTable extends BaseDataTable {
  kind: 'nested';
  yTitle?: string;
  yUnits?: string;
  groupFactorName?: string;
  bioReplicateLabel?: string;
  groups: NestedGroupColumn[];
}

export interface ContingencyColumn {
  id: string;
  name: string;
  counts: CellValue[];
}

export interface ContingencyTable extends BaseDataTable {
  kind: 'contingency';
  rowFactorName?: string;
  columnFactorName?: string;
  rowLabels: string[];
  columns: ContingencyColumn[];
}

/** 1 = event occurred, 0 = right-censored, null = missing. */
export type SurvivalEventStatus = 0 | 1 | null;

export interface SurvivalArmColumn {
  id: string;
  name: string;
  times: CellValue[];
  status: SurvivalEventStatus[];
  color?: string;
}

export interface SurvivalTable extends BaseDataTable {
  kind: 'survival';
  timeTitle?: string;
  timeUnits?: string;
  arms: SurvivalArmColumn[];
}

export interface PartsSlice {
  id: string;
  label: string;
  value: CellValue;
  color?: string;
}

export interface PartsOfWholeTable extends BaseDataTable {
  kind: 'parts_of_whole';
  valueTitle?: string;
  valueUnits?: string;
  slices: PartsSlice[];
}

export type MultiVarColumnKind = 'numeric' | 'categorical' | 'ordinal' | 'id';

export interface MultiVarColumn {
  id: string;
  name: string;
  kind: MultiVarColumnKind;
  units?: string;
  values: (number | string | null)[];
  levels?: string[];
}

export interface MultipleVariablesTable extends BaseDataTable {
  kind: 'multiple_variables';
  columns: MultiVarColumn[];
}

export type DataTable =
  | XYTable
  | ColumnTable
  | GroupedTable
  | NestedTable
  | ContingencyTable
  | SurvivalTable
  | PartsOfWholeTable
  | MultipleVariablesTable;

// ============================================================================
// 3. Reactive Transform Pipeline
// ============================================================================

export type TransformTargetAxis = 'x' | 'y' | 'both' | 'columns';

export interface Log10TransformStep {
  id: string;
  kind: 'log10';
  target: TransformTargetAxis;
  columnIds?: string[];
  offset?: number;
  multiplier?: number;
}

export interface LnTransformStep {
  id: string;
  kind: 'ln';
  target: TransformTargetAxis;
  columnIds?: string[];
  offset?: number;
  multiplier?: number;
}

export interface Normalize0100TransformStep {
  id: string;
  kind: 'normalize_0_100';
  zeroDef: 'smallest_in_series' | 'smallest_overall' | 'first_row' | 'column_mean' | 'constant';
  zeroValue?: number;
  zeroColumnId?: string;
  hundredDef: 'largest_in_series' | 'largest_overall' | 'last_row' | 'column_mean' | 'constant';
  hundredValue?: number;
  hundredColumnId?: string;
  outputScale?: 'percent' | 'fraction';
  columnIds?: string[];
}

export interface BaselineSubtractTransformStep {
  id: string;
  kind: 'baseline_subtract';
  mode: 'subtract' | 'ratio' | 'percent_change';
  baselineSource: 'first_row' | 'row_index' | 'column_mean' | 'constant';
  baselineRowIndex?: number;
  baselineColumnId?: string;
  baselineValue?: number;
  columnIds?: string[];
}

export interface FoldChangeTransformStep {
  id: string;
  kind: 'fold_change';
  controlSource: 'first_column' | 'column_id' | 'first_row' | 'constant';
  controlColumnId?: string;
  controlValue?: number;
  log2Output?: boolean;
  columnIds?: string[];
}

export interface DdCtTransformStep {
  id: string;
  kind: 'ddCt';
  referenceGeneColumnId?: string;
  referenceGeneRowLabel?: string;
  calibratorColumnId?: string;
  calibratorGroupName?: string;
  efficiency?: number;
  outputMode?: 'fold_change' | 'log2_fold_change' | 'delta_ct' | 'delta_delta_ct';
}

export interface PruneRowsTransformStep {
  id: string;
  kind: 'prune_rows';
  mode: 'every_kth' | 'range' | 'drop_missing' | 'x_range';
  step?: number;
  startRow?: number;
  endRow?: number;
  minX?: number;
  maxX?: number;
}

export interface FormulaColTransformStep {
  id: string;
  kind: 'formula_col';
  targetColumnId?: string;
  outputColumnName: string;
  /** Safe recursive-descent AST expression (never evaluated via eval/Function). */
  expression: string;
  variables?: Record<string, string>;
}

export type CensoredSubstitutionRule =
  | 'exclude'
  | 'half_limit'
  | 'limit_div_sqrt2'
  | 'limit'
  | 'zero'
  | 'constant';

export interface HandleCensoredTransformStep {
  id: string;
  kind: 'handle_censored';
  /** Substitution rule for left-censored observations (e.g. `<3.2`, `<=0.5`, `BLQ`, `ND`). */
  leftRule: CensoredSubstitutionRule;
  /** Optional fallback numeric limit (LLOQ/LOD) for bound-less left-censored tokens (e.g. `BLQ`, `ND`) or explicit value when `leftRule === 'constant'`. */
  leftFallbackLimit?: number;
  /** Optional substitution rule for right-censored observations (e.g. `>100`, `>=500`, `OVRFLW`). Default: `'exclude'`. */
  rightRule?: CensoredSubstitutionRule;
  /** Optional fallback numeric limit (ULOQ) for bound-less right-censored tokens (e.g. `OVRFLW`, `ALQ`) or explicit value when `rightRule === 'constant'`. */
  rightFallbackLimit?: number;
  /** Optional column ID filter (omit to apply to all numeric columns). */
  columnIds?: string[];
  /** Whether to also substitute censored X values in XY tables (default: false). */
  includeX?: boolean;
}

export type TransformStep =
  | Log10TransformStep
  | LnTransformStep
  | Normalize0100TransformStep
  | BaselineSubtractTransformStep
  | FoldChangeTransformStep
  | DdCtTransformStep
  | PruneRowsTransformStep
  | FormulaColTransformStep
  | HandleCensoredTransformStep;

export interface TransformNode {
  id: string;
  name: string;
  /** Upstream DataTable.id or TransformNode.id. */
  sourceId: string;
  steps: TransformStep[];
  enabled: boolean;
}

// ============================================================================
// 4. Statistical Analyses, Post-Hoc, REML, Nested, Survival, ROC, PCA & NLReg
// ============================================================================

export type SignificanceStars = 'ns' | '*' | '**' | '***' | '****';

export type PostHocMethod =
  | 'tukey'
  | 'dunnett'
  | 'sidak'
  | 'holm_sidak'
  | 'bonferroni'
  | 'games_howell'
  | 'dunnett_t3'
  | 'dunn'
  | 'bh_fdr'
  | 'bky_fdr';

export type PostHocFamily =
  | 'all_pairs'
  | 'vs_control'
  | 'selected_pairs'
  | 'within_rows'
  | 'within_columns';

export interface PostHocSpec {
  method: PostHocMethod;
  family?: PostHocFamily;
  controlGroupId?: string;
  selectedPairs?: Array<[string, string]>;
  alpha?: number;
  fdrQ?: number;
}

export interface PostHocComparison {
  id: string;
  groupAId: string;
  groupAName: string;
  groupBId: string;
  groupBName: string;
  sliceLabel?: string;
  meanDiff: number;
  se?: number;
  statistic: number;
  statisticName: 'q' | 't' | 'z' | 'D';
  df?: number;
  ciLower?: number;
  ciUpper?: number;
  rawPValue?: number;
  adjustedPValue: number;
  isQValue?: boolean;
  significant: boolean;
  stars: SignificanceStars;
}

export interface PostHocResult {
  method: PostHocMethod;
  family: PostHocFamily;
  alpha: number;
  comparisons: PostHocComparison[];
}

export type SphericityCorrection = 'none' | 'geisser_greenhouse' | 'huynh_feldt';

export type EquationId =
  // Dose-Response
  | 'log_agonist_4pl'
  | 'log_inhibitor_4pl'
  | 'log_agonist_3pl'
  | 'log_inhibitor_3pl'
  | 'log_agonist_4pl_norm'
  | 'log_inhibitor_4pl_norm'
  | 'log_agonist_3pl_norm'
  | 'log_inhibitor_3pl_norm'
  | 'agonist_4pl'
  | 'inhibitor_4pl'
  | 'asymmetric_5pl'
  | 'biphasic_dose_response'
  | 'bell_shaped_dose_response'
  | 'gaddum_schild'
  // Enzyme Kinetics
  | 'michaelis_menten'
  | 'allosteric_sigmoidal'
  | 'competitive_inhibition'
  | 'noncompetitive_inhibition'
  | 'uncompetitive_inhibition'
  | 'mixed_inhibition'
  | 'substrate_inhibition'
  | 'kcat'
  | 'morrison_tight_binding'
  // Receptor Binding
  | 'one_site_specific'
  | 'one_site_total'
  | 'two_site_specific'
  | 'one_site_fit_ki'
  | 'two_site_fit_ki'
  | 'association_kinetics'
  | 'dissociation_kinetics'
  // Exponentials, Growth & Peaks
  | 'one_phase_decay'
  | 'two_phase_decay'
  | 'one_phase_association'
  | 'two_phase_association'
  | 'plateau_then_decay'
  | 'plateau_then_association'
  | 'exponential_growth'
  | 'logistic_growth'
  | 'gompertz_growth'
  | 'richards_growth'
  | 'gaussian_peak'
  | 'lorentzian_peak'
  // Linear, Polynomial & Method Comparison
  | 'linear'
  | 'quadratic'
  | 'cubic'
  | 'deming'
  | 'passing_bablok'
  // Safe Custom AST Equation
  | 'custom';

export type ParameterConstraintMode = 'free' | 'fixed' | 'shared' | 'bounded';

export interface ParameterConstraint {
  mode: ParameterConstraintMode;
  value?: number;
  min?: number;
  max?: number;
  initialGuess?: number;
}

export type WeightingMode = 'none' | '1/Y' | '1/Y2' | '1/X' | '1/X2' | '1/SD2';
export type RobustLossMode = 'none' | 'lorentzian' | 'huber' | 'tukey';
export type ConfidenceIntervalMethod = 'profile_likelihood' | 'asymptotic';

// --- AnalysisSpec Discriminated Union ---

export interface DescriptiveAnalysisSpec {
  kind: 'descriptive';
  alpha?: number;
  ciLevel?: number;
  columnIds?: string[];
}

export type AssumptionTestKind =
  | 'shapiro_wilk'
  | 'dagostino_pearson'
  | 'anderson_darling'
  | 'lognormality'
  | 'brown_forsythe'
  | 'levene'
  | 'bartlett';

export interface AssumptionsAnalysisSpec {
  kind: 'assumptions';
  alpha?: number;
  columnIds?: string[];
  tests?: AssumptionTestKind[];
}

export interface OutliersAnalysisSpec {
  kind: 'outliers';
  method: 'rout' | 'grubbs';
  qPercent?: number;
  alpha?: number;
  columnIds?: string[];
  autoExclude?: boolean;
}

export type TailDirection = 'two_sided' | 'greater' | 'less';

export interface OneSampleTestSpec {
  kind: 'one_sample_test';
  method: 'one_sample_t' | 'wilcoxon_signed_rank';
  hypotheticalMean: number;
  alpha?: number;
  tail?: TailDirection;
  columnIds?: string[];
  continuityCorrection?: boolean;
  zeroHandling?: 'wilcoxon' | 'pratt';
}

export interface TwoSampleTestSpec {
  kind: 'two_sample_test';
  method:
    | 'student_t'
    | 'welch_t'
    | 'paired_t'
    | 'ratio_paired_t'
    | 'mann_whitney'
    | 'wilcoxon_signed_rank';
  groupAId?: string;
  groupBId?: string;
  alpha?: number;
  tail?: TailDirection;
  continuityCorrection?: boolean;
  zeroHandling?: 'wilcoxon' | 'pratt';
}

export interface OneWayAnovaSpec {
  kind: 'one_way_anova';
  method:
    | 'ordinary'
    | 'welch'
    | 'brown_forsythe'
    | 'rm_one_way'
    | 'kruskal_wallis'
    | 'friedman';
  sphericityCorrection?: SphericityCorrection;
  postHoc?: PostHocSpec;
  alpha?: number;
  columnIds?: string[];
}

export interface TwoWayAnovaSpec {
  kind: 'two_way_anova';
  method: 'ordinary_type3' | 'rm_row' | 'rm_column' | 'rm_both';
  sphericityCorrection?: SphericityCorrection;
  postHoc?: PostHocSpec;
  alpha?: number;
}

export interface RemlMixedSpec {
  kind: 'reml_mixed';
  design: 'one_way_rm' | 'two_way_rm_row' | 'two_way_rm_column' | 'two_way_rm_both';
  dfMethod?: 'satterthwaite' | 'geisser_greenhouse';
  postHoc?: PostHocSpec;
  alpha?: number;
}

export interface NestedModelSpec {
  kind: 'nested_model';
  method: 'nested_t' | 'nested_one_way_anova';
  postHoc?: PostHocSpec;
  alpha?: number;
}

export interface ContingencyAnalysisSpec {
  kind: 'contingency';
  method: 'fisher_exact' | 'chi_square' | 'chi_square_trend';
  yatesCorrection?: boolean;
  ciMethod?: 'baptista_pike' | 'woolf';
  alpha?: number;
}

export interface SurvivalAnalysisSpec {
  kind: 'survival';
  comparisonTest?: 'log_rank' | 'gehan_breslow_wilcoxon' | 'log_rank_trend';
  ciType?: 'log_log' | 'asymptotic';
  alpha?: number;
  riskTableTimes?: number[];
  trendScores?: number[];
}

export interface RocCurveTarget {
  id: string;
  name: string;
  controlColumnId: string;
  caseColumnId: string;
}

export interface RocAnalysisSpec {
  kind: 'roc';
  controlColumnId?: string;
  caseColumnId?: string;
  curves?: RocCurveTarget[];
  seMethod?: 'delong' | 'hanley_mcneil';
  direction?: 'higher_is_positive' | 'lower_is_positive' | 'auto';
  alpha?: number;
}

export interface CorrelationAnalysisSpec {
  kind: 'correlation';
  method: 'pearson' | 'spearman' | 'kendall';
  columnIds?: string[];
  fdrAdjust?: boolean;
  alpha?: number;
}

export interface PcaAnalysisSpec {
  kind: 'pca';
  columnIds?: string[];
  standardize?: boolean;
  maxComponents?: number;
  groupColumnId?: string;
}

export interface NonlinearModelComparisonSpec {
  mode: 'null_equation' | 'shared_parameters';
  nullEquationId?: EquationId;
  sharedParams?: string[];
  method?: 'extra_ss_f' | 'aicc';
}

export interface NonlinearRegressionSpec {
  kind: 'nonlinear_regression';
  equationId: EquationId;
  customExpression?: string;
  seriesIds?: string[];
  constraints?: Record<string, ParameterConstraint>;
  weighting?: WeightingMode;
  robustLoss?: RobustLossMode;
  routQPercent?: number;
  ciMethod?: ConfidenceIntervalMethod;
  alpha?: number;
  compareWith?: NonlinearModelComparisonSpec;
  interpolateUnknowns?: {
    direction: 'x_from_y' | 'y_from_x';
    values: number[];
  };
  demingVarianceRatio?: number;
}

export type AnalysisSpec =
  | DescriptiveAnalysisSpec
  | AssumptionsAnalysisSpec
  | OutliersAnalysisSpec
  | OneSampleTestSpec
  | TwoSampleTestSpec
  | OneWayAnovaSpec
  | TwoWayAnovaSpec
  | RemlMixedSpec
  | NestedModelSpec
  | ContingencyAnalysisSpec
  | SurvivalAnalysisSpec
  | RocAnalysisSpec
  | CorrelationAnalysisSpec
  | PcaAnalysisSpec
  | NonlinearRegressionSpec;

export interface AnalysisNode {
  id: string;
  name: string;
  /** Upstream DataTable.id or TransformNode.id. */
  sourceId: string;
  spec: AnalysisSpec;
  enabled: boolean;
}

// --- Algorithm Provenance & Parity Signature ---

export type ParityStatus = 'exact' | 'documented_variant' | 'sigcurve_enhanced';

export interface MethodSignature {
  algorithmId: string;
  displayName: string;
  variant: string;
  formulaSummary: string;
  citation: string;
  rEquivalent: string;
  pythonEquivalent: string;
  prismParityStatus: ParityStatus;
  prismParityNote: string;
  knownDivergences: string[];
}

// --- AnalysisResult Discriminated Union ---

export interface DescriptiveSummary {
  groupId: string;
  groupName: string;
  n: number;
  missing: number;
  excluded: number;
  mean: number;
  sd: number;
  sem: number;
  median: number;
  q1: number;
  q3: number;
  iqr: number;
  min: number;
  max: number;
  ciLower: number;
  ciUpper: number;
  geometricMean?: number | null;
  geometricSdFactor?: number | null;
  cvPercent?: number | null;
  skewness?: number | null;
  kurtosis?: number | null;
}

export interface DescriptiveAnalysisResult {
  kind: 'descriptive';
  alpha: number;
  ciLevel: number;
  groups: DescriptiveSummary[];
  methodSignature?: MethodSignature;
}

export interface GroupAssumptionsResult {
  groupId: string;
  groupName: string;
  n: number;
  shapiroWilk?: { w: number; pValue: number; passed: boolean };
  dagostinoPearson?: { k2: number; pValue: number; passed: boolean };
  andersonDarling?: { a2: number; pValue: number; passed: boolean };
  lognormality?: {
    aiccNormal: number;
    aiccLognormal: number;
    preferred: 'normal' | 'lognormal' | 'indeterminate';
    relativeLikelihood: number;
  };
  qqPoints: Array<{ theoretical: number; observed: number }>;
}

export interface AssumptionsAnalysisResult {
  kind: 'assumptions';
  alpha: number;
  perGroup: GroupAssumptionsResult[];
  homoscedasticity?: {
    brownForsythe?: { f: number; df1: number; df2: number; pValue: number; passed: boolean };
    levene?: { f: number; df1: number; df2: number; pValue: number; passed: boolean };
    bartlett?: { chi2: number; df: number; pValue: number; passed: boolean };
  };
  methodSignature?: MethodSignature;
}

export interface OutliersGroupResult {
  groupId: string;
  groupName: string;
  n: number;
  robustMean?: number;
  rsdr?: number;
  detected: Array<{
    rowIndex: number;
    subcolumnIndex: number;
    value: number;
    score: number;
    pValue: number;
    qValue?: number;
    flagged: boolean;
  }>;
}

export interface OutliersAnalysisResult {
  kind: 'outliers';
  method: 'rout' | 'grubbs';
  qPercent?: number;
  alpha?: number;
  perGroup: OutliersGroupResult[];
  methodSignature?: MethodSignature;
}

export interface OneSampleGroupResult {
  groupId: string;
  groupName: string;
  n: number;
  hypotheticalMean: number;
  sampleEstimate: number;
  difference: number;
  ciLower: number;
  ciUpper: number;
  statistic: number;
  statisticName: 't' | 'W';
  df?: number;
  pValue: number;
  exact?: boolean;
  effectSize: {
    cohensD?: number;
    hedgesG?: number;
    rankBiserialR?: number;
  };
  significant: boolean;
  stars: SignificanceStars;
}

export interface OneSampleTestResult {
  kind: 'one_sample_test';
  method: 'one_sample_t' | 'wilcoxon_signed_rank';
  alpha: number;
  tail: TailDirection;
  results: OneSampleGroupResult[];
  methodSignature?: MethodSignature;
}

export interface TwoSampleTestResult {
  kind: 'two_sample_test';
  method: TwoSampleTestSpec['method'];
  alpha: number;
  tail: TailDirection;
  groupAId: string;
  groupAName: string;
  groupBId: string;
  groupBName: string;
  nA: number;
  nB: number;
  estimateA: number;
  estimateB: number;
  difference: number;
  differenceLabel: string;
  se?: number;
  ciLower: number;
  ciUpper: number;
  statistic: number;
  statisticName: 't' | 'U' | 'W';
  df?: number;
  pValue: number;
  exact?: boolean;
  significant: boolean;
  stars: SignificanceStars;
  effectSize: {
    cohensD?: number;
    hedgesG?: number;
    rankBiserialR?: number;
    geometricMeanRatio?: number;
    geometricCiLower?: number;
    geometricCiUpper?: number;
  };
  fTestVariance?: {
    f: number;
    df1: number;
    df2: number;
    pValue: number;
  };
  methodSignature?: MethodSignature;
}

export interface AnovaTableRow {
  source: string;
  ss: number;
  df: number;
  ms: number;
  f?: number;
  pValue?: number;
  correctedDf?: number;
  correctedPValue?: number;
}

export interface OneWayAnovaResult {
  kind: 'one_way_anova';
  method: OneWayAnovaSpec['method'];
  alpha: number;
  table: AnovaTableRow[];
  omnibus: {
    statistic: number;
    statisticName: 'F' | 'W' | 'H' | 'Q';
    df1: number;
    df2?: number;
    pValue: number;
    significant: boolean;
    stars: SignificanceStars;
  };
  sphericity?: {
    epsilonGG: number;
    epsilonHF: number;
    appliedCorrection: SphericityCorrection;
  };
  effectSize?: {
    etaSquared?: number;
    partialEtaSquared?: number;
    omegaSquared?: number;
    epsilonSquared?: number;
    kendallW?: number;
  };
  groupSummaries: DescriptiveSummary[];
  postHoc?: PostHocResult;
  methodSignature?: MethodSignature;
}

export interface TwoWayAnovaEffect {
  source: 'row_factor' | 'column_factor' | 'interaction' | 'subject' | 'residual';
  label: string;
  ss: number;
  df: number;
  ms: number;
  f?: number;
  pValue?: number;
  partialEtaSquared?: number;
  epsilonGG?: number;
  epsilonHF?: number;
  significant?: boolean;
  stars?: SignificanceStars;
}

export interface TwoWayAnovaResult {
  kind: 'two_way_anova';
  method: TwoWayAnovaSpec['method'];
  alpha: number;
  ssType: 'III' | 'II';
  table: AnovaTableRow[];
  effects: TwoWayAnovaEffect[];
  cellSummaries: Array<{
    rowLabel: string;
    groupId: string;
    groupName: string;
    summary: DescriptiveSummary;
  }>;
  postHoc?: PostHocResult;
  methodSignature?: MethodSignature;
}

export interface RemlMixedResult {
  kind: 'reml_mixed';
  design: RemlMixedSpec['design'];
  dfMethod: 'satterthwaite' | 'geisser_greenhouse';
  alpha: number;
  converged: boolean;
  singularBoundary: boolean;
  iterations: number;
  remlLogLik: number;
  aic: number;
  bic: number;
  varianceComponents: Array<{
    name: string;
    variance: number;
    sd: number;
    percentOfTotal: number;
    atBoundary: boolean;
  }>;
  fixedEffects: Array<{
    source: string;
    f: number;
    dfNum: number;
    dfDen: number;
    pValue: number;
    significant: boolean;
    stars: SignificanceStars;
  }>;
  marginalMeans: Array<{
    id: string;
    label: string;
    estimate: number;
    se: number;
    df: number;
    ciLower: number;
    ciUpper: number;
  }>;
  postHoc?: PostHocResult;
  methodSignature?: MethodSignature;
}

export interface NestedModelResult {
  kind: 'nested_model';
  method: NestedModelSpec['method'];
  alpha: number;
  converged: boolean;
  singularBoundary: boolean;
  betweenBioVariance: number;
  withinTechVariance: number;
  icc: number;
  fixedEffect: {
    statistic: number;
    statisticName: 't' | 'F';
    dfNum: number;
    dfDen: number;
    pValue: number;
    difference?: number;
    se?: number;
    ciLower?: number;
    ciUpper?: number;
    significant: boolean;
    stars: SignificanceStars;
  };
  groupSummaries: Array<{
    groupId: string;
    groupName: string;
    nBioReplicates: number;
    nTechTotal: number;
    bioMeans: Array<{
      replicateId: string;
      replicateName: string;
      batchId?: string;
      mean: number;
      sd: number;
      n: number;
    }>;
    grandMean: number;
    se: number;
    ciLower: number;
    ciUpper: number;
  }>;
  postHoc?: PostHocResult;
  methodSignature?: MethodSignature;
}

export interface IntervalEstimate {
  estimate: number;
  ciLower: number;
  ciUpper: number;
  method?: string;
}

export interface ContingencyAnalysisResult {
  kind: 'contingency';
  method: ContingencyAnalysisSpec['method'];
  alpha: number;
  rows: number;
  cols: number;
  totalN: number;
  statistic?: number;
  df?: number;
  pValue: number;
  exact: boolean;
  significant: boolean;
  stars: SignificanceStars;
  expectedCounts: number[][];
  effectSizes?: {
    oddsRatio?: IntervalEstimate & { method: 'baptista_pike' | 'woolf' };
    relativeRisk?: IntervalEstimate;
    attributableRisk?: IntervalEstimate;
    sensitivity?: IntervalEstimate;
    specificity?: IntervalEstimate;
  };
  methodSignature?: MethodSignature;
}

export interface SurvivalCurvePoint {
  time: number;
  survival: number;
  se: number;
  ciLower: number;
  ciUpper: number;
  atRisk: number;
  events: number;
  censored: number;
}

export interface SurvivalCurveResult {
  armId: string;
  armName: string;
  nTotal: number;
  nEvents: number;
  nCensored: number;
  medianSurvival: number | null;
  medianCiLower: number | null;
  medianCiUpper: number | null;
  points: SurvivalCurvePoint[];
}

export interface SurvivalAnalysisResult {
  kind: 'survival';
  alpha: number;
  comparisonTest: 'log_rank' | 'gehan_breslow_wilcoxon' | 'log_rank_trend';
  curves: SurvivalCurveResult[];
  riskTable: {
    times: number[];
    arms: Array<{
      armId: string;
      armName: string;
      atRisk: number[];
    }>;
  };
  comparison?: {
    test: 'log_rank' | 'gehan_breslow_wilcoxon' | 'log_rank_trend';
    chi2: number;
    df: number;
    pValue: number;
    significant: boolean;
    stars: SignificanceStars;
  };
  hazardRatio?: {
    armAId: string;
    armBId: string;
    mantelHaenszel: { hr: number; ciLower: number; ciUpper: number };
    logRank: { hr: number; ciLower: number; ciUpper: number };
  };
  methodSignature?: MethodSignature;
}

export interface RocCurvePoint {
  threshold: number;
  sensitivity: number;
  specificity: number;
  fpr: number;
  sensCiLower: number;
  sensCiUpper: number;
  specCiLower: number;
  specCiUpper: number;
}

export interface RocCurveResult {
  id: string;
  name: string;
  nControl: number;
  nCase: number;
  auc: number;
  se: number;
  ciLower: number;
  ciUpper: number;
  pValue: number;
  optimalCutoff: {
    threshold: number;
    sensitivity: number;
    specificity: number;
    youdenJ: number;
  };
  points: RocCurvePoint[];
}

export interface RocAnalysisResult {
  kind: 'roc';
  alpha: number;
  seMethod: 'delong' | 'hanley_mcneil';
  curves: RocCurveResult[];
  comparison?: {
    curveAId: string;
    curveBId: string;
    aucDiff: number;
    seDiff: number;
    z: number;
    pValue: number;
    significant: boolean;
    stars: SignificanceStars;
    paired?: boolean;
  };
  methodSignature?: MethodSignature;
}

export interface CorrelationPairResult {
  varAId: string;
  varBId: string;
  varAName: string;
  varBName: string;
  n: number;
  r: number;
  rSquared?: number;
  pValue: number;
  qValue?: number;
  ciLower?: number;
  ciUpper?: number;
  significant: boolean;
  stars: SignificanceStars;
}

export interface CorrelationAnalysisResult {
  kind: 'correlation';
  method: 'pearson' | 'spearman' | 'kendall';
  alpha: number;
  variableIds: string[];
  variableNames: string[];
  rMatrix: (number | null)[][];
  pMatrix: (number | null)[][];
  qMatrix?: (number | null)[][];
  nMatrix: number[][];
  pairs: CorrelationPairResult[];
  methodSignature?: MethodSignature;
}

export interface PcaAnalysisResult {
  kind: 'pca';
  standardize: boolean;
  nSamples: number;
  nVariables: number;
  variableIds: string[];
  variableNames: string[];
  sampleLabels: string[];
  sampleGroups?: (string | null)[];
  eigenvalues: number[];
  varianceExplained: number[];
  cumulativeVariance: number[];
  scores: number[][];
  loadings: number[][];
  methodSignature?: MethodSignature;
}

export type ParameterCiStatus =
  | 'bounded'
  | 'lower_unbounded'
  | 'upper_unbounded'
  | 'unbounded'
  | 'fixed';

export interface FittedParameterResult {
  name: string;
  value: number;
  se: number | null;
  ciLower: number | null;
  ciUpper: number | null;
  ciStatus: ParameterCiStatus;
  constraint: ParameterConstraintMode;
  atBound?: 'none' | 'min' | 'max';
  derived?: boolean;
}

export interface NonlinearFitQualityFlags {
  nonConvergent: boolean;
  ambiguous: boolean;
  illConditioned: boolean;
  zeroDegreesOfFreedom: boolean;
  ec50OutsideDataRange: boolean;
  unboundedParameters: string[];
  wideCIParameters: Array<{
    name: string;
    span: number;
    threshold: number;
    units: 'log10' | 'linear';
  }>;
  parametersAtBound: Array<{ name: string; bound: 'min' | 'max' }>;
  warnings: string[];
}

export interface NonlinearResidualPoint {
  x: number;
  yObserved: number;
  yPredicted: number;
  residual: number;
  weight: number;
  rowIndex: number;
  subcolumnIndex: number;
  outlierFlagged?: boolean;
}

export interface NonlinearSeriesFitResult {
  seriesId: string;
  seriesName: string;
  converged: boolean;
  ambiguous: boolean;
  iterations: number;
  stopReason?: string;
  conditionNumber?: number | null;
  illConditioned?: boolean;
  rank?: number;
  fitQualityFlags?: NonlinearFitQualityFlags;
  nPoints: number;
  nExcluded: number;
  df: number;
  ssr: number;
  syx: number;
  rSquared: number;
  adjustedRSquared: number;
  aicc: number;
  parameters: FittedParameterResult[];
  derivedMetrics?: Record<
    string,
    {
      value: number;
      ciLower?: number | null;
      ciUpper?: number | null;
      ciStatus?: ParameterCiStatus;
      units?: string;
    }
  >;
  covarianceMatrix?: number[][];
  correlationMatrix?: number[][];
  maxOffDiagCorr?: number;
  runsTest?: {
    nRuns: number;
    expectedRuns: number;
    pValue: number;
    deviatesFromModel: boolean;
  };
  residuals: NonlinearResidualPoint[];
  curvePoints: Array<{ x: number; y: number; ciLower?: number; ciUpper?: number }>;
  interpolated?: Array<{
    input: number;
    output: number | null;
    ciLower?: number | null;
    ciUpper?: number | null;
  }>;
}

export interface NonlinearRegressionResult {
  kind: 'nonlinear_regression';
  equationId: EquationId;
  equationName: string;
  equationFormula: string;
  weighting: WeightingMode;
  robustLoss: RobustLossMode;
  ciMethod: ConfidenceIntervalMethod;
  alpha: number;
  isGlobalFit: boolean;
  fits: NonlinearSeriesFitResult[];
  globalFit?: {
    converged: boolean;
    ssr: number;
    df: number;
    rSquared: number;
    aicc: number;
    sharedParameters: string[];
  };
  modelComparison?: {
    preferredModel: 'alternative' | 'null';
    method: 'extra_ss_f' | 'aicc';
    fStatistic?: number;
    dfNum?: number;
    dfDen?: number;
    pValue?: number;
    deltaAicc: number;
    probabilityAlternative: number;
    summary: string;
  };
  methodSignature?: MethodSignature;
}

export type AnalysisResult =
  | DescriptiveAnalysisResult
  | AssumptionsAnalysisResult
  | OutliersAnalysisResult
  | OneSampleTestResult
  | TwoSampleTestResult
  | OneWayAnovaResult
  | TwoWayAnovaResult
  | RemlMixedResult
  | NestedModelResult
  | ContingencyAnalysisResult
  | SurvivalAnalysisResult
  | RocAnalysisResult
  | CorrelationAnalysisResult
  | PcaAnalysisResult
  | NonlinearRegressionResult;

// ============================================================================
// 5. PlotSpec (Default Column/Grouped Style = `points_mean_sd` + Direct Manipulation)
// ============================================================================

export type PlotKind =
  | 'xy'
  | 'column'
  | 'grouped'
  | 'superplot'
  | 'survival'
  | 'roc'
  | 'contingency'
  | 'parts_of_whole'
  | 'heatmap'
  | 'pca_biplot'
  | 'qq';

/**
 * Column/Grouped visual representations.
 * Default MUST be `'points_mean_sd'` (individual data points overlaid on Mean ± SD).
 */
export type ColumnRepresentation =
  | 'points_mean_sd'
  | 'points_mean_sem'
  | 'points_median_iqr'
  | 'bar_points_sd'
  | 'bar_points_sem'
  | 'bar_only'
  | 'box_points'
  | 'violin_points'
  | 'raincloud'
  | 'superplot'
  | 'before_after';

export const DEFAULT_COLUMN_REPRESENTATION: ColumnRepresentation = 'points_mean_sd';

export type ErrorBarStyle = 'sd' | 'sem' | 'ci95' | 'iqr' | 'range' | 'none';

export type PaletteId =
  | 'okabe_ito'
  | 'viridis'
  | 'nature_npg'
  | 'science_aaas'
  | 'lancet'
  | 'prism_classic'
  | 'tol_bright'
  | 'grayscale'
  | 'custom';

export type CvdSimulationMode =
  | 'none'
  | 'protanopia'
  | 'deuteranopia'
  | 'tritanopia'
  | 'achromatopsia';

export type PlotMarkerShape =
  | 'circle'
  | 'square'
  | 'triangle'
  | 'triangle-down'
  | 'diamond'
  | 'cross'
  | 'plus';

/** Interior texture of a bar (and its legend swatch). Omitted means `'solid'`. */
export type BarFillPattern =
  | 'solid'
  | 'open'
  | 'diagonal_right'
  | 'diagonal_left'
  | 'crosshatch'
  | 'horizontal'
  | 'vertical'
  | 'dots';

export type JournalPresetId =
  | 'nature-1col'
  | 'nature-1.5col'
  | 'nature-2col'
  | 'cell-1col'
  | 'cell-2col'
  | 'science-1col'
  | 'science-2col'
  | 'pnas-1col'
  | 'pnas-2col'
  | 'elife-1col'
  | 'elife-2col'
  | 'presentation-16x9'
  | 'custom';

export interface AxisBreakSpec {
  start: number;
  end: number;
  gapMm?: number;
}

export interface AxisSpec {
  title: string;
  scale: 'linear' | 'log10' | 'log2' | 'ln';
  min?: number | null;
  max?: number | null;
  tickStep?: number | null;
  tickFormat?: 'auto' | 'scientific' | 'power10' | 'integer' | 'percent';
  showMinorTicks?: boolean;
  axisBreak?: AxisBreakSpec;
  showGrid?: boolean;
  reverse?: boolean;
}

export interface SignificanceBracketOverride {
  id: string;
  sourceAnalysisId?: string;
  comparisonId?: string;
  groupAId: string;
  groupBId: string;
  sliceLabel?: string;
  labelMode: 'stars' | 'exact_p' | 'both' | 'custom';
  customLabel?: string;
  pValue?: number;
  visible: boolean;
  /** Manual vertical drag offset in mm (auto-stacked when undefined). */
  yMmOffset?: number;
  /** Optional explicit data-space y anchor. */
  yData?: number;
  xShiftMm?: number;
  tipHeightMm?: number;
}

export interface LegendSpec {
  visible: boolean;
  position:
    | 'top_right'
    | 'top_left'
    | 'bottom_right'
    | 'bottom_left'
    | 'outside_right'
    | 'outside_top'
    | 'custom';
  /** Direct-manipulation drag offset in mm. */
  offsetMm?: { x: number; y: number };
  fontSizePt?: number;
  frame?: boolean;
}

export interface PlotAnnotation {
  id: string;
  kind: 'text' | 'callout' | 'arrow' | 'curve_params';
  text: string;
  xMm: number;
  yMm: number;
  anchorSpace?: 'mm' | 'data';
  xData?: number;
  yData?: number;
  targetXMm?: number;
  targetYMm?: number;
  sourceAnalysisId?: string;
  fontSizePt?: number;
  bold?: boolean;
  color?: string;
  boxFill?: string;
  boxStroke?: string;
}

export interface ReferenceLineSpec {
  id: string;
  axis: 'x' | 'y';
  value: number;
  label?: string;
  color?: string;
  dashArray?: string;
  strokeWidthPt?: number;
}

export interface InsetZoomSpec {
  id: string;
  xRange: [number, number];
  yRange: [number, number];
  boxMm: { x: number; y: number; width: number; height: number };
  showConnectors?: boolean;
}

export interface SeriesStyleOverride {
  seriesId: string;
  label?: string;
  color?: string;
  fillOpacity?: number;
  fillPattern?: BarFillPattern;
  symbol?: PlotMarkerShape;
  symbolSizePt?: number;
  lineStyle?: 'solid' | 'dashed' | 'dotted' | 'none';
  lineWidthPt?: number;
  visible?: boolean;
}

export interface SuperPlotOptions {
  showTechDots: boolean;
  techDotOpacity: number;
  techDotSizePt: number;
  bioMeanSizePt: number;
  colorBy: 'batch' | 'group';
  showConnectingLines?: boolean;
}

export interface SurvivalPlotOptions {
  showCensorTicks: boolean;
  showConfidenceBand: boolean;
  showRiskTable: boolean;
  showMedianLines: boolean;
  showLogRankP: boolean;
  showHazardRatio: boolean;
}

export interface PlotSpec {
  id: string;
  name: string;
  title?: string;
  subtitle?: string;
  kind: PlotKind;
  /** Upstream DataTable.id or TransformNode.id. */
  sourceId: string;
  /** Linked AnalysisNode IDs (curve fits, post-hoc brackets, survival, ROC, PCA). */
  analysisIds: string[];
  /** Column / Grouped visual representation; defaults to `'points_mean_sd'`. */
  representation: ColumnRepresentation;
  errorBar: ErrorBarStyle;
  palette: PaletteId;
  customColors?: string[];
  cvdSimulation?: CvdSimulationMode;
  widthMm: number;
  heightMm: number;
  journalPreset?: JournalPresetId;
  fontFamily?: string;
  fontSizePt?: number;
  xAxis: AxisSpec;
  yAxis: AxisSpec;
  showExcludedPoints?: boolean;
  showConfidenceBands?: boolean;
  autoBrackets?: boolean;
  defaultBracketLabelMode?: 'stars' | 'exact_p' | 'both';
  seriesStyles: SeriesStyleOverride[];
  brackets: SignificanceBracketOverride[];
  legend: LegendSpec;
  annotations: PlotAnnotation[];
  referenceLines: ReferenceLineSpec[];
  insets: InsetZoomSpec[];
  superplot?: SuperPlotOptions;
  survival?: SurvivalPlotOptions;
}

// ============================================================================
// 6. Multi-Panel Figure Composer (`LayoutSpec`)
// ============================================================================

export type PanelLabelStyle =
  | 'lowercase-bold'
  | 'uppercase-bold'
  | 'uppercase-regular'
  | 'lowercase-regular'
  | 'none';

export interface LayoutPanel {
  id: string;
  plotId: string;
  /** Auto-assigned (`a, b, c` or `A, B, C`) when omitted. */
  label?: string;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  zIndex?: number;
}

export interface LayoutSpec {
  id: string;
  name: string;
  journalPreset: JournalPresetId;
  widthMm: number;
  heightMm: number;
  marginMm: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  };
  panelLabelStyle: PanelLabelStyle;
  panelLabelFontSizePt: number;
  backgroundColor?: string;
  panels: LayoutPanel[];
  sharedAnnotations?: PlotAnnotation[];
}

// ============================================================================
// 7. Methodological Guardrails, Provenance & Canonical Workspace
// ============================================================================

export type GuardrailSeverity = 'info' | 'warning' | 'critical';

export type GuardrailCode =
  | 'small_n_bar_hides_points'
  | 'suspected_pseudoreplication'
  | 'normality_violation'
  | 'homoscedasticity_violation'
  | 'unbounded_profile_ci'
  | 'collinear_parameters'
  | 'singular_reml_boundary'
  | 'rout_outliers_detected'
  | 'exclusions_active'
  | 'censored_values_present'
  | 'sem_vs_sd_caution'
  | 'low_sample_size'
  | 'ambiguous_fit'
  | 'concentration_scale_warning';

export type GuardrailQuickFixAction =
  | 'set_plot_style'
  | 'convert_to_nested_superplot'
  | 'switch_analysis_method'
  | 'constrain_parameter'
  | 'switch_equation'
  | 'apply_rout_exclusions'
  | 'switch_error_bars';

export interface GuardrailQuickFix {
  id: string;
  label: string;
  actionType: GuardrailQuickFixAction;
  payload: Record<string, unknown>;
}

export interface GuardrailDiagnostic {
  id: string;
  code: GuardrailCode;
  severity: GuardrailSeverity;
  targetType: 'table' | 'analysis' | 'plot' | 'layout' | 'workspace';
  targetId: string;
  title: string;
  message: string;
  citation?: string;
  quickFix?: GuardrailQuickFix;
}

export type ProvenanceActor = 'user' | 'agent' | 'system' | 'importer';

export type ProvenanceScope =
  | 'raw_data'
  | 'exclusion'
  | 'transform'
  | 'analysis'
  | 'styling'
  | 'layout'
  | 'export'
  | 'snapshot'
  | 'metadata'
  | 'unknown';

export type ProvenanceChannel =
  | 'ui'
  | 'ai-patch'
  | 'ai-mcp'
  | 'auto-analyze'
  | 'cli'
  | 'importer'
  | 'handoff';

export interface ProvenanceEntry {
  id: string;
  /** ISO-8601 timestamp. */
  timestamp: string;
  actor: ProvenanceActor;
  action: string;
  targetId?: string;
  summary: string;
  /** Optional explicit mutation scope for AI vs. user data-integrity auditing. */
  scope?: ProvenanceScope;
  /** Optional origin channel (UI, AI patch, MCP client, CLI, etc.). */
  channel?: ProvenanceChannel;
  details?: Record<string, unknown>;
}

export interface ReproducibilityLock {
  schemaVersion: 'sigcurve-repro-lock-v1';
  /** ISO-8601 timestamp when the study snapshot was frozen. */
  lockedAt: string;
  /** SigCurve statistical engine version that produced the locked results. */
  engineVersion: string;
  /** SHA-256 hex digest of canonicalized scientific table data and active exclusions. */
  rawDataSha256: string;
  /** SHA-256 hex digest of canonicalized transforms (`transforms[]`). */
  transformsSha256?: string;
  /** SHA-256 hex digest of canonicalized analysis specifications (`id`, `sourceId`, `enabled`, `spec`). */
  analysisSpecsSha256?: string;
  /** Per-analysis spec SHA-256 digests keyed by analysis ID. */
  analysisSpecDigests?: Record<string, string>;
  /** SHA-256 hex digest of canonicalized computed analysis results. */
  resultsSha256: string;
  /** Per-analysis SHA-256 digests keyed by analysis node ID for drift pinpointing. */
  analysisDigests: Record<string, string>;
  /**
   * Compact canonical numeric summaries per analysis (fitted params, test stats, p-values)
   * enabling cross-JS-engine numeric-equivalence verification (V8 vs JavaScriptCore) when
   * transcendental math ULP differences alter bit-exact hashes.
   */
  numericSummaries?: Record<string, Record<string, number | null>>;
  /** IDs of enabled analyses that errored at lock time (explicitly recorded, never silently verified). */
  erroredAnalysisIds?: string[];
  /** IDs of disabled analyses at lock time. */
  disabledAnalysisIds?: string[];
  /** Count of provenance entries at lock time (excluding the lock entry itself). */
  provenanceCountAtLock?: number;
  /** SHA-256 hex digest of the provenance log prefix at lock time to detect post-lock log deletion/tampering. */
  provenancePrefixSha256?: string;
  /** Optional manuscript / revision note (e.g. "Nature Methods Fig 2 internal review copy"). */
  note?: string;
}

export interface WorkspaceNote {
  id: string;
  title: string;
  body: string;
  constants?: Record<string, string>;
}

export interface ComputedWorkspaceSnapshot {
  evaluatedAt: string;
  engineVersion: string;
  derivedTables: Record<string, DataTable>;
  results: Record<string, AnalysisResult>;
  diagnostics: GuardrailDiagnostic[];
  methodsParagraphs?: Record<string, string>;
}

export interface SigCurveWorkspace {
  schemaVersion: SigCurveSchemaVersion;
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  metadata?: MetadataMap;
  notes?: WorkspaceNote[];
  tables: DataTable[];
  transforms: TransformNode[];
  analyses: AnalysisNode[];
  plots: PlotSpec[];
  layouts: LayoutSpec[];
  provenance: ProvenanceEntry[];
  /** Optional cryptographic snapshot lock for cross-version reproducibility verification. */
  reproducibilityLock?: ReproducibilityLock;
  /** Optional cached DAG output kept strictly separate from raw data for clean Git diffs. */
  computedSnapshot?: ComputedWorkspaceSnapshot;
}
