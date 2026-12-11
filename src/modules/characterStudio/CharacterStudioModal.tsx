import { useEffect, useMemo, useRef, useState } from 'react';
import { FileImage, FileJson, Plus, Save, Sparkles, Trash2, Upload, Volume2, WandSparkles, X } from 'lucide-react';
import type { CharacterBookEntry, CharacterCardV2, VoiceProfile } from '../../types';
import { voiceEngine } from '../roleplay/voiceEngine';
import {
  blobToDataUrl,
  compressAvatar,
  createLorebookEntry,
  exportCharacterCardJson,
  exportCharacterCardPng,
  importCharacterCardJson,
  importCharacterCardPng,
  parseCharacterCard,
} from './cardCodec';
import {
  applyContradictionFix,
  type ContradictionIssue,
  enhanceExamples,
  generateCharacterCard,
  generateExampleExchanges,
  generateSampleReply,
  scrubContradictions,
} from './aiArchitect';

type StudioTab = 'manual' | 'architect';
const starters = [
  ['neon-fixer.json', 'Mara Vex · Cyberpunk fixer'],
  ['dungeon-party.json', 'The Lantern Company · 3-character party'],
  ['sherlock-holmes.json', 'Sherlock Holmes · Public-domain detective'],
  ['starship-ai.json', 'ORIEL · Starship AI'],
  ['senior-architect.json', 'Morgan Vale · Rust / TypeScript architect'],
] as const;

interface CharacterStudioModalProps {
  isOpen: boolean;
  character: CharacterCardV2;
  onClose: () => void;
  onSave: (character: CharacterCardV2, relatedCharacters?: CharacterCardV2[]) => Promise<void>;
  onDelete: (character: CharacterCardV2) => Promise<void>;
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function dataUrlToPng(dataUrl: string): Promise<ArrayBuffer> {
  const response = await fetch(dataUrl);
  const image = await createImageBitmap(await response.blob());
  try {
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Your browser could not create an image canvas.');
    context.drawImage(image, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not export the character image.')), 'image/png');
    });
    return png.arrayBuffer();
  } finally {
    image.close();
  }
}

function getAvatar(card: CharacterCardV2): string {
  const avatar = card.data.extensions.avatarDataUrl;
  return typeof avatar === 'string' ? avatar : '';
}

function getCharacterVoice(card: CharacterCardV2): VoiceProfile {
  const voice = card.data.extensions.voice;
  if (!voice || typeof voice !== 'object' || Array.isArray(voice)) {
    return { voiceURI: '', voiceName: '', pitch: 1, rate: 1 };
  }
  const saved = voice as Partial<VoiceProfile>;
  return {
    voiceURI: typeof saved.voiceURI === 'string' ? saved.voiceURI : '',
    voiceName: typeof saved.voiceName === 'string' ? saved.voiceName : '',
    pitch: typeof saved.pitch === 'number' && Number.isFinite(saved.pitch) ? saved.pitch : 1,
    rate: typeof saved.rate === 'number' && Number.isFinite(saved.rate) ? saved.rate : 1,
  };
}

export function CharacterStudioModal({ isOpen, character, onClose, onSave, onDelete }: CharacterStudioModalProps) {
  const [card, setCard] = useState(character);
  const [tab, setTab] = useState<StudioTab>('manual');
  const [concept, setConcept] = useState('');
  const [samplePrompt, setSamplePrompt] = useState('');
  const [sampleReply, setSampleReply] = useState('');
  const [relatedCharacters, setRelatedCharacters] = useState<CharacterCardV2[]>([]);
  const [issues, setIssues] = useState<ContradictionIssue[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const saveLock = useRef(false);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    if (isOpen) {
      setCard(structuredClone(character));
      setTab('manual');
      setConcept('');
      setRelatedCharacters([]);
      setIssues([]);
      setNotice('');
      setError('');
    }
  }, [character, isOpen]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const refreshVoices = () => setAvailableVoices(voiceEngine.getBrowserVoices());
    refreshVoices();
    void voiceEngine.loadBrowserVoices().then(setAvailableVoices);
    window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', refreshVoices);
  }, [isOpen]);

  useEffect(() => {
    const savedVoice = card.data.extensions.voice;
    if (
      !isOpen ||
      availableVoices.length === 0 ||
      getCharacterVoice(card).voiceURI ||
      (typeof savedVoice === 'object' && savedVoice !== null && !Array.isArray(savedVoice) && 'voiceURI' in savedVoice)
    ) return;
    const profileText = `${card.data.name} ${card.data.description} ${card.data.personality} ${card.data.backstory ?? ''}`;
    const female = /\b(?:she|her|hers|woman|girl|lady|female|feminine)\b/i.test(profileText);
    const male = /\b(?:he|him|his|man|boy|gentleman|male|masculine)\b/i.test(profileText);
    const names = female
      ? /\b(?:zira|aria|jenny|samantha|google uk english female)\b/i
      : male
        ? /\b(?:david|guy|ryan|alex|google uk english male)\b/i
        : null;
    const preferred = names ? availableVoices.find((voice) => names.test(voice.name)) : undefined;
    const gendered = female
      ? availableVoices.find((candidate) => /\b(?:female|woman|girl)\b/i.test(candidate.name))
      : male
        ? availableVoices.find((candidate) => /\b(?:male|man)\b/i.test(candidate.name))
        : undefined;
    const voice = preferred ?? gendered ?? availableVoices.find((candidate) => candidate.lang.toLowerCase().startsWith('en')) ?? availableVoices[0];
    if (!voice) return;
    setCard((current) => ({
      ...current,
      data: {
        ...current.data,
        extensions: {
          ...current.data.extensions,
          voice: { ...getCharacterVoice(current), voiceURI: voice.voiceURI, voiceName: voice.name },
        },
      },
    }));
  }, [availableVoices, card, isOpen]);

  const filteredStarters = useMemo(() => starters, []);

  if (!isOpen) return null;

  function updateData<K extends keyof CharacterCardV2['data']>(key: K, value: CharacterCardV2['data'][K]) {
    setCard((current) => ({ ...current, data: { ...current.data, [key]: value } }));
  }

  function updateLoreEntry(index: number, entry: CharacterBookEntry) {
    const entries = [...(card.data.character_book?.entries ?? [])];
    entries[index] = entry;
    updateData('character_book', { ...(card.data.character_book ?? { entries: [] }), entries });
  }

  async function loadStarter(filename: string) {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/starter-characters/${filename}`);
      if (!response.ok) throw new Error(`Unable to load starter character (HTTP ${response.status}).`);
      const starter = parseCharacterCard(await response.json() as unknown);
      const members = starter.data.extensions.group_members;
      const related = Array.isArray(members) ? members.map(parseCharacterCard) : [];
      setCard(starter);
      setRelatedCharacters(related);
      setNotice(related.length ? `Loaded starter preset and ${related.length} group members.` : 'Starter character loaded.');
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load starter character.');
    } finally {
      setBusy(false);
    }
  }

  async function importFile(file: File) {
    setBusy(true);
    setError('');
    try {
      let imported: CharacterCardV2;
      if (file.type === 'image/png' || file.name.toLowerCase().endsWith('.png')) {
        imported = importCharacterCardPng(await file.arrayBuffer());
        const avatarBlob = await compressAvatar(file);
        imported.data.extensions.avatarDataUrl = await blobToDataUrl(avatarBlob);
      } else {
        imported = importCharacterCardJson(await file.text());
      }
      const members = imported.data.extensions.group_members;
      setCard(imported);
      setRelatedCharacters(Array.isArray(members) ? members.map(parseCharacterCard) : []);
      setNotice(`Imported ${imported.data.name}.`);
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : 'Unable to import character file.');
    } finally {
      setBusy(false);
    }
  }

  async function addAvatar(file: File) {
    setBusy(true);
    setError('');
    try {
      const compressed = await compressAvatar(file);
      updateData('extensions', { ...card.data.extensions, avatarDataUrl: await blobToDataUrl(compressed), avatarMimeType: 'image/webp' });
      setNotice('Avatar compressed to 512×512 WebP.');
    } catch (avatarError) {
      setError(avatarError instanceof Error ? avatarError.message : 'Unable to process avatar image.');
    } finally {
      setBusy(false);
    }
  }

  async function saveCard() {
    if (saveLock.current) return;
    saveLock.current = true;
    setIsSaving(true);
    setBusy(true);
    setError('');
    try {
      await onSave(parseCharacterCard(card), relatedCharacters);
      setNotice('Character card saved in the encrypted local vault.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save character card.');
    } finally {
      saveLock.current = false;
      setIsSaving(false);
      setBusy(false);
    }
  }

  async function deleteCard() {
    if (busy || typeof character.data.extensions.localId !== 'string') return;
    if (!window.confirm(`Delete "${character.data.name}" from your local character library?`)) return;
    setBusy(true);
    setError('');
    try {
      await onDelete(character);
      onClose();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Unable to delete character.');
    } finally {
      setBusy(false);
    }
  }

  async function previewCharacterVoice() {
    const voice = getCharacterVoice(card);
    try {
      if (!('speechSynthesis' in window)) throw new Error('Browser speech synthesis is unavailable.');
      window.speechSynthesis.cancel();
      await voiceEngine.speak('Hello. I am ready to begin our scene.', 'browser', voice);
      setError('');
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : 'Unable to preview this voice.');
    }
  }

  async function architect() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await generateCharacterCard(concept, getAvatar(card) || undefined);
      if (getAvatar(card)) result.card.data.extensions.avatarDataUrl = getAvatar(card);
      setCard(result.card);
      setNotice(result.avatarWasSent ? 'Character generated using the vision-enabled model and avatar.' : getAvatar(card) ? 'Character generated. The selected model is not marked vision-capable, so the avatar was not sent.' : 'Character generated and ready to edit.');
      setTab('manual');
    } catch (generationError) {
      setError(generationError instanceof Error ? generationError.message : 'Character generation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function withBusy(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'The character action failed.');
    } finally {
      setBusy(false);
    }
  }

  async function runExampleGeneration() {
    const examples = await generateExampleExchanges(card);
    updateData('mes_example', examples);
    setNotice('Three grounded example exchanges generated.');
  }

  async function runSample() {
    setSampleReply(await generateSampleReply(card, samplePrompt));
    setNotice('Sample reply ready. Pin it to append it to the example dialogue.');
  }

  function pinSample() {
    const pinned = `{{user}}: ${samplePrompt.trim()}\n{{char}}: ${sampleReply.trim()}`;
    updateData('mes_example', [card.data.mes_example.trim(), pinned].filter(Boolean).join('\n\n'));
    setSampleReply('');
    setNotice('Sample exchange appended to mes_example.');
  }

  async function runScrubber() {
    const results = await scrubContradictions(card);
    setIssues(results);
    setNotice(results.length ? `${results.length} possible contradiction${results.length === 1 ? '' : 's'} found.` : 'No concrete contradictions found.');
  }

  function applyIssue(issue: ContradictionIssue) {
    try {
      setCard((current) => applyContradictionFix(current, issue));
      setIssues((current) => current.filter((item) => item.id !== issue.id));
      setNotice('Suggested correction applied. Review and save the card.');
    } catch (fixError) {
      setError(fixError instanceof Error ? fixError.message : 'Unable to apply suggested correction.');
    }
  }

  async function exportPng() {
    const avatar = getAvatar(card);
    if (!avatar) throw new Error('Add an avatar image before exporting a PNG card.');
    download(exportCharacterCardPng(await dataUrlToPng(avatar), card), `${card.data.name.replace(/[^a-z0-9-_]+/gi, '-')}.png`);
  }

  const book = card.data.character_book ?? { entries: [] };
  const avatar = getAvatar(card);
  const characterVoice = getCharacterVoice(card);

  function updateCharacterVoice(update: Partial<VoiceProfile>) {
    updateData('extensions', {
      ...card.data.extensions,
      voice: { ...characterVoice, ...update },
    });
  }

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-black/80 p-3 backdrop-blur-sm sm:p-5" role="dialog" aria-modal="true" aria-labelledby="character-studio-title">
      <section className="mx-auto my-2 w-full max-w-6xl rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60">
        <header className="flex items-center justify-between border-b border-line p-5 sm:px-7">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Character Card V2</p>
            <h2 id="character-studio-title" className="mt-1 text-xl font-semibold text-white">Character Studio</h2>
          </div>
          <div className="flex items-center gap-2">
            {typeof character.data.extensions.localId === 'string' && <button type="button" disabled={busy} onClick={() => void deleteCard()} className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/20 px-3 py-2 text-xs text-rose-200 hover:bg-rose-400/5 disabled:opacity-40"><Trash2 size={13} />Delete Character</button>}
            <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close Character Studio"><X size={20} /></button>
          </div>
        </header>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3 sm:px-7">
          <div className="flex gap-2">
            <button type="button" onClick={() => setTab('manual')} className={`rounded-lg px-3 py-2 text-sm ${tab === 'manual' ? 'bg-accent/15 text-violet-200' : 'text-slate-400 hover:bg-white/5'}`}>Manual Editor</button>
            <button type="button" onClick={() => setTab('architect')} className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${tab === 'architect' ? 'bg-accent/15 text-violet-200' : 'text-slate-400 hover:bg-white/5'}`}><Sparkles size={15} />Generate with AI</button>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="cursor-pointer rounded-lg border border-line px-3 py-2 text-xs text-slate-300 hover:bg-white/5"><Upload size={13} className="mr-1 inline" />Import JSON / PNG<input type="file" accept=".json,.png,application/json,image/png" className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file); event.currentTarget.value = ''; }} /></label>
            <select aria-label="Load starter character" defaultValue="" onChange={(event) => { if (event.target.value) void loadStarter(event.target.value); event.target.value = ''; }} className="rounded-lg border border-line bg-ink px-3 py-2 text-xs text-slate-300">
              <option value="" disabled>Starter cards…</option>
              {filteredStarters.map(([filename, label]) => <option key={filename} value={filename}>{label}</option>)}
            </select>
            <button type="button" onClick={() => download(new Blob([exportCharacterCardJson(card)], { type: 'application/json' }), `${card.data.name.replace(/[^a-z0-9-_]+/gi, '-')}.json`)} className="rounded-lg border border-line px-3 py-2 text-xs text-slate-300 hover:bg-white/5"><FileJson size={13} className="mr-1 inline" />JSON</button>
            <button type="button" disabled={!avatar} onClick={() => void withBusy(exportPng)} className="rounded-lg border border-line px-3 py-2 text-xs text-slate-300 hover:bg-white/5 disabled:opacity-40"><FileImage size={13} className="mr-1 inline" />PNG</button>
          </div>
        </div>

        {tab === 'architect' ? (
          <div className="grid gap-6 p-5 sm:p-7 lg:grid-cols-[1fr_0.8fr]">
            <div>
              <h3 className="text-lg font-semibold text-white">One-click character architect</h3>
              <p className="mt-1 text-sm leading-6 text-slate-500">A creative-role model turns your concept into a complete, validated Card V2. Add an avatar for models marked vision-capable in the API vault.</p>
              <label className="mt-5 block text-xs text-slate-400">Rough character concept
                <textarea value={concept} onChange={(event) => setConcept(event.target.value)} rows={8} className="mt-1 w-full resize-y rounded-xl border border-line bg-ink px-4 py-3 text-sm leading-6 text-white" placeholder="Who are they? What do they want? Describe the setting, relationship, and tone…" />
              </label>
              <button type="button" disabled={busy || !concept.trim()} onClick={() => void architect()} className="mt-4 inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-ink disabled:opacity-40"><WandSparkles size={16} />{busy ? 'Architecting…' : 'Generate complete card'}</button>
            </div>
            <div className="rounded-xl border border-line bg-ink/50 p-4">
              <h4 className="text-sm font-semibold text-white">Optional visual reference</h4>
              <p className="mt-1 text-xs leading-5 text-slate-500">Compressed to 512×512 WebP. The image is sent to the configured creative endpoint only if it is explicitly marked vision-capable.</p>
              <label className="mt-4 flex cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-dashed border-line bg-panel text-sm text-slate-400 hover:border-accent/50">
                {avatar ? <img src={avatar} alt="Character avatar preview" className="h-48 w-48 object-cover" /> : <span className="px-4 py-12">Choose an avatar image</span>}
                <input type="file" accept="image/*" className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; if (file) void addAvatar(file); event.currentTarget.value = ''; }} />
              </label>
              {avatar && <button type="button" onClick={() => updateData('extensions', Object.fromEntries(Object.entries(card.data.extensions).filter(([key]) => !key.startsWith('avatar'))))} className="mt-3 text-xs text-rose-300 hover:text-rose-200">Remove avatar</button>}
              <div className="mt-5 border-t border-line pt-4 text-xs leading-5 text-slate-500">
                <p className="font-medium text-slate-300">Generation output includes</p>
                <p className="mt-1">Character voice, backstory, opening scene, alternate greetings, example exchanges, lorebook, and valid V2 metadata.</p>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid gap-6 p-5 sm:p-7 lg:grid-cols-[1fr_0.9fr]">
            <div className="space-y-4">
              <div className="flex items-start gap-4">
                <label className="grid h-20 w-20 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-xl border border-line bg-ink text-center text-[10px] text-slate-500 hover:border-accent/50">
                  {avatar ? <img src={avatar} alt={`${card.data.name} avatar`} className="h-full w-full object-cover" /> : 'Add avatar'}
                  <input type="file" accept="image/*" className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; if (file) void addAvatar(file); event.currentTarget.value = ''; }} />
                </label>
                <div className="min-w-0 flex-1">
                  <label className="block text-xs text-slate-400">Name
                    <input value={card.data.name} onChange={(event) => updateData('name', event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white" />
                  </label>
                  {relatedCharacters.length > 0 && <p className="mt-2 text-xs text-mint">{relatedCharacters.length} associated group members will also be saved.</p>}
                </div>
              </div>
              {([
                ['description', 'Description', 4],
                ['personality', 'Personality', 3],
                ['backstory', 'Backstory', 4],
                ['scenario', 'Scenario', 3],
                ['first_mes', 'First message', 3],
                ['mes_example', 'mes_example · Example dialogue', 7],
              ] as const).map(([field, label, rows]) => (
                <label key={field} className="block text-xs text-slate-400">{label}
                  <textarea value={card.data[field] ?? ''} onChange={(event) => updateData(field, event.target.value)} rows={rows} className="mt-1 w-full resize-y rounded-lg border border-line bg-ink px-3 py-2.5 text-sm leading-5 text-white" />
                </label>
              ))}
              <label className="block text-xs text-slate-400">Alternate greetings <span className="text-slate-600">(one per line)</span>
                <textarea value={(card.data.alternate_greetings ?? []).join('\n')} onChange={(event) => updateData('alternate_greetings', event.target.value.split('\n').filter((greeting) => greeting.trim()))} rows={3} className="mt-1 w-full resize-y rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white" />
              </label>

              <section className="rounded-xl border border-line bg-ink/40 p-4">
                <h3 className="text-sm font-semibold text-white">Character voice</h3>
                <p className="mt-1 text-xs leading-5 text-slate-500">Saved in this character card’s extensions and used for their roleplay lines.</p>
                <label className="mt-3 block text-xs text-slate-400">Browser voice
                  <select value={characterVoice.voiceURI ?? ''} onChange={(event) => {
                    const selected = availableVoices.find((candidate) => candidate.voiceURI === event.target.value);
                    updateCharacterVoice({ voiceURI: event.target.value, voiceName: selected?.name ?? '' });
                  }} className="mt-1 w-full rounded-lg border border-line bg-panel px-3 py-2 text-xs text-white">
                    <option value="">System default / group contrast</option>
                    {availableVoices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} · {voice.lang}</option>)}
                  </select>
                </label>
                <div className="mt-3 grid grid-cols-2 gap-4">
                  <label className="text-xs text-slate-400">Pitch · {characterVoice.pitch.toFixed(2)}
                    <input type="range" min="0.5" max="1.5" step="0.05" value={characterVoice.pitch} onChange={(event) => updateCharacterVoice({ pitch: Number(event.target.value) })} className="mt-2 w-full accent-violet-400" />
                  </label>
                  <label className="text-xs text-slate-400">Rate · {characterVoice.rate.toFixed(2)}
                    <input type="range" min="0.7" max="1.3" step="0.05" value={characterVoice.rate} onChange={(event) => updateCharacterVoice({ rate: Number(event.target.value) })} className="mt-2 w-full accent-violet-400" />
                  </label>
                </div>
                <button type="button" onClick={() => void previewCharacterVoice()} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-xs text-slate-300 hover:text-white"><Volume2 size={13} />Preview Voice</button>
              </section>

              <section className="rounded-xl border border-line bg-ink/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div><h3 className="text-sm font-semibold text-white">Keyword lorebook</h3><p className="mt-1 text-xs text-slate-500">Entries are injected into roleplay when their keywords appear.</p></div>
                  <button type="button" onClick={() => updateData('character_book', { ...book, entries: [...book.entries, createLorebookEntry()] })} className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-2 text-xs text-slate-300 hover:bg-white/5"><Plus size={13} />Add entry</button>
                </div>
                <div className="mt-3 space-y-3">
                  {book.entries.map((entry, index) => (
                    <div key={entry.id ?? entry.insertion_order} className="rounded-lg border border-line p-3">
                      <div className="flex gap-2">
                        <input value={entry.keys.join(', ')} onChange={(event) => updateLoreEntry(index, { ...entry, keys: event.target.value.split(',').map((key) => key.trim()).filter(Boolean) })} className="min-w-0 flex-1 rounded-md border border-line bg-panel px-2.5 py-2 text-xs text-white" placeholder="Keywords, separated by commas" />
                        <label className="flex items-center gap-1 text-[10px] text-slate-400"><input type="checkbox" checked={entry.enabled} onChange={(event) => updateLoreEntry(index, { ...entry, enabled: event.target.checked })} className="accent-violet-400" />Active</label>
                        <button type="button" onClick={() => updateData('character_book', { ...book, entries: book.entries.filter((_item, itemIndex) => itemIndex !== index) })} aria-label="Remove lorebook entry" className="rounded-md p-2 text-slate-500 hover:text-rose-300"><Trash2 size={14} /></button>
                      </div>
                      <textarea value={entry.content} onChange={(event) => updateLoreEntry(index, { ...entry, content: event.target.value })} rows={2} className="mt-2 w-full resize-y rounded-md border border-line bg-panel px-2.5 py-2 text-xs leading-5 text-white" placeholder="Grounded lore to inject when a keyword matches" />
                    </div>
                  ))}
                  {book.entries.length === 0 && <p className="py-2 text-xs text-slate-600">No lorebook entries yet.</p>}
                </div>
              </section>
            </div>

            <aside className="space-y-4">
              <section className="rounded-xl border border-line bg-ink/50 p-4">
                <h3 className="text-sm font-semibold text-white">Interactive examples</h3>
                <button type="button" disabled={busy} onClick={() => void withBusy(runExampleGeneration)} className="mt-3 w-full rounded-lg border border-line px-3 py-2 text-left text-xs text-slate-300 hover:bg-white/5 disabled:opacity-40"><Sparkles size={14} className="mr-2 inline text-accent" />Generate 3 grounded exchanges</button>
                <button type="button" disabled={busy} onClick={() => void withBusy(async () => updateData('mes_example', await enhanceExamples(card)))} className="mt-2 w-full rounded-lg border border-line px-3 py-2 text-left text-xs text-slate-300 hover:bg-white/5 disabled:opacity-40"><WandSparkles size={14} className="mr-2 inline text-accent" />AI Enhance Examples</button>
                <label className="mt-4 block text-xs text-slate-400">Test a custom sample prompt
                  <textarea value={samplePrompt} onChange={(event) => setSamplePrompt(event.target.value)} rows={2} className="mt-1 w-full resize-y rounded-lg border border-line bg-panel px-3 py-2 text-xs text-white" placeholder="Ask the character something…" />
                </label>
                <button type="button" disabled={busy || !samplePrompt.trim()} onClick={() => void withBusy(runSample)} className="mt-2 rounded-lg bg-white/10 px-3 py-2 text-xs text-white hover:bg-white/15 disabled:opacity-40">Generate sample reply</button>
                {sampleReply && <div className="mt-3 rounded-lg border border-line bg-panel p-3"><p className="whitespace-pre-wrap text-xs leading-5 text-slate-300">{sampleReply}</p><button type="button" onClick={pinSample} className="mt-2 text-xs text-mint hover:text-white">Pin reply to mes_example</button></div>}
              </section>
              <section className="rounded-xl border border-line bg-ink/50 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div><h3 className="text-sm font-semibold text-white">Contradiction scrubber</h3><p className="mt-1 text-xs text-slate-500">Checks timeline, physical details, lore, and voice.</p></div>
                  <button type="button" disabled={busy} onClick={() => void withBusy(runScrubber)} className="shrink-0 rounded-lg border border-line px-3 py-2 text-xs text-slate-300 hover:bg-white/5 disabled:opacity-40">Scrub</button>
                </div>
                <div className="mt-3 space-y-2">
                  {issues.map((issue) => (
                    <article key={issue.id} className="rounded-lg border border-amber-400/20 bg-amber-400/5 p-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">{issue.category} · {issue.field}</p>
                      <p className="mt-1 text-xs leading-5 text-slate-300">{issue.explanation}</p>
                      <p className="mt-2 border-l border-mint/50 pl-2 text-xs leading-5 text-slate-400">{issue.suggestedText}</p>
                      <button type="button" onClick={() => applyIssue(issue)} className="mt-2 text-xs text-mint hover:text-white">Apply suggested fix</button>
                    </article>
                  ))}
                  {issues.length === 0 && <p className="text-xs text-slate-600">No audit results yet.</p>}
                </div>
              </section>
              <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
                <p aria-live="polite" className="text-xs text-mint">{notice}</p>
                <button type="button" disabled={busy || isSaving || !card.data.name.trim()} onClick={() => void saveCard()} className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-ink disabled:opacity-40"><Save size={15} />{isSaving ? 'Saving…' : 'Save character'}</button>
              </div>
              {error && <p aria-live="polite" className="text-xs leading-5 text-rose-300">{error}</p>}
            </aside>
          </div>
        )}
        {tab === 'architect' && (
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-7">
            <p aria-live="polite" className="text-xs text-mint">{notice}</p>
            <p aria-live="polite" className="text-xs text-rose-300">{error}</p>
            <button type="button" disabled={busy || isSaving || !card.data.name.trim()} onClick={() => void saveCard()} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-ink disabled:opacity-40"><Save size={15} />{isSaving ? 'Saving…' : 'Save character'}</button>
          </footer>
        )}
      </section>
    </div>
  );
}
