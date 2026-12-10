import type { ApiEndpoint } from '../../types';
import { cryptoVault } from '../../core/cryptoVault';

export type VoiceMode = 'browser' | 'openai-compatible';

export interface CharacterVoice {
  pitch: number;
  rate: number;
  voiceName?: string;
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

function splitSentences(text: string): string[] {
  return text.match(/[^.!?]+[.!?]+|[^.!?]+$/g)?.map((sentence) => sentence.trim()).filter(Boolean) ?? [];
}

function endpointUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path}`;
}

export class VoiceEngine {
  private currentAudioUrl: string | null = null;
  private currentAudio: HTMLAudioElement | null = null;
  private recognition: SpeechRecognitionLike | null = null;

  async speak(text: string, mode: VoiceMode, voice: CharacterVoice = defaultVoice, endpoint?: ApiEndpoint): Promise<void> {
    this.stop();
    cryptoVault.setActivity('voice-tts', true);
    try {
      if (mode === 'openai-compatible') {
        if (!endpoint) throw new Error('Choose an API endpoint for text-to-speech.');
        const response = await fetch(endpointUrl(endpoint.baseUrl, 'audio/speech'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: endpoint.model,
            input: text,
            voice: voice.voiceName || 'alloy',
            response_format: 'mp3',
          }),
        });
        if (!response.ok) throw new Error(`Text-to-speech request failed (HTTP ${response.status}).`);
        const audio = new Audio(URL.createObjectURL(await response.blob()));
        this.currentAudio = audio;
        this.currentAudioUrl = audio.src;
        await new Promise<void>((resolve, reject) => {
          audio.onended = () => resolve();
          audio.onerror = () => reject(new Error('Audio playback failed.'));
          void audio.play().catch(reject);
        });
        return;
      }

      if (!('speechSynthesis' in window)) throw new Error('Browser speech synthesis is unavailable.');
      const availableVoices = window.speechSynthesis.getVoices();
      const selectedVoice = voice.voiceName
        ? availableVoices.find((candidate) => candidate.name === voice.voiceName)
        : undefined;
      for (const sentence of splitSentences(text)) {
        const utterance = new SpeechSynthesisUtterance(sentence);
        utterance.pitch = Math.min(2, Math.max(0, voice.pitch));
        utterance.rate = Math.min(2, Math.max(0.5, voice.rate));
        if (selectedVoice) utterance.voice = selectedVoice;
        await new Promise<void>((resolve, reject) => {
          utterance.onend = () => resolve();
          utterance.onerror = (event) => reject(new Error(`Speech synthesis failed: ${event.error}.`));
          window.speechSynthesis.speak(utterance);
        });
      }
    } finally {
      this.releaseAudioUrl();
      cryptoVault.setActivity('voice-tts', false);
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
    window.speechSynthesis?.cancel();
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.currentTime = 0;
      const onended = this.currentAudio.onended;
      this.currentAudio.onended = null;
      onended?.call(this.currentAudio, new Event('ended'));
    }
    this.releaseAudioUrl();
  }

  stopListening(): void {
    this.recognition?.stop();
    this.recognition = null;
  }

  getBrowserVoices(): SpeechSynthesisVoice[] {
    return 'speechSynthesis' in window ? window.speechSynthesis.getVoices() : [];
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
