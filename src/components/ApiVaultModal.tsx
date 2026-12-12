import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { BookOpen, Check, Cpu, ExternalLink, FlaskConical, Pencil, Plus, Save, Search, Trash2, X } from 'lucide-react';
import { apiPool, DEFAULT_MAX_TOKENS } from '../core/apiPool';
import { cryptoVault } from '../core/cryptoVault';
import { getWebLlmStatus, isWebGpuAvailable, setWebLlmEnabled, subscribeWebLlmStatus } from '../core/webLlmProvider';
import { isAndroid, isAllowedInsecureLocalUrl } from '../lib/platform';
import type { FreeApiProvider } from '../modules/vault/FreeApiDirectoryModal';
import {
  endpointForLocalModel,
  hardwareProfileLabel,
  scanLocalEngines,
  type HardwarePresetId,
  type LocalModel,
  type LocalModelFitScan,
} from '../lib/localModelFit';
import { PROVIDER_PRESETS } from '../modules/vault/providerPresets';
import type { ApiEndpoint, ApiRole } from '../types';

const FreeApiDirectoryModal = lazy(() => import('../modules/vault/FreeApiDirectoryModal').then((module) => ({ default: module.FreeApiDirectoryModal })));
const roles: ApiRole[] = ['creative', 'fast_utility', 'architect', 'worker'];
const freePresetIds = ['google-ai-studio', 'groq-free', 'openrouter-free', 'cerebras-free', 'opencode-zen'];

function isHardwarePresetId(value: unknown): value is HardwarePresetId {
  return value === 'auto' || value === 'gpu-4-ram-16' || value === 'gpu-8-ram-16' || value === 'cpu-16' || value === 'android-mobile';
}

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
  const [selectedPresetId, setSelectedPresetId] = useState('');
  const [freeDirectoryOpen, setFreeDirectoryOpen] = useState(false);
  const [webLlmStatus, setWebLlmStatus] = useState(getWebLlmStatus);
  const [localScan, setLocalScan] = useState<LocalModelFitScan | null>(null);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [magnitudePort, setMagnitudePort] = useState('8080');
  const [hardwarePreset, setHardwarePreset] = useState<HardwarePresetId>('auto');
  const modelFetchId = useRef(0);

  useEffect(() => subscribeWebLlmStatus(setWebLlmStatus), []);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void cryptoVault.get<HardwarePresetId>('local-model-fit-hardware')
      .then((saved) => {
        if (active && isHardwarePresetId(saved)) setHardwarePreset(saved);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load the hardware profile.');
      });
    return () => { active = false; };
  }, [isOpen]);

  if (!isOpen) return null;

  function setField<K extends keyof ApiEndpoint>(field: K, value: ApiEndpoint[K]) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function useQuickPreset(id: string) {
    setSelectedPresetId(id);
    if (!id) return;
    const preset = PROVIDER_PRESETS.find((item) => item.id === id);
    if (!preset) return;
    setDraft((current) => ({
      ...current,
      name: preset.name,
      baseUrl: preset.baseUrl,
      model: preset.model,
      maxTokens: 4096,
      roles: [...preset.roles],
      apiKey: preset.apiKey,
    }));
    setAvailableModels([]);
    setModelSearch('');
    setNotice(`${preset.name} preset loaded. Fetching available models…`);
    setError('');
    void fetchModelsFor(preset.baseUrl, preset.apiKey);
  }

  function useMagnitudePreset() {
    const port = Number(magnitudePort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError('Magnitude port must be an integer from 1 to 65535.');
      return;
    }
    const preset = PROVIDER_PRESETS.find((item) => item.id === 'magnitude');
    if (!preset) return;
    const baseUrl = `http://localhost:${port}/v1`;
    setSelectedPresetId(preset.id);
    setDraft((current) => ({
      ...current,
      name: preset.name,
      baseUrl,
      model: preset.model,
      maxTokens: 4096,
      roles: [...preset.roles],
      apiKey: preset.apiKey,
    }));
    setAvailableModels([]);
    setModelSearch('');
    setNotice(`${preset.name} preset loaded for port ${port}.`);
    setError('');
  }

  function fillFromDirectory(provider: FreeApiProvider) {
    setDraft((current) => ({
      ...current,
      name: provider.name,
      baseUrl: provider.baseUrl,
      model: provider.modelId,
      apiKey: '',
      maxTokens: 4096,
      roles: ['creative', 'fast_utility', 'architect', 'worker'],
      enabled: true,
    }));
    setSelectedPresetId('');
    setAvailableModels([]);
    setModelSearch('');
    setNotice(`${provider.name} filled from the free API directory. Review provider terms and add your key before saving.`);
    setError('');
    setFreeDirectoryOpen(false);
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
    setSelectedPresetId('');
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
    const insecureLocalAllowed = url.protocol === 'http:'
      && (isAllowedInsecureLocalUrl(baseUrl) && (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || isAndroid()));
    if (url.protocol !== 'https:' && !insecureLocalAllowed) {
      setError('Use HTTPS for remote endpoints. Plain HTTP is allowed only for loopback or, on Android, a private LAN model server.');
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
    setSelectedPresetId('');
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
    const fetchId = ++modelFetchId.current;
    setFetchingModels(true);
    setError('');
    setNotice('');
    try {
      const models = await apiPool.fetchModels({ baseUrl, apiKey });
      if (fetchId !== modelFetchId.current) return;
      setAvailableModels(models);
      setModelSearch('');
      setNotice(`Loaded ${models.length} model IDs. Search and choose a model below.`);
    } catch (modelError) {
      if (fetchId !== modelFetchId.current) return;
      setAvailableModels([]);
      setError(modelError instanceof Error ? modelError.message : 'Unable to load model IDs.');
    } finally {
      if (fetchId === modelFetchId.current) setFetchingModels(false);
    }
  }

  function fetchModels() {
    return fetchModelsFor(draft.baseUrl, draft.apiKey);
  }

  async function autoDetectLocalAi() {
    setScanningLocal(true);
    setError('');
    setNotice('');
    try {
      const port = Number(magnitudePort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Magnitude port must be an integer from 1 to 65535.');
      }
      setLocalScan(await scanLocalEngines({ magnitudePort: port, hardwarePreset }));
    } catch (scanError) {
      setError(scanError instanceof Error ? scanError.message : 'Unable to scan local AI engines.');
    } finally {
      setScanningLocal(false);
    }
  }

  async function addLocalModel(model: LocalModel) {
    if (endpoints.length >= 20) {
      setError('The local API pool supports up to 20 endpoints.');
      return;
    }
    const alreadyAdded = endpoints.some((endpoint) =>
      endpoint.baseUrl.replace(/\/+$/, '').toLowerCase() === model.baseUrl.toLowerCase()
      && endpoint.model.toLowerCase() === model.id.toLowerCase(),
    );
    if (alreadyAdded) {
      setNotice(`${model.id} is already configured in the API vault.`);
      return;
    }
    const endpoint = endpointForLocalModel(model);
    if (await saveEndpoints([...endpoints, endpoint])) {
      setNotice(`${model.engineName} · ${model.id} added and configured for ${model.roles.join(', ')}.`);
    }
  }

  const selectedPreset = PROVIDER_PRESETS.find((preset) => preset.id === selectedPresetId);
  const webGpuAvailable = isWebGpuAvailable();

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-black/75 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="api-vault-title">
      <section className="mx-auto my-0 flex max-h-[calc(100vh-2rem)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60">
        <header className="flex items-start justify-between border-b border-line p-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Encrypted local storage</p>
            <h2 id="api-vault-title" className="mt-1 text-xl font-semibold text-white">API endpoint vault</h2>
            <p className="mt-1 text-sm text-slate-400">Credentials are encrypted in your browser and sent only to the provider you select.</p>
          </div>
          <label className="mt-3 block max-w-sm text-[10px] text-slate-500">Hardware profile for fit estimates
            <select value={hardwarePreset} onChange={(event) => {
              const preset = event.target.value as HardwarePresetId;
              setHardwarePreset(preset);
              void cryptoVault.set('local-model-fit-hardware', preset).catch((saveError: unknown) => {
                setError(saveError instanceof Error ? saveError.message : 'Unable to save the hardware profile.');
              });
            }} className="mt-1 w-full rounded-md border border-line bg-panel px-2.5 py-2 text-xs text-white">
              <option value="auto">Auto-detect device hardware</option>
              <option value="gpu-4-ram-16">4 GB VRAM · 16 GB RAM</option>
              <option value="gpu-8-ram-16">8 GB VRAM · 16 GB RAM</option>
              <option value="cpu-16">CPU-only · 16 GB RAM</option>
              <option value="android-mobile">Android Mobile · conservative 4 GB RAM</option>
            </select>
          </label>
          {isAndroid() && <p className="mt-2 rounded-md border border-amber-300/10 bg-amber-300/5 p-2 text-[10px] leading-4 text-amber-100/80">On Android, <code className="font-mono">127.0.0.1</code> is the phone, not your computer. For a model server on another device, enter its LAN address (such as <code className="font-mono">192.168.1.20</code>) and configure it to allow local-network requests.</p>}
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close API vault">
            <X size={20} />
          </button>
        </header>
        <div className="min-h-0 max-h-[85vh] flex-1 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 items-start gap-6 p-6 lg:grid-cols-12">
          <div className="min-w-0 space-y-5 lg:col-span-5">
            <section className="rounded-xl border border-accent/25 bg-accent/5 p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent"><Cpu size={17} /></span>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold text-white">Built-in Browser AI · No API Key</h3>
                    <p className="mt-1 text-xs leading-5 text-slate-400">Run a small language model locally with WebGPU. Model weights are downloaded to this browser; prompts stay on your device.</p>
                  </div>
                </div>
                <label className="flex shrink-0 items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={webLlmStatus.enabled}
                    disabled={!webGpuAvailable}
                    onChange={(event) => void setWebLlmEnabled(event.target.checked)}
                    className="accent-violet-400"
                    aria-label="Enable Built-in Browser AI (No API Key)"
                  />
                  Enable Built-in Browser AI (No API Key)
                </label>
              </div>
              {!webGpuAvailable ? (
                <p className="mt-3 rounded-lg border border-amber-300/15 bg-amber-300/5 p-2.5 text-xs leading-5 text-amber-200">WebGPU is not available in this browser or device. Try a current WebGPU-enabled browser or configure a provider below.</p>
              ) : (
                <>
                  <p aria-live="polite" className={`mt-3 text-xs ${webLlmStatus.state === 'error' || webLlmStatus.state === 'unsupported' ? 'text-rose-300' : 'text-slate-400'}`}>{webLlmStatus.message}</p>
                  {webLlmStatus.state === 'loading' && (
                    <div className="mt-2">
                      <div className="h-2 overflow-hidden rounded-full bg-ink">
                        <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${webLlmStatus.progress}%` }} />
                      </div>
                      <p className="mt-1 text-right text-[10px] text-slate-500">{webLlmStatus.progress}%</p>
                    </div>
                  )}
                  {webLlmStatus.enabled && <p className="mt-2 break-all text-[10px] text-slate-600">Model: {webLlmStatus.modelId}</p>}
                </>
              )}
            </section>
            <section className="rounded-xl border border-line bg-ink/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Local AI · ModelFit</h3>
                  <p className="mt-1 text-xs leading-5 text-slate-400">Scan loopback services and estimate model fit from this browser’s hardware profile. Detection stays on-device.</p>
                  {localScan && <span className="mt-2 inline-flex rounded-full border border-line bg-panel px-2.5 py-1 text-[10px] text-slate-300">{hardwareProfileLabel(localScan.hardware)}</span>}
                </div>
                <button type="button" onClick={() => void autoDetectLocalAi()} disabled={scanningLocal} className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs font-medium text-slate-200 hover:border-accent/40 disabled:opacity-50">
                  <Cpu size={14} />{scanningLocal ? 'Scanning local services…' : 'Auto-Detect Local AI'}
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-end justify-between gap-3 rounded-lg border border-line/70 bg-panel/40 p-3">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-200">Magnitude local server</p>
                  <p className="mt-1 text-[10px] leading-4 text-slate-500">Checks the configured port plus 1234 and 8080. Install with <code className="font-mono text-slate-300">npm i -g @magnitudedev/cli</code>.</p>
                  <a href="https://magnitude.dev" target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[10px] text-accent hover:text-violet-200">Magnitude setup <ExternalLink size={10} /></a>
                </div>
                <div className="flex shrink-0 items-end gap-2">
                  <label className="text-[10px] text-slate-500">Local port
                    <input type="number" min={1} max={65535} value={magnitudePort} onChange={(event) => setMagnitudePort(event.target.value)} className="mt-1 block w-24 rounded-md border border-line bg-ink px-2 py-1.5 text-xs text-white" />
                  </label>
                  <button type="button" onClick={useMagnitudePreset} disabled={isSaving} className="rounded-md border border-accent/30 px-2.5 py-1.5 text-[10px] text-violet-200 hover:bg-accent/10 disabled:opacity-40">Add Magnitude preset</button>
                </div>
              </div>
              {localScan && (
                <div className="mt-3 space-y-2">
                  {localScan.engines.map((engine) => (
                    <article key={engine.id} className="rounded-lg border border-line bg-panel/60 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`h-2 w-2 rounded-full ${engine.status === 'connected' ? 'bg-mint' : engine.status === 'cors-blocked' ? 'bg-amber-300' : 'bg-slate-600'}`} />
                        <h4 className="text-xs font-medium text-white">{engine.name}</h4>
                        <span className={`rounded-full px-2 py-0.5 text-[9px] ${engine.status === 'connected' ? 'bg-mint/10 text-mint' : engine.status === 'cors-blocked' ? 'bg-amber-300/10 text-amber-200' : 'bg-white/5 text-slate-500'}`}>
                          {engine.status === 'connected' ? 'Connected' : engine.status === 'cors-blocked' ? 'CORS / unreachable' : 'Not detected'}
                        </span>
                      </div>
                      <p className="mt-1 text-[10px] leading-4 text-slate-500">{engine.detail}</p>
                      {engine.status === 'cors-blocked' && engine.id === 'ollama' && (
                        <p className="mt-2 rounded-md border border-amber-300/10 bg-amber-300/5 p-2 text-[10px] leading-4 text-amber-100/80">
                          Allow browser access and restart Ollama, for example: <code className="font-mono">OLLAMA_ORIGINS="*" ollama serve</code>
                        </p>
                      )}
                      {engine.status === 'cors-blocked' && engine.id !== 'ollama' && (
                        <p className="mt-2 text-[10px] leading-4 text-amber-100/70">Check that the local service is running and permits requests from this browser origin.</p>
                      )}
                      {engine.id === 'magnitude' && <p className="mt-2 text-[10px] leading-4 text-slate-500">Setup: <code className="font-mono text-slate-300">npm i -g @magnitudedev/cli</code> · <a href="https://magnitude.dev" target="_blank" rel="noreferrer" className="text-accent hover:text-violet-200">magnitude.dev</a></p>}
                      {engine.id === 'opencode' && engine.status === 'connected' && <p className="mt-2 text-[10px] text-slate-400">Use the Local OpenCode Server card in Dev Swarm to send prompts; it is not an OpenAI-compatible API endpoint.</p>}
                      {engine.models.map((model) => {
                        const exists = endpoints.some((endpoint) =>
                          endpoint.baseUrl.replace(/\/+$/, '').toLowerCase() === model.baseUrl.toLowerCase()
                          && endpoint.model.toLowerCase() === model.id.toLowerCase(),
                        );
                        const fitStyle = model.fit === 'Optimal Fit'
                          ? 'border-mint/20 bg-mint/5 text-mint'
                          : model.fit === 'Balanced'
                            ? 'border-sky-300/20 bg-sky-300/5 text-sky-200'
                            : 'border-amber-300/20 bg-amber-300/5 text-amber-200';
                        return (
                          <div key={`${engine.id}:${model.id}`} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line/70 px-2.5 py-2">
                            <div className="min-w-0">
                              <p className="break-all text-[11px] text-slate-200">{model.id}</p>
                              <div className="mt-1 flex flex-wrap gap-1.5 text-[9px]">
                                <span className={`rounded border px-1.5 py-0.5 ${fitStyle}`}>{model.fit}</span>
                                <span className="rounded bg-white/5 px-1.5 py-0.5 text-slate-400">{model.parametersBillions === null ? 'Size unknown' : `${model.parametersBillions}B params`}</span>
                                {model.quantization && <span className="rounded border border-violet-300/20 bg-violet-300/5 px-1.5 py-0.5 text-violet-200">{model.quantization}</span>}
                                <span className="rounded bg-white/5 px-1.5 py-0.5 text-slate-400">{model.fitStrategy}</span>
                                <span className="rounded bg-white/5 px-1.5 py-0.5 text-slate-400">max {model.maxTokens.toLocaleString()} tokens</span>
                                <span className="rounded bg-white/5 px-1.5 py-0.5 text-slate-400">{model.roles.map((role) => role === 'fast_utility' ? 'Fast Utility' : role === 'creative' ? 'Primary RP' : 'Dev Swarm').join(' · ')}</span>
                              </div>
                            </div>
                            <button type="button" disabled={exists || endpoints.length >= 20 || isSaving} onClick={() => void addLocalModel(model)} className="shrink-0 rounded-md border border-accent/25 px-2.5 py-1.5 text-[10px] text-violet-200 hover:bg-accent/10 disabled:opacity-40">
                              {exists ? 'Already added' : '1-Click Add & Configure'}
                            </button>
                          </div>
                        );
                      })}
                      {engine.status === 'connected' && engine.models.length === 0 && engine.openAiCompatible && <p className="mt-2 text-[10px] text-slate-500">No model IDs were returned. Open the service and load or select a model, then scan again.</p>}
                    </article>
                  ))}
                  <p className="text-right text-[9px] text-slate-600">Scanned {new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(localScan.scannedAt))}</p>
                </div>
              )}
            </section>
            {endpoints.length === 0 && !editingId && (
              <section className="rounded-xl border border-mint/20 bg-mint/[0.04] p-4">
                <h3 className="text-sm font-semibold text-white">Start Free in 30 Seconds</h3>
                <p className="mt-1 text-xs text-slate-400">Choose a free-tier provider to prefill a 4,096-token setup, then get a key directly from its provider.</p>
                <div className="mt-3 space-y-2">
                  {freePresetIds.map((id) => {
                    const preset = PROVIDER_PRESETS.find((item) => item.id === id);
                    if (!preset) return null;
                    return (
                      <div key={preset.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-ink/50 px-3 py-2">
                        <button type="button" onClick={() => useQuickPreset(preset.id)} className="min-w-0 truncate text-left text-xs font-medium text-slate-200 hover:text-white">{preset.name} <span className="text-slate-600">· {preset.model}</span></button>
                        <a href={preset.signupUrl} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-[10px] text-accent hover:text-violet-200">Get Free Key <ExternalLink size={11} /></a>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            <form onSubmit={(event) => void saveDraft(event)} className="space-y-3 rounded-xl border border-line bg-ink/60 p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">{editingId ? 'Edit endpoint' : 'Add endpoint'}</h3>
                {editingId && <button type="button" onClick={() => { setDraft(emptyDraft()); setEditingId(null); }} className="text-xs text-slate-400 hover:text-white">Cancel edit</button>}
              </div>
              {!editingId && <label className="block text-xs text-slate-400">Load Provider Preset
                <select value={selectedPresetId} onChange={(event) => useQuickPreset(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white">
                  <option value="">Choose a provider…</option>
                  {PROVIDER_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
                </select>
              </label>}
              {!editingId && (
                <button type="button" onClick={() => setFreeDirectoryOpen(true)} className="inline-flex items-center gap-2 rounded-lg border border-accent/30 bg-accent/5 px-3 py-2 text-xs font-medium text-violet-200 hover:border-accent/60 hover:bg-accent/10">
                  <BookOpen size={14} />Browse 100+ Free APIs
                </button>
              )}
              {!editingId && selectedPreset && (
                <a href={selectedPreset.signupUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-accent hover:text-violet-200">
                  Sign up / provider docs <ExternalLink size={12} />
                </a>
              )}
              {!editingId && selectedPresetId === 'freellmapi' && (
                <p className="rounded-lg border border-line bg-panel/70 p-3 text-xs leading-5 text-slate-400">
                  Docker / desktop quick install for the local router:
                  <code className="mt-1 block break-all rounded bg-ink px-2 py-1.5 font-mono text-[11px] text-slate-200">curl -fsSL https://freellmapi.co/install.sh | bash</code>
                </p>
              )}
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
                <input type="password" autoComplete="new-password" value={draft.apiKey} onChange={(event) => setField('apiKey', event.target.value)} onPaste={(event) => {
                  const pastedKey = event.clipboardData.getData('text').trim();
                  if (pastedKey) void fetchModelsFor(draft.baseUrl, pastedKey);
                }} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-white" placeholder={selectedPreset?.local ? 'local (dummy key for local servers)' : 'Stored encrypted in this browser'} />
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
                {editingId ? 'Update Endpoint' : 'Add endpoint'}
              </button>
              {endpoints.length >= 20 && !editingId && <p className="text-xs text-amber-300">Pool limit reached (20 endpoints).</p>}
            </form>
          </div>
          <div className="min-w-0 lg:col-span-7">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Configured endpoints</h3>
              <span className="text-xs text-slate-500">{endpoints.length}/20</span>
            </div>
            <div className="space-y-2">
              {endpoints.length === 0 && <p className="rounded-xl border border-dashed border-line p-5 text-sm text-slate-500">No endpoints yet. Choose a preset or enter a compatible URL.</p>}
              {endpoints.map((endpoint) => {
                const metrics = apiPool.getMetrics(endpoint.id);
                return (
                  <article key={endpoint.id} className="rounded-xl border border-line bg-ink/50 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 rounded-full ${endpoint.enabled ? 'bg-mint' : 'bg-slate-600'}`} />
                        <h4 className="truncate text-sm font-medium text-white">{endpoint.name}</h4>
                        <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400">{endpoint.enabled ? 'enabled' : 'disabled'}</span>
                      </div>
                      <p className="mt-1 truncate text-xs text-slate-500" title={endpoint.model}>{endpoint.model} · {endpoint.baseUrl}</p>
                      <p className="mt-1 text-[10px] text-slate-500">{endpoint.roles.join(', ') || 'No roles'}</p>
                      {(metrics.latencyMs !== null || metrics.tokensPerSecond !== null) && <p className="mt-1 text-[10px] text-mint/80">{metrics.latencyMs !== null ? `${metrics.latencyMs} ms` : '—'}{metrics.tokensPerSecond !== null ? ` · ~${metrics.tokensPerSecond} tok/s` : ''}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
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
        </div>
        <footer className="flex flex-col gap-2 border-t border-line px-6 py-3 text-xs sm:flex-row sm:items-center sm:justify-between">
          <span aria-live="polite" className="text-mint">{notice}</span>
          <span aria-live="polite" className="text-rose-300">{error}</span>
          <button type="button" onClick={onClose} className="self-end rounded-lg border border-line px-4 py-2 text-sm text-slate-300 hover:bg-white/5">Done</button>
        </footer>
      </section>
      {freeDirectoryOpen && (
        <Suspense fallback={<div className="fixed inset-0 z-50 grid place-items-center bg-black/80 text-sm text-slate-300">Loading free API directory…</div>}>
          <FreeApiDirectoryModal
            isOpen={freeDirectoryOpen}
            onClose={() => setFreeDirectoryOpen(false)}
            onSelect={fillFromDirectory}
          />
        </Suspense>
      )}
    </div>
  );
}
