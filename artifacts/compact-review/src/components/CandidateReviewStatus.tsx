import React from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import type { CandidateReviewOpinion } from '@workspace/api-client-react';
import { candidateReviewStatus } from '../lib/candidate-review-status';

const tones = {
  accepted: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  rejected: 'border-red-200 bg-red-50 text-red-800',
  discussion: 'border-yellow-300 bg-yellow-50 text-yellow-900',
  neutral: 'border-slate-200 bg-slate-50 text-slate-500',
};

export function CandidateReviewStatus({ opinions, reviewer, revision }: {
  opinions?: CandidateReviewOpinion[];
  reviewer: { reviewer_id: string; display_name: string } | null;
  revision: number;
}) {
  if (!reviewer) return null;
  const status = candidateReviewStatus(opinions, reviewer.reviewer_id, revision);
  const Icon = status.reviewed ? CheckCircle2 : Circle;
  const description = `${reviewer.display_name}: ${status.label} — personal review of current assessment, not official final status`;
  return <span
    data-testid="candidate-review-status"
    aria-label={description}
    title={description}
    className={`ml-auto inline-flex max-w-full items-center justify-end gap-1 rounded border px-1.5 py-0.5 text-[10px] leading-tight ${tones[status.tone]}`}
  >
    <Icon aria-hidden="true" className="h-3 w-3 shrink-0" />
    <span>{status.label}</span>
  </span>;
}
