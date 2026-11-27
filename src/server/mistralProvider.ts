import { extractJsonStringFromModelOutput } from './groqProvider.js';
import { resolveActiveMistralApiKey } from './singleKeyService.js';

export const MISTRAL_API_ENDPOINT = 'https://api.mistral.ai/v1/chat/completions';

export const MISTRAL_PRIMARY_MODEL = 'mistral:mistral-small-latest';
export const MISTRAL_FAST_MODEL = 'mistral:ministral-8b-latest';
export const MISTRAL_VISION_MODEL = 'mistral:mistral-small-latest';

const MISTRAL_FALLBACK_ON_ERROR: Record<string, string> = {
  'mistral-small-latest': 'ministral-14b-latest',
  'ministral-14b-latest': 'ministral-8b-latest',
  'ministral-8b-latest': 'mistral-small-latest',
  'mistral-large-latest': 'mistral-small-latest',
};

export function isMistralModelId(modelId: string): boolean {
  return (modelId || '').trim().toLowerCase().startsWith('mistral:');
}

export function stripMistralPrefix(modelId: string): string {
  const trimmed = (modelId || '').trim();
  return trimmed.toLowerCase().startsWith('mistral:') ? trimmed.slice(8).trim() : trimmed;
}

export function getMistralApiKey(): string {
  return resolveActiveMistralApiKey();
}

export function isMistralConfigured(): boolean {
  return getMistralApiKey().length > 0;
}

export interface MistralCompletionResult {
  text: string;
  promptTokens: number;
  candidateTokens: number;
  totalTokens: number;
  resolvedModel?: string;
  systemFingerprint?: string;
}

type MistralContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

type MistralMessage = {
  role: 'system' | 'user';
  content: string | MistralContentPart[];
};

async function executeMistralRequest(params: {
  apiKey: string;
  mistralModel: string;
  messages: MistralMessage[];
  jsonMode?: boolean;
  maxTokens: number;
  temperature: number;
  seed?: number;
  signal?: AbortSignal;
}): Promise<{ ok: true; result: MistralCompletionResult } | { ok: false; status: number; errText: string }> {
  const sendOnce = async (useResponseFormatJson: boolean, includeSeed: boolean) => {
    const body: Record<string, unknown> = {
      model: params.mistralModel,
      messages: params.messages,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
    };

    if (includeSeed && typeof params.seed === 'number' && Number.isFinite(params.seed)) {
      body.random_seed = Math.floor(params.seed);
    }

    if (useResponseFormatJson) {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(MISTRAL_API_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false as const, status: res.status, errText };
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };

    const rawContent = data.choices?.[0]?.message?.content;
    const content =
      typeof rawContent === 'string'
        ? rawContent.trim()
        : Array.isArray(rawContent)
          ? rawContent
              .map((part) => (typeof part?.text === 'string' ? part.text : ''))
              .join('\n')
              .trim()
          : '';

    const text = params.jsonMode ? extractJsonStringFromModelOutput(content) : content;
    const promptTokens = Number(data.usage?.prompt_tokens) || 0;
    const candidateTokens = Number(data.usage?.completion_tokens) || 0;
    const totalTokens = Number(data.usage?.total_tokens) || promptTokens + candidateTokens;

    return {
      ok: true as const,
      result: {
        text,
        promptTokens,
        candidateTokens,
        totalTokens,
        resolvedModel: `mistral:${params.mistralModel}`,
      },
    };
  };

  const primary = await sendOnce(Boolean(params.jsonMode), params.seed !== undefined);
  if (primary.ok) return primary;

  if (primary.status === 400 && params.seed !== undefined && /seed/i.test(primary.errText)) {
    const noSeed = await sendOnce(Boolean(params.jsonMode), false);
    if (noSeed.ok) return noSeed;
  }

  if (primary.status === 400 && params.jsonMode) {
    return sendOnce(false, false);
  }

  return primary;
}

export async function callMistralChatCompletion(params: {
  modelId: string;
  prompt: string;
  images?: Array<{ mimeType: string; base64: string }>;
  systemInstruction?: string;
  jsonMode?: boolean;
  jsonSchemaHint?: string;
  maxOutputTokens?: number;
  temperature?: number;
  seed?: number;
  signal?: AbortSignal;
  apiKeyOverride?: string;
  strictModelLock?: boolean;
}): Promise<MistralCompletionResult> {
  const apiKey = (params.apiKeyOverride || '').trim() || getMistralApiKey();
  if (!apiKey) {
    throw new Error(
      'MISTRAL_API_KEY_UNCONFIGURED: Chưa cấu hình Mistral API Key (biến môi trường MISTRAL_API_KEY).'
    );
  }

  const hasImages = Array.isArray(params.images) && params.images.length > 0;
  const requestedModel = stripMistralPrefix(params.modelId) || 'mistral-small-latest';

  const systemParts: string[] = [];
  if (params.systemInstruction) {
    systemParts.push(params.systemInstruction.trim());
  }
  if (params.jsonMode) {
    systemParts.push(
      'BẮT BUỘC trả về duy nhất 1 JSON object hợp lệ (không thêm markdown, không thêm giải thích ngoài JSON).'
    );
    if (params.jsonSchemaHint) {
      systemParts.push(`Cấu trúc JSON bắt buộc:\n${params.jsonSchemaHint}`);
    }
  }

  const messages: MistralMessage[] = [];
  if (systemParts.length > 0) {
    messages.push({ role: 'system', content: systemParts.join('\n\n') });
  }
  if (hasImages) {
    const parts: MistralContentPart[] = [
      ...params.images!.map((img) => ({
        type: 'image_url' as const,
        image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
      })),
      { type: 'text', text: params.prompt },
    ];
    messages.push({ role: 'user', content: parts });
  } else {
    messages.push({ role: 'user', content: params.prompt });
  }

  const maxTokens = Math.min(8192, Math.max(256, params.maxOutputTokens || 2048));
  const temperature =
    typeof params.temperature === 'number' && Number.isFinite(params.temperature)
      ? Math.max(0, Math.min(2, params.temperature))
      : params.jsonMode
        ? 0
        : 0.2;

  let response = await executeMistralRequest({
    apiKey,
    mistralModel: requestedModel,
    messages,
    jsonMode: params.jsonMode,
    maxTokens,
    temperature,
    seed: params.seed,
    signal: params.signal,
  });

  if (
    !response.ok &&
    !params.strictModelLock &&
    (response.status === 404 || response.status === 400 || response.status === 403 || response.status === 429)
  ) {
    const fallbackModel = MISTRAL_FALLBACK_ON_ERROR[requestedModel];
    if (fallbackModel && fallbackModel !== requestedModel) {
      response = await executeMistralRequest({
        apiKey,
        mistralModel: fallbackModel,
        messages,
        jsonMode: params.jsonMode,
        maxTokens,
        temperature,
        seed: params.seed,
        signal: params.signal,
      });
    }
  }

  if (!response.ok) {
    const snippet = response.errText.slice(0, 260);
    if (response.status === 401 || response.status === 403) {
      throw new Error(`API_KEY_INVALID (Mistral ${response.status}): ${snippet}`);
    }
    if (response.status === 429) {
      throw new Error(`429 RESOURCE_EXHAUSTED (Mistral): ${snippet}`);
    }
    if (response.status === 503 || response.status >= 500) {
      throw new Error(`${response.status} UNAVAILABLE (Mistral): ${snippet}`);
    }
    throw new Error(`Mistral API error (${response.status}): ${snippet}`);
  }

  return response.result;
}
