import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import express from 'express';
import router from './import-manager.js';

test('imports are development-only, independent of reviewer identity and read-only by default', async (t) => {
  const server = express().use('/imports', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const before = { ...process.env };
  const env = process.env;
  const key = randomBytes(32).toString('hex');
  const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/octet-stream' };
  const get = (path: string, opts?: RequestInit) =>
    fetch('http://127.0.0.1:' + address.port + '/imports/' + path, opts);
  const post = (path: string, body: Buffer | string) => get(path, { method: 'POST', headers, body });
  try {
    for (const name of Object.keys(env)) {
      if (
        name.startsWith('COMPACT_') ||
        ['REPLIT_DEPLOYMENT', 'PRODUCTION_DATABASE_URL', 'PRIVATE_OBJECT_DIR'].includes(name)
      )
        delete env[name];
    }
    env.NODE_ENV = 'development';
    env.DATABASE_URL = 'postgresql://unused.invalid/disposable';
    assert.equal((await get('status')).status, 404);
    env.COMPACT_IMPORT_ADMIN_KEY = key;
    env.NODE_ENV = 'production';
    assert.equal((await get('status')).status, 404);
    assert.equal((await post('apply-compact', 'x')).status, 404);
    env.NODE_ENV = 'development';
    env.REPLIT_DEPLOYMENT = '1';
    assert.equal((await get('status')).status, 404);
    delete env.REPLIT_DEPLOYMENT;
    assert.equal((await get('status')).status, 200);
    assert.equal((await get('access')).status, 401);
    assert.equal((await get('access', { headers: { Authorization: 'Bearer reviewer-token' } })).status, 401);
    const access = async () => (await (await get('access', { headers })).json()) as any;
    assert.equal((await access()).connected, false);
    assert.equal((await post('preview-dates', '{}')).status, 409);
    assert.equal((await post('preview-compact', 'invalid zip')).status, 422);
    assert.equal((await post('arbitrary-script', 'x')).status, 404);

    if (env.V51_UPLOAD_TEST) {
      const response = await post('preview-compact', await readFile(env.V51_UPLOAD_TEST));
      const summary = (await response.json()) as any;
      assert.equal(response.status, 200);
      assert.equal(summary.state, 'offline');
      assert(!summary.ticket && !summary.rows);
      assert.equal(
        summary.screened,
        summary.countries.reduce((n: number, c: any) => n + c.screened, 0),
      );
      assert.equal(
        summary.retained,
        summary.countries.reduce((n: number, c: any) => n + c.yes + c.no + c.uncertain, 0),
      );
      t.diagnostic(
        summary.countries.length + ' PDFs, ' + summary.screened + ' candidates verified without a database',
      );
    }

    // No request below should reach a database or a storage service.
    env.COMPACT_IMPORT_DATABASE = 'disposable';
    env.COMPACT_IMPORT_DATASET = 'fixture';
    env.COMPACT_V51_DEVELOPMENT_URL = 'postgresql://other.invalid/disposable';
    assert.equal((await access()).connected, false);
    env.COMPACT_V51_DEVELOPMENT_URL = env.DATABASE_URL;
    env.PRODUCTION_DATABASE_URL = 'postgresql://other-user@unused.invalid/disposable?sslmode=require';
    assert.equal((await access()).connected, false);
    delete env.PRODUCTION_DATABASE_URL;
    assert.equal((await access()).writes, false);
    assert.equal((await post('apply-dates', '{}')).status, 403);
    env.COMPACT_IMPORT_WRITES = 'development';
    env.COMPACT_IMPORT_OPERATOR = 'Test';
    assert.equal((await post('apply-dates', '{}')).status, 409);
    assert.equal((await post('apply-compact', 'x')).status, 403);
  } finally {
    for (const name of Object.keys(env)) if (!(name in before)) delete env[name];
    Object.assign(env, before);
    server.closeAllConnections();
    server.close();
  }
});
