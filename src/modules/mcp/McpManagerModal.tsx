import { useEffect, useState } from 'react';
import { Plus, RefreshCw, Trash2, X } from 'lucide-react';
import {
  BrowserMcpClient,
  mcpClient,
  type McpServerConfig,
  type McpToolConfig,
} from './mcpClient';

interface McpManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  client?: BrowserMcpClient;
}

interface DraftState {
  name: string;
  url: string;
  headersText: string;
  bearerToken: string;
  requireApproval: boolean;
  enabled: boolean;
}

const emptyDraft = (): DraftState => ({
  name: '',
  url: '',
  headersText: '',
  bearerToken: '',
  requireApproval: true,
  enabled: true,
});

function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(':');
    if (separator < 1) throw new Error('Headers must use one "Name: value" pair per line.');
    const name = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    headers[name] = value;
  }
  return headers;
}

export function McpManagerModal({ isOpen, onClose, client = mcpClient }: McpManagerModalProps) {
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [draft, setDraft] = useState<DraftState>(emptyDraft);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [context7ApiKey, setContext7ApiKey] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setNotice('');
    setError('');
    void client.load()
      .then(setServers)
      .catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Unable to load MCP servers.'));
  }, [client, isOpen]);

  if (!isOpen) return null;

  function refresh() {
    setServers(client.getServers());
  }

  async function discoverAndEnableContext7Tools(serverId: string): Promise<number> {
    const tools = await client.discoverTools(serverId);
    for (const tool of tools) {
      if (!tool.enabled) await client.setToolEnabled(serverId, tool.name, true);
    }
    return tools.length;
  }

  async function addContext7Preset() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const currentServers = await client.load();
      setServers(currentServers);
      const existing = currentServers.find((server) => server.url.replace(/\/+$/, '') === 'https://mcp.context7.com/mcp');
      if (existing) {
        const toolCount = await discoverAndEnableContext7Tools(existing.id);
        refresh();
        setNotice(`Context7 is configured; ${toolCount} tools are ready. Each invocation still requires your approval.`);
        return;
      }
      const server = await client.addServer({
        name: 'Context7 Live Docs',
        url: 'https://mcp.context7.com/mcp',
        headers: context7ApiKey.trim() ? { CONTEXT7_API_KEY: context7ApiKey.trim() } : {},
        requireApproval: true,
        enabled: true,
      });
      setContext7ApiKey('');
      let toolCount = 0;
      try {
        toolCount = await discoverAndEnableContext7Tools(server.id);
      } catch (discoveryError) {
        refresh();
        throw new Error(`Context7 was added, but tool discovery failed: ${discoveryError instanceof Error ? discoveryError.message : 'request failed'}`);
      }
      refresh();
      setNotice(`Context7 Live Docs added over Streamable HTTP; ${toolCount} tools are ready. Each invocation still requires your approval.`);
    } catch (presetError) {
      setError(presetError instanceof Error ? presetError.message : 'Unable to add the Context7 preset.');
    } finally {
      setBusy(false);
    }
  }

  function editServer(server: McpServerConfig) {
    setEditingId(server.id);
    setDraft({
      name: server.name,
      url: server.url,
      headersText: Object.entries(server.headers).map(([name, value]) => `${name}: ${value}`).join('\n'),
      bearerToken: server.bearerToken,
      requireApproval: server.requireApproval,
      enabled: server.enabled,
    });
    setNotice('');
    setError('');
  }

  async function saveDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const headers = parseHeaders(draft.headersText);
      const values = {
        name: draft.name,
        url: draft.url,
        headers,
        bearerToken: draft.bearerToken,
        requireApproval: draft.requireApproval,
        enabled: draft.enabled,
      };
      if (editingId) await client.editServer(editingId, values);
      else await client.addServer(values);
      setDraft(emptyDraft());
      setEditingId(null);
      refresh();
      setNotice('MCP server configuration saved in the encrypted local vault.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save MCP server.');
    } finally {
      setBusy(false);
    }
  }

  async function removeServer(id: string) {
    setBusy(true);
    setError('');
    try {
      await client.removeServer(id);
      if (editingId === id) {
        setEditingId(null);
        setDraft(emptyDraft());
      }
      refresh();
      setNotice('MCP server removed.');
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : 'Unable to remove MCP server.');
    } finally {
      setBusy(false);
    }
  }

  async function discover(serverId: string) {
    setBusy(true);
    setError('');
    setNotice('Discovering tools…');
    try {
      const tools = await client.discoverTools(serverId);
      refresh();
      setNotice(`Discovered ${tools.length} MCP tool${tools.length === 1 ? '' : 's'}.`);
    } catch (discoverError) {
      setNotice('');
      setError(discoverError instanceof Error ? discoverError.message : 'Tool discovery failed.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleTool(serverId: string, tool: McpToolConfig) {
    setError('');
    try {
      await client.setToolEnabled(serverId, tool.name, !tool.enabled);
      refresh();
    } catch (toggleError) {
      setError(toggleError instanceof Error ? toggleError.message : 'Unable to update tool.');
    }
  }

  async function toggleApproval(serverId: string, value: boolean) {
    setError('');
    try {
      await client.setApprovalRequired(serverId, value);
      refresh();
    } catch (approvalError) {
      setError(approvalError instanceof Error ? approvalError.message : 'Unable to update approval setting.');
    }
  }

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-black/75 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="mcp-manager-title">
      <section className="mx-auto my-6 w-full max-w-6xl rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60">
        <header className="flex items-start justify-between border-b border-line p-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Encrypted MCP connections</p>
            <h2 id="mcp-manager-title" className="mt-1 text-xl font-semibold text-white">MCP tool manager</h2>
            <p className="mt-1 text-sm text-slate-400">Credentials stay in the encrypted vault. Every tool invocation requires explicit approval.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close MCP manager">
            <X size={20} />
          </button>
        </header>

        <section className="border-b border-line bg-accent/[0.03] px-6 py-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-[14rem] flex-1">
              <h3 className="text-sm font-semibold text-white">Built-in MCP Presets</h3>
              <p className="mt-1 text-xs leading-5 text-slate-400">Add current library documentation tools. Context7 uses Streamable HTTP; server access and tool calls remain subject to your approval settings.</p>
            </div>
            <label className="min-w-[12rem] flex-1 text-[11px] text-slate-400 sm:max-w-xs">Context7 API key <span className="text-slate-600">(optional)</span>
              <input type="password" autoComplete="off" value={context7ApiKey} onChange={(event) => setContext7ApiKey(event.target.value)} disabled={busy} placeholder="Stored encrypted with MCP settings" className="mt-1 w-full rounded-lg border border-line bg-ink px-3 py-2 text-xs text-white disabled:opacity-50" />
            </label>
            <button type="button" onClick={() => void addContext7Preset()} disabled={busy} className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-xs font-medium text-violet-200 hover:bg-accent/15 disabled:opacity-40">
              <Plus size={14} />Add Context7 Live Docs (mcp.context7.com)
            </button>
          </div>
        </section>

        <div className="grid gap-6 p-6 lg:grid-cols-[0.8fr_1.2fr]">
          <form onSubmit={(event) => void saveDraft(event)} className="space-y-3 rounded-xl border border-line bg-ink/60 p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">{editingId ? 'Edit server' : 'Add server'}</h3>
              {editingId && (
                <button type="button" onClick={() => { setEditingId(null); setDraft(emptyDraft()); }} className="text-xs text-slate-400 hover:text-white">
                  Cancel edit
                </button>
              )}
            </div>
            <label className="block text-xs text-slate-400">Display name
              <input value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" />
            </label>
            <label className="block text-xs text-slate-400">Streamable HTTP or SSE URL
              <input value={draft.url} onChange={(event) => setDraft((current) => ({ ...current, url: event.target.value }))} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" />
            </label>
            <label className="block text-xs text-slate-400">Custom headers
              <textarea value={draft.headersText} onChange={(event) => setDraft((current) => ({ ...current, headersText: event.target.value }))} rows={4} className="mt-1 w-full resize-y rounded-lg border border-line bg-panel px-3 py-2 font-mono text-xs text-white" />
            </label>
            <label className="block text-xs text-slate-400">Bearer token
              <input type="password" autoComplete="off" value={draft.bearerToken} onChange={(event) => setDraft((current) => ({ ...current, bearerToken: event.target.value }))} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" />
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input type="checkbox" checked={draft.requireApproval} onChange={(event) => setDraft((current) => ({ ...current, requireApproval: event.target.checked }))} />
              Human-in-the-loop approval before each invocation
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft((current) => ({ ...current, enabled: event.target.checked }))} />
              Server enabled
            </label>
            <button type="submit" disabled={busy} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">
              <Plus size={16} />{editingId ? 'Save server' : 'Add server'}
            </button>
          </form>

          <div className="space-y-4">
            {servers.length === 0 && (
              <div className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-slate-500">No MCP servers configured.</div>
            )}
            {servers.map((server) => (
              <article key={server.id} className="rounded-xl border border-line bg-ink/40 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${server.enabled ? 'bg-mint' : 'bg-slate-600'}`} />
                      <h3 className="truncate text-sm font-semibold text-white">{server.name}</h3>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-slate-500">{server.url}</p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button type="button" onClick={() => void discover(server.id)} disabled={busy || !server.enabled} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-accent disabled:opacity-40" title="Discover tools">
                      <RefreshCw size={15} />
                    </button>
                    <button type="button" onClick={() => editServer(server)} className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-white/5 hover:text-white">Edit</button>
                    <button type="button" onClick={() => void removeServer(server.id)} disabled={busy} className="rounded-lg p-2 text-slate-400 hover:bg-red-500/10 hover:text-red-300" title="Remove server">
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
                <label className="mt-3 flex items-center gap-2 text-xs text-slate-300">
                  <input type="checkbox" checked={server.requireApproval} onChange={(event) => void toggleApproval(server.id, event.target.checked)} />
                  Show arguments in each approval prompt (all tool calls still require approval)
                </label>
                <div className="mt-3 space-y-2">
                  {server.tools.length === 0 ? (
                    <p className="text-xs text-slate-500">No discovered tools. Choose Discover.</p>
                  ) : server.tools.map((tool) => (
                    <div key={tool.name} className="flex items-start gap-3 rounded-lg border border-line/70 px-3 py-2">
                      <input type="checkbox" checked={tool.enabled} onChange={() => void toggleTool(server.id, tool)} className="mt-1" />
                      <div className="min-w-0">
                        <p className="truncate font-mono text-xs text-slate-200">{tool.name}</p>
                        {tool.description && <p className="mt-1 line-clamp-2 text-xs text-slate-500">{tool.description}</p>}
                        <details className="mt-1">
                          <summary className="cursor-pointer text-[11px] text-slate-400">Input schema</summary>
                          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-black/30 p-2 font-mono text-[10px] text-slate-400">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                        </details>
                      </div>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>
        </div>
        {(notice || error) && (
          <footer className="border-t border-line px-6 py-3">
            {notice && <p className="text-sm text-mint">{notice}</p>}
            {error && <p className="text-sm text-red-300">{error}</p>}
          </footer>
        )}
      </section>
    </div>
  );
}
