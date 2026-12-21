import assert from 'node:assert/strict';
import additions from './annex-d-v51.json' with { type: 'json' };
import { createHash } from 'node:crypto';
import { canonical, timingKeys, type Row, type Table } from './columns.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
export const domain = (s: string) => s.replace(/^\d+\.\s*/, '');
export const excluded = 'High-confidence Non-reform';

// Earlier signed handoffs preserve their original source questions. Only the
// approved pairs are resolved offline. The destination still checks every row.
export function isV51Addition(parent: string, label: string) {
  return additions.some((a) => a.Tier1_Domain === parent && a.Tier2_Category === label);
}

export function openSourceCategories(questions: Row[]) {
  return questions.filter((q) => !isV51Addition(q.Tier1_Domain, q.Tier2_Category));
}

export function validateTiming(row: Row, assessed = true) {
  const { candidate_id: id, target_date_status: status, target_date: date, target_date_source: note } = row;
  if (!assessed) {
    assert(
      timingKeys.every((key) => row[key] === null),
      `${id}: timing outside assessment scope`,
    );
    return;
  }
  assert(['Yes', 'No', 'Date to confirm'].includes(status), `${id}: invalid target date status`);
  assert(
    status === 'Yes' ? text(date) : date === null,
    `${id}: only Yes requires and permits target date text`,
  );
  assert(text(note), `${id}: target date source or explanation required`);
}

// The source has 39 fields. The six identifiers/review placeholders are
// generated. Recompute these and the two arrays without changing source_row.
export function sourceValue(row: Row, key: string, raw: any, country: Row, domains: Set<string>) {
  switch (key) {
    case 'document_id':
      return country.document_id;
    case 'analysis_run_id':
      return country.analysis_run_id;
    case 'analysis_version_id':
      return `${row.candidate_id}-V51-${country.workbook_sha256.slice(0, 12).toUpperCase()}`;
    case 'global_review_comment':
    case 'regional_comment':
    case 'review_resolution':
      return null;
    case 'final_status':
      if (
        raw === 'Consolidated' &&
        ['Supporting Evidence', 'Duplicate-Consolidated'].includes(row.cluster_role)
      )
        return 'Pending';
      return raw;
    case 'additional_scalable_solutions':
      return raw ? raw.trim().split(/[\s,;]+/) : [];
    case 'secondary_reform_domain_tags': {
      // Confirm each full label in sequence. A domain itself may contain commas.
      let rest = (raw ?? '').trim();
      assert(Array.isArray(row[key]) && (!rest || row[key].length), 'Invalid secondary domain tags');
      for (const [i, tag] of row[key].entries()) {
        if (i > 0) {
          assert(/^\s*[,;\n]/.test(rest), 'Missing separator between domains');
          rest = rest.replace(/^\s*[,;\n]\s*/, '');
        }
        assert(
          typeof tag === 'string' && domains.has(domain(tag)) && rest.startsWith(tag),
          'Unknown or changed secondary domain',
        );
        rest = rest.slice(tag.length);
      }
      assert(
        !rest && new Set(row[key].map(domain)).size === row[key].length,
        'Dropped or repeated secondary domain',
      );
      return row[key];
    }
    default:
      return raw;
  }
}

// Check the 39 original cells including unmodified review labels and timing
// notes against the workbook itself, independently of the JSON archive.
export async function checkWorkbook(filename: string, headers: string[], rows: Row[]) {
  const { loadSourceWorkbook, cellValue } = await import('../compact-v5-core.js');
  const book = await loadSourceWorkbook(filename);
  const sheet = book.getWorksheet('Candidates');
  assert(sheet, 'Missing Candidates worksheet');
  const read = (n: number, i: number) => {
    const cell = sheet.getRow(n).getCell(i + 2);
    // ExcelJS can omit a cached numeric zero from the formula object's value.
    return cellValue(cell.result ?? cell.value) ?? null;
  };
  assert(
    headers.every((key, i) => key === read(7, i)),
    'Unexpected source workbook headers',
  );
  for (const [index, row] of rows.entries()) {
    for (const [i, key] of headers.entries()) {
      assert(
        canonical(read(index + 8, i)) === canonical(row.source_row[key]),
        `${row.candidate_id}: source workbook differs for ${key}`,
      );
    }
  }
  for (let n = rows.length + 8; n <= sheet.rowCount; n++)
    assert(!read(n, 0), 'Unmapped candidate in workbook');
}

// Only extraction/layout differences allowed by the phase 2 verifier.
const normalized = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/[\s\u00ad\-‐‑–—|•]/gu, '');

export async function validateV51Country(incoming: Record<Table, Row[]>, pages: Row[], pdf: Buffer) {
  const doc = incoming.documents[0]!;
  const run = incoming.analysis_runs[0]!;
  const ids = new Map(incoming.candidate_baselines.map((r) => [r.candidate_id, r]));
  const check = (condition: unknown, message: string) => assert(condition, `${doc.country_code}: ${message}`);
  check(
    run.methodology_version === '5.1' && run.analysis_run_id === doc.raw_row.analysis_run_id,
    'Wrong analysis run',
  );
  check(
    /^[A-Z]{3}-DOC-\d{4}-\d{3}$/.test(doc.document_id) && doc.document_id.startsWith(doc.country_code + '-'),
    'Invalid document ID',
  );
  check(
    doc.pdf_page_count === pages.length && pages.length > 0 && pages.every((p, i) => p.page === i + 1),
    'Transcript page order',
  );
  check(pdf.subarray(0, 5).toString() === '%PDF-', 'Invalid PDF signature');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, useWorkerFetch: false });
  try {
    const parsed = await task.promise;
    check(parsed.numPages === pages.length, 'PDF page count mismatch');
    for (const p of pages) {
      const page = await parsed.getPage(p.page);
      const view = page.getViewport({ scale: 1, rotation: 0 });
      check(
        Math.abs(view.width - p.width) < 0.1 &&
          Math.abs(view.height - p.height) < 0.1 &&
          page.rotate === p.rotation,
        'PDF page dimensions or rotation mismatch',
      );
    }
  } finally {
    await task.destroy();
  }
  const ev = new Map(incoming.evidence.map((r) => [r.evidence_id, r]));
  const spans = pages.map((p) => ({ digest: hash(p.text), chars: Array.from(p.text as string) }));
  for (const row of ev.values()) {
    const p = spans[row.pdf_page - 1]!;
    const { page_char_start: lo, page_char_end: hi } = row;
    check(
      Number.isInteger(lo) &&
        Number.isInteger(hi) &&
        lo >= 0 &&
        lo < hi &&
        hi <= p.chars.length &&
        p.digest === row.raw_row.page_text_sha256 &&
        p.chars.slice(lo, hi).join('') === row.quote_original_language,
      `Quote offsets differ on page ${row.pdf_page}`,
    );
  }
  const boxes = new Set<string>();
  for (const r of incoming.evidence_rectangles) {
    const p = pages[r.pdf_page - 1]!;
    check(
      r.page_width_points === p.width &&
        r.page_height_points === p.height &&
        r.page_rotation === p.rotation &&
        ['x0', 'x1', 'y0', 'y1'].every(
          (k) =>
            Number.isFinite(r[k]) &&
            Number.isFinite(r[k + '_normalized']) &&
            Math.abs(r[k] / (k.startsWith('x') ? p.width : p.height) - r[k + '_normalized']) < 1e-8 &&
            r[k + '_normalized'] >= 0 &&
            r[k + '_normalized'] <= 1,
        ),
      'Inconsistent highlight geometry',
    );
    boxes.add(r.evidence_id);
  }
  const links = new Map<string, Row[]>();
  const linked = new Set<string>();
  for (const r of incoming.candidate_evidence) {
    check(
      ['Canonical Action', 'Canonical Continuation', 'Context', 'Timing Context'].includes(r.evidence_role),
      'Unexpected link role',
    );
    linked.add(r.evidence_id);
    if (!r.evidence_role.startsWith('Canonical')) continue;
    const list = links.get(r.candidate_id) ?? [];
    list.push(r);
    links.set(r.candidate_id, list);
  }
  check(linked.size === ev.size && boxes.size === ev.size, 'Unlinked passage or missing highlight');
  for (const row of ids.values()) {
    const parts = (links.get(row.candidate_id) ?? []).sort((l, r) => l.raw_row.sequence - r.raw_row.sequence);
    check(
      parts.length &&
        parts.every(
          (part, i) =>
            part.raw_row.sequence === i + 1 &&
            part.evidence_role === (i ? 'Canonical Continuation' : 'Canonical Action'),
        ),
      `${row.candidate_id}: action link sequence`,
    );
    const clause = parts.map((p) => ev.get(p.evidence_id)!.quote_original_language).join('');
    check(
      text(row.reform_action_text_original_language) &&
        normalized(clause) === normalized(row.reform_action_text_original_language),
      `${row.candidate_id}: original clause does not match evidence`,
    );
    const parent = ids.get(row.parent_reform_action_id);
    check(
      row.cluster_role === 'Secondary'
        ? parent?.cluster_role === 'Primary' &&
            parent.cluster_id === row.cluster_id &&
            row.candidate_id.startsWith(parent.candidate_id)
        : row.parent_reform_action_id === null,
      `${row.candidate_id}: inconsistent parent`,
    );
    const passed = Object.keys(row)
      .filter((k) => /^c[1-6]_/.test(k))
      .every((k) => row[k] === 1);
    check(Number(passed) === row.six_criteria_pass, 'Six-criteria calculation differs');
    check(
      row.country === doc.country &&
        (row.candidate_stream === 'High-confidence Reform Action') === (row.six_criteria_pass === 1),
      `${row.candidate_id}: country or six-criteria result differs`,
    );
    check(
      row.candidate_stream === excluded ||
        [
          row.primary_tier1_reform_domain,
          row.tier2_reform_category,
          row.reform_action_statement_english,
        ].every(text),
      `${row.candidate_id}: missing retained-action field`,
    );
  }
  check(
    incoming.scan_log.length === pages.length &&
      new Set(incoming.id_crosswalk.map((r) => r.candidate_id)).size === ids.size,
    'Page or scan coverage differs',
  );
}
