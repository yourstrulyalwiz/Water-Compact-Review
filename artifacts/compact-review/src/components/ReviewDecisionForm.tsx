import { useEffect, useRef, useState } from 'react';
import { ReviewEventCard, reviewEventKey, type ReviewEvent } from '@/components/ReviewEventCard';
import type { ReviewerIdentity } from '@/hooks/use-reviewer';
import { checkReceipt, draftKey, emptyDraft, matchesReceipt, readDraft, storeDraft, type ReviewDraft } from '@/lib/review-draft';

const decisions = [
  { label: 'Accept', value: 'Approve' },
  { label: 'Needs discussion', value: 'Needs Discussion' },
  { label: 'Reject', value: 'Reject' },
] as const;

export function ReviewDecisionForm({
  datasetId, candidateId, revision, reviewer, reviews, onSelectReviewer, onRenewSession, onSaved,
}: {
  datasetId: string;
  candidateId: string;
  revision: number;
  reviewer: ReviewerIdentity | null;
  reviews: ReviewEvent[];
  onSelectReviewer: () => void;
  onRenewSession: (identity: ReviewerIdentity) => Promise<ReviewerIdentity>;
  onSaved: (review: ReviewEvent) => void;
}) {
  const scope = { datasetId, candidateId, reviewerId: reviewer?.reviewer_id ?? '', revision };
  const key = draftKey(scope);
  const [draft, setDraft] = useState(() => readDraft(key));
  const [temporary, setTemporary] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [needsReviewerSelection, setNeedsReviewerSelection] = useState(false);
  const inFlight = useRef(false);
  const { decision, comment, requestId } = draft;
  const latest = [...reviews].reverse().find(
    event => event.stage === 'Global' &&
      event.reviewer_id === reviewer?.reviewer_id &&
      Number(event.assessment_revision) === revision,
  );

  function updateDraft(next: ReviewDraft) {
    setTemporary(!storeDraft(key, next));
    setDraft(next);
    setMessage('');
    setError('');
    setNeedsReviewerSelection(false);
  }

  // A save can finish while a different action or tab is open. Don't clear
  // another draft if the user already discarded or replaced the old one.
  const confirmed = !!requestId && reviews.some(event => matchesReceipt(event, scope, draft));
  useEffect(() => {
    if (!confirmed || saving) return;
    if (readDraft(key).requestId === requestId) storeDraft(key, emptyDraft);
    setDraft(readDraft(key));
    setError('');
    setMessage('Review confirmed in history.');
  }, [confirmed, key, requestId, saving]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (inFlight.current || !reviewer || !decision || !Number.isInteger(revision) || revision < 1) return;
    const submission = { decision, comment, requestId: requestId ?? crypto.randomUUID() };
    const path = '/api/candidates/' + encodeURIComponent(candidateId) + '/reviews';
    inFlight.current = true;
    setSaving(true);
    updateDraft(submission);

    const finish = (receipt: ReviewEvent, notice: string) => {
      if (readDraft(key).requestId === submission.requestId) updateDraft(emptyDraft);
      onSaved(receipt);
      setMessage(notice);
    };
    try {
      const body = JSON.stringify({
        stage: 'Global', decision, comment: comment.trim() || null,
        expected_assessment_revision: revision, expected_dataset_id: datasetId,
        request_id: submission.requestId,
      });
      const sendReview = (token: string) => fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(20000),
        body,
      });
      let response = await sendReview(reviewer.token);
      if (response.status === 401) {
        setNeedsReviewerSelection(true);
        const renewed = await onRenewSession(reviewer);
        response = await sendReview(renewed.token);
        setNeedsReviewerSelection(response.status === 401);
      }
      if ([400, 401, 404, 409].includes(response.status)) {
        const problem = await response.json().catch(() => ({}));
        const stale = response.status === 409 && problem.current_assessment_revision != null;
        setError(stale ? 'This assessment changed. Copy your comment and reload to review the new revision.'
          : response.status === 401 ? 'Select your reviewer name again to retry.'
          : problem.error || 'Review rejected. Check the action before retrying.');
        return;
      }
      if (!response.ok) throw new Error('Save unconfirmed');
      const receipt = await response.json() as ReviewEvent;
      if (!matchesReceipt(receipt, scope, submission)) throw new Error('Unexpected receipt');
      finish(receipt, 'Review saved to history. This is not a final approval.');
    } catch {
      setMessage('Checking review history…');
      const receipt = await checkReceipt(path, scope, submission);
      if (receipt) finish(receipt, 'Review confirmed in history after reconnecting.');
      else {
        setMessage('');
        setError('Save not confirmed. Your draft is here. Retry safely when connected.');
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return <section className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-3">
    <div>
      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">Your review decision</h3>
      <p className="text-[11px] text-slate-600 mt-1">Recorded as an individual review opinion. It does not change the official stage decision or final status. Reviewer names are not verified identities.</p>
    </div>
    {!reviewer ? <button type="button" onClick={onSelectReviewer} className="rounded bg-slate-800 text-white px-3 py-2 text-xs font-medium">Select reviewer name to review</button> :
      <form onSubmit={submit} className="space-y-3">
        <p className="text-xs">Reviewing as <strong>{reviewer.display_name}</strong>{latest ? ` · Latest: ${decisions.find(d => d.value === latest.decision)?.label ?? latest.decision}` : ' · No decision on this revision yet'}</p>
        <fieldset disabled={saving || !!requestId} className="space-y-2">
          <legend className="text-[11px] font-semibold text-slate-700 mb-1">Choose a decision</legend>
          <div className="flex flex-wrap gap-2">
            {decisions.map(option => <label key={option.value} className={`cursor-pointer rounded border px-3 py-1.5 text-xs ${decision === option.value ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-700 border-slate-300'}`}>
              <input type="radio" name="review-decision" value={option.value} checked={decision === option.value} onChange={() => updateDraft({ comment, decision: option.value })} className="sr-only" />
              {option.label}
            </label>)}
          </div>
          <label htmlFor="review-comment" className="block text-[11px] font-semibold text-slate-700">Comment (optional)</label>
          <textarea id="review-comment" value={comment} onChange={event => updateDraft({ decision, comment: event.target.value })} rows={3} maxLength={3000} placeholder="Add context for other reviewers…" className="w-full resize-y rounded border border-slate-300 bg-white p-2 text-xs" />
        </fieldset>
        {requestId && !saving && !error && <p role="status" className="text-xs text-amber-800">A previous save is unconfirmed. Retry to confirm the same decision.</p>}
        {temporary && <p role="alert" className="text-xs text-amber-800">Browser storage is unavailable. Copy your comment before reloading.</p>}
        <div className="flex items-center gap-3">
          <button type="submit" disabled={saving || !decision || !Number.isInteger(revision) || revision < 1} className="rounded bg-slate-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : requestId ? 'Retry save' : 'Save review decision'}</button>
          {!saving && (decision || comment) && <button type="button" className="text-xs underline" onClick={() => {
            if (window.confirm(requestId ? 'Discard this draft? A previously submitted review may still be saved.' : 'Discard your unsaved review?')) updateDraft(emptyDraft);
          }}>Discard draft</button>}
        </div>
      </form>}
    {message && <p role="status" className="text-xs text-emerald-800">{message}</p>}
    {error && <div role="alert" className="space-y-2 text-xs text-red-700">
      <p>{error}</p>
      {needsReviewerSelection && <button type="button" onClick={onSelectReviewer} className="underline font-semibold">Select reviewer again</button>}
    </div>}
    <div className="border-t border-slate-200 pt-3">
      <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Reviewer decisions · {reviews.length}</h4>
      {reviews.length
        ? reviews.map((review, index) => <ReviewEventCard key={reviewEventKey(review, index)} review={review} />)
        : <p className="text-xs text-slate-500">No review history yet.</p>}
    </div>
  </section>;
}