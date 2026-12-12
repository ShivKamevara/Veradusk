import type { ApiToolDefinition } from './apiPool';
import { getCachedResponse, hashModelIdentity, setCachedResponse } from './responseCache';
import { loadGraph } from '../modules/memory/graphStore';
import { retrieveContext } from '../modules/memory/retrieval';
import { platformFetch } from '../lib/platform';

export const DEFAULT_WEB_CMD_CHAR_LIMIT = 1_500;
const MAX_FETCH_BYTES = 2_000_000;
const COMMAND_TIMEOUT_MS = 12_000;

export interface WebCmdFile {
  name: string;
  content: string;
  language?: string;
}

export interface WebCmdLorebookEntry {
  name: string;
  content: string;
  enabled?: boolean;
}

export interface WebCmdMemoryScope {
  workspaceId: string;
  characterId: string;
}

export interface WebCmdContext {
  files?: WebCmdFile[];
  lorebookEntries?: WebCmdLorebookEntry[];
  memoryScope?: WebCmdMemoryScope;
  charLimit?: number;
  openCodeDispatch?: (command: string) => Promise<string>;
}

export interface WebCmdResult {
  command: string;
  output: string;
  tokensUsed: 0;
}

export interface ParsedWebCmd {
  command: string;
  arg: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const WEB_CMD_TOOL_DEFINITION: ApiToolDefinition = {
  type: 'function',
  function: {
    name: 'web_cmd',
    description: 'Run a compact local web command: grep attached files/lore/memory, outline source signatures, fetch a public URL, inspect a public GitHub repository/file, or query active memory facts. Read-only; output is bounded.',
    parameters: {
      type: 'object',
      properties: {
        cmd: {
          type: 'string',
          enum: ['help', 'grep', 'outline', 'fetch', 'gh', 'mem'],
          description: 'The deterministic command to run.',
        },
        arg: {
          type: 'string',
          description: 'Command argument: search text, public URL, owner/repo [path], or memory query.',
        },
      },
      required: ['cmd', 'arg'],
      additionalProperties: false,
    },
  },
} as const;

const HELP_TEXT = [
  '/help — list available commands',
  '/fetch <url> — fetch and clean a public web page (default limit: 1500 characters)',
  '/gh <owner/repo> [path] — inspect a public GitHub repository tree or file',
  '/grep <pattern> — search attached files, active Lorebook entries, and memory facts locally',
  '/outline — extract function/class/component signatures and headings from attached files',
  '/mem <query> — retrieve relevant active Graphiti memory facts and episodes',
  '/sh <command> — send a command to the connected local OpenCode session in Dev Swarm',
].join('\n');

function boundedLimit(context: WebCmdContext): number {
  return Math.max(100, Math.min(20_000, Math.floor(context.charLimit ?? DEFAULT_WEB_CMD_CHAR_LIMIT)));
}

function truncate(text: string, limit: number): string {
  const clean = text.trim();
  if (clean.length <= limit) return clean;
  const suffix = `\n… [truncated at ${limit} characters]`;
  return `${clean.slice(0, Math.max(0, limit - suffix.length)).trimEnd()}${suffix.slice(0, limit)}`;
}

function parseCommand(input: string): ParsedWebCmd {
  const match = input.trim().match(/^\/([a-z][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i);
  if (!match) throw new Error('Enter a command in the form /command [argument].');
  return { command: match[1].toLowerCase(), arg: match[2]?.trim() ?? '' };
}

export function parseWebCmd(input: string): ParsedWebCmd {
  return parseCommand(input);
}

function isPrivateIpv4(hostname: string): boolean {
  const octets = hostname.split('.').map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second] = octets;
  return first === 10 ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    first === 0;
}

function publicHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Enter a complete http:// or https:// URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const ipv6Literal = host.startsWith('[') && host.endsWith(']');
  const ipv6Address = ipv6Literal ? host.slice(1, -1) : '';
  if (
    url.username ||
    url.password ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home') ||
    (ipv6Literal && !/^[23]/i.test(ipv6Address)) ||
    isPrivateIpv4(host)
  ) {
    throw new Error('For privacy, /fetch only accepts public web URLs (no local or private network addresses).');
  }
  return url;
}

function githubRawFallback(url: URL): string | null {
  if (url.hostname.toLowerCase() !== 'github.com') return null;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length < 5 || segments[2] !== 'blob') return null;
  const [owner, repo, , branch, ...path] = segments;
  return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path.map(encodeURIComponent).join('/')}`;
}

async function fetchBoundedText(url: string, accept = 'text/html, text/plain, application/json;q=0.9, */*;q=0.5'): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), COMMAND_TIMEOUT_MS);
  try {
    const response = await platformFetch(url, {
      method: 'GET',
      headers: { Accept: accept },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Request failed with HTTP ${response.status}.`);
    if (!response.body) return '';
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_FETCH_BYTES) throw new Error('Web response exceeded the 2 MB safety limit.');
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      return text;
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('Web request timed out.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function markdownFromHtml(html: string): string {
  if (typeof DOMParser === 'undefined') {
    return html
      .replace(/<(script|style|noscript|svg|iframe|header|footer|nav)[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
      .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
      .replace(/<h[3-6]\b[^>]*>([\s\S]*?)<\/h[3-6]>/gi, '\n### $1\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|section|article|h[1-6]|li|pre|blockquote)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const document = new DOMParser().parseFromString(html, 'text/html');
  document.querySelectorAll('script,style,noscript,svg,iframe,nav,footer,header,form,button').forEach((node) => node.remove());
  const render = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof Element)) return '';
    const content = Array.from(node.childNodes).map(render).join('');
    switch (node.tagName.toLowerCase()) {
      case 'h1': return `\n# ${content.trim()}\n`;
      case 'h2': return `\n## ${content.trim()}\n`;
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': return `\n### ${content.trim()}\n`;
      case 'p':
      case 'div':
      case 'section':
      case 'article': return `\n${content.trim()}\n`;
      case 'br': return '\n';
      case 'li': return `\n- ${content.trim()}`;
      case 'pre': return `\n\`\`\`\n${content.trim()}\n\`\`\`\n`;
      case 'code': return `\`${content}\``;
      case 'strong':
      case 'b': return `**${content}**`;
      case 'em':
      case 'i': return `*${content}*`;
      case 'a': {
        const href = node.getAttribute('href');
        return href ? `[${content.trim()}](${href})` : content;
      }
      default: return content;
    }
  };
  return render(document.body)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function fetchPage(rawUrl: string, limit: number): Promise<string> {
  const url = publicHttpUrl(rawUrl);
  url.hash = '';
  const cachePrompt = JSON.stringify({ url: url.toString(), charLimit: limit });
  const modelHash = await hashModelIdentity('veradusk-web-markdown-v1');
  const cached = await getCachedResponse('web-fetch', cachePrompt, modelHash);
  if (cached !== undefined) return cached;
  const candidates = [
    url.toString(),
    githubRawFallback(url),
    `https://r.jina.ai/${url.toString()}`,
  ].filter((candidate): candidate is string => Boolean(candidate));
  const failures: string[] = [];
  for (const candidate of candidates) {
    try {
      const body = await fetchBoundedText(candidate);
      const content = /<\/?[a-z][\s\S]*>/i.test(body) ? markdownFromHtml(body) : body;
      if (content.trim()) {
        const markdown = truncate(content, limit);
        await setCachedResponse('web-fetch', cachePrompt, modelHash, markdown, 15 * 60 * 1_000);
        return markdown;
      }
      failures.push(`${candidate}: empty response`);
    } catch (error) {
      failures.push(`${candidate}: ${error instanceof Error ? error.message : 'request failed'}`);
    }
  }
  throw new Error(`Unable to fetch this page directly or through public fallbacks. ${failures.join(' | ')}`);
}

function decodeBase64(value: string): string {
  const binary = atob(value.replace(/\s/g, ''));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function githubRequest(path: string): Promise<unknown> {
  const response = await platformFetch(`https://api.github.com${path}`, {
    method: 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
  });
  if (!response.ok) {
    const details = (await response.text()).slice(0, 300);
    throw new Error(`GitHub API returned HTTP ${response.status}${details ? `: ${details}` : '.'}`);
  }
  const text = await response.text();
  if (text.length > MAX_FETCH_BYTES) throw new Error('GitHub response exceeded the 2 MB safety limit.');
  return JSON.parse(text) as unknown;
}

function parseGitHubLocation(input: string): { owner: string; repo: string; path: string } {
  const parts = input.trim().split(/\s+/);
  const repoMatch = parts[0]?.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!repoMatch) throw new Error('Use /gh <owner/repo> [path].');
  return {
    owner: repoMatch[1],
    repo: repoMatch[2].replace(/\.git$/i, ''),
    path: parts.slice(1).join(' ').replace(/^\/+|\/+$/g, ''),
  };
}

async function githubContent(input: string, limit: number): Promise<string> {
  const { owner, repo, path } = parseGitHubLocation(input);
  const encodedRepo = encodeURIComponent(repo);
  if (path) {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const payload = await githubRequest(`/repos/${encodeURIComponent(owner)}/${encodedRepo}/contents/${encodedPath}`);
    if (!isRecord(payload) || typeof payload.content !== 'string' || payload.encoding !== 'base64') {
      throw new Error('GitHub did not return a regular text file. Check the path and repository visibility.');
    }
    return `# ${owner}/${repo}/${path}\n\n${truncate(decodeBase64(payload.content), limit)}`;
  }

  const repoInfo = await githubRequest(`/repos/${encodeURIComponent(owner)}/${encodedRepo}`);
  if (!isRecord(repoInfo) || typeof repoInfo.default_branch !== 'string') {
    throw new Error('GitHub did not return repository metadata.');
  }
  const tree = await githubRequest(`/repos/${encodeURIComponent(owner)}/${encodedRepo}/git/trees/${encodeURIComponent(repoInfo.default_branch)}?recursive=1`);
  if (!isRecord(tree) || !Array.isArray(tree.tree)) throw new Error('GitHub did not return a repository tree.');
  const entries = tree.tree.flatMap((item) =>
    isRecord(item) && typeof item.path === 'string'
      ? [`${item.type === 'tree' ? '📁' : '📄'} ${item.path}`]
      : [],
  );
  return `# ${owner}/${repo} · ${repoInfo.default_branch}\n\n${truncate(entries.join('\n'), limit)}`;
}

function grepLocal(pattern: string, context: WebCmdContext, limit: number): string {
  if (!pattern) throw new Error('Use /grep <pattern>.');
  const needle = pattern.toLocaleLowerCase();
  const matches: string[] = [];
  const addLines = (label: string, content: string) => {
    content.split(/\r?\n/).forEach((line, index) => {
      if (line.toLocaleLowerCase().includes(needle)) matches.push(`${label}:${index + 1}: ${line.trim()}`);
    });
  };
  context.files?.forEach((file) => addLines(file.name, file.content));
  context.lorebookEntries?.filter((entry) => entry.enabled !== false)
    .forEach((entry) => addLines(`Lorebook/${entry.name}`, entry.content));
  return matches.length ? truncate(matches.join('\n'), limit) : `No local matches for "${pattern}".`;
}

export function extractOutline(files: WebCmdFile[], limit = DEFAULT_WEB_CMD_CHAR_LIMIT): string {
  const declarationPattern = /^\s*(?:(?:export|default|declare|abstract|async|public|private|protected|static|readonly)\s+)*(?:function|class|interface|type|enum|namespace)\s+[A-Za-z_$][\w$]*(?:[\s\S]*?)?(?:\{|;|=>)?\s*$/;
  const componentPattern = /^\s*(?:(?:export|default)\s+)*(?:const|let|var)\s+[A-Z][A-Za-z0-9_$]*\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/;
  const headingPattern = /^\s{0,3}#{1,6}\s+\S/;
  const signatures: string[] = [];
  for (const file of files) {
    const lines = file.content.split(/\r?\n/);
    const found = lines.flatMap((line) => {
      const trimmed = line.trim();
      return headingPattern.test(line) || declarationPattern.test(line) || componentPattern.test(line)
        ? [trimmed]
        : [];
    });
    if (found.length) signatures.push(`## ${file.name}\n${[...new Set(found)].join('\n')}`);
  }
  return signatures.length
    ? truncate(signatures.join('\n\n'), limit)
    : 'No function, class, component, or heading signatures found in attached files.';
}

async function memorySearch(query: string, context: WebCmdContext, limit: number): Promise<string> {
  if (!query) throw new Error('Use /mem <query>.');
  if (!context.memoryScope) return 'No memory graph is selected for this workspace.';
  const graph = await loadGraph(context.memoryScope.workspaceId, context.memoryScope.characterId);
  const result = retrieveContext(graph, query, 12);
  return truncate(result.context || 'No relevant active memory facts or episodes found.', limit);
}

async function grepWithMemory(pattern: string, context: WebCmdContext, limit: number): Promise<string> {
  if (!pattern) throw new Error('Use /grep <pattern>.');
  const local = grepLocal(pattern, context, limit);
  const parts = local.startsWith('No local matches') ? [] : [local];
  if (context.memoryScope) {
    const graph = await loadGraph(context.memoryScope.workspaceId, context.memoryScope.characterId);
    const needle = pattern.toLocaleLowerCase();
    const facts = graph.edges.filter((edge) =>
      edge.invalidAt === null &&
      `${edge.fact} ${edge.relation} ${edge.keywords.join(' ')}`.toLocaleLowerCase().includes(needle),
    ).map((edge) => {
      const source = graph.entities.find((entity) => entity.id === edge.sourceEntityId)?.name ?? edge.sourceEntityId;
      const target = graph.entities.find((entity) => entity.id === edge.targetEntityId)?.name ?? edge.targetEntityId;
      return `Memory: ${source} ${edge.relation} ${target}: ${edge.fact}`;
    });
    parts.push(...facts);
  }
  return parts.length ? truncate(parts.join('\n'), limit) : `No local matches for "${pattern}".`;
}

export async function executeWebCommand(
  command: string,
  arg: string,
  context: WebCmdContext = {},
): Promise<WebCmdResult> {
  const normalized = command.trim().replace(/^\//, '').toLowerCase();
  const limit = boundedLimit(context);
  let output: string;
  switch (normalized) {
    case 'help':
      output = HELP_TEXT;
      break;
    case 'fetch':
      output = await fetchPage(arg, limit);
      break;
    case 'gh':
      output = await githubContent(arg, limit);
      break;
    case 'grep':
      output = await grepWithMemory(arg, context, limit);
      break;
    case 'outline':
      output = extractOutline(context.files ?? [], limit);
      break;
    case 'mem':
      output = await memorySearch(arg, context, limit);
      break;
    case 'sh':
      if (!context.openCodeDispatch) {
        output = 'Local OpenCode bridge mode is required. Enable the local OpenCode Server connection in Dev Swarm first.';
      } else if (!arg) {
        throw new Error('Use /sh <command>.');
      } else {
        output = truncate(await context.openCodeDispatch(arg), limit);
      }
      break;
    default:
      throw new Error(`Unknown web command "${command}". Run /help to list available commands.`);
  }
  return { command: normalized, output: truncate(output, limit), tokensUsed: 0 };
}

export async function runSlashCommand(input: string, context: WebCmdContext = {}): Promise<WebCmdResult> {
  const parsed = parseCommand(input);
  return executeWebCommand(parsed.command, parsed.arg, context);
}

export function getWebCmdHelp(): string {
  return HELP_TEXT;
}
