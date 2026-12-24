import type { LocalAiCliId, LocalCliPromptOptions } from './desktopBridge';

export type ByokProvider = 'anthropic' | 'openai' | 'gemini';

export type AiEffortLevel = 'default' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const CUSTOM_MODEL_SENTINEL = '__custom__';

export interface ModelPresetOption {
  value: string;
  label: string;
  group?: string;
}

export interface ModelPresetGroup {
  label: string | null;
  options: ModelPresetOption[];
}

export interface EffortOption {
  value: AiEffortLevel;
  label: string;
}

export interface ClaudeModelGuidance {
  tone: 'warn' | 'info';
  message: string;
  recommendedModel: string;
  actionLabel: string;
}

export const LOCAL_CLI_MODEL_PRESETS: Record<LocalAiCliId, ReadonlyArray<ModelPresetOption>> = {
  claude: [
    // Pinned 5.5 & 5.2 series up front so researchers avoid 5.6 over-warning friction on lab data
    {
      value: 'claude-sonnet-5-5',
      label: 'Claude Sonnet 5.5 (recommended for science)',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-opus-5-5',
      label: 'Claude Opus 5.5 (recommended for science)',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-haiku-5-5',
      label: 'Claude Haiku 5.5 (fast)',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-fable-5-2',
      label: 'Claude Fable 5.2',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-mythos-5-2[1m]',
      label: 'Claude Mythos 5.2 (1M)',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-fable-5-1',
      label: 'Claude Fable 5.1',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-opus-5',
      label: 'Claude Opus 5',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-sonnet-5',
      label: 'Claude Sonnet 5',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    // Latest 5.6 series (explicit opt-in)
    {
      value: 'claude-opus-5-6',
      label: 'Claude Opus 5.6 (strict science guardrails)',
      group: 'Claude 5.6 Series (Latest)',
    },
    {
      value: 'claude-sonnet-5-6',
      label: 'Claude Sonnet 5.6 (strict science guardrails)',
      group: 'Claude 5.6 Series (Latest)',
    },
    // Claude 4 series
    { value: 'claude-opus-4-8', label: 'Claude Opus 4.8', group: 'Claude 4 Series' },
    { value: 'claude-opus-4-7', label: 'Claude Opus 4.7', group: 'Claude 4 Series' },
    { value: 'claude-opus-4-6', label: 'Claude Opus 4.6', group: 'Claude 4 Series' },
    { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', group: 'Claude 4 Series' },
    { value: 'claude-opus-4-5', label: 'Claude Opus 4.5', group: 'Claude 4 Series' },
    { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', group: 'Claude 4 Series' },
    // Floating CLI aliases
    { value: '', label: 'CLI Default', group: 'CLI Aliases (Floating Latest)' },
    { value: 'sonnet', label: 'Claude Sonnet (latest alias)', group: 'CLI Aliases (Floating Latest)' },
    { value: 'opus', label: 'Claude Opus (latest alias)', group: 'CLI Aliases (Floating Latest)' },
    { value: 'haiku', label: 'Claude Haiku (latest alias)', group: 'CLI Aliases (Floating Latest)' },
    { value: 'fable', label: 'Claude Fable (latest alias)', group: 'CLI Aliases (Floating Latest)' },
  ],
  codex: [
    { value: '', label: 'CLI Default' },
    { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', group: 'GPT-6 Series' },
    { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', group: 'GPT-6 Series' },
    { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', group: 'GPT-6 Series' },
    { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', group: 'GPT-6 Series' },
    { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', group: 'GPT-6 Series' },
    { value: 'gpt-6-astra', label: 'GPT-6 Astra', group: 'GPT-6 Series' },
    { value: 'gpt-6-sol', label: 'GPT-6 Sol', group: 'GPT-6 Series' },
    { value: 'gpt-6-luna', label: 'GPT-6 Luna', group: 'GPT-6 Series' },
    { value: 'gpt-5.4', label: 'GPT-5.4', group: 'GPT-5 Series' },
    { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', group: 'GPT-5 Series' },
    { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', group: 'GPT-5 Series' },
    { value: 'gpt-5.2-codex', label: 'GPT-5.2 Codex', group: 'GPT-5 Series' },
  ],
  gemini: [
    { value: '', label: 'CLI Default' },
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon', group: 'Gemini 4 Series' },
    { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon', group: 'Gemini 4 Series' },
    { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', group: 'Gemini 4 Series' },
    { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', group: 'Gemini 3 Series' },
    { value: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash', group: 'Gemini 3 Series' },
    { value: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', group: 'Gemini 3 Series' },
    { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', group: 'Gemini 3 Series' },
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', group: 'Gemini 2.5 Series' },
    { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', group: 'Gemini 2.5 Series' },
  ],
};

export const LOCAL_CLI_EFFORT_OPTIONS: Record<LocalAiCliId, ReadonlyArray<EffortOption>> = {
  claude: [
    { value: 'default', label: 'CLI Default' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra High (xhigh)' },
    { value: 'max', label: 'Max' },
  ],
  codex: [
    { value: 'default', label: 'CLI Default' },
    { value: 'minimal', label: 'Minimal' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra High (xhigh)' },
    { value: 'max', label: 'Max' },
  ],
  gemini: [],
};

export const OLLAMA_MODEL_PRESETS: ReadonlyArray<ModelPresetOption> = [
  { value: 'llama3.2', label: 'Llama 3.2 (default)' },
  { value: 'qwen2.5-coder:7b', label: 'Qwen 2.5 Coder 7B' },
  { value: 'qwen2.5:14b', label: 'Qwen 2.5 14B' },
  { value: 'deepseek-r1:14b', label: 'DeepSeek-R1 14B' },
  { value: 'gemma3:12b', label: 'Gemma 3 12B' },
  { value: 'mistral', label: 'Mistral 7B' },
];

export const BYOK_DEFAULT_MODELS: Record<ByokProvider, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-6.2-sol',
  gemini: 'gemini-3.8-flash',
};

export const BYOK_MODEL_PRESETS: Record<ByokProvider, ReadonlyArray<ModelPresetOption>> = {
  anthropic: [
    {
      value: 'claude-sonnet-5-5',
      label: 'Claude Sonnet 5.5 (recommended for science)',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-opus-5-5',
      label: 'Claude Opus 5.5 (recommended for science)',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-haiku-5-5',
      label: 'Claude Haiku 5.5 (fast)',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-fable-5-2',
      label: 'Claude Fable 5.2',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-mythos-5-2[1m]',
      label: 'Claude Mythos 5.2 (1M)',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-fable-5-1',
      label: 'Claude Fable 5.1',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-opus-5',
      label: 'Claude Opus 5',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-sonnet-5',
      label: 'Claude Sonnet 5',
      group: 'Claude 5.5 & 5 Series (Recommended for Science)',
    },
    {
      value: 'claude-opus-5-6',
      label: 'Claude Opus 5.6 (strict science guardrails)',
      group: 'Claude 5.6 Series (Latest)',
    },
    {
      value: 'claude-sonnet-5-6',
      label: 'Claude Sonnet 5.6 (strict science guardrails)',
      group: 'Claude 5.6 Series (Latest)',
    },
    { value: 'claude-opus-4-8', label: 'Claude Opus 4.8', group: 'Claude 4 Series' },
    { value: 'claude-opus-4-7', label: 'Claude Opus 4.7', group: 'Claude 4 Series' },
    { value: 'claude-opus-4-6', label: 'Claude Opus 4.6', group: 'Claude 4 Series' },
    { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', group: 'Claude 4 Series' },
    { value: 'claude-opus-4-5', label: 'Claude Opus 4.5', group: 'Claude 4 Series' },
    { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', group: 'Claude 4 Series' },
    {
      value: 'claude-sonnet-4-20250514',
      label: 'Claude Sonnet 4 (2025-05-14)',
      group: 'Claude 4 Series',
    },
  ],
  openai: [
    { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', group: 'GPT-6 Series' },
    { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', group: 'GPT-6 Series' },
    { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', group: 'GPT-6 Series' },
    { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', group: 'GPT-6 Series' },
    { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', group: 'GPT-6 Series' },
    { value: 'gpt-6-astra', label: 'GPT-6 Astra', group: 'GPT-6 Series' },
    { value: 'gpt-6-sol', label: 'GPT-6 Sol', group: 'GPT-6 Series' },
    { value: 'gpt-6-luna', label: 'GPT-6 Luna', group: 'GPT-6 Series' },
    { value: 'gpt-5.4', label: 'GPT-5.4', group: 'GPT-5 & 4 Series' },
    { value: 'gpt-5.4-pro', label: 'GPT-5.4 Pro', group: 'GPT-5 & 4 Series' },
    { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', group: 'GPT-5 & 4 Series' },
    { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', group: 'GPT-5 & 4 Series' },
    { value: 'gpt-5.2-codex', label: 'GPT-5.2 Codex', group: 'GPT-5 & 4 Series' },
    { value: 'gpt-4.1', label: 'GPT-4.1', group: 'GPT-5 & 4 Series' },
  ],
  gemini: [
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon', group: 'Gemini 4 Series' },
    { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon', group: 'Gemini 4 Series' },
    { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', group: 'Gemini 4 Series' },
    { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', group: 'Gemini 3 Series' },
    { value: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash', group: 'Gemini 3 Series' },
    { value: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', group: 'Gemini 3 Series' },
    { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', group: 'Gemini 3 Series' },
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', group: 'Gemini 2.5 Series' },
    { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', group: 'Gemini 2.5 Series' },
  ],
};

export const BYOK_EFFORT_OPTIONS: Record<ByokProvider, ReadonlyArray<EffortOption>> = {
  anthropic: [
    { value: 'default', label: 'Model Default' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra High (xhigh)' },
    { value: 'max', label: 'Max' },
  ],
  openai: [
    { value: 'default', label: 'Model Default' },
    { value: 'minimal', label: 'Minimal' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra High (xhigh)' },
    { value: 'max', label: 'Max' },
  ],
  gemini: [
    { value: 'default', label: 'Model Default' },
    { value: 'minimal', label: 'Minimal' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra High (xhigh)' },
  ],
};

const GEMINI_25_THINKING_BUDGET: Record<Exclude<AiEffortLevel, 'default'>, number> = {
  minimal: 512,
  low: 1024,
  medium: 4096,
  high: 8192,
  xhigh: 16384,
  max: 24576,
};

const ANTHROPIC_LEGACY_THINKING_BUDGET: Record<Exclude<AiEffortLevel, 'default'>, number> = {
  minimal: 1024,
  low: 2048,
  medium: 4096,
  high: 8192,
  xhigh: 12288,
  max: 16384,
};

/**
 * Group preset options by their optional `group` label while preserving declaration order,
 * suitable for rendering clean `<optgroup>` elements in model `<select>` dropdowns.
 */
export function groupModelPresets(
  presets: ReadonlyArray<ModelPresetOption>,
): ModelPresetGroup[] {
  const groups: ModelPresetGroup[] = [];
  for (const opt of presets) {
    const key = opt.group ?? null;
    const prev = groups[groups.length - 1];
    if (prev && prev.label === key) {
      prev.options.push(opt);
    } else {
      groups.push({ label: key, options: [opt] });
    }
  }
  return groups;
}

/**
 * Warn researchers when a Claude 5.6 model or floating latest alias is selected,
 * offering a 1-click switch to the matching pinned Claude 5.5 model to avoid
 * false-positive bio/science refusals or warnings.
 */
export function getClaudeModelGuidance(
  model: string,
  mode: 'cli' | 'byok',
): ClaudeModelGuidance | null {
  const normalized = model.trim().toLowerCase();
  if (normalized === '' && mode === 'cli') {
    return {
      tone: 'info',
      message:
        'CLI Default may route to Claude 5.6, which often adds extra science/bio warnings. Pin Claude 5.5 or 5 series for smoother lab workflows.',
      recommendedModel: 'claude-sonnet-5-5',
      actionLabel: 'Use Sonnet 5.5',
    };
  }
  if (/^claude-opus-5-6(?:\b|\[)/.test(normalized) || normalized === 'opus') {
    return {
      tone: 'warn',
      message:
        'Claude Opus 5.6 (and the floating "opus" alias) frequently trigger science/bio warnings on routine lab data. Pin Claude Opus 5.5 or Claude Opus 5 instead.',
      recommendedModel: 'claude-opus-5-5',
      actionLabel: 'Switch to Opus 5.5',
    };
  }
  if (/^claude-sonnet-5-6(?:\b|\[)/.test(normalized) || normalized === 'sonnet') {
    return {
      tone: 'warn',
      message:
        'Claude Sonnet 5.6 (and the floating "sonnet" alias) frequently trigger science/bio warnings on routine lab data. Pin Claude Sonnet 5.5 or Claude Sonnet 5 instead.',
      recommendedModel: 'claude-sonnet-5-5',
      actionLabel: 'Switch to Sonnet 5.5',
    };
  }
  return null;
}

export function isPresetModel(
  presets: ReadonlyArray<ModelPresetOption>,
  modelValue: string,
): boolean {
  return presets.some((p) => p.value === modelValue);
}

export function normalizeEffortForOptions(
  options: ReadonlyArray<EffortOption>,
  effort: AiEffortLevel,
): AiEffortLevel {
  if (options.some((o) => o.value === effort)) return effort;
  return 'default';
}

export function buildLocalCliOptions(
  cliId: LocalAiCliId,
  model: string,
  effort: AiEffortLevel,
): LocalCliPromptOptions {
  const opts: LocalCliPromptOptions = {};
  const trimmedModel = model.trim();
  if (trimmedModel) {
    opts.model = trimmedModel;
  }
  const allowedEfforts = LOCAL_CLI_EFFORT_OPTIONS[cliId];
  const validEffort = normalizeEffortForOptions(allowedEfforts, effort);
  if (validEffort !== 'default') {
    opts.effort = validEffort;
  }
  return opts;
}

export interface BuiltLlmProxyRequest {
  provider: ByokProvider;
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

export function buildByokRequest(
  provider: ByokProvider,
  model: string,
  effort: AiEffortLevel,
  apiKey: string,
  prompt: string,
): BuiltLlmProxyRequest {
  const activeModel = model.trim() || BYOK_DEFAULT_MODELS[provider];
  const normalizedEffort = normalizeEffortForOptions(BYOK_EFFORT_OPTIONS[provider], effort);

  if (provider === 'anthropic') {
    const isLegacyBudgetThinking = /^claude-(?:haiku-4-5|sonnet-4-2025|opus-4-2025|3)/i.test(
      activeModel,
    );
    const payload: Record<string, unknown> = {
      model: activeModel,
      max_tokens: normalizedEffort === 'default' ? 4096 : isLegacyBudgetThinking ? 20480 : 16000,
      messages: [{ role: 'user', content: prompt }],
    };
    if (normalizedEffort !== 'default') {
      if (isLegacyBudgetThinking) {
        payload.thinking = {
          type: 'enabled',
          budget_tokens: ANTHROPIC_LEGACY_THINKING_BUDGET[normalizedEffort],
        };
      } else {
        payload.thinking = { type: 'adaptive' };
        payload.output_config = { effort: normalizedEffort };
      }
    }
    return {
      provider: 'anthropic',
      url: 'https://api.anthropic.com/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey.trim(),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(payload),
    };
  }

  if (provider === 'openai') {
    const payload: Record<string, unknown> = {
      model: activeModel,
      messages: [{ role: 'user', content: prompt }],
    };
    if (normalizedEffort !== 'default') {
      payload.reasoning_effort = normalizedEffort;
    }
    return {
      provider: 'openai',
      url: 'https://api.openai.com/v1/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(payload),
    };
  }

  const payload: Record<string, unknown> = {
    contents: [{ parts: [{ text: prompt }] }],
  };
  if (normalizedEffort !== 'default') {
    const thinkingConfig = /^gemini-2\.5-/i.test(activeModel)
      ? { thinkingBudget: GEMINI_25_THINKING_BUDGET[normalizedEffort] }
      : { thinkingLevel: normalizedEffort.toUpperCase() };
    payload.generationConfig = { thinkingConfig };
  }
  return {
    provider: 'gemini',
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:generateContent`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey.trim(),
    },
    body: JSON.stringify(payload),
  };
}

export function extractLlmReplyText(
  mode: 'ollama' | 'byok',
  byokProvider: ByokProvider,
  rawText: string,
): string {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (mode === 'ollama') {
      const msg = parsed.message as { content?: string } | undefined;
      return msg?.content ?? (typeof parsed.response === 'string' ? parsed.response : rawText);
    }
    if (byokProvider === 'anthropic') {
      const content = parsed.content as Array<{ type?: string; text?: string }> | undefined;
      const textBlocks = content
        ?.filter((c) => (c.type === 'text' || c.type === undefined) && typeof c.text === 'string')
        .map((c) => c.text ?? '')
        .join('\n')
        .trim();
      return textBlocks || rawText;
    }
    if (byokProvider === 'openai') {
      const choices = parsed.choices as Array<{ message?: { content?: string } }> | undefined;
      return choices?.[0]?.message?.content ?? rawText;
    }
    const candidates = parsed.candidates as
      | Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>
      | undefined;
    const parts = candidates?.[0]?.content?.parts;
    const nonThought = parts
      ?.filter((p) => !p.thought && typeof p.text === 'string')
      .map((p) => p.text ?? '')
      .join('\n')
      .trim();
    return nonThought || rawText;
  } catch {
    return rawText;
  }
}

export interface StoredAiPrefs {
  ollamaModel: string;
  cliModels: Record<LocalAiCliId, string>;
  cliEfforts: Record<LocalAiCliId, AiEffortLevel>;
  byokProvider: ByokProvider;
  byokModels: Record<ByokProvider, string>;
  byokEfforts: Record<ByokProvider, AiEffortLevel>;
}

const AI_PREFS_STORAGE_KEY = 'sigcurve:ai-prefs:v1';

export function defaultStoredAiPrefs(): StoredAiPrefs {
  return {
    ollamaModel: 'llama3.2',
    cliModels: {
      // Pin Claude Sonnet 5.5 by default to avoid 5.6 science/bio over-warning friction
      claude: 'claude-sonnet-5-5',
      codex: '',
      gemini: '',
    },
    cliEfforts: {
      claude: 'default',
      codex: 'default',
      gemini: 'default',
    },
    byokProvider: 'anthropic',
    byokModels: { ...BYOK_DEFAULT_MODELS },
    byokEfforts: {
      anthropic: 'default',
      openai: 'default',
      gemini: 'default',
    },
  };
}

const VALID_EFFORTS = new Set<string>([
  'default',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

function readEffort(val: unknown, allowed: ReadonlyArray<EffortOption>): AiEffortLevel {
  if (typeof val !== 'string' || !VALID_EFFORTS.has(val)) return 'default';
  return normalizeEffortForOptions(allowed, val as AiEffortLevel);
}

export function loadStoredAiPrefs(): StoredAiPrefs {
  const defaults = defaultStoredAiPrefs();
  if (typeof localStorage === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(AI_PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<StoredAiPrefs>;
    const byokProvider: ByokProvider =
      parsed.byokProvider === 'anthropic' ||
      parsed.byokProvider === 'openai' ||
      parsed.byokProvider === 'gemini'
        ? parsed.byokProvider
        : defaults.byokProvider;

    return {
      ollamaModel:
        typeof parsed.ollamaModel === 'string' && parsed.ollamaModel.trim()
          ? parsed.ollamaModel
          : defaults.ollamaModel,
      cliModels: {
        claude:
          typeof parsed.cliModels?.claude === 'string'
            ? parsed.cliModels.claude
            : defaults.cliModels.claude,
        codex:
          typeof parsed.cliModels?.codex === 'string'
            ? parsed.cliModels.codex
            : defaults.cliModels.codex,
        gemini:
          typeof parsed.cliModels?.gemini === 'string'
            ? parsed.cliModels.gemini
            : defaults.cliModels.gemini,
      },
      cliEfforts: {
        claude: readEffort(parsed.cliEfforts?.claude, LOCAL_CLI_EFFORT_OPTIONS.claude),
        codex: readEffort(parsed.cliEfforts?.codex, LOCAL_CLI_EFFORT_OPTIONS.codex),
        gemini: 'default',
      },
      byokProvider,
      byokModels: {
        anthropic:
          typeof parsed.byokModels?.anthropic === 'string' && parsed.byokModels.anthropic.trim()
            ? parsed.byokModels.anthropic
            : defaults.byokModels.anthropic,
        openai:
          typeof parsed.byokModels?.openai === 'string' && parsed.byokModels.openai.trim()
            ? parsed.byokModels.openai
            : defaults.byokModels.openai,
        gemini:
          typeof parsed.byokModels?.gemini === 'string' && parsed.byokModels.gemini.trim()
            ? parsed.byokModels.gemini
            : defaults.byokModels.gemini,
      },
      byokEfforts: {
        anthropic: readEffort(parsed.byokEfforts?.anthropic, BYOK_EFFORT_OPTIONS.anthropic),
        openai: readEffort(parsed.byokEfforts?.openai, BYOK_EFFORT_OPTIONS.openai),
        gemini: readEffort(parsed.byokEfforts?.gemini, BYOK_EFFORT_OPTIONS.gemini),
      },
    };
  } catch {
    return defaults;
  }
}

export function saveStoredAiPrefs(prefs: StoredAiPrefs): void {
  if (typeof localStorage === 'undefined') return;
  try {
    // Only non-secret model/effort preferences are persisted; API keys remain strictly memory-only.
    localStorage.setItem(AI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
