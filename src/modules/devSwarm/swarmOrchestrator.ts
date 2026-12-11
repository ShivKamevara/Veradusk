import { apiPool, type ApiChatMessage } from '../../core/apiPool';
import type { WebCmdContext } from '../../core/webCmd';
import type { ApiEndpoint, ApiRole } from '../../types';
import { streamChatWithMcpTools } from '../mcp';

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
  name: 'Architect' | 'Coder' | 'Reviewer / Critic';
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
  signal?: AbortSignal;
  webCmdContext?: WebCmdContext;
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

export async function streamOne(
  role: ApiRole,
  _prompt: string,
  messages: ApiChatMessage[],
  endpoint: ApiEndpoint,
  signal: AbortSignal | undefined,
  maxTokens: number | undefined,
  onChunk: (chunk: string, content: string) => void,
  webCmdContext?: WebCmdContext,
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
      webCmdContext,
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
      options.maxTokens,
      (_chunk, content) => onUpdate?.({ ...initial, status: 'streaming', content, latencyMs: 0, tokenCount: estimateTokens(content) }),
      { ...options.webCmdContext, files },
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
  const stageSpecs: Array<{ name: PipelineStage['name']; role: ApiRole }> = [
    { name: 'Architect', role: 'architect' },
    { name: 'Coder', role: 'worker' },
    { name: 'Reviewer / Critic', role: 'fast_utility' },
  ];
  const stages: PipelineStage[] = [];
  let accumulated = '';

  for (const spec of stageSpecs) {
    const endpoint = endpoints.find((item) =>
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

    const stagePrompt = spec.name === 'Architect'
      ? `Design a clear implementation plan. Include assumptions, architecture, interfaces, edge cases, and validation steps.\n\n${contextPrompt}`
      : spec.name === 'Coder'
        ? `Implement the following architected solution in precise code-oriented guidance. Do not claim to execute tools.\n\nArchitecture/plan:\n${accumulated}\n\nOriginal task:\n${contextPrompt}`
        : `Review the implementation guidance critically for bugs, security risks, missing edge cases, and maintainability. Present findings as advisory analysis, not as autonomous actions.\n\nImplementation guidance:\n${accumulated}\n\nOriginal task:\n${contextPrompt}`;
    const messages: ApiChatMessage[] = [
      { role: 'system', content: spec.name === 'Reviewer / Critic'
        ? 'You are a senior reviewer. Give advisory findings only. Do not execute tools or imply that code changes have been applied.'
        : 'You are a software development specialist. Be specific, correct, and explicit about uncertainty.' },
      { role: 'user', content: stagePrompt },
    ];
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

    const result = await streamOne(spec.role, prompt, messages, endpoint, options.signal, options.maxTokens,
      (_chunk, nextContent) => {
        const streamed: PipelineStage = { ...stage, content: nextContent, tokenCount: estimateTokens(nextContent) };
        onUpdate?.(streamed);
      }, { ...options.webCmdContext, files });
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
  return streamChatWithMcpTools('architect', messages, {
    endpointId: endpoint.id,
    signal: options.signal,
    maxTokens: options.maxTokens,
    webCmdContext: options.webCmdContext,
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
