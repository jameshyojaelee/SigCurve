import { describe, expect, it } from 'vitest';
import {
  buildByokRequest,
  buildLocalCliOptions,
  BYOK_EFFORT_OPTIONS,
  BYOK_MODEL_PRESETS,
  extractLlmReplyText,
  LOCAL_CLI_EFFORT_OPTIONS,
  LOCAL_CLI_MODEL_PRESETS,
} from '../src/store/aiModelConfig';

describe('AI model & effort configuration', () => {
  it('exposes Claude fable/opus/sonnet/haiku presets and provider effort tiers', () => {
    const claudeCliValues = LOCAL_CLI_MODEL_PRESETS.claude.map((p) => p.value);
    expect(claudeCliValues).toContain('fable');
    expect(claudeCliValues).toContain('opus');
    expect(claudeCliValues).toContain('sonnet');
    expect(claudeCliValues).toContain('haiku');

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

    expect(BYOK_MODEL_PRESETS.anthropic.map((p) => p.value)).toContain('claude-fable-5-2');
    expect(BYOK_MODEL_PRESETS.anthropic.map((p) => p.value)).toContain('claude-opus-5-5');
    expect(BYOK_MODEL_PRESETS.anthropic.map((p) => p.value)).toContain('claude-sonnet-5-5');
    expect(BYOK_EFFORT_OPTIONS.anthropic.map((e) => e.value)).toContain('xhigh');
    expect(BYOK_EFFORT_OPTIONS.openai.map((e) => e.value)).toContain('minimal');
    expect(BYOK_EFFORT_OPTIONS.gemini.map((e) => e.value)).toContain('high');
  });

  it('builds sanitized Local CLI options and omits unsupported effort levels', () => {
    expect(buildLocalCliOptions('claude', '', 'default')).toEqual({});
    expect(buildLocalCliOptions('claude', ' fable ', 'xhigh')).toEqual({
      model: 'fable',
      effort: 'xhigh',
    });
    // minimal is not valid for Claude CLI, so it safely falls back to omitted/default
    expect(buildLocalCliOptions('claude', 'opus', 'minimal')).toEqual({ model: 'opus' });
    expect(buildLocalCliOptions('codex', 'gpt-5.4', 'minimal')).toEqual({
      model: 'gpt-5.4',
      effort: 'minimal',
    });
    // Gemini CLI does not expose a CLI effort flag
    expect(buildLocalCliOptions('gemini', 'gemini-4-neon', 'high')).toEqual({
      model: 'gemini-4-neon',
    });
  });

  it('builds Anthropic BYOK requests with adaptive thinking + output_config.effort only when effort is non-default', () => {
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
      'claude-fable-5-2',
      'xhigh',
      'sk-ant-test',
      'hello',
    );
    const effortBody = JSON.parse(effortReq.body) as Record<string, unknown>;
    expect(effortBody.model).toBe('claude-fable-5-2');
    expect(effortBody.max_tokens).toBe(16000);
    expect(effortBody.thinking).toEqual({ type: 'adaptive' });
    expect(effortBody.output_config).toEqual({ effort: 'xhigh' });
  });

  it('builds OpenAI BYOK requests with reasoning_effort only when non-default', () => {
    const defaultReq = buildByokRequest('openai', 'gpt-4.1', 'default', 'sk-test', 'hello');
    const defaultBody = JSON.parse(defaultReq.body) as Record<string, unknown>;
    expect(defaultBody.reasoning_effort).toBeUndefined();

    const effortReq = buildByokRequest('openai', 'gpt-5.4', 'high', 'sk-test', 'hello');
    const effortBody = JSON.parse(effortReq.body) as Record<string, unknown>;
    expect(effortBody.model).toBe('gpt-5.4');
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
});
