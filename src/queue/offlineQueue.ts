import { IntelligenceError } from '../types.js';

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
  /** A handler that hangs longer than this counts as a failed attempt. Default 30000. */
  handlerTimeoutMs?: number;
  /** Keep at most this many finished tasks. Default 200. */
  maxDone?: number;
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

  /** Set when a write failed and in-memory state is ahead of storage. */
  persistError: string | undefined;
  /** Raw store contents that could not be read, moved aside instead of deleted. */
  quarantined: string[] = [];

  private static valid(t: unknown): t is QueueTask {
    if (typeof t !== 'object' || t === null) return false;
    const x = t as Record<string, unknown>;
    return (
      typeof x.id === 'string' &&
      typeof x.type === 'string' &&
      typeof x.idempotencyKey === 'string' &&
      Number.isFinite(x.attempts) &&
      Number.isFinite(x.notBefore) &&
      (x.status === 'pending' || x.status === 'done' || x.status === 'dead')
    );
  }

  private parse(raw: string | null): QueueTask[] | undefined {
    if (!raw) return undefined;
    try {
      const v: unknown = JSON.parse(raw);
      if (!Array.isArray(v)) return undefined;
      return v as QueueTask[];
    } catch {
      return undefined;
    }
  }

  /**
   * Reads the primary copy, falls back to the backup copy when the primary is
   * missing, partial or corrupt. Bad entries are dropped one by one, and the raw
   * bad data is saved under a "corrupt" key instead of being thrown away.
   */
  private async load() {
    if (this.loaded) return;
    let raw: string | null = null;
    let backup: string | null = null;
    try {
      raw = await this.o.store.getItem(this.key);
      backup = await this.o.store.getItem(this.key + '.bak');
    } catch (e) {
      throw new IntelligenceError('QUEUE_WRITE_FAILED', `Queue storage cannot be read: ${String((e as Error)?.message ?? e).slice(0, 100)}`);
    }
    let list = this.parse(raw);
    if (!list && raw) {
      await this.quarantine(raw);
      list = this.parse(backup);
    }
    if (!list) list = this.parse(backup) ?? [];
    const good = list.filter((t) => OfflineQueue.valid(t));
    if (good.length !== list.length) await this.quarantine(JSON.stringify(list.filter((t) => !OfflineQueue.valid(t))));
    this.tasks = good;
    const nums = good.map((t) => Number(/^q(\d+)$/.exec(t.id)?.[1] ?? 0));
    this.seq = Math.max(0, ...nums);
    this.loaded = true;
  }

  private async quarantine(raw: string) {
    const k = `${this.key}.corrupt.${this.now()}`;
    this.quarantined.push(k);
    try {
      await this.o.store.setItem(k, raw);
    } catch {
      /* storage is full or broken: we still carry on with what we could read */
    }
  }

  /** Writes the backup first, then the primary, so a crash between them never loses both. */
  private async save() {
    const data = JSON.stringify(this.tasks);
    try {
      await this.o.store.setItem(this.key + '.bak', data);
      await this.o.store.setItem(this.key, data);
      this.persistError = undefined;
    } catch (e) {
      this.persistError = String((e as Error)?.message ?? e).slice(0, 100);
      throw new IntelligenceError('QUEUE_WRITE_FAILED', `Queue could not be saved: ${this.persistError}`);
    }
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
    try {
      await this.save();
    } catch (e) {
      this.tasks.pop(); // not stored, so not queued: the caller knows and can tell the user
      this.seq--;
      throw e;
    }
    return task;
  }

  async list(): Promise<readonly QueueTask[]> {
    await this.load();
    return this.tasks;
  }

  /** Puts a dead-lettered task back in the queue for another round of attempts. */
  async retryDead(id: string): Promise<boolean> {
    await this.load();
    const t = this.tasks.find((x) => x.id === id && x.status === 'dead');
    if (!t) return false;
    t.status = 'pending';
    t.attempts = 0;
    t.notBefore = 0;
    await this.save();
    return true;
  }

  private withTimeout(p: Promise<void>): Promise<void> {
    const ms = this.o.handlerTimeoutMs ?? 30000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('handler timed out')), ms);
      p.then(
        () => (clearTimeout(timer), resolve()),
        (e) => (clearTimeout(timer), reject(e)),
      );
    });
  }

  /**
   * Runs due tasks in order. Does nothing when offline. Each task's result is
   * saved before the next one runs. If saving fails (disk full), processing
   * stops at once and reports it, so no work is repeated blindly. Handlers
   * receive idempotencyKey and must treat a repeat as safe.
   */
  async process(
    handlers: Record<string, TaskHandler>,
    online: boolean,
  ): Promise<{ done: number; failed: number; dead: number; skipped: number; stopped?: string }> {
    await this.load();
    const result: { done: number; failed: number; dead: number; skipped: number; stopped?: string } = { done: 0, failed: 0, dead: 0, skipped: 0 };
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
        await this.withTimeout(h(t));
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
      try {
        await this.save();
      } catch (e) {
        result.stopped = (e as Error).message;
        return result;
      }
    }
    const keep = this.o.maxDone ?? 200;
    const done = this.tasks.filter((t) => t.status === 'done');
    if (done.length > keep) {
      const drop = new Set(done.slice(0, done.length - keep).map((t) => t.id));
      this.tasks = this.tasks.filter((t) => !drop.has(t.id));
      try {
        await this.save();
      } catch (e) {
        result.stopped = (e as Error).message;
      }
    }
    return result;
  }
}
