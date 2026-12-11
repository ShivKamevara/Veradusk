import type { ChatCompletionMessageParam } from '@mlc-ai/web-llm';
import type { ApiChatMessage, ChatMessageContent, StreamOptions } from './apiPool';

export const WEB_LLM_MODEL_ID = 'Llama-3.2-3B-Instruct-q4f16_1-MLC';

type WebLlmState = 'disabled' | 'loading' | 'ready' | 'unsupported' | 'error';

export interface WebLlmStatus {
  enabled: boolean;
  state: WebLlmState;
  progress: number;
  message: string;
  modelId: string;
}

interface WebLlmEngine {
  chat: {
    completions: {
      create: (request: {
        messages: ChatCompletionMessageParam[];
        stream: true;
        max_tokens: number;
        model: string;
      }) => Promise<AsyncIterable<{
        choices?: Array<{ delta?: { content?: string | null } }>;
      }>>;
    };
  };
  interruptGenerate: () => Promise<void>;
  unload: () => Promise<void>;
}

const initialStatus: WebLlmStatus = {
  enabled: false,
  state: 'disabled',
  progress: 0,
  message: 'Built-in browser AI is disabled.',
  modelId: WEB_LLM_MODEL_ID,
};

let status = { ...initialStatus };
let engine: WebLlmEngine | null = null;
let loading: Promise<void> | null = null;
let activeGenerations = 0;
let unloadWhenIdle = false;
const listeners = new Set<(next: WebLlmStatus) => void>();

function publish(next: WebLlmStatus): void {
  status = next;
  for (const listener of listeners) listener({ ...next });
}

export function getWebLlmStatus(): WebLlmStatus {
  return { ...status };
}

export function subscribeWebLlmStatus(listener: (next: WebLlmStatus) => void): () => void {
  listeners.add(listener);
  listener(getWebLlmStatus());
  return () => listeners.delete(listener);
}

export function isWebGpuAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

function contentToText(content: ChatMessageContent | null): string {
  if (content === null) return '';
  if (typeof content === 'string') return content;
  const imagePart = content.find((part) => part.type === 'image_url');
  if (imagePart) {
    throw new Error('The built-in browser model does not support image input. Use a vision-enabled API endpoint.');
  }
  return content.map((part) => part.type === 'text' ? part.text : '').join('');
}

function toWebLlmMessages(messages: ApiChatMessage[]): ChatCompletionMessageParam[] {
  return messages.map((message): ChatCompletionMessageParam => {
    const content = contentToText(message.content);
    if (message.role === 'system') return { role: 'system', content };
    if (message.role === 'user') return { role: 'user', content, ...(message.name ? { name: message.name } : {}) };
    if (message.role === 'tool') {
      if (!message.tool_call_id) throw new Error('A tool reply is missing its tool call ID.');
      return { role: 'tool', content, tool_call_id: message.tool_call_id };
    }
    return {
      role: 'assistant',
      content,
      ...(message.name ? { name: message.name } : {}),
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
    };
  });
}

async function ensureEngine(): Promise<void> {
  if (!status.enabled) throw new Error('Enable Built-in Browser AI in the API Vault before chatting without an API endpoint.');
  if (engine) return;
  if (loading) return loading;
  loading = (async () => {
    publish({
      enabled: true,
      state: 'loading',
      progress: 0,
      message: 'Preparing the browser model…',
      modelId: WEB_LLM_MODEL_ID,
    });
    try {
      const { CreateMLCEngine } = await import('@mlc-ai/web-llm');
      const created = await CreateMLCEngine(WEB_LLM_MODEL_ID, {
        initProgressCallback: (report) => {
          if (!status.enabled) return;
          publish({
            enabled: true,
            state: 'loading',
            progress: Math.max(0, Math.min(100, Math.round(report.progress * 100))),
            message: report.text || 'Downloading model weights into browser storage…',
            modelId: WEB_LLM_MODEL_ID,
          });
        },
      });
      if (!status.enabled) {
        await created.unload();
        return;
      }
      engine = created;
      publish({
        enabled: true,
        state: 'ready',
        progress: 100,
        message: 'Browser model is ready for local inference.',
        modelId: WEB_LLM_MODEL_ID,
      });
    } catch (error) {
      if (!status.enabled) return;
      const message = error instanceof Error ? error.message : 'Unable to load the browser model.';
      publish({
        enabled: true,
        state: 'error',
        progress: 0,
        message,
        modelId: WEB_LLM_MODEL_ID,
      });
      throw error;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

async function unloadIfIdle(): Promise<void> {
  if (!unloadWhenIdle || activeGenerations > 0 || !engine) return;
  const current = engine;
  engine = null;
  unloadWhenIdle = false;
  await current.unload();
}

export async function setWebLlmEnabled(enabled: boolean): Promise<void> {
  if (!enabled) {
    publish({ ...initialStatus, message: 'Built-in browser AI is disabled.' });
    unloadWhenIdle = true;
    try {
      await unloadIfIdle();
    } catch (error) {
      publish({
        ...initialStatus,
        state: 'error',
        message: error instanceof Error ? `Unable to release browser model resources: ${error.message}` : 'Unable to release browser model resources.',
      });
    }
    return;
  }
  if (!isWebGpuAvailable()) {
    publish({
      enabled: false,
      state: 'unsupported',
      progress: 0,
      message: 'WebGPU is not available in this browser or device. Use a WebGPU-enabled browser or configure a provider API key.',
      modelId: WEB_LLM_MODEL_ID,
    });
    return;
  }
  unloadWhenIdle = false;
  publish({
    enabled: true,
    state: engine ? 'ready' : 'loading',
    progress: engine ? 100 : 0,
    message: engine ? 'Browser model is ready for local inference.' : 'Downloading model weights into browser storage…',
    modelId: WEB_LLM_MODEL_ID,
  });
  try {
    await ensureEngine();
  } catch {
    // The failure is exposed in the provider status for the settings UI.
  }
}

export const webLlmProvider = {
  isEnabled(): boolean {
    return status.enabled;
  },

  streamChat(
    messages: ApiChatMessage[],
    signal?: AbortSignal,
    options: StreamOptions = {},
  ): ReadableStream<string> {
    return new ReadableStream<string>({
      start(controller) {
        void (async () => {
          let abortHandler: (() => void) | undefined;
          let generationStarted = false;
          try {
            if (options.requireVision) {
              throw new Error('The built-in browser model does not support vision. Use a vision-enabled API endpoint.');
            }
            if (options.tools?.length) {
              throw new Error('The built-in browser model cannot run function tools. Configure an API endpoint for tool-enabled chats.');
            }
            if (signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError');
            await ensureEngine();
            if (!engine) throw new Error('The browser model could not be initialized.');
            const activeEngine = engine;
            activeGenerations += 1;
            generationStarted = true;
            abortHandler = () => {
              void activeEngine.interruptGenerate().catch((error: unknown) => {
                const message = error instanceof Error ? error.message : 'Unable to interrupt browser model generation.';
                publish({ ...status, state: 'error', message });
              });
            };
            signal?.addEventListener('abort', abortHandler, { once: true });
            const stream = await activeEngine.chat.completions.create({
              messages: toWebLlmMessages(messages),
              stream: true,
              max_tokens: Number.isFinite(options.maxTokens)
                ? Math.max(1, Math.min(128_000, Math.floor(options.maxTokens ?? 2048)))
                : 2048,
              model: WEB_LLM_MODEL_ID,
            });
            for await (const chunk of stream) {
              if (signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError');
              const content = chunk.choices?.[0]?.delta?.content;
              if (typeof content === 'string' && content) controller.enqueue(content);
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          } finally {
            if (signal && abortHandler) signal.removeEventListener('abort', abortHandler);
            if (generationStarted) {
              activeGenerations -= 1;
              try {
                await unloadIfIdle();
              } catch (error) {
                const message = error instanceof Error ? error.message : 'Unable to release browser model resources.';
                publish({ ...status, state: 'error', message });
              }
            }
          }
        })();
      },
    });
  },
};
