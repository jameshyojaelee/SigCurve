/**
 * Subscript / superscript markup for axis titles, plot titles and labels.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Only explicit markup converts: `_{...}`, `^{...}`, `<sub>...</sub>`, `<sup>...</sup>`.
 * Unbraced underscores (`Group_1`, `snake_case`) are always literal, `\_` / `\^` escape the
 * markup characters, and malformed, nested-outer or multi-line markup stays literal text.
 */

export type RichTextRunKind = 'plain' | 'sub' | 'sup';

export interface RichTextRun {
  kind: RichTextRunKind;
  text: string;
}

/** Sub/sup font size as a fraction of the base font size. */
export const RICH_TEXT_SCRIPT_SCALE = 0.72;
/** Baseline offset (+y is down) as a fraction of the base font size. */
export const RICH_TEXT_BASELINE_OFFSET: Readonly<Record<RichTextRunKind, number>> = {
  plain: 0,
  sub: 0.26,
  sup: -0.34,
};

/** A source slice; concatenating every `raw` reproduces the input exactly. */
export interface RichTextToken extends RichTextRun {
  raw: string;
  /** True when `raw` is markup that must not be split (sub/sup group or escape pair). */
  atomic: boolean;
}

const MAYBE_MARKUP = /[_^]\{|\\[_^]|<su[bp]>/i;

const unescapeMarkup = (s: string): string => s.replace(/\\([_^])/g, '$1');

/** Split `input` into indivisible markup tokens and the plain text between them. */
export function tokenizeRichText(input: string): RichTextToken[] {
  if (!input) return [];
  const plain = (raw: string): RichTextToken => ({ kind: 'plain', text: raw, raw, atomic: false });
  if (!MAYBE_MARKUP.test(input)) return [plain(input)];

  // Alternatives: escape pair | braced group | HTML-style tag. Group bodies exclude any further
  // opener, so an unclosed `_{` never swallows a later valid group and scanning stays linear.
  const re =
    /\\([_^])|([_^])\{([^{}\n]*)\}|<(sub|sup)>((?:(?!<\/?su[bp]>)[^\n])*)<\/\4>/gi;
  const tokens: RichTextToken[] = [];
  let last = 0;
  for (let m = re.exec(input); m !== null; m = re.exec(input)) {
    if (m.index > last) tokens.push(plain(input.slice(last, m.index)));
    const raw = m[0];
    if (m[1] !== undefined) {
      tokens.push({ kind: 'plain', text: m[1], raw, atomic: true });
    } else {
      const isSub = m[2] !== undefined ? m[2] === '_' : m[4].toLowerCase() === 'sub';
      tokens.push({
        kind: isSub ? 'sub' : 'sup',
        text: unescapeMarkup(m[3] ?? m[5]),
        raw,
        atomic: true,
      });
    }
    last = m.index + raw.length;
  }
  if (last < input.length) tokens.push(plain(input.slice(last)));
  return tokens;
}

/** Parse markup into runs: adjacent runs of the same kind are merged and empty runs omitted. */
export function parseRichTextRuns(input: string): RichTextRun[] {
  const runs: RichTextRun[] = [];
  for (const { kind, text } of tokenizeRichText(input)) {
    if (!text) continue;
    const prev = runs[runs.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else runs.push({ kind, text });
  }
  return runs;
}

/** True iff `input` renders at least one subscript or superscript run. */
export function hasRichTextMarkup(input: string): boolean {
  return parseRichTextRuns(input).some((r) => r.kind !== 'plain');
}

/** Visible text with all markup removed (`OD_{600} (AU)` -> `OD600 (AU)`). */
export function stripRichTextMarkup(input: string): string {
  return parseRichTextRuns(input)
    .map((r) => r.text)
    .join('');
}
