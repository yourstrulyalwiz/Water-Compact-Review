-- Run explicitly after 004 on a development copy. No startup or build hook.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Extend only the 004 constraints. Keep all other checks (especially prefix
-- equality), existing grants, PKs, immutable triggers and dataset pointers.
DO $$
DECLARE
  item record;
  replacement text;
  old_codes constant text := 'KHM|SLE|JAM|COD|AGO|BOL|BDI|CIV|GIN|MOZ|SEN|TGO|UZB|ZMB';
  new_codes constant text := 'KAZ|COM|LAO|MWI|UGA|LBR|GMB|LSO|GAB|BEN|TZA';
  found_checks int := 0;
BEGIN
  IF NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema='compact_v5'
      AND table_name='import_batches' AND column_name='batch_key') THEN
    RAISE EXCEPTION 'Apply migration 004 first';
  END IF;
  FOR item IN
    SELECT conname, conrelid::regclass AS tbl, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype='c' AND conrelid IN
      ('compact_v5.documents'::regclass, 'compact_v5.candidate_baselines'::regclass,
       'compact_v5.reviewer_assignments'::regclass)
  LOOP
    IF item.def LIKE '%country_code = ANY (ARRAY[%' AND item.def LIKE '%''ZMB''%' THEN
      -- Preserve the entire older list, including any additional entries.
      SELECT replace(item.def, ']',
        string_agg(format(', %L::text', code), '' ORDER BY code) || ']') INTO replacement
      FROM unnest(string_to_array(new_codes, '|')) code;
    ELSIF item.def LIKE '%candidate_id ~ %' AND position(old_codes in item.def) > 0 THEN
      replacement := replace(item.def, old_codes || ')', old_codes || '|' || new_codes || ')');
    ELSE
      CONTINUE;
    END IF;
    found_checks := found_checks + 1;
    IF item.def LIKE '%KAZ%' THEN
      IF item.def NOT LIKE '%TZA%' THEN RAISE EXCEPTION 'Partial country migration'; END IF;
      CONTINUE;
    END IF;
    IF replacement = item.def THEN RAISE EXCEPTION 'Unexpected country constraint'; END IF;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s',
      item.tbl, item.conname, item.conname, replacement);
  END LOOP;
  IF found_checks <> 4 THEN RAISE EXCEPTION 'Expected all four 004 country constraints'; END IF;
END $$;

-- No defaults or backfills. NULL means no timing assessment, never a negative finding.
CREATE OR REPLACE FUNCTION compact_v5.valid_target_date(s text, d text, note text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN s IS NULL THEN d IS NULL AND note IS NULL
    WHEN note IS NULL OR note !~ '[^[:space:]]' THEN false
    WHEN s='Yes' THEN d IS NOT NULL AND d ~ '[^[:space:]]'
    WHEN s IN ('No', 'Date to confirm') THEN d IS NULL
    ELSE false
  END
$$;

ALTER TABLE compact_v5.candidate_baselines
  ADD COLUMN IF NOT EXISTS target_date_status text,
  ADD COLUMN IF NOT EXISTS target_date text,
  ADD COLUMN IF NOT EXISTS target_date_source text,
  ALTER COLUMN water_financing_relevance DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS v51_baseline_finance,
  DROP CONSTRAINT IF EXISTS v51_baseline_timing;
ALTER TABLE compact_v5.candidate_baselines
  ADD CONSTRAINT v51_baseline_finance CHECK
    (water_financing_relevance IS NOT NULL OR candidate_stream='High-confidence Non-reform'),
  ADD CONSTRAINT v51_baseline_timing CHECK
    (compact_v5.valid_target_date(target_date_status, target_date, target_date_source)
     AND (target_date_status IS NULL OR candidate_stream <> 'High-confidence Non-reform'));
ALTER TABLE compact_v5.candidate_assessments
  ALTER COLUMN water_financing_relevance DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS v51_assessment_finance;
ALTER TABLE compact_v5.candidate_assessments
  ADD CONSTRAINT v51_assessment_finance CHECK
    (water_financing_relevance IS NOT NULL OR candidate_stream='High-confidence Non-reform');

-- A timing correction never creates an assessment revision. Keeping the two
-- revision sequences independent preserves all decisions on the accepted text.
CREATE TABLE IF NOT EXISTS compact_v5.target_date_history (
  dataset_id text NOT NULL,
  candidate_id text NOT NULL,
  assessment_revision integer NOT NULL,
  timing_revision integer NOT NULL CHECK (timing_revision > 0),
  batch_id uuid NOT NULL,
  previous_status text,
  previous_date text,
  previous_source text,
  target_date_status text NOT NULL,
  target_date text,
  target_date_source text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by text NOT NULL CHECK (btrim(changed_by) <> ''),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  PRIMARY KEY (dataset_id, candidate_id, timing_revision),
  FOREIGN KEY (dataset_id, candidate_id, assessment_revision)
    REFERENCES compact_v5.candidate_assessments(dataset_id, candidate_id, assessment_revision),
  CHECK (compact_v5.valid_target_date(previous_status, previous_date, previous_source)),
  CHECK (compact_v5.valid_target_date(target_date_status, target_date, target_date_source))
);
DROP TRIGGER IF EXISTS target_date_history_immutable ON compact_v5.target_date_history;
CREATE TRIGGER target_date_history_immutable BEFORE UPDATE OR DELETE ON compact_v5.target_date_history
  FOR EACH ROW EXECUTE FUNCTION compact_v5.reject_source_baseline_mutation();

-- A later change in wording requires another timing assessment. Preserve dates
-- across unrelated changes, and never revive a previous Yes when a No clears it.
CREATE OR REPLACE VIEW compact_v5.current_target_dates AS
SELECT b.dataset_id, b.candidate_id, a.assessment_revision,
       coalesce(h.timing_revision, 0) AS timing_revision,
       CASE WHEN applicable THEN CASE WHEN h.timing_revision IS NULL
            THEN b.target_date_status ELSE h.target_date_status END END AS target_date_status,
       CASE WHEN applicable THEN CASE WHEN h.timing_revision IS NULL
            THEN b.target_date ELSE h.target_date END END AS target_date,
       CASE WHEN applicable THEN CASE WHEN h.timing_revision IS NULL
            THEN b.target_date_source ELSE h.target_date_source END END AS target_date_source
FROM compact_v5.candidate_baselines b
JOIN LATERAL (
  SELECT * FROM compact_v5.candidate_assessments a
  WHERE a.dataset_id=b.dataset_id AND a.candidate_id=b.candidate_id
  ORDER BY assessment_revision DESC LIMIT 1
) a ON true
LEFT JOIN LATERAL (
  SELECT * FROM compact_v5.target_date_history h
  WHERE h.dataset_id=b.dataset_id AND h.candidate_id=b.candidate_id
  ORDER BY timing_revision DESC LIMIT 1
) h ON true
JOIN compact_v5.candidate_assessments origin ON origin.dataset_id=b.dataset_id
  AND origin.candidate_id=b.candidate_id AND origin.assessment_revision=coalesce(h.assessment_revision, 1)
CROSS JOIN LATERAL (
  SELECT a.candidate_stream <> 'High-confidence Non-reform'
    AND a.reform_action_statement_english IS NOT DISTINCT FROM origin.reform_action_statement_english AS applicable
) validity;
COMMIT;
