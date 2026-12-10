import { useEffect, useMemo, useState } from 'react';
import { Download, Plus, Search, X } from 'lucide-react';
import { addManualFact, exportGraphJson, invalidateFact, loadGraph } from './graphStore';
import { searchGraph } from './retrieval';
import type { TemporalGraph } from './types';

export interface MemoryGraphModalProps {
  isOpen: boolean;
  workspaceId: string;
  characterId: string;
  characterName?: string;
  onClose: () => void;
}

export function MemoryGraphModal({
  isOpen,
  workspaceId,
  characterId,
  characterName,
  onClose,
}: MemoryGraphModalProps) {
  const [graph, setGraph] = useState<TemporalGraph | null>(null);
  const [filter, setFilter] = useState<'active' | 'history'>('active');
  const [search, setSearch] = useState('');
  const [source, setSource] = useState(characterName ?? '');
  const [relation, setRelation] = useState('');
  const [target, setTarget] = useState('');
  const [fact, setFact] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setError('');
    void loadGraph(workspaceId, characterId)
      .then((loaded) => { if (active) setGraph(loaded); })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Could not load the encrypted memory graph.');
      });
    return () => { active = false; };
  }, [isOpen, workspaceId, characterId]);

  const results = useMemo(() => graph ? searchGraph(graph, search, 100) : null, [graph, search]);
  const visibleEdges = graph?.edges.filter((edge) =>
    filter === 'active' ? edge.invalidAt === null : edge.invalidAt !== null,
  ).filter((edge) => {
    if (!search.trim() || !graph) return true;
    const sourceName = graph.entities.find((entity) => entity.id === edge.sourceEntityId)?.name ?? '';
    const targetName = graph.entities.find((entity) => entity.id === edge.targetEntityId)?.name ?? '';
    const text = `${sourceName} ${edge.relation} ${targetName} ${edge.fact} ${edge.keywords.join(' ')}`.toLowerCase();
    return text.includes(search.trim().toLowerCase()) ||
      Boolean(results?.edges.some((item) => item.id === edge.id));
  }) ?? [];
  const graphNodes = graph?.entities.filter((entity) =>
    visibleEdges.some((edge) => edge.sourceEntityId === entity.id || edge.targetEntityId === entity.id),
  ) ?? [];
  const graphPositions = new Map(graphNodes.map((entity, index) => {
    const angle = graphNodes.length === 1 ? 0 : (2 * Math.PI * index) / graphNodes.length - Math.PI / 2;
    const radius = Math.min(132, Math.max(42, graphNodes.length * 12));
    return [entity.id, {
      x: 360 + Math.cos(angle) * radius,
      y: 145 + Math.sin(angle) * radius,
    }] as const;
  }));

  async function refresh(): Promise<void> {
    setGraph(await loadGraph(workspaceId, characterId));
  }

  async function addFact(): Promise<void> {
    if (!graph) return;
    setBusy(true);
    setError('');
    try {
      setGraph(await addManualFact(graph, source, relation, target, fact));
      setRelation('');
      setTarget('');
      setFact('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not add the fact.');
    } finally {
      setBusy(false);
    }
  }

  async function invalidate(edgeId: string): Promise<void> {
    if (!graph) return;
    setBusy(true);
    setError('');
    try {
      setGraph(await invalidateFact(graph, edgeId, 'Invalidated from memory graph'));
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not invalidate the fact.');
    } finally {
      setBusy(false);
    }
  }

  function exportJson(): void {
    if (!graph) return;
    const blob = new Blob([exportGraphJson(graph)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `memory-${characterId || 'workspace'}-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  if (!isOpen) return null;
  const entityName = (id: string): string => graph?.entities.find((entity) => entity.id === id)?.name ?? id;

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-black/80 p-3 backdrop-blur-sm sm:p-5" role="dialog" aria-modal="true" aria-labelledby="memory-graph-title">
      <div className="mx-auto flex min-h-full max-w-5xl items-start justify-center py-4">
        <div className="w-full rounded-2xl border border-line bg-panel shadow-2xl">
          <div className="flex items-center border-b border-line px-5 py-4">
            <div>
              <h2 id="memory-graph-title" className="text-sm font-semibold text-white">Temporal Memory Graph</h2>
              <p className="mt-1 text-xs text-slate-500">{characterName ?? characterId} · encrypted local graph</p>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <button type="button" onClick={exportJson} className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-slate-300 hover:border-accent/40"><Download size={14} />Export JSON</button>
              <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close memory graph"><X size={18} /></button>
            </div>
          </div>

          <div className="grid gap-4 p-4 md:grid-cols-[minmax(0,1fr)_280px]">
            <div className="min-w-0">
              <div className="mb-3 flex flex-wrap gap-2">
                {(['active', 'history'] as const).map((item) => (
                  <button key={item} type="button" onClick={() => setFilter(item)} className={`rounded-lg px-3 py-1.5 text-xs ${filter === item ? 'bg-accent text-white' : 'border border-line text-slate-400'}`}>
                    {item === 'active' ? 'Active' : 'History'}
                  </button>
                ))}
                <label className="relative ml-auto min-w-48 flex-1 md:max-w-xs">
                  <Search className="absolute left-3 top-2.5 text-slate-500" size={14} />
                  <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search facts, entities…" className="w-full rounded-lg border border-line bg-black/20 py-2 pl-9 pr-3 text-xs text-white outline-none focus:border-accent/50" />
                </label>
              </div>

              <div className="mb-3 overflow-hidden rounded-xl border border-line bg-black/15">
                {graphNodes.length === 0 ? (
                  <div className="grid h-44 place-items-center text-xs text-slate-600">Add or extract facts to visualize graph connections.</div>
                ) : (
                  <svg viewBox="0 0 720 290" role="img" aria-label="Memory graph entity and fact connections" className="h-52 w-full">
                    <defs>
                      <marker id="memory-edge-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
                        <path d="M0,0 L0,6 L7,3 z" fill="#8b7cf6" />
                      </marker>
                    </defs>
                    {visibleEdges.map((edge) => {
                      const source = graphPositions.get(edge.sourceEntityId);
                      const target = graphPositions.get(edge.targetEntityId);
                      if (!source || !target) return null;
                      return <line key={edge.id} x1={source.x} y1={source.y} x2={target.x} y2={target.y} stroke="#8b7cf6" strokeOpacity="0.55" strokeWidth="1.5" markerEnd="url(#memory-edge-arrow)" />;
                    })}
                    {graphNodes.map((entity) => {
                      const position = graphPositions.get(entity.id);
                      if (!position) return null;
                      return (
                        <g key={entity.id}>
                          <title>{entity.name}: {entity.summary || entity.entityType}</title>
                          <circle cx={position.x} cy={position.y} r="23" fill="#27243c" stroke="#8b7cf6" strokeWidth="1.5" />
                          <text x={position.x} y={position.y + 38} textAnchor="middle" fill="#d1d5db" fontSize="11">{entity.name.slice(0, 24)}</text>
                        </g>
                      );
                    })}
                  </svg>
                )}
              </div>

              <div className="max-h-[520px] space-y-2 overflow-y-auto">
                {visibleEdges.map((edge) => (
                  <article key={edge.id} className="rounded-xl border border-line bg-black/10 p-3">
                    <div className="flex gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-slate-200"><span className="font-medium text-white">{entityName(edge.sourceEntityId)}</span> <span className="text-accent">{edge.relation}</span> <span className="font-medium text-white">{entityName(edge.targetEntityId)}</span></p>
                        <p className="mt-1 text-xs leading-relaxed text-slate-400">{edge.fact}</p>
                        <p className="mt-2 text-[10px] text-slate-600">{new Date(edge.validAt).toLocaleString()} · confidence {Math.round(edge.confidence * 100)}%</p>
                        {edge.invalidAt && <p className="mt-1 text-[10px] text-rose-400">Invalidated {new Date(edge.invalidAt).toLocaleString()} · {edge.invalidReason}</p>}
                      </div>
                      {edge.invalidAt === null && <button type="button" disabled={busy} onClick={() => void invalidate(edge.id)} className="self-start rounded-md border border-rose-500/20 px-2 py-1 text-[10px] text-rose-300 hover:bg-rose-500/10">Invalidate</button>}
                    </div>
                  </article>
                ))}
                {!visibleEdges.length && <div className="rounded-xl border border-dashed border-line p-8 text-center text-xs text-slate-500">No {filter} facts found.</div>}
              </div>
            </div>

            <aside className="rounded-xl border border-line bg-black/10 p-3">
              <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold text-slate-300"><Plus size={14} />Add fact</h3>
              <div className="space-y-2">
                <input value={source} onChange={(event) => setSource(event.target.value)} placeholder="Source" className="w-full rounded-lg border border-line bg-panel px-3 py-2 text-xs text-white" />
                <input value={relation} onChange={(event) => setRelation(event.target.value)} placeholder="Relation (e.g. knows)" className="w-full rounded-lg border border-line bg-panel px-3 py-2 text-xs text-white" />
                <input value={target} onChange={(event) => setTarget(event.target.value)} placeholder="Target" className="w-full rounded-lg border border-line bg-panel px-3 py-2 text-xs text-white" />
                <textarea value={fact} onChange={(event) => setFact(event.target.value)} placeholder="Fact statement" rows={4} className="w-full resize-none rounded-lg border border-line bg-panel px-3 py-2 text-xs text-white" />
                {error && <p className="text-xs text-rose-400">{error}</p>}
                <button type="button" disabled={busy} onClick={() => void addFact()} className="w-full rounded-lg bg-accent px-3 py-2 text-xs font-medium text-white disabled:opacity-50">Save fact</button>
              </div>
              <div className="mt-4 border-t border-line pt-3 text-[10px] leading-relaxed text-slate-500">
                {graph?.entities.length ?? 0} entities · {graph?.edges.length ?? 0} facts · {graph?.episodes.length ?? 0} episodes
              </div>
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
}

export default MemoryGraphModal;
