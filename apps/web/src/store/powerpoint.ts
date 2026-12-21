import { evaluateWorkspace, type SigCurveWorkspace } from '@sigcurve/stat-core';
import { deserializeWorkspace, exportSceneToPng, serializeWorkspace } from '@sigcurve/stat-data';
import { strToU8, unzipSync, zipSync } from 'fflate';
import PptxGenJS from 'pptxgenjs';
import { buildResolvedLayoutScene, buildResolvedPlotScene } from './plotScene';

export interface PowerPointTarget {
  kind: 'graph' | 'layout';
  id: string;
  name: string;
}

function renderFigure(workspace: SigCurveWorkspace, target: PowerPointTarget) {
  const layout = target.kind === 'layout'
    ? workspace.layouts.find((l) => l.id === target.id)
    : undefined;
  const plotIds = target.kind === 'graph' ? [target.id] : layout?.panels.map((p) => p.plotId);
  if (!plotIds?.length) throw new Error('Select a non-empty graph or layout.');

  // The editor worker may still be computing an earlier revision. Re-evaluate
  // the exact source that will reopen, including transforms and fitted curves.
  const { snapshot, resolvedTables, errors } = evaluateWorkspace(workspace);
  const plots = plotIds.map((id) => {
    const plot = workspace.plots.find((p) => p.id === id);
    if (!plot || !resolvedTables[plot.sourceId]) throw new Error('Missing graph or source data.');
    const failed = workspace.analyses.find((a) => errors[a.id] &&
      (plot.analysisIds.includes(a.id) || (!plot.analysisIds.length && a.sourceId === plot.sourceId)));
    if (failed) throw new Error(`Could not evaluate ${failed.name}.`);
    return plot;
  });
  const figure = layout ?? plots[0];
  if (figure.name !== target.name) throw new Error('Figure changed. Select it again.');
  const scene = layout
    ? buildResolvedLayoutScene(layout, workspace, snapshot, resolvedTables)
    : buildResolvedPlotScene(plots[0], workspace, snapshot, resolvedTables);
  if (!scene) throw new Error('Could not render the selected graph.');
  return exportSceneToPng(scene, { dpi: 300, supersample: 2 });
}

export async function buildPowerPointExport(
  workspace: SigCurveWorkspace,
  target: PowerPointTarget,
  includeProject: boolean,
): Promise<Uint8Array> {
  const project = includeProject ? serializeWorkspace({
    ...workspace,
    metadata: { ...workspace.metadata, powerPointFigure: `${target.kind}:${target.id}` },
  }, { stripComputedSnapshot: true }) : undefined;
  const png = renderFigure(project ? deserializeWorkspace(project) : workspace, target);
  const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  let binary = '';
  for (let i = 0; i < png.length; i += 32768) {
    binary += String.fromCharCode(...png.subarray(i, i + 32768));
  }

  // Use a relative, URI-safe sibling name. Unique pairs can share a folder
  // without a newer export silently changing the source of an older slide.
  const title = Array.from(target.name.replace(/[\u0000-\u001f\ud800-\udfff\ufffe\uffff]/gu, ' ').trim())
    .slice(0, 90).join('') || 'SigCurve figure';
  const slug = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48).replace(/^-|-$/g, '') || 'figure';
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
    b.toString(16).padStart(2, '0')).join('');
  const stem = `${slug}-${suffix}`;
  const source = stem + '.sigcurve';
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  deck.author = 'SigCurve';
  deck.company = 'SigCurve';
  deck.title = title;
  deck.subject = 'SigCurve ' + target.kind;
  const slide = deck.addSlide();
  slide.addText(title, {
    x: 0.4, y: 0.12, w: 12.53, h: 0.62, margin: 0, fit: 'shrink',
    fontSize: title.length > 65 ? 16 : title.length > 40 ? 20 : 24, bold: true, color: '183340',
  });
  const scale = Math.min(12.53 / width, 6.4 / height);
  const w = width * scale;
  const h = height * scale;
  slide.addImage({
    data: 'data:image/png;base64,' + btoa(binary),
    x: (40 / 3 - w) / 2, y: 0.85 + (6.4 - h) / 2, w, h,
    altText: `${deck.subject} — ${title}` + (project ? `. Source: ${source}` : ''),
    hyperlink: project ? { url: source, tooltip: 'Open ' + source + ' in SigCurve' } : undefined,
  });
  if (project) {
    slide.addNotes([
      `Static SigCurve ${target.kind} — ${title}`,
      `Keep ${source} beside this presentation. Click the figure in Slide Show to open it in SigCurve Desktop.`,
      `If the link is blocked or the slide was copied, choose Import in SigCurve and select ${source}.`,
      'After editing, export again to update the slide.',
    ].join('\n'));
  }
  const bytes = await deck.write({ outputType: 'uint8array' });
  if (!(bytes instanceof Uint8Array)) throw new Error('Could not create PowerPoint slide');
  // PptxGenJS 4 stores uncompressed directory entries. Office cloud clients
  // expect package parts only, with the content types manifest first.
  const parts = unzipSync(bytes, { filter: (part) => !part.name.endsWith('/') });
  const pptx = zipSync({ '[Content_Types].xml': parts['[Content_Types].xml'], ...parts });
  if (!project) return pptx;
  return zipSync({
    [stem + '.pptx']: [pptx, { level: 0 }],
    [source]: strToU8(project),
  });
}
