import { AgentRunner, type AgentDefinition, type AgentResult } from './agents/agent.js';
import { ToolRegistry, type ToolDefinition } from './agents/tools.js';
import { PRODUCTS, type ProductConfig } from './config/products.js';
import { AuditLog, type AuditSink } from './governance/audit.js';
import { PermissionPolicy, denyAllApprovals, type ApprovalGate } from './governance/permissions.js';
import type { ModelProvider } from './providers/provider.js';
import { ProviderRouter } from './providers/router.js';
import { OfflineQueue, type KeyValueStore } from './queue/offlineQueue.js';
import { IntelligenceError, type ChatMessage, type Principal } from './types.js';

export interface IntelligenceOptions {
  /** Product id from PRODUCTS, or a full config for a new product. */
  product: string | ProductConfig;
  providers: ModelProvider[];
  approve?: ApprovalGate;
  store: KeyValueStore;
  /** Where audit entries are stored. Required for products with requireDurableAudit. */
  auditSink?: AuditSink;
  now?: () => Date;
}

export interface Intelligence {
  product: ProductConfig;
  router: ProviderRouter;
  tools: ToolRegistry;
  audit: AuditLog;
  permissions: PermissionPolicy;
  queue: OfflineQueue;
  registerTool(t: ToolDefinition): void;
  runAgent(agentId: string, userText: string, opts?: { userRef?: string; history?: ChatMessage[] }): Promise<AgentResult>;
}

/** Builds one product's AI runtime. Frozen products cannot be built. */
export function createIntelligence(o: IntelligenceOptions): Intelligence {
  const product = typeof o.product === 'string' ? PRODUCTS[o.product] : o.product;
  if (!product) throw new IntelligenceError('UNKNOWN_PRODUCT', `Unknown product "${String(o.product)}"`);
  if (product.status === 'frozen') {
    throw new IntelligenceError('PRODUCT_FROZEN', `${product.name} is frozen. No runtime is created for it.`);
  }
  const now = o.now ?? (() => new Date());
  if (product.requireDurableAudit && !o.auditSink) {
    throw new IntelligenceError('AUDIT_REQUIRED', `${product.name} needs a durable audit sink (auditSink).`);
  }
  const audit = new AuditLog(now, o.auditSink);
  const permissions = new PermissionPolicy([...product.permissions]);
  const router = new ProviderRouter(o.providers, product.routing, permissions, audit);
  const tools = new ToolRegistry(permissions, audit, o.approve ?? denyAllApprovals);
  const runner = new AgentRunner(router, tools);
  const queue = new OfflineQueue({ store: o.store, storageKey: `nahalabs.queue.${product.id}`, now: () => now().getTime() });
  return {
    product,
    router,
    tools,
    audit,
    permissions,
    queue,
    registerTool: (t) => void tools.register(t),
    async runAgent(agentId, userText, opts) {
      const def: AgentDefinition | undefined = product.agents.find((a) => a.id === agentId);
      if (!def) throw new IntelligenceError('UNKNOWN_TOOL', `Unknown agent "${agentId}"`);
      const principal: Principal = { product: product.id, actor: def.id, ...(opts?.userRef ? { userRef: opts.userRef } : {}) };
      return runner.run(def, principal, userText, opts?.history ?? []);
    },
  };
}
