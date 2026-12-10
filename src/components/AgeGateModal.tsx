import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';

const CONSENT_KEY = 'veradusk-age-and-responsibility-v1';

export function hasAcceptedAgeGate(): boolean {
  return localStorage.getItem(CONSENT_KEY) === 'accepted';
}

interface AgeGateModalProps {
  onAccept: () => void;
}

export function AgeGateModal({ onAccept }: AgeGateModalProps) {
  const [isAdult, setIsAdult] = useState(false);
  const [acceptsResponsibility, setAcceptsResponsibility] = useState(false);

  function acceptTerms() {
    if (!isAdult || !acceptsResponsibility) return;
    localStorage.setItem(CONSENT_KEY, 'accepted');
    onAccept();
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/80 p-4 backdrop-blur-md" role="dialog" aria-modal="true" aria-labelledby="age-gate-title">
      <section className="mx-auto my-6 w-full max-w-lg rounded-2xl border border-line bg-panel p-7 shadow-2xl shadow-black/50">
        <div className="mb-5 grid h-12 w-12 place-items-center rounded-xl bg-accent/15 text-accent">
          <ShieldCheck size={24} />
        </div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Before you enter</p>
        <h1 id="age-gate-title" className="mt-2 text-2xl font-semibold text-white">A private workspace, with your responsibility</h1>
        <p className="mt-3 text-sm leading-6 text-slate-400">
          Veradusk is a client-side BYOK tool. Your configured providers receive requests directly from this browser. You are responsible for your API usage, provider terms, and content you create or import.
        </p>
        <div className="mt-6 space-y-4">
          <label className="flex cursor-pointer gap-3 text-sm text-slate-200">
            <input className="mt-1 accent-violet-400" type="checkbox" checked={isAdult} onChange={(event) => setIsAdult(event.target.checked)} />
            <span>I confirm that I am 18 years of age or older.</span>
          </label>
          <label className="flex cursor-pointer gap-3 text-sm text-slate-200">
            <input className="mt-1 accent-violet-400" type="checkbox" checked={acceptsResponsibility} onChange={(event) => setAcceptsResponsibility(event.target.checked)} />
            <span>I understand that I am responsible for my API keys, provider usage, and custom content.</span>
          </label>
        </div>
        <button
          className="mt-7 w-full rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-ink transition hover:bg-violet-300 disabled:cursor-not-allowed disabled:opacity-40"
          type="button"
          disabled={!isAdult || !acceptsResponsibility}
          onClick={acceptTerms}
        >
          Confirm and continue
        </button>
        <p className="mt-3 text-center text-xs text-slate-500">This confirmation is stored only in this browser.</p>
      </section>
    </div>
  );
}
