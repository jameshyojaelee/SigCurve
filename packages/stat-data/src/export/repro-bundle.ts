/**
 * Reproducible R / Python / CLI Code Bundle Exporter (`.zip`) & CLI / Snakemake Batch Generator.
 *
 * Pure TypeScript (zero DOM, zero Node builtins; `fflate` ZIP `PK\x03\x04`).
 * Generates a self-contained, self-verifying reproducibility archive containing:
 * - `data.csv` — RFC 4180 tidy long-format dataset (preserving active exclusion flags)
 * - `analysis.R` — standalone reproducible R script (`ggplot2` + `ggprism` + `set.seed(42)` + `sessionInfo()`)
 * - `analysis.py` — standalone reproducible Python script (`numpy` + `pandas` + `scipy` + `matplotlib`)
 * - `results.json` — canonical SigCurve statistical results, digests, exclusions, methods, AI audit & expected parity targets
 * - `verify_repro.py` — one-command SHA-256 manifest + Python (and optional `--with-r`) numerical parity verifier
 * - `requirements.txt` — minimum compatible Python dependency versions
 * - `SHA256SUMS.txt` — cryptographic SHA-256 checksums for every other file in the bundle
 * - `figure.svg` — publication vector figure rendered from the live SceneGraph with embedded `<metadata>`
 * - `methods.txt` — manuscript-ready Statistical Methods paragraph + reproducibility disclosure
 * - `run_batch.sh` — executable `sigcurve batch` + `sigcurve audit` shell script
 * - `README_REPRODUCE.md` — bioinformatician reproduction, verification & Snakemake guide
 * - `workspace.sigcurve.json` — canonical lossless `.sigcurve.json` template (optional, default true)
 */

import { strToU8, zipSync, type Zippable } from 'fflate';
import {
  auditStudyIntegrity,
  buildLayoutScene,
  buildPlotScene,
  createEmptySceneDocument,
  evaluateWorkspace,
  fSf,
  generateWorkspaceMethodsSection,
  getOrCreateLayer,
  sha256Hex,
  SIGCURVE_ENGINE_VERSION,
  stripRichTextMarkup,
  summarizeWorkspaceReproducibility,
  type AnalysisNode,
  type AnalysisResult,
  type SceneDocument,
  type WorkspaceReproducibilitySummary,
} from '@sigcurve/stat-core';
import {
  countActiveExclusions,
  summarizeCellAnnotations,
  type DataTable,
  type PlotSpec,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import { serializeTableToTidyCsv } from '../codecs/csv.js';
import { serializeWorkspace } from '../codecs/workspace.js';
import { ejectToRScript } from './eject-r.js';
import {
  ejectToPythonScript,
  getPythonParitySupport,
  multipleVariablesFrameLabels,
  type PythonParitySupport,
} from './eject-python.js';
import {
  disambiguateScriptLabels,
  resolveScriptSource,
  scriptColumnLabels,
} from './script-source.js';
import {
  buildFigureProvenanceMetadata,
  exportSceneToSvg,
  type FigureProvenanceMetadata,
} from './svg.js';

export interface CliBatchSnippetOptions {
  /** Workspace template filename used in commands (defaults to `<slug>.sigcurve.json`). */
  templateFilename?: string;
  /** Glob pattern for plate/cohort batch inputs (default: `plates/*.csv`). */
  inputGlob?: string;
  /** Output figure format for `sigcurve batch` (default: `svg`). */
  figureFormat?: 'svg' | 'pdf' | 'eps' | 'png' | 'tiff';
  /** Output directory for batch artifacts (default: `./batch_out`). */
  outDir?: string;
  /** Include commented Snakemake rule template. Default: `true`. */
  includeSnakemake?: boolean;
  /** Optional explicit table ID for header metadata (defaults to primary table). */
  tableId?: string;
  /** Optional table name override (e.g. for resolved TransformNode tables). */
  tableName?: string;
  /** Optional table kind override. */
  tableKind?: string;
}

export interface ReproducibleBundleOptions {
  tableId?: string;
  analysisId?: string;
  plotId?: string;
  layoutId?: string;
  title?: string;
  author?: string;
  createdAt?: string;
  /** Optional pre-rendered SVG markup (auto-rendered from workspace SceneGraph if omitted). */
  figureSvg?: string;
  /** Optional pre-generated Methods text (auto-generated if omitted). */
  methodsText?: string;
  /** Include canonical `workspace.sigcurve.json` template so `run_batch.sh` runs directly. Default: `true`. */
  includeWorkspaceJson?: boolean;
}

export interface ReproducibleBundleResult {
  filename: string;
  mimeType: 'application/zip';
  bytes: Uint8Array;
  files: string[];
  summary: {
    title: string;
    tableName: string;
    tableKind: string;
    reviewerScore: number;
    reviewerGrade: string;
    byteLength: number;
    fileCount: number;
    engineVersion: string;
    dataCsvSha256: string;
    rawDataSha256: string;
    resultsSha256: string;
    lockStatus: WorkspaceReproducibilitySummary['lockVerification']['status'];
    aiDataMutationCount: number;
    aiExclusionMutationCount: number;
    aiTransformMutationCount: number;
    aiUnclassifiedActionCount: number;
    parityStatus: 'verifiable' | 'not_supported';
  };
}

function slugifyBundleName(raw: string, fallback = 'sigcurve-study'): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean || fallback;
}

function sanitizeMarkdownInline(raw: string): string {
  return stripRichTextMarkup(raw)
    .replace(/[\r\n\u2028\u2029\x00-\x1f\x7f]+/g, ' ')
    .replace(/[`<>|]/g, (ch) => (ch === '`' ? "'" : ch === '|' ? '/' : ''))
    .trim();
}

function buildFallbackBundleScene(title: string): SceneDocument {
  const doc = createEmptySceneDocument(89, 65, {
    backgroundColor: '#FFFFFF',
    metadata: { title },
  });
  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: 89,
    height: 65,
    fill: '#FFFFFF',
  });
  getOrCreateLayer(doc, 'annotations').nodes.push({
    kind: 'text',
    x: 44.5,
    y: 32.5,
    text: title.slice(0, 64),
    fontFamily: 'Arial, Helvetica, sans-serif',
    fontSizePt: 9,
    fontWeight: 'bold',
    fill: '#111114',
    textAnchor: 'middle',
  });
  return doc;
}

function renderWorkspaceFigureSvg(
  ws: SigCurveWorkspace,
  resolvedTables: Record<string, DataTable>,
  options: ReproducibleBundleOptions,
  plot: PlotSpec | undefined,
  provenanceMetadata: FigureProvenanceMetadata,
): string {
  if (options.figureSvg) {
    const trimmed = options.figureSvg.trim();
    if (!trimmed.includes('<svg') || !trimmed.includes('</svg>')) {
      throw new Error('Invalid pre-rendered figureSvg supplied to exportReproducibleCodeBundle');
    }
    return options.figureSvg;
  }
  const results = ws.computedSnapshot?.results ?? {};

  if (options.layoutId) {
    const layout = ws.layouts.find((l) => l.id === options.layoutId);
    if (!layout) {
      throw new Error(`Cannot export bundle: layout "${options.layoutId}" not found`);
    }
    return exportSceneToSvg(buildLayoutScene(layout, ws), { provenanceMetadata });
  }

  if (plot) {
    const tbl = resolvedTables[plot.sourceId] ?? ws.tables.find((t) => t.id === plot.sourceId);
    if (tbl) {
      const linkedResults: AnalysisResult[] = (
        plot.analysisIds.length > 0
          ? plot.analysisIds
          : ws.analyses
              .filter((a) => a.sourceId === tbl.id || a.sourceId === plot.sourceId)
              .map((a) => a.id)
      )
        .map((id) => results[id])
        .filter((r): r is AnalysisResult => Boolean(r));
      const scene = buildPlotScene(plot, tbl, linkedResults);
      return exportSceneToSvg(scene, { provenanceMetadata });
    }
  }

  return exportSceneToSvg(buildFallbackBundleScene(options.title ?? ws.name), {
    provenanceMetadata,
  });
}

interface ExpectedParitySpec {
  analysisKind: string;
  parityScope?: string;
  relTol: number;
  method?: string;
  equationId?: string;
  metrics?: Record<string, number | null>;
  fits?: Array<{
    series: string;
    rSquared: number | null;
    parameters: Record<string, number | null>;
  }>;
  effects?: Record<string, { f: number | null; pValue: number | null }>;
  comparison?: { chi2: number | null; pValue: number | null };
  curves?: Array<{ name: string; auc: number | null }>;
  eigenvalues?: number[];
  varianceExplained?: number[];
  pairs?: Array<{ varA: string; varB: string; r: number | null; pValue: number | null }>;
  perGroup?: Array<{ groupName: string; pValue?: number | null; outlierCount?: number }>;
}

function finiteOrNull(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function computeOneWayAnovaOnBioMeans(groups: number[][]): { f: number; dfDen: number; pValue: number } | null {
  const valid = groups.filter((g) => g.length > 0);
  const k = valid.length;
  const nTot = valid.reduce((acc, g) => acc + g.length, 0);
  if (k < 2 || nTot <= k) return null;
  const grandMean = valid.reduce((acc, g) => acc + g.reduce((a, b) => a + b, 0), 0) / nTot;
  let ssBetween = 0;
  let ssWithin = 0;
  for (const g of valid) {
    const gm = g.reduce((a, b) => a + b, 0) / g.length;
    ssBetween += g.length * (gm - grandMean) ** 2;
    for (const v of g) ssWithin += (v - gm) ** 2;
  }
  const df1 = k - 1;
  const df2 = nTot - k;
  const msBetween = ssBetween / df1;
  const msWithin = ssWithin / df2;
  if (msWithin <= 0) return null;
  const f = msBetween / msWithin;
  const pValue = fSf(f, df1, df2);
  if (!Number.isFinite(f) || !Number.isFinite(pValue)) return null;
  return { f, dfDen: df2, pValue };
}

/** Column ID -> data-frame label emitted by the ejected scripts (repeated names are disambiguated). */
function frameLabelById(table: DataTable, analysis: AnalysisNode): Map<string, string> {
  if (table.kind !== 'column' && table.kind !== 'multiple_variables') return new Map();
  const labels =
    table.kind === 'column'
      ? scriptColumnLabels(table, analysis)
      : multipleVariablesFrameLabels(table);
  return new Map(table.columns.map((c, idx) => [c.id, labels[idx]!]));
}

function buildExpectedParityTarget(
  table: DataTable,
  analysis: AnalysisNode | undefined,
  result: AnalysisResult | undefined,
  support: PythonParitySupport,
): ExpectedParitySpec | null {
  if (!support.supported || !analysis || !result) return null;

  switch (result.kind) {
    case 'nonlinear_regression': {
      const xyTable = table as XYTable;
      const seriesLabels = disambiguateScriptLabels(xyTable.series.map((s) => s.name));
      const labelById = new Map<string, string>(
        xyTable.series.map((s, idx) => [s.id, seriesLabels[idx] ?? s.name]),
      );
      const minPts = support.minPointsPerSeries ?? 2;
      const fits = result.fits
        .filter((f) => f.converged && f.nPoints >= minPts)
        .map((f) => {
          const parameters: Record<string, number | null> = {};
          for (const p of f.parameters) {
            if (!p.derived) {
              parameters[p.name] = finiteOrNull(p.value);
            }
          }
          return {
            series: labelById.get(f.seriesId) ?? f.seriesName,
            rSquared: finiteOrNull(f.rSquared),
            parameters,
          };
        });
      if (fits.length === 0) return null;
      return {
        analysisKind: 'nonlinear_regression',
        equationId: support.normalizedEquationId ?? result.equationId,
        relTol: 1e-2,
        fits,
      };
    }

    case 'two_sample_test': {
      const isT =
        result.method === 'student_t' ||
        result.method === 'welch_t' ||
        result.method === 'paired_t' ||
        result.method === 'ratio_paired_t';
      return {
        analysisKind: 'two_sample_test',
        method: result.method,
        relTol: 1e-4,
        metrics: {
          ...(isT ? { t: finiteOrNull(result.statistic) } : { statistic: finiteOrNull(result.statistic) }),
          ...(result.df !== undefined ? { df: finiteOrNull(result.df) } : {}),
          pValue: finiteOrNull(result.pValue),
        },
      };
    }

    case 'one_way_anova': {
      const isKruskal = result.method === 'kruskal_wallis';
      return {
        analysisKind: 'one_way_anova',
        method: result.method,
        relTol: 1e-4,
        metrics: {
          ...(isKruskal
            ? { statistic: finiteOrNull(result.omnibus.statistic) }
            : { f: finiteOrNull(result.omnibus.statistic) }),
          df1: finiteOrNull(result.omnibus.df1),
          ...(result.omnibus.df2 !== undefined ? { df2: finiteOrNull(result.omnibus.df2) } : {}),
          pValue: finiteOrNull(result.omnibus.pValue),
        },
      };
    }

    case 'two_way_anova': {
      const effects: Record<string, { f: number | null; pValue: number | null }> = {};
      for (const eff of result.effects) {
        if (
          eff.source === 'row_factor' ||
          eff.source === 'column_factor' ||
          eff.source === 'interaction'
        ) {
          effects[eff.source] = {
            f: finiteOrNull(eff.f),
            pValue: finiteOrNull(eff.pValue),
          };
        }
      }
      return {
        analysisKind: 'two_way_anova',
        method: result.method,
        relTol: 1e-3,
        effects,
      };
    }

    case 'contingency': {
      const is2x2 = result.rows === 2 && result.cols === 2;
      const includeOddsRatio =
        is2x2 && result.method !== 'chi_square_trend' && Boolean(result.effectSizes?.oddsRatio);
      return {
        analysisKind: 'contingency',
        method: result.method,
        relTol: 1e-4,
        metrics: {
          pValue: finiteOrNull(result.pValue),
          ...(result.statistic !== undefined && result.method !== 'fisher_exact'
            ? { chi2: finiteOrNull(result.statistic) }
            : {}),
          ...(includeOddsRatio
            ? { oddsRatio: finiteOrNull(result.effectSizes!.oddsRatio!.estimate) }
            : {}),
        },
      };
    }

    case 'survival': {
      if (!result.comparison) return null;
      return {
        analysisKind: 'survival',
        relTol: 1e-3,
        comparison: {
          chi2: finiteOrNull(result.comparison.chi2),
          pValue: finiteOrNull(result.comparison.pValue),
        },
      };
    }

    case 'nested_model': {
      // Standalone analysis.py checks biological-replicate-mean 1-way ANOVA (not nested REML mixed model)
      const bioGroups = result.groupSummaries.map((g) =>
        g.bioMeans.map((b) => b.mean).filter((v) => Number.isFinite(v)),
      );
      const bioAnova = computeOneWayAnovaOnBioMeans(bioGroups);
      if (!bioAnova) return null;
      return {
        analysisKind: 'nested_model',
        parityScope: 'bio_mean_one_way_anova (standalone Python summarizes biological means; nested REML is verified via results.json)',
        relTol: 1e-4,
        metrics: {
          bioAnovaF: finiteOrNull(bioAnova.f),
          bioAnovaDenDf: finiteOrNull(bioAnova.dfDen),
          bioAnovaPValue: finiteOrNull(bioAnova.pValue),
        },
      };
    }

    case 'reml_mixed': {
      const primaryFixed = result.fixedEffects[0];
      const includeFixedF =
        Boolean(primaryFixed) &&
        result.design === 'one_way_rm' &&
        !result.singularBoundary &&
        result.dfMethod !== 'geisser_greenhouse';
      return {
        analysisKind: 'reml_mixed',
        relTol: 1e-2,
        metrics: {
          logLik: finiteOrNull(result.remlLogLik),
          ...(includeFixedF
            ? { f: finiteOrNull(primaryFixed!.f), pValue: finiteOrNull(primaryFixed!.pValue) }
            : {}),
        },
      };
    }

    case 'roc': {
      return {
        analysisKind: 'roc',
        relTol: 1e-4,
        curves: result.curves.map((c) => ({
          name: c.name,
          auc: finiteOrNull(c.auc),
        })),
        ...(result.comparison
          ? { comparison: { chi2: null, pValue: finiteOrNull(result.comparison.pValue) } }
          : {}),
      };
    }

    case 'correlation': {
      const labelById = frameLabelById(table, analysis);
      return {
        analysisKind: 'correlation',
        method: result.method,
        relTol: 1e-4,
        pairs: result.pairs.map((p) => ({
          varA: labelById.get(p.varAId) ?? p.varAName,
          varB: labelById.get(p.varBId) ?? p.varBName,
          r: finiteOrNull(p.r),
          pValue: finiteOrNull(p.pValue),
        })),
      };
    }

    case 'pca': {
      return {
        analysisKind: 'pca',
        relTol: 1e-4,
        eigenvalues: result.eigenvalues.filter((v) => Number.isFinite(v)),
        varianceExplained: result.varianceExplained.filter((v) => Number.isFinite(v)),
      };
    }

    case 'one_sample_test': {
      const labelById = frameLabelById(table, analysis);
      return {
        analysisKind: 'one_sample_test',
        method: result.method,
        relTol: 1e-4,
        perGroup: result.results
          .filter((r) => Number.isFinite(r.pValue))
          .map((r) => ({
            groupName: labelById.get(r.groupId) ?? r.groupName,
            pValue: finiteOrNull(r.pValue),
          })),
      };
    }

    case 'outliers': {
      const labelById = frameLabelById(table, analysis);
      return {
        analysisKind: 'outliers',
        method: result.method,
        relTol: 1e-4,
        perGroup: result.perGroup.map((g) => ({
          groupName: labelById.get(g.groupId) ?? g.groupName,
          outlierCount: g.detected.filter((d) => d.flagged).length,
        })),
      };
    }

    default:
      return null;
  }
}

function buildRequirementsTxt(table: DataTable, analysis: AnalysisNode | undefined): string {
  const isGroupedNonSummary =
    table.kind === 'grouped' && (!table.subcolumnFormat || table.subcolumnFormat === 'replicates');
  const needsStatsmodels = isGroupedNonSummary || analysis?.spec.kind === 'reml_mixed';
  const pkgs = [
    '# SigCurve Reproducible Bundle minimum compatible Python dependencies',
    '# (Install in an isolated venv: python3 -m pip install -r requirements.txt)',
    'numpy>=1.26.0',
    'pandas>=2.0.0',
    'scipy>=1.11.0',
    'matplotlib>=3.7.0',
    ...(table.kind === 'survival' ? ['lifelines>=0.27.0'] : []),
    ...(needsStatsmodels ? ['statsmodels>=0.14.0'] : []),
  ];
  return pkgs.join('\n') + '\n';
}

function buildVerifyReproScript(): string {
  return `#!/usr/bin/env python3
"""
SigCurve Self-Verifying Reproducibility Bundle Checker (verify_repro.py)

1. Verifies SHA-256 checksums of ALL files in this bundle against SHA256SUMS.txt
   (rejecting missing files, tampered bytes, unlisted extra files, symlinks, or path traversal).
2. Verifies data.csv matches results.json['dataCsvSha256'].
3. Re-runs analysis.py in isolated Python mode (-I) into a temporary output directory,
   captures SIGCURVE_PARITY_JSON, and verifies strict numerical parity against results.json.
4. Optionally re-runs analysis.R (--with-r) via Rscript --vanilla.

Usage:
  python3 verify_repro.py                   # Full checksum + Python numerical parity check
  python3 verify_repro.py --skip-run        # Checksum verification only (stdlib only)
  python3 verify_repro.py --with-r          # Also execute analysis.R and verify R parity
  python3 verify_repro.py --require-parity  # Exit non-zero if analysis has no automated parity target
"""

import sys
import os

# Prevent local module shadowing (e.g. a planted hashlib.py in the bundle folder)
_SCRIPT_DIR = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
sys.path = [p for p in sys.path if p and os.path.realpath(p) != _SCRIPT_DIR]

import argparse
import hashlib
import json
import math
import re
import subprocess
import tempfile
from pathlib import Path

REQUIRED_MANIFEST_FILES = {
    "data.csv",
    "analysis.R",
    "analysis.py",
    "figure.svg",
    "methods.txt",
    "results.json",
    "verify_repro.py",
    "requirements.txt",
    "README_REPRODUCE.md",
    "run_batch.sh",
}
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


def is_safe_bundle_filename(name: str) -> bool:
    if not name or "\\x00" in name or "/" in name or "\\\\" in name:
        return False
    if name in (".", "..") or os.path.isabs(name):
        return False
    return True


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_checksums(bundle_dir: Path) -> tuple[dict[str, str], list[str]]:
    errors: list[str] = []
    verified_hashes: dict[str, str] = {}
    manifest = bundle_dir / "SHA256SUMS.txt"
    if not manifest.is_file() or manifest.is_symlink():
        return verified_hashes, ["Missing or symlinked SHA256SUMS.txt manifest"]

    try:
        raw_text = manifest.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        return verified_hashes, [f"Unable to read SHA256SUMS.txt as UTF-8: {exc}"]

    if raw_text.startswith("\\ufeff"):
        raw_text = raw_text[1:]

    seen: set[str] = set()
    for idx, raw_line in enumerate(raw_text.splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        # Accept standard GNU sha256sum format: "<hash>  <file>" or "<hash> *<file>"
        m = re.match(r"^([0-9a-fA-F]{64}) [ *](.+)$", line)
        if not m:
            errors.append(f"SHA256SUMS.txt line {idx}: malformed entry")
            continue
        expected_hash = m.group(1).lower()
        filename = m.group(2)
        if not HEX64_RE.match(expected_hash):
            errors.append(f"SHA256SUMS.txt line {idx}: invalid SHA-256 hex digest")
            continue
        if not is_safe_bundle_filename(filename):
            errors.append(f"SHA256SUMS.txt line {idx}: unsafe filename {filename!r}")
            continue
        if filename in seen:
            errors.append(f"SHA256SUMS.txt line {idx}: duplicate entry for {filename!r}")
            continue
        seen.add(filename)

        target = bundle_dir / filename
        if not target.is_file() or target.is_symlink():
            errors.append(f"Missing or invalid bundle file: {filename}")
            continue
        actual_hash = sha256_file(target)
        verified_hashes[filename] = actual_hash
        if actual_hash != expected_hash:
            errors.append(
                f"SHA-256 mismatch for {filename}: expected {expected_hash[:16]}..., got {actual_hash[:16]}..."
            )

    missing_required = sorted(REQUIRED_MANIFEST_FILES - seen)
    if missing_required:
        errors.append(
            f"SHA256SUMS.txt is missing required bundle files: {', '.join(missing_required)}"
        )

    # Reject any unlisted regular file or symlink sitting inside the bundle directory
    for entry in sorted(bundle_dir.iterdir(), key=lambda p: p.name):
        if entry.name == "SHA256SUMS.txt":
            continue
        if entry.name == "__pycache__":
            continue
        if entry.name not in seen:
            errors.append(f"Unlisted file present in bundle directory: {entry.name}")

    return verified_hashes, errors


def close_metric(actual, expected, rel_tol: float, is_pvalue: bool = False) -> bool:
    if actual is None or not isinstance(actual, (int, float)) or not math.isfinite(actual):
        return False
    if expected is None or not isinstance(expected, (int, float)) or not math.isfinite(expected):
        return False
    if is_pvalue:
        if expected <= 1e-15 and actual <= 1e-15:
            return True
        if expected < 1e-3:
            if actual <= 0.0:
                return expected <= 1e-12
            if abs(actual - expected) <= max(1e-12, 0.05 * abs(expected)):
                return True
            return abs(math.log10(max(actual, 1e-300)) - math.log10(max(expected, 1e-300))) <= 0.15
        return abs(actual - expected) <= max(1e-4, max(rel_tol, 1e-3) * abs(expected))

    scale = abs(expected)
    if scale <= 1e-12:
        return abs(actual - expected) <= 1e-9
    return abs(actual - expected) <= rel_tol * scale


def check_parity(expected: dict, actual: dict, rel_tol: float) -> tuple[int, list[str]]:
    checks = 0
    errors: list[str] = []

    exp_kind = expected.get("analysisKind")
    act_kind = actual.get("analysisKind")
    if exp_kind and act_kind != exp_kind:
        errors.append(f"analysisKind mismatch: expected {exp_kind!r}, got {act_kind!r}")
        return checks, errors

    exp_method = expected.get("method")
    if exp_method and actual.get("method") is not None and actual.get("method") != exp_method:
        errors.append(f"method mismatch: expected {exp_method!r}, got {actual.get('method')!r}")

    exp_eq = expected.get("equationId")
    if exp_eq and actual.get("equationId") is not None and actual.get("equationId") != exp_eq:
        errors.append(f"equationId mismatch: expected {exp_eq!r}, got {actual.get('equationId')!r}")

    def assert_num(label: str, container: dict, key: str, exp_val, is_pvalue: bool = False):
        nonlocal checks
        if exp_val is None:
            return
        if key not in container:
            errors.append(f"Missing expected output metric {label!r} in script parity JSON")
            return
        act_val = container.get(key)
        checks += 1
        if not close_metric(act_val, exp_val, rel_tol, is_pvalue=is_pvalue):
            errors.append(
                f"Parity mismatch for {label}: expected {exp_val!r}, got {act_val!r} (rel_tol={rel_tol})"
            )

    if "metrics" in expected and isinstance(expected["metrics"], dict):
        for key, exp_val in expected["metrics"].items():
            assert_num(key, actual, key, exp_val, is_pvalue=("pvalue" in key.lower()))

    if "fits" in expected and isinstance(expected["fits"], list):
        act_fits = {str(f.get("series")): f for f in (actual.get("fits") or []) if isinstance(f, dict)}
        for exp_fit in expected["fits"]:
            sname = str(exp_fit.get("series"))
            act_fit = act_fits.get(sname)
            if act_fit is None:
                errors.append(f"Missing fit for series {sname!r} in script output")
                continue
            assert_num(f"{sname}.rSquared", act_fit, "rSquared", exp_fit.get("rSquared"))
            act_params = act_fit.get("parameters") or {}
            for pname, exp_pval in (exp_fit.get("parameters") or {}).items():
                if exp_pval is None:
                    continue
                if pname not in act_params:
                    errors.append(f"Missing parameter {sname}.{pname} in script output")
                    continue
                raw_act = act_params[pname]
                act_pval = raw_act.get("value") if isinstance(raw_act, dict) else raw_act
                checks += 1
                if not close_metric(act_pval, exp_pval, rel_tol):
                    errors.append(
                        f"Parity mismatch for {sname}.{pname}: expected {exp_pval!r}, got {act_pval!r} (rel_tol={rel_tol})"
                    )

    if "effects" in expected and isinstance(expected["effects"], dict):
        act_effs = actual.get("effects")
        if not isinstance(act_effs, dict):
            errors.append("Missing 'effects' object in script parity JSON")
        else:
            for eff_name, exp_eff in expected["effects"].items():
                act_eff = act_effs.get(eff_name)
                if not isinstance(act_eff, dict):
                    errors.append(f"Missing effect {eff_name!r} in script parity JSON")
                    continue
                if isinstance(exp_eff, dict):
                    assert_num(f"effects.{eff_name}.f", act_eff, "f", exp_eff.get("f"))
                    assert_num(f"effects.{eff_name}.pValue", act_eff, "pValue", exp_eff.get("pValue"), is_pvalue=True)

    if "comparison" in expected and isinstance(expected["comparison"], dict):
        act_cmp = actual.get("comparison")
        if not isinstance(act_cmp, dict):
            errors.append("Missing 'comparison' object in script parity JSON")
        else:
            if expected["comparison"].get("chi2") is not None:
                assert_num("comparison.chi2", act_cmp, "chi2", expected["comparison"].get("chi2"))
            if expected["comparison"].get("pValue") is not None:
                assert_num("comparison.pValue", act_cmp, "pValue", expected["comparison"].get("pValue"), is_pvalue=True)

    if "curves" in expected and isinstance(expected["curves"], list):
        act_curves = actual.get("curves") or []
        if len(act_curves) < len(expected["curves"]):
            errors.append(f"Expected {len(expected['curves'])} ROC curves, got {len(act_curves)}")
        for idx, exp_c in enumerate(expected["curves"]):
            if idx < len(act_curves) and isinstance(act_curves[idx], dict):
                assert_num(f"curves[{idx}].auc", act_curves[idx], "auc", exp_c.get("auc"))

    if "eigenvalues" in expected and isinstance(expected["eigenvalues"], list):
        act_eigs = actual.get("eigenvalues") or []
        if len(act_eigs) < len(expected["eigenvalues"]):
            errors.append(f"Expected {len(expected['eigenvalues'])} eigenvalues, got {len(act_eigs)}")
        for idx, exp_ev in enumerate(expected["eigenvalues"]):
            if idx < len(act_eigs):
                checks += 1
                if not close_metric(act_eigs[idx], exp_ev, rel_tol):
                    errors.append(f"Parity mismatch for eigenvalues[{idx}]: expected {exp_ev!r}, got {act_eigs[idx]!r}")

    if "varianceExplained" in expected and isinstance(expected["varianceExplained"], list):
        act_ve = actual.get("varianceExplained") or []
        if len(act_ve) < len(expected["varianceExplained"]):
            errors.append(f"Expected {len(expected['varianceExplained'])} varianceExplained entries, got {len(act_ve)}")
        for idx, exp_v in enumerate(expected["varianceExplained"]):
            if idx < len(act_ve):
                checks += 1
                if not close_metric(act_ve[idx], exp_v, rel_tol):
                    errors.append(f"Parity mismatch for varianceExplained[{idx}]: expected {exp_v!r}, got {act_ve[idx]!r}")

    if "pairs" in expected and isinstance(expected["pairs"], list):
        act_pairs = {
            (str(p.get("varA")), str(p.get("varB"))): p
            for p in (actual.get("pairs") or [])
            if isinstance(p, dict)
        }
        for exp_p in expected["pairs"]:
            key = (str(exp_p.get("varA")), str(exp_p.get("varB")))
            act_p = act_pairs.get(key)
            if not act_p:
                errors.append(f"Missing correlation pair {key!r} in script parity JSON")
                continue
            assert_num(f"pair({key[0]},{key[1]}).r", act_p, "r", exp_p.get("r"))
            assert_num(f"pair({key[0]},{key[1]}).pValue", act_p, "pValue", exp_p.get("pValue"), is_pvalue=True)

    if "perGroup" in expected and isinstance(expected["perGroup"], list):
        act_groups = {
            str(g.get("groupName", g.get("group"))): g
            for g in (actual.get("perGroup") or [])
            if isinstance(g, dict)
        }
        for exp_g in expected["perGroup"]:
            gname = str(exp_g.get("groupName", exp_g.get("group")))
            act_g = act_groups.get(gname)
            if not act_g:
                errors.append(f"Missing group {gname!r} in script parity JSON")
                continue
            if "pValue" in exp_g and exp_g.get("pValue") is not None:
                assert_num(f"perGroup.{gname}.pValue", act_g, "pValue", exp_g.get("pValue"), is_pvalue=True)
            if "outlierCount" in exp_g and exp_g.get("outlierCount") is not None:
                act_cnt = act_g.get("outlierCount", act_g.get("nOutliers"))
                if act_cnt is None:
                    errors.append(f"Missing outlierCount for group {gname!r}")
                else:
                    checks += 1
                    if int(act_cnt) != int(exp_g["outlierCount"]):
                        errors.append(
                            f"Parity mismatch for perGroup.{gname}.outlierCount: "
                            f"expected {exp_g['outlierCount']}, got {act_cnt}"
                        )

    if checks == 0 and not errors:
        errors.append("Expected parity checks produced 0 verified metrics (refusing empty PASS)")

    return checks, errors


def run_script_and_check(
    label: str,
    cmd: list[str],
    out_fig: Path,
    bundle_dir: Path,
    expected_parity: dict,
    rel_tol: float,
) -> tuple[bool, int, str]:
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(bundle_dir),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
            env=env,
        )
    except subprocess.TimeoutExpired:
        return False, 0, f"{label} timed out after 120s"
    except OSError as exc:
        return False, 0, f"Failed to launch {label}: {exc}"

    if proc.returncode != 0:
        err_tail = (proc.stderr or proc.stdout or "").strip()[-800:]
        return False, 0, f"{label} exited with status {proc.returncode}: {err_tail}"
    if not out_fig.is_file() or out_fig.stat().st_size == 0:
        return False, 0, f"{label} did not produce a non-empty figure file"

    parity_line = None
    for line in proc.stdout.splitlines():
        if line.startswith("SIGCURVE_PARITY_JSON: "):
            parity_line = line[len("SIGCURVE_PARITY_JSON: ") :]
            break

    if parity_line is None:
        err_hint = (proc.stderr or "").strip()[-400:]
        hint = f" (stderr: {err_hint})" if err_hint else ""
        return False, 0, f"{label} succeeded but did not emit SIGCURVE_PARITY_JSON{hint}"

    try:
        actual_parity = json.loads(parity_line)
    except json.JSONDecodeError as exc:
        return False, 0, f"{label} emitted malformed SIGCURVE_PARITY_JSON: {exc}"

    n_checks, parity_errors = check_parity(expected_parity, actual_parity, rel_tol)
    if parity_errors:
        return False, n_checks, "; ".join(parity_errors)
    return True, n_checks, ""


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify SigCurve reproducible analysis bundle.")
    parser.add_argument(
        "--skip-run",
        action="store_true",
        help="Only verify SHA256SUMS.txt checksums without executing analysis.py",
    )
    parser.add_argument(
        "--with-r",
        action="store_true",
        help="Also execute analysis.R via Rscript --vanilla and verify R numerical parity",
    )
    parser.add_argument(
        "--require-parity",
        action="store_true",
        help="Return exit code 2 if the primary analysis has no automated parity target",
    )
    parser.add_argument("--tol-rel", type=float, default=None, help="Override relative numerical tolerance (> 0)")
    args = parser.parse_args()

    if args.tol_rel is not None and (not math.isfinite(args.tol_rel) or args.tol_rel <= 0.0 or args.tol_rel > 0.5):
        print("[FAIL] --tol-rel must be a finite number in (0, 0.5]")
        return 1

    bundle_dir = Path(_SCRIPT_DIR)
    print(f"SigCurve Reproducibility Verifier -- {bundle_dir.name}")

    verified_hashes, checksum_errors = verify_checksums(bundle_dir)
    if checksum_errors:
        print("[FAIL] SHA-256 checksum verification failed:")
        for err in checksum_errors:
            print(f"  - {err}")
        return 1
    print(
        "[PASS] SHA256SUMS.txt verified (all listed artifacts match; detects accidental change, "
        "not deliberate alteration with a regenerated manifest)."
    )

    try:
        results_doc = json.loads((bundle_dir / "results.json").read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        print(f"[FAIL] Unable to parse results.json: {exc}")
        return 1

    expected_csv_hash = results_doc.get("dataCsvSha256")
    actual_csv_hash = verified_hashes.get("data.csv")
    if expected_csv_hash and actual_csv_hash and expected_csv_hash != actual_csv_hash:
        print(
            f"[FAIL] data.csv SHA-256 ({actual_csv_hash[:16]}...) does not match "
            f"results.json dataCsvSha256 ({str(expected_csv_hash)[:16]}...)"
        )
        return 1

    ai = results_doc.get("aiIntegrity") or {}
    print(
        f"[INFO] Engine v{results_doc.get('engineVersion', 'unknown')} | "
        f"Canonical Table Digest: {str(results_doc.get('rawDataSha256', ''))[:12]} | "
        f"data.csv SHA-256: {str(expected_csv_hash or '')[:12]} | "
        f"AI log: {ai.get('aiDataMutationCount', 0)} data, "
        f"{ai.get('aiExclusionMutationCount', 0)} excl, "
        f"{ai.get('aiTransformMutationCount', 0)} transform, "
        f"{ai.get('aiUnclassifiedActionCount', 0)} unclassified"
    )

    if args.skip_run:
        print("[PASS] Checksum-only verification complete (--skip-run).")
        return 0

    expected_parity = results_doc.get("expectedParity")
    parity_status = results_doc.get("parityStatus", "verifiable" if expected_parity else "not_supported")
    parity_reason = results_doc.get("parityReason") or "No automated parity target"
    analysis_py = bundle_dir / "analysis.py"

    with tempfile.TemporaryDirectory(prefix="sigcurve-verify-") as tmpdir:
        out_fig_py = Path(tmpdir) / "verified_figure_py.svg"
        if parity_status != "verifiable" or not isinstance(expected_parity, dict):
            # Still execute analysis.py to verify clean figure rendering
            env = dict(os.environ)
            env["PYTHONIOENCODING"] = "utf-8"
            try:
                proc = subprocess.run(
                    [sys.executable, "-I", str(analysis_py), str(out_fig_py)],
                    cwd=str(bundle_dir),
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=120,
                    env=env,
                )
            except (subprocess.TimeoutExpired, OSError) as exc:
                print(f"[FAIL] analysis.py failed to execute: {exc}")
                return 1
            if proc.returncode != 0 or not out_fig_py.is_file() or out_fig_py.stat().st_size == 0:
                print(f"[FAIL] analysis.py exited with status {proc.returncode}")
                if proc.stderr.strip():
                    print(proc.stderr.strip())
                return 1
            print(f"[SKIP] Checksums verified and figure rendered; numerical parity NOT VERIFIED ({parity_reason}).")
            return 2 if args.require_parity else 0

        rel_tol = args.tol_rel if args.tol_rel is not None else float(expected_parity.get("relTol", 1e-4))
        ok_py, n_py, err_py = run_script_and_check(
            "analysis.py",
            [sys.executable, "-I", str(analysis_py), str(out_fig_py)],
            out_fig_py,
            bundle_dir,
            expected_parity,
            rel_tol,
        )
        if not ok_py:
            print(f"[FAIL] Python numerical parity verification failed: {err_py}")
            return 1

        total_analyses = len(results_doc.get("analyses") or [])
        scope_note = f" [{expected_parity['parityScope']}]" if expected_parity.get("parityScope") else ""
        print(
            f"[PASS] Numerical parity verified against SigCurve results.json "
            f"({n_py} metric(s) from primary analysis of {total_analyses} matched within rel={rel_tol:g}{scope_note}; "
            f"CIs & post-hoc not automatically verified)."
        )

        if args.with_r:
            out_fig_r = Path(tmpdir) / "verified_figure_r.pdf"
            ok_r, n_r, err_r = run_script_and_check(
                "analysis.R",
                ["Rscript", "--vanilla", str(bundle_dir / "analysis.R"), str(out_fig_r)],
                out_fig_r,
                bundle_dir,
                expected_parity,
                rel_tol,
            )
            if not ok_r:
                print(f"[FAIL] R numerical parity verification failed: {err_r}")
                return 1
            print(f"[PASS] R numerical parity verified ({n_r} metric(s) matched within rel={rel_tol:g}).")
        else:
            print("[INFO] analysis.R checksum verified (run with --with-r to execute R parity verification).")

        return 0


if __name__ == "__main__":
    sys.exit(main())
`;
}

const ALLOWED_FIG_FORMATS = new Set(['svg', 'pdf', 'png', 'eps', 'tiff']);

function sanitizeShellComment(s: string): string {
  return s.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
}

function shellSingleQuote(s: string): string {
  const singleLine = s.replace(/[\r\n\u2028\u2029]+/g, ' ');
  return `'${singleLine.replace(/'/g, "'\\''")}'`;
}

/**
 * Generate a ready-to-run `sigcurve` CLI batch shell script and Snakemake workflow snippet
 * for repeating this workspace's analysis & figure style across multiple plates/cohorts.
 */
export function generateCliBatchSnippet(
  workspace: SigCurveWorkspace,
  options: CliBatchSnippetOptions = {},
): string {
  const slug = slugifyBundleName(workspace.name);
  const templateFile = (options.templateFilename ?? `${slug}.sigcurve.json`).replace(/[\r\n\u2028\u2029]+/g, ' ');
  const inputGlob = (options.inputGlob ?? 'plates/*.csv').replace(/[\r\n\u2028\u2029]+/g, ' ');
  const rawFormat = String(options.figureFormat ?? 'svg').trim().toLowerCase();
  const figFormat = ALLOWED_FIG_FORMATS.has(rawFormat) ? rawFormat : 'svg';
  const outDir = (options.outDir ?? './batch_out').replace(/[\r\n\u2028\u2029]+/g, ' ');
  const includeSnakemake = options.includeSnakemake ?? true;
  const primaryTable =
    (options.tableId ? workspace.tables.find((t) => t.id === options.tableId) : undefined) ??
    workspace.tables[0];
  const tableName = options.tableName ?? primaryTable?.name;
  const tableKind = options.tableKind ?? primaryTable?.kind;

  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `# =============================================================================`,
    `# SigCurve Reproducible CLI & Batch Pipeline — ${sanitizeShellComment(workspace.name)}`,
    ...(tableName
      ? [`# Template Table: ${sanitizeShellComment(tableName)}${tableKind ? ` (${tableKind})` : ''}`]
      : []),
    `# Run via SigCurve CLI (from source: npx sigcurve, or local build of @sigcurve/cli)`,
    `# =============================================================================`,
    '',
    `TEMPLATE=${shellSingleQuote(templateFile)}`,
    `OUT_DIR=${shellSingleQuote(outDir)}`,
    `FIG_FORMAT=${shellSingleQuote(figFormat)}`,
    'mkdir -p "$OUT_DIR"',
    '',
    '# 1. Inspect workspace structure & verify snapshot lock',
    'sigcurve inspect "$TEMPLATE"',
    'sigcurve audit "$TEMPLATE" --min-score 80 || echo "Note: study audit reported warnings; continuing figure render"',
    '',
    '# 2. Render publication vector figure from canonical workspace',
    `sigcurve plot "$TEMPLATE" --format "$FIG_FORMAT" --out "$OUT_DIR/${slug}.${figFormat}"`,
    '',
    '# 3. Batch-apply this workspace template across multiple plate CSVs / Prism files',
    `#    Usage: ./run_batch.sh ${sanitizeShellComment(inputGlob)}`,
    'if [ "$#" -gt 0 ]; then',
    `  sigcurve batch "$TEMPLATE" "$@" --format "$FIG_FORMAT" --out "$OUT_DIR"`,
    'else',
    `  printf '%s\\n' ${shellSingleQuote(`Tip: pass plate files to batch-process, e.g.: sigcurve batch "${templateFile}" ${inputGlob} --format ${figFormat} --out "${outDir}"`)}`,
    'fi',
    '',
    '# 4. Export full reproducible R/Python/SVG/Methods .zip archive',
    `# sigcurve bundle "$TEMPLATE" --out "$OUT_DIR/${slug}-repro.zip"`,
  ];

  if (includeSnakemake) {
    lines.push(
      '',
      '# -----------------------------------------------------------------------------',
      '# Snakemake Rule (copy into your Snakefile for reproducible multi-plate DAGs)',
      '# -----------------------------------------------------------------------------',
      '# rule sigcurve_batch_plate:',
      '#     input:',
      `#         template = ${JSON.stringify(templateFile)},`,
      '#         plate    = "plates/{sample}.csv"',
      '#     output:',
      `#         ws  = ${JSON.stringify(`${outDir}/{sample}.sigcurve.json`)},`,
      `#         fig = ${JSON.stringify(`${outDir}/{sample}.${figFormat}`)}`,
      '#     params:',
      `#         out_dir = ${JSON.stringify(outDir)}`,
      '#     shell:',
      `#         "sigcurve batch {input.template} {input.plate} --format ${figFormat} --out {params.out_dir}"`,
    );
  }

  return lines.join('\n') + '\n';
}

/**
 * Export a self-contained, self-verifying reproducible `.zip` code bundle (`PK\x03\x04`) using pure-TS `fflate`.
 */
export function exportReproducibleCodeBundle(
  workspace: SigCurveWorkspace,
  options: ReproducibleBundleOptions = {},
): ReproducibleBundleResult {
  const evalRes = evaluateWorkspace(workspace);
  const evaluatedWs: SigCurveWorkspace = {
    ...workspace,
    computedSnapshot: evalRes.snapshot,
  };

  const scriptWorkspace = {
    ...evaluatedWs,
    tables: [...evaluatedWs.tables, ...Object.values(evalRes.snapshot.derivedTables)],
  };
  const { plot, table, analysis, relevantAnalyses } = resolveScriptSource(scriptWorkspace, options);

  const title = options.title?.trim() || evaluatedWs.name;
  const slug = slugifyBundleName(title);
  const workspaceUpdatedAt = evaluatedWs.updatedAt ?? new Date().toISOString();
  const bundleGeneratedAt = options.createdAt ?? workspaceUpdatedAt;
  const audit = auditStudyIntegrity(evaluatedWs);
  const reproSummary = summarizeWorkspaceReproducibility(
    evaluatedWs,
    evalRes.snapshot,
    evalRes.errors,
  );
  const engineVersion = reproSummary.engineVersion || SIGCURVE_ENGINE_VERSION;
  const activeExclusions = countActiveExclusions(table);

  const figureProvenanceMetadata = buildFigureProvenanceMetadata(evaluatedWs, evalRes.snapshot, {
    figureTitle: title,
    exportedAt: bundleGeneratedAt,
    errors: evalRes.errors,
  });

  const dataCsv = serializeTableToTidyCsv(table, { neutralizeFormulas: true });
  const dataCsvSha256 = sha256Hex(dataCsv);
  const analysisR = ejectToRScript(scriptWorkspace, {
    tableId: table.id,
    analysisId: analysis?.id ?? options.analysisId,
    plotId: plot?.id,
    defaultOutputFile: 'figure_r.pdf',
  });
  const analysisPy = ejectToPythonScript(scriptWorkspace, {
    tableId: table.id,
    analysisId: analysis?.id ?? options.analysisId,
    plotId: plot?.id,
    defaultOutputFile: 'figure_py.svg',
  });
  const figureSvg = renderWorkspaceFigureSvg(
    evaluatedWs,
    evalRes.resolvedTables,
    options,
    plot,
    figureProvenanceMetadata,
  );

  let methodsWorkspace = evaluatedWs;
  if (!options.layoutId && (options.tableId || options.plotId || options.analysisId)) {
    let analyses = relevantAnalyses;
    if (options.analysisId) analyses = analysis ? [analysis] : [];
    else if (plot?.analysisIds.length) {
      analyses = evaluatedWs.analyses.filter((a) => plot.analysisIds.includes(a.id));
    }
    methodsWorkspace = { ...evaluatedWs, tables: [table], plots: plot ? [plot] : [], analyses };
  }
  const methodsSection = generateWorkspaceMethodsSection(
    methodsWorkspace,
    evalRes.snapshot.results,
    evalRes.resolvedTables,
    { softwareVersion: engineVersion },
  );
  const methodsText = options.methodsText?.trim()
    ? options.methodsText.trim() + '\n'
    : `${methodsSection.fullText || 'Statistical analysis performed in SigCurve.'}\n\nReproducibility & AI Disclosure: ${reproSummary.disclosureStatement}\n`;

  const primaryAnalysisResult = analysis ? evalRes.snapshot.results[analysis.id] : undefined;
  const paritySupport = getPythonParitySupport(table, analysis, primaryAnalysisResult);
  const expectedParity = buildExpectedParityTarget(
    table,
    analysis,
    primaryAnalysisResult,
    paritySupport,
  );
  const parityStatus: 'verifiable' | 'not_supported' = expectedParity ? 'verifiable' : 'not_supported';
  const parityReason = expectedParity
    ? null
    : (paritySupport.reason ?? 'No automated parity target for this selection');

  const structuredExclusions = evaluatedWs.tables.flatMap((tbl) =>
    tbl.exclusions.map((ex) => ({
      tableId: tbl.id,
      tableName: tbl.name,
      id: ex.id,
      cellRef: ex.cellRef,
      active: ex.active,
      source: ex.source,
      reason: ex.reason,
      ...(ex.ruleDetail ? { ruleDetail: ex.ruleDetail } : {}),
      timestamp: ex.timestamp,
    })),
  );

  const structuredCellAnnotations = evaluatedWs.tables.flatMap((tbl) =>
    (tbl.cellAnnotations ?? []).map((ann) => ({
      tableId: tbl.id,
      tableName: tbl.name,
      cellRef: ann.cellRef,
      rawText: ann.rawText,
      kind: ann.kind,
      ...(ann.operator !== undefined ? { operator: ann.operator } : {}),
      ...(ann.limit !== undefined ? { limit: ann.limit } : {}),
    })),
  );
  const primaryAnnSummary = summarizeCellAnnotations(table);

  const methodsSignatures = evaluatedWs.analyses
    .map((a) => {
      const res = evalRes.snapshot.results[a.id];
      return res?.methodSignature
        ? { analysisId: a.id, analysisName: a.name, ...res.methodSignature }
        : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const failedAnalyses = Object.entries(evalRes.errors).map(([nodeId, error]) => ({
    nodeId,
    error,
  }));

  const resultsPayload = {
    schemaVersion: 'sigcurve-repro-results-v1',
    engineVersion,
    bundleGeneratedAt,
    workspaceUpdatedAt,
    workspaceId: evaluatedWs.id,
    workspaceName: evaluatedWs.name,
    figureTitle: title,
    primaryTableId: table.id,
    primaryTableName: table.name,
    primaryTableKind: table.kind,
    primaryAnalysisId: analysis?.id ?? null,
    primaryAnalysisKind: analysis?.spec.kind ?? null,
    dataCsvSha256,
    canonicalTableDigest: reproSummary.rawDataSha256,
    rawDataSha256: reproSummary.rawDataSha256,
    transformsSha256: reproSummary.transformsSha256,
    analysisSpecsSha256: reproSummary.analysisSpecsSha256,
    workspaceContentSha256: reproSummary.workspaceContentSha256,
    resultsSha256: reproSummary.resultsSha256,
    analysisDigests: reproSummary.analysisDigests,
    lockVerification: reproSummary.lockVerification,
    aiIntegrity: {
      totalProvenanceEntries: reproSummary.totalProvenanceEntries,
      actorCounts: reproSummary.actorCounts,
      aiDataMutationCount: reproSummary.aiDataMutations.length,
      aiExclusionMutationCount: reproSummary.aiExclusionMutations.length,
      aiTransformMutationCount: reproSummary.aiTransformMutations.length,
      aiUnclassifiedActionCount: reproSummary.aiUnclassifiedActions.length,
      aiSafeActionCount: reproSummary.aiSafeActions.length,
      disclosureStatement: reproSummary.disclosureStatement,
    },
    exclusions: structuredExclusions,
    ...(structuredCellAnnotations.length > 0
      ? { cellAnnotations: structuredCellAnnotations }
      : {}),
    methods: methodsSignatures,
    failedAnalyses,
    parityStatus,
    ...(parityReason ? { parityReason } : {}),
    expectedParity,
    analyses: evaluatedWs.analyses
      .filter((a) => Boolean(evalRes.snapshot.results[a.id]))
      .map((a) => ({
        id: a.id,
        name: a.name,
        kind: a.spec.kind,
        sourceId: a.sourceId,
        spec: a.spec,
        digest: reproSummary.analysisDigests[a.id] ?? null,
        result: evalRes.snapshot.results[a.id],
      })),
  };
  const resultsJson = JSON.stringify(resultsPayload, null, 2) + '\n';
  const requirementsTxt = buildRequirementsTxt(table, analysis);
  const verifyReproPy = buildVerifyReproScript();

  const includeWorkspaceJson = options.includeWorkspaceJson ?? true;
  const templateName = includeWorkspaceJson
    ? 'workspace.sigcurve.json'
    : `${slug}.sigcurve.json`;

  const runBatchSh = generateCliBatchSnippet(evaluatedWs, {
    templateFilename: templateName,
    figureFormat: 'svg',
    includeSnakemake: true,
    tableId: table.id,
    tableName: table.name,
    tableKind: table.kind,
  });

  const safeTitle = sanitizeMarkdownInline(title);
  const safeTableName = sanitizeMarkdownInline(table.name);
  const safeAuthor = options.author ? sanitizeMarkdownInline(options.author) : undefined;

  const readmeLines: string[] = [
    `# Reproducible Analysis Bundle — ${safeTitle}`,
    '',
    `- **Generated by:** SigCurve v${engineVersion}`,
    `- **Bundle Generated:** ${bundleGeneratedAt} (workspace last updated ${workspaceUpdatedAt})`,
    ...(safeAuthor ? [`- **Author:** ${safeAuthor}`] : []),
    `- **Primary Table:** ${safeTableName} (\`${table.kind}\`, ${activeExclusions} active exclusion${activeExclusions === 1 ? '' : 's'}${primaryAnnSummary.total > 0 ? `, ${primaryAnnSummary.total} preserved censored/non-numeric cell${primaryAnnSummary.total === 1 ? '' : 's'}` : ''})`,
    `- **Reviewer #2 Integrity Score:** ${audit.score}/100 (Grade ${audit.grade}; ${audit.criticalCount} critical, ${audit.warningCount} warning)`,
    `- **\`data.csv\` SHA-256:** \`${dataCsvSha256}\` (verify with \`shasum -a 256 data.csv\`)`,
    `- **Canonical Table Digest (all tables & active exclusions, not a file hash):** \`${reproSummary.rawDataSha256}\``,
    `- **Results Digest:** \`${reproSummary.resultsSha256}\``,
    `- **Study Snapshot Lock:** \`${reproSummary.lockVerification.status}\` — ${reproSummary.lockVerification.summary}`,
    `- **Reproducibility & AI Disclosure:** ${reproSummary.disclosureStatement}`,
    '',
    '## Included Files',
    '',
    '| File | Description |',
    '| --- | --- |',
    '| `data.csv` | Tidy long-format RFC 4180 dataset (spreadsheet formula-neutralized; standalone scripts embed raw inline data directly) |',
    '| `analysis.R` | Standalone R script (`ggplot2` + `ggprism` + statistical model + `set.seed(42)` + `sessionInfo()`) |',
    '| `analysis.py` | Standalone Python script (`numpy` + `pandas` + `scipy` + `matplotlib`) |',
    '| `results.json` | Canonical SigCurve computed results, SHA-256 digests, exclusions, methods, AI log audit & parity targets |',
    '| `verify_repro.py` | One-command integrity verifier (checks `SHA256SUMS.txt` and asserts `analysis.py` / optional `--with-r` numerical parity) |',
    '| `requirements.txt` | Minimum compatible Python package versions for `analysis.py` |',
    '| `SHA256SUMS.txt` | SHA-256 checksums for all other files in this bundle (detects accidental corruption; anchor `.zip` hash in Zenodo/OSF/ELN for tamper-evidence) |',
    '| `figure.svg` | Publication vector figure rendered from SigCurve SceneGraph (with embedded `<metadata id="sigcurve-provenance">`) |',
    '| `methods.txt` | Manuscript-ready Statistical Methods paragraph + reproducibility disclosure |',
    '| `run_batch.sh` | Reproducible `sigcurve batch` CLI + Snakemake template |',
    ...(includeWorkspaceJson
      ? ['| `workspace.sigcurve.json` | Canonical lossless SigCurve workspace for round-trip edits & `sigcurve batch` |']
      : []),
    '',
    '## Quick Reproduction & Verification',
    '',
    '### One-Command Verification (Recommended)',
    '```bash',
    'shasum -a 256 -c SHA256SUMS.txt',
    'python3 -m pip install -r requirements.txt',
    'python3 verify_repro.py',
    '# Checksums only (stdlib only):        python3 verify_repro.py --skip-run',
    '# Include R numerical parity check:    python3 verify_repro.py --with-r',
    '```',
    '',
    '### R',
    '```bash',
    '# Install core R dependencies if needed: Rscript -e \'install.packages(c("ggplot2", "ggprism"))\'',
    'Rscript analysis.R figure_r.pdf',
    '# For a completely clean R session: Rscript --vanilla analysis.R figure_r.pdf',
    '```',
    '',
    '### Python',
    '```bash',
    'python3 analysis.py figure_py.svg',
    '```',
    '',
    '### SigCurve CLI Batch (Multi-Plate)',
    ...(!includeWorkspaceJson
      ? ['Note: `workspace.sigcurve.json` was omitted from this archive; supply your workspace file to run `run_batch.sh`.', '']
      : evaluatedWs.tables.length > 1
        ? ['Batch uses the full workspace. It replaces the first table and renders the first plot, which may differ from the selection above.', '']
        : []),
    '```bash',
    'chmod +x run_batch.sh',
    './run_batch.sh plates/*.csv',
    '```',
    '',
  ];
  const readmeMd = readmeLines.join('\n');

  const rawEntries: Record<string, Uint8Array> = {
    'data.csv': strToU8(dataCsv),
    'analysis.R': strToU8(analysisR),
    'analysis.py': strToU8(analysisPy),
    'results.json': strToU8(resultsJson),
    'verify_repro.py': strToU8(verifyReproPy),
    'requirements.txt': strToU8(requirementsTxt),
    'figure.svg': strToU8(figureSvg),
    'methods.txt': strToU8(methodsText),
    'run_batch.sh': strToU8(runBatchSh),
    'README_REPRODUCE.md': strToU8(readmeMd),
  };

  if (includeWorkspaceJson) {
    rawEntries['workspace.sigcurve.json'] = strToU8(
      serializeWorkspace(evaluatedWs, { stripComputedSnapshot: true, pretty: true }),
    );
  }

  const sha256Lines = Object.keys(rawEntries)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => `${sha256Hex(rawEntries[name]!)}  ${name}`);
  rawEntries['SHA256SUMS.txt'] = strToU8(sha256Lines.join('\n') + '\n');

  // Deterministic mtime ensures identical inputs produce byte-identical .zip archives
  const parsedMtimeMs = Date.parse(bundleGeneratedAt);
  const fixedMtime = Number.isFinite(parsedMtimeMs)
    ? new Date(parsedMtimeMs)
    : new Date('2026-01-01T00:00:00Z');
  const entries: Zippable = {};
  for (const name of Object.keys(rawEntries).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    entries[name] = [rawEntries[name]!, { mtime: fixedMtime }];
  }

  const bytes = zipSync(entries, { level: 6 });
  const files = Object.keys(entries);

  return {
    filename: `${slug}-repro-bundle.zip`,
    mimeType: 'application/zip',
    bytes,
    files,
    summary: {
      title,
      tableName: table.name,
      tableKind: table.kind,
      reviewerScore: audit.score,
      reviewerGrade: audit.grade,
      byteLength: bytes.byteLength,
      fileCount: files.length,
      engineVersion,
      dataCsvSha256,
      rawDataSha256: reproSummary.rawDataSha256,
      resultsSha256: reproSummary.resultsSha256,
      lockStatus: reproSummary.lockVerification.status,
      aiDataMutationCount: reproSummary.aiDataMutations.length,
      aiExclusionMutationCount: reproSummary.aiExclusionMutations.length,
      aiTransformMutationCount: reproSummary.aiTransformMutations.length,
      aiUnclassifiedActionCount: reproSummary.aiUnclassifiedActions.length,
      parityStatus,
    },
  };
}
