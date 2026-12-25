import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { previewImportFile } from '../src/store/importers';
import { writeOsiHandoffToDesktopVault } from '../src/store/desktopBridge';

const origWindow = (globalThis as Record<string, unknown>).window;

afterEach(() => {
  if (origWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = origWindow;
  }
});

describe('Loop 13 Web Importers, Desktop Vault Bridge & Security Policy', () => {
  it('P1-SC-14-1: promotes snake_case OSI headers (sample_id, donor_id, unit_id, sample_name) to rowTitles without fake null columns', () => {
    for (const [header, expectMatched] of [
      ['sample_id', false],
      ['sample_name', false],
      ['donor_id', true],
      ['unit_id', true],
    ] as const) {
      const csv = `${header},Control,Treated\nS1,10.5,20.5\nS2,12.0,22.0\nS3,11.0,21.0\n`;
      const preview = previewImportFile(`${header}.csv`, csv);
      expect(preview.detectedFormat).toBe('csv');
      const tbl = preview.tables[0]!;
      expect(tbl.kind).toBe('column');
      if (tbl.kind === 'column') {
        expect(tbl.rowTitles).toEqual(['S1', 'S2', 'S3']);
        expect(Boolean(tbl.matchedRows)).toBe(expectMatched);
        expect(tbl.columns.map((c) => c.name)).toEqual(['Control', 'Treated']);
        expect(tbl.columns[0]!.values).toEqual([10.5, 12, 11]);
        expect(tbl.columns[1]!.values).toEqual([20.5, 22, 21]);
      }
    }
  });

  it('P1-SC-14-1: promotes unique integer donor/subject IDs in col 0 into rowTitles + matchedRows', () => {
    const csv = 'donor,Control,Treated\n1,10,20\n2,12,24\n3,11,22\n';
    const preview = previewImportFile('numeric-donors.csv', csv);
    expect(preview.detectedFormat).toBe('csv');
    const tbl = preview.tables[0]!;
    expect(tbl.kind).toBe('column');
    if (tbl.kind === 'column') {
      expect(tbl.rowTitles).toEqual(['1', '2', '3']);
      expect(tbl.matchedRows).toBe(true);
      expect(tbl.columns.map((c) => c.name)).toEqual(['Control', 'Treated']);
      expect(tbl.columns[0]!.values).toEqual([10, 12, 11]);
      expect(tbl.columns[1]!.values).toEqual([20, 24, 22]);
    }
  });

  it('P1-4: writeOsiHandoffToDesktopVault forwards rawInputSha256s to Tauri command', async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      return {
        artifactId: '01950000-0000-7000-8000-000000000001',
        envelopePath: 'Handoff/01950000-0000-7000-8000-000000000001/envelope.json',
        payloadPath: 'Handoff/01950000-0000-7000-8000-000000000001/payload/fig1.svg',
        rawSha256: 'd'.repeat(64),
        createdAtIso: '2026-12-25T13:15:00Z',
      };
    });

    (globalThis as Record<string, unknown>).window = {
      __TAURI__: { core: { invoke } },
    };

    const upstreamDigests = ['a'.repeat(64), 'b'.repeat(64)];
    await writeOsiHandoffToDesktopVault({
      toApp: 'figsmith',
      payloadContract: 'osi.panel.svg/1',
      mimeType: 'image/svg+xml',
      label: 'Clean Panel Label',
      fileName: 'fig1.svg',
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      rawInputSha256s: upstreamDigests,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.cmd).toBe('write_osi_handoff_to_vault');
    const sentInput = (calls[0]!.args as { input: Record<string, unknown> }).input;
    expect(sentInput.rawInputSha256s).toEqual(upstreamDigests);
  });

  it('P2: SECURITY.md exists at repo root and workspaceStore sanitizes standalone desktop handoff labels', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const secPath = path.join(repoRoot, 'SECURITY.md');
    expect(fs.existsSync(secPath)).toBe(true);
    const secText = fs.readFileSync(secPath, 'utf8');
    expect(secText).toContain('Reporting a Vulnerability');

    const storePath = path.join(repoRoot, 'apps/web/src/store/workspaceStore.tsx');
    const storeSrc = fs.readFileSync(storePath, 'utf8');
    expect(storeSrc).toContain('extractWorkspaceRawInputSha256s(ws.metadata)');
    // Standalone desktop branch must pass sanitized cleanLabel and upstreamRawInputSha256s
    expect(storeSrc).toMatch(/writeOsiHandoffToDesktopVault\(\{[\s\S]*?label:\s*cleanLabel,[\s\S]*?rawInputSha256s:\s*upstreamRawInputSha256s/);
  });
});
