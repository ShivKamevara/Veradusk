import type { ApiEndpoint, ApiRole } from '../../types';
import { getNativeHardwareProfile, platformFetch } from '../../lib/platform';

export type HardwarePresetId = 'auto' | 'gpu-4-ram-16' | 'gpu-8-ram-16' | 'cpu-16' | 'android-mobile';

export type LocalEngineId = 'ollama' | 'lm-studio' | 'jan' | 'opencode' | 'freellmapi' | 'magnitude';
export type LocalEngineStatus = 'connected' | 'unavailable' | 'cors-blocked';
export type ModelFitLabel = 'Optimal Fit' | 'Balanced' | 'Memory Heavy';
export type ModelQuantization = '1.58-bit Ternary' | null;
export type ModelFitStrategy = 'VRAM' | 'Hybrid RAM + VRAM' | 'CPU expert offload' | 'System RAM';

export interface HardwareProfile {
  cores: number | null;
  deviceMemoryGb: number | null;
  gpuMemoryGb: number | null;
  gpuDetected: boolean;
  gpuRenderer: string;
  source: 'browser' | 'native' | 'manual';
  preset: HardwarePresetId;
}

export interface LocalModel {
  id: string;
  engineId: LocalEngineId;
  engineName: string;
  baseUrl: string;
  parametersBillions: number | null;
  quantization: ModelQuantization;
  fit: ModelFitLabel;
  fitStrategy: ModelFitStrategy;
  maxTokens: number;
  roles: ApiRole[];
  openAiCompatible: boolean;
}

export interface LocalEngineScan {
  id: LocalEngineId;
  name: string;
  status: LocalEngineStatus;
  detail: string;
  models: LocalModel[];
  openAiCompatible: boolean;
}

export interface LocalModelFitScan {
  hardware: HardwareProfile;
  engines: LocalEngineScan[];
  scannedAt: string;
}

interface ModelResponse {
  data?: unknown;
  models?: unknown;
}

const engineSpecs: Array<{
  id: LocalEngineId;
  name: string;
  baseUrl: string;
  openAiCompatible: boolean;
}> = [
  { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', openAiCompatible: true },
  { id: 'lm-studio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', openAiCompatible: true },
  { id: 'jan', name: 'Jan', baseUrl: 'http://127.0.0.1:1337/v1', openAiCompatible: true },
  { id: 'opencode', name: 'Local OpenCode', baseUrl: 'http://127.0.0.1:4096', openAiCompatible: false },
  { id: 'freellmapi', name: 'FreeLLMAPI', baseUrl: 'http://127.0.0.1:3001/v1', openAiCompatible: true },
  { id: 'magnitude', name: 'Magnitude', baseUrl: 'http://127.0.0.1:8080/v1', openAiCompatible: true },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLoopbackFetchFailure(error: unknown): boolean {
  return error instanceof TypeError;
}

function statusForFailures(errors: unknown[]): LocalEngineStatus {
  return errors.some(isLoopbackFetchFailure) ? 'cors-blocked' : 'unavailable';
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await platformFetch(url, { signal: AbortSignal.timeout(900) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json() as Promise<unknown>;
}

function readModelName(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (!isRecord(value)) return null;
  for (const key of ['id', 'name', 'model', 'model_name']) {
    if (typeof value[key] === 'string' && value[key].trim()) return value[key].trim();
  }
  return null;
}

function parseModelNames(payload: unknown): string[] {
  if (!isRecord(payload)) return [];
  const response = payload as ModelResponse;
  const collection = Array.isArray(response.data) ? response.data : Array.isArray(response.models) ? response.models : [];
  return [...new Set(collection.map(readModelName).filter((model): model is string => model !== null))];
}

export function estimateParameterBillions(modelName: string): number | null {
  const mixture = modelName.match(/(?:^|[^a-z0-9])(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*b(?:$|[^a-z0-9])/i);
  if (mixture) return Number(mixture[1]) * Number(mixture[2]);
  const match = modelName.match(/(?:^|[^a-z0-9])(\d+(?:\.\d+)?)\s*b(?:$|[^a-z0-9])/i)
    ?? modelName.match(/[:/_-](\d+(?:\.\d+)?)b(?:$|[-_:])/i);
  return match ? Number(match[1]) : null;
}

function activeMoeParametersBillions(modelName: string, totalParameters: number): number {
  const mixture = modelName.match(/(?:^|[^a-z0-9])(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*b(?:$|[^a-z0-9])/i);
  if (mixture) return Number(mixture[2]);
  const active = modelName.match(/(?:^|[^a-z0-9])\d+(?:\.\d+)?\s*b.*?\ba(\d+(?:\.\d+)?)\s*b/i);
  return active ? Number(active[1]) : totalParameters;
}

export function detectModelQuantization(modelName: string): ModelQuantization {
  return /(?:1[._]58|ternary|bitnet|tq[12]_0|-1-0-1)/i.test(modelName)
    ? '1.58-bit Ternary'
    : null;
}

export async function getHardwareProfile(preset: HardwarePresetId = 'auto'): Promise<HardwareProfile> {
  const browserNavigator = navigator as Navigator & { deviceMemory?: number };
  let gpuRenderer = '';
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl') ?? canvas.getContext('experimental-webgl');
    if (context && 'getParameter' in context) {
      const gl = context as WebGLRenderingContext;
      const extension = gl.getExtension('WEBGL_debug_renderer_info');
      if (extension) gpuRenderer = String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) ?? '');
      if (!gpuRenderer) gpuRenderer = String(gl.getParameter(gl.RENDERER) ?? '');
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    gpuRenderer = '';
  }
  const browserProfile: HardwareProfile = {
    cores: Number.isFinite(browserNavigator.hardwareConcurrency) ? browserNavigator.hardwareConcurrency : null,
    deviceMemoryGb: typeof browserNavigator.deviceMemory === 'number' && Number.isFinite(browserNavigator.deviceMemory)
      ? browserNavigator.deviceMemory
      : null,
    gpuMemoryGb: null,
    gpuDetected: Boolean(gpuRenderer),
    gpuRenderer,
    source: 'browser',
    preset: 'auto',
  };
  if (preset !== 'auto') return manualHardwareProfile(preset, browserProfile);
  try {
    const native = await getNativeHardwareProfile();
    if (!native) return browserProfile;
    return {
      ...browserProfile,
      deviceMemoryGb: native.totalMemoryGb ?? browserProfile.deviceMemoryGb,
      gpuMemoryGb: native.gpuMemoryGb,
      gpuDetected: native.gpuMemoryGb !== null || Boolean(native.gpuName),
      gpuRenderer: native.gpuName ?? browserProfile.gpuRenderer,
      source: 'native',
    };
  } catch {
    return browserProfile;
  }
}

export function manualHardwareProfile(preset: Exclude<HardwarePresetId, 'auto'>, fallback?: HardwareProfile): HardwareProfile {
  const cores = fallback?.cores ?? 8;
  const profiles: Record<Exclude<HardwarePresetId, 'auto'>, Omit<HardwareProfile, 'source' | 'preset'>> = {
    'gpu-4-ram-16': { cores, deviceMemoryGb: 16, gpuMemoryGb: 4, gpuDetected: true, gpuRenderer: 'Manual 4 GB VRAM profile' },
    'gpu-8-ram-16': { cores, deviceMemoryGb: 16, gpuMemoryGb: 8, gpuDetected: true, gpuRenderer: 'Manual 8 GB VRAM profile' },
    'cpu-16': { cores, deviceMemoryGb: 16, gpuMemoryGb: 0, gpuDetected: false, gpuRenderer: 'CPU-only profile' },
    'android-mobile': {
      cores: Math.min(cores, 8),
      deviceMemoryGb: 4,
      gpuMemoryGb: 0,
      gpuDetected: false,
      gpuRenderer: 'Conservative Android profile',
    },
  };
  return { ...profiles[preset], source: 'manual', preset };
}

export function scoreModelFit(
  parametersBillions: number | null,
  hardware: HardwareProfile,
  quantization: ModelQuantization = null,
  modelName = '',
): ModelFitLabel {
  return modelFitDetails(parametersBillions, hardware, quantization, modelName).fit;
}

function modelFitDetails(
  parametersBillions: number | null,
  hardware: HardwareProfile,
  quantization: ModelQuantization,
  modelName: string,
): { fit: ModelFitLabel; strategy: ModelFitStrategy } {
  if (parametersBillions === null) return { fit: 'Balanced', strategy: 'System RAM' };
  const cores = hardware.cores ?? 4;
  const memoryGb = hardware.deviceMemoryGb;
  const q4WorkingSetGb = parametersBillions * 0.75;
  const activeParametersBillions = activeMoeParametersBillions(modelName, parametersBillions);
  const isMoe = /\b(?:moe|mixtral|deepseek[- ]v[23])\b/i.test(modelName)
    || activeParametersBillions < parametersBillions;
  const quantizationFactor = quantization === '1.58-bit Ternary' ? 0.42 : 1;
  const estimatedWorkingSetGb = q4WorkingSetGb * quantizationFactor;
  const activeWorkingSetGb = activeParametersBillions * 0.75 * quantizationFactor;
  if (hardware.gpuMemoryGb !== null && hardware.gpuMemoryGb > 0) {
    const availableVram = hardware.gpuMemoryGb * 0.85;
    if (!isMoe && estimatedWorkingSetGb + 0.75 <= availableVram) {
      return { fit: 'Optimal Fit', strategy: 'VRAM' };
    }
    const hybridAvailable = availableVram + Math.max(0, (memoryGb ?? 0) - 4) * 0.55;
    if (isMoe && activeWorkingSetGb + 1 <= availableVram && estimatedWorkingSetGb + 1.5 <= hybridAvailable) {
      return { fit: 'Optimal Fit', strategy: 'CPU expert offload' };
    }
    if (estimatedWorkingSetGb + 1 <= hybridAvailable) {
      return { fit: 'Balanced', strategy: isMoe ? 'CPU expert offload' : 'Hybrid RAM + VRAM' };
    }
    return { fit: 'Memory Heavy', strategy: isMoe ? 'CPU expert offload' : 'Hybrid RAM + VRAM' };
  }
  if (memoryGb !== null) {
    if (estimatedWorkingSetGb + 1.5 <= memoryGb * 0.65 && cores >= 4) {
      return { fit: 'Optimal Fit', strategy: isMoe ? 'CPU expert offload' : 'System RAM' };
    }
    if (estimatedWorkingSetGb + 1 <= memoryGb) {
      return { fit: 'Balanced', strategy: isMoe ? 'CPU expert offload' : 'System RAM' };
    }
    return { fit: 'Memory Heavy', strategy: isMoe ? 'CPU expert offload' : 'System RAM' };
  }
  if (parametersBillions <= 3 && cores >= 4) return { fit: 'Optimal Fit', strategy: isMoe ? 'CPU expert offload' : 'System RAM' };
  if (parametersBillions <= 8 && cores >= 4) return { fit: 'Balanced', strategy: isMoe ? 'CPU expert offload' : 'System RAM' };
  return { fit: 'Memory Heavy', strategy: isMoe ? 'CPU expert offload' : 'System RAM' };
}

function recommendedRoles(parametersBillions: number | null): ApiRole[] {
  if (parametersBillions !== null && parametersBillions <= 4) return ['fast_utility'];
  if (parametersBillions !== null && parametersBillions >= 7) return ['creative', 'architect', 'worker'];
  return ['creative', 'fast_utility'];
}

function recommendedMaxTokens(parametersBillions: number | null): number {
  if (parametersBillions !== null && parametersBillions >= 14) return 2048;
  return 4096;
}

function toLocalModels(
  names: string[],
  spec: typeof engineSpecs[number],
  hardware: HardwareProfile,
): LocalModel[] {
  return names.map((id) => {
    const parametersBillions = estimateParameterBillions(id);
    const quantization = detectModelQuantization(id);
    const fit = modelFitDetails(parametersBillions, hardware, quantization, id);
    return {
      id,
      engineId: spec.id,
      engineName: spec.name,
      baseUrl: spec.baseUrl,
      parametersBillions,
      quantization,
      fit: fit.fit,
      fitStrategy: fit.strategy,
      maxTokens: recommendedMaxTokens(parametersBillions),
      roles: recommendedRoles(parametersBillions),
      openAiCompatible: spec.openAiCompatible,
    };
  });
}

async function scanOllama(hardware: HardwareProfile): Promise<LocalEngineScan> {
  const spec = engineSpecs[0];
  const [tagsResult, modelsResult] = await Promise.allSettled([
    fetchJson('http://127.0.0.1:11434/api/tags'),
    fetchJson('http://127.0.0.1:11434/v1/models'),
  ]);
  const names = new Set<string>();
  const errors: unknown[] = [];
  if (tagsResult.status === 'fulfilled') parseModelNames(tagsResult.value).forEach((name) => names.add(name));
  else errors.push(tagsResult.reason);
  if (modelsResult.status === 'fulfilled') parseModelNames(modelsResult.value).forEach((name) => names.add(name));
  else errors.push(modelsResult.reason);
  const models = toLocalModels([...names], spec, hardware);
  return {
    id: spec.id,
    name: spec.name,
    status: models.length > 0 ? 'connected' : statusForFailures(errors),
    detail: models.length > 0
      ? 'Detected via the local tags / OpenAI-compatible models API.'
      : 'Could not read the local model list. Check that Ollama is running and allows browser CORS.',
    models,
    openAiCompatible: spec.openAiCompatible,
  };
}

async function scanModelsApi(
  spec: typeof engineSpecs[number],
  hardware: HardwareProfile,
): Promise<LocalEngineScan> {
  try {
    const payload = await fetchJson(`${spec.baseUrl}/models`);
    const models = toLocalModels(parseModelNames(payload), spec, hardware);
    return {
      id: spec.id,
      name: spec.name,
      status: 'connected',
      detail: models.length > 0 ? 'Local model endpoint responded.' : 'Service responded, but returned no model IDs.',
      models,
      openAiCompatible: spec.openAiCompatible,
    };
  } catch (error) {
    return {
      id: spec.id,
      name: spec.name,
      status: statusForFailures([error]),
      detail: error instanceof Error && error.name === 'TimeoutError'
        ? 'No response within 900 ms.'
        : 'No browser-readable local model endpoint found.',
      models: [],
      openAiCompatible: spec.openAiCompatible,
    };
  }
}

async function scanOpenCode(): Promise<LocalEngineScan> {
  const spec = engineSpecs[3];
  try {
    await fetchJson('http://127.0.0.1:4096/global/health');
    return {
      id: spec.id,
      name: spec.name,
      status: 'connected',
      detail: 'Health check succeeded. OpenCode uses its local bridge instead of the OpenAI-compatible API pool.',
      models: [],
      openAiCompatible: false,
    };
  } catch (error) {
    return {
      id: spec.id,
      name: spec.name,
      status: statusForFailures([error]),
      detail: error instanceof Error && error.name === 'TimeoutError'
        ? 'No response within 900 ms.'
        : 'No browser-readable OpenCode health endpoint found.',
      models: [],
      openAiCompatible: false,
    };
  }
}

async function scanMagnitude(hardware: HardwareProfile, configuredPort?: number): Promise<LocalEngineScan> {
  const spec = engineSpecs[5];
  const validConfiguredPort = configuredPort !== undefined
    && Number.isInteger(configuredPort)
    && configuredPort >= 1
    && configuredPort <= 65535
    ? configuredPort
    : undefined;
  const ports = [...new Set([
    ...(validConfiguredPort === undefined ? [] : [validConfiguredPort]),
    1234,
    8080,
  ])];
  const results = await Promise.allSettled(ports.map(async (port) => {
    const baseUrl = `http://127.0.0.1:${port}/v1`;
    const payload = await fetchJson(`${baseUrl}/models`);
    return { baseUrl, port, models: toLocalModels(parseModelNames(payload), { ...spec, baseUrl }, hardware) };
  }));
  const connected = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
  const responding = connected.find((candidate) => candidate.models.length > 0) ?? connected[0];
  if (responding) {
    return {
      id: spec.id,
      name: spec.name,
      status: 'connected',
      detail: responding.models.length > 0
        ? `Detected a local OpenAI-compatible model server on port ${responding.port}.`
        : `Port ${responding.port} responded, but returned no model IDs.`,
      models: responding.models,
      openAiCompatible: true,
    };
  }
  return {
    id: spec.id,
    name: spec.name,
    status: statusForFailures(errors),
    detail: errors.some((error) => error instanceof Error && error.name === 'TimeoutError')
      ? 'No response on the configured port, 1234, or 8080 within 900 ms.'
      : 'No browser-readable Magnitude model endpoint found on the configured port, 1234, or 8080.',
    models: [],
    openAiCompatible: true,
  };
}

export async function scanLocalEngines(options: { magnitudePort?: number; hardwarePreset?: HardwarePresetId } = {}): Promise<LocalModelFitScan> {
  const hardware = await getHardwareProfile(options.hardwarePreset);
  const scanTasks = [
    scanOllama(hardware),
    scanModelsApi(engineSpecs[1], hardware),
    scanModelsApi(engineSpecs[2], hardware),
    scanOpenCode(),
    scanModelsApi(engineSpecs[4], hardware),
    scanMagnitude(hardware, options.magnitudePort),
  ];
  const engines = await Promise.all(scanTasks);
  return { hardware, engines, scannedAt: new Date().toISOString() };
}

export function endpointForLocalModel(model: LocalModel): ApiEndpoint {
  return {
    id: crypto.randomUUID(),
    name: `${model.engineName} · ${model.id}`,
    baseUrl: model.baseUrl,
    apiKey: model.engineId === 'ollama' || model.engineId === 'lm-studio' || model.engineId === 'jan' || model.engineId === 'freellmapi' || model.engineId === 'magnitude'
      ? 'local'
      : '',
    model: model.id,
    maxTokens: model.maxTokens,
    supportsVision: false,
    roles: [...model.roles],
    enabled: true,
    createdAt: new Date().toISOString(),
  };
}

export function hardwareProfileLabel(hardware: HardwareProfile): string {
  const memory = hardware.deviceMemoryGb === null ? 'RAM unknown' : `~${hardware.deviceMemoryGb}GB+ RAM`;
  const vram = hardware.gpuMemoryGb && hardware.gpuMemoryGb > 0 ? ` · ${hardware.gpuMemoryGb}GB VRAM` : '';
  const cores = hardware.cores === null ? 'Cores unknown' : `${hardware.cores} Cores`;
  const source = hardware.source === 'native' ? ' · Native hardware' : hardware.source === 'manual' ? ' · Manual profile' : '';
  return `${cores} · ${memory}${vram} · ${hardware.gpuDetected ? 'GPU Detected' : 'GPU not detected'}${source}`;
}
