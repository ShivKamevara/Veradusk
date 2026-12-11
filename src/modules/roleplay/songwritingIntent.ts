const songTerms = '(?:songs?|lyrics?|verses?|ballads?|poems?|lullab(?:y|ies)|chants?|choruses)';
const directSongRequest = new RegExp(`\\b(?:write|compose|create|make|craft|draft)\\b.{0,60}\\b${songTerms}\\b`, 'i');
const desireSongRequest = new RegExp(`\\b(?:i want|i would like|i\\x27d like|we want|we would like|we\\x27d like)\\b.{0,45}\\b${songTerms}\\b`, 'i');
const reversedSongRequest = new RegExp(`\\b${songTerms}\\b.{0,45}\\b(?:for me|for us|to sing|write|compose|create|make)\\b`, 'i');
const directSingRequest = /(?:^|[.!?]\s*)(?:please\s+)?(?:sing|hum|perform)\b/i;
const addressedSingRequest = /\b(?:can|could|would)\s+you\s+(?:please\s+)?(?:sing|hum|perform)\b|\blet(?:'s| us)\s+sing\b/i;
const requestedSinging = /\b(?:i want|i would like|i'd like|we want|we would like|we'd like)\b.{0,40}\b(?:you\s+)?to sing\b|\b(?:i want|i would like|i'd like|we want|we would like|we'd like)\b.{0,40}\bsinging\b(?!\s+(?:lesson|lessons|class|classes|practice|tips|advice))/i;

export function detectSongwritingIntent(message: string): boolean {
  const prompt = message.trim();
  if (!prompt) return false;
  return directSongRequest.test(prompt)
    || desireSongRequest.test(prompt)
    || reversedSongRequest.test(prompt)
    || directSingRequest.test(prompt)
    || addressedSingRequest.test(prompt)
    || requestedSinging.test(prompt);
}

export function hasLyricStanzas(message: string): boolean {
  const trimmed = message.trim();
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  const averageLineLength = lines.reduce((total, line) => total + line.length, 0) / lines.length;
  const mostlyShortLines = lines.filter((line) => line.length <= 110).length >= Math.ceil(lines.length * 0.75);
  const hasStanzaBreak = /\r?\n\s*\r?\n/.test(trimmed);
  return hasStanzaBreak
    || (lines.length === 2 && lines.every((line) => line.length <= 70))
    || (mostlyShortLines && (lines.length >= 4 || averageLineLength <= 60));
}
