import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../src/App';
import { DataGrid } from '../src/components/DataGrid';
import { StudioProvider } from '../src/store/workspaceStore';
import {
  consumeOsiHandoff,
  createOsiHandoff,
  detectAgentConfigs,
  detectLocalAiClis,
  invokeDesktop,
  isDesktopRuntime,
  isOsiMobileHost,
  isStandaloneDesktopRuntime,
  pickOsiFiles,
  uint8ToBase64,
  type OsiHostContext,
} from '../src/store/desktopBridge';
import { saveGeneratedFile } from '../src/store/importers';
import { buildStudioFixture } from '../src/store/fixtures';

const origWindow = (globalThis as Record<string, unknown>).window;

function installMockHost(options?: {
  osiMobile?: boolean;
  invokeImpl?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}) {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (options?.invokeImpl) return options.invokeImpl(cmd, args);
    return undefined;
  });

  const openStudio = vi.fn(async () => {});
  const returnToHub = vi.fn();

  const mockWin: Record<string, unknown> = {
    location: { search: '', hash: '', pathname: '/studios/sigcurve/index.html', hostname: 'localhost' },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    __TAURI__: {
      core: { invoke },
      event: { listen: vi.fn(async () => () => {}) },
    },
  };

  if (options?.osiMobile) {
    const host: OsiHostContext = {
      schemaVersion: 1,
      hostVersion: '0.1.0',
      platform: 'ipados',
      studioSlug: 'sigcurve',
      vaultRoot: 'OSI-Vault',
      safeAreaInsets: { top: 24, right: 0, bottom: 20, left: 0 },
      applePencilConnected: true,
      pendingOpenFile: null,
      pendingHandoffId: null,
      returnToHub,
      openStudio,
    };
    mockWin.__OSI_HOST__ = host;
  }

  (globalThis as Record<string, unknown>).window = mockWin;
  return { calls, invoke, openStudio, returnToHub, mockWin };
}

afterEach(() => {
  if (origWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = origWindow;
  }
});

describe('SigCurve OpenScienceInfra-iOS Studio Module', () => {
  it('auto-prefixes studio commands with plugin:sigcurve| under OSI mobile host and leaves desktop unprefixed', async () => {
    const desktop = installMockHost({ osiMobile: false });
    expect(isDesktopRuntime()).toBe(true);
    expect(isOsiMobileHost()).toBe(false);
    expect(isStandaloneDesktopRuntime()).toBe(true);

    await invokeDesktop('get_strict_offline');
    await invokeDesktop('vault_list_files');
    expect(desktop.calls.map((c) => c.cmd)).toEqual(['get_strict_offline', 'vault_list_files']);

    const mobile = installMockHost({ osiMobile: true });
    expect(isDesktopRuntime()).toBe(true);
    expect(isOsiMobileHost()).toBe(true);
    expect(isStandaloneDesktopRuntime()).toBe(false);

    await invokeDesktop('get_strict_offline');
    await invokeDesktop('vault_list_files');
    await invokeDesktop('llm_api_request', { req: { url: 'https://api.anthropic.com/v1/messages' } });
    await invokeDesktop('plugin:osi-platform|trigger_haptic', { style: 'light' });

    expect(mobile.calls.map((c) => c.cmd)).toEqual([
      'plugin:sigcurve|get_strict_offline',
      'plugin:sigcurve|vault_list_files',
      'plugin:sigcurve|llm_api_request',
      'plugin:osi-platform|trigger_haptic',
    ]);

    // Desktop-only local CLI / Agent Hub commands cleanly return empty under OSI mobile host
    expect(await detectAgentConfigs()).toEqual([]);
    expect(await detectLocalAiClis()).toEqual([]);
  });

  it('routes saveGeneratedFile exports through plugin:osi-platform|save_or_share_file on OSI mobile', async () => {
    const mobile = installMockHost({
      osiMobile: true,
      invokeImpl: async (cmd) => {
        if (cmd === 'plugin:osi-platform|save_or_share_file') {
          return { path: '/OSI-Vault/Stats/figure.pdf', shared: true };
        }
        return undefined;
      },
    });

    const outcome = await saveGeneratedFile(
      'ic50-curve.pdf',
      async () => new TextEncoder().encode('%PDF-1.4\n'),
      'application/pdf',
    );
    expect(outcome).toBe('saved');
    expect(mobile.calls).toHaveLength(1);
    expect(mobile.calls[0]!.cmd).toBe('plugin:osi-platform|save_or_share_file');
    expect(mobile.calls[0]!.args).toMatchObject({
      suggestedName: 'ic50-curve.pdf',
      mimeType: 'application/pdf',
    });
  });

  it('supports pickOsiFiles, consumeOsiHandoff, and createOsiHandoff over plugin:osi-platform', async () => {
    const csvBytes = new TextEncoder().encode('Control,Treated\n10.2,24.5\n11.1,26.1\n');
    const mobile = installMockHost({
      osiMobile: true,
      invokeImpl: async (cmd, args) => {
        if (cmd === 'plugin:osi-platform|pick_files') {
          return [{ path: '/OSI-Vault/Stats/plate.csv', name: 'plate.csv', extension: 'csv', sizeBytes: 32 }];
        }
        if (cmd === 'plugin:osi-platform|consume_handoff') {
          return {
            payload: {
              handoffId: args?.handoffId,
              fromStudio: 'pixelogy',
              toStudio: 'sigcurve',
              mimeType: 'text/csv',
              label: 'Pixelogy Band Intensity',
              fileName: 'pixelogy.csv',
              filePath: '/OSI-Vault/Handoff/ho-1/pixelogy.csv',
              createdAtIso: '2026-12-22T00:00:00Z',
            },
            bytesBase64: uint8ToBase64(csvBytes),
          };
        }
        if (cmd === 'plugin:osi-platform|create_handoff') {
          return {
            handoffId: 'ho-figsmith-42',
            fromStudio: 'sigcurve',
            toStudio: 'figsmith',
            mimeType: 'image/svg+xml',
            label: 'IC50 Curve',
            fileName: 'ic50-curve.svg',
            filePath: '/OSI-Vault/Handoff/ho-figsmith-42/ic50-curve.svg',
            createdAtIso: '2026-12-22T00:00:00Z',
          };
        }
        return undefined;
      },
    });

    const picked = await pickOsiFiles(['pzfx', 'csv']);
    expect(picked[0]?.name).toBe('plate.csv');

    const incoming = await consumeOsiHandoff('ho-1');
    expect(incoming.payload.fromStudio).toBe('pixelogy');
    expect(new TextDecoder().decode(incoming.bytes)).toContain('Control,Treated');

    const outgoing = await createOsiHandoff({
      fromStudio: 'sigcurve',
      toStudio: 'figsmith',
      mimeType: 'image/svg+xml',
      label: 'IC50 Curve',
      fileName: 'ic50-curve.svg',
      bytes: new TextEncoder().encode('<svg/>'),
    });
    expect(outgoing.handoffId).toBe('ho-figsmith-42');
    expect(mobile.calls.map((c) => c.cmd)).toEqual([
      'plugin:osi-platform|pick_files',
      'plugin:osi-platform|consume_handoff',
      'plugin:osi-platform|create_handoff',
    ]);
  });

  it('renders MobileHostBar and decimal inputMode under window.__OSI_HOST__ and hides desktop-only chrome', () => {
    installMockHost({ osiMobile: true });
    const ws = buildStudioFixture('dose-response-4pl');
    const html = renderToStaticMarkup(<App initialWorkspace={ws} />);

    expect(html).toContain('data-testid="osi-mobile-host-bar"');
    expect(html).toContain('← Hub');
    expect(html).toContain('Send to FigSmith');
    expect(html).toContain('Share');
    expect(html).toContain('osi-mobile-shell');
    expect(html).not.toContain('data-testid="toolbar-update-pill"');
    expect(html).not.toContain('data-testid="toolbar-agent-btn"');

    // DataGrid renders numeric formula/cell inputs with HTML inputmode="decimal"
    const gridHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <DataGrid table={ws.tables[0]!} />
      </StudioProvider>,
    );
    expect(gridHtml).toMatch(/inputmode="decimal"/i);
    expect(gridHtml).toContain('height:44px');

    // Desktop / Web mode must NOT render the OSI mobile host bar
    installMockHost({ osiMobile: false });
    const desktopHtml = renderToStaticMarkup(<App initialWorkspace={ws} />);
    expect(desktopHtml).not.toContain('data-testid="osi-mobile-host-bar"');
    expect(desktopHtml).not.toContain('osi-mobile-shell');
  });
});
