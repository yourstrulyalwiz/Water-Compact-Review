// Development operator only. No fallback to Replit's default DATABASE_URL.
import { readFile, writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { dateTemplate, processDates, type Scope } from './append/target-dates.js';
import { requireThat, sha } from './append/package.js';

const [command, ...args] = process.argv.slice(2).filter((x) => x !== '--');
function arg(name: string) {
  const i = args.indexOf('--' + name);
  const v = args[i + 1];
  requireThat(i >= 0 && v && !v.startsWith('--'), 'Missing --' + name);
  return v;
}

async function main() {
  requireThat(['template', 'preview', 'apply'].includes(command!), 'Choose template, preview or apply');
  requireThat(
    arg('environment') === 'development' &&
      process.env.NODE_ENV !== 'production' &&
      process.env.COMPACT_APPEND_TARGET_ENV !== 'production' &&
      !process.env.REPLIT_DEPLOYMENT,
    'Development operator only',
  );
  const url = process.env.COMPACT_V51_DEVELOPMENT_URL;
  requireThat(
    url && url !== process.env.PRODUCTION_DATABASE_URL,
    'Provide a separate development connection',
  );
  const dataset = arg('dataset');
  const pool = new Pool({ connectionString: url, max: 1, application_name: 'compact-v51-date-review' });
  const client = await pool.connect();
  try {
    const db = (await client.query('SELECT current_database() AS name')).rows[0].name;
    requireThat(arg('expected-database') === db, 'Database identity differs');
    if (command === 'template') {
      const draft = await dateTemplate(
        client,
        dataset,
        arg('scope') as Scope,
        args.includes('--country') ? arg('country') : null,
      );
      await writeFile(arg('output'), JSON.stringify(draft, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      return { scope: draft.scope, exported: draft.rows.length, database_changed: false };
    }
    const bytes = await readFile(arg('input'));
    const input = JSON.parse(bytes.toString('utf8'));
    requireThat(input.dataset_id === dataset, 'Dataset identity differs');
    const fingerprint = sha(bytes);
    if (command === 'preview') return { input_sha256: fingerprint, ...(await processDates(client, input)) };
    requireThat(arg('expected-sha256') === fingerprint, 'Input differs from preview');
    return await processDates(client, input, { operator: arg('operator'), reason: arg('reason') });
  } finally {
    client.release();
    await pool.end();
  }
}

main()
  .then((r) => console.log(JSON.stringify(r, null, 2)))
  .catch((e) => {
    console.error(
      'Date operation failed',
      e.code ||
        (e instanceof SyntaxError
          ? 'Invalid JSON'
          : String(e.message).replace(/postgres(?:ql)?:\/\/\S+/g, '[redacted]')),
    );
    process.exitCode = 1;
  });
