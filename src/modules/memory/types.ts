export type MemoryStatus = 'active' | 'invalidated';

export interface EntityNode {
  id: string;
  name: string;
  aliases: string[];
  entityType: string;
  summary: string;
  attributes: Record<string, unknown>;
  validAt: string;
  invalidAt: string | null;
  valid_at: string;
  invalid_at: string | null;
  episodeIds: string[];
  createdAt: string;
  updatedAt: string;
  created_at: string;
  embedding: number[] | null;
  keywords: string[];
}

export interface EpisodicNode {
  id: string;
  workspaceId: string;
  characterId: string;
  kind: 'dialogue' | 'narrator' | 'manual' | 'summary';
  role: 'user' | 'assistant' | 'system';
  content: string;
  sourceMessageIds: string[];
  createdAt: string;
  created_at: string;
  source_episode_id: string | null;
  embedding: number[] | null;
  keywords: string[];
}

export interface FactEdge {
  id: string;
  sourceEntityId: string;
  targetEntityId: string;
  relation: string;
  fact: string;
  confidence: number;
  validAt: string;
  invalidAt: string | null;
  valid_at: string;
  invalid_at: string | null;
  invalidReason: string | null;
  episodeIds: string[];
  source_episode_id: string | null;
  attributes: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  created_at: string;
  embedding: number[] | null;
  keywords: string[];
}

export interface TemporalGraph {
  version: 1;
  workspaceId: string;
  characterId: string;
  entities: EntityNode[];
  episodes: EpisodicNode[];
  edges: FactEdge[];
  updatedAt: string;
}

export interface ExtractionInput {
  role?: 'user' | 'assistant' | 'system';
  content: string;
  messageId?: string;
  createdAt?: string;
  kind?: EpisodicNode['kind'];
}

export interface MemorySearchResult {
  entities: EntityNode[];
  edges: FactEdge[];
  episodes: EpisodicNode[];
  context: string;
}
