-- Explicit, additive Annex D registration after 005. No startup or import hook.
-- Use the active dataset's existing Tier 1 codes. Never infer mappings from a ZIP.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  target text;
  item record;
BEGIN
  IF to_regclass('compact_v5.current_target_dates') IS NULL THEN
    RAISE EXCEPTION 'Apply migration 005 before 006';
  END IF;
  SELECT active_dataset_id INTO target FROM compact_v5.dataset_state WHERE singleton FOR SHARE;
  IF target IS NULL THEN
    RAISE EXCEPTION 'No active compact dataset';
  END IF;

  LOCK TABLE compact_v5.taxonomy_categories IN SHARE ROW EXCLUSIVE MODE;
  FOR item IN
    SELECT * FROM (VALUES
      ('D03', '3. Sector Governance & Institutional Architecture',
       'National sector coordination platform'),
      ('D05', '5. Water Resources, Basin & Climate Risk Governance',
       'WASH emergency preparedness and response protocols')
    ) AS approved(code, domain_name, category)
  LOOP
    -- Both parent identities must match the baseline. Abort the entire pair
    -- of additions on a conflicting code, domain or prior registration.
    IF NOT EXISTS (
      SELECT FROM compact_v5.taxonomy_categories
      WHERE dataset_id = target AND tier1_code = item.code AND tier1_domain = item.domain_name
    ) OR EXISTS (
      SELECT FROM compact_v5.taxonomy_categories
      WHERE dataset_id = target AND (
        (tier1_code = item.code) <> (tier1_domain = item.domain_name)
        OR (lower(btrim(tier2_category)) = lower(item.category)
          AND (tier1_code, tier1_domain, tier2_category) <> (item.code, item.domain_name, item.category))
      )
    ) THEN
      RAISE EXCEPTION 'Missing or conflicting Annex D registration for %', item.code;
    END IF;

    INSERT INTO compact_v5.taxonomy_categories
      (dataset_id, tier1_code, tier1_domain, tier2_category, list_status, methodology_version)
    VALUES
      (target, item.code, item.domain_name, item.category, 'Non-exhaustive source taxonomy', '5.1')
    ON CONFLICT (dataset_id, tier1_code, tier1_domain, tier2_category) DO NOTHING;
  END LOOP;
END
$$;

COMMIT;
