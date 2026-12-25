import {
  auditStudyIntegrity,
  countActiveExclusions,
  listEquations,
  summarizeWorkspaceReproducibility,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core';
import {
  ELN_FORMAT_CATALOG,
  listFixtures,
  listJournalPresets,
  listPalettes,
  serializeWorkspace,
} from '@sigcurve/stat-data';

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export const MCP_RESOURCE_DEFINITIONS: readonly McpResourceDefinition[] = [
  {
    uri: 'sigcurve://workspace/current',
    name: 'Active Workspace',
    description: 'Full canonical .sigcurve.json v1.0.0 workspace state.',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://workspace/summary',
    name: 'Workspace Summary',
    description: 'Compact index of tables, transforms, analyses, plots, layouts, and exclusion counts.',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://workspace/results',
    name: 'Computed Analysis Results',
    description: 'Latest computed statistical, REML, survival, ROC, PCA, and nonlinear fit results.',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://workspace/diagnostics',
    name: 'Methodological Guardrails',
    description: 'Active methodological guardrail findings and 1-click quick fixes.',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://workspace/provenance',
    name: 'Audit & Provenance Log',
    description: 'Append-only cell exclusions and workspace mutation provenance trail.',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://workspace/peer-review',
    name: 'Reviewer #2 Peer-Review Audit',
    description:
      'Live deterministic Reviewer #2 integrity audit (0-100 score, Grade A-F, 10 peer-review criteria, and actionable fixes).',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://catalog/equations',
    name: 'Nonlinear Equation Catalog',
    description: 'Built-in pharmacology, enzyme kinetics, receptor binding, growth, and linear equations.',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://catalog/journals',
    name: 'Journal Presets & Palettes',
    description: 'Physical-mm publication presets (Nature, Cell, Science, PNAS, eLife) and scientific palettes.',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://catalog/eln-formats',
    name: 'Multi-ELN & Publishing Formats',
    description:
      'Supported ELN and reproducible manuscript export targets (Notion, Obsidian, Benchling, eLabFTW, RO-Crate .eln, Quarto, Jupyter, Overleaf LaTeX).',
    mimeType: 'application/json',
  },
  {
    uri: 'sigcurve://fixtures/list',
    name: 'Biomedical Fixtures',
    description: 'Built-in realistic biomedical benchmark datasets (IC50, SuperPlot, REML, Survival, ROC, qPCR, FlowCyto).',
    mimeType: 'application/json',
  },
] as const;

export function listMcpResources(): McpResourceDefinition[] {
  return [...MCP_RESOURCE_DEFINITIONS];
}

export type ResourcePrivacyTier = 'summary_only' | 'open_local_default' | 'strict_offline';

function summarizeTableStructure(t: SigCurveWorkspace['tables'][number]) {
  switch (t.kind) {
    case 'xy':
      return {
        id: t.id,
        name: t.name,
        kind: t.kind,
        rowCount: t.xValues.length,
        seriesNames: t.series.map((s) => s.name),
        activeExclusions: countActiveExclusions(t),
      };
    case 'column':
      return {
        id: t.id,
        name: t.name,
        kind: t.kind,
        rowCount: t.columns.reduce((m, c) => Math.max(m, c.values.length), 0),
        columnNames: t.columns.map((c) => c.name),
        activeExclusions: countActiveExclusions(t),
      };
    case 'grouped':
      return {
        id: t.id,
        name: t.name,
        kind: t.kind,
        rowCount: t.rowLabels.length,
        groupNames: t.groups.map((g) => g.name),
        activeExclusions: countActiveExclusions(t),
      };
    case 'nested':
      return {
        id: t.id,
        name: t.name,
        kind: t.kind,
        groupNames: t.groups.map((g) => g.name),
        bioReplicateCounts: t.groups.map((g) => g.replicates.length),
        activeExclusions: countActiveExclusions(t),
      };
    case 'contingency':
      return {
        id: t.id,
        name: t.name,
        kind: t.kind,
        rowCount: t.rowLabels.length,
        columnNames: t.columns.map((c) => c.name),
        activeExclusions: countActiveExclusions(t),
      };
    case 'survival':
      return {
        id: t.id,
        name: t.name,
        kind: t.kind,
        armNames: t.arms.map((a) => a.name),
        activeExclusions: countActiveExclusions(t),
      };
    case 'parts_of_whole':
      return {
        id: t.id,
        name: t.name,
        kind: t.kind,
        sliceCount: t.slices.length,
        activeExclusions: countActiveExclusions(t),
      };
    case 'multiple_variables':
      return {
        id: t.id,
        name: t.name,
        kind: t.kind,
        columnNames: t.columns.map((c) => c.name),
        activeExclusions: countActiveExclusions(t),
      };
  }
}

export function readMcpResource(
  uri: string,
  workspace: SigCurveWorkspace,
  privacyTier: ResourcePrivacyTier = 'summary_only',
): { contents: Array<{ uri: string; mimeType: string; text: string }> } {
  switch (uri) {
    case 'sigcurve://workspace/current': {
      if (privacyTier !== 'open_local_default') {
        const redactedCurrent = {
          schemaVersion: workspace.schemaVersion,
          id: workspace.id,
          name: workspace.name,
          updatedAt: workspace.updatedAt,
          privacyTier,
          redacted: true,
          notice:
            'Raw cell observations, row titles, free-text notes, and host file paths are withheld under Summary-Only / Strict-Offline privacy. Read sigcurve://workspace/summary or sigcurve://workspace/results, or enable --privacy open_local_default.',
          tables: workspace.tables.map(summarizeTableStructure),
          transforms: workspace.transforms.map((tr) => ({
            id: tr.id,
            name: tr.name,
            sourceId: tr.sourceId,
            stepCount: tr.steps.length,
            enabled: tr.enabled,
          })),
          analyses: workspace.analyses.map((a) => ({
            id: a.id,
            name: a.name,
            sourceId: a.sourceId,
            kind: a.spec.kind,
            enabled: a.enabled,
          })),
          plots: workspace.plots.map((p) => ({
            id: p.id,
            name: p.name,
            kind: p.kind,
            sourceId: p.sourceId,
            representation: p.representation,
            widthMm: p.widthMm,
            heightMm: p.heightMm,
          })),
          layouts: workspace.layouts.map((l) => ({
            id: l.id,
            name: l.name,
            journalPreset: l.journalPreset,
            panelCount: l.panels.length,
          })),
          noteCount: workspace.notes?.length ?? 0,
        };
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(redactedCurrent, null, 2),
            },
          ],
        };
      }
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: serializeWorkspace(workspace, { pretty: true }),
          },
        ],
      };
    }

    case 'sigcurve://workspace/summary': {
      const summary = {
        schemaVersion: workspace.schemaVersion,
        id: workspace.id,
        name: workspace.name,
        updatedAt: workspace.updatedAt,
        tables: workspace.tables.map((t) => ({
          id: t.id,
          name: t.name,
          kind: t.kind,
          activeExclusions: countActiveExclusions(t),
        })),
        transforms: workspace.transforms.map((tr) => ({
          id: tr.id,
          name: tr.name,
          sourceId: tr.sourceId,
          stepCount: tr.steps.length,
          enabled: tr.enabled,
        })),
        analyses: workspace.analyses.map((a) => ({
          id: a.id,
          name: a.name,
          sourceId: a.sourceId,
          kind: a.spec.kind,
          enabled: a.enabled,
        })),
        plots: workspace.plots.map((p) => ({
          id: p.id,
          name: p.name,
          kind: p.kind,
          sourceId: p.sourceId,
          representation: p.representation,
          widthMm: p.widthMm,
          heightMm: p.heightMm,
        })),
        layouts: workspace.layouts.map((l) => ({
          id: l.id,
          name: l.name,
          journalPreset: l.journalPreset,
          panelCount: l.panels.length,
        })),
      };
      return {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(summary, null, 2) }],
      };
    }

    case 'sigcurve://workspace/results':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                evaluatedAt: workspace.computedSnapshot?.evaluatedAt ?? null,
                engineVersion: workspace.computedSnapshot?.engineVersion ?? null,
                results: workspace.computedSnapshot?.results ?? {},
              },
              null,
              2,
            ),
          },
        ],
      };

    case 'sigcurve://workspace/diagnostics':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                diagnostics: workspace.computedSnapshot?.diagnostics ?? [],
              },
              null,
              2,
            ),
          },
        ],
      };

    case 'sigcurve://workspace/provenance': {
      const repro = summarizeWorkspaceReproducibility(workspace, workspace.computedSnapshot);
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                reproducibilityLock: workspace.reproducibilityLock ?? null,
                reproducibilitySummary: {
                  engineVersion: repro.engineVersion,
                  rawDataSha256: repro.rawDataSha256,
                  transformsSha256: repro.transformsSha256,
                  analysisSpecsSha256: repro.analysisSpecsSha256,
                  resultsSha256: repro.resultsSha256,
                  lockVerification: repro.lockVerification,
                  actorCounts: repro.actorCounts,
                  aiDataMutationIds: repro.aiDataMutations.map((e) => e.id),
                  aiExclusionMutationIds: repro.aiExclusionMutations.map((e) => e.id),
                  aiTransformMutationIds: repro.aiTransformMutations.map((e) => e.id),
                  aiUnclassifiedActionIds: repro.aiUnclassifiedActions.map((e) => e.id),
                  disclosureStatement: repro.disclosureStatement,
                },
                provenance:
                  privacyTier === 'open_local_default'
                    ? workspace.provenance
                    : workspace.provenance.map(({ id, timestamp, actor, action, channel, scope, targetId }) => ({
                        id,
                        timestamp,
                        actor,
                        action,
                        ...(channel ? { channel } : {}),
                        ...(scope ? { scope } : {}),
                        ...(targetId ? { targetId } : {}),
                      })),
                exclusionsByTable: workspace.tables.map((t) => ({
                  tableId: t.id,
                  tableName: t.name,
                  exclusions:
                    privacyTier === 'open_local_default'
                      ? t.exclusions
                      : t.exclusions.map(({ id, cellRef, active, source, ruleDetail, timestamp }) => ({
                          id,
                          cellRef,
                          active,
                          source,
                          ...(ruleDetail ? { ruleDetail } : {}),
                          timestamp,
                        })),
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    case 'sigcurve://workspace/peer-review': {
      const audit = auditStudyIntegrity(workspace);
      const serializable = {
        score: audit.score,
        grade: audit.grade,
        criticalCount: audit.criticalCount,
        warningCount: audit.warningCount,
        infoCount: audit.infoCount,
        passedChecks: audit.passedChecks,
        criteria: audit.criteria,
        issues: audit.issues.map(({ applyFix, ...rest }) => ({
          ...rest,
          hasAutoFix: typeof applyFix === 'function',
        })),
        summaryMarkdown: audit.summaryMarkdown,
      };
      return {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(serializable, null, 2) }],
      };
    }

    case 'sigcurve://catalog/equations':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              listEquations().map((eq) => ({
                id: eq.id,
                name: eq.name,
                category: eq.category,
                formula: eq.formula,
                parameters: eq.parameters,
              })),
              null,
              2,
            ),
          },
        ],
      };

    case 'sigcurve://catalog/journals':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                journals: listJournalPresets(),
                palettes: listPalettes(),
              },
              null,
              2,
            ),
          },
        ],
      };

    case 'sigcurve://catalog/eln-formats':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                count: ELN_FORMAT_CATALOG.length,
                formats: ELN_FORMAT_CATALOG,
              },
              null,
              2,
            ),
          },
        ],
      };

    case 'sigcurve://fixtures/list':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(listFixtures(), null, 2),
          },
        ],
      };

    default:
      throw new Error(`Unknown SigCurve resource URI: "${uri}"`);
  }
}
