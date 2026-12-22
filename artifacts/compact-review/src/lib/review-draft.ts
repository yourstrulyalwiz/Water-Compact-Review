import type { ReviewEvent } from '../components/ReviewEventCard';

export interface ReviewScope {
  datasetId: string;
  candidateId: string;
  reviewerId: string;
  revision: number;
}

export interface ReviewDraft {
  decision: string;
  comment: string;
  requestId?: string;
}

export const emptyDraft: ReviewDraft = { decision: '', comment: '' };

export function draftKey({ datasetId, candidateId, reviewerId, revision }: ReviewScope) {
  return 'compact-review-draft:' + JSON.stringify([datasetId, candidateId, reviewerId, revision]);
}

// Only this tab needs the draft. If storage is disabled, keep navigation safe
// within the running app and tell the reviewer that reload cannot be recovered.
const memory = new Map<string, ReviewDraft>();
export function readDraft(key: string): ReviewDraft {
  if (memory.has(key)) return memory.get(key)!;
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (typeof value?.comment === 'string' && typeof value.decision === 'string' &&
        (value.requestId === undefined || typeof value.requestId === 'string')) return value;
  } catch { /* Restricted or unavailable session storage. */ }
  return emptyDraft;
}

export function storeDraft(key: string, value: ReviewDraft): boolean {
  try {
    if (value.decision || value.comment) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
    memory.delete(key);
    return true;
  } catch {
    memory.set(key, value);
    return false;
  }
}

export function matchesReceipt(event: ReviewEvent, scope: ReviewScope, draft: ReviewDraft) {
  return !!draft.requestId && event?.event_id === draft.requestId &&
    event.candidate_id === scope.candidateId && event.reviewer_id === scope.reviewerId &&
    event.stage === 'Global' && Number(event.assessment_revision) === scope.revision &&
    event.decision === draft.decision && event.comment === (draft.comment.trim() || null);
}

// A timeout can happen after COMMIT. Only a matching receipt proves success.
// Never retry a write just because its response was lost.
export async function checkReceipt(path: string, scope: ReviewScope, draft: ReviewDraft): Promise<ReviewEvent | undefined> {
  try {
    const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const history = await response.json();
    if (history.dataset_id === scope.datasetId && Array.isArray(history.events)) {
      return history.events.find((event: ReviewEvent) => matchesReceipt(event, scope, draft));
    }
  } catch { /* Leave the original submission available for an explicit retry. */ }
  return undefined;
}
