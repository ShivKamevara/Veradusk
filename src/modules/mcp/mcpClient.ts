import { cryptoVault } from '../../core/cryptoVault';
import { platformFetch } from '../../lib/platform';

export const MCP_SERVERS_STORAGE_KEY = 'mcp-servers';
export const MCP_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
export const MCP_REQUEST_TIMEOUT_MS = 15_000;

export type JsonObject = Record<string, unknown>;

export interface McpToolConfig {
  name: string;
  description?: string;
  inputSchema: JsonObject;
  enabled: boolean;
}

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  headers: Record<string, string>;
  bearerToken: string;
  requireApproval: boolean;
  enabled: boolean;
  tools: McpToolConfig[];
  createdAt: string;
  updatedAt: string;
}

export interface McpServerDraft {
  name: string;
  url: string;
  headers?: Record<string, string>;
  bearerToken?: string;
  requireApproval?: boolean;
  enabled?: boolean;
}

export interface OpenAiFunctionTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: JsonObject;
  };
}

export interface McpToolExecutionRequest {
  serverId: string;
  toolName: string;
  arguments: JsonObject;
  /** Must be true for an explicit approval made immediately before this call. */
  approvedByUser: true;
}

export interface McpToolResult {
  serverId: string;
  toolName: string;
  content: unknown;
  isError: boolean;
}

interface ActiveTransport {
  rpcUrl: string;
  sessionId?: string;
  initialized: boolean;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function validateUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Enter a valid absolute MCP server URL.');
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new Error('Use HTTPS for remote MCP servers. Plain HTTP is allowed only for localhost.');
  }
  if (url.username || url.password) {
    throw new Error('Credentials must not be embedded in the MCP server URL.');
  }
  return url;
}

function validateServerArray(value: unknown): McpServerConfig[] {
  if (!Array.isArray(value)) throw new Error('Stored MCP server data is invalid.');
  const result: McpServerConfig[] = [];
  for (const item of value) {
    if (!isJsonObject(item)) throw new Error('Stored MCP server entry is invalid.');
    const id = cleanText(item.id, 128);
    const name = cleanText(item.name, 200);
    const url = cleanText(item.url, 2048);
    if (!id || !name || !url) throw new Error('Stored MCP server entry is missing required fields.');
    validateUrl(url);
    if (!isJsonObject(item.headers)) throw new Error('Stored MCP headers are invalid.');
    const headers: Record<string, string> = {};
    for (const [key, headerValue] of Object.entries(item.headers)) {
      if (!/^[-!#$%&'*+.^_`|~0-9A-Za-z]+$/.test(key) || typeof headerValue !== 'string') {
        throw new Error('Stored MCP header is invalid.');
      }
      if (key.toLowerCase() === 'authorization') {
        throw new Error('Authorization must be stored in the bearer token field.');
      }
      headers[key.slice(0, 128)] = headerValue.slice(0, 4096);
    }
    if (!Array.isArray(item.tools)) throw new Error('Stored MCP tools are invalid.');
    const tools: McpToolConfig[] = [];
    for (const tool of item.tools) {
      if (!isJsonObject(tool) || typeof tool.name !== 'string') continue;
      if (!isJsonObject(tool.inputSchema)) continue;
      tools.push({
        name: tool.name.slice(0, 128),
        description: typeof tool.description === 'string' ? tool.description.slice(0, 4_096) : undefined,
        inputSchema: tool.inputSchema,
        enabled: tool.enabled === true,
      });
    }
    result.push({
      id,
      name,
      url,
      headers,
      bearerToken: typeof item.bearerToken === 'string' ? item.bearerToken.slice(0, 16_384) : '',
      requireApproval: item.requireApproval !== false,
      enabled: item.enabled !== false,
      tools,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
    });
  }
  return result;
}

function safeFunctionName(serverId: string, toolName: string): string {
  const raw = `${serverId}-${toolName}`.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '');
  return (raw || 'mcp-tool').slice(0, 64);
}

function abortError(): Error {
  return new Error('MCP request timed out.');
}

export class BrowserMcpClient {
  private servers: McpServerConfig[] = [];
  private transports = new Map<string, ActiveTransport>();
  private requestId = 0;

  async load(): Promise<McpServerConfig[]> {
    const stored = await cryptoVault.get<unknown>(MCP_SERVERS_STORAGE_KEY);
    this.servers = stored === undefined ? [] : validateServerArray(stored);
    return this.servers.map((server) => this.copyServer(server));
  }

  async saveServers(next: McpServerConfig[]): Promise<void> {
    const validated = validateServerArray(next);
    await cryptoVault.set(MCP_SERVERS_STORAGE_KEY, validated);
    this.servers = validated;
  }

  getServers(): McpServerConfig[] {
    return this.servers.map((server) => this.copyServer(server));
  }

  clearSession(): void {
    this.servers = [];
    this.transports.clear();
  }

  async addServer(draft: McpServerDraft): Promise<McpServerConfig> {
    const now = new Date().toISOString();
    const url = validateUrl(draft.url.trim()).toString().replace(/\/+$/, '');
    const name = draft.name.trim();
    if (!name) throw new Error('Enter a display name for the MCP server.');
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(draft.headers ?? {})) {
      if (!/^[-!#$%&'*+.^_`|~0-9A-Za-z]+$/.test(key) || key.toLowerCase() === 'authorization') {
        throw new Error('Use the Bearer token field for Authorization and valid header names for custom headers.');
      }
      headers[key.slice(0, 128)] = value.slice(0, 4096);
    }
    const server: McpServerConfig = {
      id: crypto.randomUUID(),
      name: name.slice(0, 200),
      url,
      headers,
      bearerToken: (draft.bearerToken ?? '').slice(0, 16_384),
      requireApproval: draft.requireApproval !== false,
      enabled: draft.enabled !== false,
      tools: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.saveServers([...this.servers, server]);
    return this.copyServer(server);
  }

  async editServer(id: string, draft: McpServerDraft): Promise<McpServerConfig> {
    const current = this.servers.find((server) => server.id === id);
    if (!current) throw new Error('MCP server not found.');
    const url = validateUrl(draft.url.trim()).toString().replace(/\/+$/, '');
    const name = draft.name.trim();
    if (!name) throw new Error('Enter a display name for the MCP server.');
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(draft.headers ?? {})) {
      if (!/^[-!#$%&'*+.^_`|~0-9A-Za-z]+$/.test(key) || key.toLowerCase() === 'authorization') {
        throw new Error('Use the Bearer token field for Authorization and valid header names for custom headers.');
      }
      headers[key.slice(0, 128)] = value.slice(0, 4096);
    }
    const now = new Date().toISOString();
    const next: McpServerConfig = {
      ...current,
      name: name.slice(0, 200),
      url,
      headers,
      bearerToken: (draft.bearerToken ?? '').slice(0, 16_384),
      requireApproval: draft.requireApproval !== false,
      enabled: draft.enabled !== false,
      updatedAt: now,
    };
    await this.saveServers(this.servers.map((server) => server.id === id ? next : server));
    this.transports.delete(id);
    return this.copyServer(next);
  }

  async removeServer(id: string): Promise<void> {
    this.transports.delete(id);
    await this.saveServers(this.servers.filter((server) => server.id !== id));
  }

  async setToolEnabled(serverId: string, toolName: string, enabled: boolean): Promise<void> {
    const server = this.servers.find((item) => item.id === serverId);
    if (!server) throw new Error('MCP server not found.');
    const tool = server.tools.find((item) => item.name === toolName);
    if (!tool) throw new Error('MCP tool not found.');
    tool.enabled = enabled;
    server.updatedAt = new Date().toISOString();
    await this.saveServers([...this.servers]);
  }

  async setApprovalRequired(serverId: string, required: boolean): Promise<void> {
    const server = this.servers.find((item) => item.id === serverId);
    if (!server) throw new Error('MCP server not found.');
    server.requireApproval = required;
    server.updatedAt = new Date().toISOString();
    await this.saveServers([...this.servers]);
  }

  async discoverTools(serverId: string): Promise<McpToolConfig[]> {
    const server = this.servers.find((item) => item.id === serverId);
    if (!server) throw new Error('MCP server not found.');
    if (!server.enabled) throw new Error('Enable this MCP server before discovery.');

    const response = await this.rpc(server, 'tools/list', { cursor: undefined });
    if (!isJsonObject(response)) throw new Error('MCP tools/list returned an invalid result.');
    if (!Array.isArray(response.tools)) throw new Error('MCP tools/list omitted a valid tools array.');
    if (response.tools.length > 1_000) throw new Error('MCP server returned too many tools.');

    const existing = new Map(server.tools.map((tool) => [tool.name, tool.enabled]));
    const tools: McpToolConfig[] = [];
    for (const item of response.tools) {
      if (!isJsonObject(item) || typeof item.name !== 'string') continue;
      const name = item.name.trim().slice(0, 128);
      if (!name) continue;
      if (!isJsonObject(item.inputSchema)) throw new Error(`Tool "${name}" has an invalid inputSchema.`);
      if (JSON.stringify(item.inputSchema).length > 64 * 1024) {
        throw new Error(`Tool "${name}" has an excessively large inputSchema.`);
      }
      tools.push({
        name,
        description: typeof item.description === 'string' ? item.description.slice(0, 4_096) : undefined,
        inputSchema: item.inputSchema,
        enabled: existing.get(name) ?? false,
      });
    }
    server.tools = tools;
    server.updatedAt = new Date().toISOString();
    await this.saveServers([...this.servers]);
    return tools.map((tool) => ({ ...tool, inputSchema: { ...tool.inputSchema } }));
  }

  getOpenAiFunctionTools(): OpenAiFunctionTool[] {
    const tools: OpenAiFunctionTool[] = [];
    for (const server of this.servers) {
      if (!server.enabled) continue;
      for (const tool of server.tools) {
        if (!tool.enabled) continue;
        tools.push({
          type: 'function',
          function: {
            name: safeFunctionName(server.id, tool.name),
            description: tool.description?.slice(0, 4_096) ?? `Run ${tool.name} on MCP server ${server.name}` ,
            parameters: tool.inputSchema,
          },
        });
      }
    }
    return tools;
  }

  resolveFunctionTool(functionName: string): { serverId: string; toolName: string } | undefined {
    for (const server of this.servers) {
      for (const tool of server.tools) {
        if (safeFunctionName(server.id, tool.name) === functionName) {
          return { serverId: server.id, toolName: tool.name };
        }
      }
    }
    return undefined;
  }

  async executeApprovedTool(request: McpToolExecutionRequest): Promise<McpToolResult> {
    if (request.approvedByUser !== true) {
      throw new Error('Tool execution is blocked: explicit user approval is required.');
    }
    const server = this.servers.find((item) => item.id === request.serverId);
    if (!server) throw new Error('MCP server not found.');
    if (!server.enabled) throw new Error('MCP server is disabled.');
    const tool = server.tools.find((item) => item.name === request.toolName);
    if (!tool) throw new Error('MCP tool not found.');
    if (!tool.enabled) throw new Error('MCP tool is disabled.');
    if (!isJsonObject(request.arguments)) throw new Error('Tool arguments must be a JSON object.');
    if (JSON.stringify(request.arguments).length > MCP_MAX_PAYLOAD_BYTES) {
      throw new Error('Tool arguments exceed the 2 MB payload limit.');
    }
    const result = await this.rpc(server, 'tools/call', {
      name: tool.name,
      arguments: request.arguments,
    });
    if (!isJsonObject(result)) throw new Error('MCP tools/call returned an invalid result.');
    if ('content' in result && JSON.stringify(result.content).length > MCP_MAX_PAYLOAD_BYTES) {
      throw new Error('MCP tool result exceeds the 2 MB payload limit.');
    }
    return {
      serverId: server.id,
      toolName: tool.name,
      content: result.structuredContent ?? result.content,
      isError: result.isError === true,
    };
  }

  private copyServer(server: McpServerConfig): McpServerConfig {
    return {
      ...server,
      headers: { ...server.headers },
      tools: server.tools.map((tool) => ({ ...tool, inputSchema: structuredClone(tool.inputSchema) })),
    };
  }

  private async rpc(server: McpServerConfig, method: string, params: JsonObject): Promise<unknown> {
    let transport = this.transports.get(server.id);
    if (!transport) {
      transport = { rpcUrl: server.url, initialized: false };
      this.transports.set(server.id, transport);
    }
    if (!transport.initialized) {
      let initializeResult: unknown;
      try {
        initializeResult = await this.postJsonRpc(server, transport, 'initialize', {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'Veradusk', version: '1.0' },
        });
      } catch (error) {
        if (error instanceof Error && /MCP HTTP (405|404)/.test(error.message)) {
          await this.openLegacySseTransport(server, transport);
          initializeResult = await this.postJsonRpc(server, transport, 'initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'Veradusk', version: '1.0' },
          });
        } else {
          throw error;
        }
      }
      if (!isJsonObject(initializeResult)) throw new Error('MCP initialize returned an invalid result.');
      await this.postJsonRpc(server, transport, 'notifications/initialized', {});
      transport.initialized = true;
    }
    return this.postJsonRpc(server, transport, method, params);
  }

  private async postJsonRpc(
    server: McpServerConfig,
    transport: ActiveTransport,
    method: string,
    params: JsonObject,
  ): Promise<unknown> {
    const id = ++this.requestId;
    const headers: Record<string, string> = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
    for (const [key, value] of Object.entries(server.headers)) headers[key] = value;
    if (server.bearerToken) headers.Authorization = `Bearer ${server.bearerToken}`;
    if (transport.sessionId) headers['MCP-Session-Id'] = transport.sessionId;
    headers['MCP-Protocol-Version'] = '2025-03-26';

    const body: JsonObject = method.startsWith('notifications/')
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id, method, params };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), MCP_REQUEST_TIMEOUT_MS);
    try {
      const response = await platformFetch(transport.rpcUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        credentials: 'omit',
      });
      if (response.status === 204) return undefined;
      if (!response.ok) {
        throw new Error(`MCP HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}.`);
      }
      const sessionId = response.headers.get('MCP-Session-Id');
      if (sessionId) transport.sessionId = sessionId.slice(0, 256);

      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('text/event-stream')) {
        return await this.readJsonRpcEvent(response, id, method.startsWith('notifications/'));
      }
      const text = await this.readTextBounded(response);
      if (!text.trim()) return undefined;
      let decoded: unknown;
      try {
        decoded = JSON.parse(text);
      } catch {
        throw new Error('MCP server returned malformed JSON.');
      }
      return this.validateJsonRpcResponse(decoded, id);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw abortError();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async readTextBounded(response: Response): Promise<string> {
    const text = await response.text();
    if (text.length > MCP_MAX_PAYLOAD_BYTES) throw new Error('MCP response exceeds the 2 MB payload limit.');
    return text;
  }

  private async openLegacySseTransport(server: McpServerConfig, transport: ActiveTransport): Promise<void> {
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    for (const [key, value] of Object.entries(server.headers)) headers[key] = value;
    if (server.bearerToken) headers.Authorization = `Bearer ${server.bearerToken}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), MCP_REQUEST_TIMEOUT_MS);
    try {
      const response = await platformFetch(server.url, {
        method: 'GET',
        headers,
        signal: controller.signal,
        credentials: 'omit',
      });
      if (!response.ok) throw new Error(`MCP SSE HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}.`);
      if (!response.body) throw new Error('MCP SSE response has no readable body.');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let data = '';
      let bytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MCP_MAX_PAYLOAD_BYTES) throw new Error('MCP SSE response exceeds the 2 MB payload limit.');
          data += decoder.decode(value, { stream: true });
          const blocks = data.split(/\r?\n\r?\n/);
          data = blocks.pop() ?? '';
          for (const block of blocks) {
            const eventData = block.split(/\r?\n/)
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trimStart())
              .join('\n');
            if (!eventData) continue;
            let endpointUrl: URL;
            try {
              endpointUrl = new URL(eventData, server.url);
            } catch {
              throw new Error('MCP SSE returned an invalid endpoint URL.');
            }
            validateUrl(endpointUrl.toString());
            transport.rpcUrl = endpointUrl.toString();
            return;
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw abortError();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    throw new Error('MCP SSE response did not provide an endpoint event.');
  }

  private async readJsonRpcEvent(response: Response, id: number, notification: boolean): Promise<unknown> {
    if (!response.body) throw new Error('MCP SSE response has no readable body.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let data = '';
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MCP_MAX_PAYLOAD_BYTES) throw new Error('MCP SSE response exceeds the 2 MB payload limit.');
        data += decoder.decode(value, { stream: true });
        const eventBlocks = data.split(/\r?\n\r?\n/);
        data = eventBlocks.pop() ?? '';
        for (const block of eventBlocks) {
          const eventData = block.split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (!eventData) continue;
          let decoded: unknown;
          try {
            decoded = JSON.parse(eventData);
          } catch {
            throw new Error('MCP SSE contained malformed JSON.');
          }
          if (notification && isJsonObject(decoded)) return undefined;
          if (isJsonObject(decoded) && decoded.id === id) {
            return this.validateJsonRpcResponse(decoded, id);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    throw new Error('MCP SSE response ended before a matching JSON-RPC result.');
  }

  private validateJsonRpcResponse(value: unknown, id: number): unknown {
    if (!isJsonObject(value) || value.jsonrpc !== '2.0') {
      throw new Error('MCP server returned an invalid JSON-RPC 2.0 response.');
    }
    if (value.id !== id) throw new Error('MCP server returned a mismatched JSON-RPC request ID.');
    if (isJsonObject(value.error)) {
      const code = typeof value.error.code === 'number' ? value.error.code : -32603;
      const message = cleanText(value.error.message, 512) ?? 'MCP JSON-RPC error';
      throw new Error(`MCP error ${code}: ${message}`);
    }
    if (!('result' in value)) throw new Error('MCP JSON-RPC response omitted result and error.');
    return value.result;
  }
}

export const mcpClient = new BrowserMcpClient();
