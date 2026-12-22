import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { useLocation, useSearch } from 'wouter';
import { AlertTriangle, ChevronLeft, ChevronRight, Download, FileSignature, FileText, Filter, Search, User } from 'lucide-react';
import { PdfViewer, type VerifiedPdf } from '@/components/PdfViewer';
import { ReviewerModal } from '@/components/ReviewerModal';
import { ReviewDecisionForm } from '@/components/ReviewDecisionForm';
import { CandidateReviewStatus } from '@/components/CandidateReviewStatus';
import { ReviewEventCard, reviewEventKey, type ReviewEvent } from '@/components/ReviewEventCard';
import { useReviewer } from '@/hooks/use-reviewer';
import { loadAllCandidates } from '@/lib/load-all-candidates';
import { mergeCurrentGlobalOpinions } from '@/lib/candidate-review-status';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

const ImportManager = lazy(() => import('@/components/ImportManager'));
const STREAMS = ['High-confidence Reform Action', 'Needs Human Review', 'High-confidence Non-reform'];
const GLOBAL_DECISIONS = ['Approve', 'Revise', 'Reject', 'Consolidate', 'Needs Discussion'];
const REGIONAL_DECISIONS = ['Confirm', 'Confirm with Revision', 'Disagree', 'Needs Discussion', 'Pending'];
const FINAL_STATUSES = ['Approved Reform', 'Rejected Non-reform', 'Consolidated', 'Pending'];
const COUNTRIES = [
  { code: 'KHM', name: 'Cambodia' },
  { code: 'SLE', name: 'Sierra Leone' },
  { code: 'JAM', name: 'Jamaica' },
  { code: 'COD', name: 'Democratic Republic of the Congo' },
  { code: 'AGO', name: 'Angola' },
  { code: 'BOL', name: 'Bolivia' },
  { code: 'BDI', name: 'Burundi' },
  { code: 'CIV', name: 'Côte d’Ivoire' },
  { code: 'GIN', name: 'Guinea' },
  { code: 'MOZ', name: 'Mozambique' },
  { code: 'SEN', name: 'Senegal' },
  { code: 'TGO', name: 'Togo' },
  { code: 'UZB', name: 'Uzbekistan' },
  { code: 'ZMB', name: 'Zambia' },
];
const CRITERIA = [
  ['C1', 'Explicit commitment'],
  ['C2', 'Discrete actionable mechanism'],
  ['C3', 'System change'],
  ['C4', 'Not merely implementation'],
  ['C5', 'Distinct reform action'],
  ['C6', 'Trackable and monitorable'],
];

type AnyRecord = Record<string, any>;
const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
const val = (obj: AnyRecord | null | undefined, ...keys: string[]) => {
  for (const key of keys) if (obj?.[key] !== undefined && obj?.[key] !== null && obj[key] !== '') return obj[key];
  return '';
};
const text = (v: unknown) => v === null || v === undefined || v === '' ? 'Not provided' : String(v);
const getCandidateId = (c: AnyRecord) => val(c, 'candidate_id', 'Candidate_ID', 'id');
const getStream = (c: AnyRecord) => val(c, 'effective_stream', 'stream', 'Candidate_Stream_Label') || val(c?.current_assessment, 'effective_stream') || val(c, 'candidate_stream', 'Candidate_Stream');
const getBaselineStream = (c: AnyRecord) => val(c?.baseline, 'candidate_stream', 'Candidate_Stream') || val(c, 'baseline_stream', 'Baseline_Stream', 'candidate_stream', 'Candidate_Stream');
const getCountry = (c: AnyRecord) => val(c, 'country_name', 'country', 'Country');
const countryCode = (c: AnyRecord) => val(c, 'country_code', 'Country_Code') || COUNTRIES.find(x => x.name === getCountry(c) || x.code === getCountry(c))?.code || getCandidateId(c).slice(0, 3);
const countryFullName = (c: AnyRecord) => getCountry(c) && !COUNTRIES.some(x => x.code === getCountry(c)) ? getCountry(c) : COUNTRIES.find(x => x.code === countryCode(c))?.name || getCountry(c);
const titleOf = (c: AnyRecord) => val(c, 'reform_action_statement_english', 'standardized_candidate_reform_action', 'Reform_Action_Statement_English', 'candidate_action_english');
const sourceExcerpt = (c: AnyRecord) => val(c, 'evidence_passage_english_translation', 'Evidence_Passage_English_Translation', 'evidence_passage_original_language', 'Evidence_Passage_Original_Language', 'source_excerpt', 'compact_form', 'Compact_Form');
const evidenceOf = (d: AnyRecord | null) => val(d, 'evidence', 'linked_evidence', 'candidate_evidence', 'anchors') as AnyRecord[] || [];
const evidenceOriginal = (e: AnyRecord) => val(e, 'original_quote', 'verbatim_source_text', 'quote_original', 'quote_original_language', 'evidence_passage_original_language', 'Quote_Original_Language', 'Evidence_Passage_Original_Language', 'Original_Quote');
const evidenceEnglish = (e: AnyRecord) => val(e, 'english_translation', 'translation_english', 'quote_english_translation', 'evidence_passage_english_translation', 'Quote_English_Translation', 'Evidence_Passage_English_Translation', 'English_Translation');
const evidenceRotation = (e: AnyRecord) => {
  const rects = val(e, 'rectangles', 'evidence_rectangles') as AnyRecord[] || [];
  return Number(val(e, 'page_rotation', 'Page_Rotation') || val(rects[0], 'page_rotation', 'Page_Rotation') || 0);
};
const streamClass = (s: string) => s === STREAMS[0] ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : s === STREAMS[1] ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-slate-100 text-slate-700 border-slate-200';
const getCriterion = (c: AnyRecord, n: number) => {
  const criterionNames = ['explicit_commitment', 'discrete_actionable_mechanism', 'system_change', 'not_merely_implementation', 'distinct_reform_action', 'trackable_monitorable'];
  const possible = [`c${n}`, `c${n}_${criterionNames[n - 1]}`, `criterion_${n}`, `criterion_c${n}`, `C${n}`, `C${n}_Pass`, `criterion_${n}_pass`];
  const v = val(c, ...possible);
  return v === '' ? null : (v === 1 || v === '1' || v === true);
};
const arrayText = (v: unknown) => Array.isArray(v) ? v.join(', ') : text(v);
const tagValues = (v: unknown): string[] => Array.isArray(v) ? v.map(String) : String(v || '').split(';').map(s => s.trim()).filter(Boolean);
const flattenCandidate = (c: AnyRecord) => {
  const merged = { ...(c?.baseline || {}), ...c, ...(c?.assessment || {}), ...(c?.effective || {}), ...(c?.current_assessment || {}) };
  for (const key of ['candidate_id', 'country', 'country_code', 'final_status', 'global_review_decision', 'regional_confirmation_decision', 'review_resolution', 'count_in_final_reform_total', 'six_criteria_pass', 'has_unresolved_disagreement', 'assessment_revision']) {
    if (c?.[key] !== undefined) merged[key] = c[key];
  }
  return merged;
};
const criteriaPass = (c: AnyRecord) => {
  const stored = val(c, 'six_criteria_pass', 'Six_Criteria_Pass');
  if (stored !== '') return stored === 1 || stored === '1' || stored === true;
  return CRITERIA.every((_, index) => getCriterion(c, index + 1) === true);
};
const hasIssue = (c: AnyRecord) => {
  const flag = val(c, 'has_unresolved_disagreement', 'has_unresolved_issue', 'unresolved_issue_count');
  return flag === true || flag === 1 || (typeof flag === 'string' && flag !== '' && flag !== '0' && flag.toLowerCase() !== 'false');
};
const isQaSample = (c: AnyRecord) => {
  const sample = val(c, 'qa_sample', 'QA_Sample', 'qa_status', 'QA_Status');
  return sample !== '' && sample !== false && sample !== 0 && sample !== '0' && String(sample).toLowerCase() !== 'no';
};
const countInFinalTotal = (c: AnyRecord) => {
  const value = val(c, 'count_in_final_reform_total', 'Count_in_Final_Reform_Total');
  return value === true || value === 1 || value === '1';
};

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} while loading ${url}`);
  return response.json() as Promise<T>;
}

export default function Workspace() {
  const [location, setLocation] = useLocation();
  const query = useSearch();
  const searchParams = useMemo(() => new URLSearchParams(query), [query]);
  const requestedId = searchParams.get('id');
  const initialId = useRef(requestedId);
  const pdfCache = useRef<VerifiedPdf | null>(null);
  const { reviewer, login, logout, renewSession } = useReviewer();
  const [showReviewerModal, setShowReviewerModal] = useState(!reviewer);
  const [allCandidates, setAllCandidates] = useState<AnyRecord[]>([]);
  const [loadedDetail, setDetail] = useState<AnyRecord | null>(null);
  const [stats, setStats] = useState<AnyRecord | null>(null);
  const [datasetId, setDatasetId] = useState('');
  const [qaChecks, setQaChecks] = useState<AnyRecord[]>([]);
  const [qaError, setQaError] = useState('');
  const [relationships, setRelationships] = useState<AnyRecord[]>([]);
  const [document, setDocument] = useState<AnyRecord | null>(null);
  const [activeEvidenceId, setActiveEvidenceId] = useState('');
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [view, setView] = useState('Review actions');
  const [filters, setFilters] = useState<Record<string, string>>({ country: 'All', stream: 'All', pillar: 'All', tier1: 'All', tier2: 'All', solution: 'All', cluster: 'All', global: 'All', regional: 'All', final: 'All', criterion: 'All', issue: 'All' });
  const [showFilters, setShowFilters] = useState(false);
  const [tab, setTab] = useState('Action');
  const [importRevision, setImportRevision] = useState(0);
  const [exportMessage, setExportMessage] = useState('');
  const historyRequests = useRef<Record<string, number>>({});

  const recordSavedReview = (candidateId: string, savedReview: ReviewEvent) => {
    // Individual opinions do not alter assessments, evidence, or stage status.
    // Patch just the history instead of refetching/replacing the workspace.
    setAllCandidates(current => current.map(candidate => getCandidateId(candidate) === candidateId
      ? { ...candidate, latest_global_opinions: mergeCurrentGlobalOpinions(
        candidate.latest_global_opinions, [savedReview], candidateId, Number(candidate.assessment_revision),
      ) } : candidate));
    setDetail(current => {
      if (!current || getCandidateId(current) !== candidateId) return current;
      const events: ReviewEvent[] = Array.isArray(current.review_events) ? current.review_events :
        Array.isArray(current.reviews) ? current.reviews : Array.isArray(current.events) ? current.events : [];
      const savedKey = reviewEventKey(savedReview, 0);
      const exists = events.some((event, index) => reviewEventKey(event, index) === savedKey);
      return { ...current, review_events: exists ? events : [...events, savedReview] };
    });
    // Refresh only shared history and its disagreement flag in the background.
    // Keep the form, evidence, selected candidate, and scroll containers mounted.
    const request = (historyRequests.current[candidateId] ?? 0) + 1;
    historyRequests.current[candidateId] = request;
    void readJson<{ dataset_id: string; events: ReviewEvent[]; has_unresolved_disagreement: boolean }>(
      `/api/candidates/${encodeURIComponent(candidateId)}/reviews`,
    ).then(history => {
      if (historyRequests.current[candidateId] !== request) return;
      if (history.dataset_id !== datasetId || !Array.isArray(history.events)) {
        throw new Error('Invalid review history response');
      }
      setDetail(current => {
        if (!current || getCandidateId(current) !== candidateId) return current;
        const events = new Map(history.events.map((event, index) => [reviewEventKey(event, index), event]));
        for (const [index, event] of (current.review_events as ReviewEvent[] ?? []).entries()) {
          if (!events.has(reviewEventKey(event, index))) events.set(reviewEventKey(event, index), event);
        }
        return { ...current, review_events: [...events.values()], has_unresolved_disagreement: history.has_unresolved_disagreement };
      });
      setAllCandidates(current => current.map(candidate => getCandidateId(candidate) === candidateId
        ? { ...candidate, has_unresolved_disagreement: history.has_unresolved_disagreement,
          latest_global_opinions: mergeCurrentGlobalOpinions(
            candidate.latest_global_opinions, history.events, candidateId, Number(candidate.assessment_revision),
          ) } : candidate));
    }).catch(() => {
      if (historyRequests.current[candidateId] === request) {
        setError('Your review is saved. The latest shared history could not be loaded; your response is still shown below.');
      }
    });
  };

  useEffect(() => {
    let alive = true;
    setLoading(true);
    let qaLoadError = '';
    Promise.all([
      loadAllCandidates(readJson),
      readJson<any>('/api/stats').catch(() => null),
      readJson<any>('/api/qa-checks').catch(e => { qaLoadError = e.message || 'Unable to load QA checks'; return []; }),
    ]).then(([candidateResponse, statsResponse, qaResponse]) => {
      if (!alive) return;
      const candidateRows = Array.isArray(candidateResponse) ? candidateResponse : candidateResponse?.candidates ?? candidateResponse?.items ?? [];
      const rows = candidateRows.map(flattenCandidate);
      // A direct link to a screened-out candidate must still open in All candidates.
      if (initialId.current && rows.some((row: AnyRecord) =>
        getCandidateId(row) === initialId.current && getStream(row) === STREAMS[2])) {
        setView('All candidates');
      }
      initialId.current = null;
      setAllCandidates(rows);
      setStats(statsResponse);
      setDatasetId(candidateResponse?.dataset_id || '');
      setQaChecks(Array.isArray(qaResponse) ? qaResponse : []);
      setQaError(qaLoadError);
      setError('');
    }).catch(e => alive && setError(e.message || 'Unable to load candidates'))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [importRevision]);

  const qaCandidateIds = useMemo(() => new Set(qaChecks
    .map(check => String(val(check, 'candidate_id', 'Candidate_ID', 'candidateId')))
    .filter(Boolean)), [qaChecks]);

  const candidates = useMemo(() => {
    const normalized = search.trim().toLocaleLowerCase();
    return allCandidates.filter(c => {
      const id = getCandidateId(c);
      const stream = getStream(c);
      const country = getCountry(c);
      if (view === 'Review actions' && stream === STREAMS[2]) return false;
      if (view === 'Final approved reforms' && !countInFinalTotal(c)) return false;
      if (view === 'QA sample' && !(qaCandidateIds.has(String(id)) || (!datasetId && isQaSample(c)))) return false;
      if (filters.country !== 'All' && countryCode(c) !== filters.country && country !== filters.country) return false;
      if (filters.stream !== 'All' && stream !== filters.stream) return false;
      if (filters.pillar !== 'All' && val(c, 'primary_pillar', 'water_security_pillar', 'Primary_Pillar') !== filters.pillar) return false;
      if (filters.tier1 !== 'All' && val(c, 'primary_tier1_reform_domain', 'reform_domain_tier_1', 'reform_type_tier_1', 'Primary_Tier1_Reform_Domain') !== filters.tier1) return false;
      if (filters.tier2 !== 'All' && val(c, 'tier2_reform_category', 'reform_domain_tier_2', 'reform_type_tier_2', 'Tier2_Reform_Category') !== filters.tier2) return false;
      if (filters.solution !== 'All' && ![val(c, 'primary_scalable_solution', 'Primary_Scalable_Solution'), ...tagValues(val(c, 'additional_scalable_solutions', 'Additional_Scalable_Solutions'))].includes(filters.solution)) return false;
      if (filters.cluster !== 'All' && val(c, 'cluster_role', 'Cluster_Role') !== filters.cluster) return false;
      if (filters.global !== 'All' && (val(c, 'global_review_decision', 'Global_Review_Decision') || 'Pending') !== filters.global) return false;
      if (filters.regional !== 'All' && (val(c, 'regional_confirmation_decision', 'Regional_Confirmation_Decision') || 'Pending') !== filters.regional) return false;
      if (filters.final !== 'All' && (val(c, 'final_status', 'Final_Status') || 'Pending') !== filters.final) return false;
      if (filters.criterion !== 'All') {
        const criterionNumber = Number(filters.criterion.slice(1));
        if (getCriterion(c, criterionNumber) !== false) return false;
      }
      if (filters.issue === 'Yes' && !hasIssue(c)) return false;
      if (filters.issue === 'No' && hasIssue(c)) return false;
      if (normalized) {
        const searchable = [id, titleOf(c), sourceExcerpt(c), val(c, 'reform_action_text_original_language', 'reform_action_statement_original', 'original_compact_text'), val(c, 'reform_action_text_english_translation', 'reform_action_statement_english'), val(c, 'llm_decision_rationale', 'decision_rationale', 'rationale'), val(c, 'primary_pillar', 'water_security_pillar'), val(c, 'primary_tier1_reform_domain', 'reform_domain_tier_1', 'reform_type_tier_1'), val(c, 'tier2_reform_category', 'reform_domain_tier_2'), val(c, 'secondary_reform_domain_tags', 'Secondary_Reform_Domain_Tags'), val(c, 'primary_scalable_solution', 'Primary_Scalable_Solution'), val(c, 'additional_scalable_solutions', 'Additional_Scalable_Solutions'), val(c, 'evidence_text', 'evidence_search_text'), country, countryCode(c)].join(' ').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase();
        const needle = normalized.normalize('NFD').replace(/\p{Diacritic}/gu, '');
        if (!searchable.includes(needle)) return false;
      }
      return true;
    });
  }, [allCandidates, datasetId, filters, qaCandidateIds, search, view]);
  const countryOptions = useMemo(() => {
    const observed = new Map<string, string>();
    for (const candidate of allCandidates) {
      const code = countryCode(candidate);
      if (code && !observed.has(code)) {
        const name = countryFullName(candidate);
        observed.set(code, name && name !== code ? name + ' (' + code + ')' : code);
      }
    }
    return [...observed.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [allCandidates]);

  // Gate the form during render, before effects run. A filtered-out URL,
  // stale response or empty list must never leave an old action editable.
  const selectedIndex = candidates.findIndex(c => getCandidateId(c) === requestedId);
  const selectedId = !loading && selectedIndex >= 0 ? requestedId : null;
  const detail = selectedId && loadedDetail && getCandidateId(loadedDetail) === selectedId ? loadedDetail : null;

  useEffect(() => {
    if (!loading && !requestedId && candidates.length) {
      const params = new URLSearchParams(searchParams);
      params.set('id', getCandidateId(candidates[0]));
      setLocation(`${location}?${params.toString()}`, { replace: true });
    }
  }, [candidates, loading, requestedId, location, searchParams, setLocation]);

  useEffect(() => {
    if (!selectedId) { setDetailLoading(false); setDetail(null); setRelationships([]); setDocument(null); return; }
    let alive = true;
    setDetailLoading(true);
    setDetail(null);
    setDocument(null);
    setRelationships([]);
    setActiveEvidenceId('');
    readJson<any>(`/api/candidates/${encodeURIComponent(selectedId)}`).then(d => {
      if (!alive) return;
      const candidateDetail = flattenCandidate(d?.candidate ?? d?.detail ?? d);
      if (getCandidateId(candidateDetail) !== selectedId ||
          (datasetId && candidateDetail.dataset_id && candidateDetail.dataset_id !== datasetId)) {
        throw new Error('The selected action changed. Reload the reviewer.');
      }
      setDetail(candidateDetail);
      // Opening a candidate also refreshes its personal progress for other sessions.
      setAllCandidates(current => current.map(candidate =>
        getCandidateId(candidate) === selectedId
          ? { ...candidate, latest_global_opinions: mergeCurrentGlobalOpinions(
            candidate.latest_global_opinions, candidateDetail.review_events ?? [],
            selectedId, Number(candidate.assessment_revision),
          ) } : candidate));
      setRelationships(Array.isArray(candidateDetail.relationships) ? candidateDetail.relationships : []);
      const evidence = evidenceOf(candidateDetail);
       const first = evidence.find((e: AnyRecord) => /canonical action/i.test(val(e, 'link_role', 'evidence_role', 'Evidence_Role', 'anchor_role', 'role'))) || evidence[0];
      setActiveEvidenceId(first ? String(val(first, 'evidence_id', 'anchor_id', 'id')) : '');
      setError('');
    }).catch(e => alive && setError(e.message || 'Unable to load candidate details'))
      .finally(() => alive && setDetailLoading(false));
    return () => { alive = false; };
  }, [selectedId, datasetId, importRevision]);

  const reviews = Array.isArray(detail?.review_events) ? detail.review_events : Array.isArray(detail?.reviews) ? detail.reviews : Array.isArray(detail?.events) ? detail.events : [];
  const evidence = evidenceOf(detail);
  const activeEvidence = evidence.find((e: AnyRecord) => String(val(e, 'evidence_id', 'anchor_id', 'id')) === activeEvidenceId);
  const docId = val(activeEvidence, 'document_id', 'Document_ID');
  const documentHash = val(document, 'sha256', 'SHA256', 'document_sha256');
  const documentReady = !!document && val(document, 'document_id', 'Document_ID') === docId;
  useEffect(() => {
    if (!docId) { setDocument(null); return; }
    let alive = true;
    setDocument(null);
    readJson<any>(`/api/documents/${encodeURIComponent(docId)}`).then(d => alive && setDocument(d?.document ?? d))
      .catch(e => alive && setError(e.message || 'Unable to load source document'));
    return () => { alive = false; };
  }, [docId]);

  const selectCandidate = (id: string) => {
    const params = new URLSearchParams(searchParams);
    params.set('id', id);
    setLocation(`${location}?${params.toString()}`);
  };
  const moveSelection = (delta: number) => {
    const next = candidates[selectedIndex + delta];
    if (next) selectCandidate(getCandidateId(next));
  };
  const distinct = (keys: string[]) => [...new Set(allCandidates.map(c => String(val(c, ...keys))).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  const exportItems = [
    ['Master candidate CSV', '/api/export/master.csv'],
    ['Final approved CSV', '/api/export/final-approved.csv'],
    ['Reviewer decisions & history CSV', '/api/export/review-history.csv'],
    ['Review history backup (JSON)', '/api/export/review-history.json'],
    ['Evidence & provenance CSV', '/api/export/evidence.csv'],
  ];
  const exportData = (url: string) => {
    setExportMessage('Preparing export…');
    fetch(url).then(async response => {
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const blob = await response.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      a.href = downloadUrl;
      const serverFilename = response.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/i)?.[1];
      a.download = serverFilename || url.split('/').pop() || 'export.csv';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
      setExportMessage('Export downloaded');
    }).catch(e => setExportMessage(`Export unavailable: ${e.message}`));
  };

  const currentDecision = val(detail, 'global_review_decision', 'Global_Review_Decision') || 'Pending';
  const regionalDecision = val(detail, 'regional_confirmation_decision', 'Regional_Confirmation_Decision') || 'Pending';
  const candidateQaChecks = detail ? qaChecks.filter(check => String(val(check, 'candidate_id', 'Candidate_ID', 'candidateId')) === String(getCandidateId(detail))) : [];

  return <div className="flex flex-col h-[100dvh] w-full bg-background overflow-hidden font-sans">
    {showReviewerModal && <ReviewerModal onLogin={identity => { login(identity); setShowReviewerModal(false); }} onViewWithoutReviewer={() => setShowReviewerModal(false)} />}
    <header className="flex-none min-h-12 border-b bg-card flex items-center justify-between px-4 gap-3">
      <div className="flex items-center gap-3 flex-none"><FileSignature className="w-5 h-5 text-primary" /><h1 className="font-semibold text-sm">Water Compact Review</h1><Badge variant="secondary" className="text-[10px] uppercase font-mono px-1.5 py-0">{datasetId ? 'v5 · Review workspace' : loading ? 'Loading dataset' : 'Legacy · read-only'}</Badge></div>
      <div className="text-xs text-muted-foreground font-mono hidden md:block">{allCandidates.length ? `${stats?.total_candidates ?? allCandidates.length} candidates · ${stats?.total_evidence ?? stats?.total_anchors ?? '—'} evidence passages · ${stats?.total_documents ?? '—'} documents` : 'Loading dataset…'}</div>
      <div className="flex items-center gap-3">
        {(import.meta.env.DEV || (reviewer?.display_name === 'Billy' && !!reviewer.token)) && (
          <Suspense fallback={null}>
            <ImportManager key={reviewer?.reviewer_id} token={import.meta.env.PROD ? reviewer?.token : undefined}
              onApplied={() => setImportRevision(n => n + 1)} />
          </Suspense>
        )}
        <div className="relative group"><button className="flex items-center gap-1.5 text-xs border rounded-md px-2.5 py-1.5 hover:bg-muted"><Download className="w-3.5 h-3.5" />Exports</button><div className="hidden group-hover:block focus-within:block absolute right-0 top-full z-50 bg-card border rounded-md shadow-lg p-1 min-w-48">{exportItems.map(([label, url]) => <button key={url} onClick={() => exportData(url)} className="block w-full text-left text-xs px-3 py-2 rounded hover:bg-muted">{label}</button>)}</div></div>
        {reviewer ? <div className="flex items-center gap-1.5 text-xs border rounded-full px-2.5 py-1 bg-slate-50"><User className="w-3.5 h-3.5 text-slate-500" /><span className="font-medium max-w-[100px] truncate">{reviewer.display_name}</span><button onClick={() => { logout(); setShowReviewerModal(true); }} className="text-slate-400 hover:text-slate-600 ml-1 text-[10px] underline">Switch</button></div> : <button onClick={() => setShowReviewerModal(true)} className="text-xs text-primary hover:underline font-medium">Select reviewer name</button>}
      </div>
    </header>
    {exportMessage && <div role="status" className="absolute z-50 top-14 right-4 rounded bg-slate-900 text-white px-3 py-2 text-xs shadow">{exportMessage}<button className="ml-3 underline" onClick={() => setExportMessage('')}>Dismiss</button></div>}
    {error && <div className="flex-none px-4 py-2 bg-amber-50 text-amber-900 text-xs border-b border-amber-200"><AlertTriangle className="inline w-3.5 h-3.5 mr-1" />{error}</div>}
    {!datasetId && !loading && allCandidates.length > 0 && <div className="flex-none px-4 py-2 bg-amber-50 text-amber-900 text-xs border-b border-amber-200"><AlertTriangle className="inline w-3.5 h-3.5 mr-1" />Legacy dataset active. This read-only workspace may not have v5 assessments, QA checks, linked evidence, or server-derived final-count data.</div>}
    {datasetId && qaError && <div className="flex-none px-4 py-2 bg-amber-50 text-amber-900 text-xs border-b border-amber-200"><AlertTriangle className="inline w-3.5 h-3.5 mr-1" />QA checks unavailable: {qaError}</div>}
    <div className="flex-1 min-h-0">
      <PanelGroup direction="horizontal">
        <Panel defaultSize={25} minSize={20} maxSize={35} className="flex flex-col bg-card relative">
          <div className="flex-none p-3 border-b space-y-3 bg-muted/20">
            <div className="flex items-center justify-between"><span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{candidates.length} matching · {allCandidates.length} loaded</span><div className="flex items-center gap-1"><button onClick={() => moveSelection(-1)} disabled={selectedIndex <= 0} className="p-1 rounded hover:bg-slate-200 disabled:opacity-30"><ChevronLeft className="w-4 h-4" /></button><span className="text-xs font-mono text-muted-foreground w-16 text-center">{selectedIndex >= 0 ? selectedIndex + 1 : 0} / {candidates.length}</span><button onClick={() => moveSelection(1)} disabled={selectedIndex >= candidates.length - 1} className="p-1 rounded hover:bg-slate-200 disabled:opacity-30"><ChevronRight className="w-4 h-4" /></button></div></div>
            <div className="flex gap-1">{['All candidates', 'Review actions', `Final approved (${stats?.count_in_final_reform_total ?? '—'})`, `QA sample (${qaCandidateIds.size})`].map((label, index) => { const views = ['All candidates', 'Review actions', 'Final approved reforms', 'QA sample']; const value = views[index]; return <button key={value} onClick={() => {
                  setView(value);
                  if (value === 'Review actions') setFilters(current => ({ ...current, stream: 'All' }));
                }} className={cn('flex-1 rounded px-2 py-1.5 text-[10px] font-medium border', view === value ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 hover:bg-slate-50')}>{label}</button>; })}</div>
            <div className="relative"><Search className="w-4 h-4 absolute left-2.5 top-2.5 text-muted-foreground" /><Input aria-label="Search candidates" placeholder="Search IDs, action text, evidence…" className="pl-8 h-9 text-xs" value={search} onChange={e => setSearch(e.target.value)} /></div>
            <div className="grid grid-cols-2 gap-2">
              <FilterSelect label="Country" value={filters.country} options={countryOptions.map(([code, name]) => [code, name] as const)} onChange={v => setFilters({ ...filters, country: v })} />
              <FilterSelect label="Stream" value={filters.stream} options={STREAMS.filter(s => view !== 'Review actions' || s !== STREAMS[2]).map(s => [s, s] as const)} onChange={v => setFilters({ ...filters, stream: v })} />
            </div>
            {showFilters && <div className="grid grid-cols-2 gap-2 pt-2 border-t">
              <FilterSelect label="Pillar" value={filters.pillar} options={distinct(['primary_pillar', 'water_security_pillar', 'Primary_Pillar']).map(x => [x, x] as const)} onChange={v => setFilters({ ...filters, pillar: v })} />
              <FilterSelect label="Tier 1" value={filters.tier1} options={distinct(['primary_tier1_reform_domain', 'reform_domain_tier_1', 'reform_type_tier_1', 'Primary_Tier1_Reform_Domain']).map(x => [x, x] as const)} onChange={v => setFilters({ ...filters, tier1: v, tier2: 'All' })} />
              <FilterSelect label="Tier 2" value={filters.tier2} options={distinct(['tier2_reform_category', 'reform_domain_tier_2', 'reform_type_tier_2', 'Tier2_Reform_Category']).filter(x => filters.tier1 === 'All' || allCandidates.some(c => val(c, 'primary_tier1_reform_domain', 'reform_domain_tier_1', 'reform_type_tier_1', 'Primary_Tier1_Reform_Domain') === filters.tier1 && val(c, 'tier2_reform_category', 'reform_domain_tier_2', 'reform_type_tier_2', 'Tier2_Reform_Category') === x)).map(x => [x, x] as const)} onChange={v => setFilters({ ...filters, tier2: v })} />
              <FilterSelect label="Solution" value={filters.solution} options={allCandidates.flatMap(c => [val(c, 'primary_scalable_solution', 'Primary_Scalable_Solution'), ...tagValues(val(c, 'additional_scalable_solutions', 'Additional_Scalable_Solutions'))]).map(s => String(s).trim()).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).sort().map(x => [x, x] as const)} onChange={v => setFilters({ ...filters, solution: v })} />
              <FilterSelect label="Cluster role" value={filters.cluster} options={distinct(['cluster_role', 'Cluster_Role']).map(x => [x, x] as const)} onChange={v => setFilters({ ...filters, cluster: v })} />
              <FilterSelect label="C1–C6 failure" value={filters.criterion} options={CRITERIA.map(([k]) => [k, `${k} failed`] as const)} onChange={v => setFilters({ ...filters, criterion: v })} />
              <FilterSelect label="Global decision" value={filters.global} options={['Pending', ...GLOBAL_DECISIONS].map(x => [x, x] as const)} onChange={v => setFilters({ ...filters, global: v })} />
              <FilterSelect label="Regional decision" value={filters.regional} options={REGIONAL_DECISIONS.map(x => [x, x] as const)} onChange={v => setFilters({ ...filters, regional: v })} />
              <FilterSelect label="Final status" value={filters.final} options={FINAL_STATUSES.map(x => [x, x] as const)} onChange={v => setFilters({ ...filters, final: v })} />
              <FilterSelect label="Unresolved issue" value={filters.issue} options={ [['Yes', 'Has issue'], ['No', 'No issue']] as const } onChange={v => setFilters({ ...filters, issue: v })} />
            </div>}
            <button onClick={() => setShowFilters(!showFilters)} className="w-full text-center text-[10px] uppercase font-bold text-muted-foreground flex items-center justify-center gap-1 hover:text-primary"><Filter className="w-3 h-3" />{showFilters ? 'Hide filters' : 'More filters'}</button>
          </div>
          <ScrollArea className="flex-1"><div className="flex flex-col">
            {loading ? <div className="p-4 text-sm text-muted-foreground text-center">Loading candidates…</div> : candidates.length === 0 ? <div className="p-4 text-sm text-muted-foreground text-center">No matching candidates</div> : candidates.map(c => {
              const id = getCandidateId(c); const isSelected = id === selectedId; const stream = getStream(c);
              const issues = hasIssue(c);
              return <button key={id} data-testid={`candidate-${id}`} onClick={() => selectCandidate(id)} className={cn('w-full text-left p-3 border-b border-border transition-colors hover:bg-slate-50', isSelected ? 'bg-slate-100 border-l-2 border-l-primary' : 'border-l-2 border-l-transparent')}>
                <div className="flex justify-between items-start mb-1.5"><div className="flex items-center gap-1.5"><span className="font-mono text-xs font-semibold text-slate-700">{id}</span><Badge variant="outline" className="text-[10px] px-1 h-4">{countryCode(c)}</Badge>{issues && <AlertTriangle className="w-3 h-3 text-amber-500" />}</div><Badge variant="outline" className={cn('text-[9px] px-1 h-auto max-w-36 text-right', streamClass(stream))}>{stream || 'Stream unavailable'}</Badge></div>
                <p className="text-xs text-foreground line-clamp-2 leading-relaxed mb-2 font-medium">{titleOf(c) || <><span className="text-slate-400 italic">Source excerpt · </span>{sourceExcerpt(c) || 'No action statement or excerpt available'}</>}</p>
                <div className="flex flex-wrap gap-x-2 gap-y-1.5 items-center"><Badge variant="secondary" className="text-[9px] px-1 h-3.5">{val(c, 'final_status', 'Final_Status') || 'Pending'}</Badge>{criteriaPass(c) && <span className="text-[9px] text-emerald-700">6/6 criteria</span>}<CandidateReviewStatus opinions={c.latest_global_opinions} reviewer={reviewer} revision={Number(c.assessment_revision)} /></div>
              </button>;
            })}
          </div></ScrollArea>
        </Panel>
        <PanelResizeHandle className="w-1 bg-border hover:bg-primary/50 transition-colors cursor-col-resize" />
        <Panel defaultSize={45} minSize={30} className="flex flex-col bg-slate-100 relative">
          {activeEvidence ? <><div className="flex-none p-2 border-b bg-white flex items-center overflow-x-auto gap-2 shadow-sm z-10"><span className="text-xs font-semibold text-muted-foreground uppercase ml-1 mr-2">Evidence</span>{evidence.map((e: AnyRecord) => { const eid = String(val(e, 'evidence_id', 'Evidence_ID', 'anchor_id', 'id')); return <button key={eid} onClick={() => setActiveEvidenceId(eid)} className={cn('px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap border', eid === activeEvidenceId ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50')}>{val(e, 'link_role', 'evidence_role', 'Evidence_Role', 'anchor_role', 'role') || 'Source evidence'} · p.{val(e, 'pdf_page', 'PDF_Page', 'page_number', 'matched_page') || '—'}</button>; })}</div>
               <div className="flex-1 min-h-0 relative overflow-hidden flex flex-col">{documentReady && activeEvidence ? <PdfViewer key={`${docId}-${documentHash}`} documentId={docId} documentSha256={documentHash} evidenceId={activeEvidenceId} cache={pdfCache} matchedPage={Number(val(activeEvidence, 'pdf_page', 'PDF_Page', 'page_number', 'matched_page') || 1)} pageRotation={evidenceRotation(activeEvidence)} rectangles={val(activeEvidence, 'rectangles', 'evidence_rectangles') || []} anchorRole={val(activeEvidence, 'link_role', 'evidence_role', 'Evidence_Role', 'anchor_role', 'role')} /> : <div className="flex-1 flex items-center justify-center text-sm text-slate-500">{docId ? 'Loading source document…' : 'Document unavailable for this passage'}</div>}
              <div className="flex-none bg-white border-t p-4 max-h-[30vh] overflow-y-auto"><div className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">Source passage · {text(val(activeEvidence, 'location_status', 'Location_Status'))}</div><blockquote className="text-sm font-serif italic text-slate-700 border-l-4 border-amber-300 pl-4 py-1 leading-relaxed">{text(evidenceOriginal(activeEvidence))}</blockquote>{evidenceEnglish(activeEvidence) && evidenceEnglish(activeEvidence) !== evidenceOriginal(activeEvidence) && <p className="text-xs mt-3 text-slate-600"><b>English translation:</b> {evidenceEnglish(activeEvidence)}</p>}</div>
            </div></> : <div className="flex-1 flex items-center justify-center text-slate-400 text-sm bg-slate-50"><div className="text-center"><FileText className="w-12 h-12 mx-auto mb-3 opacity-20" /><p>No linked source passage is available.</p></div></div>}
        </Panel>
        <PanelResizeHandle className="w-1 bg-border hover:bg-primary/50 transition-colors cursor-col-resize" />
        <Panel defaultSize={30} minSize={25} className="flex flex-col bg-card">
          {detailLoading ? <div className="p-6 text-center text-sm text-muted-foreground">Loading details…</div> : detail ? <>
            <div className="flex-none p-4 border-b bg-slate-50/50"><div className="flex items-center gap-2 mb-2"><span className="text-lg font-mono font-bold">{getCandidateId(detail)}</span><Badge variant="outline">{countryCode(detail)} · {countryFullName(detail)}</Badge><Badge variant="outline" className={streamClass(getStream(detail))}>{getStream(detail)}</Badge></div><h2 className="text-sm font-semibold leading-snug">{titleOf(detail) || <><span className="text-[10px] uppercase text-slate-500">Source excerpt · </span>{text(sourceExcerpt(detail))}</>}</h2><div className="text-[10px] text-muted-foreground mt-1">Baseline stream: {text(getBaselineStream(detail))} · Effective stream: {text(getStream(detail))}</div></div>
            <div className="flex border-b bg-white overflow-x-auto">{['Action', 'Evidence', 'Assessment', 'Relationships', 'Review history'].map(t => <button key={t} onClick={() => setTab(t)} className={cn('px-3 py-2 text-[10px] font-semibold whitespace-nowrap border-b-2', tab === t ? 'border-primary text-primary' : 'border-transparent text-slate-500')}>{t}</button>)}</div>
            <ScrollArea className="flex-1 p-4"><div className="space-y-5 pb-8">
              {tab === 'Action' && <>
                <section><SectionTitle>Action statement</SectionTitle>
                  <Field label="English action statement" value={val(detail, 'reform_action_statement_english', 'Reform_Action_Statement_English')} />
                  <Field label="Original-language action" value={val(detail, 'reform_action_text_original_language', 'reform_action_statement_original', 'Reform_Action_Text_Original_Language', 'original_compact_text')} />
                  <Field label="Source language" value={val(detail, 'source_language', 'Source_Language')} />
                </section>
                {detail.target_date_status && <section><SectionTitle>Target date</SectionTitle>
                  <Field label="Timing" value={detail.target_date_status === 'Yes' ? detail.target_date : detail.target_date_status} />
                  <Field label="Source or explanation" value={detail.target_date_source} />
                </section>}
                <section><SectionTitle>Classification</SectionTitle>
                  <Field label="Pillar" value={val(detail, 'primary_pillar', 'Primary_Pillar', 'water_security_pillar')} />
                  <Field label="Primary domain" value={val(detail, 'primary_tier1_reform_domain', 'primary_domain_tier_1', 'reform_domain_tier_1', 'Primary_Tier1_Reform_Domain')} />
                  <Field label="Tier 2 category" value={val(detail, 'tier2_reform_category', 'reform_domain_tier_2', 'Tier2_Reform_Category')} />
                  <Field label="Secondary domains" value={arrayText(val(detail, 'secondary_reform_domain_tags', 'additional_domain_tags', 'secondary_domains', 'Secondary_Reform_Domain_Tags'))} />
                  <Field label="Scalable solutions" value={arrayText([val(detail, 'primary_scalable_solution', 'Primary_Scalable_Solution'), ...tagValues(val(detail, 'additional_scalable_solutions', 'Additional_Scalable_Solutions'))])} />
                </section>
                {datasetId && selectedId && <ReviewDecisionForm
                  key={JSON.stringify([datasetId, selectedId, reviewer?.reviewer_id, detail.assessment_revision])}
                  datasetId={datasetId} candidateId={selectedId} revision={Number(detail.assessment_revision)}
                  reviewer={reviewer} reviews={reviews} onSelectReviewer={() => setShowReviewerModal(true)}
                  onRenewSession={renewSession} onSaved={savedReview => recordSavedReview(selectedId, savedReview)}
                />}
                <section><SectionTitle>Stage status · not configured</SectionTitle>
                  <p className="text-xs text-slate-600">Reviewer names are prototype attribution only, not verified identity. Stage assignments and verified permission enforcement are not configured; no authoritative Global or Regional decision can be submitted here.</p>
                  <div className="grid grid-cols-2 gap-2 mt-2"><Field label="Global decision" value={currentDecision} /><Field label="Regional confirmation" value={regionalDecision} /></div>
                  <Field label="Final status" value={val(detail, 'final_status', 'Final_Status') || 'Pending'} />
                  <Field label="Server-derived final reform total" value={countInFinalTotal(detail) ? 'Included' : 'Not included'} />
                </section>
              </>}
              {tab === 'Evidence' && <><SectionTitle>Linked source passages ({evidence.length})</SectionTitle>{evidence.map((e: AnyRecord) => { const evidenceId = String(val(e, 'evidence_id', 'Evidence_ID', 'anchor_id', 'id')); return <button key={evidenceId} onClick={() => setActiveEvidenceId(evidenceId)} className={cn('w-full text-left rounded border p-3 space-y-2 hover:bg-slate-50', evidenceId === activeEvidenceId && 'border-primary bg-slate-50')}><div className="flex justify-between gap-2"><b className="text-xs">{val(e, 'link_role', 'evidence_role', 'Evidence_Role', 'role') || 'Evidence'}</b><span className="text-[10px] text-slate-500">{val(e, 'document_id', 'Document_ID')} · PDF p.{val(e, 'pdf_page', 'PDF_Page', 'page_number', 'matched_page')}</span></div><p className="text-xs italic">{text(evidenceOriginal(e))}</p>{evidenceEnglish(e) && evidenceEnglish(e) !== evidenceOriginal(e) && <p className="text-xs text-slate-600"><b>English translation:</b> {evidenceEnglish(e)}</p>}<p className="text-[10px] text-amber-800">Location status: {text(val(e, 'location_status', 'Location_Status'))}</p></button>; })}</>}
              {tab === 'Assessment' && <>
                <SectionTitle>Six binary criteria</SectionTitle>
                <p className="text-[10px] text-slate-500 mb-2">0 means the criterion is not established by the current evidence; it is not necessarily a claim that the real-world condition is false.</p>
                {CRITERIA.map(([key, definition], index) => {
                  const answer = getCriterion(detail, index + 1);
                  return <div key={key} className="flex items-start gap-2 border-b py-2">
                    <span className={cn('font-mono text-xs font-bold w-7', answer ? 'text-emerald-700' : 'text-slate-500')}>{key}: {answer === null ? '—' : answer ? '1' : '0'}</span>
                    <div><p className="text-xs font-medium">{definition}</p><p className="text-[10px] text-slate-500">{val(detail, `c${index + 1}_rationale`, `criterion_${index + 1}_rationale`, `C${index + 1}_Rationale`) || 'No separate criterion note supplied.'}</p></div>
                  </div>;
                })}
                <div className="mt-3 p-3 bg-slate-50 rounded text-xs font-semibold">Six-criteria result: {criteriaPass(detail) ? <span className="text-emerald-700">Pass (6/6)</span> : <span>Not passed / not established</span>}</div>
                <div className="mt-3"><Field label="Initial assessment rationale" value={val(detail, 'llm_decision_rationale', 'decision_rationale', 'rationale', 'LLM_Decision_Rationale')} /></div>
                <Field label="Server-derived final reform total" value={countInFinalTotal(detail) ? 'Included' : 'Not included'} />
                <Field label="Assessment revision" value={val(detail, 'assessment_revision', 'current_assessment_revision', 'Assessment_Revision') || '1'} />
                <SectionTitle>QA checks ({candidateQaChecks.length})</SectionTitle>
                {candidateQaChecks.length ? candidateQaChecks.map((check, index) => <div key={val(check, 'qa_check_id', 'id') || index} className="mb-2 rounded border p-3"><div className="flex justify-between gap-2"><b className="text-xs">{val(check, 'check_name', 'name') || 'QA check'}</b><Badge variant="outline">{val(check, 'status') || 'Status unavailable'}</Badge></div>{val(check, 'detail') && <p className="mt-1 text-xs text-slate-600">{val(check, 'detail')}</p>}</div>) : <p className="text-xs text-slate-500">{qaError || (datasetId ? 'No QA checks returned for this candidate.' : 'QA checks are unavailable for the legacy dataset.')}</p>}
              </>}
              {tab === 'Relationships' && <><SectionTitle>Parent and related candidates</SectionTitle><div className="mb-3"><label className="text-[10px] font-semibold uppercase text-slate-500 block mb-1">Parent reform action</label>{val(detail, 'parent_reform_action_id', 'Parent_Reform_Action_ID') ? <button onClick={() => selectCandidate(val(detail, 'parent_reform_action_id', 'Parent_Reform_Action_ID'))} className="text-xs font-mono text-primary underline">{val(detail, 'parent_reform_action_id', 'Parent_Reform_Action_ID')}</button> : <p className="text-xs">Not provided</p>}</div>{relationships.map(r => { const other = val(r, 'target_candidate_id') === getCandidateId(detail) ? val(r, 'source_candidate_id') : val(r, 'target_candidate_id'); return <button key={val(r, 'relationship_id')} onClick={() => selectCandidate(other)} className="w-full p-3 border rounded text-left hover:bg-slate-50"><span className="text-xs font-mono font-bold text-primary underline">{other}</span><span className="block text-[10px] text-slate-500 mt-1">{val(r, 'relationship_type', 'Relationship_Type')} · {val(r, 'relationship_status', 'Relationship_Status')}</span><span className="block text-xs mt-1">{val(r, 'rationale', 'relationship_note', 'Rationale')}</span></button>; })}{!relationships.length && <p className="text-xs text-slate-500">No related candidates returned.</p>}</>}
              {tab === 'Review history' && <>
                <SectionTitle>Review history · {reviews.length}</SectionTitle>
                <div className="rounded bg-amber-50 border border-amber-200 p-3 text-[11px] text-amber-900">Identity selection is not identity verification. This UI does not expose or imply authorized stage permissions.</div>
                {reviews.length
                  ? reviews.map((r: AnyRecord, index: number) => <ReviewEventCard key={reviewEventKey(r, index)} review={r} />)
                  : <p className="text-xs text-slate-500">No review events recorded.</p>}
              </>}
            </div></ScrollArea>
          </> : <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">{loading || detailLoading ? 'Loading details…' : candidates.length ? 'Select an action from the current results' : 'No matching actions'}</div>}
        </Panel>
      </PanelGroup>
    </div>
  </div>;
}

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: ReadonlyArray<readonly [string, string]>; onChange: (value: string) => void }) {
  return <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} className="h-8 min-w-0 w-full rounded-md border border-input bg-background px-2 text-[10px] text-foreground">
    <option value="All">{label === 'Country' ? 'All countries' : label === 'Stream' ? 'All streams' : 'All ' + label}</option>{options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
  </select>;
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 border-b pb-1 mb-3">{children}</h3>;
}

function Field({ label, value }: { label: string; value: unknown }) {
  return <div className="mb-3"><label className="text-[10px] font-semibold uppercase text-slate-500 block mb-1">{label}</label><div className="text-xs leading-relaxed whitespace-pre-wrap text-slate-800">{text(value)}</div></div>;
}
