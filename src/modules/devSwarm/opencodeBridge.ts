import { platformFetch } from '../../lib/platform';

export const OPENCODE_BASE_URL = 'http://127.0.0.1:4096';
export const OPENCODE_START_COMMAND = 'opencode serve --port 4096 --cors "*"';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2_000_000;

export interface OpenCodeModel {
  id: string;
  providerId: string;
  modelId: string;
  name: string;
}

export interface OpenCodeConnection {
  connected: boolean;
  version: string | null;
  models: OpenCodeModel[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : fallback;
}

async function request(path: string, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
  const controller = new AbortController();
  const externalSignal = init?.signal;
  const abortFromExternal = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', abortFromExternal, { once: true });
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await platformFetch(`${OPENCODE_BASE_URL}${path}`, {
      ...init,
      signal: controller.signal,
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    });
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new Error('OpenCode response exceeded the 2 MB limit.');
    if (!response.ok) {
      throw new Error(`OpenCode returned HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : '.'}`);
    }
    if (!text.trim()) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error('OpenCode returned malformed JSON.');
    }
  } catch (error) {
    if (externalSignal?.aborted) throw new DOMException('The OpenCode request was cancelled.', 'AbortError');
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('OpenCode request timed out. Check that the local server is running.');
    }
    if (error instanceof TypeError) {
      throw new Error('Cannot reach local OpenCode. Start `opencode serve` and confirm its CORS setting.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abortFromExternal);
  }
}

function normalizeModels(payload: unknown): OpenCodeModel[] {
  const providerList = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.all)
      ? payload.all
      : isRecord(payload) && Array.isArray(payload.providers)
        ? payload.providers
        : isRecord(payload) && Array.isArray(payload.data)
          ? payload.data
        : [];
  const models: OpenCodeModel[] = [];

  for (const rawProvider of providerList) {
    if (!isRecord(rawProvider)) continue;
    if (typeof rawProvider.providerID === 'string' && typeof rawProvider.modelID === 'string') {
      const providerId = rawProvider.providerID.trim();
      const modelId = rawProvider.modelID.trim();
      if (providerId && modelId) {
        models.push({
          id: `${providerId}/${modelId}`,
          providerId,
          modelId,
          name: `${boundedText(rawProvider.providerName, providerId)} · ${boundedText(rawProvider.name, modelId)}`,
        });
      }
      continue;
    }
    const providerId = typeof rawProvider.id === 'string' ? rawProvider.id.trim() : '';
    const providerName = boundedText(rawProvider.name, providerId);
    if (!providerId) continue;

    const rawModels = rawProvider.models;
    const entries: Array<[string, unknown]> = Array.isArray(rawModels)
      ? rawModels.flatMap((item): Array<[string, unknown]> =>
          isRecord(item) && typeof item.id === 'string' ? [[item.id, item]] : [],
        )
      : isRecord(rawModels)
        ? Object.entries(rawModels)
        : [];
    for (const [modelKey, rawModel] of entries) {
      if (!isRecord(rawModel)) continue;
      const modelId = typeof rawModel.modelID === 'string' && rawModel.modelID.trim()
        ? rawModel.modelID.trim()
        : typeof rawModel.id === 'string' && rawModel.id.trim()
          ? rawModel.id.trim()
        : modelKey.trim();
      if (!modelId) continue;
      models.push({
        id: `${providerId}/${modelId}`,
        providerId,
        modelId,
        name: `${providerName} · ${boundedText(rawModel.name, modelId)}`,
      });
    }
  }

  return [...new Map(models.map((model) => [model.id, model])).values()]
    .sort((left, right) => left.id.localeCompare(right.id));
}

function extractSessionId(payload: unknown): string {
  if (!isRecord(payload)) throw new Error('OpenCode did not return a session object.');
  const session = isRecord(payload.data) ? payload.data : payload;
  const sessionId = typeof session.id === 'string'
    ? session.id
      : '';
  if (!sessionId || sessionId.length > 256) throw new Error('OpenCode returned an invalid session ID.');
  return sessionId;
}

function extractAssistantText(payload: unknown): string {
  if (typeof payload === 'string') return payload;
  if (Array.isArray(payload)) {
    return payload.map(extractAssistantText).filter(Boolean).join('\n');
  }
  if (!isRecord(payload)) return '';
  if ('data' in payload) return extractAssistantText(payload.data);
  const directText = typeof payload.text === 'string' ? payload.text : '';
  const contentParts = Array.isArray(payload.content) ? payload.content : [];
  const parts = [
    ...(Array.isArray(payload.parts) ? payload.parts : []),
    ...contentParts,
  ].map((part) => {
        if (!isRecord(part)) return '';
        return typeof part.text === 'string' && (part.type === 'text' || part.type === undefined)
          ? part.text
          : '';
      }).filter(Boolean).join('\n');
  const nested = isRecord(payload.message) ? extractAssistantText(payload.message) : '';
  const assistantItems = Array.isArray(payload.data)
    ? payload.data.filter((item) => isRecord(item) && item.type === 'assistant').map(extractAssistantText).join('\n')
    : '';
  return [directText, parts, nested, assistantItems].filter(Boolean).join('\n');
}

export class OpenCodeBridge {
  private apiPrefix = '';

  async connect(): Promise<OpenCodeConnection> {
    let health: unknown = null;
    let providers: unknown = null;
    let modelList: unknown = null;
    let lastError: unknown;

    for (const prefix of ['', '/api']) {
      providers = null;
      modelList = null;
      health = null;
      try {
        health = await request(`${prefix}/global/health`);
        if (isRecord(health) && health.healthy === false) {
          throw new Error('OpenCode local server reported an unhealthy status.');
        }
      } catch (healthError) {
        lastError = healthError;
        try {
          providers = await request(`${prefix}/provider`);
        } catch (providerError) {
          lastError = providerError;
          continue;
        }
      }

      if (!providers) {
        try {
          providers = await request(`${prefix}/provider`);
        } catch (providerError) {
          lastError = providerError;
          continue;
        }
      }
      try {
        modelList = await request(`${prefix}/model`);
      } catch {
        modelList = null;
      }
      this.apiPrefix = prefix;
      const models = normalizeModels(modelList);
      if (models.length === 0) models.push(...normalizeModels(providers));
      if (models.length === 0) {
        lastError = new Error('Connected to OpenCode, but it returned no active models from /model or /provider.');
        continue;
      }
      return {
        connected: true,
        version: isRecord(health) ? boundedText(health.version, '') || null : null,
        models,
      };
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('Unable to connect to the local OpenCode server.');
  }

  async dispatch(prompt: string, model: OpenCodeModel, signal?: AbortSignal): Promise<string> {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) throw new Error('Enter a prompt before dispatching to OpenCode.');
    if (cleanPrompt.length > 200_000) throw new Error('Prompt exceeds the 200 KB OpenCode limit.');

    const session = await request(`${this.apiPrefix}/session`, {
      method: 'POST',
      body: JSON.stringify({ title: `Veradusk · ${cleanPrompt.slice(0, 100)}` }),
      signal,
    });
    const sessionId = extractSessionId(session);
    const encodedId = encodeURIComponent(sessionId);
    let text = '';
    try {
      const legacyResult = await request(`${this.apiPrefix}/session/${encodedId}/message`, {
        method: 'POST',
        body: JSON.stringify({
          model: { providerID: model.providerId, modelID: model.modelId },
          parts: [{ type: 'text', text: cleanPrompt }],
        }),
        signal,
      });
      text = extractAssistantText(legacyResult);
    } catch (legacyError) {
      if (!(legacyError instanceof Error) || !/HTTP (404|405)\b/.test(legacyError.message)) {
        throw legacyError;
      }
    }

    if (!text.trim()) {
      await request(`${this.apiPrefix}/session/${encodedId}/model`, {
        method: 'POST',
        body: JSON.stringify({ model: { id: model.modelId, providerID: model.providerId } }),
        signal,
      });
      await request(`${this.apiPrefix}/session/${encodedId}/prompt`, {
        method: 'POST',
        body: JSON.stringify({ text: cleanPrompt }),
        signal,
      });
      await request(`${this.apiPrefix}/experimental/session/${encodedId}/wait`, {
        method: 'POST',
        body: JSON.stringify({}),
        signal,
      }, 180_000);
      const messages = await request(
        `${this.apiPrefix}/session/${encodedId}/message?limit=20&order=desc&type=assistant`,
        { signal },
      );
      text = extractAssistantText(messages);
    }
    if (!text.trim()) {
      throw new Error('OpenCode completed the request without returning readable assistant text.');
    }
    return text.trim();
  }
}

export const openCodeBridge = new OpenCodeBridge();
