import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftKey, emptyDraft, matchesReceipt, readDraft, storeDraft } from './review-draft';

const scope = { datasetId: 'pilot', reviewerId: 'one', candidateId: 'A', revision: 1 };
const draft = { decision: 'Approve', comment: '  line 1\nline 2  ', requestId: 'one-attempt' };

test('draft and retry ID are isolated by dataset, action, reviewer and revision', () => {
  const key = draftKey(scope);
  storeDraft(key, draft);
  assert.deepEqual(readDraft(key), draft);
  for (const patch of [{ datasetId: 'other' }, { reviewerId: 'two' }, { candidateId: 'B' }, { revision: 2 }]) {
    assert.deepEqual(readDraft(draftKey({ ...scope, ...patch })), emptyDraft);
  }
  storeDraft(key, emptyDraft);
  assert.deepEqual(readDraft(key), emptyDraft);
});

test('only a matching saved review confirms a draft', () => {
  const receipt = {
    event_id: draft.requestId, decision: 'Approve', comment: draft.comment.trim(), stage: 'Global',
    assessment_revision: 1, reviewer_id: 'one', candidate_id: 'A',
  };
  assert.ok(matchesReceipt(receipt, scope, draft));
  for (const diff of [{ event_id: 'other' }, { reviewer_id: 'two' }, { stage: 'Regional' },
    { comment: 'different' }, { decision: 'Reject' }, { assessment_revision: 2 }, { candidate_id: 'B' }]) {
    assert.equal(matchesReceipt({ ...receipt, ...diff }, scope, draft), false);
  }
});
