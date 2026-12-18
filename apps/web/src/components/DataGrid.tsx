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
  type CellExclusion,
  type CellRef,
  type DataTable,
  type SubcolumnFormat,
  type SurvivalEventStatus,
} from '@sigcurve/stat-core';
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

function defaultSummarySubcolumnLabels(fmt: SubcolumnFormat): string[] | null {
  switch (fmt) {
    case 'mean_sd_n':
      return ['Mean', 'SD', 'N'];
    case 'mean_sem_n':
      return ['Mean', 'SEM', 'N'];
    case 'mean_ci_n':
      return ['Mean', 'Lo', 'Hi'];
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
  title: string;
  span: number;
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
      const xTitle = table.xTitle ? (table.xUnits ? `${table.xTitle} (${table.xUnits})` : table.xTitle) : 'X';
      groups.push({ key: 'grp-x', title: xTitle, span: 1 });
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
      const subDefaultLabels = defaultSummarySubcolumnLabels(table.subcolumnFormat);
      const isSummary = table.subcolumnFormat !== 'replicates';
      for (const s of table.series) {
        const scCount = isSummary ? 3 : Math.max(1, s.subcolumns.length);
        groups.push({ key: `grp-${s.id}`, title: s.name, span: scCount });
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
        groups.push({ key: `grp-${c.id}`, title: c.name, span: 1 });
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
      groups.push({ key: 'grp-row-labels', title: table.rowFactorName ?? 'Row Factor', span: 1 });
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
      const groupedSummaryLabels = defaultSummarySubcolumnLabels(table.subcolumnFormat);
      const groupedIsSummary = table.subcolumnFormat !== 'replicates';
      for (const g of table.groups) {
        const scCount = groupedIsSummary ? 3 : Math.max(1, g.subcolumns.length);
        groups.push({ key: `grp-${g.id}`, title: g.name, span: scCount });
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
        groups.push({ key: `grp-${g.id}`, title: g.name, span: repCount });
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
      groups.push({ key: 'grp-row', title: table.rowFactorName ?? 'Row', span: 1 });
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
        groups.push({ key: `grp-${c.id}`, title: c.name, span: 1 });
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
        groups.push({ key: `grp-${arm.id}`, title: arm.name, span: 2 });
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
      groups.push({ key: 'grp-label', title: 'Slice Label', span: 1 });
      groups.push({ key: 'grp-val', title: table.valueTitle ?? 'Value', span: 1 });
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
        groups.push({ key: `grp-${c.id}`, title: c.name, span: 1 });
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
  switch (table.kind) {
    case 'xy':
      if (col.columnId === '__x__') return table.xValues[rowIndex] ?? null;
      return table.series.find((s) => s.id === col.columnId)?.subcolumns[col.subcolumnIndex]?.[rowIndex] ?? null;
    case 'column':
      return table.columns.find((c) => c.id === col.columnId)?.values[rowIndex] ?? null;
    case 'grouped':
      if (col.columnId === '__row_label__') return table.rowLabels[rowIndex] ?? '';
      return table.groups.find((g) => g.id === col.columnId)?.subcolumns[col.subcolumnIndex]?.[rowIndex] ?? null;
    case 'nested':
      return table.groups.find((g) => g.id === col.columnId)?.replicates[col.subcolumnIndex]?.values[rowIndex] ?? null;
    case 'contingency':
      if (col.columnId === '__row_label__') return table.rowLabels[rowIndex] ?? '';
      return table.columns.find((c) => c.id === col.columnId)?.counts[rowIndex] ?? null;
    case 'survival': {
      const arm = table.arms.find((a) => a.id === col.columnId);
      if (!arm) return null;
      return col.subcolumnIndex === 0 ? (arm.times[rowIndex] ?? null) : (arm.status[rowIndex] ?? null);
    }
    case 'parts_of_whole':
      if (col.columnId === '__slice_label__') return table.slices[rowIndex]?.label ?? '';
      return table.slices[rowIndex]?.value ?? null;
    case 'multiple_variables':
      return table.columns.find((c) => c.id === col.columnId)?.values[rowIndex] ?? null;
  }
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
  const n = Number(trimmed);
  if (Number.isFinite(n)) return { ok: true, value: n };
  return { ok: false };
}

function setRawCellValue(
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
  if (!parsed.ok) {
    return { table, parseError: true };
  }
  const numVal = parsed.value;

  switch (table.kind) {
    case 'xy':
      if (col.columnId === '__x__') {
        const nextX = padNull(table.xValues, rowIndex, null);
        nextX[rowIndex] = numVal;
        return { table: { ...table, xValues: nextX }, parseError: false };
      }
      return {
        table: {
          ...table,
          series: table.series.map((s) => {
            if (s.id !== col.columnId) return s;
            const subs = s.subcolumns.map((sc, i) => {
              if (i !== col.subcolumnIndex) return sc;
              const next = padNull(sc, rowIndex, null);
              next[rowIndex] = numVal;
              return next;
            });
            return { ...s, subcolumns: subs };
          }),
        },
        parseError: false,
      };

    case 'column':
      return {
        table: {
          ...table,
          columns: table.columns.map((c) => {
            if (c.id !== col.columnId) return c;
            const vals = padNull(c.values, rowIndex, null);
            vals[rowIndex] = numVal;
            return { ...c, values: vals };
          }),
        },
        parseError: false,
      };

    case 'grouped':
      return {
        table: {
          ...table,
          groups: table.groups.map((g) => {
            if (g.id !== col.columnId) return g;
            const subs = g.subcolumns.map((sc, i) => {
              if (i !== col.subcolumnIndex) return sc;
              const next = padNull(sc, rowIndex, null);
              next[rowIndex] = numVal;
              return next;
            });
            return { ...g, subcolumns: subs };
          }),
        },
        parseError: false,
      };

    case 'nested':
      return {
        table: {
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
        },
        parseError: false,
      };

    case 'contingency':
      return {
        table: {
          ...table,
          columns: table.columns.map((c) => {
            if (c.id !== col.columnId) return c;
            const counts = padNull(c.counts, rowIndex, null);
            counts[rowIndex] = numVal !== null ? Math.max(0, Math.round(numVal)) : null;
            return { ...c, counts };
          }),
        },
        parseError: false,
      };

    case 'survival':
      return {
        table: {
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
        },
        parseError: false,
      };

    case 'parts_of_whole': {
      const slices = [...table.slices];
      while (slices.length <= rowIndex) {
        slices.push({ id: `sl-${slices.length + 1}`, label: `Slice ${slices.length + 1}`, value: null });
      }
      slices[rowIndex] = { ...slices[rowIndex], value: numVal };
      return { table: { ...table, slices }, parseError: false };
    }

    case 'multiple_variables':
      return {
        table: {
          ...table,
          columns: table.columns.map((c) => {
            if (c.id !== col.columnId) return c;
            const vals = padNull(c.values, rowIndex, null);
            vals[rowIndex] = numVal;
            return { ...c, values: vals };
          }),
        },
        parseError: false,
      };
  }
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
  const { groups, columns, rowCount } = useMemo(() => buildGridColumns(table), [table]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const excludeInputRef = useRef<HTMLInputElement | null>(null);
  const formulaInputRef = useRef<HTMLInputElement | null>(null);
  const editHandledRef = useRef(false);
  const editFlashTimerRef = useRef<number | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportSize, setViewportSize] = useState({ width: 960, height: 540 });

  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editing, setEditing] = useState<{ row: number; col: number; draft: string } | null>(null);
  const [lastEditedCell, setLastEditedCell] = useState<string | null>(null);
  const [parseErrors, setParseErrors] = useState<Record<string, string>>({});
  const [formulaOpen, setFormulaOpen] = useState(false);
  const [moreMenuPos, setMoreMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [subcolMenuPos, setSubcolMenuPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    return () => {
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

  // Keep keyboard-selected cell smoothly scrolled into view
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const cellEl = vp.querySelector<HTMLElement>(`td[data-cell="${safeRow}:${safeCol}"]`);
    if (cellEl && typeof cellEl.scrollIntoView === 'function') {
      cellEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [safeRow, safeCol]);

  // Row virtualization with 8-row overscan per side
  const visibleRowStart = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - ROW_OVERSCAN);
  const visibleRowEnd = Math.min(
    rowCount,
    Math.ceil((scrollTop + viewportSize.height) / ROW_HEIGHT) + ROW_OVERSCAN,
  );
  const topSpacerHeight = visibleRowStart * ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (rowCount - visibleRowEnd) * ROW_HEIGHT);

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

  // Excel / Google Sheets multi-cell TSV/CSV paste support
  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLDivElement>) => {
      if (readOnly || editing || excludePopover) return;
      const text = e.clipboardData?.getData('text/plain');
      if (!text) return;
      const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
      if (lines.length === 0) return;

      const matrix = lines.map((ln) => (ln.includes('\t') ? ln.split('\t') : ln.split(',')));
      if (matrix.length === 1 && matrix[0].length === 1) {
        e.preventDefault();
        commitCellEdit(safeRow, safeCol, matrix[0][0]);
        return;
      }

      e.preventDefault();
      let nextTable = table;
      let badCount = 0;
      for (let rOff = 0; rOff < matrix.length; rOff++) {
        for (let cOff = 0; cOff < matrix[rOff].length; cOff++) {
          const targetCol = columns[safeCol + cOff];
          if (!targetCol) continue;
          const res = setRawCellValue(nextTable, targetCol, safeRow + rOff, matrix[rOff][cOff]);
          if (res.parseError) badCount++;
          else nextTable = res.table;
        }
      }
      s.updateTable(
        table.id,
        () => nextTable,
        `Pasted ${matrix.length}×${matrix[0].length} block from clipboard`,
      );
      s.notify(
        badCount > 0
          ? `Pasted block (${badCount} cell(s) could not be parsed)`
          : `Pasted ${matrix.length} row(s) from clipboard`,
      );
    },
    [readOnly, editing, excludePopover, safeRow, safeCol, table, columns, commitCellEdit, s],
  );

  const handleGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing || excludePopover) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelected({ row: Math.min(rowCount - 1, safeRow + 1), col: safeCol });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected({ row: Math.max(0, safeRow - 1), col: safeCol });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setSelected({ row: safeRow, col: Math.min(columns.length - 1, safeCol + 1) });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setSelected({ row: safeRow, col: Math.max(0, safeCol - 1) });
    } else if (e.key === 'Tab') {
      e.preventDefault();
      advanceTab(safeRow, safeCol, e.shiftKey);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSelected({ row: safeRow, col: 0 });
    } else if (e.key === 'End') {
      e.preventDefault();
      setSelected({ row: safeRow, col: Math.max(0, columns.length - 1) });
    } else if (e.key === 'Enter' || e.key === 'F2') {
      if (!readOnly) {
        e.preventDefault();
        beginEdit(safeRow, safeCol, activeRaw === null ? '' : String(activeRaw));
      }
    } else if ((e.key === 'Backspace' || e.key === 'Delete') && !readOnly) {
      e.preventDefault();
      commitCellEdit(safeRow, safeCol, '');
    } else if (e.key === 'Escape') {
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
      // Direct type-to-edit on focused cell (Notion / Google Sheets fluidity)
      e.preventDefault();
      if (e.key === '=') {
        setFormulaOpen(true);
      }
      beginEdit(safeRow, safeCol, e.key);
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
              <th className="sc-grid-th-corner" rowSpan={2}>
                #
              </th>
              {shouldVirtCols && approxColStart > 0 && (
                <th style={{ width: approxColStart * DEFAULT_COL_WIDTH }} />
              )}
              {!shouldVirtCols
                ? groups.map((g) => (
                    <th key={g.key} className="sc-grid-th-group" colSpan={g.span}>
                      {g.title}
                    </th>
                  ))
                : columns.slice(approxColStart, approxColEnd).map((c) => (
                    <th key={`vg-${c.key}`} className="sc-grid-th-group">
                      {c.groupTitle}
                    </th>
                  ))}
              {shouldVirtCols && approxColEnd < columns.length && (
                <th style={{ width: (columns.length - approxColEnd) * DEFAULT_COL_WIDTH }} />
              )}
            </tr>
            <tr>
              {shouldVirtCols && approxColStart > 0 && <th />}
              {columns.slice(approxColStart, approxColEnd).map((col, idxOffset) => {
                const colIdx = approxColStart + idxOffset;
                const isActiveCol = colIdx === safeCol;
                return (
                  <th
                    key={col.key}
                    className="sc-grid-th-sub"
                    style={{
                      width: col.width,
                      minWidth: col.width,
                      color: isActiveCol ? 'var(--accent)' : undefined,
                      background: isActiveCol ? 'var(--active)' : undefined,
                    }}
                  >
                    {col.subTitle}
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
              return (
                <tr key={`row-${r}`} className={isActiveRow ? 'sc-grid-row-active' : undefined}>
                  <td className="sc-grid-row-idx">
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
                    const isSel = safeRow === r && safeCol === c;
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
                      ex ? 'excluded' : '',
                      errVal ? 'parse-error' : '',
                      isEmpty && !errVal ? 'empty-cell' : '',
                      isJustEdited && !isSel ? 'sc-cell-edited' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');

                    return (
                      <td
                        key={`${r}-${col.key}`}
                        data-cell={`${r}:${c}`}
                        className={cls}
                        style={{
                          width: col.width,
                          minWidth: col.width,
                          height: ROW_HEIGHT,
                          fontVariantNumeric: col.isText ? undefined : 'lining-nums tabular-nums',
                        }}
                        title={
                          ex
                            ? `Excluded (${ex.source.toUpperCase()}): ${ex.reason}${ex.ruleDetail ? ` · ${ex.ruleDetail}` : ''}`
                            : errVal
                              ? `Parse error: "${errVal}"`
                              : undefined
                        }
                        onMouseDown={() => {
                          if (isEdit) return;
                          setSelected({ row: r, col: c });
                          setContextMenu(null);
                          setMoreMenuPos(null);
                          setSubcolMenuPos(null);
                        }}
                        onDoubleClick={() => {
                          if (!readOnly) {
                            beginEdit(r, c, raw === null ? '' : String(raw));
                          }
                        }}
                        onContextMenu={(ev: MouseEvent<HTMLTableCellElement>) => {
                          ev.preventDefault();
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
                    <span className="sc-badge sc-badge-warn">Outlier</span>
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
                    <span className="sc-badge sc-badge-success">Include</span>
                  </button>
                )}
                <button
                  type="button"
                  className="sc-context-item"
                  onClick={() => {
                    void copyToClipboard(rawVal === null ? '' : String(rawVal));
                    s.notify('Copied cell value');
                    setContextMenu(null);
                  }}
                >
                  <span>Copy Value</span>
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    className="sc-context-item danger"
                    onClick={() => {
                      commitCellEdit(contextMenu.row, contextMenu.col, '');
                      setContextMenu(null);
                    }}
                  >
                    <span>Clear Cell</span>
                  </button>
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
