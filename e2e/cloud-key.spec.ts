import { expect, test } from '@playwright/test';

interface SentRequest {
  url: string;
  headers: Record<string, string>;
}

test('a cloud API key is only ever sent to the provider it was typed for', async ({ page, baseURL }) => {
  await page.context().routeWebSocket('ws://127.0.0.1:47841/**', (socket) => socket.close());
  await page.context().route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort(),
  );
  // A desktop build whose native commands are all faked, so nothing leaves the test.
  await page.addInitScript(() => {
    const sent: unknown[] = [];
    const answers: Record<string, (args: Record<string, unknown>) => unknown> = {
      get_strict_offline: () => false,
      set_strict_offline: (args) => args.enabled,
      llm_api_request: (args) => {
        sent.push(args.req);
        return { status: 500, ok: false, text: '{"error":"synthetic"}', headers: {} };
      },
    };
    Object.assign(window, {
      sentLlmRequests: sent,
      __TAURI__: {
        core: {
          invoke: async (command: string, args: Record<string, unknown> = {}) =>
            command in answers ? answers[command]!(args) : command.startsWith('get_platform') ? null : [],
        },
        event: { listen: async () => () => {} },
      },
    });
  });

  await page.goto('/');
  await page.getByTestId('toolbar-assistant-btn').click();
  const drawer = page.getByTestId('assistant-drawer');
  await drawer.getByTestId('assistant-tab-sub-ai').click();
  await drawer.getByTestId('assistant-ollama-toggle').click();
  await drawer.getByTestId('assistant-llm-mode-byok').click();

  const provider = drawer.getByTestId('assistant-byok-provider-select');
  const key = drawer.getByLabel('Memory-only API key');
  const run = drawer.getByTestId('assistant-byok-run-btn');
  const status = drawer.getByTestId('assistant-llm-status');
  const sent = () =>
    page.evaluate(
      () => (window as unknown as { sentLlmRequests: unknown[] }).sentLlmRequests,
    ) as Promise<SentRequest[]>;

  await provider.selectOption('openai');
  await key.fill('synthetic-openai-key');

  for (const other of ['anthropic', 'gemini']) {
    await provider.selectOption(other);
    await expect(key).toHaveValue('');
    await run.click();
    await expect(status).toBeVisible();
    expect(await sent()).toEqual([]);
  }

  await key.fill('synthetic-gemini-key');
  await provider.selectOption('openai');
  await expect(key).toHaveValue('synthetic-openai-key');
  await run.click();
  await expect.poll(async () => (await sent()).length).toBe(1);

  const [request] = await sent();
  expect(new URL(request!.url).host).toBe('api.openai.com');
  expect(JSON.stringify(request!.headers)).toContain('synthetic-openai-key');
  expect(JSON.stringify(request)).not.toContain('synthetic-gemini-key');
});
