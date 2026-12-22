import { describe, expect, it } from 'vitest';
import { buildColumnPlotScene, renderSceneToSvg } from '@sigcurve/stat-core';
import { auditPublicationSvg, rasterizeScene } from '../src/index.js';

describe('Off-scale bar marker in exports', () => {
  it('is present in SVG and visible in raster output, even on a black bar', () => {
    const scene = buildColumnPlotScene({
      table: {
        kind: 'column', id: 'boxes', name: 'Box weight', exclusions: [],
        columns: [{ id: 'large', name: 'Large', values: [13, 14, 15], color: '#000000' }],
      },
      spec: {
        representation: 'bar_only',
        yAxis: { title: 'Weight', min: 0, max: 10, scale: 'linear', showGrid: false },
      },
    });
    const svg = renderSceneToSvg(scene);
    expect(svg).toContain('data-role="off-scale-bar"');
    expect(auditPublicationSvg(svg).valid).toBe(true);

    const withMarker = rasterizeScene(scene, { dpi: 150 });
    const without = rasterizeScene(
      {
        ...scene,
        layers: scene.layers.map((l) => ({
          ...l, nodes: l.nodes.filter((n) => n.dataAttr?.role !== 'off-scale-bar'),
        })),
      },
      { dpi: 150 },
    );
    let changed = 0;
    for (let i = 0; i < withMarker.rgba.length; i += 4) {
      if (Math.abs(withMarker.rgba[i]! - without.rgba[i]!) > 100) changed++;
    }
    expect(changed).toBeGreaterThan(20);
  });
});
