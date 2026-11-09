import type { CandidateReviewOpinion } from '@workspace/api-client-react';
import type { ReviewEvent } from '../components/ReviewEventCard';

/** Compare event IDs without losing precision for PostgreSQL bigint IDs. */
function isNewer(next: CandidateReviewOpinion, previous: CandidateReviewOpinion) {
  const timeDifference = Date.parse(next.created_at) - Date.parse(previous.created_at);
  if (timeDifference !== 0) return timeDifference > 0;
  if (/^\d+$/.test(next.event_id) && /^\d+$/.test(previous.event_id)) {
    return BigInt(next.event_id) > BigInt(previous.event_id);
  }
  return next.event_id > previous.event_id;
}

/** Only persisted server events may change personal progress, never form drafts. */
export function mergeCurrentGlobalOpinions(
  existing: CandidateReviewOpinion[] | undefined,
  events: ReviewEvent[],
  candidateId: string,
  revision: number,
): CandidateReviewOpinion[] {
  const byReviewer = new Map<string, CandidateReviewOpinion>();
  const add = (opinion: CandidateReviewOpinion) => {
    if (opinion.assessment_revision !== revision) return;
    const previous = byReviewer.get(opinion.reviewer_id);
    if (!previous || isNewer(opinion, previous)) byReviewer.set(opinion.reviewer_id, opinion);
  };
  for (const opinion of existing ?? []) add(opinion);
  for (const event of events) {
    if (event.candidate_id !== candidateId || event.stage !== 'Global' ||
        !event.reviewer_id || !event.decision || !event.created_at ||
        !Number.isFinite(Date.parse(event.created_at))) continue;
    const eventId = event.event_id ?? event.review_event_id;
    if (eventId === undefined) continue;
    add({
      event_id: String(eventId),
      reviewer_id: event.reviewer_id,
      decision: event.decision,
      assessment_revision: Number(event.assessment_revision),
      created_at: event.created_at,
    });
  }
  return [...byReviewer.values()];
}

export function candidateReviewStatus(
  opinions: CandidateReviewOpinion[] | undefined,
  reviewerId: string,
  revision: number,
) {
  const opinion = (opinions ?? [])
    .filter(item => item.reviewer_id === reviewerId && item.assessment_revision === revision)
    .reduce<CandidateReviewOpinion | undefined>((latest, item) =>
      !latest || isNewer(item, latest) ? item : latest, undefined);
  if (!opinion) return { reviewed: false, label: 'Not reviewed', tone: 'neutral' } as const;
  switch (opinion.decision.trim().toLowerCase()) {
    case 'approve':
    case 'accept': return { reviewed: true, label: 'Accepted', tone: 'accepted' } as const;
    case 'reject': return { reviewed: true, label: 'Rejected', tone: 'rejected' } as const;
    case 'needs discussion': return { reviewed: true, label: 'Needs discussion', tone: 'discussion' } as const;
    default: return { reviewed: true, label: opinion.decision, tone: 'neutral' } as const;
  }
}
