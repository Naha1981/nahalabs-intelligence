import type { DataClass, Principal } from '../types.js';

export interface PermissionRule {
  /** Product id or '*'. */
  product: string;
  /** Actor (agent id) or '*'. */
  actor: string;
  /** Action id such as 'tool:send_whatsapp' or 'provider:cloud', or '*'. */
  action: string;
  effect: 'allow' | 'deny';
  /** Rule only applies to these data classes. Omit for all. */
  dataClasses?: DataClass[];
}

export interface PermissionDecision {
  allowed: boolean;
  reason: string;
}

const match = (pattern: string, value: string) => pattern === '*' || pattern === value;

/**
 * Default deny. A matching deny always wins over a matching allow.
 */
export class PermissionPolicy {
  constructor(private rules: PermissionRule[] = []) {}

  add(rule: PermissionRule): this {
    this.rules.push(rule);
    return this;
  }

  check(p: Principal, action: string, dataClass: DataClass = 'internal'): PermissionDecision {
    const hits = this.rules.filter(
      (r) =>
        match(r.product, p.product) &&
        match(r.actor, p.actor) &&
        match(r.action, action) &&
        (!r.dataClasses || r.dataClasses.includes(dataClass)),
    );
    const deny = hits.find((r) => r.effect === 'deny');
    if (deny) return { allowed: false, reason: `denied by rule for ${deny.action}` };
    if (hits.some((r) => r.effect === 'allow')) return { allowed: true, reason: 'allowed by rule' };
    return { allowed: false, reason: 'no rule allows this (default deny)' };
  }
}

export interface ApprovalRequest {
  principal: Principal;
  action: string;
  summary: string;
}

/** A person says yes or no. Payments and external actions go through here. */
export type ApprovalGate = (req: ApprovalRequest) => Promise<boolean>;

export const denyAllApprovals: ApprovalGate = async () => false;
