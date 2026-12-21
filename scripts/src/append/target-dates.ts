import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { canonical, timingKeys, type Row } from './columns.js';
import { requireThat } from './package.js';
import { validateTiming } from './v51.js';

export const FORMAT = 'water-compact-target-dates-v1';
export type Scope = 'finalized' | 'global-consensus';
const identity = [
  'candidate_id',
  'assessment_revision',
  'timing_revision',
  'document_id',
  'document_sha256',
  'source_reference',
  'reform_action_statement_english',
] as const;
const keys = [...identity, ...timingKeys];
const exact = (row: Row, names: readonly string[]) =>
  row && typeof row === 'object' && canonical(Object.keys(row).sort()) === canonical([...names].sort());
const nonBlank = (s: unknown) => typeof s === 'string' && s.trim().length > 0;

// Global opinions are not finalizations. Only offer current, unopposed
// "Approve" opinions under the separate, explicitly requested consensus scope.
// A reviewer who changed their mind contributes only their newest opinion.
export async function dateTemplate(
  client: PoolClient,
  dataset: string,
  scope: Scope,
  country: string | null = null,
) {
  requireThat(scope === 'finalized' || scope === 'global-consensus', 'Unknown timing scope');
  requireThat(
    nonBlank(dataset) && (country === null || /^[A-Z]{3}$/.test(country)),
    'Invalid dataset or country',
  );
  const state = await client.query('SELECT active_dataset_id FROM compact_v5.dataset_state WHERE singleton');
  requireThat(state.rows[0]?.active_dataset_id === dataset, 'Inactive target dataset');
  const result = await client.query(
    `
    SELECT b.candidate_id, a.assessment_revision, t.timing_revision, b.document_id,
      d.sha256 AS document_sha256, b.source_reference, a.reform_action_statement_english,
      t.target_date_status, t.target_date, t.target_date_source
    FROM compact_v5.current_target_dates t
    JOIN compact_v5.candidate_baselines b USING (dataset_id, candidate_id)
    JOIN compact_v5.candidate_assessments a USING (dataset_id, candidate_id, assessment_revision)
    JOIN compact_v5.documents d ON d.dataset_id=b.dataset_id AND d.document_id=b.document_id
    LEFT JOIN LATERAL (
      SELECT f.final_status FROM compact_v5.finalizations f
      WHERE f.dataset_id=t.dataset_id AND f.candidate_id=t.candidate_id AND f.assessment_revision=t.assessment_revision
      ORDER BY f.created_at DESC, f.finalization_id DESC LIMIT 1
    ) final ON true
    LEFT JOIN LATERAL (
      SELECT bool_and(v.decision='Approve') FILTER (WHERE v.stage='Global') AS accepted,
        bool_or(v.decision IN ('Disagree','Needs Discussion')) FILTER (WHERE v.stage='Regional') AS disputed
      FROM (
        SELECT DISTINCT ON (e.stage,e.reviewer_id) e.stage,e.decision
        FROM compact_v5.review_events e
        WHERE e.dataset_id=t.dataset_id AND e.candidate_id=t.candidate_id AND e.assessment_revision=t.assessment_revision
        ORDER BY e.stage,e.reviewer_id,e.created_at DESC,e.review_event_id DESC
      ) v
    ) votes ON true
    LEFT JOIN LATERAL (
      SELECT bool_or((stage='Global' AND decision<>'Approve') OR
        (stage='Regional' AND decision IN ('Disagree','Needs Discussion'))) AS blocked
      FROM (
        SELECT DISTINCT ON (s.stage) s.stage,s.decision FROM compact_v5.stage_resolutions s
        WHERE s.dataset_id=t.dataset_id AND s.candidate_id=t.candidate_id AND s.assessment_revision=t.assessment_revision
        ORDER BY s.stage,s.created_at DESC,s.stage_resolution_id DESC
      ) resolutions
    ) stages ON true
    WHERE t.dataset_id=$1 AND ($3::text IS NULL OR b.country_code=$3)
      AND a.candidate_stream <> 'High-confidence Non-reform'
      AND a.cluster_role IN ('Standalone','Primary','Secondary')
      AND btrim(a.reform_action_statement_english)<>''
      AND NOT EXISTS (SELECT 1 FROM compact_v5.consolidation_links c
        WHERE c.dataset_id=t.dataset_id AND c.retired_candidate_id=t.candidate_id)
      AND (($2='finalized' AND final.final_status='Approved Reform') OR
           ($2='global-consensus' AND coalesce(final.final_status,'Pending')='Pending'
             AND votes.accepted AND votes.disputed IS NOT TRUE AND stages.blocked IS NOT TRUE))
    ORDER BY b.candidate_id`,
    [dataset, scope, country],
  );
  return { format: FORMAT, dataset_id: dataset, scope, country, rows: result.rows as Row[] };
}

export type DatePlan = Awaited<ReturnType<typeof dateTemplate>>;

export function checkDatePlan(plan: DatePlan) {
  requireThat(
    exact(plan, ['format', 'dataset_id', 'scope', 'country', 'rows']) &&
      plan.format === FORMAT &&
      Array.isArray(plan.rows) &&
      plan.rows.length > 0,
    'Expected a nonempty timing template',
  );
  const seen = new Set<string>();
  for (const row of plan.rows) {
    requireThat(
      exact(row, keys),
      'Only timing fields and the unchanged template identity fields are allowed',
    );
    requireThat(
      /^[A-Z]{3}-RA-\d{3,}[A-Z]*$/.test(row.candidate_id) && !seen.has(row.candidate_id),
      'Duplicate or invalid candidate ID',
    );
    seen.add(row.candidate_id);
    validateTiming(row);
  }
}

// Called only by a trusted operator. A proposal must reproduce the current
// identity/wording and revision. Never accepts action or workflow changes.
export async function processDates(
  client: PoolClient,
  plan: DatePlan,
  write?: { operator: string; reason: string },
) {
  checkDatePlan(plan);
  if (write) requireThat(nonBlank(write.operator) && nonBlank(write.reason), 'Operator and reason required');
  await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    if (write) {
      // Use the same candidate locks and order as reviewer edits. The FK row
      // lock on the assessment also serializes new review and finalization rows.
      await client.query('SELECT active_dataset_id FROM compact_v5.dataset_state WHERE singleton FOR SHARE');
      const args = [plan.dataset_id, plan.rows.map((r) => r.candidate_id)];
      await client.query(
        `SELECT candidate_id FROM compact_v5.candidate_baselines
        WHERE dataset_id=$1 AND candidate_id=ANY($2::text[]) ORDER BY candidate_id FOR UPDATE`,
        args,
      );
      await client.query(
        `SELECT candidate_id FROM compact_v5.candidate_assessments
        WHERE dataset_id=$1 AND candidate_id=ANY($2::text[])
        ORDER BY candidate_id, assessment_revision FOR UPDATE`,
        args,
      );
    }
    const template = await dateTemplate(client, plan.dataset_id, plan.scope, plan.country);
    const current = new Map(template.rows.map((r) => [r.candidate_id, r]));
    const changes: { before: Row; after: Row }[] = [];
    for (const after of plan.rows) {
      const before = current.get(after.candidate_id);
      requireThat(before, `${after.candidate_id}: missing, retired or outside the selected acceptance scope`);
      requireThat(
        identity.every((key) => before[key] === after[key]),
        `${after.candidate_id}: stale revision or changed source/wording`,
      );
      if (timingKeys.some((key) => before[key] !== after[key])) changes.push({ before, after });
    }
    const batch = write && changes.length ? randomUUID() : null;
    if (write)
      for (const { before, after } of changes) {
        await client.query(
          `INSERT INTO compact_v5.target_date_history
        (dataset_id, candidate_id, assessment_revision, timing_revision, batch_id,
         previous_status, previous_date, previous_source, target_date_status, target_date,
         target_date_source, changed_by, reason)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            plan.dataset_id,
            before.candidate_id,
            before.assessment_revision,
            before.timing_revision + 1,
            batch,
            ...timingKeys.map((k) => before[k]),
            ...timingKeys.map((k) => after[k]),
            write.operator,
            write.reason,
          ],
        );
      }
    await client.query('COMMIT');
    return {
      mode: write ? 'apply' : 'preview',
      batch_id: batch,
      changed: changes.length,
      unchanged: plan.rows.length - changes.length,
      changes: changes.map(({ before, after }) => ({
        candidate_id: before.candidate_id,
        previous: before.target_date_status,
        next: after.target_date_status,
        changed_fields: timingKeys.filter((k) => before[k] !== after[k]),
      })),
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
