import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import {
  buildSurvivalPlotScene,
  estimateTextWidthMm,
  evaluateWorkspace,
  type SceneTextNode,
} from '@sigcurve/stat-core';
import {
  createEmptyWorkspace,
  parseWorkspace,
  type ColumnTable,
  type MultipleVariablesTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  createDoseResponseWorkspace,
  createKaplanMeierWorkspace,
  createNestedSuperPlotWorkspace,
} from '../src/fixtures/index.js';
import { deserializeWorkspace } from '../src/codecs/workspace.js';
import { auditPublicationSvg, exportSceneToSvg } from '../src/export/svg.js';
import {
  MAX_NOTION_EMBED_PAYLOAD_BYTES,
  buildNotionDatabaseRowPayload,
  buildNotionEmbedUrl,
  decodeNotionEmbedPayload,
  encodeNotionEmbedPayload,
  importFromNotionTable,
  publishNotionDatabaseRow,
  validateNotionId,
} from '../src/export/notion.js';
import {
  ELN_FORMAT_CATALOG,
  exportBenchlingEntry,
  exportElabFtwExperiment,
  exportElnPackage,
  exportJupyterNotebook,
  exportObsidianBundle,
  exportOverleafLatex,
  exportQuartoDocument,
  exportRoCrateElnArchive,
} from '../src/export/eln.js';

function getTextNodesByRole(scene: ReturnType<typeof buildSurvivalPlotScene>, role: string): SceneTextNode[] {
  const out: SceneTextNode[] = [];
  for (const layer of scene.layers) {
    for (const node of layer.nodes) {
      if (node.kind === 'text' && node.dataAttr?.role === role) {
        out.push(node);
      }
    }
  }
  return out;
}

describe('Astra 6.3 Survival Risk-Table Dynamic Label Margin & Clearance', () => {
  const baseStepsA = [
    { time: 0, survival: 1, atRisk: 20, events: 0, censored: 0 },
    { time: 30, survival: 0.7, atRisk: 14, events: 6, censored: 0 },
    { time: 60, survival: 0.3, atRisk: 6, events: 8, censored: 1 },
    { time: 90, survival: 0.1, atRisk: 2, events: 2, censored: 1 },
  ];
  const baseStepsB = [
    { time: 0, survival: 1, atRisk: 20, events: 0, censored: 0 },
    { time: 40, survival: 0.85, atRisk: 17, events: 3, censored: 1 },
    { time: 80, survival: 0.55, atRisk: 11, events: 5, censored: 2 },
    { time: 120, survival: 0.4, atRisk: 5, events: 2, censored: 3 },
  ];

  it('gives >= 4.5 mm edge-to-edge clearance before t=0 risk counts without truncating <= 24 char arm names', () => {
    const scene = buildSurvivalPlotScene({
      title: 'Overall Survival',
      widthMm: 89,
      arms: [
        { id: 'ctrl', label: 'Vehicle Control', steps: baseStepsA },
        { id: 'tx', label: 'Targeted Therapy', steps: baseStepsB },
      ],
      showRiskTable: true,
    });

    const svg = exportSceneToSvg(scene);
    expect(auditPublicationSvg(svg).valid).toBe(true);

    const armLabels = getTextNodesByRole(scene, 'risk-table-arm');
    const cellsAt0 = getTextNodesByRole(scene, 'risk-table-cell').filter(
      (n) => n.dataAttr?.time === '0',
    );
    expect(armLabels).toHaveLength(2);
    expect(cellsAt0).toHaveLength(2);

    // Neither 15-char nor 16-char arm label should be truncated
    expect(armLabels[0].text).toBe('Vehicle Control');
    expect(armLabels[1].text).toBe('Targeted Therapy');

    for (let i = 0; i < armLabels.length; i += 1) {
      const lbl = armLabels[i];
      const cell0 = cellsAt0[i];
      const countHalfW = estimateTextWidthMm(cell0.text, cell0.fontSizePt, false) / 2;
      const edgeToEdgeGapMm = cell0.x - countHalfW - lbl.x;
      expect(edgeToEdgeGapMm).toBeGreaterThanOrEqual(4.49);

      // Left edge of arm label stays inside the canvas (never clipped off x < 0)
      const labelW = estimateTextWidthMm(lbl.text, lbl.fontSizePt, true);
      expect(lbl.x - labelW).toBeGreaterThanOrEqual(0);
    }
  });

  it('truncates gracefully only above 24 chars and preserves >= 4.5 mm clearance even on narrow Science 1-col panels', () => {
    const longArm = 'Combination Anti-PD1 + Platinum Chemotherapy Cohort';
    const mediumArm = 'Vehicle + Isotype Ctrl'; // 22 chars (<= 24)

    const standardScene = buildSurvivalPlotScene({
      widthMm: 89,
      arms: [
        { id: 'a1', label: mediumArm, steps: baseStepsA },
        { id: 'a2', label: longArm, steps: baseStepsB },
      ],
      showRiskTable: true,
    });
    const stdLabels = getTextNodesByRole(standardScene, 'risk-table-arm');
    expect(stdLabels[0].text).toBe(mediumArm);
    expect(stdLabels[1].text.length).toBeLessThanOrEqual(24);
    expect(stdLabels[1].text.endsWith('…')).toBe(true);

    // Narrow 57 mm Science 1-column stress test with 3-digit risk count at t=0
    const narrowScene = buildSurvivalPlotScene({
      widthMm: 57,
      arms: [
        {
          id: 'n1',
          label: mediumArm,
          steps: baseStepsA.map((s) => ({ ...s, atRisk: s.atRisk * 12 })),
        },
        {
          id: 'n2',
          label: longArm,
          steps: baseStepsB.map((s) => ({ ...s, atRisk: s.atRisk * 12 })),
        },
      ],
      showRiskTable: true,
    });

    expect(auditPublicationSvg(exportSceneToSvg(narrowScene)).valid).toBe(true);
    const narrowLabels = getTextNodesByRole(narrowScene, 'risk-table-arm');
    const narrowCells0 = getTextNodesByRole(narrowScene, 'risk-table-cell').filter(
      (n) => n.dataAttr?.time === '0',
    );
    for (let i = 0; i < narrowLabels.length; i += 1) {
      const lbl = narrowLabels[i];
      const cell0 = narrowCells0[i];
      const countHalfW = estimateTextWidthMm(cell0.text, cell0.fontSizePt, false) / 2;
      expect(cell0.x - countHalfW - lbl.x).toBeGreaterThanOrEqual(4.49);
      const labelW = estimateTextWidthMm(lbl.text, lbl.fontSizePt, true);
      expect(lbl.x - labelW).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('Supercharged Notion Database Row Publisher, Self-Contained Embed Codec & Table Importer', () => {
  it('builds Notion Database Row payload with all 8 experiment properties, callouts, tables, R/Python toggles & PNG placeholders', () => {
    const ws = createKaplanMeierWorkspace();
    const dbId = validateNotionId('abcdef0123456789abcdef0123456789');
    const built = buildNotionDatabaseRowPayload(ws, {
      databaseId: dbId,
      notes: 'Pre-clinical xenograft survival cohort.',
    });

    expect(built.payload.parent).toEqual({ type: 'database_id', database_id: dbId });
    const props = built.payload.properties as Record<string, Record<string, unknown>>;
    expect(props).toHaveProperty('Name');
    expect(props).toHaveProperty('Assay Type');
    expect(props).toHaveProperty('Headline Metric');
    expect(props).toHaveProperty('Primary p-value');
    expect(props).toHaveProperty('Sample Size (n)');
    expect(props).toHaveProperty('Integrity / Assumptions');
    expect(props).toHaveProperty('Software');
    expect(props).toHaveProperty('Date');

    expect(built.propertiesPreview.assayType).toBe('Kaplan-Meier Survival');
    expect(built.propertiesPreview.sampleSize).toBeGreaterThan(20);
    expect(typeof built.propertiesPreview.primaryPValue).toBe('number');
    expect(built.propertiesPreview.primaryPValue!).toBeLessThan(0.05);
    expect(built.propertiesPreview.software).toContain('SigCurve');
    expect(built.imagePlaceholders.length).toBeGreaterThanOrEqual(1);

    // Check rich children block types: callout, table, Methods callout, R & Python toggle blocks
    const allBlocks = [...built.payload.children, ...built.remainingChunks.flat()];
    expect(built.payload.children.length).toBeLessThanOrEqual(100);
    expect(allBlocks.some((b) => b.type === 'callout')).toBe(true);
    expect(allBlocks.some((b) => b.type === 'table')).toBe(true);

    const toggles = allBlocks.filter((b) => b.type === 'toggle');
    expect(toggles).toHaveLength(2);
    const toggleLanguages = toggles.map((t) => {
      const inner = (t.toggle as { children?: Array<{ code?: { language?: string } }> }).children ?? [];
      return inner[0]?.code?.language;
    });
    expect(toggleLanguages).toEqual(['r', 'python']);
  });

  it('publishes Notion Database Row with multipart PNG upload via injectable fetch and blocks untrusted origins', async () => {
    const ws = createDoseResponseWorkspace();
    const dbId = '11112222333344445555666677778888';
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requests.push({ url, method: init?.method ?? 'GET', body: init?.body });
      if (url.endsWith('/v1/file_uploads')) {
        return new Response(JSON.stringify({ id: 'fu_db_row_1' }), { status: 200 });
      }
      if (url.endsWith('/v1/file_uploads/fu_db_row_1/send')) {
        return new Response(JSON.stringify({ id: 'fu_db_row_1', status: 'uploaded' }), { status: 200 });
      }
      if (url.endsWith('/v1/pages')) {
        return new Response(
          JSON.stringify({ id: 'page_db_row_99', url: 'https://www.notion.so/page_db_row_99' }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const res = await publishNotionDatabaseRow(ws, {
      token: 'ntn_super_secret_token_999',
      databaseId: dbId,
      plots: [{ filename: 'ic50.png', caption: '4PL Dose-Response', pngBytes: fakePng }],
      fetchImpl: mockFetch,
    });

    expect(res.pageId).toBe('page_db_row_99');
    expect(res.targetType).toBe('database');
    expect(res.uploadedFileIds).toEqual(['fu_db_row_1']);
    expect(res.propertiesPreview.assayType).toBe('Dose-Response (4PL)');
    expect(requests).toHaveLength(3);
    expect(requests[1].body instanceof FormData).toBe(true);

    const createdPayload = JSON.parse(String(requests[2].body)) as {
      children: Array<{ type: string; image?: { file_upload?: { id: string } } }>;
    };
    expect(
      createdPayload.children.some(
        (b) => b.type === 'image' && b.image?.file_upload?.id === 'fu_db_row_1',
      ),
    ).toBe(true);

    // Reject untrusted origin when no fetchImpl is injected
    await expect(
      publishNotionDatabaseRow(ws, {
        token: 'ntn_secret',
        databaseId: dbId,
        apiBaseUrl: 'https://malicious.example.org',
      }),
    ).rejects.toThrow(/untrusted Notion API origin/i);
  });

  it('round-trips custom workspaces through deflate+base64url Notion embed payloads (<= 32 KB cap)', () => {
    const ws = createDoseResponseWorkspace();
    const encoded = encodeNotionEmbedPayload(ws, 'plot-ic50');

    expect(encoded.startsWith('sc1.')).toBe(true);
    expect(encoded.length).toBeLessThanOrEqual(MAX_NOTION_EMBED_PAYLOAD_BYTES);
    expect(/^[A-Za-z0-9\-_]+$/.test(encoded.slice(4))).toBe(true);

    // Direct decode
    const decoded = decodeNotionEmbedPayload(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded?.version).toBe(1);
    expect(decoded?.plotId).toBe('plot-ic50');
    expect(decoded?.workspace.name).toBe(ws.name);
    expect(decoded?.workspace.tables[0].exclusions).toHaveLength(1);

    // Full URL build + decode unwrap
    const url = buildNotionEmbedUrl('https://jameshyojaelee.github.io/SigCurve/', {
      payload: encoded,
      plotId: 'plot-ic50',
      theme: 'light',
    });
    expect(url).toContain('embed=notion');
    expect(url).toContain('payload=sc1.');
    const fromUrl = decodeNotionEmbedPayload(url);
    expect(fromUrl?.workspace.id).toBe(ws.id);

    // Reject malformed, corrupted, or oversized tokens cleanly
    expect(decodeNotionEmbedPayload('')).toBeNull();
    expect(decodeNotionEmbedPayload('v2.abc')).toBeNull();
    expect(decodeNotionEmbedPayload('sc1.!!!invalid!!!')).toBeNull();
    expect(decodeNotionEmbedPayload(`sc1.${'A'.repeat(MAX_NOTION_EMBED_PAYLOAD_BYTES + 10)}`)).toBeNull();

    // Enforce hard 32 KB limit on huge incompressible workspaces
    const hugeWs = createEmptyWorkspace({ id: 'ws-huge', name: 'Huge Random Matrix' });
    const cols = Array.from({ length: 12 }, (_, ci) => ({
      id: `c${ci}`,
      name: `Col ${ci}`,
      values: Array.from({ length: 500 }, (__, ri) =>
        Number((Math.sin(ci * 137 + ri * 97.3) * 1e6 + ri * 0.1234567).toFixed(7)),
      ),
    }));
    hugeWs.tables.push({
      id: 'tbl-huge',
      name: 'Huge',
      kind: 'column',
      columns: cols,
      exclusions: [],
    });
    expect(() => encodeNotionEmbedPayload(hugeWs)).toThrow(/32768 byte limit/);
  });

  it('imports pasted Notion Markdown pipe-tables (Column & XY) and Notion Database Query JSON cleanly', () => {
    // 1. Pasted Notion Markdown comparison table with NA missing value and row labels
    const mdColumn = `
## Cytokine ELISA Results

| Sample | Vehicle | **Drug A** | Drug B |
| :--- | ---: | ---: | ---: |
| Mouse 1 | 12.1 | \`28.4\` | 44.2 |
| Mouse 2 | 14.3 | NA | 48.1 |
| Mouse 3 | 11.8 | 26.9 | 42.6 |
`;
    const colTbl = importFromNotionTable(mdColumn) as ColumnTable;
    expect(colTbl.kind).toBe('column');
    expect(colTbl.name).toBe('Cytokine ELISA Results');
    expect(colTbl.rowTitles).toEqual(['Mouse 1', 'Mouse 2', 'Mouse 3']);
    expect(colTbl.columns.map((c) => c.name)).toEqual(['Vehicle', 'Drug A', 'Drug B']);
    expect(colTbl.columns[1].values).toEqual([28.4, null, 26.9]);

    // 2. Pasted Notion Markdown XY dose-response table
    const mdXy = `
| Log10 Conc (M) | Compound A | Compound B |
| ---: | ---: | ---: |
| -10 | 99.4 | 97.8 |
| -8 | 64.5 | 92.1 |
| -6 | 6.2 | 28.9 |
`;
    const xyTbl = importFromNotionTable(mdXy) as XYTable;
    expect(xyTbl.kind).toBe('xy');
    expect(xyTbl.xValues).toEqual([-10, -8, -6]);
    expect(xyTbl.series.map((s) => s.name)).toEqual(['Compound A', 'Compound B']);
    expect(xyTbl.series[0].subcolumns[0]).toEqual([99.4, 64.5, 6.2]);

    // 3. Notion Database Query JSON (`results[].properties`)
    const notionDbJson = {
      object: 'list',
      results: [
        {
          id: 'row-1',
          properties: {
            Name: { type: 'title', title: [{ plain_text: 'Exp-001' }] },
            Treatment: { type: 'select', select: { name: 'Vehicle' } },
            Viability: { type: 'number', number: 98.4 },
            IC50_nM: { type: 'formula', formula: { type: 'number', number: 15.8 } },
            Tags: { type: 'multi_select', multi_select: [{ name: 'Kinase' }, { name: '4PL' }] },
            Date: { type: 'date', date: { start: '2026-01-15' } },
          },
        },
        {
          id: 'row-2',
          properties: {
            Name: { type: 'title', title: [{ plain_text: 'Exp-002' }] },
            Treatment: { type: 'select', select: { name: 'Inhibitor' } },
            Viability: { type: 'number', number: 34.2 },
            IC50_nM: { type: 'formula', formula: { type: 'number', number: 251.0 } },
            Tags: { type: 'multi_select', multi_select: [{ name: 'Reference' }] },
            Date: { type: 'date', date: { start: '2026-01-16' } },
          },
        },
      ],
    };

    const mvTbl = importFromNotionTable(JSON.stringify(notionDbJson), {
      tableName: 'Notion Experiment Log',
    }) as MultipleVariablesTable;
    expect(mvTbl.kind).toBe('multiple_variables');
    expect(mvTbl.name).toBe('Notion Experiment Log');
    expect(mvTbl.columns[0].name).toBe('Name');
    expect(mvTbl.columns[0].kind).toBe('id');
    expect(mvTbl.columns.find((c) => c.name === 'Viability')?.kind).toBe('numeric');
    expect(mvTbl.columns.find((c) => c.name === 'Viability')?.values).toEqual([98.4, 34.2]);
    expect(mvTbl.columns.find((c) => c.name === 'IC50_nM')?.values).toEqual([15.8, 251]);
    expect(mvTbl.columns.find((c) => c.name === 'Tags')?.values).toEqual(['Kinase; 4PL', 'Reference']);

    // Schema-validate all 3 imported tables inside a canonical workspace
    const checkWs = createEmptyWorkspace({ id: 'ws-notion-import-check', name: 'Import Check' });
    checkWs.tables.push(colTbl, xyTbl, mvTbl);
    expect(() => parseWorkspace(checkWs)).not.toThrow();

    expect(() => importFromNotionTable('not a table at all')).toThrow(/Unrecognized Notion table/);
  });
});

describe('Full Multi-ELN Exporter Suite (Obsidian, Benchling, eLabFTW, RO-Crate .eln, Quarto, Jupyter, Overleaf LaTeX)', () => {
  it('exports Obsidian Vault Bundle with YAML frontmatter, wikilinks, callouts, [[@Related]] links & valid attachments', () => {
    const ws = createDoseResponseWorkspace();
    const bundle = exportObsidianBundle(ws, {
      relatedLinks: ['Related', 'Project-Kinase-Screen'],
      tags: ['kinase', 'oncology'],
      pngDpi: 72,
    });

    expect(bundle.format).toBe('obsidian');
    expect(bundle.filename.endsWith('.md')).toBe(true);
    expect(bundle.markdown.startsWith('---\n')).toBe(true);
    expect(bundle.markdown).toContain('sigcurve_version:');
    expect(bundle.markdown).toContain('headline_metric:');
    expect(bundle.markdown).toContain('verified:');
    const noteStem = bundle.filename.replace(/\.md$/, '');
    const svgFile = `${noteStem}-figure.svg`;
    const pngFile = `${noteStem}-figure.png`;
    const wsFile = `${noteStem}.sigcurve.json`;
    expect(bundle.markdown).toContain(`![[${svgFile}]]`);
    expect(bundle.markdown).toContain(`![[${pngFile}]]`);
    expect(bundle.markdown).toContain('> [!summary]');
    expect(bundle.markdown).toContain('> [!methods]');
    expect(bundle.markdown).toContain('[[@Related]]');
    expect(bundle.markdown).toContain('[[@Project-Kinase-Screen]]');

    expect(bundle.frontmatter.tags).toContain('sigcurve');
    expect(bundle.frontmatter.tags).toContain('kinase');
    expect(bundle.frontmatter.n).toBeGreaterThan(50);

    const svgText = bundle.attachments[svgFile] as string;
    expect(auditPublicationSvg(svgText).valid).toBe(true);
    const pngBytes = bundle.attachments[pngFile] as Uint8Array;
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const wsRoundTrip = deserializeWorkspace(bundle.attachments[wsFile] as string);
    expect(wsRoundTrip.id).toBe(ws.id);
  });

  it('exports Benchling HTML5 entry (with XSS escaping & inline SVG) + Benchling API v2 JSON payload', () => {
    const ws = createNestedSuperPlotWorkspace();
    const entry = exportBenchlingEntry(ws, {
      title: 'SuperPlot <script>alert(1)</script> Assay',
      benchlingFolderId: 'lib_folder_42',
      benchlingSchemaId: 'ts_schema_7',
    });

    expect(entry.format).toBe('benchling');
    expect(entry.html).toContain('<!DOCTYPE html>');
    expect(entry.html).toContain('<svg');
    expect(entry.html).toContain('class="sigcurve-methods"');
    expect(entry.html).not.toContain('<script>alert(1)</script>');
    expect(entry.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    expect(entry.apiPayload.name).toBe('SuperPlot <script>alert(1)</script> Assay');
    expect(entry.apiPayload.folderId).toBe('lib_folder_42');
    expect(entry.apiPayload.schemaId).toBe('ts_schema_7');
    expect(entry.apiPayload.fields.assayType.value).toBe('Nested / SuperPlot');
    expect(entry.apiPayload.days[0].notes.length).toBeGreaterThanOrEqual(2);
  });

  it('exports native eLabFTW Experiment JSON and valid open-standard .eln RO-Crate 1.1 ZIP archive', () => {
    const ws = createDoseResponseWorkspace();

    const elab = exportElabFtwExperiment(ws, { elabFtwCategoryId: 3, tags: ['IC50'] });
    expect(elab.format).toBe('elabftw');
    const parsedElab = JSON.parse(elab.json) as typeof elab.experiment;
    expect(parsedElab.category_id).toBe(3);
    expect(parsedElab.body).toContain('<svg');
    expect(parsedElab.metadata.extra_fields['Assay Type'].value).toBe('Dose-Response (4PL)');
    expect(parsedElab.metadata.extra_fields['Sample Size (n)'].value).toBeGreaterThan(50);

    // Open-standard .eln RO-Crate 1.1 ZIP archive
    const archive = exportRoCrateElnArchive(ws, {
      author: 'Dr. Ada Lovelace',
      pngDpi: 72,
    });
    expect(archive.format).toBe('ro-crate-eln');
    expect(archive.filename.endsWith('.eln')).toBe(true);
    // ZIP PK\x03\x04 magic header
    expect(Array.from(archive.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    // Decompress and verify single top-level directory containing all 8 RO-Crate files + flat JSON-LD metadata
    const unzipped = unzipSync(archive.bytes);
    const crateDir = archive.filename.replace(/\.eln$/, '');
    const expectedFiles = [
      'ro-crate-metadata.json',
      'index.html',
      'workspace.sigcurve.json',
      'figure.svg',
      'figure.png',
      'reproduce.R',
      'reproduce.py',
      'methods.txt',
    ];
    for (const f of expectedFiles) {
      const entryKey = `${crateDir}/${f}`;
      expect(unzipped[entryKey], `Missing RO-Crate entry: ${entryKey}`).toBeDefined();
      expect(unzipped[entryKey].byteLength).toBeGreaterThan(0);
    }

    const crateJson = JSON.parse(strFromU8(unzipped[`${crateDir}/ro-crate-metadata.json`])) as {
      '@context': string;
      '@graph': Array<Record<string, unknown>>;
    };
    expect(crateJson['@context']).toBe('https://w3id.org/ro/crate/1.1/context');
    const metaDesc = crateJson['@graph'].find((n) => n['@id'] === 'ro-crate-metadata.json');
    expect(metaDesc?.conformsTo).toEqual({ '@id': 'https://w3id.org/ro/crate/1.1' });
    expect(metaDesc?.sdPublisher).toEqual({ '@id': '#sigcurve-org' });
    expect(crateJson['@graph'].some((n) => n['@id'] === '#sigcurve-org' && n['@type'] === 'Organization')).toBe(true);
    const rootDataset = crateJson['@graph'].find((n) => n['@id'] === './');
    expect(rootDataset?.['@type']).toBe('Dataset');
    expect(rootDataset?.license).toEqual({ '@id': 'https://creativecommons.org/licenses/by/4.0/' });
    expect(crateJson['@graph'].some((n) => n['@id'] === 'https://creativecommons.org/licenses/by/4.0/' && n['@type'] === 'CreativeWork')).toBe(true);
    const hasPartIds = (rootDataset?.hasPart as Array<{ '@id': string }>).map((p) => p['@id']);
    expect(hasPartIds).toEqual(expectedFiles.slice(1));

    // Verify inner artifacts integrity
    expect(strFromU8(unzipped[`${crateDir}/index.html`])).toContain('<!DOCTYPE html>');
    expect(auditPublicationSvg(strFromU8(unzipped[`${crateDir}/figure.svg`])).valid).toBe(true);
    expect(Array.from(unzipped[`${crateDir}/figure.png`].subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(deserializeWorkspace(strFromU8(unzipped[`${crateDir}/workspace.sigcurve.json`])).id).toBe(ws.id);
    expect(strFromU8(unzipped[`${crateDir}/reproduce.R`])).toContain('ggplot');
    expect(strFromU8(unzipped[`${crateDir}/reproduce.py`])).toContain('matplotlib');
    expect(strFromU8(unzipped[`${crateDir}/methods.txt`])).toContain('STATISTICAL METHODS');
  });

  it('exports runnable Quarto (.qmd) and schema-valid Jupyter Notebook (.ipynb nbformat 4.5)', () => {
    const ws = createDoseResponseWorkspace();

    const qmdBoth = exportQuartoDocument(ws, { quartoEngine: 'both', author: 'Researcher' });
    expect(qmdBoth.filename.endsWith('.qmd')).toBe(true);
    expect(qmdBoth.qmd).toContain('```{python}');
    expect(qmdBoth.qmd).toContain('```{r}');
    expect(qmdBoth.qmd).toContain('#| label: fig-sigcurve-py');
    expect(qmdBoth.qmd).toContain('## Methods');

    const qmdR = exportQuartoDocument(ws, { quartoEngine: 'r' });
    expect(qmdR.qmd).toContain('engine: knitr');
    expect(qmdR.qmd).not.toContain('```{python}');

    const ipynb = exportJupyterNotebook(ws);
    expect(ipynb.filename.endsWith('.ipynb')).toBe(true);
    const parsed = JSON.parse(ipynb.json) as typeof ipynb.notebook;
    expect(parsed.nbformat).toBe(4);
    expect(parsed.nbformat_minor).toBe(5);
    expect(parsed.metadata.kernelspec).toMatchObject({ name: 'python3', language: 'python' });
    expect(parsed.cells).toHaveLength(4);
    expect(parsed.cells.map((c) => c.cell_type)).toEqual(['markdown', 'code', 'code', 'markdown']);

    const ids = new Set(parsed.cells.map((c) => c.id));
    expect(ids.size).toBe(4);
    for (const cell of parsed.cells) {
      expect(Array.isArray(cell.source)).toBe(true);
      if (cell.cell_type === 'code') {
        expect(cell.execution_count).toBeNull();
        expect(cell.outputs).toEqual([]);
      }
    }
    expect(parsed.cells[1].source.join('')).toContain('df_raw = pd.DataFrame');
    expect(parsed.cells[2].source.join('')).toContain('plt.subplots');
    expect(parsed.cells[2].source.join('')).toContain('plt.show()');
    expect(parsed.cells[3].source.join('')).toContain('## Methods');
  });

  it('exports publication Overleaf LaTeX booktabs table, physical-mm figure environment & methods .tex', () => {
    const ws = createKaplanMeierWorkspace();
    const evalRes = evaluateWorkspace(ws);
    const evaluatedWs = { ...ws, computedSnapshot: evalRes.snapshot };

    const latex = exportOverleafLatex(evaluatedWs);
    expect(latex.format).toBe('latex');
    expect(latex.filename.endsWith('.tex')).toBe(true);
    expect(latex.tableTex).toContain('\\begin{table}[htbp]');
    expect(latex.tableTex).toContain('\\toprule');
    expect(latex.tableTex).toContain('\\midrule');
    expect(latex.tableTex).toContain('\\bottomrule');
    expect(latex.figureTex).toContain('\\begin{figure}[htbp]');
    expect(latex.figureTex).toContain('\\includegraphics[width=');
    // Ensure math-mode p-value is not double-escaped as \$p
    expect(latex.figureTex).not.toContain('\\$p');
    expect(latex.methodsTex).toContain('\\subsection*{Statistical Analysis}');
    expect(latex.fullTex).toContain('\\usepackage{booktabs,graphicx,amsmath}');
  });

  it('dispatches all ELN formats through unified exportElnPackage and exposes ELN_FORMAT_CATALOG', () => {
    expect(ELN_FORMAT_CATALOG.length).toBe(8);
    const ws = createDoseResponseWorkspace();
    const formats = [
      'notion',
      'obsidian',
      'benchling',
      'elabftw',
      'ro-crate-eln',
      'ro-crate',
      'quarto',
      'jupyter',
      'latex',
    ] as const;

    for (const fmt of formats) {
      const pkg = exportElnPackage(ws, fmt, { pngDpi: 72 });
      expect(pkg.filename.length).toBeGreaterThan(3);
      expect(pkg.mimeType.length).toBeGreaterThan(3);
      if (fmt === 'ro-crate-eln' || fmt === 'ro-crate') {
        expect(pkg.format).toBe('ro-crate-eln');
        expect(pkg.bytes).toBeInstanceOf(Uint8Array);
        expect(pkg.bytes!.byteLength).toBeGreaterThan(500);
      } else {
        expect(typeof pkg.text).toBe('string');
        expect(pkg.text!.length).toBeGreaterThan(50);
      }
    }

    // Minimal plotless workspace should also export cleanly across all formats without throwing
    const emptyWs = createEmptyWorkspace({ id: 'ws-empty', name: 'Empty Scratch' });
    const emptyCrate = exportRoCrateElnArchive(emptyWs, { pngDpi: 72 });
    expect(Array.from(emptyCrate.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    // Invalid format throws helpful error
    expect(() => exportElnPackage(ws, 'unsupported' as never)).toThrow(/Unsupported ELN export format/);
  });
});
