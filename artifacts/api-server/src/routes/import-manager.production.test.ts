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
    const approval = liveApproval(target, 'dates', 'finalized', 'JAM', 'digest');
    assert.equal(approval.enabled, false);
    env.COMPACT_PRODUCTION_APPROVAL = 'backup-verified-' + approval.approvalId;
    assert(liveApproval(target, 'dates', 'finalized', 'JAM', 'digest').enabled);
    assert(!liveApproval(target, 'dates', 'finalized', 'JAM', 'other').enabled);
    assert(!liveApproval(target, 'dates', 'global-consensus', 'JAM', 'digest').enabled);
    assert(!liveApproval(target, 'compact', 'finalized', 'JAM', 'digest').enabled);
    assert(!liveApproval({ ...target, dataset: 'new' }, 'dates', 'finalized', 'JAM', 'digest').enabled);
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
    assert(!liveApproval(target, 'dates', 'finalized', 'JAM', 'digest').enabled);
  } finally {
    for (const name of Object.keys(env)) if (!(name in previous)) delete env[name];
    Object.assign(env, previous);
    server.closeAllConnections();
    server.close();
  }
});
