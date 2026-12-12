import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  Boxes,
  Brain,
  ChevronRight,
  Code2,
  Coffee,
  KeyRound,
  LockKeyhole,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Server,
  ShieldCheck,
  Sparkles,
  UserRound,
} from 'lucide-react';
import { AgeGateModal, hasAcceptedAgeGate } from './components/AgeGateModal';
import { ApiVaultModal } from './components/ApiVaultModal';
import { ProfileModal } from './components/ProfileModal';
import { applyTheme, getSavedTheme, SettingsModal, type ThemeMode } from './components/SettingsModal';
import { VaultSettingsModal } from './components/VaultSettingsModal';
import { apiPool } from './core/apiPool';
import { cryptoVault, type VaultSettings } from './core/cryptoVault';
import { isAndroid } from './lib/platform';
import { webLlmProvider } from './core/webLlmProvider';
import { CharacterStudioModal } from './modules/characterStudio/CharacterStudioModal';
import { createCharacterCard } from './modules/characterStudio/cardCodec';
import { DevSwarmWorkspace } from './modules/devSwarm';
import { MemoryGraphModal } from './modules/memory';
import { McpManagerModal, mcpClient } from './modules/mcp';
import { RoleplayWorkspace } from './modules/roleplay/RoleplayWorkspace';
import type { ApiEndpoint, CharacterCardV2, LocalUserProfile } from './types';

const SculptaStudio = lazy(() =>
  import('./modules/sculpta/SculptaStudio').then((module) => ({ default: module.SculptaStudio })),
);

type WorkspaceMode = 'roleplay' | 'dev' | 'sculpta';
type VaultState = 'checking' | 'new' | 'locked' | 'unlocked' | 'error';

const modes: Array<{ id: WorkspaceMode; label: string; icon: typeof Sparkles }> = [
  { id: 'roleplay', label: 'Roleplay Studio', icon: Sparkles },
  { id: 'dev', label: 'Dev Swarm', icon: Code2 },
  { id: 'sculpta', label: '3D Sculpta Studio', icon: Boxes },
];

const modeCopy: Record<WorkspaceMode, { title: string; description: string }> = {
  roleplay: {
    title: 'Roleplay & Novel Studio',
    description: 'Build a scene, continue a story, or explore a character together.',
  },
  dev: {
    title: 'Developer Swarm',
    description: 'Reason through an implementation, architecture, or code task.',
  },
  sculpta: {
    title: '3D Sculpta Studio',
    description: 'Sculpt, inspect, and save browser-native 3D models.',
  },
};

function createDefaultProfile(): LocalUserProfile {
  const now = new Date().toISOString();
  return {
    id: 'local-profile',
    displayName: '',
    persona: '',
    developerPreferences: '',
    createdAt: now,
    updatedAt: now,
  };
}

function formatTime(date: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(date));
}

export default function App() {
  const [ageAccepted, setAgeAccepted] = useState(hasAcceptedAgeGate);
  const [vaultState, setVaultState] = useState<VaultState>('checking');
  const [vaultError, setVaultError] = useState('');
  const [vaultPassword, setVaultPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [accessingVault, setAccessingVault] = useState(false);
  const [vaultSettings, setVaultSettings] = useState<VaultSettings>({ idleTimeoutMs: 0, rememberOnDevice: false });
  const [mode, setMode] = useState<WorkspaceMode>('roleplay');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [immersiveRoleplay, setImmersiveRoleplay] = useState(false);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [vaultSettingsOpen, setVaultSettingsOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const savedTheme = getSavedTheme();
    applyTheme(savedTheme);
    return savedTheme;
  });
  const [characterStudioOpen, setCharacterStudioOpen] = useState(false);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpError, setMcpError] = useState('');
  const [memoryTarget, setMemoryTarget] = useState<{ characterId: string; characterName: string } | null>(null);
  const [studioCharacter, setStudioCharacter] = useState<CharacterCardV2>(createCharacterCard());
  const [endpoints, setEndpoints] = useState<ApiEndpoint[]>([]);
  const [profile, setProfile] = useState<LocalUserProfile>(createDefaultProfile);
  const [characters, setCharacters] = useState<CharacterCardV2[]>([]);
  const [, setStatusVersion] = useState(0);

  useEffect(() => {
    let active = true;
    apiPool.setOfflineFallback(webLlmProvider);
    void (async () => {
      try {
        const [initialized, settings] = await Promise.all([
          cryptoVault.isInitialized(),
          cryptoVault.getSettings(),
        ]);
        if (!active) return;
        setVaultSettings(settings);
        if (!initialized) {
          setVaultState('new');
          return;
        }
        if (settings.rememberOnDevice && await cryptoVault.tryUnlockRemembered()) {
          await loadVaultData();
          if (active) setVaultState('unlocked');
          return;
        }
        if (active) setVaultState('locked');
      } catch (error: unknown) {
        if (active) {
          setVaultState('error');
          setVaultError(error instanceof Error ? error.message : 'Unable to access browser storage.');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const clearVaultSession = useCallback(() => {
    setVaultState('locked');
    setImmersiveRoleplay(false);
    setEndpoints([]);
    setCharacters([]);
    setProfile(createDefaultProfile());
    setVaultSettings((current) => ({ ...current, rememberOnDevice: false }));
    apiPool.configure([]);
    mcpClient.clearSession();
    setMcpModalOpen(false);
    setMemoryTarget(null);
  }, []);

  useEffect(() => {
    if (vaultState !== 'unlocked') return;
    return cryptoVault.startAutoLock(
      vaultSettings.idleTimeoutMs,
      clearVaultSession,
      (error) => setVaultError(`Vault locked, but remembered device access could not be cleared: ${error.message}`),
    );
  }, [vaultSettings.idleTimeoutMs, vaultState, clearVaultSession]);

  async function loadVaultData() {
    const storedEndpoints = await cryptoVault.get<ApiEndpoint[]>('api-endpoints') ?? [];
    const storedProfile = await cryptoVault.get<LocalUserProfile>('local-profile') ?? createDefaultProfile();
    const storedCharacters = await cryptoVault.get<CharacterCardV2[]>('characters') ?? [];
    setEndpoints(storedEndpoints);
    setProfile(storedProfile);
    setCharacters(storedCharacters);
    apiPool.configure(storedEndpoints);
    try {
      await mcpClient.load();
      setMcpError('');
    } catch (error) {
      mcpClient.clearSession();
      setMcpError(error instanceof Error ? error.message : 'Unable to load encrypted MCP settings.');
    }
  }

  async function accessVault(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (accessingVault) return;
    setVaultError('');
    if (vaultState === 'new' && vaultPassword !== confirmPassword) {
      setVaultError('The passphrases do not match.');
      return;
    }
    if (vaultPassword.length < 8) {
      setVaultError('Use a passphrase with at least 8 characters.');
      return;
    }
    setAccessingVault(true);
    try {
      if (vaultState === 'new') await cryptoVault.create(vaultPassword);
      else await cryptoVault.unlock(vaultPassword);
      await cryptoVault.setRememberOnDevice(vaultSettings.rememberOnDevice);
      await loadVaultData();
      setVaultPassword('');
      setConfirmPassword('');
      setVaultState('unlocked');
    } catch (error) {
      setVaultError(error instanceof Error ? error.message : 'Unable to open the local vault.');
    } finally {
      setAccessingVault(false);
    }
  }

  async function saveEndpoints(nextEndpoints: ApiEndpoint[]) {
    await cryptoVault.set('api-endpoints', nextEndpoints);
    setEndpoints(nextEndpoints);
    apiPool.configure(nextEndpoints);
    setStatusVersion((version) => version + 1);
  }

  async function saveProfile(nextProfile: LocalUserProfile) {
    await cryptoVault.set('local-profile', nextProfile);
    setProfile(nextProfile);
  }

  async function setIdleTimeout(timeoutMs: number) {
    await cryptoVault.setIdleTimeout(timeoutMs);
    setVaultSettings((current) => ({ ...current, idleTimeoutMs: timeoutMs }));
  }

  async function setRememberOnDevice(enabled: boolean) {
    await cryptoVault.setRememberOnDevice(enabled);
    setVaultSettings((current) => ({ ...current, rememberOnDevice: enabled }));
  }

  async function saveCharacters(character: CharacterCardV2, relatedCharacters: CharacterCardV2[] = []) {
    const upsert = (current: CharacterCardV2[], incoming: CharacterCardV2): CharacterCardV2[] => {
      const currentId = incoming.data.extensions.localId;
      const id = typeof currentId === 'string' && current.some((item) => item.data.extensions.localId === currentId)
        ? currentId
        : crypto.randomUUID();
      const normalized = {
        ...incoming,
        data: { ...incoming.data, extensions: { ...incoming.data.extensions, localId: id } },
      };
      const index = current.findIndex((item) => item.data.extensions.localId === id);
      if (index >= 0) return current.map((item, itemIndex) => itemIndex === index ? normalized : item);
      return [...current, normalized];
    };
    let next = upsert(characters, character);
    for (const related of relatedCharacters) next = upsert(next, related);
    await cryptoVault.set('characters', next);
    setCharacters(next);
  }

  async function deleteCharacter(character: CharacterCardV2) {
    const characterId = character.data.extensions.localId;
    if (typeof characterId !== 'string') throw new Error('This character has no local ID and cannot be safely deleted.');
    const next = characters.filter((item) => item.data.extensions.localId !== characterId);
    await cryptoVault.set('characters', next);
    setCharacters(next);
    if (memoryTarget?.characterId === characterId) setMemoryTarget(null);
  }

  function openCharacterStudio(character: CharacterCardV2 = createCharacterCard()) {
    setStudioCharacter(character);
    setCharacterStudioOpen(true);
  }

  async function importBundle(bundle: unknown, passphrase: string) {
    await cryptoVault.importBundle(bundle, passphrase);
    await loadVaultData();
  }

  async function lockVault() {
    try {
      await cryptoVault.lockAndForgetDevice();
    } catch (error) {
      cryptoVault.lock();
      setVaultError(`Vault locked, but remembered device access could not be cleared: ${error instanceof Error ? error.message : 'storage error'}`);
    } finally {
      clearVaultSession();
    }
  }

  const currentMode = modeCopy[mode];
  const latestHealth = endpoints
    .map((endpoint) => ({ endpoint, metrics: apiPool.getMetrics(endpoint.id) }))
    .filter(({ metrics }) => metrics.lastCheckedAt)
    .sort((a, b) => (b.metrics.lastCheckedAt ?? '').localeCompare(a.metrics.lastCheckedAt ?? ''))[0];
  if (!ageAccepted) {
    return <AgeGateModal onAccept={() => setAgeAccepted(true)} />;
  }

  if (vaultState === 'checking') {
    return <div className="grid min-h-screen place-items-center text-sm text-slate-400">Opening your local workspace…</div>;
  }

  if (vaultState !== 'unlocked') {
    const isNewVault = vaultState === 'new';
    return (
      <main className="grid min-h-screen place-items-center p-4">
        <section className="w-full max-w-md rounded-2xl border border-line bg-panel p-7 shadow-2xl shadow-black/30">
          <div className="mb-5 grid h-12 w-12 place-items-center rounded-xl bg-accent/15 text-accent">
            {vaultState === 'error' ? <ShieldCheck size={23} /> : <LockKeyhole size={23} />}
          </div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Local-only · encrypted at rest</p>
          <h1 className="mt-2 text-2xl font-semibold text-white">{vaultState === 'error' ? 'Vault unavailable' : isNewVault ? 'Create your local vault' : 'Unlock your workspace'}</h1>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            {vaultState === 'error'
              ? 'Veradusk could not open browser storage.'
              : isNewVault
                ? 'Your API keys, profile, and chats are encrypted in this browser. Your passphrase is never stored or sent.'
                : 'Enter the passphrase you used to encrypt this browser-local workspace.'}
          </p>
          {vaultState === 'error' ? (
            <p className="mt-4 rounded-lg border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-300">{vaultError}</p>
          ) : (
            <form onSubmit={(event) => void accessVault(event)} className="mt-6 space-y-3">
              <label className="block text-xs text-slate-400">Vault passphrase
                <input autoFocus type="password" autoComplete={isNewVault ? 'new-password' : 'current-password'} value={vaultPassword} onChange={(event) => setVaultPassword(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-ink px-3 py-3 text-sm text-white" minLength={8} required />
              </label>
              {isNewVault && <label className="block text-xs text-slate-400">Confirm passphrase
                <input type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-ink px-3 py-3 text-sm text-white" minLength={8} required />
              </label>}
              <label className="flex items-start gap-2 rounded-lg border border-line bg-ink/50 p-3 text-xs text-slate-300">
                <input type="checkbox" checked={vaultSettings.rememberOnDevice} onChange={(event) => setVaultSettings((current) => ({ ...current, rememberOnDevice: event.target.checked }))} className="mt-0.5 accent-violet-400" />
                <span><span className="block font-medium text-white">Keep unlocked on this personal device</span><span className="mt-1 block leading-5 text-slate-500">Stores a non-extractable key in this browser to skip the passphrase after reload. Anyone with access to this browser profile can open the vault.</span></span>
              </label>
              <p aria-live="polite" className="text-sm text-rose-300">{vaultError}</p>
              <button type="submit" disabled={accessingVault} className="w-full rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-ink hover:bg-violet-300 disabled:opacity-50">
                {accessingVault ? 'Opening encrypted vault…' : isNewVault ? 'Encrypt and create vault' : 'Unlock vault'}
              </button>
            </form>
          )}
          <p className="mt-5 text-xs leading-5 text-slate-500">A lost passphrase cannot be recovered. Export periodic encrypted portable saves to keep a backup.</p>
        </section>
      </main>
    );
  }

  return (
    <div className={`flex h-screen min-h-[540px] overflow-hidden ${isAndroid() ? 'native-safe-area' : ''} ${immersiveRoleplay ? 'bg-[#0a0c12]' : ''}`}>
      {sidebarOpen && !immersiveRoleplay && (
        <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-[#0d1018] max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-20">
          <div className="flex h-16 items-center gap-3 border-b border-line px-5">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-violet-400 to-indigo-500 text-ink"><Sparkles size={19} /></span>
            <div className="min-w-0">
              <p className="font-semibold tracking-wide text-white">VERADUSK</p>
              <p className="text-[10px] uppercase tracking-[0.18em] text-slate-500">Private local studio</p>
            </div>
            <button type="button" onClick={() => setSidebarOpen(false)} className="ml-auto rounded p-1 text-slate-500 hover:text-white" aria-label="Collapse sidebar"><PanelLeftClose size={17} /></button>
          </div>
          <div className="px-3 py-5">
            <p className="px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-600">Workspace</p>
            <nav className="mt-2 space-y-1">
              {modes.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" onClick={() => setMode(id)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition ${mode === id ? 'bg-accent/10 text-violet-200' : 'text-slate-400 hover:bg-white/5 hover:text-white'}`}>
                  <Icon size={17} />{label}
                  {mode === id && <ChevronRight className="ml-auto" size={15} />}
                </button>
              ))}
            </nav>
          </div>
          <div className="mx-3 border-t border-line pt-4">
            <p className="px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-600">Local resources</p>
            <button type="button" onClick={() => setApiModalOpen(true)} className="mt-2 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-400 hover:bg-white/5 hover:text-white"><KeyRound size={17} />API vault <span className="ml-auto text-xs text-slate-600">{endpoints.length}</span></button>
            <button type="button" onClick={() => setMcpModalOpen(true)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-400 hover:bg-white/5 hover:text-white"><Server size={17} />MCP servers</button>
            <button type="button" disabled={characters.length === 0} onClick={() => {
              const character = characters[0];
              if (!character) return;
              const characterId = character.data.extensions.localId;
              setMemoryTarget({
                characterId: typeof characterId === 'string' ? characterId : `character:${character.data.name}`,
                characterName: character.data.name,
              });
            }} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-400 hover:bg-white/5 hover:text-white disabled:opacity-40"><Brain size={17} />Memory graph</button>
            <button type="button" onClick={() => setProfileModalOpen(true)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-400 hover:bg-white/5 hover:text-white"><UserRound size={17} />User profile</button>
            <button type="button" onClick={() => setVaultSettingsOpen(true)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-400 hover:bg-white/5 hover:text-white"><ShieldCheck size={17} />Vault settings</button>
            <button type="button" onClick={() => void lockVault()} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-rose-300 hover:bg-rose-400/5"><LockKeyhole size={17} />Lock Vault Now</button>
          </div>
          <div className="mt-auto space-y-4 border-t border-line p-4">
            <iframe title="Optional local banner slot" sandbox="" srcDoc="<html><body style='margin:0;background:#11151f;color:#64748b;font:11px system-ui;padding:9px;text-align:center'>Optional banner slot · no remote content loaded</body></html>" className="h-10 w-full rounded-md border border-line bg-panel" />
            <a href="https://www.buymeacoffee.com/" target="_blank" rel="noreferrer" className="flex items-center gap-2 text-xs font-medium text-amber-200/80 transition hover:text-amber-100"><Coffee size={15} />Buy Me a Coffee</a>
            <p className="text-[10px] leading-4 text-slate-600">No account, sync server, or telemetry. Your data stays in this browser.</p>
          </div>
        </aside>
      )}

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!immersiveRoleplay && <header className="flex min-h-16 items-center justify-between gap-3 border-b border-line bg-[#0d1018]/80 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            {!sidebarOpen && <button type="button" onClick={() => setSidebarOpen(true)} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Open sidebar"><PanelLeftOpen size={18} /></button>}
            <div className="hidden items-center rounded-lg border border-line bg-ink/70 p-1 sm:flex">
              {modes.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" onClick={() => setMode(id)} className={`flex items-center gap-2 rounded-md px-3 py-2 text-xs transition ${mode === id ? 'bg-white/10 text-white' : 'text-slate-500 hover:text-slate-200'}`}><Icon size={14} /><span className="hidden lg:inline">{label}</span></button>
              ))}
            </div>
            <span className="truncate text-sm font-medium text-slate-200 sm:hidden">{currentMode.title}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={() => setApiModalOpen(true)} title="Manage API endpoints" className="rounded-lg border border-line p-2 text-slate-400 hover:border-accent/50 hover:text-white"><KeyRound size={17} /></button>
            <button type="button" onClick={() => setSettingsModalOpen(true)} title="Settings" aria-label="Settings" className="rounded-lg border border-line p-2 text-slate-400 hover:border-accent/50 hover:text-white"><Settings size={17} /></button>
            <button type="button" onClick={() => setProfileModalOpen(true)} title="Edit local profile" className="rounded-lg border border-line p-2 text-slate-400 hover:border-accent/50 hover:text-white"><UserRound size={17} /></button>
            <button type="button" onClick={() => void lockVault()} title="Lock vault now" className="rounded-lg border border-line p-2 text-slate-400 hover:border-rose-400/50 hover:text-rose-200"><LockKeyhole size={17} /></button>
          </div>
        </header>}

        {mode === 'roleplay' ? (
          <RoleplayWorkspace
            endpoints={endpoints}
            characters={characters}
            profile={profile}
            onOpenStudio={openCharacterStudio}
            onOpenMemory={(characterId, characterName) => setMemoryTarget({ characterId, characterName })}
            onSaveCharacter={(character) => saveCharacters(character)}
            onDeleteCharacter={deleteCharacter}
            immersive={immersiveRoleplay}
            onImmersiveChange={setImmersiveRoleplay}
          />
        ) : null}
        <div className={mode === 'dev' ? 'min-h-0 flex-1' : 'hidden'}>
          <DevSwarmWorkspace developerPreferences={profile.developerPreferences} characters={characters} />
        </div>
        {mode === 'sculpta' && (
          <Suspense fallback={<div className="grid min-h-0 flex-1 place-items-center text-sm text-slate-500">Loading 3D sculpting tools…</div>}>
            <SculptaStudio />
          </Suspense>
        )}

        {!immersiveRoleplay && <footer className="flex h-8 items-center justify-between border-t border-line bg-[#0a0c12] px-4 text-[10px] text-slate-500 sm:px-6">
          <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-mint" />Vault unlocked · AES-GCM encrypted</span>
          <span className="hidden sm:inline">{latestHealth ? `Last endpoint check ${formatTime(latestHealth.metrics.lastCheckedAt ?? '')}` : 'Endpoint health: not checked'}</span>
          <span className="flex items-center gap-1"><ShieldCheck size={12} />Local-first · no telemetry</span>
        </footer>}
      </main>

      <ApiVaultModal
        isOpen={apiModalOpen}
        endpoints={endpoints}
        onClose={() => setApiModalOpen(false)}
        onSave={saveEndpoints}
        onHealthChange={() => setStatusVersion((version) => version + 1)}
      />
      <ProfileModal
        isOpen={profileModalOpen}
        profile={profile}
        onClose={() => setProfileModalOpen(false)}
        onSave={saveProfile}
        onExport={(passphrase) => cryptoVault.exportBundle(passphrase)}
        onImport={importBundle}
      />
      <VaultSettingsModal
        isOpen={vaultSettingsOpen}
        settings={vaultSettings}
        onClose={() => setVaultSettingsOpen(false)}
        onSetIdleTimeout={setIdleTimeout}
        onSetRememberOnDevice={setRememberOnDevice}
        onLockNow={lockVault}
      />
      <SettingsModal
        isOpen={settingsModalOpen}
        theme={theme}
        onThemeChange={(nextTheme) => {
          applyTheme(nextTheme);
          setTheme(nextTheme);
        }}
        onClose={() => setSettingsModalOpen(false)}
      />
      <CharacterStudioModal
        isOpen={characterStudioOpen}
        character={studioCharacter}
        onClose={() => setCharacterStudioOpen(false)}
        onSave={saveCharacters}
        onDelete={deleteCharacter}
      />
      <McpManagerModal isOpen={mcpModalOpen} onClose={() => {
        setMcpModalOpen(false);
        setMcpError('');
      }} />
      <MemoryGraphModal
        isOpen={memoryTarget !== null}
        workspaceId="roleplay"
        characterId={memoryTarget?.characterId ?? ''}
        characterName={memoryTarget?.characterName}
        onClose={() => setMemoryTarget(null)}
      />
      {mcpError && <div role="status" className="fixed bottom-10 right-4 z-30 max-w-sm rounded-lg border border-rose-400/30 bg-panel p-3 text-xs text-rose-300">{mcpError}</div>}
    </div>
  );
}
