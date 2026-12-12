export interface NativeHardwareProfile {
  totalMemoryGb: number | null;
  gpuName: string | null;
  gpuMemoryGb: number | null;
}

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
  };
}

interface NativeProxyResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function runtimeWindow(): TauriWindow | undefined {
  return typeof window === 'undefined' ? undefined : window as TauriWindow;
}

export function isAndroid(): boolean {
  const currentWindow = runtimeWindow();
  return currentWindow?.Capacitor?.getPlatform?.() === 'android'
    || /android/i.test(typeof navigator === 'undefined' ? '' : navigator.userAgent);
}

export function isTauriDesktop(): boolean {
  const currentWindow = runtimeWindow();
  return currentWindow?.__TAURI_INTERNALS__ !== undefined && !isAndroid();
}

export function isWebBrowser(): boolean {
  return runtimeWindow()?.__TAURI_INTERNALS__ === undefined
    && !runtimeWindow()?.Capacitor?.isNativePlatform?.();
}

function isPrivateIpv4(hostname: string): boolean {
  const octets = hostname.split('.').map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second] = octets;
  return first === 10
    || first === 127
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}

export function isLocalNetworkUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' || url.username || url.password) return false;
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    return hostname === 'localhost'
      || hostname.endsWith('.localhost')
      || hostname === '::1'
      || hostname.startsWith('fc')
      || hostname.startsWith('fd')
      || hostname.startsWith('fe80:')
      || isPrivateIpv4(hostname);
  } catch {
    return false;
  }
}

export function isAllowedInsecureLocalUrl(rawUrl: string): boolean {
  return isLocalNetworkUrl(rawUrl);
}

function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

async function nativeLocalGetFallback(url: string, init: RequestInit): Promise<Response | undefined> {
  if (init.method && init.method.toUpperCase() !== 'GET') return undefined;
  const { invoke } = await import('@tauri-apps/api/core');
  const response = await invoke<NativeProxyResponse>('proxy_local_request', {
    url,
    method: 'GET',
    headers: headersToRecord(init.headers),
    body: null,
  });
  const body = [204, 205, 304].includes(response.status) ? null : response.body;
  return new Response(body, {
    status: response.status,
    headers: response.headers,
  });
}

export async function platformFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = input instanceof Request ? input.url : input.toString();
  if (runtimeWindow()?.__TAURI_INTERNALS__ !== undefined) {
    try {
      const { fetch: nativeFetch } = await import('@tauri-apps/plugin-http');
      return await nativeFetch(input, init);
    } catch (error) {
      if (isLocalNetworkUrl(url)) {
        try {
          const fallback = await nativeLocalGetFallback(url, init);
          if (fallback) return fallback;
        } catch (proxyError) {
          throw new Error(`Native local request failed: ${proxyError instanceof Error ? proxyError.message : String(proxyError)}`);
        }
      }
      throw error;
    }
  }
  return fetch(input, init);
}

export async function getNativeHardwareProfile(): Promise<NativeHardwareProfile | null> {
  if (runtimeWindow()?.__TAURI_INTERNALS__ === undefined) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<NativeHardwareProfile>('hardware_profile');
}

export function localServerGuidance(rawUrl: string): string | null {
  if (!isAndroid()) return null;
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') {
      return 'On Android, 127.0.0.1 points to the phone. Use your computer’s LAN IP (for example 192.168.1.20) and allow local-network access in your model server.';
    }
  } catch {
    return null;
  }
  return null;
}
