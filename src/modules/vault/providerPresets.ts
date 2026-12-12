import type { ApiRole } from '../../types';

export interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  signupUrl: string;
  roles: ApiRole[];
  local: boolean;
  apiKey: string;
}

const allRoles: ApiRole[] = ['creative', 'fast_utility', 'architect', 'worker'];

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'opencode-zen',
    name: 'OpenCode Zen (Free)',
    baseUrl: 'https://opencode.ai/zen/v1',
    model: 'opencode/big-pickle',
    signupUrl: 'https://opencode.ai/zen',
    roles: [...allRoles],
    local: false,
    apiKey: '',
  },
  {
    id: 'openrouter-free',
    name: 'OpenRouter (Free Router)',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/free',
    signupUrl: 'https://openrouter.ai/keys',
    roles: [...allRoles],
    local: false,
    apiKey: '',
  },
  {
    id: 'groq-free',
    name: 'Groq (Free Fast Tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    signupUrl: 'https://console.groq.com/keys',
    roles: ['creative', 'fast_utility'],
    local: false,
    apiKey: '',
  },
  {
    id: 'cerebras-free',
    name: 'Cerebras (Free Tier)',
    baseUrl: 'https://api.cerebras.ai/v1',
    model: 'llama-3.3-70b',
    signupUrl: 'https://cloud.cerebras.ai',
    roles: ['creative', 'fast_utility'],
    local: false,
    apiKey: '',
  },
  {
    id: 'google-ai-studio',
    name: 'Google AI Studio (Free)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    signupUrl: 'https://aistudio.google.com/apikey',
    roles: [...allRoles],
    local: false,
    apiKey: '',
  },
  {
    id: 'nvidia-nim',
    name: 'NVIDIA NIM (Free Credits)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    model: 'meta/llama-3.3-70b-instruct',
    signupUrl: 'https://build.nvidia.com',
    roles: [...allRoles],
    local: false,
    apiKey: '',
  },
  {
    id: 'ollama',
    name: 'Local Ollama (No Key)',
    baseUrl: 'http://localhost:11434/v1',
    model: '',
    signupUrl: 'https://ollama.com/download',
    roles: [...allRoles],
    local: true,
    apiKey: 'local',
  },
  {
    id: 'lm-studio-jan',
    name: 'Local LM Studio / Jan (No Key)',
    baseUrl: 'http://localhost:1234/v1',
    model: '',
    signupUrl: 'https://lmstudio.ai/',
    roles: [...allRoles],
    local: true,
    apiKey: 'local',
  },
  {
    id: 'freellmapi',
    name: 'FreeLLMAPI Router (Local localhost:3001)',
    baseUrl: 'http://localhost:3001/v1',
    model: '',
    signupUrl: 'https://github.com/tashfeenahmed/freellmapi',
    roles: [...allRoles],
    local: true,
    apiKey: 'local',
  },
  {
    id: 'magnitude',
    name: 'Magnitude (Local Server)',
    baseUrl: 'http://localhost:8080/v1',
    model: '',
    signupUrl: 'https://magnitude.dev',
    roles: [...allRoles],
    local: true,
    apiKey: 'local',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    signupUrl: 'https://platform.deepseek.com/api_keys',
    roles: ['creative', 'architect', 'worker'],
    local: false,
    apiKey: '',
  },
  {
    id: 'tinfoil-tee',
    name: 'Tinfoil TEE',
    baseUrl: 'https://inference.tinfoil.sh/v1',
    model: 'llama3-3-70b',
    signupUrl: 'https://tinfoil.sh/',
    roles: ['creative', 'fast_utility'],
    local: false,
    apiKey: '',
  },
];
