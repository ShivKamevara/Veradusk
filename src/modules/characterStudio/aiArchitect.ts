import { z } from 'zod';
import { apiPool, type ApiChatMessage, type StreamOptions } from '../../core/apiPool';
import { getCachedResponse, getFastUtilityModelHash, setCachedResponse } from '../../core/responseCache';
import type { CharacterCardV2 } from '../../types';
import { createCharacterCard, parseCharacterCard } from './cardCodec';

const contradictionSchema = z.object({
  issues: z.array(z.object({
    category: z.enum(['timeline', 'physical', 'lore', 'voice', 'other']),
    field: z.string(),
    explanation: z.string(),
    suggestedText: z.string(),
  })),
});

export interface ContradictionIssue {
  id: string;
  category: 'timeline' | 'physical' | 'lore' | 'voice' | 'other';
  field: string;
  explanation: string;
  suggestedText: string;
}

async function complete(role: 'creative' | 'fast_utility', messages: ApiChatMessage[], options: StreamOptions = {}): Promise<string> {
  const stream = apiPool.streamChat(role, messages, undefined, options);
  const reader = stream.getReader();
  let output = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return output;
      output += value;
    }
  } finally {
    reader.releaseLock();
  }
}

interface JsonScan {
  inString: boolean;
  escaped: boolean;
  stack: Array<{ bracket: '{' | '['; index: number }>;
}

function scanJson(text: string): JsonScan {
  const stack: JsonScan['stack'] = [];
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{' || character === '[') stack.push({ bracket: character, index });
    else if (character === '}' || character === ']') {
      const expected = character === '}' ? '{' : '[';
      if (stack.at(-1)?.bracket === expected) stack.pop();
    }
  }
  return { inString, escaped, stack };
}

function completeJson(text: string): { repaired: string; openStack: JsonScan['stack'] } {
  let result = text;
  const scan = scanJson(result);
  if (scan.inString) {
    if (scan.escaped) result += '\\';
    result += '"';
  }
  const { stack } = scanJson(result);
  const openStack = [...stack];
  for (const open of [...stack].reverse()) {
    result += open.bracket === '{' ? '}' : ']';
  }
  return { repaired: result, openStack };
}

function lastCommaOutsideString(text: string): number {
  let inString = false;
  let escaped = false;
  let comma = -1;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === ',') comma = index;
  }
  return comma;
}

export function repairTruncatedJson(raw: string): string {
  const withoutFences = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '');
  const start = withoutFences.indexOf('{');
  if (start < 0) throw new Error('The model did not return a JSON object.');
  let candidate = withoutFences.slice(start).trim();

  while (candidate.length > 0) {
    const { repaired, openStack } = completeJson(candidate);
    try {
      JSON.parse(repaired) as unknown;
      return repaired;
    } catch {
      const comma = lastCommaOutsideString(repaired);
      if (comma >= 0) {
        candidate = repaired.slice(0, comma).trimEnd();
        continue;
      }
      const deepestOpen = openStack.at(-1);
      if (!deepestOpen) break;
      const next = repaired.slice(0, deepestOpen.index + 1);
      candidate = next.length < candidate.length
        ? next
        : repaired.slice(0, deepestOpen.index);
    }
  }

  throw new Error('The model returned incomplete or malformed JSON that could not be repaired.');
}

function extractJson(text: string): unknown {
  try {
    return JSON.parse(repairTruncatedJson(text)) as unknown;
  } catch (error) {
    if (error instanceof Error && error.message.includes('JSON')) {
      throw new Error(`${error.message} Try again with a more specific concept.`);
    }
    throw error;
  }
}

export interface CharacterGenerationResult {
  card: CharacterCardV2;
  avatarWasSent: boolean;
}

export async function generateCharacterCard(
  concept: string,
  avatarDataUrl?: string,
): Promise<CharacterGenerationResult> {
  if (!concept.trim()) throw new Error('Describe the character concept first.');
  const visionEndpoint = avatarDataUrl ? apiPool.getEndpointForRole('creative', true) : undefined;
  const endpoint = visionEndpoint ?? apiPool.getEndpointForRole('creative');
  if (!endpoint) throw new Error('Configure an enabled endpoint assigned to the creative role first.');
  const userContent: ApiChatMessage['content'] = avatarDataUrl && visionEndpoint
    ? [
        { type: 'text', text: `Character concept:\n${concept}` },
        { type: 'image_url', image_url: { url: avatarDataUrl, detail: 'auto' } },
      ]
    : concept;
  const raw = await complete('creative', [
    {
      role: 'system',
      content: [
        'You are a precise Character Card V2 architect. Return only one complete valid JSON object, no markdown or commentary.',
        'Use exactly spec="chara_card_v2" and spec_version="2.0". Include data.name, description, personality, backstory, scenario, first_mes, alternate_greetings (array), mes_example, creator_notes, character_book.entries, and extensions.',
        'Use this exact JSON shape and field types; personality and the text fields must be strings, never objects:',
        '{"spec":"chara_card_v2","spec_version":"2.0","data":{"name":"string","description":"string","personality":"string (NOT an object)","backstory":"string","scenario":"string","first_mes":"string","alternate_greetings":[],"mes_example":"string","creator_notes":"string","tags":[],"character_book":{"entries":[{"keys":["keyword1","keyword2"],"content":"string","enabled":true,"insertion_order":0,"case_sensitive":false}]},"extensions":{}}}',
        'Make all facts mutually consistent. Give each trait an observable behavioral expression. Do not invent user identity or claim hidden knowledge. Keep prose specific and concise; no generic filler.',
        'If the character concept describes a mute, non-speaking, feral, non-verbal, or self-control-impaired character, never write spoken dialogue or quoted words for them in first_mes or examples. Express them only through physical actions, body language, expressions, and non-verbal sounds.',
        'Lorebook entries must have keys, content, enabled, insertion_order, and case_sensitive.',
      ].join('\n'),
    },
    { role: 'user', content: userContent },
  ], {
    ...(avatarDataUrl && visionEndpoint ? { requireVision: true } : {}),
    maxTokens: Math.max(endpoint.maxTokens ?? 4096, 4096),
  });
  const card = parseCharacterCard(extractJson(raw));
  return { card, avatarWasSent: Boolean(avatarDataUrl && visionEndpoint) };
}

export async function generateExampleExchanges(card: CharacterCardV2): Promise<string> {
  const raw = await complete('creative', [
    {
      role: 'system',
      content: 'Write exactly three distinct, grounded example exchanges in SillyTavern mes_example format. Use {{user}}: and {{char}}: labels, no preface, no markdown. Keep {{char}} in character and avoid author notes.',
    },
    { role: 'user', content: JSON.stringify(card.data) },
  ], { maxTokens: 1200 });
  const examples = raw.trim().replace(/^```(?:text)?\s*/i, '').replace(/\s*```$/, '');
  if (!examples.includes('{{char}}:') || !examples.includes('{{user}}:')) {
    throw new Error('The model response did not contain grounded {{user}} / {{char}} example exchanges.');
  }
  return examples;
}

export async function generateSampleReply(card: CharacterCardV2, samplePrompt: string): Promise<string> {
  if (!samplePrompt.trim()) throw new Error('Enter a sample user prompt to test.');
  return complete('creative', [
    {
      role: 'system',
      content: `Respond only as ${card.data.name}. Use this character card as ground truth. Do not narrate the user's actions.\n${JSON.stringify(card.data)}`,
    },
    { role: 'user', content: samplePrompt },
  ], { maxTokens: 700 });
}

export async function enhanceExamples(card: CharacterCardV2): Promise<string> {
  if (!card.data.mes_example.trim()) throw new Error('Add example exchanges before enhancing them.');
  const raw = await complete('creative', [
    {
      role: 'system',
      content: 'Edit the provided example dialogue only. Preserve its events and meaning while tightening pacing, distinct character voice, and natural turn-taking. Return only the revised {{user}} / {{char}} dialogue.',
    },
    {
      role: 'user',
      content: JSON.stringify({ character: card.data, examples: card.data.mes_example }),
    },
  ], { maxTokens: 1200 });
  const examples = raw.trim().replace(/^```(?:text)?\s*/i, '').replace(/\s*```$/, '');
  if (!examples.includes('{{char}}:') || !examples.includes('{{user}}:')) {
    throw new Error('The model returned dialogue without the required example labels.');
  }
  return examples;
}

export async function scrubContradictions(card: CharacterCardV2): Promise<ContradictionIssue[]> {
  const messages: ApiChatMessage[] = [
    {
      role: 'system',
      content: [
        'Audit this character card for concrete contradictions between description, personality, backstory, lorebook, and examples.',
        'Look for timeline, physical, and lore conflicts; report only actionable contradictions, not stylistic preferences.',
        'Return strict JSON: {"issues":[{"category":"timeline|physical|lore|voice|other","field":"description|personality|backstory|mes_example|character_book.entries.N.content","explanation":"short reason","suggestedText":"replacement for that field"}]}.',
        'If there are no contradictions, return {"issues":[]}.',
      ].join(' '),
    },
    { role: 'user', content: JSON.stringify(card.data) },
  ];
  const maxTokens = 1200;
  const cachePrompt = JSON.stringify({ messages, maxTokens });
  const modelHash = await getFastUtilityModelHash();
  const cached = modelHash ? await getCachedResponse('fast-utility', cachePrompt, modelHash) : undefined;
  const raw = cached ?? await complete('fast_utility', messages, { maxTokens });
  const parsed = contradictionSchema.safeParse(extractJson(raw));
  if (!parsed.success) throw new Error('The contradiction audit returned an invalid result.');
  if (modelHash && cached === undefined) await setCachedResponse('fast-utility', cachePrompt, modelHash, raw);
  return parsed.data.issues.map((issue, index) => ({ ...issue, id: `issue-${index}` }));
}

export function applyContradictionFix(card: CharacterCardV2, issue: ContradictionIssue): CharacterCardV2 {
  const next = structuredClone(card);
  if (issue.field === 'description' || issue.field === 'personality' || issue.field === 'backstory' || issue.field === 'mes_example') {
    next.data[issue.field] = issue.suggestedText;
    return next;
  }
  const entryMatch = /^character_book\.entries\.(\d+)\.content$/.exec(issue.field);
  if (entryMatch) {
    const index = Number(entryMatch[1]);
    const entries = next.data.character_book?.entries;
    if (entries?.[index]) entries[index].content = issue.suggestedText;
    else throw new Error('The contradiction points to a lorebook entry that no longer exists.');
    return next;
  }
  throw new Error(`The contradiction audit returned an unsupported target field: ${issue.field}`);
}

export function emptyArchitectCard(): CharacterCardV2 {
  return createCharacterCard();
}
