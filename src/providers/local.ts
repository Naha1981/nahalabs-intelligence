import type { CompletionRequest, CompletionResult } from '../types.js';
import type { ModelProvider } from './provider.js';
import { IntelligenceError } from '../types.js';

/**
 * The slice of llama.rn (the runtime PocketPal uses) that this SDK needs.
 * In a React Native app pass `{ initLlama }` from 'llama.rn'. In tests pass a fake.
 */
export interface LlamaContextLike {
  completion(
    params: {
      messages: { role: string; content: string }[];
      n_predict?: number;
      temperature?: number;
      stop?: string[];
      response_format?: { type: 'json_object' };
    },
    onToken?: (data: { token: string }) => void,
  ): Promise<{ text: string; timings?: { predicted_n?: number; prompt_n?: number } }>;
  stopCompletion?(): Promise<void>;
  release(): Promise<void>;
}
export interface LlamaRuntime {
  initLlama(params: { model: string; n_ctx?: number; n_gpu_layers?: number; use_mlock?: boolean }): Promise<LlamaContextLike>;
}

export interface LocalProviderOptions {
  runtime: LlamaRuntime;
  /** Path to the GGUF file on the device. */
  modelPath: string;
  modelName: string;
  /** Does the file exist and look valid? Default: always true. */
  modelExists?: () => Promise<boolean>;
  nCtx?: number;
  now?: () => number;
}

/** On-device inference through llama.rn / llama.cpp (PocketPal-compatible). Loads the model on first use. */
export class LocalLlamaProvider implements ModelProvider {
  readonly id = 'local-llama';
  readonly locality = 'local' as const;
  private ctx: Promise<LlamaContextLike> | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: LocalProviderOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  async isAvailable(): Promise<boolean> {
    return this.opts.modelExists ? this.opts.modelExists() : true;
  }

  private load(): Promise<LlamaContextLike> {
    if (!this.ctx) {
      this.ctx = this.opts.runtime
        .initLlama({ model: this.opts.modelPath, n_ctx: this.opts.nCtx ?? 2048, n_gpu_layers: 0 })
        .catch((e) => {
          this.ctx = null;
          throw new IntelligenceError('PROVIDER_FAILED', `Local model failed to load: ${String(e?.message ?? e)}`);
        });
    }
    return this.ctx;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const started = this.now();
    const ctx = await this.load();
    const params: Parameters<LlamaContextLike['completion']>[0] = {
      messages: req.messages.map((m) => ({ role: m.role === 'tool' ? 'user' : m.role, content: m.content })),
      n_predict: req.maxTokens ?? 512,
      temperature: req.temperature ?? 0.3,
      ...(req.stop ? { stop: req.stop } : {}),
      ...(req.json ? { response_format: { type: 'json_object' as const } } : {}),
    };
    const abort = () => void ctx.stopCompletion?.();
    req.signal?.addEventListener('abort', abort, { once: true });
    try {
      const out = await ctx.completion(params, req.onToken ? (d) => req.onToken?.(d.token) : undefined);
      return {
        text: out.text,
        provider: this.id,
        model: this.opts.modelName,
        locality: 'local',
        latencyMs: this.now() - started,
        usage: { promptTokens: out.timings?.prompt_n ?? 0, completionTokens: out.timings?.predicted_n ?? 0 },
      };
    } catch (e) {
      throw new IntelligenceError('PROVIDER_FAILED', `Local completion failed: ${String((e as Error)?.message ?? e)}`);
    } finally {
      req.signal?.removeEventListener('abort', abort);
    }
  }

  async unload(): Promise<void> {
    if (this.ctx) {
      const c = await this.ctx;
      this.ctx = null;
      await c.release();
    }
  }
}
