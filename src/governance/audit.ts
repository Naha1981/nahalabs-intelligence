import { sha256Hex } from './sha256.js';
import { IntelligenceError, type Principal } from '../types.js';

export interface AuditEntry {
  seq: number;
  at: string;
  principal: Principal;
  action: string;
  outcome: 'allowed' | 'denied' | 'ok' | 'error' | 'approved' | 'rejected';
  /** Short, non-secret detail. Never put claimant or patient data here. */
  detail?: Record<string, string | number | boolean>;
  prevHash: string;
  hash: string;
}

export interface AuditSink {
  append(entry: AuditEntry): void | Promise<void>;
}

const GENESIS = '0'.repeat(64);

function canonical(e: Omit<AuditEntry, 'hash'>): string {
  return JSON.stringify([e.seq, e.at, e.principal, e.action, e.outcome, e.detail ?? null, e.prevHash]);
}

/** Append-only log. Each entry hashes the one before it, so edits, deletions and reordering are detectable. */
export class AuditLog {
  private entries: AuditEntry[] = [];
  /** Entries the sink has not confirmed yet. Kept so nothing is silently lost. */
  private unflushed: AuditEntry[] = [];
  private sinkFailures = 0;
  private flushing: Promise<number> | undefined;
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly sink?: AuditSink,
  ) {}

  /** Number of failed sink writes so far. */
  get sinkErrorCount(): number {
    return this.sinkFailures;
  }

  /** Entries held in memory that the sink has not stored. */
  pending(): readonly AuditEntry[] {
    return this.unflushed;
  }

  /**
   * Starts from a stored log. Refuses a log whose hash chain is broken, so a
   * tampered or half-written store is never silently trusted.
   */
  static restore(stored: readonly AuditEntry[], now?: () => Date, sink?: AuditSink): AuditLog {
    const bad = AuditLog.verify(stored);
    if (bad !== -1) throw new IntelligenceError('AUDIT_FAILED', `Stored audit log is corrupt at entry ${bad}`);
    const log = new AuditLog(now, sink);
    log.entries = [...stored];
    return log;
  }

  private append(
    principal: Principal,
    action: string,
    outcome: AuditEntry['outcome'],
    detail?: AuditEntry['detail'],
  ): AuditEntry {
    const prevHash = this.entries.length ? (this.entries[this.entries.length - 1] as AuditEntry).hash : GENESIS;
    const base: Omit<AuditEntry, 'hash'> = {
      seq: this.entries.length,
      at: this.now().toISOString(),
      principal,
      action,
      outcome,
      ...(detail ? { detail } : {}),
      prevHash,
    };
    const entry: AuditEntry = { ...base, hash: sha256Hex(canonical(base)) };
    this.entries.push(entry);
    return entry;
  }

  /** Retries every entry the sink missed, in order. Returns how many are still unstored. */
  flush(): Promise<number> {
    if (!this.sink) return Promise.resolve(0);
    if (this.flushing) return this.flushing;
    const sink = this.sink;
    const run = async (): Promise<number> => {
      while (this.unflushed.length) {
        try {
          await sink.append(this.unflushed[0] as AuditEntry);
          this.unflushed.shift();
        } catch {
          this.sinkFailures++;
          break;
        }
      }
      return this.unflushed.length;
    };
    const p = run().finally(() => {
      if (this.flushing === p) this.flushing = undefined;
    });
    this.flushing = p;
    return p;
  }

  /**
   * For actions that must not happen unless the record is stored first
   * (claim decisions). Throws AUDIT_FAILED when the sink cannot store it,
   * and the caller must not go on. The entry stays in the chain and in
   * pending(), and is retried by flush(), so memory and storage never diverge silently.
   */
  async recordDurable(
    principal: Principal,
    action: string,
    outcome: AuditEntry['outcome'],
    detail?: AuditEntry['detail'],
  ): Promise<AuditEntry> {
    if (!this.sink) throw new IntelligenceError('AUDIT_REQUIRED', 'A durable audit sink is required for this action');
    if ((await this.flush()) > 0) throw new IntelligenceError('AUDIT_FAILED', 'Earlier audit entries are not stored yet');
    const entry = this.append(principal, action, outcome, detail);
    this.unflushed.push(entry);
    if ((await this.flush()) === 0) return entry;
    throw new IntelligenceError('AUDIT_FAILED', 'Audit write failed: the sink did not store the entry');
  }

  /** Best effort: keeps the entry in memory and retries the sink later. Never throws. */
  record(
    principal: Principal,
    action: string,
    outcome: AuditEntry['outcome'],
    detail?: AuditEntry['detail'],
  ): AuditEntry {
    const entry = this.append(principal, action, outcome, detail);
    if (this.sink) {
      this.unflushed.push(entry);
      void this.flush().catch(() => undefined);
    }
    return entry;
  }

  all(): readonly AuditEntry[] {
    return this.entries;
  }

  /** Returns the index of the first bad entry, or -1 when the whole chain is intact. */
  static verify(entries: readonly AuditEntry[]): number {
    let prev = GENESIS;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i] as AuditEntry;
      const { hash, ...rest } = e;
      if (e.seq !== i || e.prevHash !== prev || sha256Hex(canonical(rest)) !== hash) return i;
      prev = hash;
    }
    return -1;
  }

  verify(): number {
    return AuditLog.verify(this.entries);
  }

  toJSON(): string {
    return JSON.stringify(this.entries);
  }
}
