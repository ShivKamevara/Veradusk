export type ApiRole = 'creative' | 'fast_utility' | 'architect' | 'worker';

export interface ApiEndpoint {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens?: number;
  supportsVision?: boolean;
  roles: ApiRole[];
  enabled: boolean;
  createdAt: string;
}

export interface LocalUserProfile {
  id: string;
  displayName: string;
  persona: string;
  developerPreferences: string;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceProfile {
  voiceURI?: string;
  voiceName?: string;
  apiVoice?: string;
  pitch: number;
  rate: number;
}

export interface CharacterBookEntry {
  keys: string[];
  content: string;
  enabled: boolean;
  insertion_order: number;
  case_sensitive: boolean;
  name?: string;
  priority?: number;
  id?: number;
  comment?: string;
  selective?: boolean;
  secondary_keys?: string[];
  constant?: boolean;
  position?: 'before_char' | 'after_char';
  extensions?: Record<string, unknown>;
}

export interface CharacterBook {
  name?: string;
  description?: string;
  scan_depth?: number;
  token_budget?: number;
  recursive_scanning?: boolean;
  extensions?: Record<string, unknown>;
  entries: CharacterBookEntry[];
}

export interface CharacterCardV2 {
  spec: 'chara_card_v2';
  spec_version: '2.0';
  data: {
    name: string;
    description: string;
    personality: string;
    backstory?: string;
    scenario: string;
    first_mes: string;
    mes_example: string;
    creator_notes: string;
    system_prompt?: string;
    post_history_instructions?: string;
    alternate_greetings?: string[];
    character_book?: CharacterBook;
    tags?: string[];
    creator?: string;
    character_version?: string;
    extensions: Record<string, unknown>;
  };
}

export interface GraphEntity {
  id: string;
  name: string;
  entity_type: string;
  summary: string;
  attributes: Record<string, unknown>;
  valid_at: string;
  invalid_at: string | null;
}

export interface GraphEdge {
  id: string;
  source_id: string;
  target_id: string;
  relation: string;
  fact: string;
  valid_at: string;
  invalid_at: string | null;
  attributes: Record<string, unknown>;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'http' | 'sse' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  enabled: boolean;
  headers?: Record<string, string>;
}

export interface PortableSaveBundle {
  format: 'veradusk-portable-save';
  version: 1;
  exportedAt: string;
  kdf: 'PBKDF2-SHA-256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface Scene3DAsset {
  id: string;
  name: string;
  format: 'glb' | 'gltf';
  data: ArrayBuffer;
  createdAt: string;
  updatedAt: string;
  metadata: Record<string, unknown>;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  model?: string;
  characterId?: string;
  characterName?: string;
  kind?: 'dialogue' | 'narrator' | 'webcmd';
}
