import type { ApiEndpoint, VoiceProfile } from '../../types';
import { platformFetch } from '../../lib/platform';
import { cryptoVault } from '../../core/cryptoVault';
import {
  chunkSpeechSegments,
  getHumanizerPauseAfter,
  parseSpeechSegments,
  type HumanizerExpressiveness,
  type SpeechChunk,
  type SpeechRole,
} from '../voice/speechHumanizer';

export type VoiceMode = 'browser' | 'openai-compatible';
export type CharacterVoice = VoiceProfile;

export interface SpeechOptions {
  defaultRole?: SpeechRole;
  narratorVoice?: CharacterVoice;
  humanizer?: HumanizerExpressiveness;
  resolveCharacterVoice?: (speaker?: string) => CharacterVoice | undefined;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface RecognitionConstructor {
  new (): SpeechRecognitionLike;
}

const defaultVoice: CharacterVoice = { pitch: 1, rate: 1 };

function endpointUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path}`;
}

function voiceForChunk(chunk: SpeechChunk, fallback: CharacterVoice, options: SpeechOptions): CharacterVoice {
  if (chunk.role === 'narrator') return options.narratorVoice ?? fallback;
  return options.resolveCharacterVoice?.(chunk.speaker) ?? fallback;
}

export class VoiceEngine {
  private currentAudioUrl: string | null = null;
  private currentAudio: HTMLAudioElement | null = null;
  private recognition: SpeechRecognitionLike | null = null;
  private generation = 0;
  private pauseTimer: number | null = null;
  private pauseResolve: (() => void) | null = null;

  async speak(
    text: string,
    mode: VoiceMode,
    voice: CharacterVoice = defaultVoice,
    endpoint?: ApiEndpoint,
    options: SpeechOptions = {},
  ): Promise<void> {
    this.stop();
    const requestId = this.generation;
    cryptoVault.setActivity('voice-tts', true);
    try {
      if (mode === 'openai-compatible' && !endpoint) {
        throw new Error('Choose an API endpoint for text-to-speech.');
      }

      const segments = parseSpeechSegments(text, options.defaultRole ?? 'character');
      const chunks = segments.flatMap((segment) => {
        const baseVoice = voiceForChunk(
          { ...segment, pitch: voice.pitch, rate: voice.rate, pauseAfterMs: 0 },
          voice,
          options,
        );
        return chunkSpeechSegments([segment], baseVoice, options.humanizer ?? 'subtle');
      });

      for (let index = 0; index < chunks.length; index += 1) {
        if (requestId !== this.generation) return;
        const chunk = chunks[index];
        const chunkVoice = voiceForChunk(chunk, voice, options);
        if (mode === 'openai-compatible') {
          await this.speakRemoteChunk(chunk.text, chunkVoice, endpoint!, requestId);
        } else {
          await this.speakBrowserChunk(chunk, chunkVoice, requestId);
        }

        const nextChunk = chunks[index + 1];
        const pause = getHumanizerPauseAfter(chunk, nextChunk);
        if (pause > 0) await this.wait(pause, requestId);
      }
    } finally {
      if (requestId === this.generation) {
        this.releaseAudioUrl();
        cryptoVault.setActivity('voice-tts', false);
      }
    }
  }

  startListening(
    onText: (text: string) => void,
    onError: (message: string) => void,
    onEnd?: () => void,
  ): void {
    this.stopListening();
    const speechWindow = window as Window & {
      SpeechRecognition?: RecognitionConstructor;
      webkitSpeechRecognition?: RecognitionConstructor;
    };
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) throw new Error('Speech recognition is not available in this browser.');
    const recognition = new Recognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = navigator.language;
    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript;
      if (transcript) onText(transcript);
    };
    recognition.onerror = (event) => onError(`Microphone recognition failed: ${event.error}.`);
    recognition.onend = () => {
      if (this.recognition === recognition) this.recognition = null;
      onEnd?.();
    };
    this.recognition = recognition;
    recognition.start();
  }

  stop(): void {
    this.generation += 1;
    window.speechSynthesis?.cancel();
    if (this.pauseTimer !== null) {
      window.clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    this.pauseResolve?.();
    this.pauseResolve = null;
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.currentTime = 0;
      const onended = this.currentAudio.onended;
      this.currentAudio.onended = null;
      onended?.call(this.currentAudio, new Event('ended'));
    }
    this.releaseAudioUrl();
    cryptoVault.setActivity('voice-tts', false);
  }

  stopListening(): void {
    this.recognition?.stop();
    this.recognition = null;
  }

  getBrowserVoices(): SpeechSynthesisVoice[] {
    return typeof window !== 'undefined' && 'speechSynthesis' in window
      ? window.speechSynthesis.getVoices()
      : [];
  }

  loadBrowserVoices(timeoutMs = 1500): Promise<SpeechSynthesisVoice[]> {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return Promise.resolve([]);
    const synthesis = window.speechSynthesis;
    const voices = synthesis.getVoices();
    if (voices.length > 0) return Promise.resolve(voices);
    return new Promise((resolve) => {
      const finish = () => {
        window.clearTimeout(timer);
        synthesis.removeEventListener('voiceschanged', finish);
        resolve(synthesis.getVoices());
      };
      const timer = window.setTimeout(finish, timeoutMs);
      synthesis.addEventListener('voiceschanged', finish, { once: true });
    });
  }

  private async speakBrowserChunk(
    chunk: SpeechChunk,
    voice: CharacterVoice,
    requestId: number,
  ): Promise<void> {
    if (!('speechSynthesis' in window)) throw new Error('Browser speech synthesis is unavailable.');
    const selectedVoice = voice.voiceURI
      ? this.getBrowserVoices().find((candidate) => candidate.voiceURI === voice.voiceURI)
      : voice.voiceName
        ? this.getBrowserVoices().find((candidate) => candidate.name === voice.voiceName)
        : undefined;
    const utterance = new SpeechSynthesisUtterance(chunk.text);
    utterance.pitch = chunk.pitch;
    utterance.rate = chunk.rate;
    if (selectedVoice) utterance.voice = selectedVoice;
    await new Promise<void>((resolve, reject) => {
      utterance.onend = () => resolve();
      utterance.onerror = (event) => {
        if (requestId !== this.generation || event.error === 'canceled' || event.error === 'interrupted') resolve();
        else reject(new Error(`Speech synthesis failed: ${event.error}.`));
      };
      window.speechSynthesis.speak(utterance);
    });
  }

  private async speakRemoteChunk(
    text: string,
    voice: CharacterVoice,
    endpoint: ApiEndpoint,
    requestId: number,
  ): Promise<void> {
    const response = await platformFetch(endpointUrl(endpoint.baseUrl, 'audio/speech'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: endpoint.model,
        input: text,
        voice: voice.apiVoice || 'alloy',
        response_format: 'mp3',
      }),
    });
    if (!response.ok) throw new Error(`Text-to-speech request failed (HTTP ${response.status}).`);
    if (requestId !== this.generation) return;
    const audio = new Audio(URL.createObjectURL(await response.blob()));
    this.currentAudio = audio;
    this.currentAudioUrl = audio.src;
    await new Promise<void>((resolve, reject) => {
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error('Audio playback failed.'));
      void audio.play().catch(reject);
    });
    this.releaseAudioUrl();
  }

  private wait(milliseconds: number, requestId: number): Promise<void> {
    if (requestId !== this.generation) return Promise.resolve();
    return new Promise((resolve) => {
      this.pauseResolve = resolve;
      this.pauseTimer = window.setTimeout(() => {
        this.pauseTimer = null;
        this.pauseResolve = null;
        resolve();
      }, milliseconds);
    });
  }

  private releaseAudioUrl(): void {
    this.currentAudio = null;
    if (this.currentAudioUrl) {
      URL.revokeObjectURL(this.currentAudioUrl);
      this.currentAudioUrl = null;
    }
  }
}

export const voiceEngine = new VoiceEngine();
