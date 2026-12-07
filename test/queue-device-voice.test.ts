import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OfflineQueue, detectCapability, selectModel, MODEL_CATALOGUE, IntelligenceError,
  extractTasksByRules, extractVoiceNote, WhisperRnTranscriber, ProviderRouter, AuditLog, PermissionPolicy,
  LocalLlamaProvider, CloudProvider, type LlamaRuntime, type FetchLike,
} from '../src/index.js';
import { FakeProvider, MemoryStore } from './helpers.js';

const GB = 1024 ** 3;

test('queue: nothing runs offline, runs when online, survives a restart, retries with backoff, dead-letters, dedupes', async () => {
  const store = new MemoryStore();
  let t = 1_000_000;
  const mk = () => new OfflineQueue({ store, now: () => t, maxAttempts: 3, baseDelayMs: 1000 });
  const q = mk();
  const a = await q.enqueue('sync', { n: 1 }, 'k1');
  const dup = await q.enqueue('sync', { n: 1 }, 'k1');
  assert.equal(a.id, dup.id, 'duplicate key kept once');
  await q.enqueue('flaky', {}, 'k2');
  const ran: string[] = [];
  const handlers = {
    sync: async (task: { id: string }) => void ran.push(task.id),
    flaky: async () => { throw new Error('server down'); },
  };
  assert.deepEqual(await q.process(handlers, false), { done: 0, failed: 0, dead: 0, skipped: 2 });
  assert.equal(ran.length, 0);
  const q2 = mk(); // "app restart": new instance, same store
  assert.equal((await q2.list()).length, 2, 'tasks persisted');
  assert.deepEqual(await q2.process(handlers, true), { done: 1, failed: 1, dead: 0, skipped: 0 });
  assert.deepEqual(await q2.process(handlers, true), { done: 0, failed: 0, dead: 0, skipped: 1 }, 'backoff: not due yet');
  t += 1000;
  assert.equal((await q2.process(handlers, true)).failed, 1);
  t += 5000;
  assert.equal((await q2.process(handlers, true)).dead, 1, 'third failure is dead-lettered');
  assert.equal((await q2.list()).find((x) => x.type === 'flaky')?.status, 'dead');
});

test('device: tiers, unsupported cases, storage limit, and verified-licence model selection', () => {
  assert.equal(detectCapability({ platform: 'android', totalRamBytes: 2 * GB, freeStorageBytes: 20 * GB, cpuCores: 8, abis: ['arm64-v8a'] }).tier, 'unsupported');
  assert.equal(detectCapability({ platform: 'android', totalRamBytes: 8 * GB, freeStorageBytes: 20 * GB, cpuCores: 8, abis: ['armeabi-v7a'] }).tier, 'unsupported');
  const entry = detectCapability({ platform: 'android', totalRamBytes: 4 * GB, freeStorageBytes: 10 * GB, cpuCores: 8, abis: ['arm64-v8a'] });
  assert.equal(entry.tier, 'entry');
  assert.equal(selectModel(entry).id, 'qwen2.5-1.5b-instruct-q4_k_m');
  const high = detectCapability({ platform: 'android', totalRamBytes: 12 * GB, freeStorageBytes: 50 * GB, cpuCores: 8, abis: ['arm64-v8a'] });
  assert.equal(high.tier, 'high');
  assert.equal(selectModel(high, { commercial: true }).licenceVerified, true, 'unverified 3B model is never picked for commercial use');
  assert.ok(MODEL_CATALOGUE.every((m) => !m.commercialOk || m.licenceVerified), 'no model is marked commercial without a verified licence');
  const tiny = detectCapability({ platform: 'android', totalRamBytes: 4 * GB, freeStorageBytes: 1.5 * GB, cpuCores: 8, abis: ['arm64-v8a'] });
  assert.throws(() => selectModel(tiny), (e: unknown) => e instanceof IntelligenceError && e.code === 'LICENCE');
});

test('voice: rules fallback finds jobs; model JSON is used when valid and rejected when not; whisper adapter trims', async () => {
  const note = 'Mr Dlamini called. We need to fix the gate hinge. Please order two bags of cement. It rained all day.';
  const rules = extractTasksByRules(note);
  assert.deepEqual(rules.tasks.map((x) => x.title), ['We need to fix the gate hinge', 'Please order two bags of cement']);
  const mk = (reply: string) =>
    new ProviderRouter([new FakeProvider('l', 'local', [reply])], { localOnlyClasses: [], cloudAllowed: false, cloudForComplex: false }, new PermissionPolicy(), new AuditLog());
  const p = { product: 'nahahands', actor: 'job-card-agent' };
  const good = await extractVoiceNote(mk('{"summary":"Gate repair","tasks":[{"title":"Fix gate hinge","assignee":"Sipho"}]}'), p, note);
  assert.equal(good.source, 'model');
  assert.deepEqual(good.tasks, [{ title: 'Fix gate hinge', assignee: 'Sipho' }]);
  const bad = await extractVoiceNote(mk('I cannot do that'), p, note);
  assert.equal(bad.source, 'rules');
  assert.equal(bad.tasks.length, 2);
  const w = new WhisperRnTranscriber({ transcribe: () => ({ promise: Promise.resolve({ result: '  hello world \n', language: 'en' }) }) });
  assert.deepEqual(await w.transcribe('/a.wav'), { text: 'hello world', language: 'en' });
});

test('local llama provider: lazy-loads once, maps messages, streams tokens, reports errors, unloads', async () => {
  let inits = 0;
  let released = 0;
  let lastParams: any;
  const runtime: LlamaRuntime = {
    async initLlama(params) {
      inits++;
      assert.equal(params.model, '/models/q.gguf');
      return {
        async completion(params, cb) {
          lastParams = params;
          cb?.({ token: 'Hel' });
          cb?.({ token: 'lo' });
          return { text: 'Hello', timings: { predicted_n: 2, prompt_n: 5 } };
        },
        async release() { released++; },
      };
    },
  };
  const p = new LocalLlamaProvider({ runtime, modelPath: '/models/q.gguf', modelName: 'q' });
  const tokens: string[] = [];
  const r1 = await p.complete({ messages: [{ role: 'system', content: 's' }, { role: 'tool', content: 't' }], json: true, onToken: (t) => tokens.push(t) });
  await p.complete({ messages: [{ role: 'user', content: 'u' }] });
  assert.equal(inits, 1, 'model loaded once');
  assert.equal(r1.text, 'Hello');
  assert.equal(r1.locality, 'local');
  assert.deepEqual(tokens, ['Hel', 'lo']);
  assert.equal(lastParams.messages.length, 1);
  await p.unload();
  assert.equal(released, 1);
  const broken = new LocalLlamaProvider({ runtime: { initLlama: async () => { throw new Error('bad gguf'); } }, modelPath: 'x', modelName: 'x' });
  await assert.rejects(() => broken.complete({ messages: [] }), /Local model failed to load: bad gguf/);
});

test('cloud provider: builds an OpenAI-style request, reads the reply, surfaces HTTP errors, never logs the key', async () => {
  let seen: { url: string; headers: Record<string, string>; body: any } | undefined;
  const ok: FetchLike = async (url, init) => {
    seen = { url, headers: init.headers, body: JSON.parse(init.body) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }), text: async () => '' };
  };
  const c = new CloudProvider({ baseUrl: 'https://x.test/v1', model: 'm', getApiKey: async () => 'SECRET', fetch: ok, isOnline: async () => true });
  const r = await c.complete({ messages: [{ role: 'user', content: 'yo' }], json: true });
  assert.equal(r.text, 'hi');
  assert.equal(seen?.url, 'https://x.test/v1/chat/completions');
  assert.equal(seen?.headers.authorization, 'Bearer SECRET');
  assert.deepEqual(seen?.body.response_format, { type: 'json_object' });
  assert.equal(JSON.stringify(r).includes('SECRET'), false);
  const bad = new CloudProvider({ baseUrl: 'u', model: 'm', getApiKey: async () => 'k', fetch: async () => ({ ok: false, status: 429, json: async () => ({}), text: async () => '' }), isOnline: async () => true });
  await assert.rejects(() => bad.complete({ messages: [] }), /answered 429/);
});
