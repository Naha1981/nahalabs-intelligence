import test from 'node:test';
import assert from 'node:assert/strict';
import { AuditLog, PermissionPolicy, ProviderRouter, IntelligenceError } from '../src/index.js';
import { FakeProvider } from './helpers.js';

const p = { product: 'prod', actor: 'a' };
const allowCloud = () => new PermissionPolicy([{ product: '*', actor: '*', action: 'provider:cloud', effect: 'allow' }]);
const mk = (local: FakeProvider, cloud: FakeProvider, policy = { localOnlyClasses: ['personal' as const], cloudAllowed: true, cloudForComplex: true }, perms = allowCloud()) =>
  new ProviderRouter([local, cloud], policy, perms, new AuditLog());

test('personal data never goes to cloud, even for a complex task and even when the local model is down', async () => {
  const local = new FakeProvider('l', 'local', ['local answer']);
  const cloud = new FakeProvider('c', 'cloud', ['cloud answer']);
  const r = mk(local, cloud);
  const out = await r.complete({ messages: [] }, { principal: p, dataClass: 'personal', task: 'complex' });
  assert.equal(out.provider, 'l');
  local.available = false;
  await assert.rejects(() => r.complete({ messages: [] }, { principal: p, dataClass: 'personal' }), (e: unknown) => e instanceof IntelligenceError && e.code === 'LOCAL_REQUIRED');
  assert.equal(cloud.calls.length, 0, 'cloud was never called');
});

test('complex public task goes to cloud when online; basic stays local; offline falls back to local', async () => {
  const local = new FakeProvider('l', 'local');
  const cloud = new FakeProvider('c', 'cloud');
  const r = mk(local, cloud);
  assert.equal((await r.complete({ messages: [] }, { principal: p, dataClass: 'public', task: 'complex' })).provider, 'c');
  assert.equal((await r.complete({ messages: [] }, { principal: p, dataClass: 'public', task: 'basic' })).provider, 'l');
  cloud.available = false;
  assert.equal((await r.complete({ messages: [] }, { principal: p, dataClass: 'public', task: 'complex' })).provider, 'l');
});

test('cloud is refused without a permission rule and when the product forbids it; requireLocal wins', async () => {
  const local = new FakeProvider('l', 'local');
  const cloud = new FakeProvider('c', 'cloud');
  const noRule = mk(local, cloud, { localOnlyClasses: [], cloudAllowed: true, cloudForComplex: true }, new PermissionPolicy());
  assert.equal((await noRule.complete({ messages: [] }, { principal: p, dataClass: 'public', task: 'complex' })).provider, 'l');
  const forbidden = mk(local, cloud, { localOnlyClasses: [], cloudAllowed: false, cloudForComplex: true });
  assert.equal((await forbidden.complete({ messages: [] }, { principal: p, dataClass: 'public', task: 'complex' })).provider, 'l');
  const r = mk(local, cloud);
  assert.equal((await r.complete({ messages: [] }, { principal: p, dataClass: 'public', task: 'complex', requireLocal: true })).provider, 'l');
});

test('local down and nothing else allowed gives a clear error; local down and cloud ok falls back to cloud', async () => {
  const local = new FakeProvider('l', 'local', ['x'], false);
  const cloud = new FakeProvider('c', 'cloud');
  const r = mk(local, cloud);
  assert.equal((await r.complete({ messages: [] }, { principal: p, dataClass: 'public' })).provider, 'c');
  cloud.available = false;
  await assert.rejects(() => r.complete({ messages: [] }, { principal: p, dataClass: 'public' }), (e: unknown) => e instanceof IntelligenceError && e.code === 'NO_PROVIDER');
});
