import type { CompletionRequest, CompletionResult, Locality } from '../src/types.js';
import type { ModelProvider } from '../src/providers/provider.js';
import type { KeyValueStore } from '../src/queue/offlineQueue.js';

export class FakeProvider implements ModelProvider {
  calls: CompletionRequest[] = [];
  constructor(
    public readonly id: string,
    public readonly locality: Locality,
    private replies: string[] = ['ok'],
    public available = true,
  ) {}
  async isAvailable() {
    return this.available;
  }
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    const text = this.replies.length > 1 ? (this.replies.shift() as string) : (this.replies[0] as string);
    return { text, provider: this.id, model: 'fake', locality: this.locality, latencyMs: 1 };
  }
}

export class MemoryStore implements KeyValueStore {
  data = new Map<string, string>();
  async getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  async setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}
