import test from 'node:test';
import assert from 'node:assert/strict';
import { AuditLog, OfflineQueue, createIntelligence, IntelligenceError, type AuditEntry, type AuditSink, type KeyValueStore } from '../src/index.js';
import { FakeProvider, MemoryStore } from './helpers.js';

const p = { product: 'claimtrace', actor: 'claim-reviewer' };
class FlakySink implements AuditSink {
  stored: AuditEntry[] = [];
  failing = false;
  async append(e: AuditEntry) {
    if (this.failing) throw new Error('disk full');
    this.stored.push(e);
  }
}
class BrokenStore extends MemoryStore {
  failSet = false;
  failGet = false;
  override async setItem(k: string, v: string) {
    if (this.failSet) throw new Error('QuotaExceededError');
    return super.setItem(k, v);
  }
  override async getItem(k: string) {
    if (this.failGet) throw new Error('read error');
    return super.getItem(k);
  }
}

test('audit: sink failure never throws for normal records, is counted, kept in memory and retried in order', async () => {
  const sink = new FlakySink();
  const log = new AuditLog(() => new Date(0), sink);
  sink.failing = true;
  log.record(p, 'a', 'ok');
  log.record(p, 'b', 'ok');
  await log.flush();
  assert.equal(log.pending().length, 2);
  assert.ok(log.sinkErrorCount > 0);
  assert.equal(sink.stored.length, 0);
  sink.failing = false;
  assert.equal(await log.flush(), 0);
  assert.deepEqual(sink.stored.map((e) => e.action), ['a', 'b']);
  assert.equal(AuditLog.verify(sink.stored), -1, 'stored copy is a valid chain');
});

test('audit: recordDurable fails closed when the sink fails, and blocks later durable writes until caught up', async () => {
  const sink = new FlakySink();
  const log = new AuditLog(() => new Date(0), sink);
  await log.recordDurable(p, 'x', 'ok');
  sink.failing = true;
  await assert.rejects(() => log.recordDurable(p, 'y', 'ok'), (e: unknown) => e instanceof IntelligenceError && e.code === 'AUDIT_FAILED');
  sink.failing = true;
  await assert.rejects(() => log.recordDurable(p, 'z', 'ok'), (e: unknown) => e instanceof IntelligenceError && e.code === 'AUDIT_FAILED');
  sink.failing = false;
  await log.recordDurable(p, 'z', 'ok'); // catches up the missed entry first? only after flush
  assert.deepEqual(sink.stored.map((e) => e.action), ['x', 'y', 'z']);
  assert.equal(log.verify(), -1);
  assert.equal(AuditLog.verify(sink.stored), -1);
  await assert.rejects(() => new AuditLog().recordDurable(p, 'q', 'ok'), (e: unknown) => e instanceof IntelligenceError && e.code === 'AUDIT_REQUIRED');
});

test('audit: restore accepts an intact stored log and refuses a tampered one', async () => {
  const sink = new FlakySink();
  const log = new AuditLog(() => new Date(0), sink);
  await log.recordDurable(p, 'a', 'ok');
  await log.recordDurable(p, 'b', 'ok');
  const back = AuditLog.restore(sink.stored);
  back.record(p, 'c', 'ok');
  assert.equal(back.verify(), -1);
  assert.equal(back.all().length, 3);
  const tampered = JSON.parse(JSON.stringify(sink.stored)) as AuditEntry[];
  (tampered[0] as AuditEntry).outcome = 'denied';
  assert.throws(() => AuditLog.restore(tampered), (e: unknown) => e instanceof IntelligenceError && e.code === 'AUDIT_FAILED');
});

test('queue: corrupt primary falls back to the backup copy and the bad data is kept, not deleted', async () => {
  const store = new BrokenStore();
  const q = new OfflineQueue({ store, now: () => 5 });
  await q.enqueue('t', { a: 1 }, 'k1');
  store.data.set('nahalabs.queue.v1', '[{"id":"q1","type":"t"'); // half-written
  const q2 = new OfflineQueue({ store, now: () => 6 });
  const list = await q2.list();
  assert.equal(list.length, 1, 'recovered from backup');
  assert.equal(q2.quarantined.length, 1);
  assert.equal(store.data.get(q2.quarantined[0] as string), '[{"id":"q1","type":"t"');
});

test('queue: bad entries are dropped one by one, good ones stay, ids never collide afterwards', async () => {
  const store = new BrokenStore();
  store.data.set('nahalabs.queue.v1', JSON.stringify([
    { id: 'q7', type: 't', payload: 1, idempotencyKey: 'a', attempts: 0, notBefore: 0, status: 'pending' },
    { id: 'q8', type: 't', attempts: 'lots', status: 'pending' },
    null,
    'text',
  ]));
  const q = new OfflineQueue({ store, now: () => 1 });
  assert.equal((await q.list()).length, 1);
  assert.equal(q.quarantined.length, 1);
  const t = await q.enqueue('t', {}, 'b');
  assert.equal(t.id, 'q8');
});

test('queue: disk full on enqueue throws and does not pretend the task is queued', async () => {
  const store = new BrokenStore();
  const q = new OfflineQueue({ store });
  await q.enqueue('t', {}, 'k1');
  store.failSet = true;
  await assert.rejects(() => q.enqueue('t', {}, 'k2'), (e: unknown) => e instanceof IntelligenceError && e.code === 'QUEUE_WRITE_FAILED');
  assert.equal((await q.list()).length, 1, 'rolled back');
  assert.ok(q.persistError);
  store.failSet = false;
  await q.enqueue('t', {}, 'k2');
  assert.equal((await q.list()).length, 2);
  assert.equal(q.persistError, undefined);
});

test('queue: storage that cannot be read refuses to start rather than starting empty and overwriting', async () => {
  const store = new BrokenStore();
  store.failGet = true;
  await assert.rejects(() => new OfflineQueue({ store }).list(), (e: unknown) => e instanceof IntelligenceError && e.code === 'QUEUE_WRITE_FAILED');
});

test('queue: disk full during processing stops at once so work is not blindly repeated', async () => {
  const store = new BrokenStore();
  const q = new OfflineQueue({ store });
  await q.enqueue('t', {}, 'k1');
  await q.enqueue('t', {}, 'k2');
  const ran: string[] = [];
  store.failSet = true;
  const r = await q.process({ t: async (task) => void ran.push(task.idempotencyKey) }, true);
  assert.deepEqual(ran, ['k1'], 'stopped after the first save failed');
  assert.ok(r.stopped);
});

test('queue: a hanging handler times out, retries, dead-letters, and a dead task can be retried by hand', async () => {
  const store = new MemoryStore();
  let now = 0;
  const q = new OfflineQueue({ store, now: () => now, handlerTimeoutMs: 20, maxAttempts: 2, baseDelayMs: 10 });
  const t = await q.enqueue('hang', {}, 'k');
  const handlers = { hang: () => new Promise<void>(() => undefined) };
  assert.equal((await q.process(handlers, true)).failed, 1);
  now += 100;
  assert.equal((await q.process(handlers, true)).dead, 1);
  assert.match((await q.list())[0]?.lastError ?? '', /timed out/);
  assert.equal(await q.retryDead(t.id), true);
  assert.equal((await q.list())[0]?.status, 'pending');
  assert.equal(await q.retryDead('nope'), false);
});

test('queue: finished tasks are trimmed to maxDone', async () => {
  const q = new OfflineQueue({ store: new MemoryStore(), maxDone: 2 });
  for (let i = 0; i < 5; i++) await q.enqueue('t', {}, `k${i}`);
  await q.process({ t: async () => undefined }, true);
  assert.equal((await q.list()).length, 2);
});

const decisionTool = (log: string[]) => ({
  id: 'record_claim_decision',
  description: 'Record a human claim decision',
  dataClass: 'evidence' as const,
  claimDecision: true,
  args: { claim: { type: 'string' as const, required: true }, outcome: { type: 'string' as const, required: true, enum: ['approve', 'reject'] } },
  async run(a: Record<string, string | number | boolean>) {
    log.push(String(a.claim));
    return { recorded: a.claim };
  },
});
const call = '{"tool":"record_claim_decision","args":{"claim":"C1","outcome":"approve"}}';

test('ClaimTrace config is unlocked but refuses to start without a durable audit sink', () => {
  assert.throws(() => createIntelligence({ product: 'claimtrace', providers: [], store: new MemoryStore() }), (e: unknown) => e instanceof IntelligenceError && e.code === 'AUDIT_REQUIRED');
  const ai = createIntelligence({ product: 'claimtrace', providers: [new FakeProvider('l', 'local')], store: new MemoryStore(), auditSink: new FlakySink() });
  assert.equal(ai.product.status, 'building');
  assert.equal(ai.product.routing.cloudAllowed, false);
});

test('claim decision: cannot disable approval, runs only with a human yes, and both records are stored', async () => {
  const log: string[] = [];
  const sink = new FlakySink();
  const ai = createIntelligence({
    product: 'claimtrace',
    providers: [new FakeProvider('l', 'local', [call, 'Recorded.'])],
    store: new MemoryStore(),
    auditSink: sink,
    approve: async () => true,
  });
  assert.throws(() => ai.registerTool({ ...decisionTool(log), requiresApproval: false }), /cannot disable approval/);
  ai.registerTool(decisionTool(log));
  const out = await ai.runAgent('claim-reviewer', 'record it');
  assert.deepEqual(log, ['C1']);
  assert.equal(out.steps[0]?.ok, true);
  assert.deepEqual(sink.stored.filter((e) => e.action.startsWith('tool:')).map((e) => e.outcome), ['approved', 'ok']);
});

test('claim decision: no human yes, an erroring approval step, or a default gate means it never runs', async () => {
  for (const approve of [async () => false, async () => { throw new Error('ui crashed'); }, undefined]) {
    const log: string[] = [];
    const sink = new FlakySink();
    const ai = createIntelligence({
      product: 'claimtrace',
      providers: [new FakeProvider('l', 'local', [call, 'Not done.'])],
      store: new MemoryStore(),
      auditSink: sink,
      ...(approve ? { approve } : {}),
    });
    ai.registerTool(decisionTool(log));
    const out = await ai.runAgent('claim-reviewer', 'record it');
    assert.deepEqual(log, [], 'never ran');
    assert.equal(out.steps[0]?.note, 'APPROVAL_DENIED');
    assert.deepEqual(sink.stored.filter((e) => e.action.startsWith('tool:')).map((e) => e.outcome), ['rejected']);
  }
});

test('claim decision: if the audit store is down the decision does not run; if it fails after, the result is withheld', async () => {
  const log: string[] = [];
  const sink = new FlakySink();
  sink.failing = true;
  const ai = createIntelligence({ product: 'claimtrace', providers: [new FakeProvider('l', 'local', [call, 'x'])], store: new MemoryStore(), auditSink: sink, approve: async () => true });
  ai.registerTool(decisionTool(log));
  const out = await ai.runAgent('claim-reviewer', 'go');
  assert.deepEqual(log, [], 'audit down before: tool did not run');
  assert.equal(out.steps[0]?.note, 'AUDIT_FAILED');

  // fails only on the second write (after the tool ran)
  const log2: string[] = [];
  const sink2: AuditSink = { async append(e) { if (e.action.startsWith('tool:') && e.outcome === 'ok') throw new Error('disk full'); } };
  const ai2 = createIntelligence({ product: 'claimtrace', providers: [new FakeProvider('l', 'local', [call, 'x'])], store: new MemoryStore(), auditSink: sink2, approve: async () => true });
  ai2.registerTool(decisionTool(log2));
  const out2 = await ai2.runAgent('claim-reviewer', 'go');
  assert.deepEqual(log2, ['C1'], 'it ran once');
  assert.equal(out2.steps[0]?.ok, false, 'but the result was withheld because the record could not be stored');
  assert.ok(ai2.audit.pending().length > 0, 'unstored record kept for retry');
});

test('claim reviewer cannot reach a cloud model', async () => {
  const cloud = new FakeProvider('c', 'cloud', ['cloud']);
  const local = new FakeProvider('l', 'local', ['hi'], false);
  const ai = createIntelligence({ product: 'claimtrace', providers: [local, cloud], store: new MemoryStore(), auditSink: new FlakySink() });
  await assert.rejects(() => ai.runAgent('claim-reviewer', 'hello'));
  assert.equal(cloud.calls.length, 0);
});
