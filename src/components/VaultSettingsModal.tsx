import { useState } from 'react';
import { LockKeyhole, ShieldCheck, Trash2, X } from 'lucide-react';
import type { VaultSettings } from '../core/cryptoVault';
import { clearUtilityResponseCache } from '../core/responseCache';

const timeoutOptions = [
  { value: 0, label: 'Until Tab Closed (Never auto-lock while open)' },
  { value: 15 * 60_000, label: '15 minutes' },
  { value: 60 * 60_000, label: '1 hour' },
  { value: 4 * 60 * 60_000, label: '4 hours' },
];

interface VaultSettingsModalProps {
  isOpen: boolean;
  settings: VaultSettings;
  onClose: () => void;
  onSetIdleTimeout: (timeoutMs: number) => Promise<void>;
  onSetRememberOnDevice: (enabled: boolean) => Promise<void>;
  onLockNow: () => Promise<void>;
}

export function VaultSettingsModal({
  isOpen,
  settings,
  onClose,
  onSetIdleTimeout,
  onSetRememberOnDevice,
  onLockNow,
}: VaultSettingsModalProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  if (!isOpen) return null;

  async function changeSetting(action: () => Promise<void>, successMessage: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(successMessage);
    } catch (settingError) {
      setError(settingError instanceof Error ? settingError.message : 'Unable to update vault settings.');
    } finally {
      setBusy(false);
    }
  }

  async function clearCache() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await clearUtilityResponseCache();
      setNotice('Utility response cache cleared.');
    } catch (cacheError) {
      setError(cacheError instanceof Error ? cacheError.message : 'Unable to clear the response cache.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-black/75 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="vault-settings-title">
      <section className="mx-auto my-8 w-full max-w-xl rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60">
        <header className="flex items-start justify-between border-b border-line p-6">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-accent/15 text-accent"><ShieldCheck size={19} /></span>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Browser-local protection</p>
              <h2 id="vault-settings-title" className="mt-1 text-xl font-semibold text-white">Vault settings</h2>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close vault settings"><X size={20} /></button>
        </header>
        <div className="space-y-6 p-6">
          <label className="block text-sm font-medium text-slate-200">
            Idle auto-lock
            <select
              value={settings.idleTimeoutMs}
              disabled={busy}
              onChange={(event) => {
                const timeoutMs = Number(event.target.value);
                void changeSetting(() => onSetIdleTimeout(timeoutMs), 'Auto-lock interval saved.');
              }}
              className="mt-2 w-full rounded-lg border border-line bg-ink px-3 py-3 text-sm text-white disabled:opacity-50"
            >
              {timeoutOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <span className="mt-2 block text-xs leading-5 text-slate-500">Activity resets the timer. Auto-lock pauses while an AI response or speech playback is active.</span>
          </label>

          <section className="rounded-xl border border-line bg-ink/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium text-white">Utility response cache</h3>
                <p className="mt-1 max-w-sm text-xs leading-5 text-slate-500">Repeated fast-utility results and cleaned public web pages are cached in encrypted IndexedDB. Utility results expire after 24 hours; fetched pages after 15 minutes.</p>
              </div>
              <button type="button" disabled={busy} onClick={() => void clearCache()} className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-slate-200 hover:border-rose-400/40 hover:text-rose-200 disabled:opacity-40">
                <Trash2 size={14} />Clear Cache
              </button>
            </div>
          </section>

          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-ink/50 p-4">
            <input
              type="checkbox"
              checked={settings.rememberOnDevice}
              disabled={busy}
              onChange={(event) => void changeSetting(
                () => onSetRememberOnDevice(event.target.checked),
                event.target.checked ? 'This device will unlock automatically.' : 'Automatic device unlock disabled.',
              )}
              className="mt-1 accent-violet-400"
            />
            <span>
              <span className="block text-sm font-medium text-white">Keep unlocked on this personal device</span>
              <span className="mt-1 block text-xs leading-5 text-slate-500">Stores a non-extractable encryption key in IndexedDB so reloads skip the passphrase. Your vault records remain AES-GCM encrypted. Anyone with access to this browser profile can open them.</span>
            </span>
          </label>

          <div className="rounded-xl border border-rose-400/20 bg-rose-400/[0.04] p-4">
            <div className="flex items-start gap-3">
              <LockKeyhole size={17} className="mt-0.5 shrink-0 text-rose-300" />
              <div className="flex-1">
                <h3 className="text-sm font-medium text-white">Lock immediately</h3>
                <p className="mt-1 text-xs leading-5 text-slate-500">Clears the in-memory key and removes remembered device unlock. You will need the vault passphrase to unlock again.</p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void changeSetting(onLockNow, 'Vault locked.')}
                  className="mt-3 rounded-lg border border-rose-400/30 px-3 py-2 text-xs font-medium text-rose-200 hover:bg-rose-400/10 disabled:opacity-50"
                >
                  Lock Vault Now
                </button>
              </div>
            </div>
          </div>
          <p aria-live="polite" className="text-xs text-mint">{notice}</p>
          <p aria-live="polite" className="text-xs text-rose-300">{error}</p>
        </div>
      </section>
    </div>
  );
}
