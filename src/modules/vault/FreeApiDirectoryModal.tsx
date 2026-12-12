import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, RefreshCw, Search, X } from 'lucide-react';
import { PROVIDER_PRESETS } from './providerPresets';
import { platformFetch } from '../../lib/platform';

const DIRECTORY_URL = 'https://raw.githubusercontent.com/mnfst/awesome-free-llm-apis/main/data.json';
const CACHE_KEY = 'veradusk-free-api-directory';
const CACHE_MAX_AGE = 24 * 60 * 60 * 1_000;
const MAX_DIRECTORY_BYTES = 3_000_000;
const FREE_API_IDS = ['groq-free', 'google-ai-studio', 'openrouter-free', 'opencode-zen', 'cerebras-free', 'nvidia-nim'];

export interface FreeApiProvider {
  id: string;
  name: string;
  baseUrl: string;
  signupUrl: string;
  modelId: string;
  description: string;
  freeQuota: string;
  rpm: string;
  cardStatus: 'no-card' | 'card-check' | 'not-stated';
  openAiCompatible: boolean;
}

interface CachedDirectory {
  cachedAt: number;
  providers: FreeApiProvider[];
}

interface FreeApiDirectoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (provider: FreeApiProvider) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeHttpsUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

function modelDetails(value: unknown): Record<string, unknown> | null {
  if (!Array.isArray(value)) return null;
  const found = value.find((item) => isRecord(item) && typeof item.id === 'string' && item.id.trim());
  return isRecord(found) ? found : null;
}

function cardStatus(description: string): FreeApiProvider['cardStatus'] {
  if (/\bno (?:credit )?card\b|\bwithout (?:a )?card\b|\bno payment card\b/i.test(description)) return 'no-card';
  if (/\bcard (?:check|verification|required)\b|\bverify(?:ing)? a payment card\b|\bcredit card required\b/i.test(description)) return 'card-check';
  return 'not-stated';
}

function isOpenAiCompatible(baseUrl: string, description: string): boolean {
  if (/openai[\s-]?(?:sdk[\s-]?)?compatible/i.test(description)) return true;
  try {
    const path = new URL(baseUrl.replace(/\{[^}]+\}/g, 'placeholder')).pathname.toLowerCase();
    return /\/openai(?:\/|$)/.test(path) || /\/v1(?:\/|$)/.test(path);
  } catch {
    return false;
  }
}

function extractQuota(description: string, rateLimit: string): string {
  const quota = description.match(/\b(?:\d[\d,.]*\s*(?:k|m|b)?\s*(?:tokens?|calls?|requests?|neurons?)(?:\s*\/\s*[\w-]+)?|free tier|permanent free tier)\b/i);
  return quota?.[0] ?? (rateLimit && rateLimit !== '—' ? rateLimit : 'See provider terms');
}

function extractRpm(description: string, rateLimit: string): string {
  const rpm = `${rateLimit} ${description}`.match(/\b\d+\s*RPM\b/i);
  return rpm?.[0] ?? 'Not listed';
}

function normalizeDirectory(payload: unknown): FreeApiProvider[] {
  if (!isRecord(payload) || !Array.isArray(payload.providers)) {
    throw new Error('The free API directory returned an unexpected data format.');
  }
  const providers: FreeApiProvider[] = [];
  for (const raw of payload.providers.slice(0, 500)) {
    if (!isRecord(raw)) continue;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : '';
    const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim().slice(0, 500) : '';
    const signupUrl = safeHttpsUrl(raw.url);
    const model = modelDetails(raw.models);
    const modelId = model && typeof model.id === 'string' ? model.id.trim().slice(0, 180) : '';
    if (!name || !baseUrl || !signupUrl) continue;
    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(baseUrl.replace(/\{[^}]+\}/g, 'placeholder'));
    } catch {
      continue;
    }
    if (parsedBaseUrl.protocol !== 'https:') continue;
    const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 700) : '';
    const rateLimit = model && typeof model.rateLimit === 'string' ? model.rateLimit.trim().slice(0, 120) : '';
    providers.push({
      id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      name,
      baseUrl,
      signupUrl,
      modelId,
      description,
      freeQuota: extractQuota(description, rateLimit),
      rpm: extractRpm(description, rateLimit),
      cardStatus: cardStatus(description),
      openAiCompatible: isOpenAiCompatible(baseUrl, description),
    });
  }
  if (providers.length === 0) throw new Error('The free API directory did not contain usable provider entries.');
  return providers;
}

function offlineProviders(): FreeApiProvider[] {
  const knownProviders = FREE_API_IDS.flatMap((id) => {
    const preset = PROVIDER_PRESETS.find((item) => item.id === id);
    if (!preset) return [];
    const details: Record<string, { quota: string; rpm: string; cardStatus: FreeApiProvider['cardStatus'] }> = {
      'groq-free': { quota: 'Free developer tier', rpm: 'Varies by model', cardStatus: 'no-card' },
      'google-ai-studio': { quota: 'Free Gemini API tier', rpm: 'Varies by model', cardStatus: 'no-card' },
      'openrouter-free': { quota: 'Free models; limits vary', rpm: 'Varies by model', cardStatus: 'no-card' },
      'opencode-zen': { quota: 'Free model access; availability varies', rpm: 'Not listed', cardStatus: 'no-card' },
      'cerebras-free': { quota: 'Free developer tier', rpm: 'Varies by model', cardStatus: 'no-card' },
      'nvidia-nim': { quota: 'Free credits / trial availability', rpm: 'Varies by model', cardStatus: 'no-card' },
    };
    const detail = details[preset.id];
    return [{
      id: preset.id,
      name: preset.name,
      baseUrl: preset.baseUrl,
      signupUrl: preset.signupUrl,
      modelId: preset.model,
      description: 'Curated offline entry. Check the provider link for current limits and terms.',
      freeQuota: detail.quota,
      rpm: detail.rpm,
      cardStatus: detail.cardStatus,
      openAiCompatible: true,
    }];
  });
  return [...knownProviders, {
    id: 'cloudflare-workers-ai',
    name: 'Cloudflare Workers AI',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run',
    signupUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    description: 'Curated offline entry. Cloudflare account ID and provider-specific API format are required.',
    freeQuota: '10,000 Neurons/day',
    rpm: 'Not listed',
    cardStatus: 'no-card',
    openAiCompatible: false,
  }];
}

function normalizeCachedProviders(value: unknown): FreeApiProvider[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : '';
    const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim().slice(0, 500) : '';
    const signupUrl = safeHttpsUrl(raw.signupUrl);
    if (!name || !baseUrl || !signupUrl) return [];
    try {
      if (new URL(baseUrl.replace(/\{[^}]+\}/g, 'placeholder')).protocol !== 'https:') return [];
    } catch {
      return [];
    }
    return [{
      id: typeof raw.id === 'string' ? raw.id.slice(0, 160) : name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name,
      baseUrl,
      signupUrl,
      modelId: typeof raw.modelId === 'string' ? raw.modelId.slice(0, 180) : '',
      description: typeof raw.description === 'string' ? raw.description.slice(0, 700) : '',
      freeQuota: typeof raw.freeQuota === 'string' ? raw.freeQuota.slice(0, 140) : 'See provider terms',
      rpm: typeof raw.rpm === 'string' ? raw.rpm.slice(0, 120) : 'Not listed',
      cardStatus: raw.cardStatus === 'no-card' || raw.cardStatus === 'card-check' ? raw.cardStatus : 'not-stated',
      openAiCompatible: raw.openAiCompatible === true,
    }];
  });
}

function readCache(): CachedDirectory | null {
  try {
    const value = localStorage.getItem(CACHE_KEY);
    if (!value) return null;
    const parsed: unknown = JSON.parse(value);
    if (!isRecord(parsed) || typeof parsed.cachedAt !== 'number' || !Number.isFinite(parsed.cachedAt)) return null;
    const providers = normalizeCachedProviders(parsed.providers);
    return providers.length ? { cachedAt: parsed.cachedAt, providers } : null;
  } catch {
    return null;
  }
}

async function fetchDirectory(): Promise<FreeApiProvider[]> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await platformFetch(DIRECTORY_URL, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`Directory request failed with HTTP ${response.status}.`);
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_DIRECTORY_BYTES) {
      throw new Error('The directory response is too large to load.');
    }
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_DIRECTORY_BYTES) {
      throw new Error('The directory response is too large to load.');
    }
    return normalizeDirectory(JSON.parse(text) as unknown);
  } finally {
    window.clearTimeout(timeout);
  }
}

export function FreeApiDirectoryModal({ isOpen, onClose, onSelect }: FreeApiDirectoryModalProps) {
  const [providers, setProviders] = useState<FreeApiProvider[]>(offlineProviders);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function loadDirectory(forceRefresh: boolean) {
    setError('');
    setNotice('');
    const cached = readCache();
    if (!forceRefresh && cached && Date.now() - cached.cachedAt < CACHE_MAX_AGE) {
      setProviders(cached.providers);
      setNotice(`Loaded ${cached.providers.length} providers from a 24-hour local cache.`);
      return;
    }
    setLoading(true);
    try {
      const nextProviders = await fetchDirectory();
      setProviders(nextProviders);
      setNotice(`Loaded ${nextProviders.length} providers from the free API directory.`);
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ cachedAt: Date.now(), providers: nextProviders }));
      } catch {
        setError('Directory loaded, but browser storage could not cache it. Refresh will fetch it again.');
      }
    } catch (loadError) {
      const detail = loadError instanceof Error ? loadError.message : 'The directory could not be loaded.';
      setError(`${detail} Showing the available offline catalog instead.`);
      setProviders(offlineProviders());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    setSearch('');
    void loadDirectory(false);
  }, [isOpen]);

  const visibleProviders = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return providers;
    return providers.filter((provider) =>
      [provider.name, provider.modelId, provider.baseUrl, provider.description, provider.freeQuota, provider.rpm]
        .some((value) => value.toLowerCase().includes(query)),
    );
  }, [providers, search]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/80 p-3 backdrop-blur-sm sm:p-6" role="dialog" aria-modal="true" aria-labelledby="free-api-directory-title">
      <section className="mx-auto my-3 flex max-h-[92vh] w-full max-w-5xl flex-col rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60 sm:my-6">
        <header className="flex items-start justify-between gap-4 border-b border-line p-5 sm:p-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">On-demand public directory</p>
            <h2 id="free-api-directory-title" className="mt-1 text-xl font-semibold text-white">Browse 100+ Free APIs</h2>
            <p className="mt-1 text-sm text-slate-400">Provider details come from the public Awesome Free LLM APIs catalog and are fetched only when you open this browser.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close API directory"><X size={20} /></button>
        </header>
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center">
          <label className="relative min-w-0 flex-1">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input value={search} onChange={(event) => setSearch(event.target.value)} className="w-full rounded-lg border border-line bg-ink py-2 pl-9 pr-3 text-sm text-white" placeholder="Search providers, models, quota…" aria-label="Search free API providers" />
          </label>
          <button type="button" onClick={() => void loadDirectory(true)} disabled={loading} className="inline-flex items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-slate-300 hover:border-accent/50 hover:text-white disabled:opacity-50">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />{loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <span className="text-[10px] text-slate-500">Cached locally for 24 hours</span>
        </div>
        {(notice || error) && <div className="space-y-1 px-5 pt-3">
          {notice && <p aria-live="polite" className="text-xs text-mint">{notice}</p>}
          {error && <p aria-live="polite" className="text-xs text-amber-200">{error}</p>}
        </div>}
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          {visibleProviders.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-slate-500">No providers match this search.</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {visibleProviders.map((provider) => (
                <article key={provider.id} className="flex min-w-0 flex-col rounded-xl border border-line bg-ink/50 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold text-white">{provider.name}</h3>
                    <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] ${provider.cardStatus === 'no-card' ? 'bg-mint/10 text-mint' : provider.cardStatus === 'card-check' ? 'bg-amber-300/10 text-amber-200' : 'bg-slate-700/50 text-slate-400'}`}>
                      {provider.cardStatus === 'no-card' ? 'No-Card' : provider.cardStatus === 'card-check' ? 'Card-Check' : 'Card status unlisted'}
                    </span>
                  </div>
                  <p className="mt-2 line-clamp-3 text-xs leading-5 text-slate-400">{provider.description || 'No description supplied.'}</p>
                  <dl className="mt-3 space-y-2 text-[11px]">
                    <div className="flex justify-between gap-3"><dt className="shrink-0 text-slate-500">Free quota / RPM</dt><dd className="text-right text-slate-300">{provider.freeQuota} · {provider.rpm}</dd></div>
                    <div className="flex justify-between gap-3"><dt className="shrink-0 text-slate-500">OpenAI-compatible</dt><dd className={provider.openAiCompatible ? 'text-right text-mint' : 'text-right text-amber-200'}>{provider.openAiCompatible ? 'Yes' : 'Not confirmed'}</dd></div>
                    <div><dt className="text-slate-500">Base URL</dt><dd className="mt-0.5 break-all font-mono text-[10px] text-slate-300">{provider.baseUrl}</dd></div>
                    {provider.modelId && <div><dt className="text-slate-500">Recommended model</dt><dd className="mt-0.5 break-all font-mono text-[10px] text-slate-300">{provider.modelId}</dd></div>}
                  </dl>
                  <div className="mt-auto flex items-center justify-between gap-3 pt-4">
                    <a href={provider.signupUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:text-violet-200">Get Free Key <ExternalLink size={12} /></a>
                    <button type="button" onClick={() => onSelect(provider)} disabled={!provider.openAiCompatible || !provider.modelId} title={!provider.openAiCompatible ? 'This provider is not confirmed to support OpenAI-compatible chat completions.' : undefined} className="rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-ink hover:bg-violet-300 disabled:cursor-not-allowed disabled:opacity-40">1-Click Fill Vault</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
