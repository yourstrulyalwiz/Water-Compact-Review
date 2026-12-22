import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import express from "express";
import { pool } from "@workspace/db";
import {
  AuthenticateReviewerResponse, ExportReviewHistoryJsonResponse,
  ListCandidatesResponse, SubmitCandidateReviewResponse,
} from "@workspace/api-zod";
import reviewersRouter from "../routes/reviewers.js";
import compactRouter from "../routes/compact-v5.js";
import legacyExportRouter from "../routes/export.js";
import { REVIEWERS, REVIEW_RESULT_HEADERS, reviewResultValues } from "./review-export.js";

function csvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (char === "," || char === "\n")) {
      row.push(cell.replace(/^\uFEFF/, ""));
      cell = "";
      if (char === "\n") { rows.push(row); row = []; }
    } else if (char !== "\r" || quoted) cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const headers = rows.shift() ?? [];
  for (const values of rows) assert.equal(values.length, headers.length);
  return { headers, rows: rows.map(values => Object.fromEntries(headers.map((h, i) => [h, values[i]]))) };
}

test("frontend and backend retain all existing reviewers and add Tanvi", () => {
  assert.deepEqual(REVIEWERS, ["Christina", "Billy", "Juliana", "Patricia", "Tanvi"]);
  const source = readFileSync(new URL("../../../compact-review/src/components/ReviewerModal.tsx", import.meta.url), "utf8");
  const roster = source.match(/const REVIEWER_NAMES = \[(.*?)\]/)?.[1];
  for (const name of REVIEWERS) assert.ok(roster?.includes(`'${name}'`));
});

test("empty review results have all five reviewers' placeholders", () => {
  const values = reviewResultValues();
  assert.equal(values.length, REVIEW_RESULT_HEADERS.length);
  const row = Object.fromEntries(REVIEW_RESULT_HEADERS.map((header, i) => [header, values[i]]));
  assert.equal(row.tanvi_decision, null);
  assert.equal(row.tanvi_comment, null);
  assert.equal(row.tanvi_reviewed_at, null);
  assert.equal(row.review_count, 0);
  assert.equal(row.consensus_decision, null);
});

test("Tanvi participates in counts, agreement and conflict without replacing others", () => {
  const opinion = { decision: "Accept", comment: "A comment", reviewed_at: "2026-11-09T10:00:00Z" };
  const reviews = new Map(REVIEWERS.map(name => [name, opinion]));
  const result = () => Object.fromEntries(REVIEW_RESULT_HEADERS.map((header, i) => [header, reviewResultValues(reviews)[i]]));
  assert.equal(result().review_count, 5);
  assert.equal(result().consensus_decision, "Accept");
  assert.equal(result().tanvi_reviewed_at, "2026-11-09T10:00:00.000Z");
  reviews.set("Tanvi", { ...opinion, decision: "Reject" });
  assert.equal(result().has_conflict, "TRUE");
  assert.equal(result().consensus_decision, null);
  assert.equal(result().billy_decision, "Accept");
  assert.equal(result().tanvi_decision, "Reject");
});

test("isolated API: Tanvi selection, save/reload, all exports and revision isolation", {
  skip: process.env.REVIEW_EXPORT_TEST_DATABASE !== "isolated",
}, async () => {
  // Refuse to write fixtures anywhere except the disposable localhost test DB.
  assert.equal(process.env.DATABASE_URL, "postgresql://postgres@127.0.0.1:55434/compact_export_test");
  const app = express();
  app.use(express.json());
  app.use("/api/legacy", legacyExportRouter);
  app.use("/api", reviewersRouter, compactRouter);
  app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: error.message });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api`;
  const get = async (route: string) => {
    const response = await fetch(base + route);
    assert.equal(response.status, 200, route);
    return response;
  };
  const download = async (name: string, suffix = "") =>
    csvRows(await (await get(`/export/${name}.csv${suffix}`)).text());
  const authenticate = async (display_name: string) => {
    const response = await fetch(base + "/reviewers/authenticate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name }),
    });
    assert.equal(response.status, 200);
    return AuthenticateReviewerResponse.parse(await response.json());
  };
  try {
    const before = await pool.query("SELECT review_event_id, md5(to_jsonb(e)::text) AS hash FROM compact_v5.review_events e");
    const identity = await authenticate("Tanvi");
    assert.equal((await authenticate("Tanvi")).reviewer_id, identity.reviewer_id);
    for (const name of REVIEWERS) assert.equal((await authenticate(name)).display_name, name);
    const unknown = await fetch(base + "/reviewers/authenticate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ display_name: "Unknown Reviewer" }),
    });
    assert.equal(unknown.status, 401);

    const { candidates, dataset_id } = ListCandidatesResponse.parse(await (await get("/candidates?limit=1")).json());
    const candidate = candidates[0];
    assert.ok(candidate);
    const id = candidate.candidate_id;
    const comment = 'Tanvi, "quoted" comment\nSecond line — Unicode ✓';
    const save = async (stage: string, decision: string, note: string, revision = candidate.assessment_revision) => {
      const response = await fetch(`${base}/candidates/${id}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${identity.token}` },
        body: JSON.stringify({ stage, decision, comment: note, expected_assessment_revision: revision }),
      });
      assert.equal(response.status, 201, await response.text());
    };
    const requestId = randomUUID();
    const attempt = (extra: Record<string, unknown> = {}, token = identity.token) =>
      fetch(base + "/candidates/" + id + "/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ stage: "Global", decision: "Reject", comment: "- unchanged",
          expected_dataset_id: dataset_id, expected_assessment_revision: candidate.assessment_revision,
          request_id: requestId, ...extra }),
      });
    const parallel = await Promise.all([attempt(), attempt()]);
    assert.deepEqual(parallel.map(r => r.status), [201, 201]);
    const receipts = await Promise.all(parallel.map(async r => SubmitCandidateReviewResponse.parse(await r.json())));
    assert.deepEqual(receipts[0], receipts[1]);
    assert.equal(receipts[0]?.event_id, requestId);
    assert.equal((await attempt({ request_id: 'invalid' })).status, 400);
    assert.equal((await attempt({ decision: 'Approve' })).status, 409);
    assert.equal((await attempt({ comment: 'edited' })).status, 409);
    assert.equal((await attempt({ expected_dataset_id: 'not-the-same' })).status, 409);
    assert.equal((await attempt({}, (await authenticate("Billy")).token)).status, 409);
    const transfer = ExportReviewHistoryJsonResponse.parse(await (await get("/export/review-history.json")).json());
    const exported = transfer.events.filter(event => event.event_id === requestId);
    assert.equal(exported.length, 1);
    assert.ok(exported[0]);
    assert.equal(exported[0].comment, "- unchanged");
    assert.match(exported[0].created_at, /T.*[.]\d{6}Z$/);
    assert.equal(transfer.dataset_id, dataset_id);
    await save("Global", "Reject", "Earlier opinion");
    await save("Global", "Approve", comment);
    await save("Regional", "Disagree", "Must not overwrite Global export opinion");
    const listRow = async () => {
      const list = ListCandidatesResponse.parse(await (await get("/candidates?limit=1")).json());
      return list.candidates[0]!;
    };
    const summaries = (await listRow()).latest_global_opinions ?? [];
    const tanviSummary = summaries.find(item => item.reviewer_id === identity.reviewer_id)!;
    assert.equal(tanviSummary.decision, "Approve");
    assert.equal(tanviSummary.assessment_revision, candidate.assessment_revision);
    assert.equal(summaries.filter(item => item.reviewer_id === identity.reviewer_id).length, 1);
    assert.deepEqual(Object.keys(tanviSummary).sort(),
      ["assessment_revision", "created_at", "decision", "event_id", "reviewer_id"]);
    const billy = await authenticate("Billy");
    const billyResponse = await fetch(`${base}/candidates/${id}/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${billy.token}` },
      body: JSON.stringify({ stage: "Global", decision: "Needs Discussion", expected_assessment_revision: candidate.assessment_revision }),
    });
    assert.equal(billyResponse.status, 201);
    const bothReviewers = (await listRow()).latest_global_opinions!;
    assert.equal(bothReviewers.find(item => item.reviewer_id === identity.reviewer_id)?.decision, "Approve");
    assert.equal(bothReviewers.find(item => item.reviewer_id === billy.reviewer_id)?.decision, "Needs Discussion");
    for (const [token, revision, expectedStatus] of [
      ["invalid-token", candidate.assessment_revision, 401],
      [identity.token, Number(candidate.assessment_revision) + 10, 409],
    ] as const) {
      const failed = await fetch(`${base}/candidates/${id}/reviews`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ stage: "Global", decision: "Reject", expected_assessment_revision: revision }),
      });
      assert.equal(failed.status, expectedStatus);
    }
    assert.deepEqual((await listRow()).latest_global_opinions, bothReviewers);
    const reloaded = await (await get(`/candidates/${id}`)).json();
    assert.ok(JSON.stringify(reloaded).includes(JSON.stringify(comment).slice(1, -1)));
    const master = await download("master");
    const masterRow = master.rows.find(row => row.Candidate_ID === id)!;
    assert.equal(masterRow.tanvi_decision, "Accept");
    assert.equal(masterRow.tanvi_comment, comment);
    assert.ok(masterRow.tanvi_reviewed_at);
    assert.ok(Number(masterRow.review_count) >= 1);
    for (const name of ["review-history", "decisions"]) {
      const history = await download(name);
      assert.ok(history.rows.some(row => row.reviewer_name === "Tanvi" && row.comment === comment));
      assert.ok(history.rows.some(row => row.reviewer_name === "Tanvi" && row.comment === "Earlier opinion"));
    }
    const evidence = await download("evidence");
    const expectedEvidenceRows = await pool.query(
      `SELECT count(*)::int AS n FROM compact_v5.evidence e
       LEFT JOIN compact_v5.candidate_evidence ce ON ce.dataset_id=e.dataset_id AND ce.evidence_id=e.evidence_id
       LEFT JOIN compact_v5.evidence_rectangles r ON r.dataset_id=e.dataset_id AND r.evidence_id=e.evidence_id
       WHERE e.dataset_id=$1`, [dataset_id],
    );
    assert.equal(evidence.rows.length, expectedEvidenceRows.rows[0].n);
    const linked = evidence.rows.filter(row => row.candidate_id === id);
    assert.ok(linked.length);
    assert.ok(linked.every(row => row.tanvi_decision === "Accept" && row.tanvi_comment === comment));
    for (const result of [await download("final-approved"), await download("master", "?search=nonexistent-test-candidate")]) {
      assert.ok(result.headers.includes("tanvi_decision"));
      assert.ok(result.headers.includes("tanvi_comment"));
      assert.ok(result.headers.includes("tanvi_reviewed_at"));
      assert.equal(result.rows.length, 0);
    }
    const legacy = csvRows(await (await get("/legacy/export/decisions.csv")).text());
    assert.ok(legacy.rows.length);
    assert.ok(legacy.headers.includes("tanvi_decision"));
    assert.ok(legacy.rows.every(row => row.tanvi_decision === ""));

    // A new assessment must not inherit any previous revision's opinions.
    await pool.query(
      `INSERT INTO compact_v5.candidate_assessments
       SELECT (jsonb_populate_record(NULL::compact_v5.candidate_assessments,
         to_jsonb(a) || jsonb_build_object('assessment_revision', a.assessment_revision + 1))).*
       FROM compact_v5.candidate_assessments a
       WHERE dataset_id=$1 AND candidate_id=$2 AND assessment_revision=$3`,
      [dataset_id, id, candidate.assessment_revision],
    );
    // Replaying a receipt is safe after a new revision. A new stale vote is rejected.
    assert.equal((await attempt()).status, 201);
    assert.equal((await attempt({ request_id: randomUUID() })).status, 409);
    assert.equal((await download("master")).rows.find(row => row.Candidate_ID === id)?.tanvi_decision, "");
    assert.deepEqual((await listRow()).latest_global_opinions, []);
    assert.ok((await download("evidence")).rows.filter(row => row.candidate_id === id).every(row => row.tanvi_decision === ""));
    const after = await pool.query("SELECT review_event_id, md5(to_jsonb(e)::text) AS hash FROM compact_v5.review_events e");
    const hashes = new Map(after.rows.map(row => [row.review_event_id, row.hash]));
    for (const row of before.rows) assert.equal(hashes.get(row.review_event_id), row.hash);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
});
