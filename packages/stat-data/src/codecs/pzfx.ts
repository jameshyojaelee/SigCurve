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

import { SIGCURVE_ENGINE_VERSION } from '@sigcurve/stat-core';
import {
  createEmptyWorkspace,
  getCellAnnotation,
  isCellExcluded,
  parseCensoredCellText,
  parsePrismNonNumericAnnotation,
  summarizeCellAnnotations,
  type CellAnnotation,
  type CellExclusion,
  type CellRef,
  type CellValue,
  type ColumnTable,
  type ContingencyTable,
  type DataTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type ParsedCellAnnotation,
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
  if (f === 'sdn' || f === 'sd' || f === 'mean_sd_n' || f === 'cv' || f === 'cvn' || f === 'mean_cv_n') {
    return 'mean_sd_n';
  }
  if (f === 'sen' || f === 'se' || f === 'semn' || f === 'sem' || f === 'mean_sem_n') {
    return 'mean_sem_n';
  }
  if (
    f === 'upperlower' ||
    f === 'upper-lower-limits' ||
    f === 'high-low' ||
    f === 'highlow' ||
    f === 'low-high' ||
    f === 'lowhigh' ||
    f === 'plus-minus' ||
    f === 'plusminus' ||
    f === 'plus_minus' ||
    f === 'ci' ||
    f === 'mean_ci_n'
  ) {
    return 'mean_ci_n';
  }
  return 'replicates';
}

function toPzfxXFormat(format: XYTable['xFormat']): string {
  switch (format) {
    case 'mean_sd':
      return 'SD';
    case 'mean_sem':
      return 'SE';
    case 'mean_ci':
      return 'low-high';
    default:
      return 'numbers';
  }
}

function padCellValues(vals: CellValue[] | undefined, len: number): CellValue[] {
  const out = new Array<CellValue>(len).fill(null);
  if (!vals) return out;
  for (let i = 0; i < Math.min(vals.length, len); i++) {
    out[i] = vals[i] ?? null;
  }
  return out;
}

function normalizePzfxSummarySubcolumns(
  yFormatAttr: string | undefined,
  subs: ParsedSubcolumn[],
  colId: string,
  addExclusion: (columnId: string, subcolumnIndex: number, rowIndex: number) => void,
  addAnnotation: (
    columnId: string,
    subcolumnIndex: number,
    rowIndex: number,
    ann: ParsedCellAnnotation,
  ) => void,
): CellValue[][] {
  if (subs.length === 0) return [[]];
  const f = (yFormatAttr ?? '').toLowerCase().trim();

  // CV / CVN store %CV in subcolumn 1 -> convert to SD = |Mean| * (%CV / 100)
  if (f === 'cv' || f === 'cvn' || f === 'mean_cv_n') {
    const rowLen = Math.max(...subs.map((s) => s.values.length), 0);
    const means = padCellValues(subs[0]?.values, rowLen);
    const cvs = padCellValues(subs[1]?.values, rowLen);
    const sds: CellValue[] = means.map((m, r) => {
      const cv = cvs[r];
      if (m === null || cv === null || !Number.isFinite(m) || !Number.isFinite(cv)) return null;
      return Math.abs(m) * (Math.abs(cv) / 100);
    });
    for (let sci = 0; sci < subs.length; sci++) {
      for (const r of subs[sci].excludedRows) addExclusion(colId, sci, r);
      for (const a of subs[sci].annotations) addAnnotation(colId, sci, a.rowIndex, a.annotation);
    }
    const out: CellValue[][] = [means, sds];
    for (let sci = 2; sci < subs.length; sci++) {
      out.push(padCellValues(subs[sci].values, rowLen));
    }
    return out;
  }

  // upper-lower-limits / high-low: input [mean, upper, lower] -> canonical 4-subcol [mean, ci_lower, ci_upper, nulls]
  if (f === 'upper-lower-limits' || f === 'upperlower' || f === 'high-low' || f === 'highlow') {
    const rowLen = Math.max(...subs.map((s) => s.values.length), 0);
    const means = padCellValues(subs[0]?.values, rowLen);
    const uppers = padCellValues(subs[1]?.values, rowLen);
    const lowers = padCellValues(subs[2]?.values, rowLen);
    const nulls = new Array<CellValue>(rowLen).fill(null);
    for (const r of subs[0]?.excludedRows ?? []) addExclusion(colId, 0, r);
    for (const r of subs[1]?.excludedRows ?? []) addExclusion(colId, 2, r);
    for (const r of subs[2]?.excludedRows ?? []) addExclusion(colId, 1, r);
    for (const a of subs[0]?.annotations ?? []) addAnnotation(colId, 0, a.rowIndex, a.annotation);
    for (const a of subs[1]?.annotations ?? []) addAnnotation(colId, 2, a.rowIndex, a.annotation);
    for (const a of subs[2]?.annotations ?? []) addAnnotation(colId, 1, a.rowIndex, a.annotation);
    return [means, lowers, uppers, nulls];
  }

  // low-high: input [mean, lower, upper] -> canonical 4-subcol [mean, ci_lower, ci_upper, nulls]
  if (f === 'low-high' || f === 'lowhigh') {
    const rowLen = Math.max(...subs.map((s) => s.values.length), 0);
    const means = padCellValues(subs[0]?.values, rowLen);
    const lowers = padCellValues(subs[1]?.values, rowLen);
    const uppers = padCellValues(subs[2]?.values, rowLen);
    const nulls = new Array<CellValue>(rowLen).fill(null);
    for (const r of subs[0]?.excludedRows ?? []) addExclusion(colId, 0, r);
    for (const r of subs[1]?.excludedRows ?? []) addExclusion(colId, 1, r);
    for (const r of subs[2]?.excludedRows ?? []) addExclusion(colId, 2, r);
    for (const a of subs[0]?.annotations ?? []) addAnnotation(colId, 0, a.rowIndex, a.annotation);
    for (const a of subs[1]?.annotations ?? []) addAnnotation(colId, 1, a.rowIndex, a.annotation);
    for (const a of subs[2]?.annotations ?? []) addAnnotation(colId, 2, a.rowIndex, a.annotation);
    return [means, lowers, uppers, nulls];
  }

  // plus-minus: input [mean, +err, -err] -> canonical 4-subcol [mean, mean - |errMinus|, mean + |errPlus|, nulls]
  if (f === 'plus-minus' || f === 'plusminus' || f === 'plus_minus') {
    const rowLen = Math.max(...subs.map((s) => s.values.length), 0);
    const means = padCellValues(subs[0]?.values, rowLen);
    const errPlus = padCellValues(subs[1]?.values, rowLen);
    const errMinus = padCellValues(subs[2]?.values, rowLen);
    const lowers: CellValue[] = means.map((m, r) => {
      const em = errMinus[r];
      return m !== null && em !== null && Number.isFinite(m) && Number.isFinite(em)
        ? m - Math.abs(em)
        : null;
    });
    const uppers: CellValue[] = means.map((m, r) => {
      const ep = errPlus[r];
      return m !== null && ep !== null && Number.isFinite(m) && Number.isFinite(ep)
        ? m + Math.abs(ep)
        : null;
    });
    const nulls = new Array<CellValue>(rowLen).fill(null);
    for (const r of subs[0]?.excludedRows ?? []) addExclusion(colId, 0, r);
    for (const r of subs[1]?.excludedRows ?? []) addExclusion(colId, 2, r);
    for (const r of subs[2]?.excludedRows ?? []) addExclusion(colId, 1, r);
    for (const a of subs[0]?.annotations ?? []) addAnnotation(colId, 0, a.rowIndex, a.annotation);
    for (const a of subs[1]?.annotations ?? []) addAnnotation(colId, 2, a.rowIndex, a.annotation);
    for (const a of subs[2]?.annotations ?? []) addAnnotation(colId, 1, a.rowIndex, a.annotation);
    return [means, lowers, uppers, nulls];
  }

  return subs.map((sc, sci) => {
    for (const r of sc.excludedRows) addExclusion(colId, sci, r);
    for (const a of sc.annotations) addAnnotation(colId, sci, a.rowIndex, a.annotation);
    return sc.values;
  });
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
  annotations: Array<{ rowIndex: number; annotation: ParsedCellAnnotation }>;
}

function parseSubcolumnElement(subEl: XmlElement): ParsedSubcolumn {
  const dNodes = findChildren(subEl, 'd');
  const values: CellValue[] = [];
  const rawTexts: string[] = [];
  const excludedRows: number[] = [];
  const annotations: Array<{ rowIndex: number; annotation: ParsedCellAnnotation }> = [];

  for (let r = 0; r < dNodes.length; r++) {
    const d = dNodes[r];
    const txt = getAllText(d).trim();
    rawTexts.push(txt);
    const num = txt === '' ? null : parsePzfxNumber(txt);
    values.push(num);
    if (txt !== '' && num === null) {
      const parsedAnn = parsePrismNonNumericAnnotation(txt);
      if (parsedAnn) {
        annotations.push({ rowIndex: r, annotation: parsedAnn });
      }
    }
    if (d.attrs.Excluded === '1' || d.attrs.Excluded?.toLowerCase() === 'true') {
      excludedRows.push(r);
    }
  }
  return { values, rawTexts, excludedRows, annotations };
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
  const cellAnnotations: CellAnnotation[] = [];
  const annotationKeys = new Set<string>();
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

  const addAnnotation = (
    columnId: string,
    subcolumnIndex: number,
    rowIndex: number,
    annotation: ParsedCellAnnotation,
  ) => {
    const key = `${columnId}\0${subcolumnIndex}\0${rowIndex}`;
    if (annotationKeys.has(key)) return;
    annotationKeys.add(key);
    cellAnnotations.push({
      cellRef: { columnId, subcolumnIndex, rowIndex },
      ...annotation,
    });
  };

  const finalizeTable = <T extends DataTable>(tbl: T): T => {
    if (cellAnnotations.length > 0) {
      const summary = summarizeCellAnnotations({ cellAnnotations });
      const sampleStr =
        summary.samples.length > 0
          ? ` (e.g., ${summary.samples.map((s) => `"${s}"`).join(', ')})`
          : '';
      warnings.push(
        `Table "${title}": preserved ${summary.total} censored/non-numeric cell(s)${sampleStr}; they remain excluded from numeric analyses unless transformed.`,
      );
      return { ...tbl, cellAnnotations };
    }
    return tbl;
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
      for (const a of xSubs[0]?.annotations ?? []) addAnnotation('__x__', 0, a.rowIndex, a.annotation);

      let xFormat: XYTable['xFormat'] = 'numbers';
      let xError: CellValue[] | undefined = xSubs[1]?.values;
      let xErrorUpper: CellValue[] | undefined = xSubs[2]?.values;

      if (xFormatAttr === 'sd' || xFormatAttr === 'sdn' || xFormatAttr === 'mean_sd') {
        xFormat = 'mean_sd';
        for (const r of xSubs[1]?.excludedRows ?? []) addExclusion('__x__', 1, r);
        for (const a of xSubs[1]?.annotations ?? []) addAnnotation('__x__', 1, a.rowIndex, a.annotation);
      } else if (
        xFormatAttr === 'se' ||
        xFormatAttr === 'sen' ||
        xFormatAttr === 'sem' ||
        xFormatAttr === 'semn' ||
        xFormatAttr === 'mean_sem'
      ) {
        xFormat = 'mean_sem';
        for (const r of xSubs[1]?.excludedRows ?? []) addExclusion('__x__', 1, r);
        for (const a of xSubs[1]?.annotations ?? []) addAnnotation('__x__', 1, a.rowIndex, a.annotation);
      } else if (xFormatAttr === 'error') {
        xFormat = xSubs.length >= 3 ? 'mean_ci' : 'mean_sd';
        for (const r of xSubs[1]?.excludedRows ?? []) addExclusion('__x__', 1, r);
        for (const r of xSubs[2]?.excludedRows ?? []) addExclusion('__x__', 2, r);
        for (const a of xSubs[1]?.annotations ?? []) addAnnotation('__x__', 1, a.rowIndex, a.annotation);
        for (const a of xSubs[2]?.annotations ?? []) addAnnotation('__x__', 2, a.rowIndex, a.annotation);
      } else if (
        xFormatAttr === 'low-high' ||
        xFormatAttr === 'lowhigh' ||
        xFormatAttr === 'mean_ci'
      ) {
        xFormat = 'mean_ci';
        for (const r of xSubs[1]?.excludedRows ?? []) addExclusion('__x__', 1, r);
        for (const r of xSubs[2]?.excludedRows ?? []) addExclusion('__x__', 2, r);
        for (const a of xSubs[1]?.annotations ?? []) addAnnotation('__x__', 1, a.rowIndex, a.annotation);
        for (const a of xSubs[2]?.annotations ?? []) addAnnotation('__x__', 2, a.rowIndex, a.annotation);
      } else if (
        xFormatAttr === 'upper-lower-limits' ||
        xFormatAttr === 'upperlower' ||
        xFormatAttr === 'high-low' ||
        xFormatAttr === 'highlow'
      ) {
        xFormat = 'mean_ci';
        const rowLen = Math.max(
          xValues.length,
          xSubs[1]?.values.length ?? 0,
          xSubs[2]?.values.length ?? 0,
        );
        xError = xSubs[2] ? padCellValues(xSubs[2].values, rowLen) : undefined;
        xErrorUpper = xSubs[1] ? padCellValues(xSubs[1].values, rowLen) : undefined;
        for (const r of xSubs[1]?.excludedRows ?? []) addExclusion('__x__', 2, r);
        for (const r of xSubs[2]?.excludedRows ?? []) addExclusion('__x__', 1, r);
        for (const a of xSubs[1]?.annotations ?? []) addAnnotation('__x__', 2, a.rowIndex, a.annotation);
        for (const a of xSubs[2]?.annotations ?? []) addAnnotation('__x__', 1, a.rowIndex, a.annotation);
      } else if (
        xFormatAttr === 'plus-minus' ||
        xFormatAttr === 'plusminus' ||
        xFormatAttr === 'plus_minus'
      ) {
        xFormat = 'mean_ci';
        const rowLen = Math.max(
          xValues.length,
          xSubs[1]?.values.length ?? 0,
          xSubs[2]?.values.length ?? 0,
        );
        const xs = padCellValues(xValues, rowLen);
        const errPlus = padCellValues(xSubs[1]?.values, rowLen);
        const errMinus = padCellValues(xSubs[2]?.values, rowLen);
        xError = xs.map((x, r) => {
          const em = errMinus[r];
          return x !== null && em !== null && Number.isFinite(x) && Number.isFinite(em)
            ? x - Math.abs(em)
            : null;
        });
        xErrorUpper = xs.map((x, r) => {
          const ep = errPlus[r];
          return x !== null && ep !== null && Number.isFinite(x) && Number.isFinite(ep)
            ? x + Math.abs(ep)
            : null;
        });
        for (const r of xSubs[1]?.excludedRows ?? []) addExclusion('__x__', 2, r);
        for (const r of xSubs[2]?.excludedRows ?? []) addExclusion('__x__', 1, r);
        for (const a of xSubs[1]?.annotations ?? []) addAnnotation('__x__', 2, a.rowIndex, a.annotation);
        for (const a of xSubs[2]?.annotations ?? []) addAnnotation('__x__', 1, a.rowIndex, a.annotation);
      } else {
        if (
          xFormatAttr === 'date' ||
          xFormatAttr === 'time' ||
          xFormatAttr === 'elapsed-time' ||
          xFormatAttr === 'datetime'
        ) {
          warnings.push(
            `XY table "${title}" uses XFormat="${tableEl.attrs.XFormat}" (date/time X values are not natively numeric and may parse as null).`,
          );
        }
        for (let xsci = 1; xsci < xSubs.length; xsci++) {
          for (const r of xSubs[xsci].excludedRows) addExclusion('__x__', xsci, r);
          for (const a of xSubs[xsci].annotations) addAnnotation('__x__', xsci, a.rowIndex, a.annotation);
        }
      }

      let maxSub = 1;
      const series = yColEls.map((yc, yi) => {
        const yTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Series ${yi + 1}`;
        const sid = slugId('ser', yTitle, yi);
        const subs = findChildren(yc, 'Subcolumn').map(parseSubcolumnElement);
        const subcolumns = normalizePzfxSummarySubcolumns(yFormatAttr, subs, sid, addExclusion, addAnnotation);
        if (subcolumns.length > maxSub) maxSub = subcolumns.length;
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
        xFormat,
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
      return finalizeTable(xyTable);
    }

    case 'grouped': {
      let maxRows = rowTitles?.length ?? 0;
      let maxSub = 1;
      const groups = yColEls.map((yc, yi) => {
        const gTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Group ${yi + 1}`;
        const gid = slugId('grp', gTitle, yi);
        const subs = findChildren(yc, 'Subcolumn').map(parseSubcolumnElement);
        const subcolumns = normalizePzfxSummarySubcolumns(yFormatAttr, subs, gid, addExclusion, addAnnotation);
        if (subcolumns.length > maxSub) maxSub = subcolumns.length;
        for (const sc of subcolumns) {
          if (sc.length > maxRows) maxRows = sc.length;
        }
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
      return finalizeTable(groupedTable);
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
          for (const a of parsed.annotations) addAnnotation(gid, ri, a.rowIndex, a.annotation);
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
      return finalizeTable(nestedTable);
    }

    case 'contingency': {
      let maxRows = rowTitles?.length ?? 0;
      const columns = yColEls.map((yc, yi) => {
        const cTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Column ${yi + 1}`;
        const cid = slugId('ccol', cTitle, yi);
        const sub = findChild(yc, 'Subcolumn');
        const parsed = sub
          ? parseSubcolumnElement(sub)
          : { values: [], rawTexts: [], excludedRows: [], annotations: [] };
        if (parsed.values.length > maxRows) maxRows = parsed.values.length;
        for (const r of parsed.excludedRows) addExclusion(cid, 0, r);
        for (const a of parsed.annotations) addAnnotation(cid, 0, a.rowIndex, a.annotation);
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
      return finalizeTable(contTable);
    }

    case 'survival': {
      const xSub = xColEl ? findChild(xColEl, 'Subcolumn') : undefined;
      const xParsed = xSub
        ? parseSubcolumnElement(xSub)
        : { values: [], rawTexts: [], excludedRows: [], annotations: [] };
      const xAnnByRow = new Map<number, ParsedCellAnnotation>(
        xParsed.annotations.map((a) => [a.rowIndex, a.annotation]),
      );
      const xTitle = xColEl ? getAllText(findChild(xColEl, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() : '';

      const arms = yColEls.map((yc, yi) => {
        const aTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Arm ${yi + 1}`;
        const aid = slugId('arm', aTitle, yi);
        const sub = findChild(yc, 'Subcolumn');
        const yParsed = sub
          ? parseSubcolumnElement(sub)
          : { values: [], rawTexts: [], excludedRows: [], annotations: [] };
        const yAnnByRow = new Map<number, ParsedCellAnnotation>(
          yParsed.annotations.map((a) => [a.rowIndex, a.annotation]),
        );
        const times: CellValue[] = [];
        const status: SurvivalEventStatus[] = [];
        const len = Math.max(xParsed.values.length, yParsed.values.length);
        let obsIdx = 0;
        for (let r = 0; r < len; r++) {
          const t = xParsed.values[r] ?? null;
          const st = yParsed.values[r] ?? null;
          const yAnn = yAnnByRow.get(r);
          if (t === null && st === null && !yAnn) continue;
          if (st === null && !yAnn) continue; // Prism survival puts blanks in other arms' rows
          times.push(t);
          status.push(st === 1 ? 1 : st === 0 ? 0 : null);
          const xAnn = xAnnByRow.get(r);
          if (xAnn) addAnnotation(aid, 0, obsIdx, xAnn);
          if (yAnn) addAnnotation(aid, 1, obsIdx, yAnn);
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
      return finalizeTable(survTable);
    }

    case 'parts_of_whole': {
      const firstY = yColEls[0];
      const yTitleEl = firstY ? findChild(firstY, 'Title') : undefined;
      const valueTitle = yTitleEl ? getAllText(yTitleEl).trim() || undefined : undefined;
      const sub = firstY ? findChild(firstY, 'Subcolumn') : undefined;
      const parsed = sub
        ? parseSubcolumnElement(sub)
        : { values: [], rawTexts: [], excludedRows: [], annotations: [] };
      const slices = parsed.values.map((v, r) => {
        const label = rowTitles?.[r] || `Slice ${r + 1}`;
        const sid = slugId('slice', label, r);
        if (parsed.excludedRows.includes(r)) addExclusion(sid, 0, 0);
        return { id: sid, label, value: v };
      });
      for (const a of parsed.annotations) {
        addAnnotation('values', 0, a.rowIndex, a.annotation);
      }
      const partsTable: PartsOfWholeTable = {
        id: tableId,
        name: title,
        kind: 'parts_of_whole',
        ...(valueTitle ? { valueTitle } : {}),
        slices,
        exclusions,
        metadata: baseMetadata,
      };
      return finalizeTable(partsTable);
    }

    case 'multiple_variables': {
      const LEADING_ZERO_ID_RE = /^0\d+$/;
      const columns = yColEls.map((yc, yi) => {
        const cTitle = getAllText(findChild(yc, 'Title') ?? { tag: '', attrs: {}, children: [], text: '' }).trim() || `Var ${yi + 1}`;
        const cid = slugId('var', cTitle, yi);
        const sub = findChild(yc, 'Subcolumn');
        const parsed = sub
          ? parseSubcolumnElement(sub)
          : { values: [], rawTexts: [], excludedRows: [], annotations: [] };
        const nonEmptyTexts = parsed.rawTexts.filter((t) => t !== '');
        const hasLeadingZeroId = nonEmptyTexts.some((t) => LEADING_ZERO_ID_RE.test(t));
        const numCount = parsed.values.filter(
          (v, idx) => v !== null && !LEADING_ZERO_ID_RE.test(parsed.rawTexts[idx] ?? ''),
        ).length;
        const censoredCount = parsed.rawTexts.filter(
          (t, idx) => t !== '' && parsed.values[idx] === null && parseCensoredCellText(t) !== null,
        ).length;
        const isNumeric =
          !hasLeadingZeroId &&
          (nonEmptyTexts.length === 0 ||
            (numCount > 0 && numCount + censoredCount >= nonEmptyTexts.length * 0.6));
        const allLeadingZeroIds =
          hasLeadingZeroId && nonEmptyTexts.every((t) => LEADING_ZERO_ID_RE.test(t));
        const colKind: MultipleVariablesTable['columns'][number]['kind'] = isNumeric
          ? 'numeric'
          : allLeadingZeroIds
            ? 'id'
            : 'categorical';
        for (const r of parsed.excludedRows) addExclusion(cid, 0, r);
        if (isNumeric) {
          for (const a of parsed.annotations) addAnnotation(cid, 0, a.rowIndex, a.annotation);
        }
        return {
          id: cid,
          name: cTitle,
          kind: colKind,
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
      return finalizeTable(mvTable);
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
        const first = subs[0] ?? { values: [], rawTexts: [], excludedRows: [], annotations: [] };
        for (const r of first.excludedRows) addExclusion(cid, 0, r);
        for (const a of first.annotations) addAnnotation(cid, 0, a.rowIndex, a.annotation);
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
      return finalizeTable(colTable);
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

function resolvePzfxCellOutput(
  table: DataTable,
  ref: CellRef,
  val: number | string | null | undefined,
): number | string | null {
  if (val !== null && val !== undefined) {
    if (typeof val === 'number') {
      if (Number.isFinite(val)) return val;
    } else {
      return val;
    }
  }
  return getCellAnnotation(table, ref)?.rawText ?? null;
}

function maxAnnotatedRowLen(
  table: DataTable,
  columnId: string,
  subcolumnIndex: number,
  currentLen: number,
): number {
  const anns = table.cellAnnotations;
  if (!anns || anns.length === 0) return currentLen;
  let maxLen = currentLen;
  for (const ann of anns) {
    if (ann.cellRef.columnId === columnId && ann.cellRef.subcolumnIndex === subcolumnIndex) {
      if (ann.cellRef.rowIndex + 1 > maxLen) maxLen = ann.cellRef.rowIndex + 1;
    }
  }
  return maxLen;
}

function buildPzfxMeanCiSubcolumns(
  table: DataTable,
  colId: string,
  subcolumns: CellValue[][],
  rowCount: number,
): Array<Array<{ val: number | string | null; ex: boolean }>> {
  const is4Sub = subcolumns.length >= 4;
  const outMean: Array<{ val: number | string | null; ex: boolean }> = [];
  const outUpper: Array<{ val: number | string | null; ex: boolean }> = [];
  const outLower: Array<{ val: number | string | null; ex: boolean }> = [];

  for (let r = 0; r < rowCount; r++) {
    const mean = subcolumns[0]?.[r] ?? null;
    const meanEx = isCellExcluded(table, { columnId: colId, subcolumnIndex: 0, rowIndex: r });
    outMean.push({
      val: resolvePzfxCellOutput(table, { columnId: colId, subcolumnIndex: 0, rowIndex: r }, mean),
      ex: meanEx,
    });

    if (is4Sub) {
      // 4-subcol canonical [mean, ci_lower, ci_upper, n] -> Prism upper-lower-limits [mean, ci_upper, ci_lower]
      const ciLower = subcolumns[1]?.[r] ?? null;
      const ciUpper = subcolumns[2]?.[r] ?? null;
      outUpper.push({
        val: resolvePzfxCellOutput(table, { columnId: colId, subcolumnIndex: 2, rowIndex: r }, ciUpper),
        ex: isCellExcluded(table, { columnId: colId, subcolumnIndex: 2, rowIndex: r }),
      });
      outLower.push({
        val: resolvePzfxCellOutput(table, { columnId: colId, subcolumnIndex: 1, rowIndex: r }, ciLower),
        ex: isCellExcluded(table, { columnId: colId, subcolumnIndex: 1, rowIndex: r }),
      });
    } else {
      // 3-subcol canonical [mean, halfwidth, n] -> Prism upper-lower-limits [mean, mean + hw, mean - hw]
      const hw = subcolumns[1]?.[r] ?? null;
      const hwEx = isCellExcluded(table, { columnId: colId, subcolumnIndex: 1, rowIndex: r });
      const upper =
        mean !== null && hw !== null && Number.isFinite(mean) && Number.isFinite(hw)
          ? mean + Math.abs(hw)
          : null;
      const lower =
        mean !== null && hw !== null && Number.isFinite(mean) && Number.isFinite(hw)
          ? mean - Math.abs(hw)
          : null;
      outUpper.push({
        val: resolvePzfxCellOutput(table, { columnId: colId, subcolumnIndex: 2, rowIndex: r }, upper),
        ex: hwEx,
      });
      outLower.push({
        val: resolvePzfxCellOutput(table, { columnId: colId, subcolumnIndex: 1, rowIndex: r }, lower),
        ex: hwEx,
      });
    }
  }
  return [outMean, outUpper, outLower];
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
      const xFmt = toPzfxXFormat(table.xFormat);
      const isMeanCi = table.subcolumnFormat === 'mean_ci_n';
      const subCount = isMeanCi
        ? 3
        : Math.max(1, table.subcolumnCount, ...table.series.map((s) => s.subcolumns.length));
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
        const xLen = maxAnnotatedRowLen(table, '__x__', xsci, vals.length);
        parts.push('      <Subcolumn>');
        for (let r = 0; r < xLen; r++) {
          const ref: CellRef = { columnId: '__x__', subcolumnIndex: xsci, rowIndex: r };
          parts.push(
            serializeDataCell(
              resolvePzfxCellOutput(table, ref, vals[r]),
              isCellExcluded(table, ref),
            ),
          );
        }
        parts.push('      </Subcolumn>');
      }
      parts.push('    </XColumn>');

      for (const s of table.series) {
        if (isMeanCi) {
          const rowCount = Math.max(
            table.xValues.length,
            ...s.subcolumns.map((sc, sci) => maxAnnotatedRowLen(table, s.id, sci, sc.length)),
          );
          const ciSubs = buildPzfxMeanCiSubcolumns(table, s.id, s.subcolumns, rowCount);
          parts.push(
            `    <YColumn Width="90" Decimals="4" Subcolumns="3">`,
            `      <Title>${escapeXml(s.name)}</Title>`,
          );
          for (const sub of ciSubs) {
            parts.push('      <Subcolumn>');
            for (const cell of sub) {
              parts.push(serializeDataCell(cell.val, cell.ex));
            }
            parts.push('      </Subcolumn>');
          }
          parts.push('    </YColumn>');
        } else {
          const scLen = Math.max(1, s.subcolumns.length);
          parts.push(
            `    <YColumn Width="90" Decimals="4" Subcolumns="${scLen}">`,
            `      <Title>${escapeXml(s.name)}</Title>`,
          );
          for (let sci = 0; sci < scLen; sci++) {
            const vals = s.subcolumns[sci] ?? [];
            const rowLen = maxAnnotatedRowLen(table, s.id, sci, vals.length);
            parts.push('      <Subcolumn>');
            for (let r = 0; r < rowLen; r++) {
              const ref: CellRef = { columnId: s.id, subcolumnIndex: sci, rowIndex: r };
              parts.push(
                serializeDataCell(
                  resolvePzfxCellOutput(table, ref, vals[r]),
                  isCellExcluded(table, ref),
                ),
              );
            }
            parts.push('      </Subcolumn>');
          }
          parts.push('    </YColumn>');
        }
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
        const rowLen = maxAnnotatedRowLen(table, col.id, 0, col.values.length);
        const cells: string[] = [];
        for (let r = 0; r < rowLen; r++) {
          const ref: CellRef = { columnId: col.id, subcolumnIndex: 0, rowIndex: r };
          cells.push(
            serializeDataCell(
              resolvePzfxCellOutput(table, ref, col.values[r]),
              isCellExcluded(table, ref),
            ),
          );
        }
        parts.push(
          '    <YColumn Width="90" Decimals="4" Subcolumns="1">',
          `      <Title>${escapeXml(col.name)}</Title>`,
          '      <Subcolumn>',
          ...cells,
          '      </Subcolumn>',
          '    </YColumn>',
        );
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }

    case 'grouped': {
      const yFmt = toPzfxYFormat(table.subcolumnFormat);
      const isMeanCi = table.subcolumnFormat === 'mean_ci_n';
      const subCount = isMeanCi
        ? 3
        : Math.max(1, table.subcolumnCount, ...table.groups.map((g) => g.subcolumns.length));
      const parts: string[] = [
        `  <Table ID="${idAttr}" XFormat="none" YFormat="${yFmt}" Replicates="${subCount}" TableType="TwoWay" EVFormat="AsteriskAfterNumber">`,
        titleXml,
      ];
      const maxRows = Math.max(
        table.rowLabels.length,
        ...table.groups.flatMap((g) =>
          g.subcolumns.map((sc, sci) => maxAnnotatedRowLen(table, g.id, sci, sc.length)),
        ),
      );
      const effectiveRowLabels = Array.from(
        { length: maxRows },
        (_, r) => table.rowLabels[r] ?? `Row ${r + 1}`,
      );
      const rt = rowTitlesXml(effectiveRowLabels);
      if (rt) parts.push(rt);
      for (const grp of table.groups) {
        if (isMeanCi) {
          const ciSubs = buildPzfxMeanCiSubcolumns(table, grp.id, grp.subcolumns, maxRows);
          parts.push(
            `    <YColumn Width="90" Decimals="4" Subcolumns="3">`,
            `      <Title>${escapeXml(grp.name)}</Title>`,
          );
          for (const sub of ciSubs) {
            parts.push('      <Subcolumn>');
            for (const cell of sub) {
              parts.push(serializeDataCell(cell.val, cell.ex));
            }
            parts.push('      </Subcolumn>');
          }
          parts.push('    </YColumn>');
        } else {
          parts.push(
            `    <YColumn Width="90" Decimals="4" Subcolumns="${subCount}">`,
            `      <Title>${escapeXml(grp.name)}</Title>`,
          );
          for (let sci = 0; sci < subCount; sci++) {
            const sc = grp.subcolumns[sci] ?? [];
            parts.push('      <Subcolumn>');
            for (let r = 0; r < maxRows; r++) {
              const ref: CellRef = { columnId: grp.id, subcolumnIndex: sci, rowIndex: r };
              parts.push(
                serializeDataCell(
                  resolvePzfxCellOutput(table, ref, sc[r] ?? null),
                  isCellExcluded(table, ref),
                ),
              );
            }
            parts.push('      </Subcolumn>');
          }
          parts.push('    </YColumn>');
        }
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
          const rowLen = Math.max(
            maxAnnotatedRowLen(table, grp.id, ri, rep.values.length),
            maxAnnotatedRowLen(table, rep.id, 0, rep.values.length),
          );
          parts.push(
            '      <Subcolumn>',
            `        <Title>${escapeXml(rep.name)}</Title>`,
          );
          for (let r = 0; r < rowLen; r++) {
            const ref: CellRef = { columnId: grp.id, subcolumnIndex: ri, rowIndex: r };
            const ex =
              isCellExcluded(table, ref) ||
              isCellExcluded(table, { columnId: rep.id, subcolumnIndex: 0, rowIndex: r });
            parts.push(serializeDataCell(resolvePzfxCellOutput(table, ref, rep.values[r]), ex));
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
        const rowLen = maxAnnotatedRowLen(table, col.id, 0, col.counts.length);
        const cells: string[] = [];
        for (let r = 0; r < rowLen; r++) {
          const ref: CellRef = { columnId: col.id, subcolumnIndex: 0, rowIndex: r };
          cells.push(
            serializeDataCell(
              resolvePzfxCellOutput(table, ref, col.counts[r]),
              isCellExcluded(table, ref),
            ),
          );
        }
        parts.push(
          '    <YColumn Width="90" Decimals="0" Subcolumns="1">',
          `      <Title>${escapeXml(col.name)}</Title>`,
          '      <Subcolumn>',
          ...cells,
          '      </Subcolumn>',
          '    </YColumn>',
        );
      }
      parts.push('  </Table>');
      return parts.join('\n');
    }

    case 'survival': {
      // Prism survival format: stacked rows where each observation occupies its own X row and only its arm's Y cell is populated
      const allTimes: Array<number | string | null> = [];
      const armRows: Array<Array<{ val: number | string | null; ex: boolean }>> = table.arms.map(() => []);
      for (let ai = 0; ai < table.arms.length; ai++) {
        const arm = table.arms[ai];
        const len = Math.max(
          Math.min(arm.times.length, arm.status.length),
          maxAnnotatedRowLen(table, arm.id, 0, 0),
          maxAnnotatedRowLen(table, arm.id, 1, 0),
        );
        for (let r = 0; r < len; r++) {
          const timeOut = resolvePzfxCellOutput(
            table,
            { columnId: arm.id, subcolumnIndex: 0, rowIndex: r },
            arm.times[r],
          );
          const statusOut = resolvePzfxCellOutput(
            table,
            { columnId: arm.id, subcolumnIndex: 1, rowIndex: r },
            arm.status[r],
          );
          allTimes.push(timeOut);
          for (let aj = 0; aj < table.arms.length; aj++) {
            if (aj === ai) {
              armRows[aj].push({
                val: statusOut,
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
        ...table.slices.map((sl, r) => {
          const ex =
            isCellExcluded(table, { columnId: sl.id, subcolumnIndex: 0, rowIndex: 0 }) ||
            isCellExcluded(table, { columnId: sl.id, subcolumnIndex: 0, rowIndex: r }) ||
            isCellExcluded(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: r }) ||
            isCellExcluded(table, { columnId: 'slices', subcolumnIndex: 0, rowIndex: r });
          const outVal = resolvePzfxCellOutput(
            table,
            { columnId: 'values', subcolumnIndex: 0, rowIndex: r },
            sl.value,
          );
          return serializeDataCell(outVal, ex);
        }),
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
        const rowLen = maxAnnotatedRowLen(table, col.id, 0, col.values.length);
        const cells: string[] = [];
        for (let r = 0; r < rowLen; r++) {
          const ref: CellRef = { columnId: col.id, subcolumnIndex: 0, rowIndex: r };
          cells.push(
            serializeDataCell(
              resolvePzfxCellOutput(table, ref, col.values[r]),
              isCellExcluded(table, ref),
            ),
          );
        }
        parts.push(
          '    <YColumn Width="90" Decimals="4" Subcolumns="1">',
          `      <Title>${escapeXml(col.name)}</Title>`,
          '      <Subcolumn>',
          ...cells,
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
  const version = options.programVersion ?? SIGCURVE_ENGINE_VERSION;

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
