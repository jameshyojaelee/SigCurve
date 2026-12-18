/**
 * Deterministic Local Agentic Science Engine Barrel.
 *
 * Zero DOM, zero Node builtins, zero `eval`, 100% pure deterministic TypeScript.
 * - `autoAnalyzeTable`: automatic assumption-aware statistical & curve-fit selection + PlotSpec
 * - `auditStudyIntegrity` & `applyAllSafeIntegrityFixes`: Reviewer #2 10-point integrity audit
 * - `proposeFigureCritique` & `applyPlotPatch`: SceneGraph bounding-box visual critic
 * - `parseNaturalLanguageIntent`: 100% offline wet-lab natural-language command parser
 */

export {
  autoAnalyzeTable,
  type AutoAnalyzeInspection,
  type AutoAnalyzeOptions,
  type AutoAnalyzeResult,
  type RejectedAlternative,
} from './auto-analyze.js';

export {
  applyAllSafeIntegrityFixes,
  auditStudyIntegrity,
  type IntegrityCategory,
  type IntegrityCriterionSummary,
  type IntegrityGrade,
  type IntegrityIssue,
  type IntegritySeverity,
  type SafeIntegrityFixesResult,
  type StudyIntegrityAudit,
} from './peer-review.js';

export {
  applyPlotPatch,
  proposeFigureCritique,
  type FigureCritiqueIssue,
  type FigureCritiqueResult,
  type FigureCritiqueSeverity,
} from './figure-critic.js';

export {
  parseNaturalLanguageIntent,
  type ElnExportFormat,
  type IntentActionKind,
  type IntentSuggestion,
  type ParsedIntentParams,
  type ParsedNaturalLanguageIntent,
} from './intent-parser.js';
