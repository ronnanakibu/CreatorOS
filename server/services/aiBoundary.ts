import type {
  AIProviderStatusSnapshot,
  AIUsageLog,
  PlatformKey,
  PlatformMetadataFields,
  Workspace,
} from '../../shared/domain';

export type AITaskName =
  | 'generateIdeas'
  | 'researchTopic'
  | 'extractClaims'
  | 'generateScript'
  | 'rewriteScriptBeat'
  | 'generateStoryboard'
  | 'generatePlatformMetadata'
  | 'analyzeTranscript'
  | 'summarizeComments'
  | 'performanceInsights';

export interface AIProviderRuntimeConfig {
  enabledByEnv: boolean;
  providerName: string | null;
  modelId: string | null;
  apiKeyPresent: boolean;
  baseUrl: string | null;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  globalKillSwitch: boolean;
}

export interface AIInvocationRequest {
  taskName: AITaskName;
  workspace: Workspace;
  userId: string;
  promptVersion: string;
  inputContext: Record<string, unknown>;
}

export interface AIInvocationResult<T = unknown> {
  output: T;
  provider: string;
  model: string;
  promptVersion: string;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  generatedAt: string;
}

export type AITransportFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; json: () => Promise<any>; text: () => Promise<string> }>;

/**
 * Reads optional AI provider configuration purely from server environment variables.
 * Never hardcodes a Gemini model alias or assumes a "Neon" model exists.
 * Default state: MANUAL mode active; AI provider disabled/not configured; zero automatic AI calls.
 */
export function readAIProviderConfig(): AIProviderRuntimeConfig {
  const enabledByEnv = String(process.env.AI_PROVIDER_ENABLED || '').toLowerCase() === 'true';
  const globalKillSwitch = String(process.env.AI_GLOBAL_KILL_SWITCH || '').toLowerCase() === 'true';
  const providerName = process.env.AI_PROVIDER_NAME?.trim() || null;
  const modelId = process.env.AI_PROVIDER_MODEL?.trim() || null;
  const apiKeyPresent = Boolean(process.env.AI_PROVIDER_API_KEY?.trim());
  const baseUrl = process.env.AI_PROVIDER_BASE_URL?.trim() || null;
  const temperature = Math.min(1.5, Math.max(0, Number(process.env.AI_PROVIDER_TEMPERATURE ?? 0.4)));
  const maxOutputTokens = Math.min(8192, Math.max(128, Number(process.env.AI_PROVIDER_MAX_TOKENS ?? 1200)));
  const timeoutMs = Math.min(60000, Math.max(2000, Number(process.env.AI_PROVIDER_TIMEOUT_MS ?? 20000)));

  return {
    enabledByEnv,
    providerName,
    modelId,
    apiKeyPresent,
    baseUrl,
    temperature,
    maxOutputTokens,
    timeoutMs,
    globalKillSwitch,
  };
}

export function getAIProviderStatus(workspace?: Workspace | null): AIProviderStatusSnapshot {
  const cfg = readAIProviderConfig();
  const configuredOnServer = Boolean(
    cfg.enabledByEnv && cfg.providerName && cfg.modelId && cfg.apiKeyPresent
  );
  const killSwitched = cfg.globalKillSwitch || Boolean(workspace?.aiKillSwitchEnabled);
  const enabled = configuredOnServer && !killSwitched;

  let status: AIProviderStatusSnapshot['status'] = 'NOT_CONFIGURED';
  let explanation =
    'Manual-first mode is active. No AI model or AI Gateway is configured on the server. Set AI_PROVIDER_ENABLED=true, AI_PROVIDER_NAME, AI_PROVIDER_MODEL, and AI_PROVIDER_API_KEY on the server to unlock optional AI suggestion drafts.';

  if (configuredOnServer && killSwitched) {
    status = 'DISABLED';
    explanation = cfg.globalKillSwitch
      ? 'AI provider is configured on the server but disabled by AI_GLOBAL_KILL_SWITCH.'
      : 'AI provider is disabled for this workspace by the workspace AI kill switch.';
  } else if (enabled) {
    status = 'CONNECTED';
    explanation = `Optional AI provider "${cfg.providerName}" (${cfg.modelId}) is ready for explicit user-requested drafts. AI output never overwrites manual text automatically.`;
  }

  return {
    enabled,
    configuredOnServer,
    workspaceKillSwitchEnabled: Boolean(workspace?.aiKillSwitchEnabled),
    status,
    providerName: configuredOnServer ? cfg.providerName : null,
    modelAlias: configuredOnServer ? cfg.modelId : null,
    lastCheckedAt: new Date().toISOString(),
    requiredSecretNames: [
      'AI_PROVIDER_ENABLED',
      'AI_PROVIDER_NAME',
      'AI_PROVIDER_MODEL',
      'AI_PROVIDER_API_KEY',
    ],
    explanation,
    availableTasks: [
      'generateIdeas',
      'researchTopic',
      'extractClaims',
      'generateScript',
      'rewriteScriptBeat',
      'generateStoryboard',
      'generatePlatformMetadata',
      'analyzeTranscript',
      'summarizeComments',
      'performanceInsights',
    ],
  };
}

export class AIProviderNotConfiguredError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(taskName: string, reason?: string, code = 'AI_PROVIDER_NOT_CONFIGURED', statusCode = 503) {
    super(
      reason ||
        `AI task "${taskName}" is unavailable because AI API/Gateway mode is not configured. Continue in Manual mode.`
    );
    this.name = 'AIProviderNotConfiguredError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function assertAIProviderEnabled(taskName: string, workspace?: Workspace | null): AIProviderRuntimeConfig {
  const cfg = readAIProviderConfig();
  if (cfg.globalKillSwitch || workspace?.aiKillSwitchEnabled) {
    throw new AIProviderNotConfiguredError(
      taskName,
      `AI task "${taskName}" is currently paused by the AI kill switch.`,
      'AI_KILL_SWITCH_ACTIVE',
      503
    );
  }
  if (!cfg.enabledByEnv || !cfg.providerName || !cfg.modelId || !cfg.apiKeyPresent) {
    throw new AIProviderNotConfiguredError(taskName);
  }
  return cfg;
}

/**
 * Isolated optional AI Gateway adapter (OpenAI-compatible JSON endpoint or configured gateway).
 * Never invoked automatically; only runs when configured on the server AND explicitly requested by the user.
 */
export async function invokeOptionalAIProvider<T = Record<string, unknown>>(
  req: AIInvocationRequest,
  transport: AITransportFn = fetch as unknown as AITransportFn
): Promise<{ result: AIInvocationResult<T>; usageLog: Omit<AIUsageLog, 'id'> }> {
  const cfg = assertAIProviderEnabled(req.taskName, req.workspace);
  const endpoint = cfg.baseUrl || 'https://api.openai.com/v1/chat/completions';
  const apiKey = process.env.AI_PROVIDER_API_KEY || '';
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

  try {
    const response = await transport(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.modelId,
        temperature: cfg.temperature,
        max_tokens: cfg.maxOutputTokens,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are a structured editorial assistant for Creator OS. Return valid JSON only. Never invent citations or claim live metrics.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              task: req.taskName,
              promptVersion: req.promptVersion,
              context: req.inputContext,
            }),
          },
        ],
      }),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - started;
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new AIProviderNotConfiguredError(
        req.taskName,
        `Configured AI provider returned HTTP ${response.status}: ${errText.slice(0, 180)}`,
        'AI_PROVIDER_UPSTREAM_ERROR',
        502
      );
    }

    const payload = await response.json();
    const rawContent = payload?.choices?.[0]?.message?.content;
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      throw new AIProviderNotConfiguredError(
        req.taskName,
        'AI provider returned an empty structured response.',
        'AI_INVALID_RESPONSE',
        502
      );
    }

    let parsed: T;
    try {
      parsed = JSON.parse(rawContent) as T;
    } catch {
      throw new AIProviderNotConfiguredError(
        req.taskName,
        'AI provider output was not valid JSON.',
        'AI_SCHEMA_VALIDATION_FAILED',
        502
      );
    }

    const inputTokens =
      typeof payload?.usage?.prompt_tokens === 'number' ? payload.usage.prompt_tokens : null;
    const outputTokens =
      typeof payload?.usage?.completion_tokens === 'number' ? payload.usage.completion_tokens : null;
    const generatedAt = new Date().toISOString();

    return {
      result: {
        output: parsed,
        provider: cfg.providerName!,
        model: cfg.modelId!,
        promptVersion: req.promptVersion,
        latencyMs,
        inputTokens,
        outputTokens,
        generatedAt,
      },
      usageLog: {
        workspaceId: req.workspace.id,
        userId: req.userId,
        taskName: req.taskName,
        provider: cfg.providerName!,
        model: cfg.modelId!,
        promptVersion: req.promptVersion,
        latencyMs,
        inputTokens,
        outputTokens,
        status: 'SUCCESS',
        errorCode: null,
        createdAt: generatedAt,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeAIMetadataSuggestion(
  platform: PlatformKey,
  raw: Record<string, unknown>,
  fallback: PlatformMetadataFields
): PlatformMetadataFields {
  return {
    title: typeof raw.title === 'string' ? raw.title.slice(0, 150) : fallback.title,
    captionDescription:
      typeof raw.captionDescription === 'string'
        ? raw.captionDescription.slice(0, 5000)
        : fallback.captionDescription,
    hashtags: Array.isArray(raw.hashtags)
      ? raw.hashtags.filter((h): h is string => typeof h === 'string').slice(0, 20)
      : fallback.hashtags,
    keywordsTags: Array.isArray(raw.keywordsTags)
      ? raw.keywordsTags.filter((k): k is string => typeof k === 'string').slice(0, 25)
      : fallback.keywordsTags,
    categoryOrAudience:
      typeof raw.categoryOrAudience === 'string'
        ? raw.categoryOrAudience.slice(0, 80)
        : fallback.categoryOrAudience,
    ctaText: typeof raw.ctaText === 'string' ? raw.ctaText.slice(0, 280) : fallback.ctaText,
    pinnedCommentDraft:
      typeof raw.pinnedCommentDraft === 'string'
        ? raw.pinnedCommentDraft.slice(0, 500)
        : fallback.pinnedCommentDraft,
    coverAssetId: fallback.coverAssetId,
    coverAltText:
      typeof raw.coverAltText === 'string' ? raw.coverAltText.slice(0, 280) : fallback.coverAltText,
    visibility: fallback.visibility,
    madeForKids: fallback.madeForKids,
    extraOptions: { ...fallback.extraOptions, suggestedForPlatform: platform },
  };
}
