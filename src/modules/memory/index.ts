export * from './types';
export {
  graphStorageKey,
  normalizeGraph,
  loadGraph,
  saveGraph,
  addManualFact,
  invalidateFact,
  exportGraphJson,
  TemporalGraphStore,
} from './graphStore';
export {
  retrieveContext,
  retrieveMemoryContext,
  searchGraph,
} from './retrieval';
export {
  TemporalMemoryExtractor,
  extractionSchema,
  type ExtractionOptions,
} from './extractor';
export { MemoryGraphModal, type MemoryGraphModalProps } from './MemoryGraphModal';

import { TemporalMemoryExtractor, type ExtractionOptions } from './extractor';
import type { ExtractionInput, TemporalGraph } from './types';
import { loadGraph, saveGraph } from './graphStore';
import { retrieveContext } from './retrieval';

const temporalMemoryExtractor = new TemporalMemoryExtractor();

export function enqueueExtraction(
  input: ExtractionInput | ExtractionInput[],
  options: ExtractionOptions,
): void {
  const inputs = Array.isArray(input) ? input : [input];
  inputs.forEach((item) => temporalMemoryExtractor.enqueue(item, options));
}

export function cancelExtraction(workspaceId: string, characterId: string): void {
  temporalMemoryExtractor.cancel(workspaceId, characterId);
}

export async function loadTemporalGraph(workspaceId: string, characterId: string): Promise<TemporalGraph> {
  return loadGraph(workspaceId, characterId);
}

export async function getMemoryContext(
  workspaceId: string,
  characterId: string,
  query: string,
  limit = 12,
) {
  const graph = await loadGraph(workspaceId, characterId);
  return retrieveContext(graph, query, limit);
}

export const enqueueMemoryExtraction = enqueueExtraction;
export const loadMemoryGraph = loadTemporalGraph;
export const saveMemoryGraph = saveGraph;
