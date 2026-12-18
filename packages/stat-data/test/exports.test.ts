import { describe, expect, it } from 'vitest';
import {
  createDefaultPlotSpec,
  type ColumnTable,
  type CorrelationAnalysisResult,
  type NonlinearRegressionResult,
  type PcaAnalysisResult,
  type RocAnalysisResult,
  type SurvivalAnalysisResult,
} from '@sigcurve/stat-core/schema';
import {
  buildColumnPlotScene,
  buildHeatmapPlotScene,
  buildLayoutScene,
  buildPcaBiplotScene,
  buildPcaScreeScene,
  buildPlotScene,
  buildRocPlotScene,
  buildXyPlotScene,
  composeMultiPanelFigure,
} from '@sigcurve/stat-core';
import {
  FLOWCYTO_PZFX_HANDOFF_FIXTURE,
  createDoseResponseWorkspace,
  createKaplanMeierWorkspace,
  createMultiPanelShowcaseWorkspace,
  createNestedSuperPlotWorkspace,
  createTwoWayRmMissingWorkspace,
} from '../src/fixtures/index.js';
import { readPzfx } from '../src/codecs/pzfx.js';
import { auditPublicationSvg, exportSceneToSvg } from '../src/export/svg.js';
import { exportSceneToPdf } from '../src/export/pdf.js';
import { exportSceneToEps } from '../src/export/eps.js';
import { exportSceneToPng, exportSceneToTiff, rasterizeScene } from '../src/export/raster.js';
import {
  buildNotionEmbedUrl,
  buildNotionPagePayload,
  exportNotionMarkdown,
  publishWorkspaceToNotion,
  validateNotionId,
} from '../src/export/notion.js';

function makeSampleColumnTable(): ColumnTable {
  return {
    id: 'tbl-col-sample',
    name: 'Cytokine Secretion',
    kind: 'column',
    yTitle: 'IL-6',
    yUnits: 'pg/mL',
    columns: [
      { id: 'ctrl', name: 'Vehicle', values: [12.1, 14.3, 11.8, 13.5, 15.2, 12.9] },
      { id: 'drugA', name: 'Drug A', values: [28.4, 31.2, 26.9, 30.1, 29.5, 32.0] },
      { id: 'drugB', name: 'Drug B', values: [44.2, 48.1, 42.6, 46.5, 49.0, 45.3] },
    ],
    exclusions: [],
  };
}

describe('SceneGraph Publication Plots & Multi-Panel Composer', () => {
  it('defaults Column plots to points_mean_sd (individual points + Mean ± SD) and supports all variants', () => {
    const tbl = makeSampleColumnTable();
    const spec = createDefaultPlotSpec({
      id: 'p-col',
      name: 'IL-6 Secretion',
      sourceId: tbl.id,
      kind: 'column',
      yTitle: 'IL-6 (pg/mL)',
    });
    expect(spec.representation).toBe('points_mean_sd');

    const scene = buildColumnPlotScene({ table: tbl, spec });
    const svg = exportSceneToSvg(scene);
    const audit = auditPublicationSvg(svg);
    expect(audit.valid).toBe(true);
    expect(audit.hasPhysicalMmDimensions).toBe(true);
    expect(audit.hasMatchingViewBox).toBe(true);
    expect(audit.clippedTextCount).toBe(0);
    expect(audit.hasSquareAxisLinecap).toBe(true);
    expect(audit.layerIds).toContain('layer-data-points');
    expect(audit.layerIds).toContain('layer-error-bars');
    expect(svg).toContain('data-role="data-point"');
    expect(svg).toContain('data-role="summary-center"');

    // Verify alternative representations render cleanly
    for (const rep of ['bar_points_sd', 'box_points', 'violin_points', 'raincloud', 'before_after'] as const) {
      const altScene = buildColumnPlotScene({ table: tbl, spec: { ...spec, representation: rep } });
      const altAudit = auditPublicationSvg(exportSceneToSvg(altScene));
      expect(altAudit.valid).toBe(true);
    }
  });

  it('renders XY + 4PL fit curves + 95% confidence band + EC50 callout node + excluded cross', () => {
    const ws = createDoseResponseWorkspace();
    const xyTbl = ws.tables[0];
    if (xyTbl.kind !== 'xy') throw new Error('expected xy');

    const curvePoints = Array.from({ length: 40 }, (_, i) => {
      const x = -10 + (i / 39) * 5.5;
      const y = 5 + 95 / (1 + Math.pow(10, (-7.8 - x) * -1.15));
      return { x, y, ciLower: y - 3.5, ciUpper: y + 3.5 };
    });

    const mockFit: NonlinearRegressionResult = {
      kind: 'nonlinear_regression',
      equationId: 'log_inhibitor_4pl',
      equationName: '4PL Inhibitor',
      equationFormula: 'Y = Bottom + (Top - Bottom)/(1 + 10^((LogIC50 - X)*HillSlope))',
      weighting: 'none',
      robustLoss: 'none',
      ciMethod: 'profile_likelihood',
      alpha: 0.05,
      isGlobalFit: false,
      fits: [
        {
          seriesId: 'drug-a',
          seriesName: 'Compound A (Potent)',
          converged: true,
          ambiguous: false,
          iterations: 12,
          nPoints: 35,
          nExcluded: 1,
          df: 31,
          ssr: 42.1,
          syx: 1.16,
          rSquared: 0.998,
          adjustedRSquared: 0.997,
          aicc: 12.4,
          parameters: [
            { name: 'Bottom', value: 5.1, se: 0.5, ciLower: 4.1, ciUpper: 6.1, ciStatus: 'bounded', constraint: 'free' },
            { name: 'Top', value: 99.6, se: 0.7, ciLower: 98.2, ciUpper: 101.0, ciStatus: 'bounded', constraint: 'free' },
            { name: 'LogIC50', value: -7.8, se: 0.04, ciLower: -7.88, ciUpper: -7.72, ciStatus: 'bounded', constraint: 'free' },
            { name: 'HillSlope', value: -1.15, se: 0.08, ciLower: -1.31, ciUpper: -0.99, ciStatus: 'bounded', constraint: 'free' },
          ],
          residuals: [],
          curvePoints,
        },
      ],
    };

    const scene = buildXyPlotScene({ table: xyTbl, spec: ws.plots[0], fits: [mockFit] });
    const svg = exportSceneToSvg(scene);
    const audit = auditPublicationSvg(svg);
    expect(audit.valid).toBe(true);
    expect(svg).toContain('layer-confidence-bands');
    expect(svg).toContain('layer-fit-curves');
    expect(svg).toContain('data-role="ec50-node"');
    expect(svg).toContain('data-role="excluded-point"');
  });

  it('renders SuperPlot, Grouped 2-way RM, Survival+RiskTable, ROC, Heatmap, PCA Scree/Biplot, and Multi-Panel Layout', () => {
    // 1. Nested SuperPlot
    const spWs = createNestedSuperPlotWorkspace();
    const spScene = buildPlotScene(spWs.plots[0], spWs.tables[0]);
    const spSvg = exportSceneToSvg(spScene);
    expect(auditPublicationSvg(spSvg).valid).toBe(true);
    expect(spSvg).toContain('data-role="technical-point"');
    expect(spSvg).toContain('data-role="bio-replicate-mean"');

    // 2. Grouped 2-way RM
    const rmWs = createTwoWayRmMissingWorkspace();
    const rmScene = buildPlotScene(rmWs.plots[0], rmWs.tables[0]);
    expect(auditPublicationSvg(exportSceneToSvg(rmScene)).valid).toBe(true);

    // 3. Survival + aligned RiskTable
    const kmWs = createKaplanMeierWorkspace();
    const mockSurvRes: SurvivalAnalysisResult = {
      kind: 'survival',
      alpha: 0.05,
      comparisonTest: 'log_rank',
      curves: [
        {
          armId: 'arm-control',
          armName: 'Vehicle Control',
          nTotal: 20,
          nEvents: 16,
          nCensored: 4,
          medianSurvival: 42,
          medianCiLower: 34,
          medianCiUpper: 55,
          points: [
            { time: 0, survival: 1, se: 0, ciLower: 1, ciUpper: 1, atRisk: 20, events: 0, censored: 0 },
            { time: 30, survival: 0.7, se: 0.1, ciLower: 0.45, ciUpper: 0.85, atRisk: 14, events: 6, censored: 1 },
            { time: 60, survival: 0.3, se: 0.11, ciLower: 0.12, ciUpper: 0.51, atRisk: 6, events: 8, censored: 2 },
            { time: 84, survival: 0.1, se: 0.07, ciLower: 0.02, ciUpper: 0.28, atRisk: 2, events: 2, censored: 1 },
          ],
        },
        {
          armId: 'arm-therapy',
          armName: 'Targeted Therapy',
          nTotal: 20,
          nEvents: 10,
          nCensored: 10,
          medianSurvival: 86,
          medianCiLower: 72,
          medianCiUpper: null,
          points: [
            { time: 0, survival: 1, se: 0, ciLower: 1, ciUpper: 1, atRisk: 20, events: 0, censored: 0 },
            { time: 40, survival: 0.85, se: 0.08, ciLower: 0.61, ciUpper: 0.95, atRisk: 17, events: 3, censored: 2 },
            { time: 86, survival: 0.5, se: 0.12, ciLower: 0.26, ciUpper: 0.71, atRisk: 10, events: 5, censored: 3 },
            { time: 120, survival: 0.4, se: 0.12, ciLower: 0.18, ciUpper: 0.62, atRisk: 5, events: 2, censored: 5 },
          ],
        },
      ],
      riskTable: { times: [0, 30, 60, 90, 120], arms: [] },
      comparison: { test: 'log_rank', chi2: 9.42, df: 1, pValue: 0.00215, significant: true, stars: '**' },
      hazardRatio: {
        armAId: 'arm-control',
        armBId: 'arm-therapy',
        mantelHaenszel: { hr: 0.34, ciLower: 0.16, ciUpper: 0.72 },
        logRank: { hr: 0.36, ciLower: 0.17, ciUpper: 0.76 },
      },
    };
    const kmScene = buildPlotScene(kmWs.plots[0], kmWs.tables[0], [mockSurvRes]);
    const kmSvg = exportSceneToSvg(kmScene);
    expect(auditPublicationSvg(kmSvg).valid).toBe(true);
    expect(kmSvg).toContain('No. at risk');
    expect(kmSvg).toContain('HR = 0.34');

    // 4. ROC Curve
    const rocRes: RocAnalysisResult = {
      kind: 'roc',
      alpha: 0.05,
      seMethod: 'delong',
      curves: [
        {
          id: 'biomarker-a',
          name: 'Serum Marker A',
          nControl: 25,
          nCase: 25,
          auc: 0.912,
          se: 0.041,
          ciLower: 0.832,
          ciUpper: 0.992,
          pValue: 1e-7,
          optimalCutoff: { threshold: 5.2, sensitivity: 0.88, specificity: 0.84, youdenJ: 0.72 },
          points: [
            { threshold: 20, sensitivity: 0, specificity: 1, fpr: 0, sensCiLower: 0, sensCiUpper: 0.1, specCiLower: 0.9, specCiUpper: 1 },
            { threshold: 8, sensitivity: 0.72, specificity: 0.96, fpr: 0.04, sensCiLower: 0.5, sensCiUpper: 0.88, specCiLower: 0.8, specCiUpper: 1 },
            { threshold: 5.2, sensitivity: 0.88, specificity: 0.84, fpr: 0.16, sensCiLower: 0.7, sensCiUpper: 0.97, specCiLower: 0.65, specCiUpper: 0.95 },
            { threshold: 0, sensitivity: 1, specificity: 0, fpr: 1, sensCiLower: 0.9, sensCiUpper: 1, specCiLower: 0, specCiUpper: 0.1 },
          ],
        },
      ],
    };
    const rocScene = buildRocPlotScene({ result: rocRes });
    expect(auditPublicationSvg(exportSceneToSvg(rocScene)).valid).toBe(true);

    // 5. Correlation Heatmap
    const corrRes: CorrelationAnalysisResult = {
      kind: 'correlation',
      method: 'pearson',
      alpha: 0.05,
      variableIds: ['il6', 'tnf', 'il10'],
      variableNames: ['IL-6', 'TNF-α', 'IL-10'],
      rMatrix: [
        [1, 0.92, -0.84],
        [0.92, 1, -0.78],
        [-0.84, -0.78, 1],
      ],
      pMatrix: [
        [0, 0.0001, 0.001],
        [0.0001, 0, 0.004],
        [0.001, 0.004, 0],
      ],
      nMatrix: [
        [12, 12, 12],
        [12, 12, 12],
        [12, 12, 12],
      ],
      pairs: [],
    };
    const hmScene = buildHeatmapPlotScene({ result: corrRes });
    expect(auditPublicationSvg(exportSceneToSvg(hmScene)).valid).toBe(true);

    // 6. PCA Scree & Biplot
    const pcaRes: PcaAnalysisResult = {
      kind: 'pca',
      standardize: true,
      nSamples: 6,
      nVariables: 3,
      variableIds: ['il6', 'tnf', 'il10'],
      variableNames: ['IL-6', 'TNF-α', 'IL-10'],
      sampleLabels: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'],
      sampleGroups: ['Ctrl', 'Ctrl', 'Ctrl', 'Disease', 'Disease', 'Disease'],
      eigenvalues: [2.4, 0.45, 0.15],
      varianceExplained: [0.8, 0.15, 0.05],
      cumulativeVariance: [0.8, 0.95, 1.0],
      scores: [
        [-1.8, 0.3], [-1.5, -0.2], [-1.7, 0.1],
        [1.6, 0.4], [1.9, -0.3], [1.5, -0.2],
      ],
      loadings: [
        [0.62, 0.2],
        [0.58, -0.3],
        [-0.53, 0.45],
      ],
    };
    expect(auditPublicationSvg(exportSceneToSvg(buildPcaScreeScene({ result: pcaRes }))).valid).toBe(true);
    expect(auditPublicationSvg(exportSceneToSvg(buildPcaBiplotScene({ result: pcaRes }))).valid).toBe(true);

    // 7. Multi-Panel Figure Composer (Nature 2-col: 183mm, lowercase bold a, b)
    const mpWs = createMultiPanelShowcaseWorkspace();
    const mpScene = buildLayoutScene(mpWs.layouts[0], mpWs);
    const mpSvg = exportSceneToSvg(mpScene);
    const mpAudit = auditPublicationSvg(mpSvg);
    expect(mpAudit.valid).toBe(true);
    expect(mpScene.widthMm).toBe(183);
    expect(mpSvg).toContain('data-role="panel-label"');
    expect(mpSvg).toContain('>a</text>');
    expect(mpSvg).toContain('>b</text>');
  });
});

describe('Vector PDF 1.4, EPS Level 2, and Zero-Dep Supersampled PNG & TIFF Exporters', () => {
  it('exports valid Vector PDF 1.4, EPS, PNG (with pHYs DPI), and TIFF (deflate & raw) for single & multi-panel scenes', () => {
    const ws = createMultiPanelShowcaseWorkspace();
    const singleScene = buildPlotScene(ws.plots[0], ws.tables[0]);
    const multiScene = buildLayoutScene(ws.layouts[0], ws);

    // Vector PDF 1.4
    const pdfBytes = exportSceneToPdf(singleScene);
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfText).toContain('/MediaBox [0 0 252.283 184.252]');
    expect(pdfText).toContain('/BaseFont /Helvetica');
    expect(pdfText.trimEnd().endsWith('%%EOF')).toBe(true);

    const mpPdfBytes = exportSceneToPdf(multiScene);
    expect(new TextDecoder('latin1').decode(mpPdfBytes)).toContain('/MediaBox [0 0 518.74');

    // PostScript Level 2 EPS
    const epsText = exportSceneToEps(singleScene);
    expect(epsText.startsWith('%!PS-Adobe-3.0 EPSF-3.0')).toBe(true);
    expect(epsText).toContain('%%HiResBoundingBox: 0.000 0.000 252.283 184.252');
    expect(epsText.trimEnd().endsWith('%%EOF')).toBe(true);

    // Zero-Dep Supersampled PNG (verify exact dimensions + PNG magic + pHYs DPI chunk + rendered non-white pixels)
    const img = rasterizeScene(singleScene, { dpi: 150, supersample: 2 });
    expect(img.width).toBe(Math.round((89 / 25.4) * 150));
    expect(img.height).toBe(Math.round((65 / 25.4) * 150));
    let nonWhitePixels = 0;
    for (let i = 0; i < img.rgba.length; i += 4) {
      if (img.rgba[i] < 250 || img.rgba[i + 1] < 250 || img.rgba[i + 2] < 250) nonWhitePixels++;
    }
    expect(nonWhitePixels).toBeGreaterThan(500);

    const pngBytes = exportSceneToPng(singleScene, { dpi: 150, supersample: 2 });
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(new TextDecoder('latin1').decode(pngBytes)).toContain('pHYs');

    // Baseline TIFF (Deflate & Uncompressed)
    const tiffDeflate = exportSceneToTiff(singleScene, { dpi: 150, supersample: 1, compression: 'deflate' });
    expect(Array.from(tiffDeflate.subarray(0, 4))).toEqual([0x49, 0x49, 42, 0]);
    const tiffRaw = exportSceneToTiff(singleScene, { dpi: 72, supersample: 1, compression: 'none' });
    expect(Array.from(tiffRaw.subarray(0, 4))).toEqual([0x49, 0x49, 42, 0]);
    expect(tiffRaw.byteLength).toBeGreaterThan(tiffDeflate.byteLength * 0.2);

    // Multi-panel rasterization (verifies translated panel clips work cleanly)
    const mpPng = exportSceneToPng(multiScene, { dpi: 72, supersample: 1 });
    expect(Array.from(mpPng.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    // Direct composeMultiPanelFigure check
    const composed = composeMultiPanelFigure({
      journalPreset: 'cell-2col',
      panels: [
        { id: 'p1', xMm: 4, yMm: 4, scene: singleScene },
      ],
    });
    expect(composed.widthMm).toBe(174);

    // End-to-end FlowCyto .pzfx handoff -> Grouped points_mean_sd -> SVG + PNG
    const fc = readPzfx(FLOWCYTO_PZFX_HANDOFF_FIXTURE);
    const fcTable = fc.workspace.tables[0];
    const fcPlot = createDefaultPlotSpec({
      id: 'plot-flowcyto',
      name: 'FlowCyto Populations',
      sourceId: fcTable.id,
      kind: 'grouped',
      yTitle: '% of Parent',
    });
    const fcScene = buildPlotScene(fcPlot, fcTable);
    expect(auditPublicationSvg(exportSceneToSvg(fcScene)).valid).toBe(true);
    const fcPng = exportSceneToPng(fcScene, { dpi: 100, supersample: 1 });
    expect(Array.from(fcPng.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });
});

describe('Notion ELN Markdown, Block Payload & Multipart PNG Publisher', () => {
  it('generates Markdown + LaTeX, embed URLs, paginated API payloads, and uploads multipart PNGs safely', async () => {
    const ws = createDoseResponseWorkspace();
    const embedUrl = buildNotionEmbedUrl('https://jameshyojaelee.github.io/SigCurve/', {
      fixture: 'dose-response-4pl',
      plotId: 'plot-ic50',
      theme: 'light',
    });
    expect(embedUrl).toContain('embed=notion');
    expect(embedUrl).toContain('fixture=dose-response-4pl');

    const md = exportNotionMarkdown({
      workspace: ws,
      embedUrl,
      methodsParagraph: 'IC50 curves were fitted with 4PL nonlinear regression in SigCurve v0.1.0.',
    });
    expect(md).toContain('# Kinase Inhibitor IC50 Dose–Response (4PL)');
    expect(md).toContain('Non-Destructive Exclusion Audit Trail');
    expect(md).toContain('Pipetting air bubble');
    expect(md).toContain('Methods Paragraph');

    const validId = validateNotionId('0123456789abcdef0123456789abcdef');
    expect(validId).toBe('01234567-89ab-cdef-0123-456789abcdef');
    expect(() => validateNotionId('not-a-uuid')).toThrow(/Invalid Notion ID/);

    const built = buildNotionPagePayload({ workspace: ws, embedUrl }, { parentPageId: validId });
    expect(built.totalBlocks).toBeGreaterThan(2);

    // Test 2-step multipart PNG upload + page creation via mock fetch
    const calls: Array<{ url: string; method: string; isFormData: boolean }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, method: init?.method ?? 'GET', isFormData: init?.body instanceof FormData });
      if (url.endsWith('/v1/file_uploads')) {
        return new Response(JSON.stringify({ id: 'fu_test_123' }), { status: 200 });
      }
      if (url.includes('/v1/file_uploads/fu_test_123/send')) {
        return new Response(JSON.stringify({ id: 'fu_test_123', status: 'uploaded' }), { status: 200 });
      }
      if (url.endsWith('/v1/pages')) {
        return new Response(JSON.stringify({ id: 'page_abc', url: 'https://www.notion.so/page_abc' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const scene = buildPlotScene(ws.plots[0], ws.tables[0]);
    const pngBytes = exportSceneToPng(scene, { dpi: 72, supersample: 1 });
    const pub = await publishWorkspaceToNotion(
      { workspace: ws, embedUrl },
      {
        token: 'secret_test_token_xyz',
        parentPageId: validId,
        plots: [{ filename: 'ic50.png', caption: 'IC50 Curve', pngBytes }],
        fetchImpl: mockFetch,
      },
    );
    expect(pub.pageId).toBe('page_abc');
    expect(pub.uploadedFileIds).toEqual(['fu_test_123']);
    expect(calls).toHaveLength(3);
    expect(calls[1].isFormData).toBe(true);

    // Verify untrusted origin is blocked when no injected fetch is used
    await expect(
      publishWorkspaceToNotion(
        { workspace: ws },
        { token: 'secret_token', parentPageId: validId, apiBaseUrl: 'https://evil.example.com' },
      ),
    ).rejects.toThrow(/untrusted Notion API origin/i);
  });
});
