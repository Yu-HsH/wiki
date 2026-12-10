// Emit a rollback-only supplement for the disposable CI socket. Run against
// the installed function in each of DB77 / DB78 / rollback DB79, separately.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const fixture = readFileSync('supabase/tests/group_items_s5_free_wiki.sql', 'utf8');
assert.equal(createHash('sha256').update(fixture).digest('hex'),
  'b0c88311f7f7bd3aecc9188527210bcd75585741b56abe79d5b10a31775f2d3c');
const marker = "  assert cardinality(ink_product_engine.ink_s5_lost_link_candidates_v1(m,clock_timestamp()))=0,";
const parts = fixture.split(marker);
assert.equal(parts.length, 2);
assert.ok(parts[0].startsWith('BEGIN;\n'));
const prelude = parts[0].replace('BEGIN;\n', `BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
SET LOCAL plpgsql.check_asserts=on;
DO $guard$ BEGIN
  IF current_database()<>'postgres' OR current_user<>'postgres' OR session_user<>current_user
     OR inet_server_addr() IS NOT NULL OR current_setting('server_version')<>'17.6'
     OR current_setting('session_replication_role')<>'origin' THEN
    RAISE EXCEPTION 'S5_EDGE_LOCAL_SOCKET_REQUIRED';
  END IF;
END $guard$;
`);
process.stdout.write(prelude + `
  DECLARE
    at_time timestamptz := clock_timestamp();
    snap1 uuid; snap2 uuid; product1 uuid; product2 uuid;
    violation_name text;
  BEGIN
    IF ink_product_engine.ink_s5_lost_link_candidates_v1(m,at_time)
         IS DISTINCT FROM ARRAY[]::text[] THEN
      RAISE EXCEPTION 'S5_EDGE_EXPECTED_COLD';
    END IF;
    -- A different ordinal must not allow a second edge to the same page.
    BEGIN
      INSERT INTO public.wiki_snapshot_links(snapshot_id,target_page_id,target_title_snapshot,ordinal)
        VALUES(ink_product.s5_wiki_public_id_v1(a.id),'98830003','검증 자유 링크',1);
      RAISE EXCEPTION 'S5_EDGE_DUPLICATE_ACCEPTED';
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS violation_name = CONSTRAINT_NAME;
      IF violation_name IS DISTINCT FROM 'wiki_snapshot_links_pkey' THEN RAISE; END IF;
    END;
    INSERT INTO public.wiki_page_snapshots(page_id,revision_id,canonical_title_snapshot)
      VALUES('98830003','988300031','검증 자유 링크') RETURNING id INTO snap1;
    INSERT INTO public.wiki_page_snapshots(page_id,revision_id,canonical_title_snapshot)
      VALUES('98830003','988300032','검증 자유 링크') RETURNING id INTO snap2;
    product1 := ink_product.import_free_wiki_snapshot_v1(snap1);
    product2 := ink_product.import_free_wiki_snapshot_v1(snap2);
    IF product1 IS NULL OR product2 IS NULL OR product1=product2 THEN
      RAISE EXCEPTION 'S5_EDGE_IMPORT_FAILED';
    END IF;
    IF ink_product.pin_free_wiki_page_v1(r.id,product1) IS DISTINCT FROM product1 THEN
      RAISE EXCEPTION 'S5_EDGE_FIRST_PIN_FAILED';
    END IF;
    IF ink_product.pin_free_wiki_page_v1(r.id,product2) IS DISTINCT FROM product1 THEN
      RAISE EXCEPTION 'S5_EDGE_REPIN_CHANGED';
    END IF;
    -- Synthetic goal override matching the page but not its pinned revision.
    UPDATE ink_product.rooms SET selected_goal_snapshot_id=product2 WHERE id=r.id;
    IF NOT FOUND OR ink_product.course_is_goal(sid,'98830003','988300031') IS DISTINCT FROM false
       OR ink_product.course_is_goal(sid,'98830003','988300032') IS DISTINCT FROM true
       OR ink_product_engine.ink_s5_lost_link_candidates_v1(m,at_time)
            IS DISTINCT FROM ARRAY['98830003']::text[] THEN
      RAISE EXCEPTION 'S5_EDGE_REVISION_MISMATCH_MUST_KEEP_DESTINATION';
    END IF;
    UPDATE ink_product.rooms SET selected_goal_snapshot_id=product1 WHERE id=r.id;
    IF NOT FOUND OR ink_product.course_is_goal(sid,'98830003','988300031') IS DISTINCT FROM true
       OR ink_product_engine.ink_s5_lost_link_candidates_v1(m,at_time)
            IS DISTINCT FROM ARRAY[]::text[] THEN
      RAISE EXCEPTION 'S5_EDGE_REVISION_MATCH_MUST_EXCLUDE_DESTINATION';
    END IF;
  END;
END
$qa$;
RESET ROLE;
SELECT extensions.pass('S5 cold, duplicate PK rejection, stable pin and goal revision boundary');
SELECT * FROM extensions.finish();
ROLLBACK;
SELECT 'S5_ROULETTE_EDGE_ROLLBACK_OK';
`);
