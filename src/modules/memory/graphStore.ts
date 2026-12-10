import { cryptoVault } from '../../core/cryptoVault';
import type { EntityNode, EpisodicNode, FactEdge, TemporalGraph } from './types';

export function graphStorageKey(workspaceId: string, characterId: string): string {
  return `memory:temporal:${encodeURIComponent(workspaceId)}:${encodeURIComponent(characterId)}`;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim().slice(0, 20_000) : fallback;
}

function safeDate(value: unknown, fallback = new Date().toISOString(), allowNull = false): string | null {
  if (allowNull && value == null) return null;
  const date = text(value);
  return date && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : fallback;
}

function id(value: unknown, prefix: string): string {
  const candidate = text(value);
  return candidate ? candidate.slice(0, 200) : `${prefix}-${crypto.randomUUID()}`;
}

function embedding(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const result = value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item)).slice(0, 4_096);
  return result.length > 0 ? result : null;
}

export function normalizeKeywords(value: unknown, fallbackText: string): string[] {
  const provided = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim())
    : [];
  const derived = fallbackText.toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? [];
  return [...new Set([...provided, ...derived].filter(Boolean))].slice(0, 100);
}

export function normalizeGraph(raw: unknown, workspaceId: string, characterId: string): TemporalGraph {
  const root = record(raw);
  const now = new Date().toISOString();
  const entities: EntityNode[] = Array.isArray(root.entities) ? root.entities.flatMap((item): EntityNode[] => {
    const value = record(item);
    const name = text(value.name);
    if (!name) return [];
    const validAt = safeDate(value.validAt ?? value.valid_at, now) ?? now;
    const invalidRaw = value.invalidAt ?? value.invalid_at;
    const invalidAt = typeof invalidRaw === 'string' && Number.isFinite(Date.parse(invalidRaw))
      ? new Date(invalidRaw).toISOString()
      : null;
    const aliases = Array.isArray(value.aliases)
      ? value.aliases.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean).slice(0, 30)
      : [];
    const entityType = text(value.entityType ?? value.entity_type, 'other').slice(0, 100);
    const summary = text(value.summary).slice(0, 5_000);
    const createdAt = safeDate(value.createdAt ?? value.created_at, validAt) ?? validAt;
    return [{
      id: id(value.id, 'entity'), name: name.slice(0, 500),
      aliases, entityType, summary,
      attributes: typeof value.attributes === 'object' && value.attributes !== null ? value.attributes as Record<string, unknown> : {},
      validAt, invalidAt, valid_at: validAt, invalid_at: invalidAt,
      episodeIds: (() => {
        const rawEpisodeIds: unknown = value.episodeIds ?? value.episode_ids;
        return Array.isArray(rawEpisodeIds)
          ? rawEpisodeIds.filter((x): x is string => typeof x === 'string').slice(0, 100)
          : [];
      })(),
      createdAt, created_at: createdAt,
      updatedAt: safeDate(value.updatedAt, now) ?? now,
      embedding: embedding(value.embedding),
      keywords: normalizeKeywords(value.keywords, `${name} ${entityType} ${summary} ${aliases.join(' ')}`),
    }];
  }) : [];

  const episodes: EpisodicNode[] = Array.isArray(root.episodes) ? root.episodes.flatMap((item): EpisodicNode[] => {
    const value = record(item);
    const content = text(value.content);
    if (!content) return [];
    const createdAt = safeDate(value.createdAt ?? value.created_at, now) ?? now;
    const kind = ['dialogue', 'narrator', 'manual', 'summary'].includes(text(value.kind)) ? text(value.kind) as EpisodicNode['kind'] : 'dialogue';
    const role = value.role === 'assistant' || value.role === 'system' ? value.role : 'user';
    const episodeId = id(value.id, 'episode');
    const sourceMessageIds = Array.isArray(value.sourceMessageIds)
      ? value.sourceMessageIds.filter((x): x is string => typeof x === 'string').slice(0, 100)
      : [];
    return [{
      id: episodeId, workspaceId: text(value.workspaceId, workspaceId), characterId: text(value.characterId, characterId),
      kind, role, content, createdAt,
      created_at: createdAt,
      sourceMessageIds,
      source_episode_id: text(value.source_episode_id) || sourceMessageIds[0] || episodeId,
      embedding: embedding(value.embedding),
      keywords: normalizeKeywords(value.keywords, content),
    }];
  }) : [];

  const edges: FactEdge[] = Array.isArray(root.edges) ? root.edges.flatMap((item): FactEdge[] => {
    const value = record(item);
    const fact = text(value.fact);
    const sourceEntityId = text(value.sourceEntityId ?? value.source_id);
    const targetEntityId = text(value.targetEntityId ?? value.target_id);
    if (!fact || !sourceEntityId || !targetEntityId) return [];
    const validAt = safeDate(value.validAt ?? value.valid_at, now) ?? now;
    const invalidRaw = value.invalidAt ?? value.invalid_at;
    const invalidAt = typeof invalidRaw === 'string' && Number.isFinite(Date.parse(invalidRaw)) ? new Date(invalidRaw).toISOString() : null;
    const episodeIds = Array.isArray(value.episodeIds)
      ? value.episodeIds.filter((x): x is string => typeof x === 'string').slice(0, 100)
      : [];
    const createdAt = safeDate(value.createdAt ?? value.created_at, validAt) ?? validAt;
    return [{
      id: id(value.id, 'fact'), sourceEntityId, targetEntityId, relation: text(value.relation, 'related_to').slice(0, 200),
      fact: fact.slice(0, 5_000), confidence: typeof value.confidence === 'number' ? Math.max(0, Math.min(1, value.confidence)) : 0.8,
      validAt, invalidAt, valid_at: validAt, invalid_at: invalidAt,
      invalidReason: typeof value.invalidReason === 'string' ? value.invalidReason.slice(0, 500) : null,
      episodeIds,
      source_episode_id: text(value.source_episode_id) || episodeIds[0] || null,
      attributes: typeof value.attributes === 'object' && value.attributes !== null ? value.attributes as Record<string, unknown> : {},
      createdAt, created_at: createdAt,
      updatedAt: safeDate(value.updatedAt, now) ?? now,
      embedding: embedding(value.embedding),
      keywords: normalizeKeywords(value.keywords, fact),
    }];
  }) : [];

  return {
    version: 1, workspaceId: text(root.workspaceId, workspaceId), characterId: text(root.characterId, characterId),
    entities, episodes, edges, updatedAt: safeDate(root.updatedAt, now) ?? now,
  };
}

export async function loadGraph(workspaceId: string, characterId: string): Promise<TemporalGraph> {
  const now = new Date().toISOString();
  const key = graphStorageKey(workspaceId, characterId);
  const raw = await cryptoVault.get<unknown>(key);
  return raw ? normalizeGraph(raw, workspaceId, characterId) : {
    version: 1, workspaceId, characterId, entities: [], episodes: [], edges: [], updatedAt: now,
  };
}

export async function saveGraph(graph: TemporalGraph): Promise<void> {
  const normalized = normalizeGraph(graph, graph.workspaceId, graph.characterId);
  normalized.updatedAt = new Date().toISOString();
  await cryptoVault.set(graphStorageKey(normalized.workspaceId, normalized.characterId), normalized);
}

export async function addManualFact(
  graph: TemporalGraph,
  sourceName: string,
  relation: string,
  targetName: string,
  fact: string,
): Promise<TemporalGraph> {
  const now = new Date().toISOString();
  const findOrCreate = (name: string, type = 'person'): EntityNode => {
    const clean = name.trim().slice(0, 500);
    const found = graph.entities.find((entity) => entity.name.toLowerCase() === clean.toLowerCase() || entity.aliases.some((alias) => alias.toLowerCase() === clean.toLowerCase()));
    if (found) return found;
    const entity: EntityNode = {
      id: crypto.randomUUID(), name: clean, aliases: [], entityType: type, summary: '', attributes: {},
      validAt: now, invalidAt: null, valid_at: now, invalid_at: null, episodeIds: [],
      createdAt: now, created_at: now, updatedAt: now, embedding: null, keywords: normalizeKeywords([], clean),
    };
    graph.entities.push(entity);
    return entity;
  };
  if (!sourceName.trim() || !relation.trim() || !targetName.trim() || !fact.trim()) throw new Error('Source, relation, target, and fact are required.');
  const source = findOrCreate(sourceName);
  const target = findOrCreate(targetName);
  const edge: FactEdge = {
    id: crypto.randomUUID(), sourceEntityId: source.id, targetEntityId: target.id,
    relation: relation.trim().slice(0, 200), fact: fact.trim().slice(0, 5_000), confidence: 1,
    validAt: now, invalidAt: null, valid_at: now, invalid_at: null, invalidReason: null,
    episodeIds: [], source_episode_id: null, attributes: { origin: 'manual' },
    createdAt: now, created_at: now, updatedAt: now, embedding: null,
    keywords: normalizeKeywords([], fact),
  };
  graph.edges.push(edge);
  graph.updatedAt = now;
  await saveGraph(graph);
  return graph;
}

export async function invalidateFact(
  graph: TemporalGraph,
  edgeId: string,
  reason = 'Manually invalidated',
): Promise<TemporalGraph> {
  const edge = graph.edges.find((item) => item.id === edgeId);
  if (!edge) throw new Error('Fact not found.');
  const now = new Date().toISOString();
  edge.invalidAt = now;
  edge.invalid_at = now;
  edge.invalidReason = reason.trim().slice(0, 500) || 'Invalidated';
  edge.updatedAt = now;
  graph.updatedAt = now;
  await saveGraph(graph);
  return graph;
}

export function exportGraphJson(graph: TemporalGraph): string {
  return JSON.stringify(normalizeGraph(graph, graph.workspaceId, graph.characterId), null, 2);
}

export class TemporalGraphStore {
  constructor(private readonly workspaceId: string, private readonly characterId: string) {}

  load(): Promise<TemporalGraph> {
    return loadGraph(this.workspaceId, this.characterId);
  }

  save(graph: TemporalGraph): Promise<void> {
    return saveGraph(graph);
  }

  addFact(sourceName: string, relation: string, targetName: string, fact: string): Promise<TemporalGraph> {
    return loadGraph(this.workspaceId, this.characterId).then((graph) =>
      addManualFact(graph, sourceName, relation, targetName, fact),
    );
  }

  invalidate(edgeId: string, reason?: string): Promise<TemporalGraph> {
    return loadGraph(this.workspaceId, this.characterId).then((graph) => invalidateFact(graph, edgeId, reason));
  }

  exportJson(graph: TemporalGraph): string {
    return exportGraphJson(graph);
  }
}
