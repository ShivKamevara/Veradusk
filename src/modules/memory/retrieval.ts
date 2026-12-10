import type { MemorySearchResult, TemporalGraph } from './types';

function terms(value: string): string[] {
  return value.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, ' ').split(/\s+/).filter((term) => term.length >= 2);
}

function bm25(query: string, documents: string[]): number[] {
  const queryTerms = [...new Set(terms(query))];
  const tokenized = documents.map(terms);
  const avgLength = tokenized.reduce((sum, item) => sum + item.length, 0) / Math.max(1, tokenized.length);
  return tokenized.map((document) => {
    const frequencies = new Map<string, number>();
    document.forEach((term) => frequencies.set(term, (frequencies.get(term) ?? 0) + 1));
    let score = 0;
    queryTerms.forEach((term) => {
      const frequency = frequencies.get(term) ?? 0;
      if (!frequency) return;
      const containing = tokenized.filter((item) => item.includes(term)).length;
      const idf = Math.log(1 + (tokenized.length - containing + 0.5) / (containing + 0.5));
      const normalization = frequency + 1.2 * (1 - 0.75 + 0.75 * document.length / Math.max(1, avgLength));
      score += idf * ((frequency * 2.2) / normalization);
    });
    return score;
  });
}

export function retrieveContext(
  graph: TemporalGraph,
  query: string,
  limit = 12,
): MemorySearchResult {
  const activeEdges = graph.edges.filter((edge) => edge.invalidAt === null);
  const edgeDocuments = activeEdges.map((edge) => {
    const source = graph.entities.find((entity) => entity.id === edge.sourceEntityId)?.name ?? '';
    const target = graph.entities.find((entity) => entity.id === edge.targetEntityId)?.name ?? '';
    return `${source} ${edge.relation} ${target} ${edge.fact} ${edge.keywords.join(' ')}`;
  });
  const edgeScores = bm25(query, edgeDocuments);
  const rankedEdges = activeEdges
    .map((edge, index) => ({ edge, score: edgeScores[index] }))
    .sort((a, b) => b.score - a.score || b.edge.updatedAt.localeCompare(a.edge.updatedAt))
    .slice(0, Math.max(1, limit))
    .map((item) => item.edge);

  const episodeScores = bm25(query, graph.episodes.map((episode) => `${episode.content} ${episode.keywords.join(' ')}`));
  const rankedEpisodes = graph.episodes
    .map((episode, index) => ({ episode, score: episodeScores[index] }))
    .sort((a, b) => b.score - a.score || b.episode.createdAt.localeCompare(a.episode.createdAt))
    .slice(0, Math.min(4, limit))
    .map((item) => item.episode);

  const seedEntityIds = new Set<string>();
  rankedEdges.forEach((edge) => { seedEntityIds.add(edge.sourceEntityId); seedEntityIds.add(edge.targetEntityId); });
  const entityScores = bm25(query, graph.entities.map((entity) => `${entity.name} ${entity.aliases.join(' ')} ${entity.entityType} ${entity.summary} ${entity.keywords.join(' ')}`));
  graph.entities.forEach((entity, index) => {
    if (entity.invalidAt === null && entityScores[index] > 0) seedEntityIds.add(entity.id);
  });

  const twoHopIds = new Set(seedEntityIds);
  activeEdges.forEach((edge) => {
    if (seedEntityIds.has(edge.sourceEntityId) || seedEntityIds.has(edge.targetEntityId)) {
      twoHopIds.add(edge.sourceEntityId);
      twoHopIds.add(edge.targetEntityId);
    }
  });
  const entities = graph.entities.filter((entity) => entity.invalidAt === null && twoHopIds.has(entity.id)).slice(0, limit);

  const entityName = (id: string): string => graph.entities.find((entity) => entity.id === id)?.name ?? id;
  const factLines = rankedEdges.map((edge) => `- ${entityName(edge.sourceEntityId)} ${edge.relation} ${entityName(edge.targetEntityId)}: ${edge.fact}`);
  const episodeLines = rankedEpisodes.filter((episode) => episode.content.trim()).map((episode) => `- [${episode.createdAt}] ${episode.content.slice(0, 800)}`);
  const context = [
    factLines.length ? `Active temporal facts:\n${factLines.join('\n')}` : '',
    episodeLines.length ? `Relevant episodes:\n${episodeLines.join('\n')}` : '',
  ].filter(Boolean).join('\n\n');

  return { entities, edges: rankedEdges, episodes: rankedEpisodes, context };
}

export async function retrieveMemoryContext(
  graph: TemporalGraph,
  query: string,
  limit = 12,
): Promise<MemorySearchResult> {
  return retrieveContext(graph, query, limit);
}

export function searchGraph(graph: TemporalGraph, query: string, limit = 12): MemorySearchResult {
  return retrieveContext(graph, query, limit);
}
