import { useEffect, useState } from 'react';
import { Download, Upload, UserRound, X } from 'lucide-react';
import type { LocalUserProfile, PortableSaveBundle } from '../types';

interface ProfileModalProps {
  isOpen: boolean;
  profile: LocalUserProfile;
  onClose: () => void;
  onSave: (profile: LocalUserProfile) => Promise<void>;
  onExport: (passphrase: string) => Promise<PortableSaveBundle>;
  onImport: (bundle: unknown, passphrase: string) => Promise<void>;
}

export function ProfileModal({ isOpen, profile, onClose, onSave, onExport, onImport }: ProfileModalProps) {
  const [draft, setDraft] = useState(profile);
  const [savePassphrase, setSavePassphrase] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isOpen) setDraft(profile);
  }, [isOpen, profile]);

  if (!isOpen) return null;

  function updateDraft<K extends keyof LocalUserProfile>(key: K, value: LocalUserProfile[K]) {
    setDraft((current) => ({ ...current, [key]: value, updatedAt: new Date().toISOString() }));
  }

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await onSave(draft);
      setMessage('Profile encrypted and saved locally.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save profile.');
    } finally {
      setBusy(false);
    }
  }

  async function exportSave() {
    if (!savePassphrase.trim()) {
      setError('Choose a passphrase to encrypt this portable save.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const bundle = await onExport(savePassphrase);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `veradusk-save-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setMessage('Encrypted portable save downloaded.');
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : 'Unable to export portable save.');
    } finally {
      setBusy(false);
    }
  }

  async function importSave() {
    if (!file || !savePassphrase.trim()) {
      setError('Select a portable save file and enter its passphrase.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const bundle: unknown = JSON.parse(await file.text());
      await onImport(bundle, savePassphrase);
      setMessage('Save imported and encrypted into this local vault.');
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : 'Unable to import portable save.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-black/75 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="profile-title">
      <section className="mx-auto my-8 w-full max-w-2xl rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60">
        <header className="flex items-start justify-between border-b border-line p-6">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-accent/15 text-accent"><UserRound size={20} /></span>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">No account required</p>
              <h2 id="profile-title" className="text-xl font-semibold text-white">Local user profile</h2>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close profile"><X size={20} /></button>
        </header>
        <div className="space-y-6 p-6">
          <form onSubmit={(event) => void saveProfile(event)} className="space-y-4">
            <label className="block text-xs text-slate-400">Display name
              <input value={draft.displayName} onChange={(event) => updateDraft('displayName', event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white" placeholder="What should Veradusk call you?" />
            </label>
            <label className="block text-xs text-slate-400">Persona <span className="text-slate-600">available as {'{{user}}'}</span>
              <textarea value={draft.persona} onChange={(event) => updateDraft('persona', event.target.value)} rows={3} className="mt-1 w-full resize-y rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white" placeholder="Describe the persona you want available in stories." />
            </label>
            <label className="block text-xs text-slate-400">Developer preferences
              <textarea value={draft.developerPreferences} onChange={(event) => updateDraft('developerPreferences', event.target.value)} rows={3} className="mt-1 w-full resize-y rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white" placeholder="Languages, tools, conventions, or response style." />
            </label>
            <button type="submit" disabled={busy} className="rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-ink disabled:opacity-50">Save profile locally</button>
          </form>
          <div className="border-t border-line pt-5">
            <h3 className="text-sm font-semibold text-white">Portable encrypted save</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">Your entire local vault is encrypted into a file using the passphrase below. Import merges saved records into this vault.</p>
            <label className="mt-3 block text-xs text-slate-400">Export/import passphrase
              <input type="password" autoComplete="new-password" value={savePassphrase} onChange={(event) => setSavePassphrase(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white" placeholder="Choose or enter the save-file passphrase" />
            </label>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" disabled={busy} onClick={() => void exportSave()} className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm text-slate-200 hover:bg-white/5 disabled:opacity-50"><Download size={16} /> Export encrypted save</button>
              <label className="cursor-pointer rounded-lg border border-line px-3 py-2 text-sm text-slate-300 hover:bg-white/5">
                {file ? file.name : 'Choose save file'}
                <input className="sr-only" type="file" accept="application/json,.json" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
              </label>
              <button type="button" disabled={busy || !file} onClick={() => void importSave()} className="inline-flex items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-sm text-white hover:bg-white/15 disabled:opacity-40"><Upload size={16} /> Import save</button>
            </div>
          </div>
          <p aria-live="polite" className="text-sm text-mint">{message}</p>
          <p aria-live="polite" className="text-sm text-rose-300">{error}</p>
        </div>
      </section>
    </div>
  );
}
