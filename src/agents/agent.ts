import type { ChatMessage, DataClass, Principal } from '../types.js';
import { IntelligenceError } from '../types.js';
import type { ProviderRouter } from '../providers/router.js';
import type { ToolRegistry } from './tools.js';

export interface AgentDefinition {
  id: string;
  name: string;
  systemPrompt: string;
  /** Tool ids this agent may ask for. The permission policy still decides. */
  tools: string[];
  dataClass: DataClass;
  maxSteps?: number;
}

export interface AgentResult {
  text: string;
  steps: { tool: string; ok: boolean; note: string }[];
}

/** Finds the first JSON object in model output (also inside ```json fences). */
export function extractJson(text: string): unknown | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidates = fenced?.[1] ? [fenced[1], text] : [text];
  for (const c of candidates) {
    const start = c.indexOf('{');
    if (start < 0) continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < c.length; i++) {
      const ch = c[i] as string;
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          return JSON.parse(c.slice(start, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  return undefined;
}

export function parseToolCall(text: string): { tool: string; args: unknown } | undefined {
  const j = extractJson(text);
  if (j && typeof j === 'object' && 'tool' in j && typeof (j as { tool: unknown }).tool === 'string') {
    return { tool: (j as { tool: string }).tool, args: (j as { args?: unknown }).args ?? {} };
  }
  return undefined;
}

export class AgentRunner {
  constructor(
    private readonly router: ProviderRouter,
    private readonly tools: ToolRegistry,
  ) {}

  private toolPrompt(def: AgentDefinition): string {
    const list = this.tools.list(def.tools);
    if (!list.length) return '';
    const lines = list.map(
      (t) => `- ${t.id}: ${t.description}. args: ${JSON.stringify(Object.fromEntries(Object.entries(t.args).map(([k, s]) => [k, s.type + (s.required ? ' (required)' : '')])))}`,
    );
    return `\n\nYou may use tools. To use one, reply with ONLY a JSON object like {"tool":"<id>","args":{...}}. After the tool result, continue. When you have the final answer, reply in plain text without JSON.\nTools:\n${lines.join('\n')}`;
  }

  async run(def: AgentDefinition, principal: Principal, userText: string, history: ChatMessage[] = []): Promise<AgentResult> {
    const maxSteps = def.maxSteps ?? 4;
    const messages: ChatMessage[] = [
      { role: 'system', content: def.systemPrompt + this.toolPrompt(def) },
      ...history,
      { role: 'user', content: userText },
    ];
    const steps: AgentResult['steps'] = [];
    for (let i = 0; i <= maxSteps; i++) {
      const out = await this.router.complete({ messages }, { principal, dataClass: def.dataClass });
      const call = def.tools.length ? parseToolCall(out.text) : undefined;
      if (!call) return { text: out.text.trim(), steps };
      if (i === maxSteps) break;
      messages.push({ role: 'assistant', content: out.text });
      if (!def.tools.includes(call.tool)) {
        steps.push({ tool: call.tool, ok: false, note: 'not in this agent\'s tool list' });
        messages.push({ role: 'tool', name: call.tool, content: `Error: "${call.tool}" is not available to you.` });
        continue;
      }
      try {
        const result = await this.tools.invoke(principal, call.tool, call.args);
        steps.push({ tool: call.tool, ok: true, note: 'ok' });
        messages.push({ role: 'tool', name: call.tool, content: JSON.stringify(result) });
      } catch (e) {
        if (e instanceof IntelligenceError && (e.code === 'PERMISSION_DENIED' || e.code === 'APPROVAL_DENIED' || e.code === 'AUDIT_FAILED' || e.code === 'AUDIT_REQUIRED')) {
          steps.push({ tool: call.tool, ok: false, note: e.code });
          messages.push({ role: 'tool', name: call.tool, content: `Error: ${e.message}. Do not try again. Tell the user.` });
        } else {
          steps.push({ tool: call.tool, ok: false, note: (e as Error).message.slice(0, 120) });
          messages.push({ role: 'tool', name: call.tool, content: `Error: ${(e as Error).message}` });
        }
      }
    }
    throw new IntelligenceError('MAX_STEPS', `Agent "${def.id}" did not finish within ${maxSteps} tool steps`);
  }
}
