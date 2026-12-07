import type { CompletionRequest, CompletionResult } from '../types.js';
import type { ModelProvider } from './provider.js';
import { IntelligenceError } from '../types.js';

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export interface CloudProviderOptions {
  id?: string;
  baseUrl: string; // e.g. https://api.example.com/v1 (OpenAI-compatible)
  model: string;
  /** Supplied by the app at run time from its secure store. The SDK never stores it. */
  getApiKey: () => Promise<string>;
  fetch: FetchLike;
  isOnline: () => Promise<boolean>;
  now?: () => number;
}

/** Any OpenAI-compatible chat endpoint. Only used when the router and policy allow it. */
export class CloudProvider implements ModelProvider {
  readonly id: string;
  readonly locality = 'cloud' as const;
  private readonly now: () => number;
  constructor(private readonly o: CloudProviderOptions) {
    this.id = o.id ?? 'cloud-openai-compatible';
    this.now = o.now ?? (() => Date.now());
  }

  isAvailable(): Promise<boolean> {
    return this.o.isOnline();
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const started = this.now();
    const key = await this.o.getApiKey();
    const res = await this.o.fetch(`${this.o.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: this.o.model,
        messages: req.messages,
        max_tokens: req.maxTokens ?? 512,
        temperature: req.temperature ?? 0.3,
        ...(req.stop ? { stop: req.stop } : {}),
        ...(req.json ? { response_format: { type: 'json_object' } } : {}),
      }),
      ...(req.signal ? { signal: req.signal } : {}),
    });
    if (!res.ok) throw new IntelligenceError('PROVIDER_FAILED', `Cloud provider answered ${res.status}`);
    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = body.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new IntelligenceError('PROVIDER_FAILED', 'Cloud provider returned no text');
    return {
      text,
      provider: this.id,
      model: this.o.model,
      locality: 'cloud',
      latencyMs: this.now() - started,
      usage: { promptTokens: body.usage?.prompt_tokens ?? 0, completionTokens: body.usage?.completion_tokens ?? 0 },
    };
  }
}
