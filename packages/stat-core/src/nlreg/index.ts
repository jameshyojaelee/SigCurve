/**
 * Nonlinear Regression, Profile-Likelihood CIs, Global Shared Fits,
 * Model Comparison, Deming / Passing-Bablok Method Comparison,
 * 43 Built-in Prism-Standard Equations & Safe Custom AST Parser.
 *
 * Pure TypeScript (zero DOM, zero Node builtins, zero `eval`/`Function`).
 */

export {
  BUILTIN_CONSTANTS,
  CustomExpressionError,
  SUPPORTED_FUNCTIONS,
  compileAstEvaluator,
  evaluateAst,
  evaluateExpression,
  extractParameterNames,
  parseExpression,
  tokenizeExpression,
  type AstNode,
  type BinaryOperator,
  type ParsedExpression,
  type Token,
  type TokenKind,
  type UnaryOperator,
} from './custom-ast.js';

export {
  EQUATION_ALIASES,
  EQUATION_CATALOG,
  compileCustomEquation,
  createCustomEquation,
  getEquation,
  invOnePlusPow10,
  invOnePlusPow10PowS,
  isLogConcentrationEquationId,
  listEquations,
  log1pExp,
  prepareLogConcentrationSeries,
  safeExp,
  sigmoid,
  validateLogConcentrationX,
  type CustomEquationSpec,
  type EquationCategory,
  type EquationDefinition,
  type LogConcentrationValidationInput,
  type LogConcentrationValidationResult,
  type ParameterSpec,
  type PreparedLogConcentrationSeries,
} from './equations.js';

export {
  compareLinearSlopesAncova,
  compareModelsAICc,
  compareModelsFTest,
  computeInformationCriteria,
  computeObservationWeights,
  computeRSDR,
  detectCurveOutliersROUT,
  fitGlobalNonlinear,
  fitNonlinear,
  fitNonlinear as fitNonlinearRegression,
  fitSimpleLinearRegression,
  interpolateXFromY,
  interpolateYFromX,
  resolveEquation,
  runLevenbergMarquardt,
  runsTest,
  type AICcComparisonResult,
  type AICcModelSummary,
  type CollinearPair,
  type CurveRoutOutlier,
  type CurveRoutResult,
  type FTestComparisonResult,
  type GlobalDatasetFitSummary,
  type GlobalDatasetInput,
  type GlobalNonlinearFitOptions,
  type GlobalNonlinearFitResult,
  type InterpolatedPoint,
  type LinearAncovaComparison,
  type NonlinearFitOptions,
  type NonlinearFitResult,
  type ParameterConstraint as NlregParameterConstraint,
  type ParameterEstimate,
  type RawLMProblem,
  type RawLMSolution,
  type RobustLossMode as NlregRobustLossMode,
  type RunsTestResult,
  type SimpleLinearResult,
  type WeightingMode as NlregWeightingMode,
} from './optimizer.js';

export {
  computeProfileLikelihoodCIs,
  type ProfileCIStatus,
  type ProfileCurvePoint,
  type ProfileLikelihoodCIOptions,
  type ProfileLikelihoodCIResult,
  type ProfileLikelihoodParameterCI,
} from './profile-ci.js';

export {
  blandAltman,
  demingRegression,
  passingBablokRegression,
  type BlandAltmanOptions,
  type BlandAltmanResult,
  type DemingRegressionOptions,
  type DemingRegressionResult,
  type PassingBablokOptions,
  type PassingBablokResult,
} from './deming.js';

import type { EquationDefinition } from './equations.js';
import {
  compareModelsAICc,
  compareModelsFTest,
  interpolateXFromY,
  interpolateYFromX,
  type AICcComparisonResult,
  type FTestComparisonResult,
  type InterpolatedPoint,
  type NonlinearFitResult,
} from './optimizer.js';

export interface CompareModelsInput {
  readonly nullModel: {
    readonly id?: string;
    readonly name?: string;
    readonly n: number;
    readonly nFreeParams: number;
    readonly ssWeighted: number;
    readonly df: number;
  };
  readonly altModel: {
    readonly id?: string;
    readonly name?: string;
    readonly n: number;
    readonly nFreeParams: number;
    readonly ssWeighted: number;
    readonly df: number;
  };
  readonly method?: 'extra_ss_f' | 'aicc';
  readonly alpha?: number;
}

export interface UnifiedModelComparisonResult {
  readonly method: 'extra_ss_f' | 'aicc';
  readonly preferredModel: 'null' | 'alternative';
  readonly fTest?: FTestComparisonResult;
  readonly aicc: AICcComparisonResult;
  readonly deltaAicc: number;
  readonly probabilityAlternative: number;
  readonly summary: string;
}

/**
 * Unified Prism-style model comparison computing AICc Akaike weights and
 * (for nested models where `dfNull > dfAlt > 0`) the exact extra sum-of-squares F-test.
 */
export function compareModels(input: CompareModelsInput): UnifiedModelComparisonResult {
  const alpha = input.alpha ?? 0.05;
  const nullName = input.nullModel.name ?? 'Simpler (null) model';
  const altName = input.altModel.name ?? 'Complex (alternative) model';
  const aicc = compareModelsAICc([
    {
      id: input.nullModel.id ?? 'null',
      name: nullName,
      n: input.nullModel.n,
      nFreeParams: input.nullModel.nFreeParams,
      ssWeighted: input.nullModel.ssWeighted,
    },
    {
      id: input.altModel.id ?? 'alternative',
      name: altName,
      n: input.altModel.n,
      nFreeParams: input.altModel.nFreeParams,
      ssWeighted: input.altModel.ssWeighted,
    },
  ]);

  const nullSummary = aicc.models[0]!;
  const altSummary = aicc.models[1]!;
  const deltaAicc =
    altSummary.aicc === -Infinity && nullSummary.aicc === -Infinity
      ? 0
      : altSummary.aicc === Infinity && nullSummary.aicc === Infinity
        ? Number.NaN
        : altSummary.aicc - nullSummary.aicc;
  const probabilityAlternative = altSummary.akaikeWeight;

  const canFTest = input.nullModel.df > input.altModel.df && input.altModel.df > 0;
  const method = input.method ?? (canFTest ? 'extra_ss_f' : 'aicc');

  let fTest: FTestComparisonResult | undefined;
  if (canFTest) {
    fTest = compareModelsFTest(
      { name: nullName, ssWeighted: input.nullModel.ssWeighted, df: input.nullModel.df },
      { name: altName, ssWeighted: input.altModel.ssWeighted, df: input.altModel.df },
      alpha,
    );
  }

  const preferredModel: 'null' | 'alternative' =
    method === 'extra_ss_f' && fTest
      ? fTest.preferredModel
      : altSummary.aicc < nullSummary.aicc
        ? 'alternative'
        : 'null';

  const deltaText = Number.isFinite(deltaAicc) ? deltaAicc.toFixed(2) : String(deltaAicc);
  const probText = Number.isFinite(probabilityAlternative)
    ? `${(probabilityAlternative * 100).toFixed(1)}%`
    : 'N/A';
  const summary =
    method === 'extra_ss_f' && fTest
      ? fTest.conclusion
      : `AICc prefers "${preferredModel === 'alternative' ? altName : nullName}" (Delta AICc = ${deltaText}, probability alternative = ${probText}).`;

  return {
    method,
    preferredModel,
    ...(fTest ? { fTest } : {}),
    aicc,
    deltaAicc,
    probabilityAlternative,
    summary,
  };
}

export interface InterpolateUnknownsOptions {
  readonly direction: 'x_from_y' | 'y_from_x';
  readonly values: ArrayLike<number>;
  readonly equation: EquationDefinition | string;
  readonly fit: NonlinearFitResult;
  readonly dataXRange?: readonly [number, number];
  readonly confidenceLevel?: number;
}

/**
 * Unified unknowns interpolation helper dispatching to `interpolateYFromX` or `interpolateXFromY`.
 */
export function interpolateUnknowns(options: InterpolateUnknownsOptions): InterpolatedPoint[] {
  const conf = options.confidenceLevel ?? options.fit.confidenceLevel;
  if (options.direction === 'y_from_x') {
    return interpolateYFromX(options.values, options.equation, options.fit, options.dataXRange, conf);
  }
  const range = options.dataXRange ?? [-12, 12];
  return interpolateXFromY(options.values, options.equation, options.fit, range, conf);
}
