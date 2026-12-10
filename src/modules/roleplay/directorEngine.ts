import type { ChatMessage } from '../../types';

export interface DirectorState {
  recentTurns: string[];
  tension: number;
  turnsSinceBeat: number;
}

export interface DirectorAssessment {
  state: DirectorState;
  shouldNarrate: boolean;
  reason: 'repetition' | 'stalled-scene' | null;
}

export function createDirectorState(): DirectorState {
  return { recentTurns: [], tension: 0, turnsSinceBeat: 0 };
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

function isNearDuplicate(first: string, second: string): boolean {
  if (!first || !second) return false;
  if (first === second) return true;
  const firstWords = new Set(first.split(' '));
  const secondWords = new Set(second.split(' '));
  const intersection = [...firstWords].filter((word) => secondWords.has(word)).length;
  return intersection / Math.max(firstWords.size, secondWords.size) > 0.82;
}

export class DirectorEngine {
  private state = createDirectorState();

  reset(): void {
    this.state = createDirectorState();
  }

  assess(message: ChatMessage, recentMessages: ChatMessage[]): DirectorAssessment {
    const text = normalize(message.content);
    const markers = /\b(attack|threat|danger|chase|fight|wound|urgent|betray|storm|alarm|panic)\b/.test(text);
    const deescalation = /\b(rest|safe|quiet|calm|resolve|apolog|laugh|peace)\b/.test(text);
    const tension = Math.max(0, Math.min(5, this.state.tension + (markers ? 1 : 0) - (deescalation ? 1 : 0)));
    const recentTurns = [...this.state.recentTurns, text].slice(-4);
    const repeated = recentTurns.length >= 3 &&
      isNearDuplicate(recentTurns[recentTurns.length - 1], recentTurns[recentTurns.length - 2]) &&
      isNearDuplicate(recentTurns[recentTurns.length - 2], recentTurns[recentTurns.length - 3]);
    const turnsSinceBeat = this.state.turnsSinceBeat + 1;
    const stalled = turnsSinceBeat >= 7 && recentMessages.slice(-5).every((item) => item.content.length < 220);
    const reason = repeated && turnsSinceBeat >= 3 ? 'repetition' : stalled ? 'stalled-scene' : null;
    this.state = {
      recentTurns: reason ? [text] : recentTurns,
      tension,
      turnsSinceBeat: reason ? 0 : turnsSinceBeat,
    };
    return { state: { ...this.state }, shouldNarrate: reason !== null, reason };
  }

  getState(): DirectorState {
    return { ...this.state, recentTurns: [...this.state.recentTurns] };
  }
}

export function buildNarratorBeatPrompt(
  messages: ChatMessage[],
  tension: number,
  reason: DirectorAssessment['reason'],
): string {
  const transcript = messages.slice(-8).map((message) => {
    const speaker = message.role === 'user' ? 'User' : message.characterName ?? 'Character';
    return `${speaker}: ${message.content}`;
  }).join('\n');
  return [
    `Write one concise narrator beat to move the scene forward. Scene tension is ${tension}/5.`,
    `Reason: ${reason ?? 'scene pacing'}.`,
    'Introduce a grounded environmental change, consequence, or actionable opening; do not resolve the scene or repeat dialogue.',
    'Return only the narration, 1-3 sentences.',
    'Recent transcript:',
    transcript,
  ].join('\n');
}
