import { apiPool } from './apiPool';
import { cryptoVault } from './cryptoVault';

const STORAGE_KEY = 'utility-response-cache:v1';
const CACHE_VERSION = 1;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
const MAX_ENTRIES = 100;
const MAX_RESPONSE_CHARS = 100_000;

interface CachedResponse {
  value: string;
  expiresAt: number;
}

interface ResponseCacheState {
  version: 1;
  entries: Record<string, CachedResponse>;
}

const emptyState = (): ResponseCacheState => ({ version: CACHE_VERSION, entries: {} });
let operationTail: Promise<void> = Promise.resolve();

function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationTail.then(operation, operation);
  operationTail = result.then(() => undefined, () => undefined);
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function loadState(): Promise<ResponseCacheState> {
  const stored = await cryptoVault.get<unknown>(STORAGE_KEY);
  if (stored === undefined) return emptyState();
  if (!isRecord(stored) || stored.version !== CACHE_VERSION || !isRecord(stored.entries)) {
    throw new Error('Stored utility response cache has an invalid format. Clear the cache in Vault Settings.');
  }
  const entries: Record<string, CachedResponse> = {};
  for (const [key, value] of Object.entries(stored.entries)) {
    if (!isRecord(value) || typeof value.value !== 'string' || typeof value.expiresAt !== 'number') {
      throw new Error('Stored utility response cache contains an invalid entry. Clear the cache in Vault Settings.');
    }
    entries[key] = { value: value.value, expiresAt: value.expiresAt };
  }
  return { version: CACHE_VERSION, entries };
}

async function persistState(state: ResponseCacheState): Promise<void> {
  await cryptoVault.set(STORAGE_KEY, state);
}

function normalizePrompt(prompt: string): string {
  return prompt
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function cacheKey(namespace: string, prompt: string, modelHash: string): Promise<string> {
  const material = `${namespace}\u0000${modelHash}\u0000${normalizePrompt(prompt)}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function hashModelIdentity(identity: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity.normalize('NFKC').trim()));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function getFastUtilityModelHash(endpointId?: string): Promise<string | undefined> {
  const endpoints = apiPool.getEndpoints()
    .filter((endpoint) =>
      endpoint.enabled &&
      endpoint.roles.includes('fast_utility') &&
      (!endpointId || endpoint.id === endpointId) &&
      (apiPool.getMetrics(endpoint.id).cooldownUntil ?? 0) <= Date.now(),
    )
    .map(({ baseUrl, model }) => ({ baseUrl: baseUrl.replace(/\/+$/, '').toLowerCase(), model }));
  if (endpoints.length === 0) return undefined;
  return hashModelIdentity(JSON.stringify(endpoints));
}

export function getCachedResponse(
  namespace: string,
  prompt: string,
  modelHash: string,
): Promise<string | undefined> {
  return serialized(async () => {
    const key = await cacheKey(namespace, prompt, modelHash);
    const state = await loadState();
    const now = Date.now();
    let pruned = false;
    for (const [entryKey, entry] of Object.entries(state.entries)) {
      if (entry.expiresAt <= now) {
        delete state.entries[entryKey];
        pruned = true;
      }
    }
    if (pruned) await persistState(state);
    return state.entries[key]?.value;
  });
}

export function setCachedResponse(
  namespace: string,
  prompt: string,
  modelHash: string,
  value: string,
  ttlMs = DEFAULT_TTL_MS,
): Promise<void> {
  return serialized(async () => {
    if (value.length > MAX_RESPONSE_CHARS) return;
    const key = await cacheKey(namespace, prompt, modelHash);
    const state = await loadState();
    const now = Date.now();
    const duration = Number.isFinite(ttlMs)
      ? Math.max(1_000, Math.min(MAX_TTL_MS, Math.floor(ttlMs)))
      : DEFAULT_TTL_MS;
    for (const [entryKey, entry] of Object.entries(state.entries)) {
      if (entry.expiresAt <= now) delete state.entries[entryKey];
    }
    state.entries[key] = {
      value,
      expiresAt: now + duration,
    };
    const sorted = Object.entries(state.entries).sort((left, right) => left[1].expiresAt - right[1].expiresAt);
    while (sorted.length > MAX_ENTRIES) {
      const oldest = sorted.shift();
      if (oldest) delete state.entries[oldest[0]];
    }
    await persistState(state);
  });
}

export function clearUtilityResponseCache(): Promise<void> {
  return serialized(async () => {
    await cryptoVault.remove(STORAGE_KEY);
  });
}
