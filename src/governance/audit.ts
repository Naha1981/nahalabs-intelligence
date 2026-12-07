import { sha256Hex } from './sha256.js';
import type { Principal } from '../types.js';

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
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly sink?: AuditSink,
  ) {}

  record(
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
    void this.sink?.append(entry);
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
