import type { CompletionRequest, CompletionResult, DataClass, Principal } from '../types.js';
import { IntelligenceError } from '../types.js';
import type { ModelProvider } from './provider.js';
import type { AuditLog } from '../governance/audit.js';
import type { PermissionPolicy } from '../governance/permissions.js';

export type TaskKind = 'basic' | 'complex';

export interface RoutingPolicy {
  /** Data classes that must never leave the device. */
  localOnlyClasses: DataClass[];
  /** Whether this product may ever use a cloud provider. */
  cloudAllowed: boolean;
  /** Send 'complex' tasks to cloud when online and allowed. Basic tasks stay local. */
  cloudForComplex: boolean;
}

export interface RouteContext {
  principal: Principal;
  dataClass: DataClass;
  task?: TaskKind;
  /** Force a local answer regardless of policy. */
  requireLocal?: boolean;
}

export interface RouteDecision {
  provider: ModelProvider;
  reason: string;
}

export class ProviderRouter {
  constructor(
    private readonly providers: ModelProvider[],
    private readonly policy: RoutingPolicy,
    private readonly permissions: PermissionPolicy,
    private readonly audit: AuditLog,
  ) {}

  private first(locality: 'local' | 'cloud') {
    return this.providers.filter((p) => p.locality === locality);
  }

  private async pick(locality: 'local' | 'cloud'): Promise<ModelProvider | undefined> {
    for (const p of this.first(locality)) if (await p.isAvailable()) return p;
    return undefined;
  }

  private cloudPermitted(ctx: RouteContext): { ok: boolean; why: string } {
    if (ctx.requireLocal) return { ok: false, why: 'caller required local' };
    if (!this.policy.cloudAllowed) return { ok: false, why: 'product does not allow cloud' };
    if (this.policy.localOnlyClasses.includes(ctx.dataClass)) return { ok: false, why: `${ctx.dataClass} data stays on the device` };
    const d = this.permissions.check(ctx.principal, 'provider:cloud', ctx.dataClass);
    if (!d.allowed) return { ok: false, why: d.reason };
    return { ok: true, why: 'cloud permitted' };
  }

  async route(ctx: RouteContext): Promise<RouteDecision> {
    const cloud = this.cloudPermitted(ctx);
    const local = await this.pick('local');
    const cloudP = cloud.ok ? await this.pick('cloud') : undefined;

    if ((ctx.task ?? 'basic') === 'complex' && this.policy.cloudForComplex && cloudP) {
      return { provider: cloudP, reason: 'complex task, cloud permitted and online' };
    }
    if (local) return { provider: local, reason: cloud.ok ? 'local first' : `local only: ${cloud.why}` };
    if (cloudP) return { provider: cloudP, reason: 'local model unavailable, cloud permitted and online' };
    if (!cloud.ok) {
      throw new IntelligenceError('LOCAL_REQUIRED', `No local model is available and cloud is not allowed (${cloud.why})`);
    }
    throw new IntelligenceError('NO_PROVIDER', 'No provider is available (offline and no local model)');
  }

  async complete(req: CompletionRequest, ctx: RouteContext): Promise<CompletionResult & { reason: string }> {
    let decision: RouteDecision;
    try {
      decision = await this.route(ctx);
    } catch (e) {
      this.audit.record(ctx.principal, 'model.complete', 'denied', { dataClass: ctx.dataClass, why: (e as Error).message });
      throw e;
    }
    try {
      const out = await decision.provider.complete(req);
      this.audit.record(ctx.principal, 'model.complete', 'ok', {
        provider: out.provider,
        locality: out.locality,
        dataClass: ctx.dataClass,
        reason: decision.reason,
      });
      return { ...out, reason: decision.reason };
    } catch (e) {
      this.audit.record(ctx.principal, 'model.complete', 'error', { provider: decision.provider.id, dataClass: ctx.dataClass });
      throw e;
    }
  }
}
