import { z } from 'zod';
import type { CharacterBook, CharacterBookEntry, CharacterCardV2 } from '../../types';

export const CharacterCardV2Schema = z.object({
  spec: z.literal('chara_card_v2'),
  spec_version: z.literal('2.0'),
  data: z.object({
    name: z.string().min(1),
    description: z.string(),
    personality: z.string(),
    backstory: z.string().optional(),
    scenario: z.string(),
    first_mes: z.string(),
    mes_example: z.string(),
    creator_notes: z.string(),
    system_prompt: z.string().optional(),
    post_history_instructions: z.string().optional(),
    alternate_greetings: z.array(z.string()).optional(),
    character_book: z.object({
      name: z.string().optional(),
      description: z.string().optional(),
      scan_depth: z.number().optional(),
      token_budget: z.number().optional(),
      recursive_scanning: z.boolean().optional(),
      extensions: z.record(z.string(), z.unknown()).optional(),
      entries: z.array(z.object({
        keys: z.array(z.string()),
        content: z.string(),
        enabled: z.boolean(),
        insertion_order: z.number(),
        case_sensitive: z.boolean(),
        name: z.string().optional(),
        priority: z.number().optional(),
        id: z.number().optional(),
        comment: z.string().optional(),
        selective: z.boolean().optional(),
        secondary_keys: z.array(z.string()).optional(),
        constant: z.boolean().optional(),
        position: z.enum(['before_char', 'after_char']).optional(),
        extensions: z.record(z.string(), z.unknown()).optional(),
      }).passthrough()).optional(),
    }).passthrough().optional(),
    tags: z.array(z.string()).optional(),
    creator: z.string().optional(),
    character_version: z.string().optional(),
    extensions: z.record(z.string(), z.unknown()),
  }).passthrough(),
}).passthrough();

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function flattenReadableString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    return value.map(flattenReadableString).filter(Boolean).join('\n');
  }
  if (isRecord(value)) {
    return Object.entries(value)
      .map(([key, item]) => {
        const flattened = flattenReadableString(item);
        return flattened ? `${key}: ${flattened}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return String(value);
}

function normalizeStringArray(value: unknown): string[] {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return values.map(flattenReadableString).filter((item) => item.length > 0);
}

function normalizeBookEntry(value: unknown, index: number): JsonRecord {
  const entry = isRecord(value) ? value : {};
  const keys = Array.isArray(entry.keys)
    ? entry.keys
    : Array.isArray(entry.keywords)
      ? entry.keywords
      : typeof entry.keys === 'string'
        ? entry.keys.split(',').map((item) => item.trim()).filter(Boolean)
        : [];
  return {
    ...entry,
    keys: normalizeStringArray(keys),
    content: flattenReadableString(entry.content ?? ''),
    enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
    insertion_order: typeof entry.insertion_order === 'number' && Number.isFinite(entry.insertion_order)
      ? entry.insertion_order
      : index,
    case_sensitive: typeof entry.case_sensitive === 'boolean' ? entry.case_sensitive : false,
    secondary_keys: normalizeStringArray(entry.secondary_keys),
    extensions: isRecord(entry.extensions) ? entry.extensions : {},
  };
}

export function normalizeRawCardPayload(value: unknown): unknown {
  if (!isRecord(value)) return value;
  let root = value;
  for (let depth = 0; depth < 3; depth += 1) {
    const wrapped = isRecord(root.card) ? root.card : isRecord(root.character) ? root.character : undefined;
    if (!wrapped) break;
    root = wrapped;
  }

  const data = isRecord(root.data) ? { ...root.data } : {
    ...Object.fromEntries(
      ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'character_book']
        .filter((key) => key in root)
        .map((key) => [key, root[key]]),
    ),
  };

  for (const field of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes'] as const) {
    data[field] = flattenReadableString(data[field] ?? '');
  }
  if ('name' in data) {
    data.name = flattenReadableString(data.name);
  }

  data.alternate_greetings = normalizeStringArray(data.alternate_greetings);
  data.tags = normalizeStringArray(data.tags);
  data.extensions = isRecord(data.extensions) ? data.extensions : {};

  if (data.character_book !== undefined) {
    const book = isRecord(data.character_book) ? { ...data.character_book } : {};
    const entries = Array.isArray(book.entries) ? book.entries : [];
    book.entries = entries.map(normalizeBookEntry);
    book.extensions = isRecord(book.extensions) ? book.extensions : {};
    data.character_book = book;
  }

  return {
    ...root,
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data,
  };
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function parseCharacterCard(value: unknown): CharacterCardV2 {
  const normalized = normalizeRawCardPayload(value);
  const parsed = CharacterCardV2Schema.safeParse(normalized);
  if (!parsed.success) {
    throw new Error(`Invalid Character Card V2: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
  }
  return parsed.data as CharacterCardV2;
}

export function createCharacterCard(name = 'Untitled Character'): CharacterCardV2 {
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name,
      description: '',
      personality: '',
      backstory: '',
      scenario: '',
      first_mes: '',
      alternate_greetings: [],
      mes_example: '',
      creator_notes: '',
      character_book: { entries: [] },
      extensions: {},
    },
  };
}

export function importCharacterCardJson(json: string): CharacterCardV2 {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('The character file is not valid JSON.');
  }
  return parseCharacterCard(value);
}

export function exportCharacterCardJson(card: CharacterCardV2): string {
  return JSON.stringify(parseCharacterCard(card), null, 2);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readPngTextChunks(png: Uint8Array): string[] {
  const values: string[] = [];
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = view.getUint32(offset);
    const type = textDecoder.decode(png.subarray(offset + 4, offset + 8));
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > png.length) throw new Error('The PNG contains a truncated chunk.');
    if (type === 'tEXt') {
      const chunk = png.subarray(start, end);
      const separator = chunk.indexOf(0);
      if (separator > 0 && textDecoder.decode(chunk.subarray(0, separator)) === 'chara') {
        values.push(textDecoder.decode(chunk.subarray(separator + 1)));
      }
    }
    offset = end + 4;
    if (type === 'IEND') break;
  }
  return values;
}

function makeTextChunk(keyword: string, value: string): Uint8Array {
  const type = textEncoder.encode('tEXt');
  const payload = textEncoder.encode(`${keyword}\0${value}`);
  const chunk = new Uint8Array(payload.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.length);
  chunk.set(type, 4);
  chunk.set(payload, 8);
  view.setUint32(payload.length + 8, crc32(chunk.subarray(4, payload.length + 8)));
  return chunk;
}

export function importCharacterCardPng(png: ArrayBuffer): CharacterCardV2 {
  const bytes = new Uint8Array(png);
  if (bytes.length < 20 || !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new Error('The selected file is not a valid PNG image.');
  }
  const metadata = readPngTextChunks(bytes).at(-1);
  if (!metadata) throw new Error('This PNG has no Character Card V2 "chara" metadata.');
  let json: string;
  try {
    json = textDecoder.decode(base64ToBytes(metadata));
  } catch {
    throw new Error('The PNG character metadata is not valid base64.');
  }
  return importCharacterCardJson(json);
}

export function exportCharacterCardPng(png: ArrayBuffer, card: CharacterCardV2): Blob {
  const input = new Uint8Array(png);
  if (input.length < 20 || !PNG_SIGNATURE.every((byte, index) => input[index] === byte)) {
    throw new Error('Character Card V2 metadata can only be embedded in a PNG image.');
  }
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const chunks: Uint8Array[] = [];
  let offset = 8;
  let foundEnd = false;
  while (offset + 12 <= input.length) {
    const length = view.getUint32(offset);
    const type = textDecoder.decode(input.subarray(offset + 4, offset + 8));
    const end = offset + 12 + length;
    if (end > input.length) throw new Error('The PNG contains a truncated chunk.');
    const chunk = input.subarray(offset, end);
    if (type === 'tEXt') {
      const payload = input.subarray(offset + 8, offset + 8 + length);
      const separator = payload.indexOf(0);
      if (separator > 0 && textDecoder.decode(payload.subarray(0, separator)) === 'chara') {
        offset = end;
        continue;
      }
    }
    if (type === 'IEND') {
      foundEnd = true;
      chunks.push(makeTextChunk('chara', bytesToBase64(textEncoder.encode(exportCharacterCardJson(card)))));
    }
    chunks.push(chunk);
    offset = end;
    if (type === 'IEND') break;
  }
  if (!foundEnd) throw new Error('The PNG is missing its end chunk.');
  const length = 8 + chunks.reduce((total, chunk) => total + chunk.length, 0);
  const output = new Uint8Array(length);
  output.set(input.subarray(0, 8), 0);
  let outputOffset = 8;
  for (const chunk of chunks) {
    output.set(chunk, outputOffset);
    outputOffset += chunk.length;
  }
  return new Blob([output], { type: 'image/png' });
}

export async function compressAvatar(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file for the character avatar.');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Your browser could not create an image canvas.');
    const scale = Math.max(512 / bitmap.width, 512 / bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    context.drawImage(bitmap, (512 - width) / 2, (512 - height) / 2, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('The browser failed to encode the avatar as WebP.'));
      }, 'image/webp', 0.85);
    });
    if (blob.type !== 'image/webp') throw new Error('This browser cannot encode WebP images.');
    return blob;
  } finally {
    bitmap.close();
  }
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Unable to read the avatar image.'));
    reader.onload = () => {
      if (typeof reader.result !== 'string') reject(new Error('Unable to encode the avatar image.'));
      else resolve(reader.result);
    };
    reader.readAsDataURL(blob);
  });
}

export function createLorebookEntry(keys: string[] = []): CharacterBookEntry {
  return {
    keys,
    content: '',
    enabled: true,
    insertion_order: Date.now(),
    case_sensitive: false,
    extensions: {},
  };
}

export function emptyCharacterBook(): CharacterBook {
  return { entries: [] };
}

