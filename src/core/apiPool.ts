import type { ApiEndpoint, ApiRole } from '../types';
import { cryptoVault } from './cryptoVault';

export interface EndpointMetrics {
  latencyMs: number | null;
  tokensPerSecond: number | null;
  lastCheckedAt: string | null;
  cooldownUntil: number | null;
  lastError: string | null;
}

interface ChatCompletionChunk {
  choices?: Array<{
    delta?: {
      content?: string | Array<{ text?: string }>;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
}

export type ChatMessageContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } }
    >;

export interface ApiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ApiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  };
}

export interface ApiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: ChatMessageContent | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ApiToolCall[];
}

export interface StreamOptions {
  endpointId?: string;
  requireVision?: boolean;
  maxTokens?: number;
  temperature?: number;
  frequencyPenalty?: number;
  repeatPenalty?: number;
  tools?: ApiToolDefinition[];
  onToolCalls?: (calls: ApiToolCall[]) => void;
  onEndpointSelected?: (endpoint: ApiEndpoint) => void;
}

export interface OfflineChatFallback {
  isEnabled(): boolean;
  streamChat(messages: ApiChatMessage[], signal?: AbortSignal, options?: StreamOptions): ReadableStream<string>;
}

export const DEFAULT_MAX_TOKENS = 2048;

const EMPTY_METRICS = (): EndpointMetrics => ({
  latencyMs: null,
  tokensPerSecond: null,
  lastCheckedAt: null,
  cooldownUntil: null,
  lastError: null,
});

function endpointUrl(baseUrl: string, path: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}/${path}`;
}

function endpointHostname(endpoint: Pick<ApiEndpoint, 'baseUrl'>): string {
  try {
    return new URL(endpoint.baseUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isLocalApiEndpoint(endpoint: Pick<ApiEndpoint, 'baseUrl'>): boolean {
  const hostname = endpointHostname(endpoint);
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]' || hostname.endsWith('.localhost');
}

function isOllamaEndpoint(endpoint: ApiEndpoint): boolean {
  try {
    const url = new URL(endpoint.baseUrl);
    return url.port === '11434' || url.hostname.toLowerCase().includes('ollama');
  } catch {
    return false;
  }
}

function getErrorMessage(body: string, status: number): string {
  if (!body) return `Request failed with HTTP ${status}.`;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
      const error = parsed.error;
      if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
        return error.message;
      }
    }
  } catch {
    return body.slice(0, 300);
  }
  return body.slice(0, 300);
}

function cooldownMilliseconds(response: Response): number {
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(1_000, Math.min(seconds * 1_000, 120_000));
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(1_000, Math.min(date - Date.now(), 120_000));
  }
  return 60_000;
}

function extractContent(chunk: ChatCompletionChunk): string {
  const content = chunk.choices?.[0]?.delta?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => part.text ?? '').join('');
  return '';
}

export class ApiPool {
  private endpoints: ApiEndpoint[] = [];
  private readonly metrics = new Map<string, EndpointMetrics>();
  private offlineFallback: OfflineChatFallback | null = null;

  setOfflineFallback(fallback: OfflineChatFallback | null): void {
    this.offlineFallback = fallback;
  }

  configure(endpoints: ApiEndpoint[]): void {
    this.endpoints = endpoints.map((endpoint) => ({ ...endpoint, roles: [...endpoint.roles] }));
    for (const endpoint of endpoints) {
      if (!this.metrics.has(endpoint.id)) this.metrics.set(endpoint.id, EMPTY_METRICS());
    }
    for (const id of this.metrics.keys()) {
      if (!endpoints.some((endpoint) => endpoint.id === id)) this.metrics.delete(id);
    }
  }

  getMetrics(endpointId: string): EndpointMetrics {
    return { ...(this.metrics.get(endpointId) ?? EMPTY_METRICS()) };
  }

  getEndpoints(): ApiEndpoint[] {
    return this.endpoints.map((endpoint) => ({ ...endpoint, roles: [...endpoint.roles] }));
  }

  async ping(endpoint: ApiEndpoint): Promise<number> {
    const start = performance.now();
    const response = await fetch(endpointUrl(endpoint.baseUrl, 'models'), {
      headers: endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {},
    });
    const latencyMs = Math.round(performance.now() - start);
    const metrics = this.metrics.get(endpoint.id) ?? EMPTY_METRICS();
    metrics.latencyMs = latencyMs;
    metrics.lastCheckedAt = new Date().toISOString();
    metrics.lastError = response.ok ? null : `HTTP ${response.status}: ${getErrorMessage(await response.text(), response.status)}`;
    this.metrics.set(endpoint.id, metrics);
    if (!response.ok) throw new Error(metrics.lastError ?? `Endpoint returned HTTP ${response.status}.`);
    return latencyMs;
  }

  async fetchModels(endpoint: Pick<ApiEndpoint, 'baseUrl' | 'apiKey'>): Promise<string[]> {
    const response = await fetch(endpointUrl(endpoint.baseUrl, 'models'), {
      headers: endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {},
    });
    if (!response.ok) {
      throw new Error(`Unable to fetch models (HTTP ${response.status}): ${getErrorMessage(await response.text(), response.status)}`);
    }
    const payload: unknown = await response.json();
    if (typeof payload !== 'object' || payload === null || !('data' in payload) || !Array.isArray(payload.data)) {
      throw new Error('The endpoint returned an unexpected model list format.');
    }
    const models = payload.data.flatMap((item: unknown) =>
      typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'string'
        ? [item.id]
        : [],
    );
    if (models.length === 0) throw new Error('The endpoint did not return any model IDs.');
    return [...new Set(models)].sort((a, b) => a.localeCompare(b));
  }

  getEndpointForRole(role: ApiRole, requireVision = false): ApiEndpoint | undefined {
    return this.endpoints.find(
      (endpoint) =>
        endpoint.enabled &&
        endpoint.roles.includes(role) &&
        (!requireVision || endpoint.supportsVision === true) &&
        (this.metrics.get(endpoint.id)?.cooldownUntil ?? 0) <= Date.now(),
    );
  }

  streamChat(
    role: ApiRole,
    messages: ApiChatMessage[],
    signal?: AbortSignal,
    options: StreamOptions = {},
  ): ReadableStream<string> {
    const candidates = this.endpoints.filter(
      (endpoint) =>
        endpoint.enabled &&
        (options.endpointId ? endpoint.id === options.endpointId : endpoint.roles.includes(role)) &&
        (!options.requireVision || endpoint.supportsVision === true) &&
        (this.metrics.get(endpoint.id)?.cooldownUntil ?? 0) <= Date.now(),
    );
    const useOfflineFallback = Boolean(
      this.offlineFallback?.isEnabled() &&
      !options.endpointId &&
      !options.requireVision &&
      !options.tools?.length,
    );
    if (candidates.length === 0 && !useOfflineFallback) {
      return new ReadableStream({
        start(controller) {
          controller.error(new Error(`No enabled, available endpoint is assigned to the "${role}" role.`));
        },
      });
    }

    return new ReadableStream<string>({
      start: async (controller) => {
        cryptoVault.setActivity('ai-stream', true);
        try {
          if (candidates.length === 0 && useOfflineFallback && this.offlineFallback) {
            await this.pipeOfflineFallback(this.offlineFallback, messages, signal, options, controller);
            controller.close();
            return;
          }
          const failures: string[] = [];
          for (const endpoint of candidates) {
            if (signal?.aborted) {
              controller.error(new DOMException('The request was cancelled.', 'AbortError'));
              return;
            }
            const startedAt = performance.now();
            const metrics = this.metrics.get(endpoint.id) ?? EMPTY_METRICS();
            let responseStarted = false;
            try {
              const configuredMaxTokens = Math.max(
                1,
                Math.min(128_000, Math.floor(options.maxTokens ?? endpoint.maxTokens ?? DEFAULT_MAX_TOKENS)),
              );
              const maxTokens = isLocalApiEndpoint(endpoint) || isOllamaEndpoint(endpoint)
                ? Math.min(2048, configuredMaxTokens)
                : configuredMaxTokens;
              const response = await fetch(endpointUrl(endpoint.baseUrl, 'chat/completions'), {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
                },
                body: JSON.stringify({
                  model: endpoint.model,
                  messages,
                  stream: true,
                  max_tokens: maxTokens,
                  ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
                  ...(options.frequencyPenalty !== undefined ? { frequency_penalty: options.frequencyPenalty } : {}),
                  ...(options.tools?.length ? { tools: options.tools, tool_choice: 'auto' } : {}),
                  ...(isOllamaEndpoint(endpoint)
                    ? {
                        options: {
                          num_ctx: 4096,
                          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
                          ...(options.repeatPenalty !== undefined ? { repeat_penalty: options.repeatPenalty } : {}),
                        },
                      }
                    : {}),
                }),
                signal,
              });
              metrics.latencyMs = Math.round(performance.now() - startedAt);
              metrics.lastCheckedAt = new Date().toISOString();
              if (response.status === 429) {
                const duration = cooldownMilliseconds(response);
                metrics.cooldownUntil = Date.now() + duration;
                metrics.lastError = `Rate limited; cooling down for ${Math.ceil(duration / 1_000)}s.`;
                this.metrics.set(endpoint.id, metrics);
                failures.push(`${endpoint.name}: ${metrics.lastError}`);
                continue;
              }
              if (!response.ok) {
                const message = getErrorMessage(await response.text(), response.status);
                metrics.lastError = `HTTP ${response.status}: ${message}`;
                this.metrics.set(endpoint.id, metrics);
                failures.push(`${endpoint.name}: ${metrics.lastError}`);
                continue;
              }
              if (!response.body) {
                metrics.lastError = 'The endpoint returned an empty response body.';
                this.metrics.set(endpoint.id, metrics);
                failures.push(`${endpoint.name}: ${metrics.lastError}`);
                continue;
              }
              responseStarted = true;
              options.onEndpointSelected?.(endpoint);
              await this.readEventStream(response.body, controller, metrics, startedAt, signal, options);
              metrics.lastError = null;
              metrics.cooldownUntil = null;
              this.metrics.set(endpoint.id, metrics);
              controller.close();
              return;
            } catch (error) {
              if (signal?.aborted) {
                controller.error(new DOMException('The request was cancelled.', 'AbortError'));
                return;
              }
              metrics.lastError = error instanceof Error ? error.message : 'Network request failed.';
              this.metrics.set(endpoint.id, metrics);
              if (responseStarted) {
                controller.error(error);
                return;
              }
              failures.push(`${endpoint.name}: ${metrics.lastError}`);
            }
          }
          if (useOfflineFallback && this.offlineFallback) {
            await this.pipeOfflineFallback(this.offlineFallback, messages, signal, options, controller);
            controller.close();
            return;
          }
          controller.error(new Error(`All configured endpoints failed. ${failures.join(' | ')}`));
        } finally {
          cryptoVault.setActivity('ai-stream', false);
        }
      },
    });
  }

  private async pipeOfflineFallback(
    fallback: OfflineChatFallback,
    messages: ApiChatMessage[],
    signal: AbortSignal | undefined,
    options: StreamOptions,
    controller: ReadableStreamDefaultController<string>,
  ): Promise<void> {
    if (signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError');
    const reader = fallback.streamChat(messages, signal, options).getReader();
    try {
      while (true) {
        if (signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError');
        const { value, done } = await reader.read();
        if (done) return;
        controller.enqueue(value);
      }
    } finally {
      if (signal?.aborted) await reader.cancel();
      reader.releaseLock();
    }
  }

  private async readEventStream(
    body: ReadableStream<Uint8Array>,
    controller: ReadableStreamDefaultController<string>,
    metrics: EndpointMetrics,
    startedAt: number,
    signal?: AbortSignal,
    options: StreamOptions = {},
  ): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let tokenCount = 0;
    let finished = false;
    const toolCalls = new Map<number, ApiToolCall>();
    const processChunk = (chunk: ChatCompletionChunk) => {
      const content = extractContent(chunk);
      if (content) {
        tokenCount += Math.max(1, Math.ceil(content.length / 4));
        controller.enqueue(content);
      }
      for (const delta of chunk.choices?.[0]?.delta?.tool_calls ?? []) {
        const index = delta.index ?? toolCalls.size;
        const existing = toolCalls.get(index) ?? {
          id: '',
          type: 'function' as const,
          function: { name: '', arguments: '' },
        };
        toolCalls.set(index, {
          id: delta.id ?? existing.id,
          type: 'function',
          function: {
            name: existing.function.name + (delta.function?.name ?? ''),
            arguments: existing.function.arguments + (delta.function?.arguments ?? ''),
          },
        });
      }
    };
    try {
      while (!finished) {
        if (signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError');
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') {
            finished = true;
            break;
          }
          try {
            processChunk(JSON.parse(data) as ChatCompletionChunk);
          } catch (error) {
            if (error instanceof SyntaxError) continue;
            throw error;
          }
        }
      }
      buffer += decoder.decode();
      if (!finished && buffer.startsWith('data:')) {
        const data = buffer.slice(5).trim();
        if (data && data !== '[DONE]') {
          try {
            processChunk(JSON.parse(data) as ChatCompletionChunk);
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
          }
        }
      }
      const calls = [...toolCalls.values()];
      if (calls.length > 0) {
        if (!options.onToolCalls) {
          throw new Error('The model requested tools, but no approval handler is configured.');
        }
        options.onToolCalls(calls);
      }
    } finally {
      if (finished || signal?.aborted) await reader.cancel();
      reader.releaseLock();
      const elapsedSeconds = Math.max((performance.now() - startedAt) / 1_000, 0.001);
      metrics.tokensPerSecond = Math.round((tokenCount / elapsedSeconds) * 10) / 10;
    }
  }
}

export const apiPool = new ApiPool();
