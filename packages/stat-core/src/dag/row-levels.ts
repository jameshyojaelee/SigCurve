import type { GroupedTable } from '../schema/index.js';

/** Suffix repeated labels (`X`, `X (2)`) without ever colliding with another label. The first one keeps its name. */
export function distinctLabels(labels: readonly string[]): string[] {
  const reserved = new Set(labels);
  const seen = new Set<string>();
  return labels.map((base) => {
    let label = base;
    if (seen.has(base)) {
      let n = 2;
      while (reserved.has(`${base} (${n})`)) n++;
      label = `${base} (${n})`;
      reserved.add(label);
    }
    seen.add(label);
    return label;
  });
}

/** Results identify the rows of a grouped table by label, so blank and repeated labels are numbered. */
export function distinctRowLabels(labels: readonly string[]): string[] {
  return distinctLabels(labels.map((label, i) => (label.trim() ? label : `Row ${i + 1}`)));
}

export function withDistinctRows(table: GroupedTable): GroupedTable {
  return { ...table, rowLabels: distinctRowLabels(table.rowLabels) };
}
