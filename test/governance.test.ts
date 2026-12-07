import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sha256Hex, AuditLog, PermissionPolicy } from '../src/index.js';

test('sha256 matches node crypto on many inputs, including multi-block and unicode', () => {
  const inputs = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), 'Jane Citizen, Pretoria, R48 000 ✓', 'x'.repeat(119)];
  for (const s of inputs) assert.equal(sha256Hex(s), createHash('sha256').update(s).digest('hex'), `input length ${s.length}`);
});

test('audit chain verifies, and detects edit, delete and reorder', () => {
  const log = new AuditLog(() => new Date('2026-12-07T10:00:00Z'));
  const p = { product: 'p', actor: 'a' };
  log.record(p, 'x', 'ok');
  log.record(p, 'y', 'denied', { why: 'test' });
  log.record(p, 'z', 'ok');
  assert.equal(log.verify(), -1);
  const copy = JSON.parse(log.toJSON());
  copy[1].outcome = 'ok';
  assert.equal(AuditLog.verify(copy), 1, 'edited entry found');
  const deleted = JSON.parse(log.toJSON());
  deleted.splice(1, 1);
  assert.notEqual(AuditLog.verify(deleted), -1, 'deleted entry found');
  const swapped = JSON.parse(log.toJSON());
  [swapped[1], swapped[2]] = [swapped[2], swapped[1]];
  assert.notEqual(AuditLog.verify(swapped), -1, 'reorder found');
});

test('permissions: default deny, allow, deny beats allow, data class scope', () => {
  const pol = new PermissionPolicy();
  const p = { product: 'yfc', actor: 'tutor' };
  assert.equal(pol.check(p, 'tool:x').allowed, false);
  pol.add({ product: 'yfc', actor: '*', action: 'tool:x', effect: 'allow' });
  assert.equal(pol.check(p, 'tool:x').allowed, true);
  assert.equal(pol.check({ product: 'other', actor: 'tutor' }, 'tool:x').allowed, false);
  pol.add({ product: 'yfc', actor: 'tutor', action: 'tool:x', effect: 'deny' });
  assert.equal(pol.check(p, 'tool:x').allowed, false);
  const scoped = new PermissionPolicy([{ product: '*', actor: '*', action: 'provider:cloud', effect: 'allow', dataClasses: ['public'] }]);
  assert.equal(scoped.check(p, 'provider:cloud', 'public').allowed, true);
  assert.equal(scoped.check(p, 'provider:cloud', 'personal').allowed, false);
});
