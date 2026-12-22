import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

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
  // The owner pins ONE file and destination in the deployment configuration.
  // This fingerprint is shown in Preview. It is never a credential supplied
  // by the browser. Session keys and deployment IDs can change on republish.
  const destination = createHash('sha256')
    .update(JSON.stringify([
      'compact-destination-v2',
      url.hostname.toLowerCase(),
      url.port || '5432',
      target.db,
      target.dataset,
      target.id,
      kind === 'compact' ? env.PRIVATE_OBJECT_DIR : null,
      kind,
      scope,
      country,
    ]))
    .digest('hex');
  const approvalValue = `backup-verified-v2-${destination}-${digest}`;
  const configured = env.COMPACT_PRODUCTION_APPROVAL;
  const enabled =
    env.NODE_ENV === 'production' &&
    env.REPLIT_DEPLOYMENT === '1' &&
    !!target.dataset &&
    !!target.id &&
    /^[a-f0-9]{64}$/.test(digest) &&
    configured === approvalValue;

  // Keep the live authorization signed for this exact deployment. A changed
  // signing key or deployment requires a fresh preview, not a new owner pin.
  const approvalId = sign(['compact-import-v2', env.REPL_ID, url.hostname, url.port, approvalValue]);
  const issue = approvalIssue(configured, destination, digest);
  return { approvalId, approvalValue, enabled, issue };
}

// Report what the owner should check without returning their saved setting.
function approvalIssue(value: string | undefined, destination: string, digest: string) {
  if (!value) return 'missing';
  if (/^backup-verified-[a-f0-9]{64}$/.test(value)) return 'legacy';
  const parsed = /^backup-verified-v2-([a-f0-9]{64})-([a-f0-9]{64})$/.exec(value);
  if (!parsed) return 'format';
  if (parsed[1] !== destination) return 'destination';
  if (parsed[2] !== digest) return 'file';
  return null;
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
