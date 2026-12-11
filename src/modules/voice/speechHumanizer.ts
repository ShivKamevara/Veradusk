import type { VoiceProfile } from '../../types';

export type SpeechRole = 'narrator' | 'character';
export type HumanizerExpressiveness = 'off' | 'subtle' | 'expressive';

export interface SpeechSegment {
  role: SpeechRole;
  speaker?: string;
  text: string;
}

export interface SpeechChunk extends SpeechSegment {
  pitch: number;
  rate: number;
  pauseAfterMs: number;
}

const VOICE_MIN_PITCH = 0;
const VOICE_MAX_PITCH = 2;
const VOICE_MIN_RATE = 0.5;
const VOICE_MAX_RATE = 2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function matchingCloseIndex(text: string, start: number, opening: string, closing: string): number {
  let depth = 1;
  for (let index = start + 1; index < text.length; index += 1) {
    if (opening === '(' && text[index] === opening) depth += 1;
    if (text[index] === closing) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function cleanSpeakerPrefixes(text: string): { text: string; speaker?: string } {
  let speaker: string | undefined;
  const cleaned = text.replace(/(^|\n)[ \t]*\[([^\]\n]+)\][ \t]*:[ \t]*/g, (_match, lineStart: string, name: string) => {
    speaker ??= name.trim();
    return lineStart;
  });
  return { text: cleaned.trim(), ...(speaker ? { speaker } : {}) };
}

function splitNarrationQuotes(text: string): Array<{ text: string; role: SpeechRole }> {
  const parts: Array<{ text: string; role: SpeechRole }> = [];
  let start = 0;
  let cursor = 0;
  while (cursor < text.length) {
    const opening = text[cursor];
    if (opening !== '"' && opening !== '“') {
      cursor += 1;
      continue;
    }
    const closing = opening === '“' ? '”' : '"';
    const closeIndex = matchingCloseIndex(text, cursor, opening, closing);
    if (closeIndex < 0) {
      cursor += 1;
      continue;
    }
    if (cursor > start) parts.push({ text: text.slice(start, cursor), role: 'narrator' });
    parts.push({ text: text.slice(cursor + 1, closeIndex), role: 'character' });
    start = closeIndex + 1;
    cursor = start;
  }
  if (start < text.length) parts.push({ text: text.slice(start), role: 'narrator' });
  return parts;
}

export function parseSpeechSegments(text: string, defaultRole: SpeechRole = 'character'): SpeechSegment[] {
  const segments: SpeechSegment[] = [];
  let cursor = 0;
  let plainStart = 0;
  let pendingSpeaker: string | undefined;

  const append = (value: string, role: SpeechRole) => {
    const cleaned = cleanSpeakerPrefixes(value);
    pendingSpeaker = cleaned.speaker ?? pendingSpeaker;
    if (!cleaned.text) return;
    const speaker = pendingSpeaker;
    pendingSpeaker = undefined;
    const previous = segments[segments.length - 1];
    if (previous && previous.role === role && previous.speaker === speaker) {
      previous.text += `${/^\s/.test(value) ? ' ' : ''}${cleaned.text}`;
    } else {
      segments.push({ role, ...(speaker ? { speaker } : {}), text: cleaned.text });
    }
  };

  const appendPlain = (end: number) => {
    append(text.slice(plainStart, end), defaultRole);
  };

  while (cursor < text.length) {
    const marker = text[cursor];
    const isNarration = marker === '*' || marker === '(';
    const isSpeech = marker === '"' || marker === '“';
    if (!isNarration && !isSpeech) {
      cursor += 1;
      continue;
    }

    const closing = marker === '(' ? ')' : marker === '“' ? '”' : marker;
    const closeIndex = matchingCloseIndex(text, cursor, marker, closing);
    if (closeIndex < 0) {
      cursor += 1;
      continue;
    }

    appendPlain(cursor);
    const enclosed = text.slice(cursor + 1, closeIndex);
    if (isNarration) {
      for (const part of splitNarrationQuotes(enclosed)) append(part.text, part.role);
    } else {
      append(enclosed, 'character');
    }
    cursor = closeIndex + 1;
    plainStart = cursor;
  }

  appendPlain(text.length);
  return segments;
}

function splitAtClausePunctuation(text: string): string[] {
  const chunks: string[] = [];
  let start = 0;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '.') {
      let end = index + 1;
      while (text[end] === '.') end += 1;
      chunks.push(text.slice(start, end).trim());
      start = end;
      index = end - 1;
    } else if (character === '!' || character === '?' || character === '—' || character === '…') {
      let end = index + 1;
      while (text[end] === '!' || text[end] === '?' || text[end] === '—' || text[end] === '…') end += 1;
      chunks.push(text.slice(start, end).trim());
      start = end;
      index = end - 1;
    }
  }

  const remainder = text.slice(start).trim();
  if (remainder) chunks.push(remainder);
  return chunks.filter(Boolean);
}

function endingPunctuation(text: string): string {
  return text.match(/[.!?—…]+[\]"'”’)]*$/)?.[0] ?? '';
}

function prosodyForChunk(
  text: string,
  baseVoice: VoiceProfile,
  expressiveness: HumanizerExpressiveness,
): { pitch: number; rate: number } {
  const intensity = expressiveness === 'off' ? 0 : expressiveness === 'subtle' ? 1 : 1.8;
  let pitch = baseVoice.pitch;
  let rate = baseVoice.rate;
  const ending = endingPunctuation(text);
  const whisper = /\b(?:whisper(?:s|ed|ing)?|softly|under\s+(?:their|his|her)\s+breath)\b/i.test(text);

  if (ending.includes('?')) pitch += 0.045 * intensity;
  if (ending.includes('!')) {
    pitch += 0.025 * intensity;
    rate += 0.025 * intensity;
  }
  if (ending.includes('…') || ending.includes('...') || whisper) {
    pitch -= 0.025 * intensity;
    rate -= (whisper ? 0.075 : 0.055) * intensity;
  }

  return {
    pitch: clamp(pitch, VOICE_MIN_PITCH, VOICE_MAX_PITCH),
    rate: clamp(rate, VOICE_MIN_RATE, VOICE_MAX_RATE),
  };
}

export function chunkSpeechSegments(
  segments: SpeechSegment[],
  baseVoice: VoiceProfile,
  expressiveness: HumanizerExpressiveness = 'subtle',
): SpeechChunk[] {
  const chunks: SpeechChunk[] = [];
  for (const segment of segments) {
    const textChunks = splitAtClausePunctuation(segment.text);
    textChunks.forEach((text, index) => {
      const ending = endingPunctuation(text);
      const finalChunk = index === textChunks.length - 1;
      const nextSegment = finalChunk ? segments[segments.indexOf(segment) + 1] : undefined;
      const punctuationPause = ending.includes('—') ? 120 : ending ? 280 : 120;
      const pauseAfterMs = !finalChunk
        ? punctuationPause
        : segment.role === 'narrator' && nextSegment?.role === 'character'
          ? 350
          : 0;
      chunks.push({
        ...segment,
        text,
        ...prosodyForChunk(text, baseVoice, expressiveness),
        pauseAfterMs,
      });
    });
  }
  return chunks;
}

export function getHumanizerPauseAfter(
  current: SpeechChunk,
  next: SpeechChunk | undefined,
): number {
  if (!next) return current.pauseAfterMs;
  if (current.role === 'narrator' && next.role === 'character') return 350;
  return current.pauseAfterMs;
}
