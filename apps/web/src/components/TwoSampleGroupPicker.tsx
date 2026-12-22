import { resolveTwoSampleGroupIndices, type DataTable, type TwoSampleTestSpec } from '@sigcurve/stat-core';

export type TwoSampleSide = 'A' | 'B';

export interface TwoSampleGroupOption {
  id: string;
  label: string;
}

/** The groups the two-sample engine can compare in this table, in engine order. */
export function listTwoSampleGroups(table: DataTable | undefined): TwoSampleGroupOption[] {
  let groups: readonly { id: string; name: string }[];
  switch (table?.kind) {
    case 'column':
      groups = table.columns;
      break;
    case 'multiple_variables':
      groups = table.columns.filter((c) => c.kind === 'numeric');
      break;
    case 'grouped':
    case 'nested':
      groups = table.groups;
      break;
    case 'xy':
      groups = table.series;
      break;
    default:
      return [];
  }
  const names = groups.map((g) => g.name.trim() || 'Untitled');
  const hasRepeats = new Set(names).size < names.length;
  return groups.map((g, i) => ({ id: g.id, label: hasRepeats ? `${i + 1}. ${names[i]}` : names[i]! }));
}

/**
 * IDs to show in the selectors. A stored ID is returned as is, even when it is no longer in the
 * table. An unset side shows the group the engine falls back to.
 */
export function shownTwoSampleGroupIds(
  groups: readonly TwoSampleGroupOption[],
  { groupAId, groupBId }: Pick<TwoSampleTestSpec, 'groupAId' | 'groupBId'>,
): Record<TwoSampleSide, string> {
  const a = groupAId || (groups.find((g) => g.id !== groupBId)?.id ?? '');
  const b = groupBId || (groups.find((g) => g.id !== a)?.id ?? '');
  return { A: a, B: b };
}

/**
 * Store one choice together with the partner on screen, so reordering columns cannot later change
 * the comparison. Returns the same spec when the choice would compare a group with itself.
 */
export function chooseTwoSampleGroup(
  spec: TwoSampleTestSpec,
  groups: readonly TwoSampleGroupOption[],
  side: TwoSampleSide,
  id: string,
): TwoSampleTestSpec {
  const shown = { ...shownTwoSampleGroupIds(groups, spec), [side]: id };
  if (!groups.some((g) => g.id === id) || shown.A === shown.B) return spec;
  return { ...spec, groupAId: shown.A || undefined, groupBId: shown.B || undefined };
}

/** Why this pair cannot be tested, in words for the reader. Null when the pair is usable. */
export function describeTwoSampleGroupProblem(
  groups: readonly TwoSampleGroupOption[],
  spec: Pick<TwoSampleTestSpec, 'groupAId' | 'groupBId'>,
): string | null {
  const isMissing = (id: string | undefined) => Boolean(id) && !groups.some((g) => g.id === id);
  const missing = [
    ...(isMissing(spec.groupAId) ? ['Group A'] : []),
    ...(isMissing(spec.groupBId) ? ['Group B'] : []),
  ];
  if (missing.length > 0) {
    return `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} no longer in this table. Choose another group.`;
  }
  if (groups.length < 2) return 'This table needs at least two groups to compare.';
  if (spec.groupAId && spec.groupAId === spec.groupBId) {
    return 'Group A and Group B are the same. Choose two different groups.';
  }
  const pair = resolveTwoSampleGroupIndices(groups, spec);
  return 'error' in pair ? `${pair.error}.` : null;
}

export function TwoSampleGroupPicker({
  spec,
  groups,
  onChange,
}: {
  spec: TwoSampleTestSpec;
  groups: readonly TwoSampleGroupOption[];
  onChange: (next: TwoSampleTestSpec, description: string) => void;
}) {
  if (groups.length === 0) return null;
  const shown = shownTwoSampleGroupIds(groups, spec);
  const problem = describeTwoSampleGroupProblem(groups, spec);

  const renderSelect = (side: TwoSampleSide) => {
    const value = shown[side];
    const partner = shown[side === 'A' ? 'B' : 'A'];
    const isListed = groups.some((g) => g.id === value);
    return (
      <label className="sc-row" style={{ gap: 6 }}>
        <span className="sc-field-label">Group {side}</span>
        <select
          className="sc-select"
          aria-label={`Group ${side}`}
          style={{ maxWidth: 180 }}
          data-testid={`two-sample-group-${side.toLowerCase()}`}
          aria-invalid={!isListed || value === partner}
          aria-describedby={problem ? 'two-sample-group-problem' : undefined}
          value={value}
          onChange={(e) => {
            const group = groups.find((g) => g.id === e.target.value);
            if (!group) return;
            const next = chooseTwoSampleGroup(spec, groups, side, group.id);
            if (next !== spec) onChange(next, `Set comparison group ${side} to ${group.label}`);
          }}
        >
          {!isListed && (
            <option value={value} disabled>
              {value ? `Missing group (${value})` : 'Choose a group'}
            </option>
          )}
          {groups.map((g, i) => (
            <option key={`${i}-${g.id}`} value={g.id} disabled={g.id === partner}>
              {g.label}
            </option>
          ))}
        </select>
      </label>
    );
  };

  return (
    <div
      className="sc-row"
      role="group"
      aria-label="Groups to compare"
      data-testid="two-sample-group-picker"
      style={{ gap: 8, flexWrap: 'wrap' }}
    >
      {renderSelect('A')}
      <button
        type="button"
        className="sc-btn sc-btn-sm"
        disabled={Boolean(problem)}
        aria-label="Swap comparison groups"
        onClick={() => onChange({ ...spec, groupAId: shown.B, groupBId: shown.A }, 'Swap comparison groups')}
      >
        Swap
      </button>
      {renderSelect('B')}
      {problem && (
        <span
          id="two-sample-group-problem"
          role="alert"
          data-testid="two-sample-group-problem"
          style={{ color: 'var(--amber)', fontSize: 12 }}
        >
          {problem}
        </span>
      )}
    </div>
  );
}
