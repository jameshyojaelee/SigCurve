import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../src/App';
import {
  buildOsiUpdateCheckUrl,
  checkForUpdates,
  compareSemver,
  GITHUB_LATEST_RELEASE_API_URL,
  isNewerVersion,
  isUpdateDismissed,
  parseGitHubReleasePayload,
  parseSemver,
  readCheckUpdatesOnStartup,
  readDismissedUpdateVersion,
  recordUpdateCheckTimestamp,
  sanitizeReleaseUrl,
  shouldRunScheduledUpdateCheck,
  SIGCURVE_APP_VERSION,
  SIGCURVE_DOWNLOAD_PAGE_URL,
  SIGCURVE_RELEASES_PAGE_URL,
  STORAGE_LAST_UPDATE_CHECK_AT_KEY,
  UPDATE_CHECK_COOLDOWN_MS,
  writeCheckUpdatesOnStartup,
  writeDismissedUpdateVersion,
  type StorageLike,
} from '../src/store/updateChecker';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('SigCurve Update Checker — SemVer, Offline Guard & Privacy', () => {
  it('compares semantic versions accurately including v-prefixes, pre-releases, and build metadata', () => {
    expect(SIGCURVE_APP_VERSION).toBe('0.3.3');

    expect(compareSemver('v0.2.0', '0.2.0')).toBe(0);
    expect(compareSemver('V0.2.0+build.42', '0.2.0+other')).toBe(0);
    expect(compareSemver('0.2.1', 'v0.2.0')).toBe(1);
    expect(compareSemver('v0.2.0', '0.2.1')).toBe(-1);
    expect(compareSemver('0.10.0', '0.2.9')).toBe(1);
    expect(compareSemver('1.0.0', '0.9.9')).toBe(1);

    // SemVer 2.0.0 §11 pre-release ordering
    expect(compareSemver('0.2.0-alpha', '0.2.0')).toBe(-1);
    expect(compareSemver('0.2.0', '0.2.0-rc.1')).toBe(1);
    expect(compareSemver('0.2.0-alpha.1', '0.2.0-alpha.2')).toBe(-1);
    expect(compareSemver('0.2.0-alpha.2', '0.2.0-alpha.10')).toBe(-1);
    expect(compareSemver('0.2.0-alpha.10', '0.2.0-beta.1')).toBe(-1);
    expect(compareSemver('0.2.0-1', '0.2.0-alpha')).toBe(-1);
    expect(compareSemver('0.2.0-alpha', '0.2.0-alpha.1')).toBe(-1);

    expect(isNewerVersion('v0.2.1', '0.2.0')).toBe(true);
    expect(isNewerVersion('0.2.0', 'v0.2.0')).toBe(false);
    expect(isNewerVersion('0.2.0-rc.1', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.3.0-rc.1', '0.2.0')).toBe(true);
    expect(isNewerVersion('not-a-version', '0.2.0')).toBe(false);
    expect(parseSemver('v1.2')).toBeNull();
  });

  it('sanitizes untrusted release URLs and parses GitHub release payloads safely', () => {
    expect(
      sanitizeReleaseUrl('https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0'),
    ).toBe('https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0');
    expect(sanitizeReleaseUrl(SIGCURVE_DOWNLOAD_PAGE_URL)).toBe(SIGCURVE_DOWNLOAD_PAGE_URL);

    for (const untrusted of [
      'http://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0',
      'https://evil.example.com/SigCurve/download/',
      'https://github.com/other/SigCurve/releases/tag/v0.3.0',
      'javascript:alert(1)',
      'https://user:pass@github.com/jameshyojaelee/SigCurve/releases',
    ]) {
      expect(sanitizeReleaseUrl(untrusted)).toBe(SIGCURVE_RELEASES_PAGE_URL);
    }

    const parsed = parseGitHubReleasePayload({
      tag_name: 'v0.3.0',
      html_url: 'https://evil.example.com/phish',
      published_at: '2026-04-01T00:00:00Z',
      body: 'Improved curve fitting.',
    });
    expect(parsed.version).toBe('0.3.0');
    expect(parsed.htmlUrl).toBe(SIGCURVE_RELEASES_PAGE_URL);
    expect(parsed.downloadUrl).toBe(SIGCURVE_DOWNLOAD_PAGE_URL);
    expect(parsed.notes).toBe('Improved curve fitting.');
  });

  it('hard-blocks update checks when Strict Offline Mode is enabled (zero network or IPC calls)', async () => {
    const fetchSpy = vi.fn();
    const desktopSpy = vi.fn();

    const webRes = await checkForUpdates({
      currentVersion: '0.2.0',
      strictOffline: true,
      isDesktop: false,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(webRes.status).toBe('offline');
    expect(fetchSpy).not.toHaveBeenCalled();

    const desktopRes = await checkForUpdates({
      currentVersion: '0.2.0',
      strictOffline: true,
      isDesktop: true,
      invokeDesktopCheck: desktopSpy,
    });
    expect(desktopRes.status).toBe('offline');
    expect(desktopSpy).not.toHaveBeenCalled();
  });

  it('distinguishes up-to-date vs newer-version states on both Web Studio and Desktop', async () => {
    // 1. Web Studio: up to date (uses openscienceinfra.com edge proxy)
    const sameFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(buildOsiUpdateCheckUrl('0.2.0'));
      expect((init?.headers as Record<string, string>)?.Accept).toBe(
        'application/vnd.github+json',
      );
      return new Response(
        JSON.stringify({
          tag_name: 'v0.2.0',
          html_url: 'https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.2.0',
          published_at: '2026-03-01T00:00:00Z',
          body: 'Current release',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const upToDate = await checkForUpdates({
      currentVersion: '0.2.0',
      strictOffline: false,
      isDesktop: false,
      fetchImpl: sameFetch as unknown as typeof fetch,
    });
    expect(upToDate.status).toBe('up-to-date');
    expect(upToDate.release?.version).toBe('0.2.0');

    // 2. Web Studio: newer version available
    const newerFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.3.0',
          html_url: 'https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0',
          published_at: '2026-04-15T10:00:00Z',
          body: 'New features',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const newer = await checkForUpdates({
      currentVersion: '0.2.0',
      strictOffline: false,
      isDesktop: false,
      fetchImpl: newerFetch as unknown as typeof fetch,
    });
    expect(newer.status).toBe('update-available');
    expect(newer.release?.version).toBe('0.3.0');
    expect(newer.release?.downloadUrl).toBe(SIGCURVE_DOWNLOAD_PAGE_URL);
    expect(newer.release?.htmlUrl).toBe(
      'https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0',
    );

    // 3. Desktop native IPC path (bypasses browser fetch)
    const unusedFetch = vi.fn();
    const desktopCheck = vi.fn(async () => ({
      tagName: 'v0.4.0',
      version: '0.4.0',
      htmlUrl: 'https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.4.0',
      downloadUrl: SIGCURVE_DOWNLOAD_PAGE_URL,
      publishedAt: '2026-05-01T00:00:00Z',
      notes: 'Desktop release',
    }));

    const desktopNewer = await checkForUpdates({
      currentVersion: '0.2.0',
      strictOffline: false,
      isDesktop: true,
      fetchImpl: unusedFetch as unknown as typeof fetch,
      invokeDesktopCheck: desktopCheck,
    });
    expect(desktopNewer.status).toBe('update-available');
    expect(desktopNewer.release?.version).toBe('0.4.0');
    expect(desktopCheck).toHaveBeenCalledTimes(1);
    expect(unusedFetch).not.toHaveBeenCalled();

    // 4. Automatic fallback to GitHub API when openscienceinfra.com is unreachable
    const seenUrls: string[] = [];
    const fallbackFetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      seenUrls.push(u);
      if (u.startsWith('https://openscienceinfra.com/')) {
        throw new Error('DNS blocked');
      }
      return new Response(
        JSON.stringify({
          tag_name: 'v0.3.1',
          html_url: 'https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.1',
          published_at: '2026-04-16T00:00:00Z',
          body: 'Fallback OK',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const fallbackRes = await checkForUpdates({
      currentVersion: '0.2.0',
      strictOffline: false,
      isDesktop: false,
      fetchImpl: fallbackFetch as unknown as typeof fetch,
    });
    expect(fallbackRes.status).toBe('update-available');
    expect(fallbackRes.release?.version).toBe('0.3.1');
    expect(seenUrls).toEqual([buildOsiUpdateCheckUrl('0.2.0'), GITHUB_LATEST_RELEASE_API_URL]);

    // 5. Graceful error handling on HTTP 403 rate limit
    const rateLimited = await checkForUpdates({
      currentVersion: '0.2.0',
      strictOffline: false,
      isDesktop: false,
      fetchImpl: vi.fn(async () => new Response('rate limit', { status: 403 })) as unknown as typeof fetch,
    });
    expect(rateLimited.status).toBe('error');
    expect(rateLimited.error).toMatch(/rate limit/i);
  });

  it('defaults startup check to false on web, true on desktop, respects opt-out, enforces 24h cooldown, and persists dismissal', () => {
    const storage = createMemoryStorage();

    // Web default MUST stay false; desktop default is true unless explicitly opted out
    expect(readCheckUpdatesOnStartup(storage)).toBe(false);
    expect(readCheckUpdatesOnStartup(storage, true)).toBe(true);
    writeCheckUpdatesOnStartup(false, storage);
    expect(readCheckUpdatesOnStartup(storage, true)).toBe(false);
    writeCheckUpdatesOnStartup(true, storage);
    expect(readCheckUpdatesOnStartup(storage)).toBe(true);
    writeCheckUpdatesOnStartup(false, storage);
    expect(readCheckUpdatesOnStartup(storage)).toBe(false);

    // 24-hour cooldown for scheduled startup checks
    expect(shouldRunScheduledUpdateCheck(5_000, storage)).toBe(true);
    recordUpdateCheckTimestamp(5_000, storage);
    expect(storage.getItem(STORAGE_LAST_UPDATE_CHECK_AT_KEY)).toBe('5000');
    expect(shouldRunScheduledUpdateCheck(5_000 + UPDATE_CHECK_COOLDOWN_MS - 1, storage)).toBe(false);
    expect(shouldRunScheduledUpdateCheck(5_000 + UPDATE_CHECK_COOLDOWN_MS, storage)).toBe(true);

    // Dismissal is version-scoped so a future release surfaces again
    expect(readDismissedUpdateVersion(storage)).toBeNull();
    writeDismissedUpdateVersion('v0.3.0', storage);
    const dismissed = readDismissedUpdateVersion(storage);
    expect(dismissed).toBe('0.3.0');
    expect(isUpdateDismissed('0.3.0', dismissed)).toBe(true);
    expect(isUpdateDismissed('v0.3.0', dismissed)).toBe(true);
    expect(isUpdateDismissed('0.3.1', dismissed)).toBe(false);

    writeDismissedUpdateVersion(null, storage);
    expect(readDismissedUpdateVersion(storage)).toBeNull();
  });

  it('performs zero background fetch calls by default on initial studio render and hides update pill', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const html = renderToStaticMarkup(<App />);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(html).not.toContain('data-testid="toolbar-update-pill"');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
