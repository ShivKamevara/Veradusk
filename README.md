# Veradusk

Veradusk is an open-source, local-first Progressive Web App for roleplay and
novel writing, developer workflows, and browser-native 3D creation. It is
licensed under AGPL-3.0.

## Privacy-first design

- There is no Veradusk account, application backend, telemetry, or tracking.
- Profiles, API endpoint credentials, characters, chats, and workspace records
  are stored in the browser's IndexedDB only after encryption with AES-GCM.
- The vault key is derived in the browser from the user's passphrase using
  PBKDF2. The passphrase and derived key are not persisted.
- LLM requests are sent directly from the browser to the endpoint the user
  configures. A provider may receive the requests and credentials sent to it;
  review that provider's terms and privacy policy.
- Portable save files are encrypted with a passphrase chosen for that export.
  Keep both the file and passphrase safe; Veradusk cannot recover lost data.

Veradusk is a client-side BYOK tool. Users are responsible for API usage,
provider terms, their local data, and content they create or import. The
application does not host a public character gallery.

## Web and native builds

Requirements for web: Node.js 22+ and npm. Native desktop and Android builds
also require Rust and platform-specific toolchains; see
[LOCAL_BUILDS.md](./LOCAL_BUILDS.md).

```sh
npm ci
npm run dev:web
npm run build
```

The shared Vite frontend is available as a static PWA and as Tauri v2 apps for
Windows, macOS, Linux, and Android. Native builds use `npm run dev:desktop`,
`npm run build:desktop`, `npm run android:init`, `npm run dev:android`, and
`npm run build:android`. All vault operations require IndexedDB and Web Crypto;
native apps preserve local encrypted data in their platform WebView storage.

## Roleplay and characters

Open **Roleplay Studio** and add a character to use the Character Studio. Cards
can be edited as Character Card V2, loaded from the five bundled templates, or
imported/exported as JSON and PNG metadata. Generated avatars are cropped and
compressed locally to 512×512 WebP. Character cards and roleplay history are
encrypted in IndexedDB with the vault.

Roleplay responses use the creative API role. Assign a fast-utility endpoint
for automatic narrator beats when dialogue starts repeating. To have a model
use an uploaded avatar during character generation, mark that endpoint's model
as vision-capable in the API vault. Providers that do not support image input
receive text only.

Character voice can use browser speech synthesis and browser speech
recognition without an API. The optional OpenAI-compatible speech mode sends
audio requests directly to a configured provider's `/audio/speech` endpoint;
local Kokoro-compatible servers can be configured as endpoints too.
Roleplay speech separates parenthesized or asterisk-wrapped narration from
dialogue, chunks it at clause boundaries, and applies configurable subtle
prosody and pauses. Narrator settings are encrypted in the local vault; each
character's voice URI, pitch, and rate are saved in that character card. Group
scenes assign contrasting voice and pitch defaults when no character profile
has been selected. Use **Preview Dual Voice** in the Voice Settings panel to
hear the narrator-to-character transition.

The API Vault's **Load Provider Preset** selector includes OpenCode Zen,
OpenRouter, Groq, Cerebras, Google AI Studio, NVIDIA NIM, Ollama, LM Studio /
Jan, FreeLLMAPI, and optional DeepSeek and Tinfoil endpoints. Provider presets
link to their setup pages; selecting any preset requests its available model
IDs. FreeLLMAPI connects to `http://localhost:3001/v1` and can use its local
router's `/models` list. Local Ollama, LM Studio / Jan, and FreeLLMAPI presets
use a placeholder `local` key and require the local service to be running with
browser access enabled.
Use **Auto-Detect Local AI** in the API Vault to scan Ollama, LM Studio, Jan,
Local OpenCode, FreeLLMAPI, and Magnitude. Desktop builds use native HTTP to
avoid browser CORS restrictions; the native bridge only permits local/private
network requests. Android local servers must be addressed by the computer's
LAN IP because `127.0.0.1` refers to the phone. ModelFit uses native system RAM
and platform-reported GPU memory when available, with manual hardware profiles
for unsupported GPUs. Web ModelFit continues to use browser-visible hardware hints. Local
OpenCode is reported as a bridge service because its API is not
OpenAI-compatible.

**Browse 100+ Free APIs** opens a separately loaded directory fetched directly
from the public Awesome Free LLM APIs catalog. The normalized catalog is cached
in local storage for 24 hours; Refresh fetches current provider details. A
small curated provider list remains available offline. Entries not confirmed
to support OpenAI-compatible chat completions cannot be filled directly into
the API Vault.

With no endpoints configured, the API Vault offers a **Start Free in 30
Seconds** setup card for Google AI Studio, Groq, OpenRouter's free router,
Cerebras, and OpenCode Zen. These presets prefill a 4,096-token output limit
and link directly to provider key setup. Alternatively, enable **Built-in
Browser AI** to download the small Llama 3.2 3B model for local WebGPU
inference. The weights are cached by the browser; prompts are processed on
device and are not sent to a cloud inference provider. This option requires
WebGPU support and enough device memory, and the first model download may be
large. If no configured endpoint can serve a request, enabled Browser AI is
used as the fallback; it does not support vision or function tools.

## Temporal memory

Roleplay can extract entities and time-bounded facts after a turn using the
configured fast-utility endpoint. Graphs are encrypted in IndexedDB per
workspace and character; superseded facts are retained with invalidation
timestamps. Relevant active facts and episodes are retrieved locally for the
next prompt. Open **Memory Graph** to search, inspect, add, invalidate, or
export graph data. Extraction is opportunistic and may send the selected chat
turn to the configured provider.

## Developer Swarm and MCP

Developer Swarm can fan a prompt and selected local file context out to chosen
API endpoints, or run an Architect → Coder → Reviewer/Critic pipeline. Its
history and imported file context are encrypted in the local vault. Selected
endpoints receive the prompt and context, so review them before starting a
multi-provider run.

The pipeline includes local team templates for full-stack implementation,
security and bug review, creative worldbuilding, and research fact-checking.
Role-specific prompts and endpoint assignments are editable in the workspace.
Task Queue tickets retain their parent goal, team, status, token budget, and
tool-call arguments/results in the encrypted vault. Each run enforces its
estimated prompt-and-output token cap and moves to **Needs Review** when it
finishes or is stopped.

For direct local OpenCode dispatch, enable **Connect Local OpenCode** in Dev
Swarm and run the displayed `opencode serve --port 4096 --cors "*"` command.
This sends requests to `127.0.0.1` from the browser and reads the CLI's
configured models. The wildcard CORS option permits websites to contact that
local server while it is running; use it only on a trusted device and stop the
server after use.

MCP servers can be configured in **MCP servers**. The browser connects directly
to HTTPS servers or localhost bridges; credentials and server settings are
stored in the encrypted vault. Enabled tools are offered through compatible
model function calling, but each invocation always requires explicit user
approval. Tool descriptions, arguments, and results are treated as untrusted
data. Remote MCP servers receive the arguments approved for their tools.
The MCP Manager includes a **Context7 Live Docs** preset for
`https://mcp.context7.com/mcp`; it discovers and enables the available tools,
while keeping per-invocation approval enabled. Its optional
`CONTEXT7_API_KEY` header is stored in the encrypted MCP registry.

Repeated contradiction audits and temporal fact extractions use a normalized
prompt/model-keyed response cache in encrypted IndexedDB, with a 24-hour TTL.
Successful `/fetch` URL-to-Markdown results are cached for 15 minutes. Clear
these entries from **Vault Settings → Clear Cache**.

Web Commands provide zero-token local `/slash` actions in Roleplay and Dev
Swarm, including `/grep`, `/outline`, `/mem`, `/fetch`, and `/gh`. Their results
are bounded before display or model context injection; models can also invoke
the read-only `web_cmd` tool when making a targeted lookup. `/fetch` only
accepts public HTTP(S) hosts and uses direct browser requests with public
read-only fallbacks. Dev Swarm's **Token Saver: Outline Only** sends file
signatures instead of full attached source.

## Sculpta Studio

**3D Sculpta Studio** is a browser-native Three.js workspace for shaping
spheres, cubes, cylinders, toruses, and cones. Orbit, zoom, and pan the
viewport; choose a camera preset, sculpt with push/pull, smooth, inflate,
pinch, or flatten brushes, and optionally mirror strokes across X. Undo, redo,
or reset the mesh at any time. Clay, ceramic, metallic, and wireframe looks
are available with a color picker.

Export a finished mesh as a local `.obj` file, or save named drafts in the
encrypted IndexedDB vault to reopen them later. The viewport and touch-friendly
controls run entirely in the browser; no model or sculpt data is uploaded.

## Vault unlock behavior

The default auto-lock interval is **Until Tab Closed**. Optional idle intervals
are available in Vault settings; interaction resets the timer, and an active
model stream or speech playback prevents idle locking. On a personal device,
**Keep unlocked on this personal device** stores a non-extractable Web Crypto
key in IndexedDB so the tab can unlock after reload without retaining the
passphrase. Vault contents remain encrypted, but anyone using that browser
profile can then access them. **Lock Vault Now** clears this remembered key and
locks the current vault.

## Support

If you find Veradusk useful, you can optionally support development via
[Buy Me a Coffee](https://www.buymeacoffee.com/).
