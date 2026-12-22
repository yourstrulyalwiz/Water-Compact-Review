import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import router from './import-manager.js';
import { liveApproval, liveTicket, matchesLiveTicket } from '../lib/production-imports.js';

test('production uses the signed Billy selection and independently approves each file', async (t) => {
  const previous = { ...process.env };
  const env = process.env;
  env.NODE_ENV = 'production';
  env.REPLIT_DEPLOYMENT = '1';
  env.SESSION_SECRET = randomBytes(32).toString('hex');
  env.DATABASE_URL = 'postgresql://unused.invalid/fixture';
  env.COMPACT_IMPORT_ADMIN_KEY = randomBytes(32).toString('hex');
  delete env.COMPACT_PRODUCTION_APPROVAL;
  const server = express().use('/imports', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  try {
    const { createReviewerToken } = await import('../lib/reviewer-token.js');
    const { pool } = await import('@workspace/db');
    // Never connect. Only simulate a read of the signed reviewer's identity.
    const target = { id: 'selected', db: 'fixture', dataset: 'current' };
    t.mock.method(pool, 'query', async (sql: string, params: string[]) => {
      assert.match(sql, /r\.reviewer_id=\$1 AND r\.display_name='Billy'/);
      return { rows: params[0] === target.id ? [target] : [] };
    });
    const billy = createReviewerToken(target.id);
    const request = (token: string, path = 'access') =>
      fetch('http://127.0.0.1:' + address.port + '/imports/' + path, {
        method: path === 'access' ? 'GET' : 'POST',
        body: path === 'access' ? undefined : 'example',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
      });
    for (const token of [env.COMPACT_IMPORT_ADMIN_KEY, 'Billy', createReviewerToken('other')]) {
      assert.equal((await request(token)).status, 403);
    }
    assert.equal((await request(billy)).status, 200);
    assert.equal((await request(billy, 'apply-dates')).status, 403);
    const digest = 'a'.repeat(64);
    const dateApproval = () => liveApproval(target, 'dates', 'finalized', 'JAM', digest);
    const approval = dateApproval();
    assert.equal(approval.enabled, false);
    assert.equal(approval.issue, 'missing');
    env.COMPACT_PRODUCTION_APPROVAL = approval.approvalValue;
    assert(dateApproval().enabled);
    assert(!liveApproval(target, 'dates', 'finalized', 'JAM', 'b'.repeat(64)).enabled);
    assert(!liveApproval(target, 'dates', 'global-consensus', 'JAM', digest).enabled);
    assert(!liveApproval(target, 'dates', 'finalized', 'BEN', digest).enabled);
    assert(!liveApproval(target, 'compact', 'finalized', 'JAM', digest).enabled);
    assert(!liveApproval({ ...target, dataset: 'new' }, 'dates', 'finalized', 'JAM', digest).enabled);
    const ticket = liveTicket(approval.approvalId, billy);
    assert(matchesLiveTicket(ticket, approval.approvalId, billy));
    assert(!matchesLiveTicket(ticket, approval.approvalId, 'another'));
    assert(!matchesLiveTicket(ticket, 'another', billy));
    assert(
      !matchesLiveTicket(
        liveTicket(approval.approvalId, billy, Date.now() - 100),
        approval.approvalId,
        billy,
      ),
    );
    delete env.REPLIT_DEPLOYMENT;
    assert(!dateApproval().enabled);
  } finally {
    for (const name of Object.keys(env)) if (!(name in previous)) delete env[name];
    Object.assign(env, previous);
    server.closeAllConnections();
    server.close();
  }
});

test('one production ZIP stays approved across republishes, but always needs a fresh signed preview', () => {
  const env = process.env;
  const before = { ...env };
  try {
    env.NODE_ENV = 'production';
    env.REPLIT_DEPLOYMENT = '1';
    env.REPL_ID = 'initial-instance';
    env.SESSION_SECRET = randomBytes(32).toString('hex');
    env.DATABASE_URL = 'postgresql://unused.invalid/db';
    env.PRIVATE_OBJECT_DIR = '/test-archive/private';
    const target = { id: 'selected', db: 'db', dataset: 'active' };
    const digest = 'a'.repeat(64);
    const preview = (context = target, file = digest) =>
      liveApproval(context, 'compact', 'finalized', '', file);
    env.COMPACT_PRODUCTION_APPROVAL = 'backup-verified-' + '0'.repeat(64);
    const first = preview();
    assert(!first.enabled);
    assert.equal(first.issue, 'legacy');
    assert.match(first.approvalValue, /^backup-verified-v2-[a-f0-9]{64}-[a-f0-9]{64}$/);
    for (const invalid of ['*', 'true', first.approvalValue + ' ', 'backup-verified-v2-' + digest]) {
      env.COMPACT_PRODUCTION_APPROVAL = invalid;
      assert(!preview().enabled);
      assert.equal(preview().issue, 'format');
    }
    env.COMPACT_PRODUCTION_APPROVAL = first.approvalValue;
    assert(preview().enabled);
    const oldTicket = liveTicket(first.approvalId, 'session');
    env.REPL_ID = 'republished-instance';
    assert(preview().enabled);
    assert(!matchesLiveTicket(oldTicket, preview().approvalId, 'session'));
    const interim = liveTicket(preview().approvalId, 'session');
    env.SESSION_SECRET = randomBytes(32).toString('hex');
    const again = preview();
    assert(again.enabled);
    assert.equal(again.approvalValue, first.approvalValue);
    assert(!matchesLiveTicket(interim, again.approvalId, 'session'));
    const ticket = liveTicket(again.approvalId, 'session');
    assert(matchesLiveTicket(ticket, again.approvalId, 'session'));
    const different = preview(target, 'b'.repeat(64));
    assert(!different.enabled);
    assert.equal(different.issue, 'file');
    assert(!matchesLiveTicket(ticket, different.approvalId, 'session'));
    for (const change of [{ id: 'other' }, { db: 'other' }, { dataset: 'other' }]) {
      const result = preview({ ...target, ...change });
      assert(!result.enabled);
      assert.equal(result.issue, 'destination');
    }
    env.DATABASE_URL = 'postgresql://other.invalid/db';
    assert(!preview().enabled);
    env.DATABASE_URL = 'postgresql://unused.invalid:5433/db';
    assert(!preview().enabled);
    env.DATABASE_URL = 'postgresql://unused.invalid:5432/db';
    assert(preview().enabled);
    env.PRIVATE_OBJECT_DIR = '/different/private';
    assert(!preview().enabled);
    env.PRIVATE_OBJECT_DIR = '/test-archive/private';
    delete env.COMPACT_PRODUCTION_APPROVAL;
    assert(!preview().enabled);
  } finally {
    for (const name of Object.keys(env)) if (!(name in before)) delete env[name];
    Object.assign(env, before);
  }
});
