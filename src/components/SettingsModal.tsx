import { Moon, Sun, X } from 'lucide-react';

export type ThemeMode = 'dark' | 'light';

interface SettingsModalProps {
  isOpen: boolean;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  onClose: () => void;
}

export function getSavedTheme(): ThemeMode {
  return localStorage.getItem('veradusk:theme') === 'light' ? 'light' : 'dark';
}

export function applyTheme(theme: ThemeMode): void {
  document.documentElement.classList.toggle('light', theme === 'light');
  document.documentElement.dataset.theme = theme;
}

export function SettingsModal({ isOpen, theme, onThemeChange, onClose }: SettingsModalProps) {
  if (!isOpen) return null;

  function chooseTheme(nextTheme: ThemeMode) {
    localStorage.setItem('veradusk:theme', nextTheme);
    onThemeChange(nextTheme);
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <section className="my-4 w-full max-w-lg rounded-2xl border border-line bg-panel shadow-2xl shadow-black/50">
        <header className="flex items-start justify-between border-b border-line px-5 py-4">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-accent">Workspace preferences</p>
            <h2 id="settings-title" className="mt-1 text-lg font-semibold text-white">Settings</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close settings"><X size={18} /></button>
        </header>
        <div className="p-5">
          <h3 className="text-sm font-medium text-white">Appearance</h3>
          <p className="mt-1 text-xs leading-5 text-slate-400">Choose a theme for this browser. Your preference is saved locally.</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button type="button" onClick={() => chooseTheme('dark')} aria-pressed={theme === 'dark'} className={`flex min-h-12 items-center justify-center gap-2 rounded-lg border px-3 text-sm ${theme === 'dark' ? 'border-accent/50 bg-accent/10 text-violet-200' : 'border-line text-slate-400 hover:text-white'}`}>
              <Moon size={16} />Dark Mode
            </button>
            <button type="button" onClick={() => chooseTheme('light')} aria-pressed={theme === 'light'} className={`flex min-h-12 items-center justify-center gap-2 rounded-lg border px-3 text-sm ${theme === 'light' ? 'border-accent/50 bg-accent/10 text-violet-200' : 'border-line text-slate-400 hover:text-white'}`}>
              <Sun size={16} />Light Mode
            </button>
          </div>
        </div>
        <footer className="flex justify-end border-t border-line px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-lg border border-line px-4 py-2 text-sm text-slate-300 hover:bg-white/5">Done</button>
        </footer>
      </section>
    </div>
  );
}
