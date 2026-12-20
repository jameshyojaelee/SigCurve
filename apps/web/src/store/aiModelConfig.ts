import type { LocalAiCliId, LocalCliPromptOptions } from './desktopBridge';

export type ByokProvider = 'anthropic' | 'openai' | 'gemini';

export type AiEffortLevel = 'default' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const CUSTOM_MODEL_SENTINEL = '__custom__';

export interface ModelPresetOption {
  value: string;
  label: string;
}

export interface EffortOption {
  value: AiEffortLevel;
  label: string;
}

export const LOCAL_CLI_MODEL_PRESETS: Record<LocalAiCliId, ReadonlyArray<ModelPresetOption>> = {
  claude: [
    { value: '', label: 'CLI Default' },
    { value: 'fable', label: 'Claude Fable (latest)' },
    { value: 'opus', label: 'Claude Opus (latest)' },
    { value: 'sonnet', label: 'Claude Sonnet (latest)' },
    { value: 'haiku', label: 'Claude Haiku (latest)' },
  ],
  codex: [
    { value: '', label: 'CLI Default' },
    { value: 'gpt-5.4', label: 'GPT-5.4' },
    { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
    { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    { value: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
  ],
  gemini: [
    { value: '', label: 'CLI Default' },
    { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
    { value: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
    { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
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

export const BYOK_DEFAULT_MODELS: Record<ByokProvider, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-5.4',
  gemini: 'gemini-3.8-flash',
};

export const BYOK_MODEL_PRESETS: Record<ByokProvider, ReadonlyArray<ModelPresetOption>> = {
  anthropic: [
    { value: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
    { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { value: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
    { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { value: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4 (2025-05-14)' },
  ],
  openai: [
    { value: 'gpt-5.4', label: 'GPT-5.4' },
    { value: 'gpt-5.4-pro', label: 'GPT-5.4 Pro' },
    { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
    { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    { value: 'gpt-4.1', label: 'GPT-4.1' },
  ],
  gemini: [
    { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
    { value: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
    { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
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
    const payload: Record<string, unknown> = {
      model: activeModel,
      max_tokens: normalizedEffort === 'default' ? 4096 : 16000,
      messages: [{ role: 'user', content: prompt }],
    };
    if (normalizedEffort !== 'default') {
      payload.thinking = { type: 'adaptive' };
      payload.output_config = { effort: normalizedEffort };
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
      claude: '',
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
        claude: typeof parsed.cliModels?.claude === 'string' ? parsed.cliModels.claude : '',
        codex: typeof parsed.cliModels?.codex === 'string' ? parsed.cliModels.codex : '',
        gemini: typeof parsed.cliModels?.gemini === 'string' ? parsed.cliModels.gemini : '',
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
