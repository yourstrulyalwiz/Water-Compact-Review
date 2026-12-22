import { createHmac, timingSafeEqual } from 'node:crypto';

const env = process.env;

export async function productionTarget(header: string) {
  if (!header.startsWith('Bearer ')) return null;
  const { verifyReviewerToken } = await import('./reviewer-token.js');
  const id = verifyReviewerToken(header.slice(7));
  if (!id) return null;
  const { pool } = await import('@workspace/db');
  const result = await pool.query(
    'SELECT current_database() AS db, s.active_dataset_id AS dataset FROM public.reviewers r ' +
      "LEFT JOIN compact_v5.dataset_state s ON s.singleton WHERE r.reviewer_id=$1 AND r.display_name='Billy'",
    [id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { db: String(row.db), dataset: (row.dataset as string | null) ?? null, id };
}
export type ProductionTarget = NonNullable<Awaited<ReturnType<typeof productionTarget>>>;

// Name selection is attribution. The deployment owner independently authorizes
// one exact file for one target after checking the preview and the backup.
function sign(parts: unknown[]) {
  return createHmac('sha256', env.SESSION_SECRET!).update(JSON.stringify(parts)).digest('hex');
}

export function liveApproval(
  target: ProductionTarget,
  kind: string,
  scope: string,
  country: string,
  digest: string,
) {
  const url = new URL(env.DATABASE_URL!);
  const approvalId = sign([
    'compact-import-v1',
    env.REPL_ID,
    url.hostname,
    url.port,
    target.db,
    target.dataset,
    kind,
    scope,
    country,
    digest,
  ]);
  // Short fingerprints only, so logs can show which input changed the approval
  // value between publishes without recording the inputs or the value itself.
  const short = (part: unknown) => sign(['compact-diagnostic-v1', part]).slice(0, 8);
  const inputs = {
    repl: short(env.REPL_ID),
    databaseHost: short(url.hostname),
    databasePort: short(url.port),
    database: short(target.db),
    dataset: short(target.dataset),
    signingSecret: short('signing-secret'),
    file: digest.slice(0, 8),
    kind,
    scope,
    country,
    approval: approvalId.slice(0, 8),
  };
  const enabled =
    env.NODE_ENV === 'production' &&
    env.REPLIT_DEPLOYMENT === '1' &&
    !!target.dataset &&
    env.COMPACT_PRODUCTION_APPROVAL === 'backup-verified-' + approvalId;
  return { approvalId, enabled, inputs };
}

// A second request can be served by a different autoscale instance. The
// existing database locks, batch checks and revision guards prevent replay.
export function liveTicket(approvalId: string, session: string, expires = Date.now() + 15 * 60_000) {
  return expires + '.' + sign(['compact-preview-v1', approvalId, session, expires]);
}
export function matchesLiveTicket(ticket: string, approvalId: string, session: string) {
  if (!/^\d{13}\.[0-9a-f]{64}$/.test(ticket)) return false;
  const expires = Number(ticket.slice(0, 13));
  return (
    expires > Date.now() &&
    timingSafeEqual(Buffer.from(ticket), Buffer.from(liveTicket(approvalId, session, expires)))
  );
}
