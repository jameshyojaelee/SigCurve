import { describe, expect, it } from 'vitest';
import {
  buildXyPlotScene, evaluateAnalysisNode, renderSceneToSvg,
  type AxisSpec, type NonlinearRegressionSpec, type XYTable,
} from '../src/index.js';

function example(
  spec: Omit<NonlinearRegressionSpec, 'kind'>,
  values: number[],
  xs = [0, 1, 2, 5, 10, 100, 1000],
  fn = (x: number) => 20 + 80 * Math.exp(-x),
) {
  const subcolumns = [0, 1, 2].map(j =>
    xs.map((x, i) => fn(x) + (((i * 7 + j * 13) % 5) - 2) * 1.5),
  );
  const table: XYTable = {
    id: 't', name: 'Curve', kind: 'xy', xValues: xs, xFormat: 'numbers',
    subcolumnFormat: 'replicates', subcolumnCount: 3, exclusions: [],
    series: [{ id: 'a', name: 'A', subcolumns }],
  };
  const result = evaluateAnalysisNode({
    id: 'n', name: 'Fit', sourceId: table.id, enabled: true,
    spec: { kind: 'nonlinear_regression', ...spec, interpolateUnknowns: { direction: 'y_from_x', values } },
  }, table);
  if (result.kind !== 'nonlinear_regression') throw new Error('Expected a fit');
  return { table, fits: [result], fit: result.fits[0]! };
}

type Point = [number, number];

// Read the serialized segments, including coordinate rounding. Never accept a missing segment.
function points(svg: string, role: string): Point[] {
  const tag = svg.match(new RegExp('<[^>]+data-role="' + role + '"[^>]*>'))?.[0];
  const coords = tag?.match(/ points="([^"]+)"/)?.[1];
  if (!coords) throw new Error('Missing ' + role);
  return coords.split(' ').map(pair => pair.split(',').map(Number) as Point);
}

function at(path: Point[], x: number) {
  for (let i = 1; i < path.length; i++) {
    const [a, y] = path[i - 1]!;
    const [b, z] = path[i]!;
    if (a !== b && Math.min(a, b) - 1e-7 <= x && x <= Math.max(a, b) + 1e-7) {
      return y + (z - y) * Math.max(0, Math.min(1, (x - a) / (b - a)));
    }
  }
  throw new Error('No exported segment covers ' + x);
}

const linear: AxisSpec = { title: 'X', scale: 'linear', min: 0, max: 10 };
const vertical: AxisSpec = { title: 'Y', scale: 'linear', min: 0, max: 120 };

function checkExport(input: ReturnType<typeof example>, xAxis = linear, yAxis = vertical,
  refs = input.fit.interpolated!) {
  const before = structuredClone(input.fits);
  const scene = buildXyPlotScene({ ...input, spec: { xAxis, yAxis } });
  const box = scene.metadata!.plotBoxMm!;
  const svg = renderSceneToSvg(scene);
  expect(input.fits).toEqual(before);
  const line = points(svg, 'fit-curve');
  const band = points(svg, 'confidence-band');
  expect(band).toHaveLength(2 * line.length);
  const upper = band.slice(0, line.length);
  const lower = band.slice(line.length).reverse();
  const fraction = (v: number, axis: AxisSpec) => {
    const scale = axis.scale === 'linear' ? (n: number) => n : Math.log;
    const t = (scale(v) - scale(axis.min!)) / (scale(axis.max!) - scale(axis.min!));
    return axis.reverse ? 1 - t : t;
  };
  const y = (v: number) => box.y + box.height * (1 - fraction(v, yAxis));
  expect(refs.length).toBeGreaterThan(0);
  for (const p of refs) {
    const x = box.x + box.width * fraction(p.input, xAxis);
    expect(Math.abs(at(line, x) - y(p.output!))).toBeLessThan(0.03);
    const hi = at(upper, x);
    const lo = at(lower, x);
    expect(Math.abs(hi - y(p.ciUpper!))).toBeLessThan(0.03);
    expect(Math.abs(lo - y(p.ciLower!))).toBeLessThan(0.03);
    const width = y(p.ciLower!) - y(p.ciUpper!);
    if (width !== 0) expect(Math.abs((lo - hi) / width - 1)).toBeLessThan(0.02);
  }
}

describe('XY exported fit geometry', () => {
  it('resolves a zoom spanning barely one stored segment', () => {
    checkExport(example({ equationId: 'one_phase_decay' }, [0, 0.23, 2, 4.05, 9.94, 10]));
  });

  it('tracks weighted band edges on a narrow Y crop', () => {
    checkExport(example({ equationId: 'one_phase_decay', weighting: '1/Y2' }, [3.91, 4.05, 5.77, 8.3]),
      linear, { ...vertical, min: 19, max: 22 });
  });

  it('resolves a band opening from zero', () => {
    checkExport(example({ equationId: 'one_site_specific' }, [0, 1 / 60, 0.23, 1.55], undefined, x => 90 * x / (1.5 + x)));
  });

  it.each(['log10', 'log2', 'ln'] as const)('matches interval widths across a %s X axis', scale => {
    const input = example({ equationId: 'agonist_4pl' }, [0.04, 0.08, 0.11, 0.2, 0.32],
      [0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30, 100], x => 10 + 90 * x ** 3 / (x ** 3 + 0.001));
    checkExport(input, { ...linear, scale, min: 0.01, max: 100 });
    checkExport(input, { ...linear, scale, min: 0.04, max: 0.32, reverse: true });
  });

  it('uses the free parameter order and requested confidence on reversed X and log Y', () => {
    const input = example({
      equationId: 'one_phase_decay', alpha: 0.1, constraints: { Plateau: { mode: 'fixed', value: 20 } },
    }, []);
    const { parameters, covarianceMatrix: cov, df } = input.fit;
    const [y0, , k] = parameters.map(p => p.value);
    expect(df).toBe(19);
    // Direct two-variable delta method with t(.95, 19), independent of interpolation.
    const refs = [0.2, 0.51, 1.31, 2.15, 3.9].map(x => {
      const a = Math.exp(-k * x);
      const b = -(y0 - 20) * x * a;
      const output = 20 + (y0 - 20) * a;
      const half = 1.729132812 * Math.sqrt(a * a * cov![0][0] + 2 * a * b * cov![0][1] + b * b * cov![1][1]);
      return { input: x, output, ciLower: output - half, ciUpper: output + half };
    });
    parameters.reverse();
    checkExport(input, { ...linear, min: 0.2, max: 3.9, reverse: true }, { ...vertical, scale: 'log10', min: 10 }, refs);
  });

  it('covers a positive log viewport below the first positive observation', () => {
    checkExport(example({ equationId: 'one_phase_decay' }, [0.05, 0.12, 0.89, 6]),
      { ...linear, scale: 'log10', min: 0.05, max: 6 });
  });

  it('keeps a nonpositive segment below the plot on log Y', () => {
    const input = example({ equationId: 'linear' }, [], [0, 2, 4, 6, 8, 10], x => 10 * x - 50);
    const scene = buildXyPlotScene({ ...input, spec: {
      xAxis: linear, yAxis: { ...vertical, scale: 'log10', min: 1, max: 100 },
    } });
    const box = scene.metadata!.plotBoxMm!;
    const line = points(renderSceneToSvg(scene), 'fit-curve');
    expect(at(line, box.x + box.width / 4)).toBeGreaterThan(box.y + box.height);
    expect(at(line, box.x + box.width * 0.8)).toBeLessThan(box.y + box.height);
  });

  it('preserves a narrow interior peak between regular samples', () => {
    checkExport(example({
      equationId: 'gaussian_peak',
      constraints: { Mean: { mode: 'fixed', value: 8.4 }, SD: { mode: 'fixed', value: 0.06 } },
    }, [8.36, 8.4, 8.46], [0, 8.3, 8.35, 8.4, 8.45, 8.5, 1000],
    x => 90 * Math.exp(-0.5 * ((x - 8.4) / 0.06) ** 2)), { ...linear, max: 1000 });
  });

  it('retains precise SVG coordinates on a steep full-range curve', () => {
    checkExport(example({ equationId: 'one_site_specific' }, [1 / 60, 0.05, 0.1, 0.35, 1.2, 2.5, 10],
      undefined, x => 90 * x / (1.5 + x)), { ...linear, max: 1000 });
  });

  it('resolves the steep band after rounding to the 0.001 pt grid used by PDF and EPS', () => {
    const input = example({ equationId: 'one_site_specific' }, [1 / 60, 0.2, 0.4],
      undefined, x => 90 * x / (1.5 + x));
    const scene = buildXyPlotScene({ ...input, spec: {
      xAxis: { ...linear, max: 1250 }, yAxis: { ...vertical, min: -25, max: 100 },
    } });
    const box = scene.metadata!.plotBoxMm!;
    const band = scene.layers.flatMap(layer => layer.nodes).find(n => n.dataAttr?.role === 'confidence-band');
    if (band?.kind !== 'polygon') throw new Error('Missing confidence band');
    const step = 25.4 / 72000;
    const round = (v: number) => Math.round(v / step) * step;
    const path = band.points.map(([x, y]): Point => [round(x), scene.heightMm - round(scene.heightMm - y)]);
    for (const p of input.fit.interpolated!) {
      const x = box.x + box.width * p.input / 1250;
      const width = at(path.slice(path.length / 2), x) - at(path.slice(0, path.length / 2), x);
      expect(Math.abs(width / ((p.ciUpper! - p.ciLower!) * box.height / 125) - 1)).toBeLessThan(0.02);
    }
  });

  it('restricts a log fit to its own series even if the table extends farther', () => {
    const input = example({ equationId: 'one_phase_decay' }, [1, 3, 10], [1, 2, 3, 5, 7, 10]);
    input.table.xValues.push(1000);
    for (const sub of input.table.series[0].subcolumns) sub.push(null);
    const scene = buildXyPlotScene({ ...input, spec: { xAxis: { ...linear, scale: 'log10', min: 1, max: 1000 } } });
    const box = scene.metadata!.plotBoxMm!;
    const svg = renderSceneToSvg(scene);
    for (const role of ['fit-curve', 'confidence-band']) {
      expect(Math.max(...points(svg, role).map(p => p[0]))).toBeCloseTo(box.x + box.width / 3, 5);
    }
  });

  it('keeps legacy band offsets without a usable covariance and respects the band switch', () => {
    const input = example({ equationId: 'one_phase_decay' }, [2]);
    input.fit.covarianceMatrix = [[1]];
    for (const p of input.fit.curvePoints) {
      p.ciLower = p.y - 1;
      p.ciUpper = p.y + 2;
    }
    const spec = { xAxis: linear, yAxis: vertical };
    const scene = buildXyPlotScene({ ...input, spec });
    const svg = renderSceneToSvg(scene);
    const box = scene.metadata!.plotBoxMm!;
    const x = box.x + box.width / 5;
    const line = points(svg, 'fit-curve');
    const band = points(svg, 'confidence-band');
    expect(at(line, x) - at(band.slice(0, line.length), x)).toBeCloseTo(2 * box.height / 120, 2);
    expect(at(band.slice(line.length), x) - at(line, x)).toBeCloseTo(box.height / 120, 2);
    const hidden = buildXyPlotScene({ ...input, spec: { ...spec, showConfidenceBands: false } });
    expect(renderSceneToSvg(hidden)).not.toContain('data-role="confidence-band"');
  });

  it('does not extend the fitted series into a disjoint viewport', () => {
    const input = example({ equationId: 'one_phase_decay' }, [2]);
    const scene = buildXyPlotScene({ ...input, spec: { xAxis: { ...linear, min: 1001, max: 1100 } } });
    expect(renderSceneToSvg(scene)).not.toMatch(/data-role="(fit-curve|confidence-band)"/);
  });

  it('does not synthesize bands when stored results have none', () => {
    const input = example({ equationId: 'one_phase_decay' }, []);
    input.fit.curvePoints = input.fit.curvePoints.map(({ x, y }) => ({ x, y }));
    const svg = renderSceneToSvg(buildXyPlotScene({ ...input, spec: { xAxis: linear, yAxis: vertical } }));
    expect(points(svg, 'fit-curve').length).toBeGreaterThan(2);
    expect(svg).not.toContain('data-role="confidence-band"');
  });
});
