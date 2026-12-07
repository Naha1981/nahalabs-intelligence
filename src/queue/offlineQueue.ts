export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface QueueTask {
  id: string;
  type: string;
  payload: unknown;
  /** Same key means same task. Enqueueing it twice keeps one. */
  idempotencyKey: string;
  attempts: number;
  /** Earliest time (ms epoch) the next attempt may run. */
  notBefore: number;
  status: 'pending' | 'done' | 'dead';
  lastError?: string;
}

export type TaskHandler = (task: QueueTask) => Promise<void>;

export interface QueueOptions {
  store: KeyValueStore;
  storageKey?: string;
  now?: () => number;
  maxAttempts?: number;
  baseDelayMs?: number;
}

/** Work that cannot run offline waits here, survives app restarts, and retries with backoff once online. */
export class OfflineQueue {
  private tasks: QueueTask[] = [];
  private loaded = false;
  private seq = 0;
  private readonly key: string;
  private readonly now: () => number;
  private readonly maxAttempts: number;
  private readonly baseDelay: number;

  constructor(private readonly o: QueueOptions) {
    this.key = o.storageKey ?? 'nahalabs.queue.v1';
    this.now = o.now ?? (() => Date.now());
    this.maxAttempts = o.maxAttempts ?? 5;
    this.baseDelay = o.baseDelayMs ?? 2000;
  }

  private async load() {
    if (this.loaded) return;
    const raw = await this.o.store.getItem(this.key);
    if (raw) {
      try {
        this.tasks = JSON.parse(raw) as QueueTask[];
        this.seq = this.tasks.length;
      } catch {
        this.tasks = [];
      }
    }
    this.loaded = true;
  }

  private async save() {
    await this.o.store.setItem(this.key, JSON.stringify(this.tasks));
  }

  async enqueue(type: string, payload: unknown, idempotencyKey: string): Promise<QueueTask> {
    await this.load();
    const existing = this.tasks.find((t) => t.idempotencyKey === idempotencyKey && t.status !== 'dead');
    if (existing) return existing;
    const task: QueueTask = {
      id: `q${++this.seq}`,
      type,
      payload,
      idempotencyKey,
      attempts: 0,
      notBefore: 0,
      status: 'pending',
    };
    this.tasks.push(task);
    await this.save();
    return task;
  }

  async list(): Promise<readonly QueueTask[]> {
    await this.load();
    return this.tasks;
  }

  /** Runs due tasks in order. Does nothing when offline. Returns counts. */
  async process(handlers: Record<string, TaskHandler>, online: boolean): Promise<{ done: number; failed: number; dead: number; skipped: number }> {
    await this.load();
    const result = { done: 0, failed: 0, dead: 0, skipped: 0 };
    if (!online) {
      result.skipped = this.tasks.filter((t) => t.status === 'pending').length;
      return result;
    }
    for (const t of this.tasks) {
      if (t.status !== 'pending') continue;
      if (t.notBefore > this.now()) {
        result.skipped++;
        continue;
      }
      const h = handlers[t.type];
      if (!h) {
        result.skipped++;
        continue;
      }
      try {
        await h(t);
        t.status = 'done';
        result.done++;
      } catch (e) {
        t.attempts++;
        t.lastError = String((e as Error)?.message ?? e).slice(0, 200);
        if (t.attempts >= this.maxAttempts) {
          t.status = 'dead';
          result.dead++;
        } else {
          t.notBefore = this.now() + this.baseDelay * 2 ** (t.attempts - 1);
          result.failed++;
        }
      }
    }
    await this.save();
    return result;
  }
}
