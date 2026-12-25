/**
 * Contextual Methodological Guardrails, Algorithm Provenance & Manuscript Methods Paragraph Generator.
 */

export {
  evaluateGuardrails,
  type EvaluateGuardrailsInput,
} from './diagnostics.js';

export {
  isInferentialAnalysisSpec,
  validateStudyDesignForInference,
  type DesignValidationCode,
  type StudyDesignSummary,
  type StudyDesignValidationResult,
} from './design.js';

export {
  generateMethodsParagraph,
  generateWorkspaceMethodsSection,
  type MethodsProseOptions,
} from './methods-prose.js';

export {
  ALGORITHM_REGISTRY,
  getAlgorithmSignature,
  getMethodSignatureForAnalysis,
  getPostHocMethodSignature,
  listAlgorithmRegistry,
  type AlgorithmId,
  type MethodSignature,
  type ParityStatus,
} from './provenance.js';
