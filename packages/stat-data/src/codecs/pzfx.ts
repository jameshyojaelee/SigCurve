/**
 * Pure-TS XXE-Safe GraphPad Prism `.pzfx` (v5–v9 XML) Reader & Writer.
 *
 * Zero DOM / Zero Node builtins.
 * Supports:
 * - All 8 Prism table archetypes (`XY`, `OneWay`, `TwoWay`, `Nested`, `Contingency`,
 *   `Survival`, `PartsOfWhole`, `MultipleVariables`)
 * - `<Subcolumn>` replicate arrays & pre-summarized `Mean/SD/N`, `Mean/SEM/N`, `Mean/CI/N`
 * - Non-destructive `<d Excluded="1">value</d>` preservation into `CellExclusion[]`
 * - `<RowTitlesColumn>` and `<Info>` experiment notes/constants
 * - Tier-1 support for FlowCyto's exact `TableType="TwoWay"` `.pzfx` export format
 *   (`PrismXMLVersion="5.00"`, `CreatedByProgram="FlowCyto"`, padded `<YColumn Subcolumns="N">`)
 */

import {
  createEmptyWorkspace,
  isCellExcluded,
  type CellExclusion,
  type CellValue,
  type ColumnTable,
  type ContingencyTable,
  type DataTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type PartsOfWholeTable,
  type SigCurveWorkspace,
  type SubcolumnFormat,
  type SurvivalEventStatus,
  type SurvivalTable,
  type WorkspaceNote,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import { parseLocaleNumber } from './csv.js';
import {
  escapeXml,
  findChild,
  findChildren,
  getAllText,
  parseXml,
  type XmlElement,
} from './xml.js';

export interface PzfxReadResult {
  workspace: SigCurveWorkspace;
  createdByProgram?: string;
  createdByVersion?: string;
  prismXmlVersion?: string;
  warnings: string[];
}

function slugId(prefix: string, raw: string, fallbackIdx: number): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return clean ? `${prefix}-${clean}-${fallbackIdx}` : `${prefix}-${fallbackIdx}`;
}

function mapPzfxSubcolumnFormat(yFormat?: string): SubcolumnFormat {
  const f = (yFormat ?? '').toLowerCase().trim();
  if (f === 'sdn' || f === 'sd' || f === 'mean_sd_n') return 'mean_sd_n';
  if (f === 'sen' || f === 'se' || f === 'semn' || f === 'sem' || f === 'mean_sem_n') {
    return 'mean_sem_n';
  }
  if (
    f === 'upperlower' ||
    f === 'upper-lower-limits' ||
    f === 'low-high' ||
    f === 'lowhigh' ||
    f === 'ci' ||
    f === 'mean_ci_n'
  ) {
    return 'mean_ci_n';
  }
  return 'replicates';
}

function toPzfxYFormat(format: SubcolumnFormat): string {
  switch (format) {
    case 'mean_sd_n':
      return 'SDN';
    case 'mean_sem_n':
      return 'SEN';
    case 'mean_ci_n':
      return 'upper-lower-limits';
    default:
      return 'replicates';
  }
}

const PZFX_STD_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const PZFX_US_THOUSANDS_RE = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+(?:[eE][+-]?\d+)?|,\d{3}(?:[eE][+-]?\d+)?)$/;
const PZFX_EURO_THOUSANDS_RE = /^[+-]?\d{1,3}(?:\.\d{3})+,\d+(?:[eE][+-]?\d+)?$/;
const PZFX_EURO_DECIMAL_RE = /^[+-]?(?:\d+,\d*|,\d+)(?:[eE][+-]?\d+)?$/;

function parsePzfxNumber(raw: string): number | null {
  const txt = raw.trim();
  if (!txt) return null;
  if (PZFX_STD_NUMBER_RE.test(txt)) {
    const val = Number(txt);
    return Number.isFinite(val) ? val : null;
  }
  // US thousands with explicit decimal point (e.g. 1,234.56) or multiple comma groups (e.g. 1,234,567)
  if (PZFX_US_THOUSANDS_RE.test(txt)) {
    const val = Number(txt.replaceAll(',', ''));
    return Number.isFinite(val) ? val : null;
  }
  // European thousands dot + comma decimal (e.g. 1.234,56)
  if (PZFX_EURO_THOUSANDS_RE.test(txt)) {
    const val = Number(txt.replaceAll('.', '').replace(',', '.'));
    return Number.isFinite(val) ? val : null;
  }
  // European comma decimal (e.g. 3,5, 0,843, -0,45e-3)
  if (PZFX_EURO_DECIMAL_RE.test(txt)) {
    const val = Number(txt.replace(',', '.'));
    return Number.isFinite(val) ? val : null;
  }
  return parseLocaleNumber(txt, '.');
}

function isPzfxTableTag(tag: string): boolean {
  const local = tag.includes(':') ? tag.slice(tag.lastIndexOf(':') + 1) : tag;
  return local === 'Table' || local === 'HugeTable' || local === 'Table1024';
}

interface ParsedSubcolumn {
  values: CellValue[];
  rawTexts: string[];
  excludedRows: number[];
}

function parseSubcolumnElement(subEl: XmlElement): ParsedSubcolumn {
  const dNodes = findChildren(subEl, 'd');
  const values: CellValue[] = [];
  const rawTexts: string[] = [];
  const excludedRows: number[] = [];

  for (let r = 0; r < dNodes.length; r++) {
    const d = dNodes[r];
    const txt = getAllText(d).trim();
    rawTexts.push(txt);
    const num = txt === '' ? null : parsePzfxNumber(txt);
    values.push(num);
    if (d.attrs.Excluded === '1' || d.attrs.Excluded?.toLowerCase() === 'true') {
      excludedRows.push(r);
    }
  }
  return { values, rawTexts, excludedRows };
}

function parseTableElement(
  tableEl: XmlElement,
  tableIdx: number,
  now: string,
  warnings: string[],
  sourceProgram?: string,
): DataTable {
  const tableId = tableEl.attrs.ID || `Table${tableIdx}`;
  const titleEl = findChild(tableEl, 'Title');
  const title = titleEl ? getAllText(titleEl).trim() || `Table ${tableIdx + 1}` : `Table ${tableIdx + 1}`;
  const rawTableType = (tableEl.attrs.TableType ?? '').toLowerCase();
  const xFormatAttr = (tableEl.attrs.XFormat ?? 'none').toLowerCase();
  const yFormatAttr = tableEl.attrs.YFormat;
  const subcolumnFormat = mapPzfxSubcolumnFormat(yFormatAttr);

  const rowTitlesEl = findChild(tableEl, 'RowTitlesColumn');
  const rowTitleSub = rowTitlesEl ? findChild(rowTitlesEl, 'Subcolumn') : undefined;
  const rowTitles = rowTitleSub
    ? findChildren(rowTitleSub, 'd').map((d) => getAllText(d).trim())
    : undefined;

  const xColEl = findChild(tableEl, 'XColumn') ?? findChild(tableEl, 'XAdvancedColumn');
  const yColEls = findChildren(tableEl, 'YColumn');
  const exclusions: CellExclusion[] = [];
  let exCounter = 0;

  const addExclusion = (columnId: string, subcolumnIndex: number, rowIndex: number) => {
    exCounter++;
    exclusions.push({
      id: `pzfx-ex-${tableIdx}-${exCounter}`,
      cellRef: { columnId, subcolumnIndex, rowIndex },
      active: true,
      source: 'manual',
      ruleDetail: 'Prism .pzfx Excluded="1"',
      reason: 'Imported excluded observation from GraphPad Prism .pzfx',
      timestamp: now,
    });
  };

  // Determine effective table kind
  let kind: DataTable['kind'];
  if (rawTableType === 'xy' || (rawTableType === '' && xColEl && xFormatAttr !== 'none')) {
    kind = 'xy';
  } else if (rawTableType === 'twoway' || rawTableType === 'grouped') {
    kind = 'grouped';
  } else if (rawTableType === 'nested') {
    kind = 'nested';
  } else if (rawTableType === 'contingency') {
    kind = 'contingency';
  } else if (rawTableType === 'survival') {
    kind = 'survival';
  } else if (rawTableType === 'partsofwhole' || rawTableType === 'parts_of_whole') {
    kind = 'parts_of_whole';
  } else if (rawTableType === 'multiplevariables' || rawTableType === 'multiple_variables') {
    kind = 'multiple_variables';
  } else if (rawTableType === 'oneway' || rawTableType === 'column') {
    kind = 'column';
  } else {
    // Infer from subcolumns count & presence of RowTitlesColumn
    const hasMultiSub = yColEls.some((yc) => findChildren(yc, 'Subcolumn').length > 1);
    if (xColEl && xFormatAttr !== 'none') kind = 'xy';
    else if (hasMultiSub || (rowTitles && rowTitles.length > 0)) kind = 'grouped';
    else kind = 'column';
  }

  const baseMetadata: Record<string, string | number | boolean | null> = {
    pzfxTableId: tableId,
    ...(sourceProgram ? { sourceProgram } : {}),
  };

  switch (kind) {
    case 'xy': {
      const xTitle = xColEl ? getAllText(findChild(xColEl, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() : '';
      const xSubs = xColEl ? findChildren(xColEl, 'Subcolumn').map(parseSubcolumnElement) : [];
      const xValues: CellValue[] = xSubs[0]?.values ?? [];
      for (const r of xSubs[0]?.excludedRows ?? []) addExclusion('__x__', 0, r);
      const xError = xSubs[1]?.values;
      const xErrorUpper = xSubs[2]?.values;

      let maxSub = 1;
      const series = yColEls.map((yc, yi) => {
        const yTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Series ${yi + 1}`;
        const sid = slugId('ser', yTitle, yi);
        const subs = findChildren(yc, 'Subcolumn').map(parseSubcolumnElement);
        if (subs.length > maxSub) maxSub = subs.length;
        const subcolumns = subs.map((sc, sci) => {
          for (const r of sc.excludedRows) addExclusion(sid, sci, r);
          return sc.values;
        });
        return {
          id: sid,
          name: yTitle,
          subcolumns: subcolumns.length > 0 ? subcolumns : [[]],
        };
      });

      const xyTable: XYTable = {
        id: tableId,
        name: title,
        kind: 'xy',
        xTitle: xTitle || undefined,
        xFormat:
          xFormatAttr === 'error'
            ? 'mean_sd'
            : 'numbers',
        xValues,
        ...(xError ? { xError } : {}),
        ...(xErrorUpper ? { xErrorUpper } : {}),
        subcolumnFormat,
        subcolumnCount: maxSub,
        series,
        ...(rowTitles && rowTitles.length > 0 ? { rowTitles } : {}),
        exclusions,
        metadata: baseMetadata,
      };
      return xyTable;
    }

    case 'grouped': {
      let maxRows = rowTitles?.length ?? 0;
      let maxSub = 1;
      const groups = yColEls.map((yc, yi) => {
        const gTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Group ${yi + 1}`;
        const gid = slugId('grp', gTitle, yi);
        const subs = findChildren(yc, 'Subcolumn').map(parseSubcolumnElement);
        if (subs.length > maxSub) maxSub = subs.length;
        const subcolumns = subs.map((sc, sci) => {
          if (sc.values.length > maxRows) maxRows = sc.values.length;
          for (const r of sc.excludedRows) addExclusion(gid, sci, r);
          return sc.values;
        });
        return {
          id: gid,
          name: gTitle,
          subcolumns: subcolumns.length > 0 ? subcolumns : [[]],
        };
      });

      const resolvedRowLabels =
        rowTitles && rowTitles.length >= maxRows
          ? rowTitles.slice(0, maxRows)
          : Array.from({ length: maxRows }, (_, r) => rowTitles?.[r] || `Row ${r + 1}`);

      const groupedTable: GroupedTable = {
        id: tableId,
        name: title,
        kind: 'grouped',
        rowLabels: resolvedRowLabels,
        subcolumnFormat,
        subcolumnCount: maxSub,
        groups,
        exclusions,
        metadata: baseMetadata,
      };
      return groupedTable;
    }

    case 'nested': {
      const groups = yColEls.map((yc, yi) => {
        const gTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Group ${yi + 1}`;
        const gid = slugId('ngrp', gTitle, yi);
        const subEls = findChildren(yc, 'Subcolumn');
        const replicates = subEls.map((subEl, ri) => {
          const parsed = parseSubcolumnElement(subEl);
          const subTitleEl = findChild(subEl, 'Title');
          const repName = subTitleEl ? getAllText(subTitleEl).trim() || `Replicate ${ri + 1}` : `Replicate ${ri + 1}`;
          for (const r of parsed.excludedRows) addExclusion(gid, ri, r);
          return {
            id: slugId('rep', `${gTitle}-${repName}`, ri),
            name: repName,
            batchId: repName,
            values: parsed.values,
          };
        });
        return { id: gid, name: gTitle, replicates };
      });
      const nestedTable: NestedTable = {
        id: tableId,
        name: title,
        kind: 'nested',
        groups,
        exclusions,
        metadata: baseMetadata,
      };
      return nestedTable;
    }

    case 'contingency': {
      let maxRows = rowTitles?.length ?? 0;
      const columns = yColEls.map((yc, yi) => {
        const cTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Column ${yi + 1}`;
        const cid = slugId('ccol', cTitle, yi);
        const sub = findChild(yc, 'Subcolumn');
        const parsed = sub ? parseSubcolumnElement(sub) : { values: [], rawTexts: [], excludedRows: [] };
        if (parsed.values.length > maxRows) maxRows = parsed.values.length;
        for (const r of parsed.excludedRows) addExclusion(cid, 0, r);
        return { id: cid, name: cTitle, counts: parsed.values };
      });
      const resolvedRows = Array.from({ length: maxRows }, (_, r) => rowTitles?.[r] || `Row ${r + 1}`);
      const contTable: ContingencyTable = {
        id: tableId,
        name: title,
        kind: 'contingency',
        rowLabels: resolvedRows,
        columns,
        exclusions,
        metadata: baseMetadata,
      };
      return contTable;
    }

    case 'survival': {
      const xSub = xColEl ? findChild(xColEl, 'Subcolumn') : undefined;
      const xParsed = xSub ? parseSubcolumnElement(xSub) : { values: [], rawTexts: [], excludedRows: [] };
      const xTitle = xColEl ? getAllText(findChild(xColEl, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() : '';

      const arms = yColEls.map((yc, yi) => {
        const aTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Arm ${yi + 1}`;
        const aid = slugId('arm', aTitle, yi);
        const sub = findChild(yc, 'Subcolumn');
        const yParsed = sub ? parseSubcolumnElement(sub) : { values: [], rawTexts: [], excludedRows: [] };
        const times: CellValue[] = [];
        const status: SurvivalEventStatus[] = [];
        const len = Math.max(xParsed.values.length, yParsed.values.length);
        let obsIdx = 0;
        for (let r = 0; r < len; r++) {
          const t = xParsed.values[r] ?? null;
          const st = yParsed.values[r] ?? null;
          if (t === null && st === null) continue;
          if (st === null) continue; // Prism survival puts blanks in other arms' rows
          times.push(t);
          status.push(st === 1 ? 1 : st === 0 ? 0 : null);
          if (yParsed.excludedRows.includes(r)) {
            addExclusion(aid, 0, obsIdx);
          }
          obsIdx++;
        }
        return { id: aid, name: aTitle, times, status };
      });

      const survTable: SurvivalTable = {
        id: tableId,
        name: title,
        kind: 'survival',
        timeTitle: xTitle || 'Time',
        arms,
        exclusions,
        metadata: baseMetadata,
      };
      return survTable;
    }

    case 'parts_of_whole': {
      const firstY = yColEls[0];
      const yTitleEl = firstY ? findChild(firstY, 'Title') : undefined;
      const valueTitle = yTitleEl ? getAllText(yTitleEl).trim() || undefined : undefined;
      const sub = firstY ? findChild(firstY, 'Subcolumn') : undefined;
      const parsed = sub ? parseSubcolumnElement(sub) : { values: [], rawTexts: [], excludedRows: [] };
      const slices = parsed.values.map((v, r) => {
        const label = rowTitles?.[r] || `Slice ${r + 1}`;
        const sid = slugId('slice', label, r);
        if (parsed.excludedRows.includes(r)) addExclusion(sid, 0, 0);
        return { id: sid, label, value: v };
      });
      const partsTable: PartsOfWholeTable = {
        id: tableId,
        name: title,
        kind: 'parts_of_whole',
        ...(valueTitle ? { valueTitle } : {}),
        slices,
        exclusions,
        metadata: baseMetadata,
      };
      return partsTable;
    }

    case 'multiple_variables': {
      const columns = yColEls.map((yc, yi) => {
        const cTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Var ${yi + 1}`;
        const cid = slugId('var', cTitle, yi);
        const sub = findChild(yc, 'Subcolumn');
        const parsed = sub ? parseSubcolumnElement(sub) : { values: [], rawTexts: [], excludedRows: [] };
        const nonEmptyCount = parsed.rawTexts.filter((t) => t !== '').length;
        const numCount = parsed.values.filter((v) => v !== null).length;
        const isNumeric = nonEmptyCount === 0 || numCount >= nonEmptyCount * 0.6;
        for (const r of parsed.excludedRows) addExclusion(cid, 0, r);
        return {
          id: cid,
          name: cTitle,
          kind: (isNumeric ? 'numeric' : 'categorical') as 'numeric' | 'categorical',
          values: isNumeric
            ? parsed.values
            : parsed.rawTexts.map((t) => (t === '' ? null : t)),
        };
      });
      const mvTable: MultipleVariablesTable = {
        id: tableId,
        name: title,
        kind: 'multiple_variables',
        columns,
        exclusions,
        metadata: baseMetadata,
      };
      return mvTable;
    }

    case 'column':
    default: {
      const columns = yColEls.map((yc, yi) => {
        const cTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Column ${yi + 1}`;
        const cid = slugId('col', cTitle, yi);
        const subs = findChildren(yc, 'Subcolumn').map(parseSubcolumnElement);
        if (subs.length > 1) {
          warnings.push(`OneWay table "${title}" column "${cTitle}" has ${subs.length} subcolumns; flattening first subcolumn.`);
        }
        const first = subs[0] ?? { values: [], rawTexts: [], excludedRows: [] };
        for (const r of first.excludedRows) addExclusion(cid, 0, r);
        return {
          id: cid,
          name: cTitle,
          values: first.values,
        };
      });
      const colTable: ColumnTable = {
        id: tableId,
        name: title,
        kind: 'column',
        columns,
        ...(rowTitles && rowTitles.length > 0 ? { rowTitles } : {}),
        exclusions,
        metadata: baseMetadata,
      };
      return colTable;
    }
  }
}

/**
 * Parse a GraphPad Prism `.pzfx` XML string into a `SigCurveWorkspace` (XXE-safe!).
 */
export function readPzfx(xmlText: string, options: { now?: string; workspaceName?: string } = {}): PzfxReadResult {
  const root = parseXml(xmlText);
  if (root.tag !== 'GraphPadPrismFile') {
    throw new Error(`Invalid .pzfx file: expected root <GraphPadPrismFile>, got <${root.tag}>`);
  }

  const now = options.now ?? new Date().toISOString();
  const warnings: string[] = [];

  const createdEl = findChild(root, 'Created');
  const origVer = createdEl ? findChild(createdEl, 'OriginalVersion') : undefined;
  const createdByProgram = origVer?.attrs.CreatedByProgram;
  const createdByVersion = origVer?.attrs.CreatedByVersion;
  const prismXmlVersion = root.attrs.PrismXMLVersion;

  const tableEls = root.children.filter((c) => isPzfxTableTag(c.tag));
  const tables: DataTable[] = tableEls.map((el, idx) =>
    parseTableElement(el, idx, now, warnings, createdByProgram),
  );

  // Extract <Info> tables into workspace notes
  const notes: WorkspaceNote[] = [];
  const infoEls = findChildren(root, 'Info');
  for (let i = 0; i < infoEls.length; i++) {
    const info = infoEls[i];
    const titleEl = findChild(info, 'Title');
    const notesEl = findChild(info, 'Notes');
    const constants: Record<string, string> = {};
    for (const c of findChildren(info, 'Constant')) {
      const nameEl = findChild(c, 'Name');
      const valEl = findChild(c, 'Value');
      if (nameEl) {
        constants[getAllText(nameEl).trim()] = valEl ? getAllText(valEl).trim() : '';
      }
    }
    notes.push({
      id: info.attrs.ID || `Info${i}`,
      title: titleEl ? getAllText(titleEl).trim() || `Info ${i + 1}` : `Info ${i + 1}`,
      body: notesEl ? getAllText(notesEl).trim() : '',
      ...(Object.keys(constants).length > 0 ? { constants } : {}),
    });
  }

  const wsName =
    options.workspaceName ??
    (tables.length === 1 ? tables[0].name : createdByProgram ? `${createdByProgram} Import` : 'Prism .pzfx Import');
  const ws = createEmptyWorkspace({
    id: slugId('ws', wsName, 0),
    name: wsName,
    now,
  });
  ws.tables = tables;
  if (notes.length > 0) ws.notes = notes;
  ws.metadata = {
    importedFormat: 'pzfx',
    ...(createdByProgram ? { createdByProgram } : {}),
    ...(prismXmlVersion ? { prismXmlVersion } : {}),
  };
  ws.provenance.push({
    id: 'prov-import-pzfx',
    timestamp: now,
    actor: 'importer',
    action: 'import_pzfx',
    summary: `Imported ${tables.length} table(s) from GraphPad Prism .pzfx${createdByProgram ? ` (${createdByProgram})` : ''}`,
  });

  return {
    workspace: ws,
    createdByProgram,
    createdByVersion,
    prismXmlVersion,
    warnings,
  };
}

function serializeDataCell(val: number | string | null | undefined, excluded: boolean): string {
  const exAttr = excluded ? ' Excluded="1"' : '';
  if (val === null || val === undefined) {
    return `        <d${exAttr}></d>`;
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return `        <d${exAttr}></d>`;
    return `        <d${exAttr}>${val}</d>`;
  }
  return `        <d${exAttr}>${escapeXml(val)}</d>`;
}

function serializeTableToPzfx(table: DataTable, index: number): string {
  const idAttr = escapeXml(table.id || `Table${index}`);
  const titleXml = `    <Title>${escapeXml(table.name)}</Title>`;

  const rowTitlesXml = (labels: readonly string[] | undefined): string => {
    if (!labels || labels.length === 0) return '';
    return [
      '    <RowTitlesColumn Width="140">',
      '      <Subcolumn>',
      ...labels.map((l) => `        <d>${escapeXml(l)}</d>`),
      '      </Subcolumn>',
      '    </RowTitlesColumn>',
    ].join('\n');
  };

  switch (table.kind) {
    case 'xy': {
      const yFmt = toPzfxYFormat(table.subcolumnFormat);
      const xFmt = table.xFormat === 'numbers' ? 'numbers' : 'error';
      const subCount = Math.max(1, table.subcolumnCount, ...table.series.map((s) => s.subcolumns.length));
      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="${xFmt}" YFormat="${yFmt}" Replicates="${subCount}" TableType="XY" EVFormat="AsteriskAfterNumber">`,
        titleXml,
      ];
      const rt = rowTitlesXml(table.rowTitles);
      if (rt) parts.push(rt);

      const xSubcols: CellValue[][] = [table.xValues];
      if (table.xFormat !== 'numbers') {
        if (table.xError) xSubcols.push(table.xError);
        if (table.xErrorUpper) xSubcols.push(table.xErrorUpper);
      }
      parts.push(
        `    <XColumn Width="90" Decimals="4" Subcolumns="${xSubcols.length}">`,
        `      <Title>${escapeXml(table.xTitle ?? 'X')}</Title>`,
      );
      for (let xsci = 0; xsci < xSubcols.length; xsci++) {
        const vals = xSubcols[xsci];
        parts.push('      <Subcolumn>');
        for (let r = 0; r < vals.length; r++) {
          parts.push(
            serializeDataCell(
              vals[r],
              isCellExcluded(table, { columnId: '__x__', subcolumnIndex: xsci, rowIndex: r }),
            ),
          );
        }
        parts.push('      </Subcolumn>');
      }
      parts.push('    </XColumn>');

      for (const s of table.series) {
        const scLen = Math.max(1, s.subcolumns.length);
        parts.push(
          `    <YColumn Width="90" Decimals="4" Subcolumns="${scLen}">`,
          `      <Title>${escapeXml(s.name)}</Title>`,
        );
        for (let sci = 0; sci < scLen; sci++) {
          const vals = s.subcolumns[sci] ?? [];
          parts.push('      <Subcolumn>');
          for (let r = 0; r < vals.length; r++) {
            parts.push(
              serializeDataCell(vals[r], isCellExcluded(table, { columnId: s.id, subcolumnIndex: sci, rowIndex: r })),
            );
          }
          parts.push('      </Subcolumn>');
        }
        parts.push('    </YColumn>');
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }

    case 'column': {
      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="none" TableType="OneWay" EVFormat="AsteriskAfterNumber">`,
        titleXml,
      ];
      const rt = rowTitlesXml(table.rowTitles);
      if (rt) parts.push(rt);
      for (const col of table.columns) {
        parts.push(
          '    <YColumn Width="90" Decimals="4" Subcolumns="1">',
          `      <Title>${escapeXml(col.name)}</Title>`,
          '      <Subcolumn>',
          ...col.values.map((v, r) =>
            serializeDataCell(v, isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })),
          ),
          '      </Subcolumn>',
          '    </YColumn>',
        );
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }

    case 'grouped': {
      const yFmt = toPzfxYFormat(table.subcolumnFormat);
      const subCount = Math.max(1, table.subcolumnCount, ...table.groups.map((g) => g.subcolumns.length));
      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="none" YFormat="${yFmt}" Replicates="${subCount}" TableType="TwoWay" EVFormat="AsteriskAfterNumber">`,
        titleXml,
      ];
      const maxRows = Math.max(
        table.rowLabels.length,
        ...table.groups.flatMap((g) => g.subcolumns.map((sc) => sc.length)),
      );
      const effectiveRowLabels = Array.from(
        { length: maxRows },
        (_, r) => table.rowLabels[r] ?? `Row ${r + 1}`,
      );
      const rt = rowTitlesXml(effectiveRowLabels);
      if (rt) parts.push(rt);
      for (const grp of table.groups) {
        parts.push(
          `    <YColumn Width="90" Decimals="4" Subcolumns="${subCount}">`,
          `      <Title>${escapeXml(grp.name)}</Title>`,
        );
        for (let sci = 0; sci < subCount; sci++) {
          const sc = grp.subcolumns[sci] ?? [];
          parts.push('      <Subcolumn>');
          for (let r = 0; r < maxRows; r++) {
            parts.push(
              serializeDataCell(sc[r] ?? null, isCellExcluded(table, { columnId: grp.id, subcolumnIndex: sci, rowIndex: r })),
            );
          }
          parts.push('      </Subcolumn>');
        }
        parts.push('    </YColumn>');
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }

    case 'nested': {
      const subCount = Math.max(1, ...table.groups.map((g) => g.replicates.length));
      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="none" Replicates="${subCount}" TableType="Nested" EVFormat="AsteriskAfterNumber">`,
        titleXml,
      ];
      for (const grp of table.groups) {
        parts.push(
          `    <YColumn Width="90" Decimals="4" Subcolumns="${Math.max(1, grp.replicates.length)}">`,
          `      <Title>${escapeXml(grp.name)}</Title>`,
        );
        for (let ri = 0; ri < grp.replicates.length; ri++) {
          const rep = grp.replicates[ri];
          parts.push(
            '      <Subcolumn>',
            `        <Title>${escapeXml(rep.batchId ?? rep.name)}</Title>`,
          );
          for (let r = 0; r < rep.values.length; r++) {
            const ex =
              isCellExcluded(table, { columnId: grp.id, subcolumnIndex: ri, rowIndex: r }) ||
              isCellExcluded(table, { columnId: rep.id, subcolumnIndex: 0, rowIndex: r });
            parts.push(serializeDataCell(rep.values[r], ex));
          }
          parts.push('      </Subcolumn>');
        }
        parts.push('    </YColumn>');
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }

    case 'contingency': {
      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="none" TableType="Contingency" EVFormat="AsteriskAfterNumber">`,
        titleXml,
      ];
      const rt = rowTitlesXml(table.rowLabels);
      if (rt) parts.push(rt);
      for (const col of table.columns) {
        parts.push(
          '    <YColumn Width="90" Decimals="0" Subcolumns="1">',
          `      <Title>${escapeXml(col.name)}</Title>`,
          '      <Subcolumn>',
          ...col.counts.map((v, r) =>
            serializeDataCell(v, isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })),
          ),
          '      </Subcolumn>',
          '    </YColumn>',
        );
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }

    case 'survival': {
      // Prism survival format: stacked rows where each observation occupies its own X row and only its arm's Y cell is populated
      const allTimes: CellValue[] = [];
      const armRows: Array<Array<{ val: CellValue; ex: boolean }>> = table.arms.map(() => []);
      for (let ai = 0; ai < table.arms.length; ai++) {
        const arm = table.arms[ai];
        const len = Math.min(arm.times.length, arm.status.length);
        for (let r = 0; r < len; r++) {
          allTimes.push(arm.times[r]);
          for (let aj = 0; aj < table.arms.length; aj++) {
            if (aj === ai) {
              armRows[aj].push({
                val: arm.status[r],
                ex: isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r }),
              });
            } else {
              armRows[aj].push({ val: null, ex: false });
            }
          }
        }
      }

      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="numbers" TableType="Survival" EVFormat="AsteriskAfterNumber">`,
        titleXml,
        '    <XColumn Width="90" Decimals="2" Subcolumns="1">',
        `      <Title>${escapeXml(table.timeTitle ?? 'Time')}</Title>`,
        '      <Subcolumn>',
        ...allTimes.map((t) => serializeDataCell(t, false)),
        '      </Subcolumn>',
        '    </XColumn>',
      ];
      for (let ai = 0; ai < table.arms.length; ai++) {
        parts.push(
          '    <YColumn Width="90" Decimals="0" Subcolumns="1">',
          `      <Title>${escapeXml(table.arms[ai].name)}</Title>`,
          '      <Subcolumn>',
          ...armRows[ai].map((cell) => serializeDataCell(cell.val, cell.ex)),
          '      </Subcolumn>',
          '    </YColumn>',
        );
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }

    case 'parts_of_whole': {
      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="none" TableType="PartsOfWhole" EVFormat="AsteriskAfterNumber">`,
        titleXml,
      ];
      const rt = rowTitlesXml(table.slices.map((s) => s.label));
      if (rt) parts.push(rt);
      parts.push(
        '    <YColumn Width="90" Decimals="4" Subcolumns="1">',
        `      <Title>${escapeXml(table.valueTitle ?? 'Value')}</Title>`,
        '      <Subcolumn>',
        ...table.slices.map((sl) =>
          serializeDataCell(sl.value, isCellExcluded(table, { columnId: sl.id, subcolumnIndex: 0, rowIndex: 0 })),
        ),
        '      </Subcolumn>',
        '    </YColumn>',
        '  </Table>',
      );
      return parts.join('\n');
    }

    case 'multiple_variables': {
      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="none" TableType="MultipleVariables" EVFormat="AsteriskAfterNumber">`,
        titleXml,
      ];
      for (const col of table.columns) {
        parts.push(
          '    <YColumn Width="90" Decimals="4" Subcolumns="1">',
          `      <Title>${escapeXml(col.name)}</Title>`,
          '      <Subcolumn>',
          ...col.values.map((v, r) =>
            serializeDataCell(v, isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })),
          ),
          '      </Subcolumn>',
          '    </YColumn>',
        );
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }
  }
}

/**
 * Serialize a `SigCurveWorkspace` (or array of `DataTable`s) to GraphPad Prism `.pzfx` XML 5.00.
 */
export function writePzfx(
  input: SigCurveWorkspace | readonly DataTable[],
  options: { programName?: string; programVersion?: string } = {},
): string {
  const tables = Array.isArray(input) ? input : (input as SigCurveWorkspace).tables;
  const notes = Array.isArray(input) ? [] : ((input as SigCurveWorkspace).notes ?? []);
  const program = options.programName ?? 'SigCurve';
  const version = options.programVersion ?? '0.2.0';

  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<GraphPadPrismFile PrismXMLVersion="5.00">',
    '  <Created>',
    `    <OriginalVersion CreatedByProgram="${escapeXml(program)}" CreatedByVersion="${escapeXml(version)}"/>`,
    '  </Created>',
  ];

  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    parts.push(
      `  <Info ID="${escapeXml(note.id || `Info${i}`)}">`,
      `    <Title>${escapeXml(note.title)}</Title>`,
      `    <Notes>${escapeXml(note.body)}</Notes>`,
    );
    for (const [k, v] of Object.entries(note.constants ?? {})) {
      parts.push(`    <Constant><Name>${escapeXml(k)}</Name><Value>${escapeXml(v)}</Value></Constant>`);
    }
    parts.push('  </Info>');
  }

  for (let i = 0; i < tables.length; i++) {
    parts.push(serializeTableToPzfx(tables[i], i));
  }

  parts.push('</GraphPadPrismFile>', '');
  return parts.join('\n');
}
