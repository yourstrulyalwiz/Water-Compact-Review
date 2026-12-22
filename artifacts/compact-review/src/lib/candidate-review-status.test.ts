import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CandidateReviewOpinion } from '@workspace/api-client-react';
import { CandidateReviewStatus } from '../components/CandidateReviewStatus';
import { candidateReviewStatus, mergeCurrentGlobalOpinions } from './candidate-review-status';
import { loadAllCandidates } from './load-all-candidates';

const opinion = (changes: Partial<CandidateReviewOpinion> = {}): CandidateReviewOpinion => ({
  event_id: '90071992547409930', reviewer_id: 'reviewer-a', decision: 'Approve',
  assessment_revision: 1, created_at: '2026-11-09T12:00:00.000Z', ...changes,
});
const event = (changes = {}) => ({
  ...opinion(), candidate_id: 'TEST-001', stage: 'Global', ...changes,
});

test('status matches only the selected reviewer and current revision', () => {
  const opinions = [opinion(), opinion({ reviewer_id: 'reviewer-b', decision: 'Reject' })];
  assert.equal(candidateReviewStatus(opinions, 'reviewer-a', 1).label, 'Accepted');
  assert.equal(candidateReviewStatus(opinions, 'reviewer-b', 1).label, 'Rejected');
  assert.equal(candidateReviewStatus(opinions, 'reviewer-c', 1).reviewed, false);
  assert.equal(candidateReviewStatus(opinions, 'reviewer-a', 2).reviewed, false);
  assert.equal(candidateReviewStatus(undefined, 'reviewer-a', 1).label, 'Not reviewed');
});

test('accepted, rejected and discussion have distinct colors; other opinions stay truthful', () => {
  for (const [decision, label, tone] of [
    ['Approve', 'Accepted', 'accepted'], ['Accept', 'Accepted', 'accepted'],
    ['Reject', 'Rejected', 'rejected'], ['Needs Discussion', 'Needs discussion', 'discussion'],
    ['Revise', 'Revise', 'neutral'], ['Consolidate', 'Consolidate', 'neutral'],
  ]) {
    assert.deepEqual(candidateReviewStatus([opinion({ decision })], 'reviewer-a', 1),
      { reviewed: true, label, tone });
  }
});

test('newest timestamp wins, with bigint event IDs breaking ties deterministically', () => {
  const older = opinion({ event_id: '90071992547409931', decision: 'Reject' });
  const latest = opinion({ event_id: '90071992547409932' });
  assert.equal(candidateReviewStatus([latest, older], 'reviewer-a', 1).label, 'Accepted');
  assert.equal(candidateReviewStatus([older, latest], 'reviewer-a', 1).label, 'Accepted');
  const laterTime = opinion({ event_id: '1', decision: 'Needs Discussion', created_at: '2026-11-09T12:00:01Z' });
  assert.equal(candidateReviewStatus([latest, laterTime], 'reviewer-a', 1).label, 'Needs discussion');
});

test('save patch is scoped to persisted candidate, reviewer, Global stage and revision', () => {
  let opinions = mergeCurrentGlobalOpinions(undefined, [event()], 'TEST-001', 1);
  opinions = mergeCurrentGlobalOpinions(opinions, [
    event({ candidate_id: 'OTHER', decision: 'Reject' }),
    event({ stage: 'Regional', decision: 'Disagree' }),
    event({ assessment_revision: 2, decision: 'Reject' }),
    event({ reviewer_id: 'reviewer-b', decision: 'Reject' }),
  ], 'TEST-001', 1);
  assert.equal(candidateReviewStatus(opinions, 'reviewer-a', 1).label, 'Accepted');
  assert.equal(candidateReviewStatus(opinions, 'reviewer-b', 1).label, 'Rejected');
  assert.equal(opinions.length, 2);
  assert.deepEqual(mergeCurrentGlobalOpinions(opinions, [], 'TEST-001', 2), []);
});

test('a late history response cannot overwrite a newer successful save or create duplicates', () => {
  const saved = event({ event_id: '90071992547409932', decision: 'Needs Discussion' });
  const older = event({ decision: 'Reject' });
  const current = mergeCurrentGlobalOpinions(undefined, [saved], 'TEST-001', 1);
  const merged = mergeCurrentGlobalOpinions(current, [older, saved, older], 'TEST-001', 1);
  assert.equal(merged.length, 1);
  assert.equal(candidateReviewStatus(merged, 'reviewer-a', 1).label, 'Needs discussion');
  // An unsaved draft is not a server event and must never create a completed marker.
  assert.equal(mergeCurrentGlobalOpinions(undefined, [
    { candidate_id: 'TEST-001', stage: 'Global', reviewer_id: 'reviewer-a', decision: 'Approve', assessment_revision: 1 },
  ], 'TEST-001', 1).length, 0);
});

test('review summaries survive complete multi-page loading and reloads', async () => {
  const rows = Array.from({ length: 817 }, (_, i) => ({
    candidate_id: `TEST-${i}`, assessment_revision: 1, latest_global_opinions: i === 816 ? [opinion()] : [],
  }));
  const calls: string[] = [];
  const read = async (url: string) => {
    calls.push(url);
    const page = Number(new URL(url, 'http://test').searchParams.get('page'));
    return { candidates: rows.slice((page - 1) * 500, page * 500), total: 817, page, limit: 500, dataset_id: 'test' };
  };
  for (let reload = 0; reload < 2; reload++) {
    const result = await loadAllCandidates(read);
    assert.equal(result.candidates.length, 817);
    assert.equal(candidateReviewStatus(result.candidates[816].latest_global_opinions, 'reviewer-a', 1).label, 'Accepted');
    assert.equal(candidateReviewStatus(result.candidates[0].latest_global_opinions, 'reviewer-a', 1).reviewed, false);
  }
  assert.equal(calls.length, 4);
});

test('marker renders accessible labels and shows completion only for a saved opinion', () => {
  const reviewer = { reviewer_id: 'reviewer-a', display_name: 'Selected reviewer' };
  const render = (opinions: CandidateReviewOpinion[], selected = true) =>
    renderToStaticMarkup(createElement(CandidateReviewStatus, { opinions, reviewer: selected ? reviewer : null, revision: 1 }));
  assert.equal(render([opinion()], false), '');
  assert.match(render([]), /Not reviewed/);
  assert.match(render([]), /lucide-circle /);
  for (const decision of ['Approve', 'Reject', 'Needs Discussion']) {
    const html = render([opinion({ decision })]);
    assert.match(html, /aria-label="Selected reviewer:/);
    assert.match(html, /personal review of current assessment, not official final status/);
    assert.match(html, /lucide-circle-check/);
    assert.match(html, /max-w-full/);
  }
});

test('four pages are assembled in order and inconsistent responses never replace the queue', async () => {
  const rows = Array.from({ length: 1886 }, (_, n) => ({ candidate_id: 'action-' + n }));
  const load = (fault = '') => loadAllCandidates(async url => {
    const page = Number(new URL(url, 'http://fixture').searchParams.get('page'));
    // The last page completes before the second and third.
    if (page === 2 || page === 3) await new Promise(resolve => setTimeout(resolve, 5));
    const candidates = rows.slice((page - 1) * 500, page * 500);
    const response = { candidates, page, total: rows.length, limit: 500, dataset_id: 'review' };
    if (page === 3) {
      if (fault === 'mix') response.dataset_id = 'different';
      if (fault === 'short') candidates.pop();
      if (fault === 'duplicate') candidates[0] = rows[0]!;
      if (fault === 'network') throw new Error('network');
    }
    return response;
  });
  assert.deepEqual((await load()).candidates, rows);
  for (const fault of ['mix', 'short', 'duplicate', 'network']) await assert.rejects(load(fault));
});
