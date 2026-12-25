import { describe, expect, it } from 'vitest';
import { formatLlmConnectionError, redactLlmSecrets } from '../src/components/AssistantDrawer';
import {
  buildByokRequest,
  buildLocalCliOptions,
  BYOK_EFFORT_OPTIONS,
  BYOK_MODEL_PRESETS,
  defaultStoredAiPrefs,
  extractLlmReplyText,
  getClaudeModelGuidance,
  groupModelPresets,
  LOCAL_CLI_EFFORT_OPTIONS,
  LOCAL_CLI_MODEL_PRESETS,
  OLLAMA_MODEL_PRESETS,
} from '../src/store/aiModelConfig';

describe('AI model & effort configuration', () => {
  it('exposes pinned Claude 5.5, 5.2, 5.6, and 4.6 series presets across Local CLI and Cloud BYOK ahead of 5.6 and rolling aliases', () => {
    const claudeCliValues = LOCAL_CLI_MODEL_PRESETS.claude.map((p) => p.value);
    // Pinned 5.5 & 5.2 series (recommended for science) + 5.6 + 4.6 + floating aliases
    for (const id of [
      'claude-sonnet-5-5',
      'claude-opus-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-2',
      'claude-mythos-5-2[1m]',
      'claude-fable-5-1',
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'claude-opus-4-8',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
      '',
      'sonnet',
      'opus',
      'haiku',
      'fable',
    ]) {
      expect(claudeCliValues, `Claude CLI preset missing ${id}`).toContain(id);
    }

    // 5.5 and 5.2 series appear ahead of 5.6 and rolling aliases
    expect(claudeCliValues.indexOf('claude-sonnet-5-5')).toBe(0);
    expect(claudeCliValues.indexOf('claude-mythos-5-2[1m]')).toBeLessThan(
      claudeCliValues.indexOf('claude-opus-5-6'),
    );
    expect(claudeCliValues.indexOf('claude-opus-5-6')).toBeLessThan(
      claudeCliValues.indexOf('sonnet'),
    );

    // Default fresh prefs pin Claude Sonnet 5.5 on both Local CLI and BYOK
    const defaults = defaultStoredAiPrefs();
    expect(defaults.cliModels.claude).toBe('claude-sonnet-5-5');
    expect(defaults.byokModels.anthropic).toBe('claude-sonnet-5-5');

    expect(LOCAL_CLI_EFFORT_OPTIONS.claude.map((e) => e.value)).toEqual([
      'default',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(LOCAL_CLI_EFFORT_OPTIONS.codex.map((e) => e.value)).toContain('minimal');
    expect(LOCAL_CLI_EFFORT_OPTIONS.gemini).toEqual([]);

    const anthropicByokValues = BYOK_MODEL_PRESETS.anthropic.map((p) => p.value);
    for (const id of [
      'claude-sonnet-5-5',
      'claude-opus-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-2',
      'claude-mythos-5-2[1m]',
      'claude-fable-5-1',
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'claude-opus-4-8',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
      'claude-sonnet-4-20250514',
    ]) {
      expect(anthropicByokValues, `Anthropic BYOK preset missing ${id}`).toContain(id);
    }
    expect(anthropicByokValues.indexOf('claude-sonnet-5-5')).toBe(0);
    expect(anthropicByokValues.indexOf('claude-mythos-5-2[1m]')).toBeLessThan(
      anthropicByokValues.indexOf('claude-opus-5-6'),
    );

    // Codex/OpenAI GPT-6 + GPT-5, Gemini 4 + 3 + 2.5, and Ollama presets
    const codexRequired = [
      'gpt-6.3-astra',
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.4',
      'gpt-5.4-mini',
      'gpt-5.3-codex',
      'gpt-5.2-codex',
    ];
    expect(LOCAL_CLI_MODEL_PRESETS.codex.map((p) => p.value)).toEqual(
      expect.arrayContaining(codexRequired),
    );
    expect(BYOK_MODEL_PRESETS.openai.map((p) => p.value)).toEqual(
      expect.arrayContaining([...codexRequired, 'gpt-4.1']),
    );

    const geminiRequired = [
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-3.8-flash',
      'gemini-3.1-pro-preview',
      'gemini-3.5-flash-lite',
      'gemini-2.5-pro',
      'gemini-2.5-flash',
    ];
    expect(LOCAL_CLI_MODEL_PRESETS.gemini.map((p) => p.value)).toEqual(
      expect.arrayContaining(geminiRequired),
    );
    expect(BYOK_MODEL_PRESETS.gemini.map((p) => p.value)).toEqual(
      expect.arrayContaining(geminiRequired),
    );
    expect(OLLAMA_MODEL_PRESETS.map((p) => p.value)).toContain('llama3.2');

    expect(BYOK_EFFORT_OPTIONS.anthropic.map((e) => e.value)).toContain('xhigh');
    expect(BYOK_EFFORT_OPTIONS.openai.map((e) => e.value)).toContain('minimal');
    expect(BYOK_EFFORT_OPTIONS.gemini.map((e) => e.value)).toContain('high');
  });

  it('groups model presets cleanly by series and warns when Claude 5.6 or floating latest aliases are selected', () => {
    const claudeGroups = groupModelPresets(LOCAL_CLI_MODEL_PRESETS.claude);
    expect(claudeGroups.map((g) => g.label)).toEqual([
      'Claude 5.5 & 5 Series (Recommended for Science)',
      'Claude 5.6 Series (Latest)',
      'Claude 4 Series',
      'CLI Aliases (Floating Latest)',
    ]);

    // 5.5, 5.2 & 5 series should show zero warning
    expect(getClaudeModelGuidance('claude-opus-5-5', 'cli')).toBeNull();
    expect(getClaudeModelGuidance('claude-sonnet-5-5', 'byok')).toBeNull();
    expect(getClaudeModelGuidance('claude-opus-5', 'cli')).toBeNull();
    expect(getClaudeModelGuidance('claude-sonnet-5', 'byok')).toBeNull();
    expect(getClaudeModelGuidance('claude-fable-5-2', 'cli')).toBeNull();
    expect(getClaudeModelGuidance('claude-mythos-5-2[1m]', 'cli')).toBeNull();
    expect(getClaudeModelGuidance('claude-opus-4-6', 'byok')).toBeNull();

    // 5.6 & floating opus/sonnet aliases warn and recommend pinned 5.5 equivalent
    expect(getClaudeModelGuidance('claude-opus-5-6', 'cli')).toMatchObject({
      tone: 'warn',
      recommendedModel: 'claude-opus-5-5',
    });
    expect(getClaudeModelGuidance('claude-opus-5-6[1m]', 'cli')).toMatchObject({
      tone: 'warn',
      recommendedModel: 'claude-opus-5-5',
    });
    expect(getClaudeModelGuidance('opus', 'cli')).toMatchObject({
      tone: 'warn',
      recommendedModel: 'claude-opus-5-5',
    });
    expect(getClaudeModelGuidance('claude-sonnet-5-6', 'byok')).toMatchObject({
      tone: 'warn',
      recommendedModel: 'claude-sonnet-5-5',
    });
    expect(getClaudeModelGuidance('sonnet', 'cli')).toMatchObject({
      tone: 'warn',
      recommendedModel: 'claude-sonnet-5-5',
    });
    expect(getClaudeModelGuidance('', 'cli')).toMatchObject({
      tone: 'info',
      recommendedModel: 'claude-sonnet-5-5',
    });
  });

  it('builds sanitized Local CLI options and omits unsupported effort levels', () => {
    expect(buildLocalCliOptions('claude', '', 'default')).toEqual({});
    expect(buildLocalCliOptions('claude', ' claude-opus-5-5 ', 'xhigh')).toEqual({
      model: 'claude-opus-5-5',
      effort: 'xhigh',
    });
    expect(buildLocalCliOptions('claude', 'claude-mythos-5-2[1m]', 'high')).toEqual({
      model: 'claude-mythos-5-2[1m]',
      effort: 'high',
    });
    expect(buildLocalCliOptions('claude', ' fable ', 'xhigh')).toEqual({
      model: 'fable',
      effort: 'xhigh',
    });
    // minimal is not valid for Claude CLI, so it safely falls back to omitted/default
    expect(buildLocalCliOptions('claude', 'opus', 'minimal')).toEqual({ model: 'opus' });
    expect(buildLocalCliOptions('codex', 'gpt-6.3-astra', 'minimal')).toEqual({
      model: 'gpt-6.3-astra',
      effort: 'minimal',
    });
    // Gemini CLI does not expose a CLI effort flag
    expect(buildLocalCliOptions('gemini', 'gemini-4-neon', 'high')).toEqual({
      model: 'gemini-4-neon',
    });
  });

  it('builds Anthropic BYOK requests with adaptive thinking on 4.6+/5.x and budget_tokens on legacy 4.0/Haiku 4.5', () => {
    const defaultReq = buildByokRequest(
      'anthropic',
      'claude-sonnet-5-5',
      'default',
      'sk-ant-test',
      'hello',
    );
    const defaultBody = JSON.parse(defaultReq.body) as Record<string, unknown>;
    expect(defaultBody.model).toBe('claude-sonnet-5-5');
    expect(defaultBody.max_tokens).toBe(4096);
    expect(defaultBody.thinking).toBeUndefined();
    expect(defaultBody.output_config).toBeUndefined();

    const effortReq = buildByokRequest(
      'anthropic',
      'claude-opus-5-5',
      'xhigh',
      'sk-ant-test',
      'hello',
    );
    const effortBody = JSON.parse(effortReq.body) as Record<string, unknown>;
    expect(effortBody.model).toBe('claude-opus-5-5');
    expect(effortBody.max_tokens).toBe(16000);
    expect(effortBody.thinking).toEqual({ type: 'adaptive' });
    expect(effortBody.output_config).toEqual({ effort: 'xhigh' });

    const legacyReq = buildByokRequest(
      'anthropic',
      'claude-sonnet-4-20250514',
      'high',
      'sk-ant-test',
      'hello',
    );
    const legacyBody = JSON.parse(legacyReq.body) as Record<string, unknown>;
    expect(legacyBody.thinking).toEqual({ type: 'enabled', budget_tokens: 8192 });
    expect(legacyBody.output_config).toBeUndefined();
  });

  it('builds OpenAI BYOK requests with reasoning_effort only when non-default', () => {
    const defaultReq = buildByokRequest('openai', 'gpt-4.1', 'default', 'sk-test', 'hello');
    const defaultBody = JSON.parse(defaultReq.body) as Record<string, unknown>;
    expect(defaultBody.reasoning_effort).toBeUndefined();

    const effortReq = buildByokRequest('openai', 'gpt-6.3-astra', 'high', 'sk-test', 'hello');
    const effortBody = JSON.parse(effortReq.body) as Record<string, unknown>;
    expect(effortBody.model).toBe('gpt-6.3-astra');
    expect(effortBody.reasoning_effort).toBe('high');
  });

  it('builds Gemini BYOK requests using thinkingLevel on Gemini 3/4 and thinkingBudget on Gemini 2.5', () => {
    const defaultReq = buildByokRequest('gemini', 'gemini-4-neon', 'default', 'gk-test', 'hello');
    const defaultBody = JSON.parse(defaultReq.body) as Record<string, unknown>;
    expect(defaultBody.generationConfig).toBeUndefined();

    const modernReq = buildByokRequest('gemini', 'gemini-4-neon', 'high', 'gk-test', 'hello');
    const modernBody = JSON.parse(modernReq.body) as {
      generationConfig?: { thinkingConfig?: Record<string, unknown> };
    };
    expect(modernBody.generationConfig?.thinkingConfig).toEqual({ thinkingLevel: 'HIGH' });

    const legacyReq = buildByokRequest('gemini', 'gemini-2.5-pro', 'high', 'gk-test', 'hello');
    const legacyBody = JSON.parse(legacyReq.body) as {
      generationConfig?: { thinkingConfig?: Record<string, unknown> };
    };
    expect(legacyBody.generationConfig?.thinkingConfig).toEqual({ thinkingBudget: 8192 });
  });

  it('extracts text reply cleanly while excluding Anthropic thinking blocks and Gemini thought parts', () => {
    const anthropicRaw = JSON.stringify({
      content: [
        { type: 'thinking', thinking: 'Internal scratchpad reasoning...' },
        { type: 'text', text: '{"schemaVersion":"sigcurve-patch-v1","actions":[]}' },
      ],
    });
    expect(extractLlmReplyText('byok', 'anthropic', anthropicRaw)).toBe(
      '{"schemaVersion":"sigcurve-patch-v1","actions":[]}',
    );

    const geminiRaw = JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: 'Let me think step by step...' },
              { text: 'Final answer with patch' },
            ],
          },
        },
      ],
    });
    expect(extractLlmReplyText('byok', 'gemini', geminiRaw)).toBe('Final answer with patch');
  });

  it('SC-P1-5: redacts Anthropic, OpenAI, Gemini, Notion, Bearer, and query-param secrets before error truncation', () => {
    const antKey = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
    const oaiKey = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789';
    const gemKey = ['AIza', 'SyAbCdEfGhIjKlMnOpQrStUvWxYz01234567'].join('');
    const notionKey = 'ntn_1234567890abcdefghijklmnopqrstuvwxyz';

    const raw = `HTTP 401 from https://generativelanguage.googleapis.com/v1beta/models?key=${gemKey} header Authorization: Bearer ${oaiKey} body={"apiKey":"${antKey}","token":"${notionKey}"} adjacent=aa${antKey}`;
    const scrubbed = redactLlmSecrets(raw);
    expect(scrubbed).not.toContain(antKey);
    expect(scrubbed).not.toContain(oaiKey);
    expect(scrubbed).not.toContain(gemKey);
    expect(scrubbed).not.toContain(notionKey);
    expect(scrubbed).toContain('[REDACTED]');

    // Secret spanning the 180-char slice boundary in formatLlmConnectionError must be redacted BEFORE slicing
    const pad = 'x'.repeat(168);
    const boundaryFormatted = formatLlmConnectionError(
      `${pad}${antKey}`,
      500,
      'byok',
      'claude-sonnet-5-5',
      false,
    );
    expect(boundaryFormatted).not.toContain('sk-ant-');
    expect(boundaryFormatted).not.toContain('abcdef');
  });
});
