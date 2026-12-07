import type { ProviderRouter } from '../providers/router.js';
import type { Principal } from '../types.js';
import { extractJson } from '../agents/agent.js';

export interface Transcript {
  text: string;
  language?: string;
}

/** Offline speech to text. In React Native, wrap whisper.rn. */
export interface Transcriber {
  transcribe(audioPath: string, opts?: { language?: string }): Promise<Transcript>;
}

/** Offline text to speech. In React Native, wrap the platform or PocketPal TTS. */
export interface SpeechSynthesizer {
  speak(text: string, opts?: { language?: string; rate?: number }): Promise<void>;
  stop(): Promise<void>;
}

/** The slice of whisper.rn this SDK needs. */
export interface WhisperContextLike {
  transcribe(path: string, options?: { language?: string }): { promise: Promise<{ result: string; language?: string }> };
}

export class WhisperRnTranscriber implements Transcriber {
  constructor(private readonly ctx: WhisperContextLike) {}
  async transcribe(audioPath: string, opts?: { language?: string }): Promise<Transcript> {
    const { result, language } = await this.ctx.transcribe(audioPath, opts?.language ? { language: opts.language } : undefined).promise;
    return { text: result.trim(), ...(language ? { language } : {}) };
  }
}

export interface VoiceNoteTask {
  title: string;
  due?: string;
  assignee?: string;
}
export interface VoiceNoteExtraction {
  summary: string;
  tasks: VoiceNoteTask[];
  /** 'model' when a model produced it, 'rules' when the deterministic fallback did. */
  source: 'model' | 'rules';
}

const TASK_WORDS = /\b(need to|must|should|remember to|please|don't forget|have to|call|buy|fix|send|book|order|collect)\b/i;

/** No model needed: split on sentences and keep the ones that read like jobs. */
export function extractTasksByRules(text: string): VoiceNoteExtraction {
  const parts = text
    .split(/(?<=[.!?])\s+|\n+|\s+and then\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const tasks = parts.filter((p) => TASK_WORDS.test(p)).map((p) => ({ title: p.replace(/[.!?]+$/, '') }));
  return { summary: parts.slice(0, 2).join(' ').slice(0, 200), tasks, source: 'rules' };
}

function validExtraction(j: unknown): j is { summary: string; tasks: VoiceNoteTask[] } {
  if (typeof j !== 'object' || j === null) return false;
  const o = j as { summary?: unknown; tasks?: unknown };
  return (
    typeof o.summary === 'string' &&
    Array.isArray(o.tasks) &&
    o.tasks.every((t) => typeof t === 'object' && t !== null && typeof (t as { title?: unknown }).title === 'string')
  );
}

/** Voice note text to job cards. Uses the model, checks its JSON, and falls back to rules if the model output is bad. */
export async function extractVoiceNote(router: ProviderRouter, principal: Principal, text: string): Promise<VoiceNoteExtraction> {
  try {
    const out = await router.complete(
      {
        json: true,
        maxTokens: 400,
        messages: [
          {
            role: 'system',
            content:
              'Turn the voice note into JSON: {"summary": string, "tasks": [{"title": string, "due"?: string, "assignee"?: string}]}. Use only what was said. Reply with JSON only.',
          },
          { role: 'user', content: text },
        ],
      },
      { principal, dataClass: 'personal' },
    );
    const j = extractJson(out.text);
    if (validExtraction(j)) {
      return {
        summary: j.summary,
        tasks: j.tasks.map((t) => ({
          title: t.title,
          ...(typeof t.due === 'string' ? { due: t.due } : {}),
          ...(typeof t.assignee === 'string' ? { assignee: t.assignee } : {}),
        })),
        source: 'model',
      };
    }
  } catch {
    /* fall through to rules */
  }
  return extractTasksByRules(text);
}
