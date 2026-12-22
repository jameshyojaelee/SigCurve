import { describe, expect, it } from 'vitest';
import {
  computeTitleLayout,
  DEFAULT_TYPOGRAPHY,
  estimateTextWidthMm,
  hasRichTextMarkup,
  parseRichTextRuns,
  renderSceneToSvg,
  stripRichTextMarkup,
  wrapTextToWidthMm,
  type SceneDocument,
  type SceneTextNode,
  type SvgRenderOptions,
} from '../src/index.js';

const PT_TO_MM = 25.4 / 72;

function renderText(node: Partial<SceneTextNode>, options: SvgRenderOptions = {}): string {
  const doc: SceneDocument = {
    widthMm: 80,
    heightMm: 60,
    layers: [
      {
        id: 'axes',
        nodes: [{ kind: 'text', x: 10, y: 20, text: '', fontSizePt: 10, ...node } as SceneTextNode],
      },
    ],
  };
  const m = /<text\b[\s\S]*<\/text>/.exec(renderSceneToSvg(doc, options));
  if (!m) throw new Error('no <text> element rendered');
  return m[0];
}

const dyValues = (svg: string): number[] =>
  [...svg.matchAll(/ dy="(-?[\d.]+)(?:pt)?"/g)].map((m) => Number(m[1]));

describe('parseRichTextRuns', () => {
  it.each([
    ['OD_{600}', [['plain', 'OD'], ['sub', '600']]],
    ['IC_{50} (nM)', [['plain', 'IC'], ['sub', '50'], ['plain', ' (nM)']]],
    ['10^{-6} M', [['plain', '10'], ['sup', '-6'], ['plain', ' M']]],
    ['Ca_{2}^{2+} (mM)', [['plain', 'Ca'], ['sub', '2'], ['sup', '2+'], ['plain', ' (mM)']]],
    ['OD<sub>600</sub>', [['plain', 'OD'], ['sub', '600']]],
    ['m<sup>2</sup>', [['plain', 'm'], ['sup', '2']]],
    ['A<SUB>1</Sub><sup>2</sup>', [['plain', 'A'], ['sub', '1'], ['sup', '2']]],
    ['<sub>a</sub>b<sub>c</sub>', [['sub', 'a'], ['plain', 'b'], ['sub', 'c']]],
    ['x_{a}<sub>b</sub>', [['plain', 'x'], ['sub', 'ab']]],
    ['x_{}y', [['plain', 'xy']]],
  ])('parses %s', (input, expected) => {
    expect(parseRichTextRuns(input)).toEqual(expected.map(([kind, text]) => ({ kind, text })));
    expect(stripRichTextMarkup(input)).toBe(expected.map(([, text]) => text).join(''));
  });

  it('handles empty and plain input', () => {
    expect(parseRichTextRuns('')).toEqual([]);
    expect(parseRichTextRuns('plain')).toEqual([{ kind: 'plain', text: 'plain' }]);
    expect(stripRichTextMarkup('OD_{600} (AU)')).toBe('OD600 (AU)');
  });

  it.each([
    'Group_1_Control',
    'Control_A',
    'x^2',
    'p < 0.05',
    'OD_{600',
    '10^{-6',
    '_{',
    '^{',
    'a}b',
    'OD<sub>600',
    '<sub>x</sup>',
    'OD_{6\n00}',
  ])('keeps %j literal', (input) => {
    expect(parseRichTextRuns(input)).toEqual([{ kind: 'plain', text: input }]);
    expect(hasRichTextMarkup(input)).toBe(false);
  });

  it('does not let an unclosed group swallow a later valid one', () => {
    expect(parseRichTextRuns('OD_{600 CO_{2}')).toEqual([
      { kind: 'plain', text: 'OD_{600 CO' },
      { kind: 'sub', text: '2' },
    ]);
  });

  it('unescapes \\_ and \\^ to literals', () => {
    expect(parseRichTextRuns('a\\_{b} \\^{c}')).toEqual([{ kind: 'plain', text: 'a_{b} ^{c}' }]);
    expect(parseRichTextRuns('x_{a\\_b}')[1]).toEqual({ kind: 'sub', text: 'a_b' });
  });

  it('stays fast on pathological unclosed input', () => {
    const t0 = performance.now();
    for (const s of ['_{', '^{a', '<sub>', '<sub>a</sup>']) {
      expect(hasRichTextMarkup(s.repeat(20_000))).toBe(false);
    }
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('SVG rendering', () => {
  it('leaves plain text output unchanged', () => {
    expect(renderText({ text: 'Group_1_Control <a & b>' })).toBe(
      '<text x="10" y="20" font-family="Arial, Helvetica, sans-serif" font-size="3.528" fill="#111114">Group_1_Control &lt;a &amp; b&gt;</text>',
    );
  });

  it('drops the backslash from escaped-only text', () => {
    expect(renderText({ text: 'OD\\_{600}' })).toContain('>OD_{600}</text>');
  });

  it('emits exact offsets and sizes in pt mode', () => {
    expect(renderText({ text: 'Ca_{2}^{2+} (mM)' }, { fontSizeMode: 'pt' })).toContain(
      '><tspan>Ca</tspan>' +
        '<tspan dy="2.6pt" font-size="7.2pt">2</tspan>' +
        '<tspan dy="-6pt" font-size="7.2pt">2+</tspan>' +
        '<tspan dy="3.4pt"> (mM)</tspan></text>',
    );
  });

  it('emits unitless mm offsets by default', () => {
    const base = 10 * PT_TO_MM;
    const svg = renderText({ text: 'OD_{600} (AU)' });
    const [down, up] = dyValues(svg);
    expect(down).toBeCloseTo(0.26 * base, 3);
    expect(up).toBeCloseTo(-0.26 * base, 3);
    expect(svg).toContain(`font-size="${(0.72 * base).toFixed(2)}"`);
  });

  it.each([5.3, 6, 7, 8, 9.7])('returns exactly to the baseline at %s pt', (fontSizePt) => {
    const dys = dyValues(renderText({ text: 'a_{b}^{c}d^{e}_{f}g', fontSizePt }));
    expect(dys).toHaveLength(6);
    expect(dys[0] + dys[1] + dys[2]).toBeCloseTo(0, 9);
    expect(dys.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 9);
  });

  it('escapes XML inside runs', () => {
    expect(renderText({ text: 'OD_{<600&>}' })).toMatch(/<tspan [^>]*>&lt;600&amp;&gt;<\/tspan>/);
  });

  it('keeps a rotated Y-axis title in one <text> with no inter-tspan whitespace', () => {
    const svg = renderText({
      text: 'OD_{600} (AU)',
      rotateDeg: -90,
      textAnchor: 'middle',
      dominantBaseline: 'central',
    });
    expect(svg.match(/<text\b/g)).toHaveLength(1);
    expect(svg).toContain('transform="rotate(-90 10 20)"');
    expect(svg).not.toMatch(/<\/tspan>\s+/);
    expect(svg.replace(/<[^>]+>/g, '')).toBe('OD600 (AU)');
  });
});

describe('layout', () => {
  it('sums run widths at their rendered size and ignores markup characters', () => {
    const expected =
      estimateTextWidthMm('OD', 8, true) +
      estimateTextWidthMm('600', 8 * 0.72, true) +
      estimateTextWidthMm(' (AU)', 8, true);
    expect(estimateTextWidthMm('OD_{600} (AU)', 8, true)).toBeCloseTo(expected, 10);
    expect(estimateTextWidthMm('OD<sub>600</sub> (AU)', 8, true)).toBeCloseTo(expected, 10);
    expect(estimateTextWidthMm('Group_1', 8)).toBeCloseTo(
      (0.68 + 0.34 + 4 * 0.55 + 0.34) * 8 * PT_TO_MM,
      10,
    );
  });

  it.each(['Rate_{max obs value}', 'Rate^{max obs value}', 'Rate<sub>max obs value</sub>'])(
    'never splits %s when wrapping',
    (token) => {
      const text = `Normalized ${token} of substrate turnover`;
      for (let w = 6; w <= 60; w += 2) {
        const lines = wrapTextToWidthMm(text, 8, w, { maxLines: 20, ellipsis: false });
        expect(lines.filter((l) => l.includes(token))).toHaveLength(1);
        expect(lines.join(' ')).toBe(text);
      }
    },
  );

  it('never cuts through markup when adding an ellipsis', () => {
    const text = 'AB_{1234567890}^{abcdef} CD<sup>99999999</sup> tail';
    for (let w = 6; w <= 40; w += 0.5) {
      for (const line of wrapTextToWidthMm(text, 8, w, { maxLines: 1 })) {
        expect(stripRichTextMarkup(line)).not.toMatch(/[_^{}<>]/);
      }
    }
  });

  it('wraps and truncates plain text as before', () => {
    expect(wrapTextToWidthMm('alpha  beta gamma', 8, 12)).toEqual(['alpha', 'beta', 'gamma']);
    expect(wrapTextToWidthMm('Supercalifragilistic', 8, 10)).toEqual(['Super…']);
  });

  it('fits a rich title on one line when only its raw markup would overflow', () => {
    const title = 'A<sub>1</sub>B<sub>2</sub>C<sub>3</sub>D<sub>4</sub>';
    expect(computeTitleLayout(title, 57, DEFAULT_TYPOGRAPHY)).toMatchObject({
      lines: [title],
      fontSizePt: DEFAULT_TYPOGRAPHY.titleSizePt,
    });
  });
});
