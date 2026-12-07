import type { DataClass, Principal } from '../types.js';
import { IntelligenceError } from '../types.js';
import type { AuditLog } from '../governance/audit.js';
import type { ApprovalGate, PermissionPolicy } from '../governance/permissions.js';

export type ArgType = 'string' | 'number' | 'boolean';
export interface ArgSpec {
  type: ArgType;
  required?: boolean;
  description?: string;
  enum?: string[];
}

export interface ToolDefinition {
  id: string;
  description: string;
  args: Record<string, ArgSpec>;
  /** Highest sensitivity of data the tool touches. */
  dataClass: DataClass;
  /** Payments, messages to people and other external effects need a human yes. */
  requiresApproval?: boolean;
  /**
   * Marks a tool that decides, pays, rejects or settles a claim. Fail-closed:
   * a human approval is always required (it cannot be switched off), the
   * approval and the outcome must be stored in the durable audit log, and if
   * either write fails the tool does not run or its result is withheld.
   */
  claimDecision?: boolean;
  run(args: Record<string, string | number | boolean>, ctx: { principal: Principal }): Promise<unknown>;
}

export function validateArgs(spec: Record<string, ArgSpec>, raw: unknown): Record<string, string | number | boolean> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new IntelligenceError('INVALID_ARGS', 'Arguments must be an object');
  }
  const input = raw as Record<string, unknown>;
  const out: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(input)) {
    if (!(key in spec)) throw new IntelligenceError('INVALID_ARGS', `Unknown argument "${key}"`);
  }
  for (const [key, s] of Object.entries(spec)) {
    const v = input[key];
    if (v === undefined || v === null) {
      if (s.required) throw new IntelligenceError('INVALID_ARGS', `Missing argument "${key}"`);
      continue;
    }
    if (typeof v !== s.type) throw new IntelligenceError('INVALID_ARGS', `Argument "${key}" must be a ${s.type}`);
    if (s.type === 'number' && !Number.isFinite(v as number)) throw new IntelligenceError('INVALID_ARGS', `Argument "${key}" must be finite`);
    if (s.enum && !s.enum.includes(v as string)) throw new IntelligenceError('INVALID_ARGS', `Argument "${key}" must be one of ${s.enum.join(', ')}`);
    out[key] = v as string | number | boolean;
  }
  return out;
}

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();
  constructor(
    private readonly permissions: PermissionPolicy,
    private readonly audit: AuditLog,
    private readonly approve: ApprovalGate,
  ) {}

  register(tool: ToolDefinition): this {
    if (this.tools.has(tool.id)) throw new Error(`Tool already registered: ${tool.id}`);
    if (tool.claimDecision) {
      if (tool.requiresApproval === false) throw new Error(`Claim decision tool "${tool.id}" cannot disable approval`);
      this.tools.set(tool.id, { ...tool, requiresApproval: true });
      return this;
    }
    this.tools.set(tool.id, tool);
    return this;
  }

  get(id: string): ToolDefinition | undefined {
    return this.tools.get(id);
  }

  list(ids?: string[]): ToolDefinition[] {
    return [...this.tools.values()].filter((t) => !ids || ids.includes(t.id));
  }

  /** Permission check, argument check, human approval if needed, run, audit. In that order. */
  async invoke(principal: Principal, toolId: string, rawArgs: unknown): Promise<unknown> {
    const tool = this.tools.get(toolId);
    if (!tool) {
      this.audit.record(principal, `tool:${toolId}`, 'denied', { why: 'unknown tool' });
      throw new IntelligenceError('UNKNOWN_TOOL', `Unknown tool "${toolId}"`);
    }
    const decision = this.permissions.check(principal, `tool:${toolId}`, tool.dataClass);
    if (!decision.allowed) {
      this.audit.record(principal, `tool:${toolId}`, 'denied', { why: decision.reason });
      throw new IntelligenceError('PERMISSION_DENIED', `Not allowed to use "${toolId}": ${decision.reason}`);
    }
    let args: Record<string, string | number | boolean>;
    try {
      args = validateArgs(tool.args, rawArgs);
    } catch (e) {
      this.audit.record(principal, `tool:${toolId}`, 'error', { why: 'invalid arguments' });
      throw e;
    }
    const strict = tool.claimDecision === true;
    if (tool.requiresApproval) {
      let yes = false;
      try {
        yes = (await this.approve({ principal, action: `tool:${toolId}`, summary: `${tool.description} (${Object.keys(args).join(', ')})` })) === true;
      } catch {
        yes = false; // an approval step that errors counts as "no"
      }
      if (strict) await this.audit.recordDurable(principal, `tool:${toolId}`, yes ? 'approved' : 'rejected');
      else this.audit.record(principal, `tool:${toolId}`, yes ? 'approved' : 'rejected');
      if (!yes) throw new IntelligenceError('APPROVAL_DENIED', `A person did not approve "${toolId}"`);
    }
    let result: unknown;
    try {
      result = await tool.run(args, { principal });
    } catch (e) {
      if (strict) await this.audit.recordDurable(principal, `tool:${toolId}`, 'error', { why: 'tool threw' });
      else this.audit.record(principal, `tool:${toolId}`, 'error', { why: 'tool threw' });
      throw e;
    }
    // For claim decisions the result is withheld if the record cannot be stored.
    if (strict) await this.audit.recordDurable(principal, `tool:${toolId}`, 'ok');
    else this.audit.record(principal, `tool:${toolId}`, 'ok');
    return result;
  }
}
