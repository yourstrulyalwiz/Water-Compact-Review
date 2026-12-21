"""Build an offline v2 handoff from verified, extracted v5.1 inputs. No database access."""
import argparse
import csv
import hashlib
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

SHEETS = {
    "documents": "Documents", "analysis_runs": "Analysis_Runs", "candidate_baselines": "Candidates",
    "evidence": "Evidence", "candidate_evidence": "Candidate_Evidence", "evidence_rectangles": "Anchor_Rectangles",
    "relationships": "Relationships", "id_crosswalk": "ID_Crosswalk", "scan_log": "Scan_Log", "qa_checks": "QA_Log",
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()


def safe_read(root, name):
    path = root / name
    check(not Path(name).is_absolute() and ".." not in Path(name).parts and
          path.resolve().is_relative_to(root.resolve()) and path.is_file(), f"Unsafe or missing file {name}")
    return path.read_bytes()


class Package:
    def __init__(self, root):
        self.root = root
        self.checks = safe_read(root, "SHA256SUMS.json")
        info = json.loads(self.checks)
        self.files = {f["path"]: f for f in info["files"]}
        check(info["algorithm"] == "sha256" and len(info["files"]) == len(self.files), "Invalid file inventory")
        for name in self.files:
            self.read(name)

    def read(self, name):
        f = self.files[name]
        data = safe_read(self.root, name)
        check(len(data) == f["size_bytes"] and digest(data) == f["sha256"], f"Source file has changed {name}")
        return data

    def json(self, name):
        return json.loads(self.read(name))

    def csv(self, name):
        return list(csv.DictReader(self.read(name).decode("utf-8-sig").splitlines(keepends=True)))


def key_by(rows, key):
    result = {r[key]: r for r in rows}
    check(len(rows) == len(result), f"Duplicate {key}")
    return result


def expand_annex(annex, questions):
    # Preserve the Phase 1 audit. Resolve only the approved domain/category pairs.
    additions = json.loads((Path(__file__).parent / "src/append/annex-d-v51.json").read_text(encoding="utf-8"))
    pairs = {(a["Tier1_Domain"], a["Tier2_Category"]) for a in additions}
    for a in additions:
        domain, label = a["Tier1_Domain"], a["Tier2_Category"]
        check(domain in annex, f"Missing Annex D domain {domain}")
        if label not in annex[domain]:
            annex[domain].append(label)
    return {cid: q for cid, q in questions.items() if (q["Tier_1"], q["Tier_2"]) not in pairs}


def main():
    args = argparse.ArgumentParser(description=__doc__)
    for flag in ("phase1", "phase2", "workbooks", "out"):
        args.add_argument("--" + flag, type=Path, required=True)
    args.add_argument("--batch-key", required=True)
    opts = args.parse_args()
    check(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,160}", opts.batch_key), "Invalid batch key")
    p1, p2 = Package(opts.phase1), Package(opts.phase2)
    m1, m2 = p1.json("manifest.json"), p2.json("manifest.json")
    check(m1["methodology_version"] == m2["methodology"] == "5.1" and m1["fields"] == 45, "Expected v5.1 sources")
    opts.out.mkdir(mode=0o700, parents=True, exist_ok=False)
    files = []

    def put(name, value):
        data = value if isinstance(value, bytes) else encode(value)
        output = opts.out / name
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("xb") as f:
            f.write(data)
        files.append({"path": name, "size_bytes": len(data), "sha256": digest(data)})
        return name

    for phase, pkg in (("phase1", p1), ("phase2", p2)):
        put(f"provenance/{phase}/manifest.json", pkg.read("manifest.json"))
        put(f"provenance/{phase}/SHA256SUMS.json", pkg.checks)
    for name in ("source_rows.jsonl", "changes.csv", "taxonomy_questions.csv", "scan_links.csv", "review_notes.csv"):
        put("provenance/phase1/" + name, p1.read("audit/" + name))
    put("provenance/phase2/timing.json", p2.read("index/timing.json"))
    headers = p1.json("reference/candidate-field-map.json")
    put("reference/candidate-field-map.json", headers)
    annex = p1.json("reference/annex-d.json")
    questions = key_by(p1.csv("audit/taxonomy_questions.csv"), "Candidate_ID")
    questions = expand_annex(annex, questions)
    put("reference/repository-reference-data.json", {
        "Taxonomy": [{"Tier1_Domain": d, "Tier2_Category": t} for d, terms in annex.items() for t in terms],
        "Taxonomy_Questions": [{"candidate_id": k, "Tier1_Domain": q["Tier_1"], "Tier2_Category": q["Tier_2"]}
                               for k, q in questions.items()],
        "Scalable_Solutions": [{"Code": f"S{i}"} for i in range(1, 8)],
    })
    rows = key_by(p1.json("master/Candidates.json"), "candidate_id")
    source = key_by([json.loads(line)["values"] for line in p1.read("audit/source_rows.jsonl").splitlines()], "Candidate_ID")
    bindings = key_by(p2.json("index/candidates.json"), "candidate_id")
    check(rows.keys() == source.keys() == bindings.keys(), "Candidate IDs differ across phases")
    scans = p1.csv("audit/scan_links.csv")
    scan_ids = defaultdict(list)
    for scan in scans:
        scan_ids[scan["Candidate_ID"]].append(scan)
    check(rows.keys() == scan_ids.keys(), "Incomplete scan crosswalk")
    docs = key_by(p2.json("data/documents.json"), "country_code")
    countries = key_by(m1["countries"], "code")
    check(countries.keys() == docs.keys() == key_by(m2["countries"], "code").keys(), "Country sets differ")
    evidence = p2.json("data/evidence.json")
    links = p2.json("data/candidate_evidence.json")
    boxes = p2.json("data/evidence_rectangles.json")
    all_ids = set()
    totals = Counter()
    details = []
    timing = Counter(r["target_date_status"] for r in rows.values() if r["target_date_status"])
    shared = [field["workbook_header"] for i, field in enumerate(headers) if i < 36 or i >= 42]

    for code, meta in countries.items():
        check(re.fullmatch("[A-Z]{3}", code), "Invalid country code")
        doc = docs[code]
        doc_id = doc["document_id"]
        run = meta["analysis_run_id"]
        check(meta["document_id"] == doc_id and doc["raw_row"]["analysis_run_id"] == run and
              meta["official_url_from_checklist"] == doc["official_source_url"] and
              doc["pdf_page_count"] == meta["listed_pdf_pages"], f"Document binding differs for {code}")
        book = safe_read(opts.workbooks, meta["workbook"])
        pdf = p2.read(doc["raw_row"]["path"])
        check(digest(book) == meta["sha256"] and digest(pdf) == doc["sha256"], f"Source bytes differ for {code}")
        candidates = [r for r in rows.values() if r["document_id"] == doc_id]
        check(candidates == p1.json(meta["json"]) and len(candidates) == meta["candidates"], f"Country export differs for {code}")
        data = {table: [] for table in SHEETS}
        data["documents"] = [doc]
        data["analysis_runs"] = [dict(analysis_run_id=run, methodology_version="5.1", schema_version="5.1",
            analysis_date=meta["analysis_date"], baseline=meta["workbook_note"], unit_of_analysis="Screened action clause",
            coverage="Full compact", status="Analysis complete", raw_row=meta)]
        on_page = defaultdict(list)
        for row in candidates:
            cid = row["candidate_id"]
            binding = bindings[cid]
            check(all(row[k] == binding[k] for k in ("document_id", "source_reference", "candidate_stream",
                  "target_date_status", "target_date", "target_date_source", "reform_action_statement_english")) and
                  row["reform_action_text_original_language"] == binding["action_original"], f"Stale Phase 2 entry {cid}")
            all_ids.add(cid)
            data["candidate_baselines"].append(dict(row, country_code=code, source_row=source[cid]))
            for page in binding["action_pages"]:
                on_page[page].append(cid)
            for scan in scan_ids[cid]:
                # The crosswalk only records links in the ledger. No inferred page for an individual scan.
                data["id_crosswalk"].append(dict(scan_id=scan["Scan_ID"], candidate_id=cid, first_recorded_pdf_page=None,
                    disposition=None, reconciliation_note="See source Scan_Ledger row " + scan["Scan_Ledger_Row"], raw_row=scan))
            if row["parent_reform_action_id"]:
                raw = {"Candidate_ID": cid, "Parent_Reform_Action_ID": row["parent_reform_action_id"]}
                data["relationships"].append(dict(source_candidate_id=cid, target_candidate_id=row["parent_reform_action_id"],
                    relationship_type="Secondary to primary", rationale="Parent_Reform_Action_ID",
                    relationship_id=code+"-REL-"+digest(encode(raw))[:24], status=None, raw_row=raw))
            if cid in questions:
                data["qa_checks"].append(dict(check_name="Annex D category", candidate_id=cid, status="Review",
                    detail=questions[cid]["Tier_2"], raw_row=questions[cid]))
            if row["target_date_status"] == "Date to confirm":
                data["qa_checks"].append(dict(check_name="Target date", candidate_id=cid, status="Review",
                    detail=row["target_date_source"], raw_row={"Candidate_ID": cid, "Target_Date_Source": row["target_date_source"]}))
        for page in p2.json(f"transcripts/{code}.json"):
            n = page["page"]
            raw = {"document_id": doc_id, "pdf_page": n, "action_ids": on_page[n], "ocr": page["ocr"]}
            data["scan_log"].append(dict(document_id=doc_id, pdf_page=n, review_method="Phase 2 evidence index",
                screening_note="Action locations only. See original workbook for full screening.",
                linked_candidate_ids="; ".join(on_page[n]) or None, scan_status="Indexed", raw_row=raw))
        data["evidence"] = [r for r in evidence if r["document_id"] == doc_id]
        ev_ids = {r["evidence_id"] for r in data["evidence"]}
        data["candidate_evidence"] = [r for r in links if r["evidence_id"] in ev_ids]
        data["evidence_rectangles"] = [r for r in boxes if r["evidence_id"] in ev_ids]
        sizes = {k: len(v) for k, v in data.items()}
        totals.update(sizes)
        sheets = {name: [r["source_row" if k == "candidate_baselines" else "raw_row"] for r in data[k]]
                  for k, name in SHEETS.items()}
        details.append(dict(country_code=code, document_id=doc_id, analysis_run_id=run,
            workbook_path=put(f"workbooks/{code}.xlsx", book), workbook_sha256=digest(book),
            pdf_path=put(f"pdfs/{code}.pdf", pdf), pdf_sha256=digest(pdf), pdf_page_count=doc["pdf_page_count"],
            normalized_path=put(f"countries/{code}.json", {"tables": data}),
            archive_path=put(f"archives/{code}.json", {"headers": {"Candidates": shared}, "sheets": sheets}),
            transcript_path=put(f"transcripts/{code}.json", p2.read(f"transcripts/{code}.json")),
            expected_table_deltas=sizes, stream_counts=Counter(r["candidate_stream"] for r in candidates)))
    check(all_ids == rows.keys() and totals["evidence"] == len(evidence) and totals["candidate_evidence"] == len(links)
          and totals["evidence_rectangles"] == len(boxes), "Orphan source records")
    totals["candidate_assessments"] = len(rows)
    readme = [
        "# Water Forward | Reviewer v5.1 staging package", "",
        "This private handoff is for offline validation and an isolated development rehearsal. It contains the original workbooks and PDFs. Keep the extracted contents together and outside public Git.", "",
        f"Batch `{opts.batch_key}` covers {len(details)} compacts, {len(rows):,} candidates and {sum(timing.values()):,} retained actions. All candidates start pending. No accepted decisions are imported.", "",
        "## Target dates", "",
        "| Finding | Actions |", "|---|---:|",
        *[f"| {s} | {timing[s]} |" for s in ("Yes", "No", "Date to confirm")], "",
        "The timing notes are in provenance/phase2/timing.json. A missing date assessment on a screened-out record is outside scope. The target-date status is independent of approval.", "",
        "## Annex D categories", "",
        "The destination must register each domain and category before import. Apply migration 006 after 005 for the two v5.1 additions.", "",
        "These source labels still need review." if questions else "All source category questions are resolved.", "",
        *[f"- {cid} · {q['Tier_2']}" for cid, q in questions.items()], "",
        "## Files", "",
        "Start with append-manifest.json for totals and identifiers. SHA256SUMS.json lists the size and digest of each other file. The country tables include 45 candidate fields and separate source metadata. Archives preserve source rows. The scripts/V51.md guide in the reviewer repository describes validation and testing.", "",
        "The migration, live database checks and installation of PDFs are separate operations. Extracting this ZIP cannot change a database. Use the separate date-only workflow for previously accepted actions."
    ]
    put("README.md", ("\n".join(readme)+"\n").encode())
    put("append-manifest.json", dict(package_format="water-compact-append-handoff-v2", batch_key=opts.batch_key,
        methodology_version="5.1", shared_candidate_headers=shared, countries=details, expected_table_deltas=totals,
        expected_added_review_actions=sum(timing.values()), expected_added_final_approved=0, timing_counts=timing))
    (opts.out / "SHA256SUMS.json").write_bytes(encode({"algorithm": "sha256", "files": files}))
    print(json.dumps({"counts": totals, "timing": timing, "taxonomy_review": sorted(questions)}, indent=2))


if __name__ == "__main__":
    main()
