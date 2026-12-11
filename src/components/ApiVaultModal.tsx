import { useState } from 'react';
import { Check, FlaskConical, Pencil, Plus, Save, Search, Trash2, X } from 'lucide-react';
import { apiPool, DEFAULT_MAX_TOKENS } from '../core/apiPool';
import type { ApiEndpoint, ApiRole } from '../types';

const roles: ApiRole[] = ['creative', 'fast_utility', 'architect', 'worker'];

const presets: Array<Pick<ApiEndpoint, 'name' | 'baseUrl' | 'model' | 'roles'>> = [
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', roles: ['creative', 'fast_utility'] },
  { name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', model: 'llama-3.3-70b', roles: ['creative', 'fast_utility'] },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', roles: ['creative', 'fast_utility', 'architect', 'worker'] },
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', roles: ['creative', 'architect', 'worker'] },
  { name: 'Tinfoil TEE', baseUrl: 'https://inference.tinfoil.sh/v1', model: 'llama3-3-70b', roles: ['creative', 'fast_utility'] },
  { name: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', roles: ['creative', 'fast_utility', 'architect', 'worker'] },
];

const quickPresets = [
  {
    name: 'OpenCode Zen (Free Cloud)',
    baseUrl: 'https://opencode.ai/zen/v1',
    model: '',
    roles: ['creative', 'fast_utility', 'architect', 'worker'] as ApiRole[],
    fetchModels: true,
  },
  {
    name: 'OpenRouter (Free Router)',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/free',
    roles: ['creative', 'fast_utility', 'architect', 'worker'] as ApiRole[],
    fetchModels: false,
  },
  {
    name: 'Groq (Free Fast Tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    roles: ['creative', 'fast_utility'] as ApiRole[],
    fetchModels: false,
  },
  {
    name: 'Local Ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: '',
    roles: ['creative', 'fast_utility', 'architect', 'worker'] as ApiRole[],
    fetchModels: false,
  },
] as const;

const emptyDraft = (): ApiEndpoint => ({
  id: '',
  name: '',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: '',
  maxTokens: DEFAULT_MAX_TOKENS,
  supportsVision: false,
  roles: ['creative'],
  enabled: true,
  createdAt: new Date().toISOString(),
});

interface ApiVaultModalProps {
  isOpen: boolean;
  endpoints: ApiEndpoint[];
  onClose: () => void;
  onSave: (endpoints: ApiEndpoint[]) => Promise<void>;
  onHealthChange: () => void;
}

export function ApiVaultModal({ isOpen, endpoints, onClose, onSave, onHealthChange }: ApiVaultModalProps) {
  const [draft, setDraft] = useState<ApiEndpoint>(emptyDraft);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelSearch, setModelSearch] = useState('');
  const [fetchingModels, setFetchingModels] = useState(false);

  if (!isOpen) return null;

  function setField<K extends keyof ApiEndpoint>(field: K, value: ApiEndpoint[K]) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function usePreset(preset: (typeof presets)[number]) {
    setDraft((current) => ({ ...current, ...preset }));
    setNotice(`${preset.name} preset loaded. Add your own API key to use it.`);
    setError('');
  }

  function useQuickPreset(name: string) {
    if (!name) return;
    const preset = quickPresets.find((item) => item.name === name);
    if (!preset) return;
    setDraft((current) => ({
      ...current,
      name: preset.name,
      baseUrl: preset.baseUrl,
      model: preset.model,
      roles: [...preset.roles],
    }));
    setAvailableModels([]);
    setModelSearch('');
    setNotice(`${preset.name} preset loaded.${preset.fetchModels ? ' Fetching available models…' : ''}`);
    setError('');
    if (preset.fetchModels) void fetchModelsFor(preset.baseUrl, draft.apiKey);
  }

  function toggleRole(role: ApiRole) {
    setDraft((current) => ({
      ...current,
      roles: current.roles.includes(role)
        ? current.roles.filter((item) => item !== role)
        : [...current.roles, role],
    }));
  }

  function editEndpoint(endpoint: ApiEndpoint) {
    setDraft({
      ...endpoint,
      maxTokens: endpoint.maxTokens ?? DEFAULT_MAX_TOKENS,
      supportsVision: endpoint.supportsVision ?? false,
      roles: [...endpoint.roles],
    });
    setEditingId(endpoint.id);
    setAvailableModels([]);
    setModelSearch('');
    setNotice('');
    setError('');
  }

  function removeEndpoint(id: string) {
    void saveEndpoints(endpoints.filter((endpoint) => endpoint.id !== id));
    if (editingId === id) {
      setDraft(emptyDraft());
      setEditingId(null);
    }
  }

  async function saveEndpoints(next: ApiEndpoint[]): Promise<boolean> {
    setIsSaving(true);
    setError('');
    try {
      await onSave(next);
      setNotice('Encrypted endpoint settings saved in your local vault.');
      return true;
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save endpoint settings.');
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  async function saveDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draft.name.trim();
    const baseUrl = draft.baseUrl.trim().replace(/\/+$/, '');
    const model = draft.model.trim();
    if (!name || !baseUrl || !model || draft.roles.length === 0) {
      setError('Enter a name, base URL, model, and at least one role.');
      return;
    }
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      setError('Enter a valid endpoint URL.');
      return;
    }
    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
      setError('Use HTTPS for remote endpoints. Plain HTTP is allowed only for a local loopback endpoint.');
      return;
    }
    const normalized = {
      ...draft,
      id: editingId ?? crypto.randomUUID(),
      name,
      baseUrl,
      model,
      maxTokens: Math.max(1, Math.min(128_000, Math.floor(draft.maxTokens ?? DEFAULT_MAX_TOKENS))),
      supportsVision: draft.supportsVision ?? false,
      apiKey: draft.apiKey.trim(),
      createdAt: editingId ? draft.createdAt : new Date().toISOString(),
    };
    const next = editingId
      ? endpoints.map((endpoint) => endpoint.id === editingId ? normalized : endpoint)
      : [...endpoints, normalized];
    if (!editingId && endpoints.length >= 20) {
      setError('The local API pool supports up to 20 endpoints.');
      return;
    }
    if (!await saveEndpoints(next)) return;
    setDraft(emptyDraft());
    setEditingId(null);
  }

  async function testEndpoint(endpoint: ApiEndpoint) {
    setNotice(`Testing ${endpoint.name}…`);
    setError('');
    try {
      const latency = await apiPool.ping(endpoint);
      setNotice(`${endpoint.name} responded in ${latency} ms.`);
      onHealthChange();
    } catch (testError) {
      setError(testError instanceof Error ? testError.message : 'Endpoint test failed.');
      setNotice('');
      onHealthChange();
    }
  }

  async function fetchModelsFor(baseUrl: string, apiKey: string) {
    setFetchingModels(true);
    setError('');
    setNotice('');
    try {
      const models = await apiPool.fetchModels({ baseUrl, apiKey });
      setAvailableModels(models);
      setModelSearch('');
      setNotice(`Loaded ${models.length} model IDs. Search and choose a model below.`);
    } catch (modelError) {
      setAvailableModels([]);
      setError(modelError instanceof Error ? modelError.message : 'Unable to load model IDs.');
    } finally {
      setFetchingModels(false);
    }
  }

  function fetchModels() {
    return fetchModelsFor(draft.baseUrl, draft.apiKey);
  }

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-black/75 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="api-vault-title">
      <section className="mx-auto my-6 w-full max-w-5xl rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60">
        <header className="flex items-start justify-between border-b border-line p-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Encrypted local storage</p>
            <h2 id="api-vault-title" className="mt-1 text-xl font-semibold text-white">API endpoint vault</h2>
            <p className="mt-1 text-sm text-slate-400">Credentials are encrypted in your browser and sent only to the provider you select.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close API vault">
            <X size={20} />
          </button>
        </header>
        <div className="grid gap-6 p-6 lg:grid-cols-[1fr_0.9fr]">
          <div className="space-y-5">
            <div>
              <h3 className="text-sm font-semibold text-slate-200">Provider presets</h3>
              <div className="mt-3 flex flex-wrap gap-2">
                {presets.map((preset) => (
                  <button key={preset.name} type="button" onClick={() => usePreset(preset)} className="rounded-lg border border-line px-3 py-2 text-xs text-slate-300 transition hover:border-accent/60 hover:text-white">
                    {preset.name}
                  </button>
                ))}
              </div>
            </div>
            <form onSubmit={(event) => void saveDraft(event)} className="space-y-3 rounded-xl border border-line bg-ink/60 p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">{editingId ? 'Edit endpoint' : 'Add endpoint'}</h3>
                {editingId && <button type="button" onClick={() => { setDraft(emptyDraft()); setEditingId(null); }} className="text-xs text-slate-400 hover:text-white">Cancel edit</button>}
              </div>
              {!editingId && <label className="block text-xs text-slate-400">Quick Preset
                <select value="" onChange={(event) => useQuickPreset(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white">
                  <option value="">Choose a provider preset…</option>
                  {quickPresets.map((preset) => <option key={preset.name} value={preset.name}>{preset.name}</option>)}
                </select>
              </label>}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs text-slate-400">Display name
                  <input value={draft.name} onChange={(event) => setField('name', event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" placeholder="My provider" />
                </label>
                <div>
                  <label htmlFor="endpoint-model" className="text-xs text-slate-400">Model ID</label>
                  <div className="mt-1 flex gap-1">
                    <input id="endpoint-model" value={draft.model} onChange={(event) => setField('model', event.target.value)} className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" placeholder="model-id" />
                    <button type="button" onClick={() => void fetchModels()} disabled={fetchingModels || !draft.baseUrl.trim()} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line px-2 text-xs text-slate-300 hover:border-accent/50 hover:text-white disabled:opacity-40">
                      <Search size={13} />{fetchingModels ? 'Loading' : 'Fetch Models'}
                    </button>
                  </div>
                </div>
              </div>
              {availableModels.length > 0 && (
                <div className="rounded-lg border border-line bg-panel p-2">
                  <input value={modelSearch} onChange={(event) => setModelSearch(event.target.value)} className="w-full rounded-md border border-line bg-ink px-2.5 py-2 text-xs text-white" placeholder="Search available model IDs…" aria-label="Search model IDs" />
                  <div className="scrollbar-thin mt-1 max-h-32 overflow-y-auto">
                    {availableModels.filter((model) => model.toLowerCase().includes(modelSearch.toLowerCase())).map((model) => (
                      <button key={model} type="button" onClick={() => { setField('model', model); setAvailableModels([]); }} className="block w-full truncate rounded px-2 py-1.5 text-left text-xs text-slate-300 hover:bg-accent/10 hover:text-white">{model}</button>
                    ))}
                    {availableModels.filter((model) => model.toLowerCase().includes(modelSearch.toLowerCase())).length === 0 && <p className="px-2 py-2 text-xs text-slate-500">No matching model IDs.</p>}
                  </div>
                </div>
              )}
              <label className="block text-xs text-slate-400">OpenAI-compatible base URL
                <input value={draft.baseUrl} onChange={(event) => setField('baseUrl', event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" placeholder="https://api.example.com/v1" />
              </label>
              <label className="block text-xs text-slate-400">API key <span className="text-slate-600">(leave blank for local providers)</span>
                <input type="password" autoComplete="new-password" value={draft.apiKey} onChange={(event) => setField('apiKey', event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" placeholder="Stored encrypted in this browser" />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs text-slate-400">Maximum output tokens
                  <input type="number" min={1} max={128000} value={draft.maxTokens ?? DEFAULT_MAX_TOKENS} onChange={(event) => setField('maxTokens', Math.max(1, Number(event.target.value) || DEFAULT_MAX_TOKENS))} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" />
                  <span className="mt-1 block text-[10px] text-slate-600">Default: {DEFAULT_MAX_TOKENS}; lower this for limited-credit providers.</span>
                </label>
                <label className="flex items-center gap-2 self-center text-xs text-slate-300">
                  <input type="checkbox" checked={draft.supportsVision ?? false} onChange={(event) => setField('supportsVision', event.target.checked)} className="accent-violet-400" />
                  This model supports image input (vision)
                </label>
              </div>
              <fieldset>
                <legend className="text-xs text-slate-400">Route this endpoint to</legend>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                  {roles.map((role) => (
                    <label key={role} className="flex items-center gap-2 text-xs text-slate-300">
                      <input type="checkbox" checked={draft.roles.includes(role)} onChange={() => toggleRole(role)} className="accent-violet-400" />
                      {role.replace('_', ' ')}
                    </label>
                  ))}
                </div>
              </fieldset>
              <button type="submit" disabled={isSaving || (!editingId && endpoints.length >= 20)} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-ink disabled:opacity-40">
                {editingId ? <Save size={16} /> : <Plus size={16} />}
                {editingId ? 'Save changes' : 'Add endpoint'}
              </button>
              {endpoints.length >= 20 && !editingId && <p className="text-xs text-amber-300">Pool limit reached (20 endpoints).</p>}
            </form>
          </div>
          <div>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Configured endpoints</h3>
              <span className="text-xs text-slate-500">{endpoints.length}/20</span>
            </div>
            <div className="scrollbar-thin max-h-[34rem] space-y-2 overflow-y-auto pr-1">
              {endpoints.length === 0 && <p className="rounded-xl border border-dashed border-line p-5 text-sm text-slate-500">No endpoints yet. Choose a preset or enter a compatible URL.</p>}
              {endpoints.map((endpoint) => {
                const metrics = apiPool.getMetrics(endpoint.id);
                return (
                  <article key={endpoint.id} className="rounded-xl border border-line bg-ink/50 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 rounded-full ${endpoint.enabled ? 'bg-mint' : 'bg-slate-600'}`} />
                        <h4 className="truncate text-sm font-medium text-white">{endpoint.name}</h4>
                        <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400">{endpoint.enabled ? 'enabled' : 'disabled'}</span>
                      </div>
                      <p className="mt-1 truncate text-xs text-slate-500">{endpoint.model} · {endpoint.baseUrl}</p>
                      <p className="mt-1 text-[10px] text-slate-500">{endpoint.roles.join(', ') || 'No roles'}</p>
                      {(metrics.latencyMs !== null || metrics.tokensPerSecond !== null) && <p className="mt-1 text-[10px] text-mint/80">{metrics.latencyMs !== null ? `${metrics.latencyMs} ms` : '—'}{metrics.tokensPerSecond !== null ? ` · ~${metrics.tokensPerSecond} tok/s` : ''}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button type="button" title="Test endpoint" onClick={() => void testEndpoint(endpoint)} className="rounded p-1.5 text-slate-400 hover:bg-white/5 hover:text-mint"><FlaskConical size={15} /></button>
                      <button type="button" title={endpoint.enabled ? 'Disable endpoint' : 'Enable endpoint'} onClick={() => void saveEndpoints(endpoints.map((item) => item.id === endpoint.id ? { ...item, enabled: !item.enabled } : item))} className="rounded p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"><Check size={15} /></button>
                      <button type="button" title="Edit endpoint" onClick={() => editEndpoint(endpoint)} className="rounded p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"><Pencil size={15} /></button>
                      <button type="button" title="Remove endpoint" onClick={() => removeEndpoint(endpoint.id)} className="rounded p-1.5 text-slate-400 hover:bg-white/5 hover:text-rose-300"><Trash2 size={15} /></button>
                    </div>
                  </div>
                  </article>
                );
              })}
            </div>
          </div>
        </div>
        <footer className="flex flex-col gap-2 border-t border-line px-6 py-3 text-xs sm:flex-row sm:items-center sm:justify-between">
          <span aria-live="polite" className="text-mint">{notice}</span>
          <span aria-live="polite" className="text-rose-300">{error}</span>
          <button type="button" onClick={onClose} className="self-end rounded-lg border border-line px-4 py-2 text-sm text-slate-300 hover:bg-white/5">Done</button>
        </footer>
      </section>
    </div>
  );
}
