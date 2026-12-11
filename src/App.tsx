import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Boxes,
  Brain,
  ChevronLeft,
  ChevronRight,
  Code2,
  Coffee,
  KeyRound,
  LockKeyhole,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Send,
  Server,
  Settings2,
  ShieldCheck,
  Sparkles,
  UserRound,
} from 'lucide-react';
import { AgeGateModal, hasAcceptedAgeGate } from './components/AgeGateModal';
import { ApiVaultModal } from './components/ApiVaultModal';
import { ProfileModal } from './components/ProfileModal';
import { VaultSettingsModal } from './components/VaultSettingsModal';
import { apiPool } from './core/apiPool';
import { cryptoVault, type VaultSettings } from './core/cryptoVault';
import { getWebLlmStatus, subscribeWebLlmStatus, webLlmProvider, type WebLlmStatus } from './core/webLlmProvider';
import { CharacterStudioModal } from './modules/characterStudio/CharacterStudioModal';
import { createCharacterCard } from './modules/characterStudio/cardCodec';
import { DevSwarmWorkspace } from './modules/devSwarm';
import { MemoryGraphModal } from './modules/memory';
import { McpManagerModal, mcpClient } from './modules/mcp';
import { RoleplayWorkspace } from './modules/roleplay/RoleplayWorkspace';
import type { ApiEndpoint, ApiRole, CharacterCardV2, ChatMessage, LocalUserProfile } from './types';

type WorkspaceMode = 'roleplay' | 'dev' | 'sculpta';
type VaultState = 'checking' | 'new' | 'locked' | 'unlocked' | 'error';

const modes: Array<{ id: WorkspaceMode; label: string; icon: typeof Sparkles }> = [
  { id: 'roleplay', label: 'Roleplay Studio', icon: Sparkles },
  { id: 'dev', label: 'Dev Swarm', icon: Code2 },
  { id: 'sculpta', label: '3D Sculpta Studio', icon: Boxes },
];

const modeCopy: Record<WorkspaceMode, { title: string; description: string; placeholder: string; role: ApiRole }> = {
  roleplay: {
    title: 'Roleplay & Novel Studio',
    description: 'Build a scene, continue a story, or explore a character together.',
    placeholder: 'Write a scene, describe what happens next…',
    role: 'creative',
  },
  dev: {
    title: 'Developer Swarm',
    description: 'Reason through an implementation, architecture, or code task.',
    placeholder: 'Describe a coding task or technical question…',
    role: 'architect',
  },
  sculpta: {
    title: '3D Sculpta Studio',
    description: 'Explore a concept for a browser-native 3D scene or asset.',
    placeholder: 'Describe a 3D asset or scene concept…',
    role: 'creative',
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
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [vaultSettingsOpen, setVaultSettingsOpen] = useState(false);
  const [characterStudioOpen, setCharacterStudioOpen] = useState(false);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpError, setMcpError] = useState('');
  const [memoryTarget, setMemoryTarget] = useState<{ characterId: string; characterName: string } | null>(null);
  const [studioCharacter, setStudioCharacter] = useState<CharacterCardV2>(createCharacterCard());
  const [endpoints, setEndpoints] = useState<ApiEndpoint[]>([]);
  const [webLlmStatus, setWebLlmStatus] = useState<WebLlmStatus>(getWebLlmStatus);
  const [profile, setProfile] = useState<LocalUserProfile>(createDefaultProfile);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [characters, setCharacters] = useState<CharacterCardV2[]>([]);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [chatError, setChatError] = useState('');
  const [, setStatusVersion] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const sendLockRef = useRef(false);

  useEffect(() => {
    let active = true;
    apiPool.setOfflineFallback(webLlmProvider);
    const unsubscribeWebLlm = subscribeWebLlmStatus(setWebLlmStatus);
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
      unsubscribeWebLlm();
    };
  }, []);

  const clearVaultSession = useCallback(() => {
    setVaultState('locked');
    setMessages([]);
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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  async function loadVaultData() {
    const storedEndpoints = await cryptoVault.get<ApiEndpoint[]>('api-endpoints') ?? [];
    const storedProfile = await cryptoVault.get<LocalUserProfile>('local-profile') ?? createDefaultProfile();
    const storedMessages = await cryptoVault.get<ChatMessage[]>('chat:main') ?? [];
    const storedCharacters = await cryptoVault.get<CharacterCardV2[]>('characters') ?? [];
    setEndpoints(storedEndpoints);
    setProfile(storedProfile);
    setMessages(storedMessages);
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

  function openCharacterStudio(character: CharacterCardV2 = createCharacterCard()) {
    setStudioCharacter(character);
    setCharacterStudioOpen(true);
  }

  async function importBundle(bundle: unknown, passphrase: string) {
    await cryptoVault.importBundle(bundle, passphrase);
    await loadVaultData();
  }

  async function sendMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = draft.trim();
    if (!prompt || streaming || sendLockRef.current) return;
    sendLockRef.current = true;
    setStreaming(true);
    setChatError('');
    setDraft('');
    const createdAt = new Date().toISOString();
    const userMessage: ChatMessage = { id: crypto.randomUUID(), role: 'user', content: prompt, createdAt };
    const assistantMessage: ChatMessage = { id: crypto.randomUUID(), role: 'assistant', content: '', createdAt: new Date().toISOString() };
    const conversation = [...messages, userMessage, assistantMessage];
    setMessages(conversation);
    const role = modeCopy[mode].role;
    const systemContent = [
      profile.persona ? `The user's persona ({{user}}): ${profile.persona}` : '',
      mode === 'dev' && profile.developerPreferences ? `Developer preferences: ${profile.developerPreferences}` : '',
      mode === 'dev' ? 'Help with the requested development task. Be clear about assumptions and uncertainty.' : '',
    ].filter(Boolean).join('\n');
    const apiMessages = [
      ...(systemContent ? [{ role: 'system' as const, content: systemContent }] : []),
      ...conversation.slice(0, -1).map(({ role: messageRole, content }) => ({
        role: messageRole,
        content,
      })),
    ];

    try {
      const reader = apiPool.streamChat(role, apiMessages).getReader();
      let response = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        response += value;
        const nextConversation = conversation.map((message) =>
          message.id === assistantMessage.id ? { ...message, content: response } : message,
        );
        setMessages(nextConversation);
      }
      const finishedConversation = conversation.map((message) =>
        message.id === assistantMessage.id
          ? { ...message, content: response || '(The provider returned an empty response.)' }
          : message,
      );
      setMessages(finishedConversation);
      await cryptoVault.set('chat:main', finishedConversation);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The model request failed.';
      setChatError(message);
      const failedConversation = conversation.map((item) =>
        item.id === assistantMessage.id ? { ...item, content: `Request failed: ${message}` } : item,
      );
      setMessages(failedConversation);
      await cryptoVault.set('chat:main', failedConversation);
    } finally {
      sendLockRef.current = false;
      setStreaming(false);
      setStatusVersion((version) => version + 1);
    }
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
  const enabledCount = endpoints.filter((endpoint) => endpoint.enabled).length;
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
    <div className="flex h-screen min-h-[540px] overflow-hidden">
      {sidebarOpen && (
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

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-16 items-center justify-between gap-3 border-b border-line bg-[#0d1018]/80 px-4 sm:px-6">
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
            <button type="button" onClick={() => setApiModalOpen(true)} title="Manage API endpoints" className="rounded-lg border border-line p-2 text-slate-400 hover:border-accent/50 hover:text-white"><Settings2 size={17} /></button>
            <button type="button" onClick={() => setProfileModalOpen(true)} title="Edit local profile" className="rounded-lg border border-line p-2 text-slate-400 hover:border-accent/50 hover:text-white"><UserRound size={17} /></button>
            <button type="button" onClick={() => void lockVault()} title="Lock vault now" className="rounded-lg border border-line p-2 text-slate-400 hover:border-rose-400/50 hover:text-rose-200"><LockKeyhole size={17} /></button>
          </div>
        </header>

        {mode === 'roleplay' ? (
          <RoleplayWorkspace
            characters={characters}
            profile={profile}
            onOpenStudio={openCharacterStudio}
            onOpenMemory={(characterId, characterName) => setMemoryTarget({ characterId, characterName })}
            onSaveCharacter={(character) => saveCharacters(character)}
          />
        ) : mode === 'dev' ? (
          <DevSwarmWorkspace developerPreferences={profile.developerPreferences} characters={characters} />
        ) : (
        <section className="flex min-h-0 flex-1 flex-col">
          <div className="mx-auto w-full max-w-4xl px-5 pb-2 pt-8 sm:px-8">
            <div className="flex items-start gap-3">
              <div className="mt-1 grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-accent/20 bg-accent/10 text-accent">
                <Boxes size={19} />
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Browser-native 3D workspace</p>
                <h1 className="mt-1 text-xl font-semibold text-white">{currentMode.title}</h1>
                <p className="mt-1 text-sm text-slate-500">{currentMode.description}</p>
              </div>
            </div>
          </div>

          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-8">
            <div className="mx-auto flex max-w-4xl flex-col gap-5">
              {messages.length === 0 && (
                <div className="mt-8 rounded-2xl border border-dashed border-line bg-panel/40 p-6 sm:p-8">
                  <div className="flex items-center gap-2 text-sm font-medium text-slate-200"><MessageSquareText size={17} className="text-accent" />Start a new conversation</div>
                  <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">Prompts and replies are encrypted in your local vault. Configure an API endpoint for the <span className="text-slate-300">{currentMode.role.replace('_', ' ')}</span> role or enable the no-key Browser AI in your API Vault.</p>
                  <button type="button" onClick={() => setApiModalOpen(true)} className="mt-4 inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-slate-300 hover:border-accent/40 hover:text-white"><KeyRound size={14} />Configure your API pool</button>
                </div>
              )}
              {messages.map((message) => (
                <article key={message.id} className={`flex gap-3 ${message.role === 'user' ? 'flex-row-reverse' : ''}`}>
                  <div className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg ${message.role === 'user' ? 'bg-slate-700/70 text-slate-200' : 'bg-accent/15 text-accent'}`}>
                    {message.role === 'user' ? <UserRound size={15} /> : <Bot size={16} />}
                  </div>
                  <div className={`max-w-[85%] rounded-2xl px-4 py-3 ${message.role === 'user' ? 'bg-[#1c2432] text-slate-100' : 'border border-line bg-panel/80 text-slate-200'}`}>
                    <p className="whitespace-pre-wrap text-sm leading-6">{message.content || (streaming && message === messages[messages.length - 1] ? <span className="animate-pulse text-slate-500">Thinking…</span> : '')}</p>
                    <time className="mt-2 block text-[10px] text-slate-600">{formatTime(message.createdAt)}</time>
                  </div>
                </article>
              ))}
              <div ref={messagesEndRef} />
            </div>
          </div>

          <div className="border-t border-line bg-[#0d1018]/80 px-4 pb-3 pt-4 sm:px-8">
            <div className="mx-auto max-w-4xl">
              <form onSubmit={(event) => void sendMessage(event)} className="flex items-end gap-2 rounded-2xl border border-line bg-panel p-2 shadow-lg shadow-black/20 focus-within:border-accent/40">
                <textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }} rows={1} placeholder={currentMode.placeholder} className="max-h-40 min-h-10 flex-1 resize-y bg-transparent px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none" />
                <button type="submit" disabled={!draft.trim() || streaming} className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent text-ink transition hover:bg-violet-300 disabled:cursor-not-allowed disabled:opacity-40" aria-label="Send message"><Send size={17} /></button>
              </form>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[10px] text-slate-600">
                <span>Enter to send · Shift + Enter for a new line · Provider requests leave your browser</span>
                <span>{endpoints.length === 0
                  ? webLlmStatus.state === 'ready' ? 'Browser AI ready · no API key' : webLlmStatus.state === 'loading' ? `Browser AI loading · ${webLlmStatus.progress}%` : webLlmStatus.enabled ? 'Browser AI enabled' : 'No API configured'
                  : `${enabledCount} endpoint${enabledCount === 1 ? '' : 's'} enabled${latestHealth ? ` · ${latestHealth.endpoint.name}: ${latestHealth.metrics.latencyMs} ms` : ''}`}</span>
              </div>
              {chatError && <p aria-live="polite" className="mt-2 flex items-center gap-1.5 text-xs text-rose-300"><ChevronLeft size={13} />{chatError}</p>}
            </div>
          </div>
        </section>
        )}

        <footer className="flex h-8 items-center justify-between border-t border-line bg-[#0a0c12] px-4 text-[10px] text-slate-500 sm:px-6">
          <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-mint" />Vault unlocked · AES-GCM encrypted</span>
          <span className="hidden sm:inline">{latestHealth ? `Last endpoint check ${formatTime(latestHealth.metrics.lastCheckedAt ?? '')}` : 'Endpoint health: not checked'}</span>
          <span className="flex items-center gap-1"><ShieldCheck size={12} />Local-first · no telemetry</span>
        </footer>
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
      <CharacterStudioModal
        isOpen={characterStudioOpen}
        character={studioCharacter}
        onClose={() => setCharacterStudioOpen(false)}
        onSave={saveCharacters}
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
