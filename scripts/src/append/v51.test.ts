// No sockets, database credentials, remote storage, migration hooks or private
// fixtures. The optional full rehearsal reads only the supplied local handoff.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { PoolClient } from 'pg';
import { columns, tables, type Row } from './columns.js';
import { sha, validatePackage, type AppendPackage } from './package.js';
import { preflight, inventory, assertPreserved, applyAppend, verifyBatch } from './database.js';
import { openSourceCategories, validateTiming } from './v51.js';
import additions from './annex-d-v51.json' with { type: 'json' };
import { dateTemplate, processDates } from './target-dates.js';
import { installPdfAssets, verifyPdfAssets } from './assets.js';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const dataset = 'isolated-timing-test';
const id = 'JAM-RA-001';
const operator = { operator: 'test operator', reason: 'Compare original text' };
const dates = {
  target_date_status: 'Yes',
  target_date: 'Within 18 months of adoption',
  target_date_source: 'Table 3, p. 1',
};
const noDate = {
  target_date_status: 'No',
  target_date: null,
  target_date_source: 'Page 1 gives only a sector horizon',
};
const row = (names: string, extras: Row) => ({
  ...Object.fromEntries(names.split(',').map((k) => [k, null])),
  ...extras,
});
const fixture = async (dir: string) => {
  const fields = JSON.parse(
    await readFile(path.join(repo, 'source_package/v5/candidate-field-map.json'), 'utf8'),
  );
  const files: Row[] = [];
  async function put(name: string, value: unknown) {
    const bytes = typeof value === 'string' ? value : JSON.stringify(value);
    const filename = path.join(dir, name);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, bytes);
    files.push({ path: name, sha256: sha(bytes), size_bytes: Buffer.byteLength(bytes) });
    return name;
  }
  await put('reference/candidate-field-map.json', fields);
  await put('reference/repository-reference-data.json', { Taxonomy: [], Scalable_Solutions: [] });
  const doc = 'JAM-DOC-2026-001',
    run = 'test-v5-run';
  const data: Record<string, Row[]> = Object.fromEntries(tables.map((k) => [k, []]));
  const archive: Record<string, Row[]> = {};
  const labels = [
    'Documents',
    'Analysis_Runs',
    'Candidates',
    'Evidence',
    'Candidate_Evidence',
    'Anchor_Rectangles',
    'Relationships',
    'ID_Crosswalk',
    'Scan_Log',
    'QA_Log',
  ];
  const common = { document_id: doc, analysis_run_id: run };
  const stream = 'High-confidence Reform Action';
  for (const n of ['001', '002', '003', '004', '005']) {
    const cid = 'JAM-RA-' + n;
    const r: Row = row(columns.candidate_baselines, {
      ...common,
      candidate_id: cid,
      country: 'Jamaica',
      country_code: 'JAM',
      source_reference: 'p. 1',
      reform_action_statement_english: 'Adopt policy ' + n,
      cluster_role: 'Standalone',
      candidate_stream: stream,
      six_criteria_pass: 1,
      water_financing_relevance: 0,
      analysis_version_id: cid + '-v5',
      additional_scalable_solutions: [],
      secondary_reform_domain_tags: [],
      regional_confirmation_decision: 'Pending',
      final_status: 'Pending',
      count_in_final_reform_total: 0,
    });
    for (const k of Object.keys(r)) if (/^c\d_/.test(k)) r[k] = 1;
    r.source_row = Object.fromEntries(
      fields.map((f: Row) => {
        const v = r[f.api_and_database_name];
        return [f.workbook_header, Array.isArray(v) ? null : v];
      }),
    );
    data.candidate_baselines!.push(r);
    data.candidate_evidence!.push(
      row(columns.candidate_evidence, {
        candidate_id: cid,
        evidence_id: 'e1',
        analysis_run_id: run,
        evidence_role: 'Canonical Action',
        raw_row: {},
      }),
    );
  }
  data.documents = [
    row(columns.documents, {
      document_id: doc,
      document_title: 'Fixture',
      country: 'Jamaica',
      country_code: 'JAM',
      source_language: 'English',
      sha256: sha('pdf'),
      pdf_page_count: 1,
      asset_path: 'source_package/documents/v5/old/' + doc + '.pdf',
      raw_row: {},
    }),
  ];
  data.analysis_runs = [row(columns.analysis_runs, { analysis_run_id: run, raw_row: {} })];
  data.evidence = [
    row(columns.evidence, {
      ...common,
      evidence_id: 'e1',
      pdf_page: 1,
      quote_original_language: 'test',
      quote_sha256: sha('test'),
      raw_row: {},
    }),
  ];
  tables.forEach((k, i) => {
    archive[labels[i]!] = data[k]!.map((r) => r[k === 'candidate_baselines' ? 'source_row' : 'raw_row']);
  });
  const counts = Object.fromEntries(tables.map((k) => [k, data[k]!.length]));
  const headers = fields.map((f: Row) => f.workbook_header);
  const country = {
    ...common,
    country_code: 'JAM',
    stream_counts: { [stream]: 5 },
    expected_table_deltas: counts,
    pdf_page_count: 1,
    workbook_path: await put('fixture.xlsx', 'book'),
    workbook_sha256: sha('book'),
    pdf_path: await put('fixture.pdf', 'pdf'),
    pdf_sha256: sha('pdf'),
    normalized_path: await put('data.json', { tables: data }),
    archive_path: await put('archive.json', { headers: { Candidates: headers }, sheets: archive }),
  };
  await put('manifest.json', {
    batch_key: 'old',
    package_format: 'water-compact-append-handoff-v1',
    countries: [country],
    shared_candidate_headers: headers,
    expected_added_final_approved: 0,
    expected_added_review_actions: 5,
    expected_table_deltas: { ...counts, candidate_assessments: 5 },
  });
  await put('SHA256SUMS.json', { algorithm: 'sha256', files });
  return validatePackage(path.join(dir, 'manifest.json'));
};

test('timing rules preserve text and require evidence for negative and uncertain findings', () => {
  validateTiming(dates);
  validateTiming(noDate);
  validateTiming({ ...noDate, target_date_status: 'Date to confirm' });
  for (const r of [
    { ...dates, target_date: ' ' },
    { ...noDate, target_date: '2030' },
    { ...dates, target_date_source: null },
    { ...dates, target_date_status: 'Unassessed' },
    { ...noDate, target_date_source: '   ' },
  ])
    assert.throws(() => validateTiming(r));
  assert.throws(() => validateTiming(dates, false));
});

test('Annex D approval is specific to both the parent domain and category', () => {
  const otherDomain = { ...additions[0], Tier1_Domain: additions[1]!.Tier1_Domain };
  const otherLabel = { ...additions[1], Tier2_Category: 'Unreviewed category' };
  assert.deepEqual(openSourceCategories([...additions, otherDomain, otherLabel]), [otherDomain, otherLabel]);
});

test('upgrade, history, API exports, rollback, immutable reviews and optional full rehearsal', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'v51-rehearsal-'));
  const db = new PGlite();
  t.after(async () => {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const query = async (sql: string, params: unknown[] = []) => {
    // Adapt the pg client's JSON text parameters to PGlite's native JSON codec.
    const values = params.map((p, i) =>
      sql.includes('$' + (i + 1) + '::jsonb') && typeof p === 'string' ? JSON.parse(p) : p,
    );
    const r = await db.query<Row>(sql, values);
    return { rows: r.rows, rowCount: r.rows.length };
  };
  const client = { query } as unknown as PoolClient;
  const migration = async (name: string) =>
    db.exec(await readFile(path.join(repo, 'artifacts/api-server/migrations', name + '.sql'), 'utf8'));
  await db.exec(
    'CREATE TABLE public.reviewers(reviewer_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), display_name text NOT NULL)',
  );
  await migration('003_compact_v5_schema');
  await migration('004_compact_v5_append');
  await query(
    "INSERT INTO compact_v5.datasets(dataset_id,methodology_version,status,source_fingerprint) VALUES ($1,'5','active','test')",
    [dataset],
  );
  await query('UPDATE compact_v5.dataset_state SET active_dataset_id=$1 WHERE singleton', [dataset]);
  const old = await fixture(dir);
  const prior = await applyAppend(client, old, dataset, await inventory(client, dataset), {});
  const person = (
    await query("INSERT INTO public.reviewers(display_name) VALUES ('Billy') RETURNING reviewer_id")
  ).rows[0]!.reviewer_id;
  const second = (
    await query("INSERT INTO public.reviewers(display_name) VALUES ('Other') RETURNING reviewer_id")
  ).rows[0]!.reviewer_id;
  const vote = (cid: string, decision: string, reviewer = person, rev = 1) =>
    query(
      `INSERT INTO compact_v5.review_events
    (dataset_id,candidate_id,assessment_revision,reviewer_id,stage,decision,comment)
    VALUES ($1,$2,$3,$4,'Global',$5,'Keep comment')`,
      [dataset, cid, rev, reviewer, decision],
    );
  const revise = async (cid: string, rev: number, statement: string) => {
    const keys = Object.keys(
      (await query('SELECT * FROM compact_v5.candidate_assessments LIMIT 1')).rows[0]!,
    );
    await query(
      `INSERT INTO compact_v5.candidate_assessments (${keys.join(',')})
      SELECT ${keys.map((k) => (k === 'assessment_revision' ? '$3' : k === 'reform_action_statement_english' ? '$4' : k)).join(',')}
      FROM compact_v5.candidate_assessments WHERE dataset_id=$1 AND candidate_id=$2 AND assessment_revision=1`,
      [dataset, cid, rev, statement],
    );
  };
  await revise(id, 2, 'Adopt the revised policy');
  await vote(id, 'Approve', person, 2);
  await vote('JAM-RA-002', 'Approve');
  await vote('JAM-RA-003', 'Approve');
  await vote('JAM-RA-003', 'Reject', second);
  await vote('JAM-RA-004', 'Approve');
  await query(`INSERT INTO compact_v5.consolidation_links VALUES ($1,'JAM-RA-004',$2,'Retired',$3,now())`, [
    dataset,
    id,
    person,
  ]);
  await query(
    `INSERT INTO compact_v5.finalizations(dataset_id,candidate_id,assessment_revision,final_status,actor_reviewer_id,reason)
    VALUES ($1,$2,2,'Approved Reform',$3,'Keep decision')`,
    [dataset, id, person],
  );
  for (const [stage, decision] of [
    ['Global', 'Approve'],
    ['Regional', 'Confirm'],
  ]) {
    await query(
      `INSERT INTO compact_v5.stage_resolutions(dataset_id,candidate_id,assessment_revision,reviewer_id,stage,decision,rationale)
      VALUES ($1,$2,2,$3,$4,$5,'Keep resolution')`,
      [dataset, id, person, stage, decision],
    );
  }
  // Load real route handlers without a server or an external pg connection.
  process.env.DATABASE_URL = 'postgresql://unused.invalid/unused';
  process.env.SESSION_SECRET = 'disposable test only';
  const { pool } = await import('../../../lib/db/src/index.js');
  pool.query = query as any;
  const { default: router } = await import('../../../artifacts/api-server/src/routes/compact-v5.js');
  const get = async (url: string, params: Row = {}, filters: Row = {}) => {
    const layer = (router as any).stack.find((l: any) => l.route?.path === url && l.route.methods.get);
    let payload: any;
    const send = (value: unknown) => {
      payload = value;
    };
    await layer.route.stack[0].handle(
      { compactDatasetId: dataset, params, query: filters },
      {
        json: send,
        send,
        setHeader() {},
        status(code: number) {
          throw Error('HTTP ' + code);
        },
      },
    );
    return payload;
  };
  const csv = '/export/master.csv';
  const legacy = await get(csv);
  assert(!legacy.includes('Target_Date_Status'));
  const expand = () => migration('006_compact_v51_taxonomy');
  await assert.rejects(expand(), /Apply migration 005/);
  await db.exec('ROLLBACK');
  const beforeMigration = await inventory(client, dataset);
  await migration('005_compact_v51_target_dates');
  await migration('005_compact_v51_target_dates');
  // Only baseline rows acquired three NULL columns. Verify the complete
  // pre-existing rows in all other tables, then the original baseline fields.
  delete beforeMigration.tables['compact_v5.candidate_baselines'];
  assertPreserved(beforeMigration, await inventory(client, dataset));
  await verifyBatch(client, old, dataset, prior.batch_id);
  assert.equal(await get(csv, {}, { schema: 'v5' }), legacy);
  const original = await inventory(client, dataset);
  const draft = await dateTemplate(client, dataset, 'finalized');
  assert.equal(draft.rows.length, 1);
  assert.equal(draft.rows[0]!.reform_action_statement_english, 'Adopt the revised policy');
  assert.equal(draft.rows[0]!.target_date_status, null);
  await assert.rejects(dateTemplate(client, 'another-dataset', 'finalized'), /Inactive/);
  assert.deepEqual((await dateTemplate(client, dataset, 'finalized', 'COM')).rows, []);
  const consensus = await dateTemplate(client, dataset, 'global-consensus', 'JAM');
  assert.deepEqual(
    consensus.rows.map((r) => r.candidate_id),
    ['JAM-RA-002'],
  );
  assert.equal((await get('/candidates', {}, { target_date_status: 'Unassessed' })).total, 5);
  const plan = { ...draft, rows: [{ ...draft.rows[0], ...dates }] };
  assert.equal((await processDates(client, plan)).changed, 1);
  assert.deepEqual(await inventory(client, dataset), original);
  for (const edit of [
    { final_status: 'Pending' },
    { assessment_revision: 1 },
    { document_sha256: 'bad' },
    { reform_action_statement_english: 'outdated' },
    { candidate_id: 'JAM-RA-004' },
    { candidate_id: 'XXX-RA-099' },
  ]) {
    await assert.rejects(processDates(client, { ...plan, rows: [{ ...plan.rows[0], ...edit }] }, operator));
  }
  await assert.rejects(processDates(client, { ...plan, rows: [...plan.rows, ...plan.rows] }, operator));
  await assert.rejects(
    processDates(
      client,
      { ...plan, rows: [...plan.rows, { ...plan.rows[0], candidate_id: 'JAM-RA-003' }] },
      operator,
    ),
  );
  assert.deepEqual(await inventory(client, dataset), original);
  assert.equal((await processDates(client, plan, operator)).changed, 1);
  await assert.rejects(processDates(client, plan, operator), /stale/);
  const refreshed = await dateTemplate(client, dataset, 'finalized');
  assert.equal((await processDates(client, refreshed, operator)).unchanged, 1);
  const detail = await get('/candidates/:candidateId', { candidateId: id });
  assert.equal(detail.current_assessment.target_date, dates.target_date);
  assert.equal(detail.baseline.target_date, null);
  assert.equal(detail.assessment_revision, 2);
  assert.equal(detail.count_in_final_reform_total, 1);
  assert.equal((await get('/stats')).count_in_final_reform_total, 1);
  const page = await get('/candidates', {}, { page: '1', limit: '1' });
  assert.equal(page.candidates.length, 1);
  assert.equal(page.total, (await get('/stats')).total_candidates);
  assert.equal((await get('/candidates', {}, { page: '9999' })).candidates.length, 0);
  assert.equal(detail.review_events[0].comment, 'Keep comment');
  assert.equal(await get(csv, {}, { schema: 'v5' }), legacy);
  for (const output of [await get(csv), await get('/export/final-approved.csv')]) {
    assert(output.includes('"Target_Date_Status","Target_Date","Target_Date_Source"'));
    assert(output.includes(dates.target_date));
  }
  await processDates(client, { ...refreshed, rows: [{ ...refreshed.rows[0], ...noDate }] }, operator);
  assert.equal((await get('/candidates/:candidateId', { candidateId: id })).count_in_final_reform_total, 1);
  const history = await query('SELECT * FROM compact_v5.target_date_history ORDER BY timing_revision');
  assert.equal(history.rows.length, 2);
  assert.equal(history.rows[1]!.previous_date, dates.target_date);
  assert.equal(history.rows[1]!.target_date, null);
  assert.equal(history.rows[1]!.changed_by, operator.operator);
  assert.equal((await get('/candidates/:candidateId', { candidateId: id })).target_date, null);
  await assert.rejects(query('DELETE FROM compact_v5.target_date_history'), /immutable/);
  await processDates(client, { ...consensus, rows: [{ ...consensus.rows[0], ...dates }] }, operator);
  await revise('JAM-RA-002', 2, 'Adopt policy 002');
  assert.equal(
    (await get('/candidates/:candidateId', { candidateId: 'JAM-RA-002' })).target_date,
    dates.target_date,
  );
  await revise('JAM-RA-002', 3, 'Changed text');
  assert.equal(
    (await get('/candidates/:candidateId', { candidateId: 'JAM-RA-002' })).timing_display_status,
    'Unassessed',
  );
  assertPreserved(original, await inventory(client, dataset));
  await verifyBatch(client, old, dataset, prior.batch_id);
  t.diagnostic(
    'Legacy 42-field import, unchanged legacy CSV, approval, consensus, corrected text, history and date checks passed',
  );
  const pkg = process.env.V51_REHEARSAL ? await validatePackage(process.env.V51_REHEARSAL) : null;
  const baseline = pkg ? openSourceCategories(pkg.reference.Taxonomy)
    : additions.map(a => ({ ...a, Tier2_Category: 'Original ' + a.Tier1_Code }));
  const seed = async (r: Row) => query(
    `INSERT INTO compact_v5.taxonomy_categories
      (dataset_id,tier1_code,tier1_domain,tier2_category,methodology_version) VALUES ($1,$2,$3,$4,'5')`,
    [dataset, 'D' + r.Tier1_Domain.split('.')[0].padStart(2, '0'), r.Tier1_Domain, r.Tier2_Category],
  );
  // The second parent is missing. Even the first addition must roll back.
  const secondDomain = additions[1]!.Tier1_Domain;
  for (const r of baseline) if (r.Tier1_Domain !== secondDomain) await seed(r);
  const partial = await inventory(client, dataset);
  await assert.rejects(expand(), /D05/);
  await db.exec('ROLLBACK');
  assert.deepEqual(await inventory(client, dataset), partial);
  for (const r of baseline) if (r.Tier1_Domain === secondDomain) await seed(r);
  if (pkg) {
    for (const r of pkg.reference.Scalable_Solutions) {
      await query(
        `INSERT INTO compact_v5.scalable_solutions
          (dataset_id,code,label,methodology_version) VALUES ($1,$2,'test','5.1')`,
        [dataset, r.Code],
      );
    }
    const affected = pkg.data.candidate_baselines.filter(r => additions.some(a =>
      a.Tier1_Domain === r.primary_tier1_reform_domain && a.Tier2_Category === r.tier2_reform_category));
    if (affected.length) await assert.rejects(preflight(client, pkg, dataset),
      e => e instanceof Error && affected.every(r => e.message.includes(r.candidate_id)));
  }
  const beforeExpansion = await inventory(client, dataset);
  await expand();
  const expanded = await inventory(client, dataset);
  assertPreserved(beforeExpansion, expanded);
  const registry = (await query(`SELECT tier1_code, tier1_domain, tier2_category, methodology_version
    FROM compact_v5.taxonomy_categories ORDER BY tier1_code`)).rows;
  assert.equal(registry.length, baseline.length + 2);
  assert.deepEqual(registry.filter(r => r.methodology_version === '5.1'), additions.map(a => ({
    tier1_code: a.Tier1_Code, tier1_domain: a.Tier1_Domain,
    tier2_category: a.Tier2_Category, methodology_version: '5.1',
  })));
  await expand();
  assert.deepEqual(await inventory(client, dataset), expanded);
  t.diagnostic(`Migration 006 verified, ${baseline.length} to ${registry.length} entries, rollback and retry passed`);
  if (pkg) {
    await rehearse(pkg, client, dir);
    const qa = await get('/qa-checks');
    for (const q of pkg.reference.Taxonomy_Questions) {
      assert(!qa.some((r: Row) => r.check_name === 'Annex D category' && r.candidate_id === q.candidate_id));
      const detail = await get('/candidates/:candidateId', { candidateId: q.candidate_id });
      assert(!detail.qa_checks.some((r: Row) => r.check_name === 'Annex D category'));
    }
    assert.equal(qa.filter((r: Row) => r.check_name === 'Target date').length,
      pkg.manifest.timing_counts['Date to confirm'] ?? 0);
    assertPreserved(original, await inventory(client, dataset));
    await verifyBatch(client, old, dataset, prior.batch_id);
    const sample = pkg.data.candidate_baselines.find((r) => r.target_date_status === 'Yes')!;
    const imported = await get('/candidates/:candidateId', { candidateId: sample.candidate_id });
    assert(imported.evidence.some((e: Row) => e.link_role === 'Canonical Action' && e.rectangles.length));
    assert.equal(imported.target_date, sample.target_date);
    assert.equal(imported.target_date_source, sample.target_date_source);
    assert.equal(imported.current_assessment.target_date_status, 'Yes');
    const open = await get('/candidates', {}, { target_date_status: 'Date to confirm' });
    assert.equal(open.total, pkg.manifest.timing_counts['Date to confirm'] ?? 0);
    assert(open.candidates.every((c: Row) => c.target_date === null && c.target_date_source));
    assert.equal((await dateTemplate(client, dataset, 'finalized')).rows.length, 1);
  }
});

async function rehearse(pkg: AppendPackage, client: PoolClient, dir: string) {
  const questions = pkg.reference.Taxonomy_Questions;
  const firstRow = pkg.data.candidate_baselines.find(r => r.primary_tier1_reform_domain)!;
  const originalLabel = firstRow.tier2_reform_category;
  try {
    firstRow.tier2_reform_category = 'Unreviewed category';
    await assert.rejects(preflight(client, pkg, dataset), /Unregistered taxonomy/);
  } finally {
    firstRow.tier2_reform_category = originalLabel;
  }
  const snapshot = await inventory(client, dataset);
  const plan = await preflight(client, pkg, dataset);
  assert.deepEqual(plan.additions, pkg.manifest.expected_table_deltas);
  assert.deepEqual(snapshot, await inventory(client, dataset));
  await installPdfAssets(pkg, dir);
  await verifyPdfAssets(pkg, dir);
  // Force a failure after the batch, files, documents and runs are inserted.
  const first = pkg.data.candidate_baselines[0]!;
  const saved = first.target_date_status;
  try {
    first.target_date_status = 'bogus';
    await assert.rejects(applyAppend(client, pkg, dataset, snapshot, {}), /v51_baseline_timing/);
  } finally {
    first.target_date_status = saved;
  }
  assert.deepEqual(snapshot, await inventory(client, dataset));
  const result = await applyAppend(client, pkg, dataset, snapshot, { test: true });
  assert.equal(result.result, 'appended');
  const after = await inventory(client, dataset);
  assertPreserved(snapshot, after);
  for (const [table, count] of Object.entries(plan.additions)) {
    const key = 'compact_v5.' + table;
    assert.equal(
      Object.keys(after.tables[key]!).length - Object.keys(snapshot.tables[key]!).length,
      count,
      key,
    );
  }
  const summary = (
    await client.query(
      `SELECT count(*)::int AS total,
    count(*) FILTER (WHERE t.target_date_status='Yes')::int AS dated,
    count(*) FILTER (WHERE t.target_date_status='No')::int AS undated,
    count(*) FILTER (WHERE t.target_date_status='Date to confirm')::int AS open,
    count(*) FILTER (WHERE b.water_financing_relevance IS NULL)::int AS financing_unassessed,
    count(*) FILTER (WHERE b.final_status <> 'Pending' OR b.count_in_final_reform_total<>0)::int AS decided
    FROM compact_v5.candidate_baselines b JOIN compact_v5.current_target_dates t USING(dataset_id,candidate_id)
    WHERE b.dataset_id=$1 AND b.imported_batch_id=$2`,
      [dataset, result.batch_id],
    )
  ).rows[0];
  const counts = pkg.manifest.timing_counts;
  assert.deepEqual(summary, {
    total: pkg.data.candidate_baselines.length,
    dated: counts.Yes ?? 0,
    undated: counts.No ?? 0,
    open: counts['Date to confirm'] ?? 0,
    decided: 0,
    financing_unassessed: pkg.data.candidate_baselines.filter((c) => c.water_financing_relevance === null)
      .length,
  });
  assert.equal((await applyAppend(client, pkg, dataset, snapshot, {})).result, 'already-applied');
  assert.deepEqual(after, await inventory(client, dataset));
  const conflict = { ...pkg, manifest: { ...pkg.manifest, batch_key: 'different-batch' } };
  await assert.rejects(preflight(client, conflict, dataset), /country already exists/);
  await assert.rejects(preflight(client, { ...pkg, fingerprint: '0'.repeat(64) }, dataset), /fingerprint/);
  console.log(
    'Disposable rehearsal',
    summary,
    'taxonomy questions tested',
    questions.length,
    'PDFs checked',
    pkg.data.documents.length,
    'rollback, retry, collision and predecessor checks passed',
  );
}
