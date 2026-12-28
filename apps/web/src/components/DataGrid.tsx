import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import {
  countActiveExclusions,
  evaluateExpression,
  getActiveExclusion,
  getCellAnnotation,
  parseCensoredCellText,
  removeCellAnnotation,
  upsertCellAnnotation,
  type CellAnnotation,
  type CellExclusion,
  type CellRef,
  type DataTable,
  type SubcolumnFormat,
  type SurvivalEventStatus,
} from '@sigcurve/stat-core';
import { triggerOsiHaptic } from '../store/desktopBridge';
import { downloadWorkspaceExport } from '../store/importers';
import { useStudio } from '../store/workspaceStore';
import { copyToClipboard, Icon } from './UI';

const ROW_HEIGHT = 26;
const DEFAULT_COL_WIDTH = 98;
const ROW_TITLE_COL_WIDTH = 144;
const ROW_OVERSCAN = 8;
const COL_OVERSCAN = 2;

const EXCLUSION_PRESETS = [
  'Pipetting error',
  'Instrument OVRFLW',
  'ROUT outlier',
] as const;

const SUBCOLUMN_FORMAT_OPTIONS: ReadonlyArray<{
  id: Exclude<SubcolumnFormat, 'mean_ci_n'>;
  label: string;
  desc: string;
}> = [
  {
    id: 'replicates',
    label: 'Replicates',
    desc: 'Raw side-by-side replicate values (Y1, Y2, Y3…)',
  },
  {
    id: 'mean_sd_n',
    label: 'Mean, SD, N',
    desc: 'Pre-summarized Mean, SD, and sample size N',
  },
  {
    id: 'mean_sem_n',
    label: 'Mean, SEM, N',
    desc: 'Pre-summarized Mean, SEM, and sample size N',
  },
];

function formatSubcolumnFormatPill(fmt: SubcolumnFormat): string {
  switch (fmt) {
    case 'mean_sd_n':
      return 'Mean, SD, N';
    case 'mean_sem_n':
      return 'Mean, SEM, N';
    case 'mean_ci_n':
      return 'Mean, CI, N';
    case 'replicates':
    default:
      return 'Replicates';
  }
}

function defaultSummarySubcolumnLabels(
  fmt: SubcolumnFormat,
  subcolumnCount?: number,
): string[] | null {
  switch (fmt) {
    case 'mean_sd_n':
      return ['Mean', 'SD', 'N'];
    case 'mean_sem_n':
      return ['Mean', 'SEM', 'N'];
    case 'mean_ci_n':
      return subcolumnCount === 4 ? ['Mean', 'CI Lo', 'CI Hi', 'N'] : ['Mean', '±CI', 'N'];
    default:
      return null;
  }
}

const SR_ONLY_STYLE = {
  position: 'absolute' as const,
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden' as const,
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap' as const,
  border: 0,
};

function formatTableKindPill(kind: DataTable['kind']): string {
  switch (kind) {
    case 'xy':
      return 'XY';
    case 'column':
      return 'Column';
    case 'grouped':
      return 'Grouped';
    case 'nested':
      return 'Nested';
    case 'contingency':
      return 'Contingency';
    case 'survival':
      return 'Survival';
    case 'parts_of_whole':
      return 'Parts';
    case 'multiple_variables':
      return 'Multi-Var';
  }
}

export interface GridColumnDescriptor {
  key: string;
  groupId: string;
  groupTitle: string;
  subTitle: string;
  columnId: string;
  subcolumnIndex: number;
  width: number;
  isText: boolean;
  isRowTitle?: boolean;
  isStatus?: boolean;
  excludable: boolean;
}

export interface GridGroupSpan {
  key: string;
  groupId: string;
  title: string;
  /** Raw editable title without appended units suffix (e.g. XY X title without "(M)"). */
  editDraft?: string;
  span: number;
  editable: boolean;
}

export function buildGridColumns(table: DataTable): {
  groups: GridGroupSpan[];
  columns: GridColumnDescriptor[];
  rowCount: number;
} {
  const groups: GridGroupSpan[] = [];
  const columns: GridColumnDescriptor[] = [];
  let rowCount = 0;

  switch (table.kind) {
    case 'xy': {
      rowCount = Math.max(
        table.xValues.length,
        ...table.series.flatMap((s) => s.subcolumns.map((sc) => sc.length)),
        1,
      );
      const rawXTitle = table.xTitle || 'X';
      const xTitle = table.xTitle ? (table.xUnits ? `${table.xTitle} (${table.xUnits})` : table.xTitle) : 'X';
      groups.push({
        key: 'grp-x',
        groupId: '__x__',
        title: xTitle,
        editDraft: rawXTitle,
        span: 1,
        editable: true,
      });
      columns.push({
        key: 'col-__x__-0',
        groupId: '__x__',
        groupTitle: xTitle,
        subTitle: table.xFormat === 'numbers' ? 'X' : table.xFormat,
        columnId: '__x__',
        subcolumnIndex: 0,
        width: DEFAULT_COL_WIDTH,
        isText: false,
        excludable: true,
      });
      const isSummary = table.subcolumnFormat !== 'replicates';
      for (const s of table.series) {
        const scCount =
          table.subcolumnFormat === 'mean_ci_n'
            ? table.subcolumnCount === 4 || s.subcolumns.length >= 4
              ? 4
              : 3
            : isSummary
              ? 3
              : Math.max(1, s.subcolumns.length);
        const subDefaultLabels = defaultSummarySubcolumnLabels(table.subcolumnFormat, scCount);
        groups.push({ key: `grp-${s.id}`, groupId: s.id, title: s.name, span: scCount, editable: true });
        for (let sc = 0; sc < scCount; sc++) {
          columns.push({
            key: `col-${s.id}-${sc}`,
            groupId: s.id,
            groupTitle: s.name,
            subTitle: isSummary
              ? (subDefaultLabels?.[sc] ?? `Y${sc + 1}`)
              : (s.subcolumnLabels?.[sc] ?? `Y${sc + 1}`),
            columnId: s.id,
            subcolumnIndex: sc,
            width: DEFAULT_COL_WIDTH,
            isText: false,
            excludable: true,
          });
        }
      }
      break;
    }

    case 'column': {
      rowCount = Math.max(...table.columns.map((c) => c.values.length), 1);
      for (const c of table.columns) {
        groups.push({ key: `grp-${c.id}`, groupId: c.id, title: c.name, span: 1, editable: true });
        columns.push({
          key: `col-${c.id}-0`,
          groupId: c.id,
          groupTitle: c.name,
          subTitle: table.yUnits ? `${table.yUnits}` : 'Value',
          columnId: c.id,
          subcolumnIndex: 0,
          width: DEFAULT_COL_WIDTH,
          isText: false,
          excludable: true,
        });
      }
      break;
    }

    case 'grouped': {
      rowCount = Math.max(
        table.rowLabels.length,
        ...table.groups.flatMap((g) => g.subcolumns.map((sc) => sc.length)),
        1,
      );
      groups.push({
        key: 'grp-row-labels',
        groupId: '__row_label__',
        title: table.rowFactorName ?? 'Row Factor',
        span: 1,
        editable: true,
      });
      columns.push({
        key: 'col-__row_label__',
        groupId: '__row_label__',
        groupTitle: table.rowFactorName ?? 'Row Factor',
        subTitle: 'Label',
        columnId: '__row_label__',
        subcolumnIndex: 0,
        width: ROW_TITLE_COL_WIDTH,
        isText: true,
        isRowTitle: true,
        excludable: false,
      });
      const groupedIsSummary = table.subcolumnFormat !== 'replicates';
      for (const g of table.groups) {
        const scCount =
          table.subcolumnFormat === 'mean_ci_n'
            ? table.subcolumnCount === 4 || g.subcolumns.length >= 4
              ? 4
              : 3
            : groupedIsSummary
              ? 3
              : Math.max(1, g.subcolumns.length);
        const groupedSummaryLabels = defaultSummarySubcolumnLabels(table.subcolumnFormat, scCount);
        groups.push({ key: `grp-${g.id}`, groupId: g.id, title: g.name, span: scCount, editable: true });
        for (let sc = 0; sc < scCount; sc++) {
          columns.push({
            key: `col-${g.id}-${sc}`,
            groupId: g.id,
            groupTitle: g.name,
            subTitle: groupedIsSummary
              ? (groupedSummaryLabels?.[sc] ?? `Rep ${sc + 1}`)
              : (g.subcolumnLabels?.[sc] ?? `Rep ${sc + 1}`),
            columnId: g.id,
            subcolumnIndex: sc,
            width: DEFAULT_COL_WIDTH,
            isText: false,
            excludable: true,
          });
        }
      }
      break;
    }

    case 'nested': {
      rowCount = Math.max(
        ...table.groups.flatMap((g) => g.replicates.map((r) => r.values.length)),
        1,
      );
      for (const g of table.groups) {
        const repCount = Math.max(1, g.replicates.length);
        groups.push({ key: `grp-${g.id}`, groupId: g.id, title: g.name, span: repCount, editable: true });
        for (let r = 0; r < repCount; r++) {
          const rep = g.replicates[r];
          columns.push({
            key: `col-${g.id}-${r}`,
            groupId: g.id,
            groupTitle: g.name,
            subTitle: rep?.name ?? `Bio ${r + 1}`,
            columnId: g.id,
            subcolumnIndex: r,
            width: DEFAULT_COL_WIDTH,
            isText: false,
            excludable: true,
          });
        }
      }
      break;
    }

    case 'contingency': {
      rowCount = Math.max(table.rowLabels.length, ...table.columns.map((c) => c.counts.length), 1);
      groups.push({
        key: 'grp-row',
        groupId: '__row_label__',
        title: table.rowFactorName ?? 'Row',
        span: 1,
        editable: true,
      });
      columns.push({
        key: 'col-__row_label__',
        groupId: '__row_label__',
        groupTitle: table.rowFactorName ?? 'Row',
        subTitle: 'Category',
        columnId: '__row_label__',
        subcolumnIndex: 0,
        width: ROW_TITLE_COL_WIDTH,
        isText: true,
        isRowTitle: true,
        excludable: false,
      });
      for (const c of table.columns) {
        groups.push({ key: `grp-${c.id}`, groupId: c.id, title: c.name, span: 1, editable: true });
        columns.push({
          key: `col-${c.id}-0`,
          groupId: c.id,
          groupTitle: c.name,
          subTitle: 'Count',
          columnId: c.id,
          subcolumnIndex: 0,
          width: DEFAULT_COL_WIDTH,
          isText: false,
          excludable: true,
        });
      }
      break;
    }

    case 'survival': {
      rowCount = Math.max(...table.arms.map((a) => Math.max(a.times.length, a.status.length)), 1);
      for (const arm of table.arms) {
        groups.push({ key: `grp-${arm.id}`, groupId: arm.id, title: arm.name, span: 2, editable: true });
        columns.push(
          {
            key: `col-${arm.id}-0`,
            groupId: arm.id,
            groupTitle: arm.name,
            subTitle: table.timeUnits ? `Time (${table.timeUnits})` : 'Time',
            columnId: arm.id,
            subcolumnIndex: 0,
            width: DEFAULT_COL_WIDTH,
            isText: false,
            excludable: true,
          },
          {
            key: `col-${arm.id}-1`,
            groupId: arm.id,
            groupTitle: arm.name,
            subTitle: 'Event (1/0)',
            columnId: arm.id,
            subcolumnIndex: 1,
            width: 86,
            isText: false,
            isStatus: true,
            excludable: true,
          },
        );
      }
      break;
    }

    case 'parts_of_whole': {
      rowCount = Math.max(table.slices.length, 1);
      groups.push({ key: 'grp-label', groupId: '__slice_label__', title: 'Slice Label', span: 1, editable: false });
      groups.push({ key: 'grp-val', groupId: 'values', title: table.valueTitle ?? 'Value', span: 1, editable: true });
      columns.push(
        {
          key: 'col-__slice_label__',
          groupId: '__slice_label__',
          groupTitle: 'Slice Label',
          subTitle: 'Category',
          columnId: '__slice_label__',
          subcolumnIndex: 0,
          width: ROW_TITLE_COL_WIDTH,
          isText: true,
          isRowTitle: true,
          excludable: false,
        },
        {
          key: 'col-values-0',
          groupId: 'values',
          groupTitle: table.valueTitle ?? 'Value',
          subTitle: table.valueUnits ?? 'Value',
          columnId: 'values',
          subcolumnIndex: 0,
          width: DEFAULT_COL_WIDTH,
          isText: false,
          excludable: true,
        },
      );
      break;
    }

    case 'multiple_variables': {
      rowCount = Math.max(...table.columns.map((c) => c.values.length), 1);
      for (const c of table.columns) {
        groups.push({ key: `grp-${c.id}`, groupId: c.id, title: c.name, span: 1, editable: true });
        columns.push({
          key: `col-${c.id}-0`,
          groupId: c.id,
          groupTitle: c.name,
          subTitle: c.units ? `${c.kind} (${c.units})` : c.kind,
          columnId: c.id,
          subcolumnIndex: 0,
          width: c.kind === 'id' || c.kind === 'categorical' ? 114 : DEFAULT_COL_WIDTH,
          isText: c.kind !== 'numeric',
          excludable: c.kind === 'numeric',
        });
      }
      break;
    }
  }

  return { groups, columns, rowCount };
}

export function getRawCellValue(
  table: DataTable,
  col: GridColumnDescriptor,
  rowIndex: number,
): number | string | null {
  let raw: number | string | null;
  switch (table.kind) {
    case 'xy':
      raw =
        col.columnId === '__x__'
          ? (table.xValues[rowIndex] ?? null)
          : (table.series.find((s) => s.id === col.columnId)?.subcolumns[col.subcolumnIndex]?.[rowIndex] ?? null);
      break;
    case 'column':
      raw = table.columns.find((c) => c.id === col.columnId)?.values[rowIndex] ?? null;
      break;
    case 'grouped':
      if (col.columnId === '__row_label__') return table.rowLabels[rowIndex] ?? '';
      raw = table.groups.find((g) => g.id === col.columnId)?.subcolumns[col.subcolumnIndex]?.[rowIndex] ?? null;
      break;
    case 'nested':
      raw = table.groups.find((g) => g.id === col.columnId)?.replicates[col.subcolumnIndex]?.values[rowIndex] ?? null;
      break;
    case 'contingency':
      if (col.columnId === '__row_label__') return table.rowLabels[rowIndex] ?? '';
      raw = table.columns.find((c) => c.id === col.columnId)?.counts[rowIndex] ?? null;
      break;
    case 'survival': {
      const arm = table.arms.find((a) => a.id === col.columnId);
      if (!arm) return null;
      raw = col.subcolumnIndex === 0 ? (arm.times[rowIndex] ?? null) : (arm.status[rowIndex] ?? null);
      break;
    }
    case 'parts_of_whole':
      if (col.columnId === '__slice_label__') return table.slices[rowIndex]?.label ?? '';
      raw = table.slices[rowIndex]?.value ?? null;
      break;
    case 'multiple_variables':
      raw = table.columns.find((c) => c.id === col.columnId)?.values[rowIndex] ?? null;
      break;
  }
  if (raw === null && !col.isText) {
    const ann = getCellAnnotation(table, {
      columnId: col.columnId,
      subcolumnIndex: col.subcolumnIndex,
      rowIndex,
    });
    if (ann) return ann.rawText;
  }
  return raw;
}

function parseFormulaOrNumber(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (trimmed.startsWith('=')) {
    try {
      const val = evaluateExpression(trimmed.slice(1), {});
      if (Number.isFinite(val)) return { ok: true, value: val };
      return { ok: false };
    } catch {
      return { ok: false };
    }
  }
  const normalized = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?([eE][+-]?\d+)?$/.test(trimmed)
    ? trimmed.replace(/,/g, '')
    : trimmed;
  const n = Number(normalized);
  if (Number.isFinite(n)) return { ok: true, value: n };
  return { ok: false };
}

const THOUSANDS_NUM_TOKEN_RE = /^\s*[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[eE][+-]?\d+)?\s*$/;
const SINGLE_NUM_OR_THOUSANDS_RE =
  /^\s*[+-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:[eE][+-]?\d+)?\s*$/;

/**
 * RFC 4180-aware clipboard matrix parser:
 * - Preserves thousands-formatted numbers like `1,234.5` or `"1,234.5"` without splitting across columns
 * - Preserves quoted fields in TSV and CSV (including leading whitespace before opening quotes)
 * - Strips trailing blank clipboard lines so pasting never wipes rows below
 */
export function parseClipboardMatrix(rawText: string): string[][] {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // If no tabs exist and every non-empty line is a single unquoted number (with at least one
  // thousands-grouped value like "1,234.5"), treat as a 1-column numeric paste rather than CSV.
  if (!normalized.includes('\t') && !normalized.includes('"')) {
    const rawLines = normalized.split('\n');
    while (rawLines.length > 0 && rawLines[rawLines.length - 1].trim() === '') {
      rawLines.pop();
    }
    const nonEmpty = rawLines.filter((l) => l.trim() !== '');
    if (
      nonEmpty.length > 0 &&
      nonEmpty.some((l) => THOUSANDS_NUM_TOKEN_RE.test(l)) &&
      nonEmpty.every((l) => SINGLE_NUM_OR_THOUSANDS_RE.test(l))
    ) {
      return rawLines.map((l) => [l.trim()]);
    }
  }

  const delimiter = normalized.includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.trim().length === 0) {
      field = '';
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Strip trailing completely blank lines (e.g. Excel / browser trailing newline(s))
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell.trim() === '')) {
    rows.pop();
  }
  return rows;
}

function expandTableForPasteCols(table: DataTable, neededTotalCols: number, currentRowCount: number): DataTable {
  let next = table;
  let guard = 0;
  while (buildGridColumns(next).columns.length < neededTotalCols && guard < 100) {
    guard++;
    const suffix = `${Date.now().toString(36).slice(-3)}${guard}`;
    switch (next.kind) {
      case 'xy': {
        const xyLen = Math.max(next.xValues.length, currentRowCount);
        next = {
          ...next,
          series: [
            ...next.series,
            {
              id: `series-${suffix}`,
              name: `Series ${next.series.length + 1}`,
              subcolumns: Array.from({ length: Math.max(1, next.subcolumnCount) }, () =>
                Array.from({ length: xyLen }, () => null),
              ),
            },
          ],
        };
        break;
      }
      case 'column':
        next = {
          ...next,
          columns: [
            ...next.columns,
            {
              id: `col-${suffix}`,
              name: `Group ${next.columns.length + 1}`,
              values: Array.from({ length: currentRowCount }, () => null),
            },
          ],
        };
        break;
      case 'grouped': {
        const grpLen = Math.max(next.rowLabels.length, currentRowCount);
        next = {
          ...next,
          groups: [
            ...next.groups,
            {
              id: `grp-${suffix}`,
              name: `Group ${next.groups.length + 1}`,
              subcolumns: Array.from({ length: Math.max(1, next.subcolumnCount) }, () =>
                Array.from({ length: grpLen }, () => null),
              ),
            },
          ],
        };
        break;
      }
      case 'nested':
        next = {
          ...next,
          groups: [
            ...next.groups,
            {
              id: `ng-${suffix}`,
              name: `Condition ${next.groups.length + 1}`,
              replicates: [
                { id: `rep-${suffix}-1`, name: 'Donor 1', batchId: 'Donor 1', values: Array(currentRowCount).fill(null) },
                { id: `rep-${suffix}-2`, name: 'Donor 2', batchId: 'Donor 2', values: Array(currentRowCount).fill(null) },
              ],
            },
          ],
        };
        break;
      case 'contingency':
        next = {
          ...next,
          columns: [
            ...next.columns,
            { id: `c-${suffix}`, name: `Outcome ${next.columns.length + 1}`, counts: Array(currentRowCount).fill(null) },
          ],
        };
        break;
      case 'survival':
        next = {
          ...next,
          arms: [
            ...next.arms,
            {
              id: `arm-${suffix}`,
              name: `Arm ${next.arms.length + 1}`,
              times: Array(currentRowCount).fill(null),
              status: Array(currentRowCount).fill(null),
            },
          ],
        };
        break;
      case 'multiple_variables':
        next = {
          ...next,
          columns: [
            ...next.columns,
            {
              id: `mv-${suffix}`,
              name: `Var ${next.columns.length + 1}`,
              kind: 'numeric',
              values: Array(currentRowCount).fill(null),
            },
          ],
        };
        break;
      case 'parts_of_whole':
        return next;
    }
  }
  return next;
}

export function setRawCellValue(
  table: DataTable,
  col: GridColumnDescriptor,
  rowIndex: number,
  rawStr: string,
): { table: DataTable; parseError: boolean } {
  const padNull = <T,>(arr: T[], idx: number, fill: T): T[] => {
    const next = [...arr];
    while (next.length <= idx) next.push(fill);
    return next;
  };

  if (col.isText) {
    switch (table.kind) {
      case 'grouped': {
        const nextLabels = padNull(table.rowLabels, rowIndex, '');
        nextLabels[rowIndex] = rawStr;
        return { table: { ...table, rowLabels: nextLabels }, parseError: false };
      }
      case 'contingency': {
        const nextLabels = padNull(table.rowLabels, rowIndex, '');
        nextLabels[rowIndex] = rawStr;
        return { table: { ...table, rowLabels: nextLabels }, parseError: false };
      }
      case 'parts_of_whole': {
        const slices = [...table.slices];
        while (slices.length <= rowIndex) {
          slices.push({ id: `sl-${slices.length + 1}`, label: `Slice ${slices.length + 1}`, value: null });
        }
        slices[rowIndex] = { ...slices[rowIndex], label: rawStr };
        return { table: { ...table, slices }, parseError: false };
      }
      case 'multiple_variables': {
        return {
          table: {
            ...table,
            columns: table.columns.map((c) => {
              if (c.id !== col.columnId) return c;
              const vals = padNull(c.values, rowIndex, null);
              vals[rowIndex] = rawStr === '' ? null : rawStr;
              return { ...c, values: vals };
            }),
          },
          parseError: false,
        };
      }
      default:
        return { table, parseError: false };
    }
  }

  const parsed = parseFormulaOrNumber(rawStr);
  const censoredAnn = !parsed.ok ? parseCensoredCellText(rawStr) : null;
  if (!parsed.ok && !censoredAnn) {
    return { table, parseError: true };
  }
  const numVal = parsed.ok ? parsed.value : null;
  const targetRef: CellRef = {
    columnId: col.columnId,
    subcolumnIndex: col.subcolumnIndex,
    rowIndex,
  };
  const nextCellAnnotations: CellAnnotation[] | undefined = censoredAnn
    ? upsertCellAnnotation(table.cellAnnotations, { cellRef: targetRef, ...censoredAnn })
    : removeCellAnnotation(table.cellAnnotations, targetRef);
  const withAnnotations = <T extends DataTable>(nextTbl: T): T => {
    if (nextCellAnnotations && nextCellAnnotations.length > 0) {
      return { ...nextTbl, cellAnnotations: nextCellAnnotations };
    }
    if ('cellAnnotations' in nextTbl && nextTbl.cellAnnotations !== undefined) {
      const copy = { ...nextTbl };
      delete copy.cellAnnotations;
      return copy;
    }
    return nextTbl;
  };

  switch (table.kind) {
    case 'xy':
      if (col.columnId === '__x__') {
        const nextX = padNull(table.xValues, rowIndex, null);
        nextX[rowIndex] = numVal;
        return { table: withAnnotations({ ...table, xValues: nextX }), parseError: false };
      }
      return {
        table: withAnnotations({
          ...table,
          series: table.series.map((s) => {
            if (s.id !== col.columnId) return s;
            const targetLen = Math.max(s.subcolumns.length, col.subcolumnIndex + 1);
            const subs = Array.from({ length: targetLen }, (_, i) => {
              const existing = s.subcolumns[i] ?? [];
              if (i !== col.subcolumnIndex) return existing;
              const next = padNull(existing, rowIndex, null);
              next[rowIndex] = numVal;
              return next;
            });
            return { ...s, subcolumns: subs };
          }),
        }),
        parseError: false,
      };

    case 'column':
      return {
        table: withAnnotations({
          ...table,
          columns: table.columns.map((c) => {
            if (c.id !== col.columnId) return c;
            const vals = padNull(c.values, rowIndex, null);
            vals[rowIndex] = numVal;
            return { ...c, values: vals };
          }),
        }),
        parseError: false,
      };

    case 'grouped':
      return {
        table: withAnnotations({
          ...table,
          groups: table.groups.map((g) => {
            if (g.id !== col.columnId) return g;
            const targetLen = Math.max(g.subcolumns.length, col.subcolumnIndex + 1);
            const subs = Array.from({ length: targetLen }, (_, i) => {
              const existing = g.subcolumns[i] ?? [];
              if (i !== col.subcolumnIndex) return existing;
              const next = padNull(existing, rowIndex, null);
              next[rowIndex] = numVal;
              return next;
            });
            return { ...g, subcolumns: subs };
          }),
        }),
        parseError: false,
      };

    case 'nested':
      return {
        table: withAnnotations({
          ...table,
          groups: table.groups.map((g) => {
            if (g.id !== col.columnId) return g;
            const reps = g.replicates.map((r, i) => {
              if (i !== col.subcolumnIndex) return r;
              const vals = padNull(r.values, rowIndex, null);
              vals[rowIndex] = numVal;
              return { ...r, values: vals };
            });
            return { ...g, replicates: reps };
          }),
        }),
        parseError: false,
      };

    case 'contingency':
      return {
        table: withAnnotations({
          ...table,
          columns: table.columns.map((c) => {
            if (c.id !== col.columnId) return c;
            const counts = padNull(c.counts, rowIndex, null);
            counts[rowIndex] = numVal !== null ? Math.max(0, Math.round(numVal)) : null;
            return { ...c, counts };
          }),
        }),
        parseError: false,
      };

    case 'survival':
      return {
        table: withAnnotations({
          ...table,
          arms: table.arms.map((a) => {
            if (a.id !== col.columnId) return a;
            if (col.subcolumnIndex === 0) {
              const times = padNull(a.times, rowIndex, null);
              times[rowIndex] = numVal;
              return { ...a, times };
            }
            const status = padNull<SurvivalEventStatus>(a.status, rowIndex, null);
            status[rowIndex] = numVal === null ? null : numVal ? 1 : 0;
            return { ...a, status };
          }),
        }),
        parseError: false,
      };

    case 'parts_of_whole': {
      const slices = [...table.slices];
      while (slices.length <= rowIndex) {
        slices.push({ id: `sl-${slices.length + 1}`, label: `Slice ${slices.length + 1}`, value: null });
      }
      slices[rowIndex] = { ...slices[rowIndex], value: numVal };
      return { table: withAnnotations({ ...table, slices }), parseError: false };
    }

    case 'multiple_variables':
      return {
        table: withAnnotations({
          ...table,
          columns: table.columns.map((c) => {
            if (c.id !== col.columnId) return c;
            const vals = padNull(c.values, rowIndex, null);
            vals[rowIndex] = numVal;
            return { ...c, values: vals };
          }),
        }),
        parseError: false,
      };
  }
}

/**
 * Removes the last replicate subcolumn from each series/group/nested group (down to 1)
 * and cleans up any exclusions whose `(columnId, subcolumnIndex)` or removed nested replicate ID
 * is now out of bounds — including on unbalanced tables where groups have different replicate counts.
 */
export function removeLastSubcolumnReplicateFromTable(t: DataTable): DataTable {
  if (t.kind === 'xy' && t.subcolumnFormat === 'replicates') {
    const curMax = Math.max(1, ...t.series.map((ser) => ser.subcolumns.length));
    if (curMax <= 1) return t;
    const nextSeries = t.series.map((ser) => {
      if (ser.subcolumns.length <= 1) return ser;
      const subs = ser.subcolumns.slice(0, -1);
      return {
        ...ser,
        subcolumns: subs,
        subcolumnLabels: ser.subcolumnLabels?.slice(0, subs.length),
      };
    });
    const newLenBySeries = new Map(nextSeries.map((ser) => [ser.id, ser.subcolumns.length]));
    const nextAnns = t.cellAnnotations?.filter((ann) => {
      if (ann.cellRef.columnId === '__x__') return true;
      const maxSub = newLenBySeries.get(ann.cellRef.columnId);
      return maxSub !== undefined && ann.cellRef.subcolumnIndex < maxSub;
    });
    return {
      ...t,
      subcolumnCount: Math.max(1, ...nextSeries.map((ser) => ser.subcolumns.length)),
      series: nextSeries,
      exclusions: t.exclusions.filter((ex) => {
        if (ex.cellRef.columnId === '__x__') return true;
        const maxSub = newLenBySeries.get(ex.cellRef.columnId);
        return maxSub !== undefined && ex.cellRef.subcolumnIndex < maxSub;
      }),
      ...(nextAnns && nextAnns.length > 0 ? { cellAnnotations: nextAnns } : { cellAnnotations: undefined }),
    };
  }
  if (t.kind === 'grouped' && t.subcolumnFormat === 'replicates') {
    const curMax = Math.max(1, ...t.groups.map((g) => g.subcolumns.length));
    if (curMax <= 1) return t;
    const nextGroups = t.groups.map((g) => {
      if (g.subcolumns.length <= 1) return g;
      const subs = g.subcolumns.slice(0, -1);
      return {
        ...g,
        subcolumns: subs,
        subcolumnLabels: g.subcolumnLabels?.slice(0, subs.length),
      };
    });
    const newLenByGroup = new Map(nextGroups.map((g) => [g.id, g.subcolumns.length]));
    const nextAnns = t.cellAnnotations?.filter((ann) => {
      const maxSub = newLenByGroup.get(ann.cellRef.columnId);
      return maxSub !== undefined && ann.cellRef.subcolumnIndex < maxSub;
    });
    return {
      ...t,
      subcolumnCount: Math.max(1, ...nextGroups.map((g) => g.subcolumns.length)),
      groups: nextGroups,
      exclusions: t.exclusions.filter((ex) => {
        const maxSub = newLenByGroup.get(ex.cellRef.columnId);
        return maxSub !== undefined && ex.cellRef.subcolumnIndex < maxSub;
      }),
      ...(nextAnns && nextAnns.length > 0 ? { cellAnnotations: nextAnns } : { cellAnnotations: undefined }),
    };
  }
  if (t.kind === 'nested') {
    const curMax = Math.max(1, ...t.groups.map((g) => g.replicates.length));
    if (curMax <= 1) return t;
    const nextGroups = t.groups.map((g) =>
      g.replicates.length > 1 ? { ...g, replicates: g.replicates.slice(0, -1) } : g,
    );
    const newLenByGroup = new Map(nextGroups.map((g) => [g.id, g.replicates.length]));
    const validRepIds = new Set(nextGroups.flatMap((g) => g.replicates.map((r) => r.id)));
    const nextAnns = t.cellAnnotations?.filter((ann) => {
      const maxSub = newLenByGroup.get(ann.cellRef.columnId);
      if (maxSub !== undefined) return ann.cellRef.subcolumnIndex < maxSub;
      return validRepIds.has(ann.cellRef.columnId);
    });
    return {
      ...t,
      groups: nextGroups,
      exclusions: t.exclusions.filter((ex) => {
        const maxSub = newLenByGroup.get(ex.cellRef.columnId);
        if (maxSub !== undefined) return ex.cellRef.subcolumnIndex < maxSub;
        return validRepIds.has(ex.cellRef.columnId);
      }),
      ...(nextAnns && nextAnns.length > 0 ? { cellAnnotations: nextAnns } : { cellAnnotations: undefined }),
    };
  }
  return t;
}

function clampPopoverPosition(x: number, y: number, width: number, height: number): { left: number; top: number } {
  if (typeof window === 'undefined') return { left: x, top: y };
  const margin = 12;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  const maxTop = Math.max(margin, window.innerHeight - height - margin);
  return {
    left: Math.max(margin, Math.min(x, maxLeft)),
    top: Math.max(margin, Math.min(y, maxTop)),
  };
}

export function DataGrid({
  table,
  readOnly = false,
  compactSplit = false,
}: {
  table: DataTable;
  readOnly?: boolean;
  compactSplit?: boolean;
}) {
  const s = useStudio();
  const rowHeight = s.isOsiMobile ? 44 : ROW_HEIGHT;
  const { groups, columns, rowCount } = useMemo(() => buildGridColumns(table), [table]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const excludeInputRef = useRef<HTMLInputElement | null>(null);
  const formulaInputRef = useRef<HTMLInputElement | null>(null);
  const editHandledRef = useRef(false);
  const headerEditHandledRef = useRef(false);
  const isDraggingRangeRef = useRef(false);
  const cellLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cellLongPressOriginRef = useRef<{ x: number; y: number } | null>(null);

  const clearCellLongPress = useCallback(() => {
    if (cellLongPressTimerRef.current !== null) {
      clearTimeout(cellLongPressTimerRef.current);
      cellLongPressTimerRef.current = null;
    }
    cellLongPressOriginRef.current = null;
  }, []);

  useEffect(() => clearCellLongPress, [clearCellLongPress]);
  const isDraggingRowsRef = useRef(false);
  const rowDragAnchorRef = useRef<number | null>(null);
  const rowDraggedMultiRef = useRef(false);
  const colAnchorSpanRef = useRef<{ start: number; end: number } | null>(null);
  const skipScrollTargetRef = useRef<string | null>(null);
  const editFlashTimerRef = useRef<number | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportSize, setViewportSize] = useState({ width: 960, height: 540 });

  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [selectionAnchor, setSelectionAnchor] = useState<{ row: number; col: number } | null>(null);
  const [editing, setEditing] = useState<{ row: number; col: number; draft: string } | null>(null);
  const [editingHeader, setEditingHeader] = useState<{
    key: string;
    columnId: string;
    subcolumnIndex?: number;
    level: 'group' | 'sub';
    draft: string;
  } | null>(null);
  const [lastEditedCell, setLastEditedCell] = useState<string | null>(null);
  const [parseErrors, setParseErrors] = useState<Record<string, string>>({});
  const [formulaOpen, setFormulaOpen] = useState<boolean>(() => s.isOsiMobile);
  const [moreMenuPos, setMoreMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [subcolMenuPos, setSubcolMenuPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    setSelectionAnchor(null);
    setEditingHeader(null);
    setParseErrors({});
    colAnchorSpanRef.current = null;
    rowDragAnchorRef.current = null;
    isDraggingRowsRef.current = false;
    rowDraggedMultiRef.current = false;
  }, [table.id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMouseUp = () => {
      isDraggingRangeRef.current = false;
      isDraggingRowsRef.current = false;
    };
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mouseup', onMouseUp);
      if (editFlashTimerRef.current !== null) window.clearTimeout(editFlashTimerRef.current);
    };
  }, []);

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    row: number;
    col: number;
  } | null>(null);

  const [excludePopover, setExcludePopover] = useState<{
    cellRef: CellRef;
    reason: string;
    currentVal: string;
    coordLabel: string;
    x: number;
    y: number;
  } | null>(null);

  const safeRow = Math.min(selected.row, Math.max(0, rowCount - 1));
  const safeCol = Math.min(selected.col, Math.max(0, columns.length - 1));
  const selectionBounds = useMemo(() => {
    if (rowCount === 0 || columns.length === 0) {
      return {
        minRow: 0,
        maxRow: -1,
        minCol: 0,
        maxCol: -1,
        cellCount: 0,
      };
    }
    const aRow = selectionAnchor
      ? Math.min(selectionAnchor.row, rowCount - 1)
      : safeRow;
    const aCol = selectionAnchor
      ? Math.min(selectionAnchor.col, columns.length - 1)
      : safeCol;
    const minRow = Math.min(aRow, safeRow);
    const maxRow = Math.max(aRow, safeRow);
    const minCol = Math.min(aCol, safeCol);
    const maxCol = Math.max(aCol, safeCol);
    return {
      minRow,
      maxRow,
      minCol,
      maxCol,
      cellCount: (maxRow - minRow + 1) * (maxCol - minCol + 1),
    };
  }, [selectionAnchor, safeRow, safeCol, rowCount, columns.length]);

  const groupRanges = useMemo(() => {
    let cursor = 0;
    return groups.map((g) => {
      const span = Math.max(1, g.span);
      const startCol = cursor;
      const endCol = Math.min(Math.max(0, columns.length - 1), cursor + span - 1);
      cursor += span;
      return { startCol, endCol };
    });
  }, [groups, columns.length]);

  const allRowsSelected =
    rowCount > 0 &&
    selectionBounds.cellCount > 0 &&
    selectionBounds.minRow === 0 &&
    selectionBounds.maxRow === rowCount - 1 &&
    (rowCount > 1 || selectionAnchor !== null);
  const allColsSelected =
    columns.length > 0 &&
    selectionBounds.cellCount > 0 &&
    selectionBounds.minCol === 0 &&
    selectionBounds.maxCol === columns.length - 1 &&
    (columns.length > 1 || selectionAnchor !== null);
  const isAllSelected = allRowsSelected && allColsSelected;

  const activeColDesc = columns[safeCol];
  const activeRaw = activeColDesc ? getRawCellValue(table, activeColDesc, safeRow) : null;
  const activeCellRef: CellRef | null = activeColDesc?.excludable
    ? { columnId: activeColDesc.columnId, subcolumnIndex: activeColDesc.subcolumnIndex, rowIndex: safeRow }
    : null;
  const activeExclusion: CellExclusion | undefined = activeCellRef
    ? getActiveExclusion(table, activeCellRef)
    : undefined;

  const focusViewport = useCallback(() => {
    viewportRef.current?.focus({ preventScroll: true });
  }, []);

  const selectAllCells = useCallback(() => {
    if (rowCount === 0 || columns.length === 0) return;
    colAnchorSpanRef.current = null;
    setContextMenu(null);
    setMoreMenuPos(null);
    setSubcolMenuPos(null);
    const targetRow = rowCount - 1;
    const targetCol = columns.length - 1;
    skipScrollTargetRef.current = `${targetRow}:${targetCol}`;
    setSelectionAnchor({ row: 0, col: 0 });
    setSelected({ row: targetRow, col: targetCol });
    focusViewport();
  }, [rowCount, columns.length, focusViewport]);

  const selectColumnRange = useCallback(
    (startCol: number, endCol: number, shiftKey: boolean) => {
      if (rowCount === 0 || columns.length === 0) return;
      const lastRow = rowCount - 1;
      const lastCol = columns.length - 1;
      const clampedStart = Math.max(0, Math.min(lastCol, startCol));
      const clampedEnd = Math.max(clampedStart, Math.min(lastCol, endCol));
      setContextMenu(null);
      setMoreMenuPos(null);
      setSubcolMenuPos(null);
      if (shiftKey) {
        const rawSpan = colAnchorSpanRef.current;
        if (rawSpan) {
          const spanStart = Math.max(0, Math.min(lastCol, rawSpan.start));
          const spanEnd = Math.max(spanStart, Math.min(lastCol, rawSpan.end));
          const minC = Math.min(spanStart, clampedStart);
          const maxC = Math.max(spanEnd, clampedEnd);
          const targetCol = clampedEnd < spanStart ? minC : maxC;
          const anchorCol = clampedEnd < spanStart ? maxC : minC;
          skipScrollTargetRef.current = `${lastRow}:${targetCol}`;
          setSelectionAnchor({ row: 0, col: anchorCol });
          setSelected({ row: lastRow, col: targetCol });
        } else {
          const anchorCol = Math.max(0, Math.min(lastCol, selectionAnchor?.col ?? safeCol));
          if (clampedEnd < anchorCol) {
            skipScrollTargetRef.current = `${lastRow}:${clampedStart}`;
            setSelectionAnchor({ row: 0, col: anchorCol });
            setSelected({ row: lastRow, col: clampedStart });
          } else if (clampedStart > anchorCol) {
            skipScrollTargetRef.current = `${lastRow}:${clampedEnd}`;
            setSelectionAnchor({ row: 0, col: anchorCol });
            setSelected({ row: lastRow, col: clampedEnd });
          } else {
            skipScrollTargetRef.current = `${lastRow}:${clampedEnd}`;
            setSelectionAnchor({ row: 0, col: clampedStart });
            setSelected({ row: lastRow, col: clampedEnd });
          }
        }
      } else {
        colAnchorSpanRef.current = { start: clampedStart, end: clampedEnd };
        skipScrollTargetRef.current = `${lastRow}:${clampedEnd}`;
        setSelectionAnchor({ row: 0, col: clampedStart });
        setSelected({ row: lastRow, col: clampedEnd });
      }
      focusViewport();
    },
    [rowCount, columns.length, selectionAnchor, safeCol, focusViewport],
  );

  const selectRowRange = useCallback(
    (rowIdx: number, shiftKey: boolean) => {
      if (rowCount === 0 || columns.length === 0) return;
      const lastRow = rowCount - 1;
      const lastCol = columns.length - 1;
      const clampedRow = Math.max(0, Math.min(lastRow, rowIdx));
      colAnchorSpanRef.current = null;
      setContextMenu(null);
      setMoreMenuPos(null);
      setSubcolMenuPos(null);
      if (shiftKey) {
        const anchorRow = Math.max(0, Math.min(lastRow, selectionAnchor?.row ?? safeRow));
        skipScrollTargetRef.current = `${clampedRow}:${lastCol}`;
        setSelectionAnchor({ row: anchorRow, col: 0 });
        setSelected({ row: clampedRow, col: lastCol });
      } else {
        skipScrollTargetRef.current = `${clampedRow}:${lastCol}`;
        setSelectionAnchor({ row: clampedRow, col: 0 });
        setSelected({ row: clampedRow, col: lastCol });
      }
      focusViewport();
    },
    [rowCount, columns.length, selectionAnchor, safeRow, focusViewport],
  );

  // Keep keyboard-selected cell smoothly scrolled into view
  useEffect(() => {
    const curKey = `${safeRow}:${safeCol}`;
    if (skipScrollTargetRef.current === curKey) {
      skipScrollTargetRef.current = null;
      return;
    }
    skipScrollTargetRef.current = null;
    const vp = viewportRef.current;
    if (!vp) return;
    const cellEl = vp.querySelector<HTMLElement>(`td[data-cell="${safeRow}:${safeCol}"]`);
    if (cellEl && typeof cellEl.scrollIntoView === 'function') {
      cellEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [safeRow, safeCol]);

  // Row virtualization with 8-row overscan per side
  const visibleRowStart = Math.max(0, Math.floor(scrollTop / rowHeight) - ROW_OVERSCAN);
  const visibleRowEnd = Math.min(
    rowCount,
    Math.ceil((scrollTop + viewportSize.height) / rowHeight) + ROW_OVERSCAN,
  );
  const topSpacerHeight = visibleRowStart * rowHeight;
  const bottomSpacerHeight = Math.max(0, (rowCount - visibleRowEnd) * rowHeight);

  // Column virtualization for wide matrices (> 24 cols)
  const shouldVirtCols = columns.length > 24;
  const approxColStart = shouldVirtCols
    ? Math.max(0, Math.floor(scrollLeft / DEFAULT_COL_WIDTH) - COL_OVERSCAN)
    : 0;
  const approxColEnd = shouldVirtCols
    ? Math.min(columns.length, Math.ceil((scrollLeft + viewportSize.width) / DEFAULT_COL_WIDTH) + COL_OVERSCAN)
    : columns.length;

  const commitCellEdit = useCallback(
    (row: number, colIdx: number, rawStr: string) => {
      if (readOnly) return;
      const col = columns[colIdx];
      if (!col) return;
      const key = `${row}:${colIdx}`;
      const res = setRawCellValue(table, col, row, rawStr);
      if (res.parseError) {
        setParseErrors((prev) => ({ ...prev, [key]: rawStr }));
        s.notify(`Invalid value "${rawStr}" — enter a number or =formula`);
        return;
      }
      setParseErrors((prev) => {
        if (!(key in prev)) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      setLastEditedCell(key);
      if (typeof window !== 'undefined') {
        if (editFlashTimerRef.current !== null) window.clearTimeout(editFlashTimerRef.current);
        editFlashTimerRef.current = window.setTimeout(() => {
          setLastEditedCell(null);
          editFlashTimerRef.current = null;
        }, 480);
      }
      s.updateTable(table.id, () => res.table, `Edited R${row + 1} · ${col.groupTitle}`);
    },
    [readOnly, columns, table, s],
  );

  const beginEdit = useCallback(
    (row: number, col: number, draft: string) => {
      if (readOnly) return;
      editHandledRef.current = false;
      setEditing({ row, col, draft });
    },
    [readOnly],
  );

  const advanceTab = useCallback(
    (row: number, col: number, reverse: boolean) => {
      if (columns.length === 0 || rowCount === 0) return;
      if (reverse) {
        if (col > 0) {
          setSelected({ row, col: col - 1 });
        } else if (row > 0) {
          setSelected({ row: row - 1, col: columns.length - 1 });
        }
      } else {
        if (col < columns.length - 1) {
          setSelected({ row, col: col + 1 });
        } else if (row < rowCount - 1) {
          setSelected({ row: row + 1, col: 0 });
        }
      }
    },
    [columns.length, rowCount],
  );

  const applyExclusion = useCallback(
    (cellRef: CellRef, reason: string) => {
      const cleaned = reason.trim() || 'Excluded manually';
      s.toggleCellExclusion(table.id, cellRef, cleaned);
      setExcludePopover(null);
      window.requestAnimationFrame(() => focusViewport());
    },
    [s, table.id, focusViewport],
  );

  const openExcludePopoverFor = useCallback(
    (row: number, colIdx: number, anchorX: number, anchorY: number) => {
      const col = columns[colIdx];
      if (!col || !col.excludable || readOnly) return;
      const ref: CellRef = {
        columnId: col.columnId,
        subcolumnIndex: col.subcolumnIndex,
        rowIndex: row,
      };
      const rawVal = getRawCellValue(table, col, row);
      setSelected({ row, col: colIdx });
      setContextMenu(null);
      setMoreMenuPos(null);
      setSubcolMenuPos(null);
      setExcludePopover({
        cellRef: ref,
        reason: '',
        currentVal: rawVal === null || rawVal === '' ? 'empty' : String(rawVal),
        coordLabel: `R${row + 1} · ${col.subTitle}`,
        x: anchorX,
        y: anchorY,
      });
    },
    [columns, readOnly, table],
  );

  const clearSelectedRange = useCallback(() => {
    if (readOnly || columns.length === 0 || rowCount === 0) return;
    if (selectionBounds.cellCount <= 1) {
      commitCellEdit(safeRow, safeCol, '');
      return;
    }
    let nextTable = table;
    const clearedKeys: string[] = [];
    for (let r = selectionBounds.minRow; r <= selectionBounds.maxRow; r++) {
      for (let c = selectionBounds.minCol; c <= selectionBounds.maxCol; c++) {
        const col = columns[c];
        if (!col) continue;
        const res = setRawCellValue(nextTable, col, r, '');
        if (!res.parseError) {
          nextTable = res.table;
          clearedKeys.push(`${r}:${c}`);
        }
      }
    }
    if (clearedKeys.length > 0) {
      setParseErrors((prev) => {
        let changed = false;
        const copy = { ...prev };
        for (const k of clearedKeys) {
          if (k in copy) {
            delete copy[k];
            changed = true;
          }
        }
        return changed ? copy : prev;
      });
    }
    s.updateTable(
      table.id,
      () => nextTable,
      `Cleared ${selectionBounds.cellCount} selected cells`,
    );
    s.notify(`Cleared ${selectionBounds.cellCount} cells`);
  }, [readOnly, columns, rowCount, selectionBounds, safeRow, safeCol, commitCellEdit, table, s]);

  const copySelectedRange = useCallback(() => {
    if (columns.length === 0 || rowCount === 0) return;
    const lines: string[] = [];
    for (let r = selectionBounds.minRow; r <= selectionBounds.maxRow; r++) {
      const vals: string[] = [];
      for (let c = selectionBounds.minCol; c <= selectionBounds.maxCol; c++) {
        const col = columns[c];
        const raw = col ? getRawCellValue(table, col, r) : null;
        vals.push(raw === null || raw === '' ? '' : String(raw));
      }
      lines.push(vals.join('\t'));
    }
    void copyToClipboard(lines.join('\n'));
    s.notify(
      selectionBounds.cellCount > 1
        ? `Copied ${selectionBounds.maxRow - selectionBounds.minRow + 1}×${selectionBounds.maxCol - selectionBounds.minCol + 1} block`
        : 'Copied cell value',
    );
  }, [columns, rowCount, selectionBounds, table, s]);

  // Prism-style 1-keystroke Cmd/Ctrl+E non-destructive exclude/restore for single or range selection
  const instantToggleExclusionForSelection = useCallback(() => {
    if (readOnly || columns.length === 0 || rowCount === 0) return;
    const refs: CellRef[] = [];
    for (let r = selectionBounds.minRow; r <= selectionBounds.maxRow; r++) {
      for (let c = selectionBounds.minCol; c <= selectionBounds.maxCol; c++) {
        const col = columns[c];
        if (!col || !col.excludable) continue;
        refs.push({ columnId: col.columnId, subcolumnIndex: col.subcolumnIndex, rowIndex: r });
      }
    }
    if (refs.length === 0) return;

    if (refs.length === 1) {
      const ref = refs[0];
      const existing = getActiveExclusion(table, ref);
      s.toggleCellExclusion(
        table.id,
        ref,
        existing ? existing.reason : 'Excluded manually (⌘E)',
      );
      s.notify(
        existing
          ? `Restored R${ref.rowIndex + 1} (⌘E)`
          : `Excluded R${ref.rowIndex + 1} non-destructively (⌘E to restore)`,
      );
      return;
    }

    const anyNotExcluded = refs.some((ref) => !getActiveExclusion(table, ref));
    const now = new Date().toISOString();
    s.updateTable(
      table.id,
      (t) => {
        const nextExclusions = [...t.exclusions];
        for (const ref of refs) {
          const idx = nextExclusions.findIndex(
            (ex) =>
              ex.cellRef.columnId === ref.columnId &&
              ex.cellRef.subcolumnIndex === ref.subcolumnIndex &&
              ex.cellRef.rowIndex === ref.rowIndex,
          );
          if (idx >= 0) {
            nextExclusions[idx] = {
              ...nextExclusions[idx],
              active: anyNotExcluded,
              timestamp: now,
            };
          } else if (anyNotExcluded) {
            nextExclusions.push({
              id: `ex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              cellRef: ref,
              active: true,
              source: 'manual',
              reason: 'Excluded manually (⌘E)',
              timestamp: now,
            });
          }
        }
        return { ...t, exclusions: nextExclusions };
      },
      anyNotExcluded
        ? `Excluded ${refs.length} selected cells (⌘E)`
        : `Restored ${refs.length} selected cells (⌘E)`,
    );
    s.notify(
      anyNotExcluded
        ? `Excluded ${refs.length} cells non-destructively (⌘E to restore)`
        : `Restored ${refs.length} cells`,
    );
  }, [readOnly, columns, rowCount, selectionBounds, table, s]);

  const commitHeaderRename = useCallback(() => {
    if (!editingHeader) return;
    const trimmed = editingHeader.draft.trim();
    if (trimmed) {
      s.renameTableColumn(
        table.id,
        {
          columnId: editingHeader.columnId,
          subcolumnIndex: editingHeader.subcolumnIndex,
          level: editingHeader.level,
        },
        trimmed,
      );
    }
    setEditingHeader(null);
  }, [editingHeader, s, table.id]);

  // Excel / Google Sheets multi-cell RFC 4180 TSV/CSV paste support with auto-expanding columns
  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLDivElement>) => {
      if (readOnly || editing || editingHeader || excludePopover) return;
      const text = e.clipboardData?.getData('text/plain');
      if (!text) return;
      const matrix = parseClipboardMatrix(text);
      if (matrix.length === 0) return;

      if (matrix.length === 1 && matrix[0].length === 1) {
        e.preventDefault();
        commitCellEdit(selectionBounds.minRow, selectionBounds.minCol, matrix[0][0]);
        return;
      }

      e.preventDefault();
      const pasteStartRow = selectionBounds.minRow;
      const pasteStartCol = selectionBounds.minCol;
      let maxPasteCols = 0;
      for (let i = 0; i < matrix.length; i++) {
        if (matrix[i].length > maxPasteCols) maxPasteCols = matrix[i].length;
      }
      const neededTotalCols = pasteStartCol + maxPasteCols;
      let nextTable =
        neededTotalCols > columns.length
          ? expandTableForPasteCols(table, neededTotalCols, Math.max(rowCount, pasteStartRow + matrix.length))
          : table;
      const targetColumns = buildGridColumns(nextTable).columns;

      let badCount = 0;
      const clearedErrorKeys: string[] = [];
      const addedErrorEntries: Array<[string, string]> = [];
      for (let rOff = 0; rOff < matrix.length; rOff++) {
        for (let cOff = 0; cOff < matrix[rOff].length; cOff++) {
          const targetColIdx = pasteStartCol + cOff;
          const targetRowIdx = pasteStartRow + rOff;
          const targetCol = targetColumns[targetColIdx];
          if (!targetCol) continue;
          const cellKey = `${targetRowIdx}:${targetColIdx}`;
          const res = setRawCellValue(nextTable, targetCol, targetRowIdx, matrix[rOff][cOff]);
          if (res.parseError) {
            badCount++;
            addedErrorEntries.push([cellKey, matrix[rOff][cOff]]);
          } else {
            nextTable = res.table;
            clearedErrorKeys.push(cellKey);
          }
        }
      }
      if (clearedErrorKeys.length > 0 || addedErrorEntries.length > 0) {
        setParseErrors((prev) => {
          const copy = { ...prev };
          let changed = false;
          for (const k of clearedErrorKeys) {
            if (k in copy) {
              delete copy[k];
              changed = true;
            }
          }
          for (const [k, rawVal] of addedErrorEntries) {
            if (copy[k] !== rawVal) {
              copy[k] = rawVal;
              changed = true;
            }
          }
          return changed ? copy : prev;
        });
      }
      const addedCols = Math.max(0, targetColumns.length - columns.length);
      s.updateTable(
        table.id,
        () => nextTable,
        `Pasted ${matrix.length}×${maxPasteCols} block from clipboard${addedCols > 0 ? ` (+${addedCols} col)` : ''}`,
      );
      s.notify(
        badCount > 0
          ? `Pasted block (${badCount} cell(s) could not be parsed)`
          : addedCols > 0
            ? `Pasted ${matrix.length}×${maxPasteCols} block (auto-added ${addedCols} column${addedCols === 1 ? '' : 's'})`
            : `Pasted ${matrix.length} row(s) from clipboard`,
      );
    },
    [readOnly, editing, editingHeader, excludePopover, safeRow, safeCol, table, columns.length, rowCount, commitCellEdit, s],
  );

  const handleGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing || editingHeader || excludePopover) return;

    const mod = e.metaKey || e.ctrlKey;

    // Prism-style Cmd/Ctrl+E -> instant non-destructive exclude/restore
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      e.stopPropagation();
      instantToggleExclusionForSelection();
      return;
    }

    // Cmd/Ctrl+A -> select entire grid
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
      if (rowCount > 0 && columns.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        colAnchorSpanRef.current = null;
        skipScrollTargetRef.current = `${rowCount - 1}:${columns.length - 1}`;
        setSelectionAnchor({ row: 0, col: 0 });
        setSelected({ row: rowCount - 1, col: columns.length - 1 });
      }
      return;
    }

    // Cmd/Ctrl+C -> copy rectangular selection as TSV
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      e.stopPropagation();
      copySelectedRange();
      return;
    }

    const moveSelection = (nextRow: number, nextCol: number, extend: boolean) => {
      if (extend) {
        setSelectionAnchor((prev) => prev ?? { row: safeRow, col: safeCol });
      } else {
        colAnchorSpanRef.current = null;
        setSelectionAnchor(null);
      }
      setSelected({ row: nextRow, col: nextCol });
    };

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveSelection(Math.min(rowCount - 1, safeRow + 1), safeCol, e.shiftKey);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(Math.max(0, safeRow - 1), safeCol, e.shiftKey);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      moveSelection(safeRow, Math.min(columns.length - 1, safeCol + 1), e.shiftKey);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      moveSelection(safeRow, Math.max(0, safeCol - 1), e.shiftKey);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      colAnchorSpanRef.current = null;
      setSelectionAnchor(null);
      advanceTab(safeRow, safeCol, e.shiftKey);
    } else if (e.key === 'Home') {
      e.preventDefault();
      moveSelection(safeRow, 0, e.shiftKey);
    } else if (e.key === 'End') {
      e.preventDefault();
      moveSelection(safeRow, Math.max(0, columns.length - 1), e.shiftKey);
    } else if (e.key === 'Enter' || e.key === 'F2') {
      if (!readOnly) {
        e.preventDefault();
        const editRow = selectionBounds.cellCount > 1 ? selectionBounds.minRow : safeRow;
        const editCol = selectionBounds.cellCount > 1 ? selectionBounds.minCol : safeCol;
        const targetCol = columns[editCol];
        const targetRaw = targetCol ? getRawCellValue(table, targetCol, editRow) : activeRaw;
        colAnchorSpanRef.current = null;
        setSelectionAnchor(null);
        setSelected({ row: editRow, col: editCol });
        beginEdit(editRow, editCol, targetRaw === null ? '' : String(targetRaw));
      }
    } else if ((e.key === 'Backspace' || e.key === 'Delete') && !readOnly) {
      e.preventDefault();
      clearSelectedRange();
    } else if (e.key === 'Escape') {
      colAnchorSpanRef.current = null;
      setSelectionAnchor(null);
      setContextMenu(null);
      setMoreMenuPos(null);
      setSubcolMenuPos(null);
    } else if (
      !readOnly &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key.length === 1
    ) {
      // Direct type-to-edit on focused cell (starts at top-left when a range/column/row is selected)
      e.preventDefault();
      e.stopPropagation();
      const editRow = selectionBounds.cellCount > 1 ? selectionBounds.minRow : safeRow;
      const editCol = selectionBounds.cellCount > 1 ? selectionBounds.minCol : safeCol;
      colAnchorSpanRef.current = null;
      setSelectionAnchor(null);
      setSelected({ row: editRow, col: editCol });
      if (e.key === '=') {
        setFormulaOpen(true);
      }
      beginEdit(editRow, editCol, e.key);
    }
  };

  const addRow = () => {
    if (readOnly) return;
    s.updateTable(
      table.id,
      (t) => {
        switch (t.kind) {
          case 'xy':
            return {
              ...t,
              xValues: [...t.xValues, null],
              series: t.series.map((ser) => ({
                ...ser,
                subcolumns: ser.subcolumns.map((sc) => [...sc, null]),
              })),
            };
          case 'column':
            return { ...t, columns: t.columns.map((c) => ({ ...c, values: [...c.values, null] })) };
          case 'grouped':
            return {
              ...t,
              rowLabels: [...t.rowLabels, `Row ${t.rowLabels.length + 1}`],
              groups: t.groups.map((g) => ({
                ...g,
                subcolumns: g.subcolumns.map((sc) => [...sc, null]),
              })),
            };
          case 'nested':
            return {
              ...t,
              groups: t.groups.map((g) => ({
                ...g,
                replicates: g.replicates.map((r) => ({ ...r, values: [...r.values, null] })),
              })),
            };
          case 'contingency':
            return {
              ...t,
              rowLabels: [...t.rowLabels, `Row ${t.rowLabels.length + 1}`],
              columns: t.columns.map((c) => ({ ...c, counts: [...c.counts, 0] })),
            };
          case 'survival':
            return {
              ...t,
              arms: t.arms.map((a) => ({
                ...a,
                times: [...a.times, null],
                status: [...a.status, null],
              })),
            };
          case 'parts_of_whole':
            return {
              ...t,
              slices: [
                ...t.slices,
                { id: `sl-${Date.now().toString(36)}`, label: `Slice ${t.slices.length + 1}`, value: 0 },
              ],
            };
          case 'multiple_variables':
            return {
              ...t,
              columns: t.columns.map((c) => ({ ...c, values: [...c.values, null] })),
            };
        }
      },
      'Appended empty row',
    );
  };

  const addGroupOrColumn = () => {
    if (readOnly) return;
    const suffix = Date.now().toString(36).slice(-3);
    s.updateTable(
      table.id,
      (t) => {
        switch (t.kind) {
          case 'xy':
            return {
              ...t,
              series: [
                ...t.series,
                {
                  id: `series-${suffix}`,
                  name: `Series ${t.series.length + 1}`,
                  subcolumns: Array.from({ length: t.subcolumnCount }, () =>
                    Array.from({ length: t.xValues.length }, () => null),
                  ),
                },
              ],
            };
          case 'column':
            return {
              ...t,
              columns: [
                ...t.columns,
                {
                  id: `col-${suffix}`,
                  name: `Group ${t.columns.length + 1}`,
                  values: Array.from({ length: rowCount }, () => null),
                },
              ],
            };
          case 'grouped':
            return {
              ...t,
              groups: [
                ...t.groups,
                {
                  id: `grp-${suffix}`,
                  name: `Group ${t.groups.length + 1}`,
                  subcolumns: Array.from({ length: t.subcolumnCount }, () =>
                    Array.from({ length: t.rowLabels.length }, () => null),
                  ),
                },
              ],
            };
          case 'nested':
            return {
              ...t,
              groups: [
                ...t.groups,
                {
                  id: `ng-${suffix}`,
                  name: `Condition ${t.groups.length + 1}`,
                  replicates: [
                    { id: `rep-${suffix}-1`, name: 'Donor 1', batchId: 'Donor 1', values: Array(rowCount).fill(null) },
                    { id: `rep-${suffix}-2`, name: 'Donor 2', batchId: 'Donor 2', values: Array(rowCount).fill(null) },
                  ],
                },
              ],
            };
          case 'contingency':
            return {
              ...t,
              columns: [
                ...t.columns,
                { id: `c-${suffix}`, name: `Outcome ${t.columns.length + 1}`, counts: Array(rowCount).fill(0) },
              ],
            };
          case 'survival':
            return {
              ...t,
              arms: [
                ...t.arms,
                {
                  id: `arm-${suffix}`,
                  name: `Arm ${t.arms.length + 1}`,
                  times: Array(rowCount).fill(null),
                  status: Array(rowCount).fill(null),
                },
              ],
            };
          case 'multiple_variables':
            return {
              ...t,
              columns: [
                ...t.columns,
                {
                  id: `mv-${suffix}`,
                  name: `Var ${t.columns.length + 1}`,
                  kind: 'numeric',
                  values: Array(rowCount).fill(null),
                },
              ],
            };
          default:
            return t;
        }
      },
      'Added column/group',
    );
  };

  const supportsSubcolumnFormat = table.kind === 'xy' || table.kind === 'grouped';
  const supportsReplicateSubcols =
    (table.kind === 'xy' && table.subcolumnFormat === 'replicates') ||
    (table.kind === 'grouped' && table.subcolumnFormat === 'replicates') ||
    table.kind === 'nested';

  const currentReplicateCount = useMemo(() => {
    if (table.kind === 'xy') return Math.max(1, table.series[0]?.subcolumns.length ?? table.subcolumnCount);
    if (table.kind === 'grouped') return Math.max(1, table.groups[0]?.subcolumns.length ?? table.subcolumnCount);
    if (table.kind === 'nested') return Math.max(1, ...table.groups.map((g) => g.replicates.length));
    return 1;
  }, [table]);

  const addSubcolumnReplicate = () => {
    if (readOnly || !supportsReplicateSubcols) return;
    s.updateTable(
      table.id,
      (t) => {
        if (t.kind === 'xy' && t.subcolumnFormat === 'replicates') {
          const nextCount = Math.max(1, ...t.series.map((ser) => ser.subcolumns.length)) + 1;
          return {
            ...t,
            subcolumnCount: nextCount,
            series: t.series.map((ser) => {
              const subs = [...ser.subcolumns, Array.from({ length: Math.max(t.xValues.length, 1) }, () => null)];
              const labels = Array.from(
                { length: subs.length },
                (_, idx) => ser.subcolumnLabels?.[idx] ?? `Rep ${idx + 1}`,
              );
              return { ...ser, subcolumns: subs, subcolumnLabels: labels };
            }),
          };
        }
        if (t.kind === 'grouped' && t.subcolumnFormat === 'replicates') {
          const nextCount = Math.max(1, ...t.groups.map((g) => g.subcolumns.length)) + 1;
          return {
            ...t,
            subcolumnCount: nextCount,
            groups: t.groups.map((g) => {
              const subs = [...g.subcolumns, Array.from({ length: Math.max(t.rowLabels.length, 1) }, () => null)];
              const labels = Array.from(
                { length: subs.length },
                (_, idx) => g.subcolumnLabels?.[idx] ?? `Rep ${idx + 1}`,
              );
              return { ...g, subcolumns: subs, subcolumnLabels: labels };
            }),
          };
        }
        if (t.kind === 'nested') {
          const suffix = Date.now().toString(36).slice(-3);
          return {
            ...t,
            groups: t.groups.map((g) => {
              const nextIdx = g.replicates.length + 1;
              const label = `${t.bioReplicateLabel || 'Donor'} ${nextIdx}`;
              return {
                ...g,
                replicates: [
                  ...g.replicates,
                  {
                    id: `rep-${g.id}-${suffix}-${nextIdx}`,
                    name: label,
                    batchId: label,
                    values: Array.from({ length: rowCount }, () => null),
                  },
                ],
              };
            }),
          };
        }
        return t;
      },
      'Added replicate subcolumn',
    );
    setParseErrors({});
    s.notify(table.kind === 'nested' ? 'Added biological replicate / donor' : 'Added replicate subcolumn');
  };

  const removeSubcolumnReplicate = () => {
    if (readOnly || !supportsReplicateSubcols || currentReplicateCount <= 1) return;
    s.updateTable(
      table.id,
      (t) => removeLastSubcolumnReplicateFromTable(t),
      'Removed replicate subcolumn',
    );
    setParseErrors({});
    s.notify(table.kind === 'nested' ? 'Removed last donor subcolumn' : 'Removed last replicate subcolumn');
  };

  const deleteRow = (rowIdx: number) => {
    if (readOnly) return;
    if (rowCount <= 1) {
      s.notify('Table must keep at least 1 row');
      return;
    }
    const spliceAt = <T,>(arr: T[]): T[] =>
      rowIdx < arr.length ? [...arr.slice(0, rowIdx), ...arr.slice(rowIdx + 1)] : arr;
    const remapExclusions = (exclusions: CellExclusion[]): CellExclusion[] =>
      exclusions
        .filter((ex) => ex.cellRef.rowIndex !== rowIdx)
        .map((ex) =>
          ex.cellRef.rowIndex > rowIdx
            ? { ...ex, cellRef: { ...ex.cellRef, rowIndex: ex.cellRef.rowIndex - 1 } }
            : ex,
        );
    const remapAnnotations = (annotations: CellAnnotation[] | undefined): CellAnnotation[] | undefined => {
      if (!annotations || annotations.length === 0) return undefined;
      const next = annotations
        .filter((ann) => ann.cellRef.rowIndex !== rowIdx)
        .map((ann) =>
          ann.cellRef.rowIndex > rowIdx
            ? { ...ann, cellRef: { ...ann.cellRef, rowIndex: ann.cellRef.rowIndex - 1 } }
            : ann,
        );
      return next.length > 0 ? next : undefined;
    };

    s.updateTable(
      table.id,
      (t) => {
        const nextEx = remapExclusions(t.exclusions);
        const nextAnns = remapAnnotations(t.cellAnnotations);
        const annPatch = nextAnns ? { cellAnnotations: nextAnns } : { cellAnnotations: undefined };
        switch (t.kind) {
          case 'xy':
            return {
              ...t,
              xValues: spliceAt(t.xValues),
              series: t.series.map((ser) => ({
                ...ser,
                subcolumns: ser.subcolumns.map(spliceAt),
              })),
              exclusions: nextEx,
              ...annPatch,
            };
          case 'column':
            return {
              ...t,
              columns: t.columns.map((c) => ({ ...c, values: spliceAt(c.values) })),
              exclusions: nextEx,
              ...annPatch,
            };
          case 'grouped':
            return {
              ...t,
              rowLabels: spliceAt(t.rowLabels),
              groups: t.groups.map((g) => ({
                ...g,
                subcolumns: g.subcolumns.map(spliceAt),
              })),
              exclusions: nextEx,
              ...annPatch,
            };
          case 'nested':
            return {
              ...t,
              groups: t.groups.map((g) => ({
                ...g,
                replicates: g.replicates.map((r) => ({ ...r, values: spliceAt(r.values) })),
              })),
              exclusions: nextEx,
              ...annPatch,
            };
          case 'contingency':
            return {
              ...t,
              rowLabels: spliceAt(t.rowLabels),
              columns: t.columns.map((c) => ({ ...c, counts: spliceAt(c.counts) })),
              exclusions: nextEx,
              ...annPatch,
            };
          case 'survival':
            return {
              ...t,
              arms: t.arms.map((a) => ({
                ...a,
                times: spliceAt(a.times),
                status: spliceAt(a.status),
              })),
              exclusions: nextEx,
              ...annPatch,
            };
          case 'parts_of_whole':
            return {
              ...t,
              slices: spliceAt(t.slices),
              exclusions: nextEx,
              ...annPatch,
            };
          case 'multiple_variables':
            return {
              ...t,
              columns: t.columns.map((c) => ({ ...c, values: spliceAt(c.values) })),
              exclusions: nextEx,
              ...annPatch,
            };
        }
      },
      `Deleted row R${rowIdx + 1}`,
    );
    setParseErrors((prev) => {
      const entries = Object.entries(prev);
      if (entries.length === 0) return prev;
      const next: Record<string, string> = {};
      for (const [key, val] of entries) {
        const [rStr, cStr] = key.split(':');
        const r = Number(rStr);
        if (!Number.isInteger(r) || r === rowIdx) continue;
        const nextR = r > rowIdx ? r - 1 : r;
        next[`${nextR}:${cStr}`] = val;
      }
      return next;
    });
    setSelected((prev) => ({ row: Math.max(0, Math.min(prev.row, rowCount - 2)), col: prev.col }));
    colAnchorSpanRef.current = null;
    setSelectionAnchor(null);
    s.notify(`Deleted row R${rowIdx + 1}`);
  };

  const canDeleteColumnId = (columnId: string): boolean => {
    if (
      columnId === '__x__' ||
      columnId === '__row_label__' ||
      columnId === '__slice_label__' ||
      columnId === 'values'
    ) {
      return false;
    }
    switch (table.kind) {
      case 'xy':
        return table.series.length > 1;
      case 'column':
        return table.columns.length > 1;
      case 'grouped':
        return table.groups.length > 1;
      case 'nested':
        return table.groups.length > 1;
      case 'contingency':
        return table.columns.length > 1;
      case 'survival':
        return table.arms.length > 1;
      case 'multiple_variables':
        return table.columns.length > 1;
      case 'parts_of_whole':
        return false;
    }
  };

  const deleteGroupOrColumn = (columnId: string, label?: string) => {
    if (readOnly || !canDeleteColumnId(columnId)) {
      s.notify('Table must keep at least 1 data column/group');
      return;
    }
    s.updateTable(
      table.id,
      (t) => {
        const nextEx = t.exclusions.filter((ex) => ex.cellRef.columnId !== columnId);
        const filteredAnns = t.cellAnnotations?.filter((ann) => ann.cellRef.columnId !== columnId);
        const annPatch =
          filteredAnns && filteredAnns.length > 0
            ? { cellAnnotations: filteredAnns }
            : { cellAnnotations: undefined };
        switch (t.kind) {
          case 'xy':
            return { ...t, series: t.series.filter((ser) => ser.id !== columnId), exclusions: nextEx, ...annPatch };
          case 'column':
            return { ...t, columns: t.columns.filter((c) => c.id !== columnId), exclusions: nextEx, ...annPatch };
          case 'grouped':
            return { ...t, groups: t.groups.filter((g) => g.id !== columnId), exclusions: nextEx, ...annPatch };
          case 'nested':
            return { ...t, groups: t.groups.filter((g) => g.id !== columnId), exclusions: nextEx, ...annPatch };
          case 'contingency':
            return { ...t, columns: t.columns.filter((c) => c.id !== columnId), exclusions: nextEx, ...annPatch };
          case 'survival':
            return { ...t, arms: t.arms.filter((a) => a.id !== columnId), exclusions: nextEx, ...annPatch };
          case 'multiple_variables':
            return { ...t, columns: t.columns.filter((c) => c.id !== columnId), exclusions: nextEx, ...annPatch };
          case 'parts_of_whole':
            return t;
        }
      },
      `Deleted column/group "${label ?? columnId}"`,
    );
    setParseErrors({});
    colAnchorSpanRef.current = null;
    setSelectionAnchor(null);
    s.notify(`Deleted "${label ?? columnId}" — ⌘Z to undo`);
  };

  const setSubcolumnFormat = useCallback(
    (nextFormat: Exclude<SubcolumnFormat, 'mean_ci_n'>) => {
      if (readOnly || (table.kind !== 'xy' && table.kind !== 'grouped')) return;
      const nextLabel = formatSubcolumnFormatPill(nextFormat);
      const summaryLabels = defaultSummarySubcolumnLabels(nextFormat);
      s.updateTable(
        table.id,
        (t) => {
          if (t.kind === 'xy') {
            const targetRows = Math.max(t.xValues.length, 1);
            const nextSeries = t.series.map((ser) => {
              const subs = ser.subcolumns.map((sc) => [...sc]);
              if (nextFormat !== 'replicates') {
                while (subs.length < 3) {
                  subs.push(Array.from({ length: targetRows }, () => null));
                }
              }
              return {
                ...ser,
                subcolumns: subs,
                subcolumnLabels:
                  summaryLabels ??
                  Array.from({ length: Math.max(1, subs.length) }, (_, idx) => `Rep ${idx + 1}`),
              };
            });
            return {
              ...t,
              subcolumnFormat: nextFormat,
              subcolumnCount:
                nextFormat === 'replicates'
                  ? Math.max(1, nextSeries[0]?.subcolumns.length ?? t.subcolumnCount)
                  : 3,
              series: nextSeries,
            };
          }
          if (t.kind === 'grouped') {
            const targetRows = Math.max(t.rowLabels.length, 1);
            const nextGroups = t.groups.map((grp) => {
              const subs = grp.subcolumns.map((sc) => [...sc]);
              if (nextFormat !== 'replicates') {
                while (subs.length < 3) {
                  subs.push(Array.from({ length: targetRows }, () => null));
                }
              }
              return {
                ...grp,
                subcolumns: subs,
                subcolumnLabels:
                  summaryLabels ??
                  Array.from({ length: Math.max(1, subs.length) }, (_, idx) => `Rep ${idx + 1}`),
              };
            });
            return {
              ...t,
              subcolumnFormat: nextFormat,
              subcolumnCount:
                nextFormat === 'replicates'
                  ? Math.max(1, nextGroups[0]?.subcolumns.length ?? t.subcolumnCount)
                  : 3,
              groups: nextGroups,
            };
          }
          return t;
        },
        `Switched Y subcolumn format to ${nextLabel}`,
      );
      setSubcolMenuPos(null);
      setMoreMenuPos(null);
      setParseErrors({});
      s.notify(`Subcolumn format set to ${nextLabel}`);
    },
    [readOnly, s, table.id, table.kind],
  );

  const activeExclusionsCount = countActiveExclusions(table);
  const clampedCtxPos = contextMenu
    ? clampPopoverPosition(contextMenu.x, contextMenu.y, 224, 150)
    : null;
  const clampedExcludePos = excludePopover
    ? clampPopoverPosition(excludePopover.x, excludePopover.y, 312, 198)
    : null;

  return (
    <div
      className="sc-grid-wrap"
      data-testid="data-grid"
      onClick={() => {
        setContextMenu(null);
        setMoreMenuPos(null);
        setSubcolMenuPos(null);
      }}
      onPaste={handlePaste}
    >
      {/* Clean, Airy 1-Row Action Bar (streamlined in Split View so badges/actions never collide) */}
      <div className={`sc-grid-actions ${compactSplit ? 'compact-split' : ''}`}>
        <div
          className="sc-row"
          style={{ gap: compactSplit ? 6 : 8, minWidth: 0, flex: '1 1 auto', overflow: 'hidden' }}
        >
          <span className="sc-badge sc-badge-pill sc-badge-accent">{formatTableKindPill(table.kind)}</span>
          <strong
            title={table.name}
            style={{
              color: 'var(--ink)',
              fontSize: compactSplit ? 12.5 : 13,
              fontWeight: 600,
              minWidth: 0,
              flex: '1 1 auto',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {table.name}
          </strong>
          {activeExclusionsCount > 0 && (
            <button
              type="button"
              className="sc-badge sc-badge-pill sc-badge-warn"
              data-testid="grid-exclusion-count"
              title="Open provenance audit log"
              style={{ cursor: 'pointer', flexShrink: 0 }}
              onClick={() => s.setActiveModal('audit-log')}
            >
              <span>{compactSplit ? `${activeExclusionsCount} excl.` : `${activeExclusionsCount} excluded`}</span>
              <span style={SR_ONLY_STYLE}> (non-destructive)</span>
            </button>
          )}
        </div>

        <div className="sc-row" style={{ gap: compactSplit ? 4 : 6, flexShrink: 0 }}>
          {!compactSplit && !readOnly && supportsSubcolumnFormat && (
            <button
              type="button"
              className={`sc-btn sc-btn-subtle sc-btn-sm ${subcolMenuPos ? 'sc-btn-active' : ''}`}
              data-testid="grid-subcol-format"
              aria-haspopup="menu"
              aria-expanded={Boolean(subcolMenuPos)}
              style={{ padding: '0 7px', gap: 4 }}
              title="Switch Y subcolumn entry between raw replicates or pre-summarized Mean/SD/N"
              onClick={(e) => {
                e.stopPropagation();
                setContextMenu(null);
                setMoreMenuPos(null);
                if (subcolMenuPos) {
                  setSubcolMenuPos(null);
                  return;
                }
                const rect = e.currentTarget.getBoundingClientRect();
                setSubcolMenuPos(clampPopoverPosition(rect.left, rect.bottom + 6, 236, 166));
              }}
            >
              <span>{formatSubcolumnFormatPill(table.subcolumnFormat)}</span>
              <Icon name="chevron-down" size={11} />
            </button>
          )}

          {!compactSplit && !readOnly && (
            <>
              <button
                type="button"
                className="sc-btn sc-btn-ghost sc-btn-sm"
                data-testid="grid-add-row"
                title="Append a new blank data row to this table"
                onClick={addRow}
              >
                <Icon name="plus" size={12} />
                <span>Row</span>
              </button>
              {table.kind !== 'parts_of_whole' && (
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  data-testid="grid-add-col"
                  title="Append a new series, group, or data column"
                  onClick={addGroupOrColumn}
                >
                  <Icon name="plus" size={12} />
                  <span>Col</span>
                </button>
              )}
              {supportsReplicateSubcols && (
                <>
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-sm"
                    data-testid="grid-add-rep"
                    title={
                      table.kind === 'nested'
                        ? 'Add a biological replicate / donor subcolumn'
                        : 'Add a replicate subcolumn'
                    }
                    onClick={addSubcolumnReplicate}
                  >
                    <span>+ Rep</span>
                  </button>
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-sm"
                    data-testid="grid-remove-rep"
                    disabled={currentReplicateCount <= 1}
                    title={
                      table.kind === 'nested'
                        ? 'Remove the last donor subcolumn'
                        : 'Remove the last replicate subcolumn'
                    }
                    onClick={removeSubcolumnReplicate}
                  >
                    <span>− Rep</span>
                  </button>
                </>
              )}
            </>
          )}

          {!compactSplit && (
            <button
              type="button"
              className={`sc-btn sc-btn-ghost sc-btn-sm ${formulaOpen ? 'sc-btn-active' : ''}`}
              data-testid="grid-fx-toggle"
              aria-label="Toggle formula bar"
              aria-pressed={formulaOpen}
              title="Show or hide formula bar"
              onClick={() => {
                setFormulaOpen((prev) => {
                  const next = !prev;
                  if (next) {
                    window.requestAnimationFrame(() => formulaInputRef.current?.focus());
                  }
                  return next;
                });
              }}
            >
              <span className="sc-mono" style={{ fontStyle: 'italic', fontWeight: 600, fontSize: 12 }}>
                fx
              </span>
            </button>
          )}

          {!compactSplit && !readOnly && activeColDesc?.excludable && !activeExclusion && (
            <button
              type="button"
              className="sc-btn sc-btn-ghost sc-btn-sm"
              data-testid="grid-exclude-trigger"
              title="Exclude selected cell non-destructively"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                openExcludePopoverFor(safeRow, safeCol, rect.left - 180, rect.bottom + 6);
              }}
            >
              <span>Exclude</span>
            </button>
          )}

          {!readOnly && (
            <button
              type="button"
              className={`sc-btn sc-btn-ghost sc-btn-icon ${compactSplit ? 'sc-btn-sm' : ''}`}
              data-testid="grid-more-btn"
              aria-label="More table actions"
              title={compactSplit ? 'Row, Col, Formula, Analyze & Export' : 'Transform & export'}
              onClick={(e) => {
                e.stopPropagation();
                setSubcolMenuPos(null);
                if (moreMenuPos) {
                  setMoreMenuPos(null);
                  return;
                }
                const rect = e.currentTarget.getBoundingClientRect();
                setMoreMenuPos(
                  clampPopoverPosition(
                    rect.right - 216,
                    rect.bottom + 6,
                    216,
                    compactSplit ? (supportsSubcolumnFormat ? 378 : 276) : 118,
                  ),
                );
              }}
            >
              <span style={{ fontSize: 14, lineHeight: 1, letterSpacing: 1 }}>⋯</span>
            </button>
          )}

          {!compactSplit && <span className="sc-divider-v" />}

          {!readOnly && (
            <button
              type="button"
              className="sc-btn sc-btn-fit sc-btn-sm"
              data-testid="grid-auto-analyze-btn"
              title="1-click optimal statistical test + publication figure"
              style={compactSplit ? { padding: '0 7px' } : undefined}
              onClick={() => s.runAutoAnalyze(table.id)}
            >
              <Icon name="sparkle" size={12} />
              <span>Auto-Analyze</span>
            </button>
          )}

          {!compactSplit && (
            <>
              <button
                type="button"
                className="sc-btn sc-btn-primary sc-btn-sm"
                data-testid="grid-analyze-btn"
                title="Open statistical analysis catalog for this table"
                onClick={() => s.setActiveModal('analyze')}
              >
                <span>Analyze →</span>
              </button>

              <button
                type="button"
                className="sc-btn sc-btn-sm"
                data-testid="grid-new-graph-btn"
                title="Create a new publication graph linked to this table"
                onClick={() => s.addPlot(table.id)}
              >
                <span>Plot →</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Collapsible Formula Bar (Hidden by Default so the Grid Breathes) */}
      {formulaOpen && (
        <div className="sc-formula-bar" data-testid="formula-bar">
          <span className="sc-formula-ref">
            R{safeRow + 1} · {activeColDesc?.subTitle ?? '—'}
          </span>
          <span
            className="sc-mono"
            style={{ color: 'var(--mute)', fontStyle: 'italic', fontSize: 12, fontWeight: 600 }}
          >
            fx
          </span>
          <input
            ref={formulaInputRef}
            type="text"
            inputMode={activeColDesc?.isText ? 'text' : 'decimal'}
            className="sc-formula-input"
            aria-label="Formula or cell value"
            readOnly={readOnly}
            value={
              editing && editing.row === safeRow && editing.col === safeCol
                ? editing.draft
                : activeRaw === null
                  ? ''
                  : String(activeRaw)
            }
            placeholder="Value or =formula (e.g. =log10(1e-7))"
            onFocus={() => {
              if (!readOnly && !editing) {
                beginEdit(safeRow, safeCol, activeRaw === null ? '' : String(activeRaw));
              }
            }}
            onChange={(e) => {
              if (!readOnly) setEditing({ row: safeRow, col: safeCol, draft: e.target.value });
            }}
            onBlur={() => {
              if (editing && !editHandledRef.current) {
                commitCellEdit(editing.row, editing.col, editing.draft);
                setEditing(null);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && editing) {
                e.preventDefault();
                editHandledRef.current = true;
                commitCellEdit(editing.row, editing.col, editing.draft);
                setEditing(null);
                window.requestAnimationFrame(() => focusViewport());
              } else if (e.key === 'Escape') {
                e.preventDefault();
                editHandledRef.current = true;
                setEditing(null);
                window.requestAnimationFrame(() => focusViewport());
              }
            }}
          />
          {activeExclusion && activeCellRef && (
            <div className="sc-row" style={{ gap: 6, flexShrink: 0 }}>
              <span className="sc-badge sc-badge-warn" data-testid="formula-exclusion-reason">
                Excluded ({activeExclusion.source.toUpperCase()}): {activeExclusion.reason}
              </span>
              {!readOnly && (
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  data-testid="grid-restore-point-btn"
                  onClick={() => s.toggleCellExclusion(table.id, activeCellRef, activeExclusion.reason)}
                >
                  Restore Point
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Slim Context Strip when an Excluded Cell is Selected (1-Click Restore Point) */}
      {!formulaOpen && activeExclusion && activeCellRef && (
        <div
          className="sc-formula-bar"
          data-testid="excluded-cell-strip"
          style={{
            background: 'var(--warning-bg)',
            borderBottomColor: 'var(--warning-line)',
            justifyContent: 'space-between',
          }}
        >
          <div className="sc-row" style={{ gap: 8, minWidth: 0 }}>
            <span className="sc-formula-ref">
              R{safeRow + 1} · {activeColDesc?.subTitle ?? '—'}
            </span>
            <span
              className="sc-badge sc-badge-warn"
              data-testid="formula-exclusion-reason"
              style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              Excluded ({activeExclusion.source.toUpperCase()}): {activeExclusion.reason}
            </span>
          </div>
          {!readOnly && (
            <button
              type="button"
              className="sc-btn sc-btn-sm"
              data-testid="grid-restore-point-btn"
              onClick={() => {
                s.toggleCellExclusion(table.id, activeCellRef, activeExclusion.reason);
                window.requestAnimationFrame(() => focusViewport());
              }}
            >
              <Icon name="undo" size={12} />
              <span>Restore Point</span>
            </button>
          )}
        </div>
      )}

      {/* Virtualized Table Viewport */}
      <div
        ref={viewportRef}
        className="sc-grid-viewport"
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        onScroll={(e) => {
          const el = e.currentTarget;
          setScrollTop(el.scrollTop);
          setScrollLeft(el.scrollLeft);
          setViewportSize({ width: el.clientWidth || 960, height: el.clientHeight || 540 });
        }}
      >
        <table className="sc-grid-table" role="grid" aria-label={table.name}>
          <thead>
            <tr>
              <th
                className="sc-grid-th-corner"
                data-testid="grid-select-all-header"
                data-selected={isAllSelected ? 'true' : undefined}
                rowSpan={2}
                title="Click to select all cells (⌘A)"
                aria-label="Select all cells"
                style={{
                  cursor: 'pointer',
                  userSelect: 'none',
                  color: isAllSelected ? 'var(--accent)' : undefined,
                  background: isAllSelected ? 'var(--active)' : undefined,
                  fontWeight: isAllSelected ? 700 : undefined,
                }}
                onClick={(ev) => {
                  ev.stopPropagation();
                  selectAllCells();
                }}
              >
                #
              </th>
              {shouldVirtCols && approxColStart > 0 && (
                <th style={{ width: approxColStart * DEFAULT_COL_WIDTH }} />
              )}
              {!shouldVirtCols
                ? groups.map((g, gIdx) => {
                    const isEditingGrp =
                      editingHeader?.level === 'group' && editingHeader.key === g.key;
                    const range = groupRanges[gIdx];
                    const startCol = range?.startCol ?? 0;
                    const endCol = range?.endCol ?? startCol;
                    const isGroupSelected =
                      allRowsSelected &&
                      selectionBounds.minCol <= startCol &&
                      selectionBounds.maxCol >= endCol;
                    return (
                      <th
                        key={g.key}
                        className="sc-grid-th-group"
                        colSpan={g.span}
                        data-testid={`grid-group-header-${g.groupId}`}
                        data-selected={isGroupSelected ? 'true' : undefined}
                        title={
                          !readOnly && g.editable
                            ? `${g.title} — Click to select column · Double-click to rename`
                            : `${g.title} — Click to select column (Shift+click to extend)`
                        }
                        style={{
                          cursor: isEditingGrp ? 'text' : 'pointer',
                          userSelect: isEditingGrp ? undefined : 'none',
                          color: isGroupSelected ? 'var(--accent)' : undefined,
                          background: isGroupSelected ? 'var(--active)' : undefined,
                        }}
                        onClick={(ev) => {
                          if (isEditingGrp) return;
                          ev.stopPropagation();
                          selectColumnRange(startCol, endCol, ev.shiftKey);
                        }}
                        onDoubleClick={(ev) => {
                          if (readOnly || !g.editable) return;
                          ev.stopPropagation();
                          headerEditHandledRef.current = false;
                          setEditingHeader({
                            key: g.key,
                            columnId: g.groupId,
                            level: 'group',
                            draft: g.editDraft ?? g.title,
                          });
                        }}
                      >
                        {isEditingGrp ? (
                          <input
                            autoFocus
                            className="sc-grid-cell-editor text-cell"
                            data-testid="grid-header-editor"
                            aria-label={`Rename ${g.title}`}
                            value={editingHeader.draft}
                            style={{ width: '100%', height: 20, fontSize: 11.5, fontWeight: 600, textAlign: 'center' }}
                            onClick={(ev) => ev.stopPropagation()}
                            onMouseDown={(ev) => ev.stopPropagation()}
                            onDoubleClick={(ev) => ev.stopPropagation()}
                            onChange={(ev) =>
                              setEditingHeader({ ...editingHeader, draft: ev.target.value })
                            }
                            onBlur={() => {
                              if (!headerEditHandledRef.current) {
                                commitHeaderRename();
                              }
                            }}
                            onKeyDown={(ev) => {
                              ev.stopPropagation();
                              if (ev.key === 'Enter') {
                                ev.preventDefault();
                                headerEditHandledRef.current = true;
                                commitHeaderRename();
                                window.requestAnimationFrame(() => focusViewport());
                              } else if (ev.key === 'Escape') {
                                ev.preventDefault();
                                headerEditHandledRef.current = true;
                                setEditingHeader(null);
                                window.requestAnimationFrame(() => focusViewport());
                              }
                            }}
                          />
                        ) : (
                          g.title
                        )}
                      </th>
                    );
                  })
                : columns.slice(approxColStart, approxColEnd).map((c, idxOffset) => {
                    const colIdx = approxColStart + idxOffset;
                    const isVirtColSelected =
                      allRowsSelected &&
                      colIdx >= selectionBounds.minCol &&
                      colIdx <= selectionBounds.maxCol;
                    return (
                      <th
                        key={`vg-${c.key}`}
                        className="sc-grid-th-group"
                        data-testid={`grid-group-header-${c.key}`}
                        data-selected={isVirtColSelected ? 'true' : undefined}
                        title={`${c.groupTitle} — Click to select column (Shift+click to extend)`}
                        style={{
                          cursor: 'pointer',
                          userSelect: 'none',
                          color: isVirtColSelected ? 'var(--accent)' : undefined,
                          background: isVirtColSelected ? 'var(--active)' : undefined,
                        }}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          selectColumnRange(colIdx, colIdx, ev.shiftKey);
                        }}
                      >
                        {c.groupTitle}
                      </th>
                    );
                  })}
              {shouldVirtCols && approxColEnd < columns.length && (
                <th style={{ width: (columns.length - approxColEnd) * DEFAULT_COL_WIDTH }} />
              )}
            </tr>
            <tr>
              {shouldVirtCols && approxColStart > 0 && <th />}
              {columns.slice(approxColStart, approxColEnd).map((col, idxOffset) => {
                const colIdx = approxColStart + idxOffset;
                const isActiveCol = colIdx >= selectionBounds.minCol && colIdx <= selectionBounds.maxCol;
                const isSubColSelected = allRowsSelected && isActiveCol;
                const canRenameSub =
                  !readOnly &&
                  supportsReplicateSubcols &&
                  col.columnId !== '__x__' &&
                  col.columnId !== '__row_label__';
                const isEditingSub =
                  editingHeader?.level === 'sub' && editingHeader.key === col.key;
                return (
                  <th
                    key={col.key}
                    className="sc-grid-th-sub"
                    data-testid={`grid-sub-header-${col.key}`}
                    data-selected={isSubColSelected ? 'true' : undefined}
                    title={
                      canRenameSub
                        ? `${col.subTitle} — Click to select column · Double-click to rename`
                        : `${col.subTitle} — Click to select column (Shift+click to extend)`
                    }
                    style={{
                      width: col.width,
                      minWidth: col.width,
                      color: isActiveCol ? 'var(--accent)' : undefined,
                      background: isActiveCol ? 'var(--active)' : undefined,
                      fontWeight: isSubColSelected ? 600 : undefined,
                      cursor: isEditingSub ? 'text' : 'pointer',
                      userSelect: isEditingSub ? undefined : 'none',
                    }}
                    onClick={(ev) => {
                      if (isEditingSub) return;
                      ev.stopPropagation();
                      selectColumnRange(colIdx, colIdx, ev.shiftKey);
                    }}
                    onDoubleClick={(ev) => {
                      if (!canRenameSub) return;
                      ev.stopPropagation();
                      headerEditHandledRef.current = false;
                      setEditingHeader({
                        key: col.key,
                        columnId: col.columnId,
                        subcolumnIndex: col.subcolumnIndex,
                        level: 'sub',
                        draft: col.subTitle,
                      });
                    }}
                  >
                    {isEditingSub ? (
                      <input
                        autoFocus
                        className="sc-grid-cell-editor text-cell"
                        data-testid="grid-sub-header-editor"
                        aria-label={`Rename subcolumn ${col.subTitle}`}
                        value={editingHeader.draft}
                        style={{ width: '100%', height: 18, fontSize: 11, textAlign: 'center' }}
                        onClick={(ev) => ev.stopPropagation()}
                        onMouseDown={(ev) => ev.stopPropagation()}
                        onDoubleClick={(ev) => ev.stopPropagation()}
                        onChange={(ev) =>
                          setEditingHeader({ ...editingHeader, draft: ev.target.value })
                        }
                        onBlur={() => {
                          if (!headerEditHandledRef.current) {
                            commitHeaderRename();
                          }
                        }}
                        onKeyDown={(ev) => {
                          ev.stopPropagation();
                          if (ev.key === 'Enter') {
                            ev.preventDefault();
                            headerEditHandledRef.current = true;
                            commitHeaderRename();
                            window.requestAnimationFrame(() => focusViewport());
                          } else if (ev.key === 'Escape') {
                            ev.preventDefault();
                            headerEditHandledRef.current = true;
                            setEditingHeader(null);
                            window.requestAnimationFrame(() => focusViewport());
                          }
                        }}
                      />
                    ) : (
                      col.subTitle
                    )}
                  </th>
                );
              })}
              {shouldVirtCols && approxColEnd < columns.length && <th />}
            </tr>
          </thead>

          <tbody>
            {topSpacerHeight > 0 && (
              <tr aria-hidden>
                <td colSpan={columns.length + 1} style={{ height: topSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            )}

            {Array.from({ length: Math.max(0, visibleRowEnd - visibleRowStart) }, (_, offset) => {
              const r = visibleRowStart + offset;
              const isActiveRow = r === safeRow;
              const isRowSelected =
                allColsSelected &&
                r >= selectionBounds.minRow &&
                r <= selectionBounds.maxRow;
              return (
                <tr key={`row-${r}`} className={isActiveRow ? 'sc-grid-row-active' : undefined}>
                  <td
                    className="sc-grid-row-idx"
                    data-testid={`grid-row-header-${r}`}
                    data-selected={isRowSelected ? 'true' : undefined}
                    title="Click to select row (Shift+click to extend)"
                    style={{
                      cursor: 'pointer',
                      userSelect: 'none',
                      ...(isRowSelected
                        ? {
                            color: 'var(--accent)',
                            background: 'var(--active)',
                            fontWeight: 600,
                            boxShadow: 'inset 2px 0 0 var(--accent)',
                          }
                        : undefined),
                    }}
                    onMouseDown={(ev) => {
                      if (ev.button !== 0) return;
                      ev.stopPropagation();
                      rowDraggedMultiRef.current = false;
                      selectRowRange(r, ev.shiftKey);
                      if (!ev.shiftKey) {
                        isDraggingRowsRef.current = true;
                        rowDragAnchorRef.current = r;
                      }
                    }}
                    onMouseEnter={() => {
                      if (!isDraggingRowsRef.current || rowDragAnchorRef.current === null || editing) return;
                      if (rowCount === 0 || columns.length === 0) return;
                      const lastRow = rowCount - 1;
                      const lastCol = columns.length - 1;
                      const anchorRow = Math.max(0, Math.min(lastRow, rowDragAnchorRef.current));
                      if (r !== anchorRow) rowDraggedMultiRef.current = true;
                      skipScrollTargetRef.current = `${r}:${lastCol}`;
                      setSelectionAnchor({ row: anchorRow, col: 0 });
                      setSelected({ row: r, col: lastCol });
                    }}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (rowDraggedMultiRef.current) {
                        rowDraggedMultiRef.current = false;
                        focusViewport();
                        return;
                      }
                      selectRowRange(r, ev.shiftKey);
                    }}
                  >
                    {r + 1}
                  </td>
                  {shouldVirtCols && approxColStart > 0 && <td />}
                  {columns.slice(approxColStart, approxColEnd).map((col, idxOffset) => {
                    const c = approxColStart + idxOffset;
                    const raw = getRawCellValue(table, col, r);
                    const cellRef: CellRef | null = col.excludable
                      ? { columnId: col.columnId, subcolumnIndex: col.subcolumnIndex, rowIndex: r }
                      : null;
                    const ex = cellRef ? getActiveExclusion(table, cellRef) : undefined;
                    const ann = !col.isText
                      ? getCellAnnotation(table, {
                          columnId: col.columnId,
                          subcolumnIndex: col.subcolumnIndex,
                          rowIndex: r,
                        })
                      : undefined;
                    const isSel = safeRow === r && safeCol === c;
                    const inRange =
                      selectionBounds.cellCount > 1 &&
                      r >= selectionBounds.minRow &&
                      r <= selectionBounds.maxRow &&
                      c >= selectionBounds.minCol &&
                      c <= selectionBounds.maxCol;
                    const isEdit = editing && editing.row === r && editing.col === c;
                    const cellKey = `${r}:${c}`;
                    const errVal = parseErrors[cellKey];
                    const isJustEdited = lastEditedCell === cellKey;
                    const isEmpty = raw === null || raw === '';

                    const displayText = errVal
                      ? `! ${errVal}`
                      : isEmpty
                        ? ''
                        : typeof raw === 'number'
                          ? Object.is(raw, -0)
                            ? '0'
                            : String(raw)
                          : String(raw);

                    const cls = [
                      'sc-grid-cell',
                      col.isText ? 'text-cell' : '',
                      col.isRowTitle ? 'row-title-cell' : '',
                      isSel ? 'selected' : '',
                      inRange ? 'in-range' : '',
                      ex ? 'excluded' : '',
                      ann && !ex ? 'censored-cell' : '',
                      errVal ? 'parse-error' : '',
                      isEmpty && !errVal ? 'empty-cell' : '',
                      isJustEdited && !isSel ? 'sc-cell-edited' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');

                    const annTitle = ann
                      ? `${ann.kind === 'left_censored' ? 'Left-censored' : ann.kind === 'right_censored' ? 'Right-censored' : 'Preserved text'}${ann.operator && ann.limit !== undefined ? ` (${ann.operator} ${ann.limit})` : ''}: "${ann.rawText}" · Preserved verbatim; excluded from numeric stats unless transformed`
                      : undefined;

                    return (
                      <td
                        key={`${r}-${col.key}`}
                        data-cell={`${r}:${c}`}
                        data-in-range={inRange ? 'true' : undefined}
                        data-censored={ann ? ann.kind : undefined}
                        className={cls}
                        style={{
                          width: col.width,
                          minWidth: col.width,
                          height: rowHeight,
                          fontVariantNumeric: col.isText ? undefined : 'lining-nums tabular-nums',
                          background: inRange && !isSel ? 'var(--active)' : undefined,
                        }}
                        title={
                          ex
                            ? `Excluded (${ex.source.toUpperCase()}): ${ex.reason}${ex.ruleDetail ? ` · ${ex.ruleDetail}` : ''}${annTitle ? ` | ${annTitle}` : ''}`
                            : errVal
                              ? `Parse error: "${errVal}"`
                              : annTitle
                        }
                        onMouseDown={(ev) => {
                          if (isEdit || ev.button !== 0) return;
                          colAnchorSpanRef.current = null;
                          if (ev.shiftKey) {
                            setSelectionAnchor((prev) => prev ?? { row: safeRow, col: safeCol });
                            setSelected({ row: r, col: c });
                          } else {
                            setSelectionAnchor(null);
                            setSelected({ row: r, col: c });
                            isDraggingRangeRef.current = true;
                          }
                          setContextMenu(null);
                          setMoreMenuPos(null);
                          setSubcolMenuPos(null);
                        }}
                        onMouseEnter={() => {
                          if (!isDraggingRangeRef.current || editing) return;
                          setSelectionAnchor((prev) => prev ?? { row: safeRow, col: safeCol });
                          setSelected({ row: r, col: c });
                        }}
                        onDoubleClick={() => {
                          if (!readOnly) {
                            setSelectionAnchor(null);
                            beginEdit(r, c, raw === null ? '' : String(raw));
                          }
                        }}
                        onPointerDown={(ev) => {
                          if (ev.pointerType === 'mouse' || isEdit) return;
                          clearCellLongPress();
                          const cx = ev.clientX;
                          const cy = ev.clientY;
                          cellLongPressOriginRef.current = { x: cx, y: cy };
                          cellLongPressTimerRef.current = setTimeout(() => {
                            if (cellLongPressOriginRef.current) {
                              void triggerOsiHaptic('medium');
                              setSelected({ row: r, col: c });
                              setMoreMenuPos(null);
                              setSubcolMenuPos(null);
                              setExcludePopover(null);
                              setContextMenu({ x: cx, y: cy, row: r, col: c });
                            }
                            clearCellLongPress();
                          }, 500);
                        }}
                        onPointerMove={(ev) => {
                          const orig = cellLongPressOriginRef.current;
                          if (!orig) return;
                          if (Math.hypot(ev.clientX - orig.x, ev.clientY - orig.y) > 10) {
                            clearCellLongPress();
                          }
                        }}
                        onPointerUp={clearCellLongPress}
                        onPointerCancel={clearCellLongPress}
                        onContextMenu={(ev: MouseEvent<HTMLTableCellElement>) => {
                          ev.preventDefault();
                          clearCellLongPress();
                          setSelected({ row: r, col: c });
                          setMoreMenuPos(null);
                          setSubcolMenuPos(null);
                          setExcludePopover(null);
                          setContextMenu({ x: ev.clientX, y: ev.clientY, row: r, col: c });
                        }}
                      >
                        {isEdit ? (
                          <input
                            autoFocus
                            inputMode={col.isText ? 'text' : 'decimal'}
                            className={`sc-grid-cell-editor ${col.isText ? 'text-cell' : ''}`}
                            value={editing.draft}
                            onChange={(ev) => setEditing({ row: r, col: c, draft: ev.target.value })}
                            onBlur={() => {
                              if (!editHandledRef.current) {
                                commitCellEdit(r, c, editing.draft);
                                setEditing(null);
                              }
                            }}
                            onKeyDown={(ev) => {
                              if (ev.key === '?') {
                                ev.stopPropagation();
                              }
                              if (ev.key === 'Enter') {
                                ev.preventDefault();
                                editHandledRef.current = true;
                                commitCellEdit(r, c, editing.draft);
                                setEditing(null);
                                const nextRow = ev.shiftKey
                                  ? Math.max(0, r - 1)
                                  : Math.min(rowCount - 1, r + 1);
                                setSelected({ row: nextRow, col: c });
                                window.requestAnimationFrame(() => focusViewport());
                              } else if (ev.key === 'Tab') {
                                ev.preventDefault();
                                editHandledRef.current = true;
                                commitCellEdit(r, c, editing.draft);
                                setEditing(null);
                                advanceTab(r, c, ev.shiftKey);
                                window.requestAnimationFrame(() => focusViewport());
                              } else if (ev.key === 'Escape') {
                                ev.preventDefault();
                                editHandledRef.current = true;
                                setEditing(null);
                                window.requestAnimationFrame(() => focusViewport());
                              }
                            }}
                          />
                        ) : (
                          displayText
                        )}
                      </td>
                    );
                  })}
                  {shouldVirtCols && approxColEnd < columns.length && <td />}
                </tr>
              );
            })}

            {bottomSpacerHeight > 0 && (
              <tr aria-hidden>
                <td colSpan={columns.length + 1} style={{ height: bottomSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Subcolumn Entry Format Popover (XY & Grouped Prism Summary Entry) */}
      {subcolMenuPos && supportsSubcolumnFormat && (
        <div
          className="sc-context-menu"
          style={{ left: subcolMenuPos.left, top: subcolMenuPos.top, width: 236 }}
          role="menu"
          aria-label="Y subcolumn entry format"
          data-testid="grid-subcol-format-menu"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="sc-popover-label">Y Subcolumn Entry Format</div>
          {SUBCOLUMN_FORMAT_OPTIONS.map((opt) => {
            const active = table.subcolumnFormat === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`sc-context-item ${active ? 'active' : ''}`}
                data-testid={`grid-subcol-opt-${opt.id}`}
                title={opt.desc}
                style={{
                  alignItems: 'flex-start',
                  background: active ? 'var(--active)' : undefined,
                  color: active ? 'var(--accent)' : undefined,
                }}
                onClick={() => setSubcolumnFormat(opt.id)}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                  <span style={{ fontWeight: active ? 600 : 500 }}>{opt.label}</span>
                  <span style={{ fontSize: 10.5, color: 'var(--mute)', fontWeight: 400 }}>
                    {opt.desc}
                  </span>
                </div>
                {active && <Icon name="check" size={12} />}
              </button>
            );
          })}
        </div>
      )}

      {/* Overflow Menu Popover (Compact Split controls + Transform & Export) */}
      {moreMenuPos && (
        <div
          className="sc-context-menu"
          style={{ left: moreMenuPos.left, top: moreMenuPos.top, minWidth: 204 }}
          role="menu"
          data-testid="grid-more-menu"
          onClick={(e) => e.stopPropagation()}
        >
          {compactSplit && (
            <>
              <button
                type="button"
                className="sc-context-item"
                data-testid="grid-add-row"
                onClick={() => {
                  setMoreMenuPos(null);
                  addRow();
                }}
              >
                <span className="sc-row" style={{ gap: 6 }}>
                  <Icon name="plus" size={13} />
                  <span>Add Row</span>
                </span>
              </button>
              {table.kind !== 'parts_of_whole' && (
                <button
                  type="button"
                  className="sc-context-item"
                  data-testid="grid-add-col"
                  onClick={() => {
                    setMoreMenuPos(null);
                    addGroupOrColumn();
                  }}
                >
                  <span className="sc-row" style={{ gap: 6 }}>
                    <Icon name="plus" size={13} />
                    <span>Add Column</span>
                  </span>
                </button>
              )}
              <button
                type="button"
                className="sc-context-item"
                data-testid="grid-fx-toggle"
                onClick={() => {
                  setMoreMenuPos(null);
                  setFormulaOpen((prev) => {
                    const next = !prev;
                    if (next) window.requestAnimationFrame(() => formulaInputRef.current?.focus());
                    return next;
                  });
                }}
              >
                <span className="sc-row" style={{ gap: 6 }}>
                  <span className="sc-mono" style={{ fontStyle: 'italic', fontWeight: 600, fontSize: 12 }}>
                    fx
                  </span>
                  <span>{formulaOpen ? 'Hide Formula Bar' : 'Show Formula Bar'}</span>
                </span>
              </button>
              {activeColDesc?.excludable && !activeExclusion && (
                <button
                  type="button"
                  className="sc-context-item"
                  data-testid="grid-exclude-trigger"
                  onClick={() => {
                    const pos = moreMenuPos;
                    setMoreMenuPos(null);
                    openExcludePopoverFor(safeRow, safeCol, pos.left - 40, pos.top + 8);
                  }}
                >
                  <span className="sc-row" style={{ gap: 6 }}>
                    <Icon name="warning" size={13} />
                    <span>Exclude Selected Cell…</span>
                  </span>
                </button>
              )}
              <button
                type="button"
                className="sc-context-item"
                data-testid="grid-analyze-btn"
                onClick={() => {
                  setMoreMenuPos(null);
                  s.setActiveModal('analyze');
                }}
              >
                <span className="sc-row" style={{ gap: 6 }}>
                  <Icon name="analysis" size={13} />
                  <span>Analyze Catalog…</span>
                </span>
              </button>
              {supportsSubcolumnFormat && (
                <>
                  <div className="sc-popover-sep" />
                  <div className="sc-popover-label" data-testid="grid-subcol-format">
                    Subcolumn Entry
                  </div>
                  {SUBCOLUMN_FORMAT_OPTIONS.map((opt) => {
                    const active = table.subcolumnFormat === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        className="sc-context-item"
                        data-testid={`grid-subcol-opt-${opt.id}`}
                        title={opt.desc}
                        style={{ color: active ? 'var(--accent)' : undefined }}
                        onClick={() => setSubcolumnFormat(opt.id)}
                      >
                        <span>{opt.label}</span>
                        {active && <Icon name="check" size={12} />}
                      </button>
                    );
                  })}
                </>
              )}
              <div className="sc-popover-sep" />
            </>
          )}
          {!readOnly && (
            <>
              {supportsReplicateSubcols && (
                <>
                  <button
                    type="button"
                    className="sc-context-item"
                    onClick={() => {
                      setMoreMenuPos(null);
                      addSubcolumnReplicate();
                    }}
                  >
                    <span>+ Add Replicate Subcolumn</span>
                  </button>
                  <button
                    type="button"
                    className="sc-context-item"
                    disabled={currentReplicateCount <= 1}
                    onClick={() => {
                      setMoreMenuPos(null);
                      removeSubcolumnReplicate();
                    }}
                  >
                    <span>− Remove Replicate Subcolumn</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className="sc-context-item danger"
                data-testid="grid-delete-row-menu"
                disabled={rowCount <= 1}
                onClick={() => {
                  setMoreMenuPos(null);
                  deleteRow(safeRow);
                }}
              >
                <span>Delete Selected Row (R{safeRow + 1})</span>
              </button>
              {activeColDesc && canDeleteColumnId(activeColDesc.columnId) && (
                <button
                  type="button"
                  className="sc-context-item danger"
                  data-testid="grid-delete-col-menu"
                  onClick={() => {
                    setMoreMenuPos(null);
                    deleteGroupOrColumn(activeColDesc.columnId, activeColDesc.groupTitle);
                  }}
                >
                  <span>Delete Column "{activeColDesc.groupTitle}"</span>
                </button>
              )}
              <div className="sc-popover-sep" />
            </>
          )}
          <button
            type="button"
            className="sc-context-item"
            onClick={() => {
              setMoreMenuPos(null);
              s.addTransform(table.id);
            }}
          >
            <span className="sc-row" style={{ gap: 6 }}>
              <Icon name="transform" size={13} />
              <span>Transform Pipeline…</span>
            </span>
          </button>
          <button
            type="button"
            className="sc-context-item"
            onClick={() => {
              setMoreMenuPos(null);
              downloadWorkspaceExport(s.workspace, 'sigcurve');
            }}
          >
            <span className="sc-row" style={{ gap: 6 }}>
              <Icon name="download" size={13} />
              <span>Export .sigcurve.json</span>
            </span>
          </button>
          <button
            type="button"
            className="sc-context-item"
            onClick={() => {
              setMoreMenuPos(null);
              s.setActiveModal('audit-log');
            }}
          >
            <span className="sc-row" style={{ gap: 6 }}>
              <Icon name="history" size={13} />
              <span>Provenance Audit Log</span>
            </span>
          </button>
        </div>
      )}

      {/* Right-Click Context Menu */}
      {contextMenu && clampedCtxPos && columns[contextMenu.col] && (
        <div
          className="sc-context-menu"
          style={{ left: clampedCtxPos.left, top: clampedCtxPos.top }}
          role="menu"
          data-testid="grid-context-menu"
          onClick={(e) => e.stopPropagation()}
        >
          {(() => {
            const col = columns[contextMenu.col];
            const ref: CellRef = {
              columnId: col.columnId,
              subcolumnIndex: col.subcolumnIndex,
              rowIndex: contextMenu.row,
            };
            const existingEx = col.excludable ? getActiveExclusion(table, ref) : undefined;
            const rawVal = getRawCellValue(table, col, contextMenu.row);

            return (
              <>
                {!readOnly && col.excludable && !existingEx && (
                  <button
                    type="button"
                    className="sc-context-item"
                    data-testid="ctx-exclude-cell"
                    onClick={() => {
                      openExcludePopoverFor(contextMenu.row, contextMenu.col, contextMenu.x, contextMenu.y);
                    }}
                  >
                    <span>Exclude Point…</span>
                    <span className="sc-badge sc-badge-warn">⌘E</span>
                  </button>
                )}
                {!readOnly && col.excludable && existingEx && (
                  <button
                    type="button"
                    className="sc-context-item"
                    data-testid="ctx-restore-cell"
                    onClick={() => {
                      s.toggleCellExclusion(table.id, ref, existingEx.reason);
                      setContextMenu(null);
                    }}
                  >
                    <span>Restore Point</span>
                    <span className="sc-badge sc-badge-success">⌘E</span>
                  </button>
                )}
                <button
                  type="button"
                  className="sc-context-item"
                  onClick={() => {
                    if (selectionBounds.cellCount > 1) {
                      copySelectedRange();
                    } else {
                      void copyToClipboard(rawVal === null ? '' : String(rawVal));
                      s.notify('Copied cell value');
                    }
                    setContextMenu(null);
                  }}
                >
                  <span>{selectionBounds.cellCount > 1 ? `Copy ${selectionBounds.cellCount} Cells` : 'Copy Value'}</span>
                </button>
                {!readOnly && (
                  <>
                    <button
                      type="button"
                      className="sc-context-item danger"
                      onClick={() => {
                        if (selectionBounds.cellCount > 1) {
                          clearSelectedRange();
                        } else {
                          commitCellEdit(contextMenu.row, contextMenu.col, '');
                        }
                        setContextMenu(null);
                      }}
                    >
                      <span>{selectionBounds.cellCount > 1 ? `Clear ${selectionBounds.cellCount} Cells` : 'Clear Cell'}</span>
                    </button>
                    <div className="sc-popover-sep" />
                    <button
                      type="button"
                      className="sc-context-item danger"
                      data-testid="ctx-delete-row"
                      disabled={rowCount <= 1}
                      onClick={() => {
                        deleteRow(contextMenu.row);
                        setContextMenu(null);
                      }}
                    >
                      <span>Delete Row R{contextMenu.row + 1}</span>
                    </button>
                    {canDeleteColumnId(col.columnId) && (
                      <button
                        type="button"
                        className="sc-context-item danger"
                        data-testid="ctx-delete-col"
                        onClick={() => {
                          deleteGroupOrColumn(col.columnId, col.groupTitle);
                          setContextMenu(null);
                        }}
                      >
                        <span>Delete Group "{col.groupTitle}"</span>
                      </button>
                    )}
                  </>
                )}
              </>
            );
          })()}
        </div>
      )}

      {/* Floating Exclude Popover with 1-Click Preset Chips */}
      {excludePopover && clampedExcludePos && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 85,
          }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setExcludePopover(null);
              window.requestAnimationFrame(() => focusViewport());
            }
          }}
        >
          <div
            className="sc-context-menu"
            role="dialog"
            aria-label="Exclude cell reason"
            data-testid="exclude-reason-dialog"
            style={{
              left: clampedExcludePos.left,
              top: clampedExcludePos.top,
              width: 312,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setExcludePopover(null);
                window.requestAnimationFrame(() => focusViewport());
              }
            }}
          >
            <div className="sc-spread">
              <div className="sc-row" style={{ gap: 6 }}>
                <strong style={{ fontSize: 12, color: 'var(--ink)' }}>
                  Exclude {excludePopover.coordLabel}
                </strong>
                <span className="sc-badge sc-badge-pill sc-mono">{excludePopover.currentVal}</span>
              </div>
              <button
                type="button"
                className="sc-btn sc-btn-ghost sc-btn-icon"
                aria-label="Close exclude popover"
                onClick={() => {
                  setExcludePopover(null);
                  window.requestAnimationFrame(() => focusViewport());
                }}
              >
                <Icon name="close" size={13} />
              </button>
            </div>

            {/* 1-Click Preset Chips */}
            <div className="sc-popover-chips" style={{ padding: 0 }}>
              {EXCLUSION_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="sc-chip"
                  data-testid={`exclude-preset-${preset.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                  onClick={() => applyExclusion(excludePopover.cellRef, preset)}
                >
                  {preset}
                </button>
              ))}
              <button
                type="button"
                className="sc-chip"
                onClick={() => excludeInputRef.current?.focus()}
              >
                Custom reason…
              </button>
            </div>

            {/* Custom Reason Input + Submit */}
            <div className="sc-row" style={{ gap: 6 }}>
              <input
                ref={excludeInputRef}
                autoFocus
                className="sc-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder="Custom reason…"
                aria-label="Exclusion rationale"
                value={excludePopover.reason}
                onChange={(e) =>
                  setExcludePopover({ ...excludePopover, reason: e.target.value })
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyExclusion(excludePopover.cellRef, excludePopover.reason);
                  }
                }}
              />
              <button
                type="button"
                className="sc-btn sc-btn-primary sc-btn-sm"
                onClick={() => applyExclusion(excludePopover.cellRef, excludePopover.reason)}
              >
                Exclude Cell
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
