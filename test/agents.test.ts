import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntelligence, IntelligenceError, parseToolCall, extractJson, AuditLog, type ProductConfig } from '../src/index.js';
import { FakeProvider, MemoryStore } from './helpers.js';

const product: ProductConfig = {
  id: 'demo',
  name: 'Demo',
  status: 'pilot',
  routing: { localOnlyClasses: ['personal'], cloudAllowed: false, cloudForComplex: false },
  agents: [{ id: 'helper', name: 'Helper', dataClass: 'internal', tools: ['add', 'send_msg'], systemPrompt: 'Help.' }],
  permissions: [{ product: 'demo', actor: 'helper', action: 'tool:add', effect: 'allow' }, { product: 'demo', actor: 'helper', action: 'tool:send_msg', effect: 'allow' }],
  notes: '',
};

const addTool = {
  id: 'add',
  description: 'Add two numbers',
  dataClass: 'internal' as const,
  args: { a: { type: 'number' as const, required: true }, b: { type: 'number' as const, required: true } },
  async run(args: Record<string, string | number | boolean>) {
    return { sum: (args.a as number) + (args.b as number) };
  },
};

test('parseToolCall / extractJson handle fences, prose around JSON, braces inside strings', () => {
  assert.deepEqual(parseToolCall('```json\n{"tool":"add","args":{"a":1,"b":2}}\n```'), { tool: 'add', args: { a: 1, b: 2 } });
  assert.deepEqual(parseToolCall('Sure. {"tool":"add","args":{"a":1,"b":2}} done'), { tool: 'add', args: { a: 1, b: 2 } });
  assert.equal(parseToolCall('The answer is 3.'), undefined);
  assert.deepEqual(extractJson('x {"s":"a } b"} y'), { s: 'a } b' });
  assert.equal(extractJson('{broken'), undefined);
});

test('agent calls a tool, gets the result, and answers; audit chain stays intact', async () => {
  const model = new FakeProvider('l', 'local', ['{"tool":"add","args":{"a":2,"b":3}}', 'The sum is 5.']);
  const ai = createIntelligence({ product, providers: [model], store: new MemoryStore() });
  ai.registerTool(addTool);
  const out = await ai.runAgent('helper', 'what is 2+3?');
  assert.equal(out.text, 'The sum is 5.');
  assert.deepEqual(out.steps, [{ tool: 'add', ok: true, note: 'ok' }]);
  assert.ok(model.calls[1]?.messages.some((m) => m.role === 'tool' && m.content.includes('"sum":5')));
  assert.equal(ai.audit.verify(), -1);
  assert.ok(ai.audit.all().some((e) => e.action === 'tool:add' && e.outcome === 'ok'));
});

test('invalid tool arguments are rejected and reported back to the model, not run', async () => {
  const model = new FakeProvider('l', 'local', ['{"tool":"add","args":{"a":"two","b":3}}', 'Sorry, I could not add.']);
  const ai = createIntelligence({ product, providers: [model], store: new MemoryStore() });
  let ran = false;
  ai.registerTool({ ...addTool, async run() { ran = true; return 0; } });
  const out = await ai.runAgent('helper', 'x');
  assert.equal(ran, false);
  assert.equal(out.steps[0]?.ok, false);
});

test('a tool the agent has no permission for is denied and audited', async () => {
  const noPerm: ProductConfig = { ...product, permissions: [] };
  const model = new FakeProvider('l', 'local', ['{"tool":"add","args":{"a":1,"b":1}}', 'I am not allowed to do that.']);
  const ai = createIntelligence({ product: noPerm, providers: [model], store: new MemoryStore() });
  ai.registerTool(addTool);
  const out = await ai.runAgent('helper', 'x');
  assert.equal(out.steps[0]?.note, 'PERMISSION_DENIED');
  assert.ok(ai.audit.all().some((e) => e.action === 'tool:add' && e.outcome === 'denied'));
});

test('tools that need approval do not run unless a person says yes', async () => {
  const sendTool = {
    id: 'send_msg',
    description: 'Send a message',
    dataClass: 'internal' as const,
    requiresApproval: true,
    args: { to: { type: 'string' as const, required: true } },
    async run() { sent++; return 'sent'; },
  };
  let sent = 0;
  const call = '{"tool":"send_msg","args":{"to":"x"}}';
  const denied = createIntelligence({ product, providers: [new FakeProvider('l', 'local', [call, 'ok, not sent'])], store: new MemoryStore() });
  denied.registerTool(sendTool);
  const r1 = await denied.runAgent('helper', 'send');
  assert.equal(sent, 0);
  assert.equal(r1.steps[0]?.note, 'APPROVAL_DENIED');
  const yes = createIntelligence({ product, providers: [new FakeProvider('l', 'local', [call, 'sent'])], store: new MemoryStore(), approve: async () => true });
  yes.registerTool(sendTool);
  await yes.runAgent('helper', 'send');
  assert.equal(sent, 1);
  assert.ok(yes.audit.all().some((e) => e.outcome === 'approved'));
});

test('an agent that keeps calling tools stops at maxSteps', async () => {
  const model = new FakeProvider('l', 'local', ['{"tool":"add","args":{"a":1,"b":1}}']);
  const ai = createIntelligence({ product, providers: [model], store: new MemoryStore() });
  ai.registerTool(addTool);
  await assert.rejects(() => ai.runAgent('helper', 'loop'), (e: unknown) => e instanceof IntelligenceError && e.code === 'MAX_STEPS');
});

test('a frozen product cannot be built, and unknown products are refused', () => {
  const frozen: ProductConfig = { ...product, id: 'old', status: 'frozen' };
  assert.throws(() => createIntelligence({ product: frozen, providers: [], store: new MemoryStore() }), (e: unknown) => e instanceof IntelligenceError && e.code === 'PRODUCT_FROZEN');
  assert.throws(() => createIntelligence({ product: 'nope', providers: [], store: new MemoryStore() }), (e: unknown) => e instanceof IntelligenceError && e.code === 'UNKNOWN_PRODUCT');
});

test('FamilyMember has no cloud path even when a cloud provider is supplied', async () => {
  const local = new FakeProvider('l', 'local', ['hi']);
  const cloud = new FakeProvider('c', 'cloud', ['cloud']);
  const ai = createIntelligence({ product: 'familymember', providers: [local, cloud], store: new MemoryStore() });
  local.available = false;
  await assert.rejects(() => ai.runAgent('household-assistant', 'hello'));
  assert.equal(cloud.calls.length, 0);
  assert.equal(AuditLog.verify(ai.audit.all()), -1);
});
