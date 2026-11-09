import { pool } from "@workspace/db";

// Keep the existing reviewer order; new reviewers are appended.
export const REVIEWERS = ["Christina", "Billy", "Juliana", "Patricia", "Tanvi"] as const;

export const REVIEW_RESULT_HEADERS = [
  ...REVIEWERS.flatMap((name) => [
    `${name.toLowerCase()}_decision`,
    `${name.toLowerCase()}_comment`,
    `${name.toLowerCase()}_reviewed_at`,
  ]),
  "review_count",
  "has_conflict",
  "consensus_decision",
];

export type ExportOpinion = {
  decision: string;
  comment: string | null;
  reviewed_at: string | Date | null;
};
type ReviewIndex = Map<string, Map<string, ExportOpinion>>;

export function reviewResultValues(byReviewer?: ReadonlyMap<string, ExportOpinion>) {
  const latest = REVIEWERS.map((name) => byReviewer?.get(name));
  const decisions = latest.flatMap((review) => review?.decision ? [review.decision] : []);
  const hasConflict = new Set(decisions).size > 1;
  return [
    ...latest.flatMap((review) => [
      review?.decision ?? null,
      review?.comment ?? null,
      review?.reviewed_at ? new Date(review.reviewed_at).toISOString() : null,
    ]),
    decisions.length,
    hasConflict ? "TRUE" : "FALSE",
    decisions.length && !hasConflict ? decisions[0] : null,
  ];
}

/** Latest Global opinion per reviewer/revision; never mix old assessment opinions. */
export async function loadReviewExportIndex(datasetId: string): Promise<ReviewIndex> {
  const result = await pool.query(
    `SELECT DISTINCT ON (e.candidate_id, e.assessment_revision, r.display_name)
            e.candidate_id, e.assessment_revision, r.display_name,
            e.decision, e.comment, e.created_at
     FROM compact_v5.review_events e
     JOIN public.reviewers r ON r.reviewer_id = e.reviewer_id
     WHERE e.dataset_id = $1 AND e.stage = 'Global'
       AND r.display_name = ANY($2::text[])
     ORDER BY e.candidate_id, e.assessment_revision, r.display_name,
              e.created_at DESC, e.review_event_id DESC`,
    [datasetId, [...REVIEWERS]],
  );
  const index: ReviewIndex = new Map();
  for (const row of result.rows) {
    const key = `${row.candidate_id}:${row.assessment_revision}`;
    const opinions = index.get(key) ?? new Map<string, ExportOpinion>();
    opinions.set(String(row.display_name), {
      decision: row.decision === "Approve" ? "Accept" : String(row.decision),
      comment: row.comment ?? null,
      reviewed_at: row.created_at,
    });
    index.set(key, opinions);
  }
  return index;
}
