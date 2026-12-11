import { apiPool, type ApiChatMessage } from '../../core/apiPool';
import type { WebCmdContext } from '../../core/webCmd';
import type { ApiEndpoint, ApiRole } from '../../types';
import { streamChatWithMcpTools, type ToolCallTraceEntry } from '../mcp';
import type { PipelineStagePlan } from './teamTemplates';

export type SwarmStatus = 'idle' | 'streaming' | 'complete' | 'error' | 'aborted';

export interface SwarmFileContext {
  name: string;
  content: string;
  language?: string;
}

export interface FanoutResult {
  endpointId: string;
  endpointName: string;
  model: string;
  role: ApiRole;
  status: Exclude<SwarmStatus, 'idle'>;
  content: string;
  error?: string;
  latencyMs: number;
  tokenCount: number;
  tokensPerSecond: number | null;
  startedAt: number;
  completedAt?: number;
}

export interface PipelineStage {
  name: string;
  role: ApiRole;
  status: Exclude<SwarmStatus, 'idle'>;
  content: string;
  error?: string;
  endpointId?: string;
  endpointName?: string;
  model?: string;
  latencyMs: number;
  tokenCount: number;
  startedAt: number;
  completedAt?: number;
}

export interface PipelineResult {
  stages: PipelineStage[];
  synthesis?: string;
}

export interface OrchestrationOptions {
  endpointIds?: string[];
  maxTokens?: number;
  tokenBudget?: number;
  stageSpecs?: PipelineStagePlan[];
  signal?: AbortSignal;
  webCmdContext?: WebCmdContext;
  onTokenUsage?: (tokens: number) => void;
  onToolTrace?: (entry: ToolCallTraceEntry) => void;
}

function buildContextPrompt(prompt: string, files: SwarmFileContext[]): string {
  const sections = files.map((file) => (
    `### ${file.name}${file.language ? ` (${file.language})` : ''}\n\`\`\`${file.language ?? ''}\n${file.content}\n\`\`\``
  ));
  return [prompt.trim(), sections.length > 0 ? '## File context\n' + sections.join('\n\n') : ''].filter(Boolean).join('\n\n');
}

function estimateTokens(text: string): number {
  return text ? Math.max(1, Math.ceil(text.length / 4)) : 0;
}

function estimateMessageTokens(messages: ApiChatMessage[]): number {
  const characters = messages.reduce((total, message) => {
    const body = typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? message.content.map((part) => part.type === 'text' ? part.text : part.image_url.url).join('')
        : '';
    const tools = message.tool_calls?.map((call) => `${call.function.name}${call.function.arguments}`).join('') ?? '';
    return total + body.length + tools.length + 12;
  }, 0);
  return Math.max(1, Math.ceil(characters / 4)) + 64;
}

export async function streamOne(
  role: ApiRole,
  _prompt: string,
  messages: ApiChatMessage[],
  endpoint: ApiEndpoint,
  signal: AbortSignal | undefined,
  maxTokens: number | undefined,
  onChunk: (chunk: string, content: string) => void,
  webCmdContext?: WebCmdContext,
  onToolTrace?: (entry: ToolCallTraceEntry) => void,
  onTokenUsage?: (tokens: number) => void,
): Promise<FanoutResult> {
  if (!endpoint.enabled) {
    throw new Error(`Endpoint "${endpoint.name}" is disabled.`);
  }
  if (!endpoint.roles.includes(role)) {
    throw new Error(`Endpoint "${endpoint.name}" is not assigned to the "${role}" role.`);
  }

  const startedAt = performance.now();
  let content = '';
  let firstChunkAt: number | undefined;
  try {
    content = await streamChatWithMcpTools(role, messages, {
      endpointId: endpoint.id,
      signal,
      maxTokens,
      tokenBudget: maxTokens,
      initialInputTokensAlreadyCounted: true,
      webCmdContext,
      onToolTrace,
      onTokenUsage,
      onText: (nextContent) => {
        if (firstChunkAt === undefined && nextContent) firstChunkAt = performance.now();
        content = nextContent;
        onChunk(nextContent, nextContent);
      },
    });
    const elapsed = Math.max(performance.now() - startedAt, 0.001);
    return {
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      model: endpoint.model,
      role,
      status: 'complete',
      content,
      latencyMs: Math.round(firstChunkAt === undefined ? elapsed : firstChunkAt - startedAt),
      tokenCount: estimateTokens(content),
      tokensPerSecond: Math.round((estimateTokens(content) / (elapsed / 1000)) * 10) / 10,
      startedAt: Date.now(),
      completedAt: Date.now(),
    };
  } catch (error) {
    const aborted = signal?.aborted || (error instanceof DOMException && error.name === 'AbortError');
    return {
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      model: endpoint.model,
      role,
      status: aborted ? 'aborted' : 'error',
      content,
      error: aborted ? 'The request was cancelled.' : error instanceof Error ? error.message : 'The model request failed.',
      latencyMs: Math.round(performance.now() - startedAt),
      tokenCount: estimateTokens(content),
      tokensPerSecond: null,
      startedAt: Date.now(),
      completedAt: Date.now(),
    };
  }
}

export async function fanOut(
  prompt: string,
  files: SwarmFileContext[],
  endpointIds: string[],
  role: ApiRole = 'worker',
  options: OrchestrationOptions = {},
  onUpdate?: (result: FanoutResult) => void,
): Promise<FanoutResult[]> {
  if (!prompt.trim()) throw new Error('Enter a task before starting the swarm.');
  if (endpointIds.length === 0) throw new Error('Select at least one enabled endpoint.');

  const contextPrompt = buildContextPrompt(prompt, files);
  const endpoints = apiPool.getEndpoints();
  const selected = endpointIds.map((id) => endpoints.find((endpoint) => endpoint.id === id))
    .filter((endpoint): endpoint is ApiEndpoint => endpoint !== undefined);

  if (selected.length !== endpointIds.length) {
    throw new Error('One or more selected endpoints are no longer configured.');
  }

  const disabled = selected.filter((endpoint) => !endpoint.enabled);
  if (disabled.length > 0) {
    throw new Error(`Disabled endpoints selected: ${disabled.map((endpoint) => endpoint.name).join(', ')}.`);
  }
  const wrongRole = selected.filter((endpoint) => !endpoint.roles.includes(role));
  if (wrongRole.length > 0) {
    throw new Error(`Endpoints not assigned to "${role}": ${wrongRole.map((endpoint) => endpoint.name).join(', ')}.`);
  }

  const messages: ApiChatMessage[] = [
    { role: 'system', content: 'You are a development assistant. Analyze the task precisely, state assumptions and uncertainties, and provide actionable implementation guidance.' },
    { role: 'user', content: contextPrompt },
  ];

  const inputTokenCount = estimateMessageTokens(messages) * selected.length;
  const remainingBudget = options.tokenBudget === undefined ? undefined : options.tokenBudget - inputTokenCount;
  if (remainingBudget !== undefined && remainingBudget < selected.length) {
    throw new Error('The task token budget is too small for the selected endpoints and prompt context.');
  }
  const perEndpointBudget = remainingBudget === undefined
    ? options.maxTokens
    : Math.max(1, Math.floor(remainingBudget / selected.length));
  const outputsByEndpoint = new Map<string, number>();
  options.onTokenUsage?.(inputTokenCount);

  return Promise.all(selected.map(async (endpoint) => {
    const initial: FanoutResult = {
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      model: endpoint.model,
      role,
      status: 'streaming',
      content: '',
      latencyMs: 0,
      tokenCount: 0,
      tokensPerSecond: null,
      startedAt: Date.now(),
    };
    onUpdate?.(initial);
    const result = await streamOne(
      role,
      prompt,
      messages,
      endpoint,
      options.signal,
      perEndpointBudget === undefined
        ? options.maxTokens
        : Math.min(perEndpointBudget, endpoint.maxTokens ?? perEndpointBudget),
      (_chunk, content) => {
        onUpdate?.({ ...initial, status: 'streaming', content, latencyMs: 0, tokenCount: estimateTokens(content) });
      },
      { ...options.webCmdContext, files },
      options.onToolTrace,
      (tokens) => {
        outputsByEndpoint.set(endpoint.id, tokens);
        options.onTokenUsage?.(inputTokenCount + [...outputsByEndpoint.values()].reduce((sum, count) => sum + count, 0));
      },
    );
    onUpdate?.(result);
    return result;
  }));
}

export async function runPipeline(
  prompt: string,
  files: SwarmFileContext[],
  endpointIds: string[],
  options: OrchestrationOptions = {},
  onUpdate?: (stage: PipelineStage) => void,
): Promise<PipelineResult> {
  if (!prompt.trim()) throw new Error('Enter a task before running the pipeline.');
  const endpoints = apiPool.getEndpoints();
  const contextPrompt = buildContextPrompt(prompt, files);
  const stageSpecs: PipelineStagePlan[] = options.stageSpecs?.length
    ? options.stageSpecs
    : [
        {
          id: 'architect',
          name: 'Architect',
          role: 'architect',
          systemPrompt: 'You are a software architect. Be specific and explicit about uncertainty.',
          instruction: 'Design a clear implementation plan with assumptions, interfaces, edge cases, and validation steps.',
        },
        {
          id: 'coder',
          name: 'Coder',
          role: 'worker',
          systemPrompt: 'You are a software development specialist. Be precise and do not claim to execute tools.',
          instruction: 'Implement the architected solution in precise code-oriented guidance.',
        },
        {
          id: 'reviewer',
          name: 'Reviewer / Critic',
          role: 'fast_utility',
          systemPrompt: 'You are a senior reviewer. Give advisory findings only and do not imply that code changes have been applied.',
          instruction: 'Review the implementation guidance critically for bugs, security risks, missing edge cases, and maintainability.',
        },
      ];
  const stages: PipelineStage[] = [];
  let accumulated = '';
  let consumedTokens = 0;

  for (const spec of stageSpecs) {
    const endpoint = endpoints.find((item) =>
      item.id === spec.endpointId && item.enabled && item.roles.includes(spec.role),
    ) ?? endpoints.find((item) =>
      endpointIds.includes(item.id) && item.enabled && item.roles.includes(spec.role),
    );
    if (!endpoint) {
      const stage: PipelineStage = {
        name: spec.name,
        role: spec.role,
        status: 'error',
        content: '',
        error: `No selected enabled endpoint supports the "${spec.role}" role.`,
        latencyMs: 0,
        tokenCount: 0,
        startedAt: Date.now(),
        completedAt: Date.now(),
      };
      stages.push(stage);
      onUpdate?.(stage);
      continue;
    }

    const stagePrompt = [
      spec.instruction,
      accumulated ? `Previous stage outputs:\n${accumulated}` : '',
      `Original task:\n${contextPrompt}`,
    ].filter(Boolean).join('\n\n');
    const messages: ApiChatMessage[] = [
      { role: 'system', content: spec.systemPrompt },
      { role: 'user', content: stagePrompt },
    ];
    const inputTokens = estimateMessageTokens(messages);
    const remaining = options.tokenBudget === undefined ? undefined : options.tokenBudget - consumedTokens - inputTokens;
    if (remaining !== undefined && remaining < 1) {
      const exhausted: PipelineStage = {
        name: spec.name,
        role: spec.role,
        status: 'error',
        content: '',
        error: 'Max token budget reached before this stage could start.',
        endpointId: endpoint.id,
        endpointName: endpoint.name,
        model: endpoint.model,
        latencyMs: 0,
        tokenCount: 0,
        startedAt: Date.now(),
        completedAt: Date.now(),
      };
      stages.push(exhausted);
      onUpdate?.(exhausted);
      break;
    }
    const configuredMaxTokens = options.maxTokens ?? endpoint.maxTokens;
    const maxTokens = remaining === undefined
      ? configuredMaxTokens
      : Math.max(1, Math.min(remaining, configuredMaxTokens ?? remaining));
    options.onTokenUsage?.(consumedTokens + inputTokens);
    const stage: PipelineStage = {
      name: spec.name,
      role: spec.role,
      status: 'streaming',
      content: '',
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      model: endpoint.model,
      latencyMs: 0,
      tokenCount: 0,
      startedAt: Date.now(),
    };
    onUpdate?.(stage);

    let stageTokenUsage = 0;
    const result = await streamOne(spec.role, prompt, messages, endpoint, options.signal, maxTokens,
      (_chunk, nextContent) => {
        const streamed: PipelineStage = { ...stage, content: nextContent, tokenCount: estimateTokens(nextContent) };
        onUpdate?.(streamed);
      }, { ...options.webCmdContext, files }, options.onToolTrace,
      (tokens) => {
        stageTokenUsage = tokens;
        options.onTokenUsage?.(consumedTokens + inputTokens + tokens);
      });
    const finished: PipelineStage = {
      ...stage,
      status: result.status === 'complete' ? 'complete' : result.status,
      content: result.content,
      error: result.error,
      latencyMs: result.latencyMs,
      tokenCount: result.tokenCount,
      completedAt: result.completedAt,
    };
    stages.push(finished);
    onUpdate?.(finished);
    consumedTokens += inputTokens + Math.max(stageTokenUsage, result.tokenCount);
    options.onTokenUsage?.(consumedTokens);
    accumulated = result.content;
    if (options.signal?.aborted || result.status === 'aborted') break;
    if (result.status === 'error') break;
  }
  return { stages };
}

export async function synthesizePipeline(
  stages: PipelineStage[],
  endpointIds: string[],
  prompt: string,
  options: OrchestrationOptions = {},
): Promise<string> {
  if (!prompt.trim()) throw new Error('Enter a task before synthesizing.');
  const endpoint = apiPool.getEndpoints().find((item) =>
    endpointIds.includes(item.id) && item.enabled && item.roles.includes('architect'),
  );
  if (!endpoint) throw new Error('No selected enabled endpoint supports the architect role for synthesis.');

  const stageSummary = stages.map((stage) => `## ${stage.name}\n${stage.content || stage.error || '(No output)'}`).join('\n\n');
  const messages: ApiChatMessage[] = [
    { role: 'system', content: 'Synthesize the swarm outputs into one concise, implementation-ready answer. Preserve uncertainties and unresolved review findings. Do not execute tools.' },
    { role: 'user', content: `Original task:\n${prompt}\n\nStage outputs:\n${stageSummary}` },
  ];
  const inputTokens = estimateMessageTokens(messages);
  const remaining = options.tokenBudget === undefined ? undefined : options.tokenBudget - inputTokens;
  if (remaining !== undefined && remaining < 1) {
    throw new Error('The remaining task token budget is too small for synthesis context.');
  }
  let output = '';
  return streamChatWithMcpTools('architect', messages, {
    endpointId: endpoint.id,
    signal: options.signal,
    maxTokens: remaining === undefined
      ? options.maxTokens ?? endpoint.maxTokens
      : Math.max(1, Math.min(remaining, options.maxTokens ?? endpoint.maxTokens ?? remaining)),
    tokenBudget: remaining,
    initialInputTokensAlreadyCounted: true,
    webCmdContext: options.webCmdContext,
    onToolTrace: options.onToolTrace,
    onText: (content) => {
      output = content;
      options.onTokenUsage?.(inputTokens + estimateTokens(output));
    },
  });
}

export class SwarmOrchestrator {
  fanOut(prompt: string, files: SwarmFileContext[], endpointIds: string[], role: ApiRole = 'worker', options: OrchestrationOptions = {}, onUpdate?: (result: FanoutResult) => void) {
    return fanOut(prompt, files, endpointIds, role, options, onUpdate);
  }

  runPipeline(prompt: string, files: SwarmFileContext[], endpointIds: string[], options: OrchestrationOptions = {}, onUpdate?: (stage: PipelineStage) => void) {
    return runPipeline(prompt, files, endpointIds, options, onUpdate);
  }

  synthesize(stages: PipelineStage[], endpointIds: string[], prompt: string, options: OrchestrationOptions = {}) {
    return synthesizePipeline(stages, endpointIds, prompt, options);
  }
}
