// The API starts an isolated worker for each upload. The API owns the temporary directory and removes
// it on completion, including after a worker timeout. No default DB connection.
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { requireThat, sha, type AppendPackage } from './append/package.js';
import { validateUpload } from './append/upload.js';
import { applyAppend, inventory, preflight, UnregisteredTaxonomy, verifyBatch } from './append/database.js';
import { openSourceCategories } from './append/v51.js';
import { archivePackage, installPdfAssets, verifyPdfAssets } from './append/assets.js';
import { dateTemplate, processDates, type DatePlan, type Scope } from './append/target-dates.js';
import { type Row } from './append/columns.js';

const env = process.env;
const dataset = env.COMPACT_IMPORT_DATASET || '';
const live = env.NODE_ENV === 'production' && env.REPLIT_DEPLOYMENT === '1';
const url = live ? env.DATABASE_URL : env.COMPACT_V51_DEVELOPMENT_URL;
const [operation, folder, scope, country] = process.argv.slice(2);
const apply = operation?.startsWith('apply-');
const reason = env.COMPACT_IMPORT_REASON || '';
const operator = env.COMPACT_IMPORT_OPERATOR || '';
const pdfRoot = fileURLToPath(new URL('../../.local/compact-imports/', import.meta.url));

function describe(pkg: AppendPackage, connected = false) {
  const { candidate_baselines: rows, documents, candidate_evidence, evidence_rectangles } = pkg.data;
  const countries = documents
    .map((doc) => {
      const local = rows.filter((r) => r.country_code === doc.country_code);
      const n = (s: string) => local.filter((r) => r.target_date_status === s).length;
      return {
        code: doc.country_code,
        name: doc.country,
        pages: doc.pdf_page_count,
        screened: local.length,
        retained: local.filter((r) => r.target_date_status !== null).length,
        yes: n('Yes'),
        no: n('No'),
        uncertain: n('Date to confirm'),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    key: pkg.manifest.batch_key,
    fingerprint: pkg.fingerprint,
    countries,
    screened: rows.length,
    retained: pkg.manifest.expected_added_review_actions,
    links: candidate_evidence.length,
    highlights: evidence_rectangles.length,
    categories: connected ? [] : openSourceCategories(pkg.reference.Taxonomy_Questions).map((q) => ({
      id: q.candidate_id,
      label: q.Tier2_Category,
    })),
    questions: rows
      .filter((r) => r.target_date_status === 'Date to confirm')
      .map((r) => ({ id: r.candidate_id, note: r.target_date_source })),
  };
}

async function snapshot<T>(client: PoolClient, query: () => Promise<T>) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    return await query();
  } finally {
    await client.query('ROLLBACK');
  }
}

async function checkTarget(client: PoolClient) {
  const { rows } = await client.query('SELECT current_database() AS db, to_regclass($1) AS dates', [
    'compact_v5.current_target_dates',
  ]);
  requireThat(rows[0].db === env.COMPACT_IMPORT_DATABASE, 'The database name differs');
  requireThat(rows[0].dates, 'The database needs migration 005 before connected checks');
  const state = await client.query('SELECT active_dataset_id FROM compact_v5.dataset_state WHERE singleton');
  requireThat(state.rows[0]?.active_dataset_id === dataset, 'The active dataset differs');
}

async function compact(client: PoolClient, pkg: AppendPackage) {
  if (live)
    requireThat(
      pkg.manifest.countries.every((c: Row) => c.pdf_path === 'pdfs/' + c.country_code + '.pdf'),
      'Unexpected production PDF path',
    );
  const plan = await snapshot(client, async () => {
    const result = await preflight(client, pkg, dataset);
    if (result.existing) {
      await verifyBatch(client, pkg, dataset, result.existing.batch_id);
      return { batch: result.existing.batch_id };
    }
    return { before: apply ? await inventory(client, dataset) : undefined };
  });
  // A successful preflight has verified every candidate against this dataset.
  const summary = describe(pkg, true);
  if (plan.batch) return { ...summary, state: 'existing', batch: plan.batch };
  if (!apply) return { ...summary, state: 'ready' };
  requireThat(plan.before && env.PRIVATE_OBJECT_DIR, 'Private storage is required for an append');
  // Reuse the operator's private provenance archive. Development PDFs live
  // outside the source bundle so publishing an app never deploys them.
  const receipt = await archivePackage(pkg);
  if (!live) {
    await installPdfAssets(pkg, pdfRoot);
    await verifyPdfAssets(pkg, pdfRoot);
  }
  const result = await applyAppend(client, pkg, dataset, plan.before, {
    ...receipt,
    operator,
    reason,
    ...(live && { approval_id: env.COMPACT_APPROVAL_ID }),
  });
  return { state: result.result, batch: result.batch_id };
}

async function dates(client: PoolClient) {
  const input: DatePlan = JSON.parse(await readFile(path.join(folder!, 'upload'), 'utf8'));
  requireThat(input?.dataset_id === dataset, 'The date template is for another dataset');
  requireThat(
    input.scope === scope && input.country === (country || null),
    'Choose the same group and country as the downloaded template',
  );
  const result = await processDates(client, input, apply ? { operator, reason } : undefined);
  const rows = new Map(input.rows.map((r) => [r.candidate_id, r]));
  return {
    state: apply ? 'updated' : result.changed ? 'ready' : 'unchanged',
    scope: input.scope,
    batch: result.batch_id,
    changed: result.changed,
    unchanged: result.unchanged,
    changes: result.changes.map((c) => ({
      ...c,
      date: rows.get(c.candidate_id)?.target_date,
      source: rows.get(c.candidate_id)?.target_date_source,
    })),
  };
}

async function history(client: PoolClient) {
  const result = await client.query(
    `
    SELECT * FROM (
      SELECT 'Compacts' AS kind, batch_id, batch_key AS label, status, coalesce(completed_at,started_at) AS at_time,
             diagnostics #>> '{archive,operator}' AS operator, diagnostics #>> '{archive,reason}' AS reason,
             diagnostics #>> '{additions,candidate_baselines}' AS count
        FROM compact_v5.import_batches WHERE dataset_id=$1
      UNION ALL
      SELECT 'Target dates', batch_id, NULL, 'updated', max(changed_at), changed_by, reason, count(*)::text
        FROM compact_v5.target_date_history WHERE dataset_id=$1 GROUP BY batch_id, changed_by, reason
    ) recent ORDER BY at_time DESC LIMIT 50`,
    [dataset],
  );
  // Never expose private operator notes via a self-selected name.
  return { history: live ? result.rows.map(({ operator, reason, ...event }) => event) : result.rows };
}

function failure(error: any) {
  // Do not echo SQL, customer records, local paths, archive contents or URLs.
  if (error?.code && error.code !== 'ERR_ASSERTION')
    return error.code === 'ENOENT'
      ? 'A required file is missing.'
      : 'The database or private storage check failed. Verify the connection and configuration.';
  if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError)
    return 'A file has an invalid structure. Check the package or download a fresh date template.';
  const message = String(error?.message || '');
  if (
    /^[A-Za-z0-9][\w.,: /()'–-]{1,650}$/.test(message) &&
    !/https?:|postgres|select |insert |\/tmp\//i.test(message)
  )
    return message;
  return 'Validation failed. Check file integrity, the staging format and the development settings.';
}

async function run() {
  const dev =
    env.NODE_ENV === 'development' &&
    !env.REPLIT_DEPLOYMENT &&
    env.COMPACT_APPEND_TARGET_ENV !== 'production';
  requireThat(dev || live, 'Unknown import environment');
  if (apply) {
    requireThat(
      env.COMPACT_IMPORT_WRITES === (live ? 'production' : 'development') && operator && reason && url,
      'Writes are disabled',
    );
    if (live)
      requireThat(
        /^[a-f0-9]{64}$/.test(env.COMPACT_APPROVAL_ID ?? '') &&
          env.COMPACT_APPROVED_DIGEST === sha(await readFile(path.join(folder!, 'upload'))),
        'The submitted file differs from the approved file',
      );
  }
  const pkg = operation?.endsWith('-compact') ? await validateUpload(folder!) : null;
  if (pkg && !url && !apply) return { ...describe(pkg), state: 'offline' };
  requireThat(url && dataset && env.COMPACT_IMPORT_DATABASE, 'Connect a dataset first');
  const pool = new Pool({
    connectionString: url,
    max: 1,
    connectionTimeoutMillis: 8000,
    statement_timeout: 60000,
    lock_timeout: 5000,
    application_name: live ? 'compact-production-imports' : 'compact-development-imports',
  });
  try {
    const client = await pool.connect();
    try {
      await checkTarget(client);
      if (pkg) return await compact(client, pkg);
      if (operation === 'template')
        return await snapshot(client, () => dateTemplate(client, dataset, scope as Scope, country || null));
      if (operation === 'history') return await snapshot(client, () => history(client));
      requireThat(operation === 'preview-dates' || operation === 'apply-dates', 'Unknown operation');
      return await dates(client);
    } finally {
      client.release();
    }
  } catch (e) {
    if (pkg && !apply) {
      const summary = describe(pkg);
      if (e instanceof UnregisteredTaxonomy) summary.categories = e.missing;
      const problem = e instanceof UnregisteredTaxonomy && e.needsMigration006
        ? 'The database needs migration 006 to register the new Annex D categories'
        : failure(e);
      return { ...summary, state: 'blocked', problem };
    }
    throw e;
  } finally {
    await pool.end();
  }
}

// PDF libraries can print diagnostics to stdout. Only the last, tagged line
// carries the response, and no raw worker output is forwarded to the browser.
const report = (result: unknown) => process.stdout.write('\nCOMPACT_RESULT ' + JSON.stringify(result) + '\n');
run().then(report, (e) => report({ error: failure(e) }));
