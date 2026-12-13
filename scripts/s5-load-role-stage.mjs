// Generate SQL only. The caller supplies a fresh transaction, the local marker
// and ON_ERROR_STOP. Neither direction inserts a migration history row.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const pins = {
  '01-state': 'a2f1abe59db64a4527cf12e4a47580b7c686068faaba35ad1bfeac08bfee518d',
  '02-trap': 'cd2b2c55f694140338cb394b04e2a6a73783299ec3f20f6ee464719b5b0700ed',
  '92-restore-trap': '31f939ccae173684b4dbd5b11b2d3a14c27e3dd3970f81d54a9b87ada62c75de',
  '91-restore-state': '9560b10c5b097977112cf054001964056afc44f8a3a5cccc52ee77fcd2d6dfe4',
};
const source = Object.fromEntries(await Promise.all(Object.entries(pins).map(async ([name, sha]) => {
  const url = new URL('../server-proposals/s5-integration-20261213/' + name + '.sql', import.meta.url);
  const sql = await readFile(url, 'utf8');
  assert.equal(createHash('sha256').update(sql).digest('hex'), sha, name + ' source drift');
  assert.doesNotMatch(sql, /\$s5_role_(trial|stage)\$/);
  return [name, sql];
})));

// The owner cannot read migration history. Check it as postgres outside the
// owner block. Keep the reviewed routine body, digests and catalog checks.
function stateUnderOwner(sql) {
  const start = "  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'";
  const end = "  THEN RAISE EXCEPTION 'S5_ALIGNED_FRAME_EXPECTED_ISOLATED_DB78'; END IF;";
  assert.equal(sql.split(start).length, 2);
  assert.equal(sql.split(end).length, 2);
  assert.ok(sql.indexOf(start) < sql.indexOf(end));
  return sql.slice(0, sql.indexOf(start)) + `  IF inet_server_addr() IS NOT NULL
    OR current_setting('app.s5_trial',true) IS DISTINCT FROM 'isolated'
    OR current_user<>'ink_product_owner' OR session_user<>'postgres'
` + sql.slice(sql.indexOf(end));
}

const historyGuard = `(SELECT count(*)=78 AND max(version)='20261210160548'
        AND encode(sha256(convert_to(string_agg(version,E'\\n' ORDER BY version),'UTF8')),'hex')
          ='949489aefd53b986f83e0ad3196f10244f0a5295e1a886fa6de481842d0a0ac5'
        FROM supabase_migrations.schema_migrations) IS DISTINCT FROM true`;
const roles = '(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.oid) FROM pg_catalog.pg_auth_members m)';
const unexpectedRights = `pg_has_role(current_user,'ink_product_owner','USAGE')
     OR pg_has_role(current_user,'ink_product_owner','SET')
     OR has_schema_privilege(current_user,'ink_product_engine','CREATE')
     OR has_schema_privilege(current_user,'ink_product','CREATE')`;

export function generateRoleTrial({restore}) {
  assert.equal(typeof restore, 'boolean');
  const changes = restore
    ? [source['92-restore-trap'], stateUnderOwner(source['91-restore-state'])]
    : [stateUnderOwner(source['01-state']), source['02-trap']];
  // Nested DO commands run as the owner, with no need for inherited schema
  // privileges. A failure aborts the whole statement including both grants.
  const stages = changes.map(s => '  EXECUTE $s5_role_stage$\n' + s + '$s5_role_stage$;').join('\n');
  return `DO $s5_role_trial$
DECLARE
  trial_memberships jsonb;
  initial_role text := current_setting('role');
  initial_path text := current_setting('search_path');
BEGIN
  IF current_setting('app.s5_trial',true) IS DISTINCT FROM 'isolated'
     OR inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR session_user<>'postgres' OR current_user<>'postgres'
     OR current_setting('server_version')<>'17.6'
     OR current_setting('standard_conforming_strings')<>'on'
     OR NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname=current_user AND NOT rolsuper)
  THEN RAISE EXCEPTION 'S5_ROLE_TRIAL_LOCAL_POSTGRES_ONLY'; END IF;

  PERFORM pg_catalog.set_config('search_path','',true);
  IF ${historyGuard}
  THEN RAISE EXCEPTION 'S5_ROLE_TRIAL_EXPECTED_DB78'; END IF;
  IF ${unexpectedRights}
     OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ink_product_owner'
          AND NOT rolsuper AND NOT rolcanlogin AND NOT rolbypassrls)
     OR NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member=current_user::regrole AND grantor='supabase_admin'::regrole
          AND admin_option AND NOT set_option AND NOT inherit_option)
     OR (SELECT count(*) FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member=current_user::regrole)<>1
  THEN RAISE EXCEPTION 'S5_ROLE_TRIAL_BASELINE_MISMATCH'; END IF;
  trial_memberships := ${roles};

  GRANT ink_product_owner TO postgres WITH INHERIT FALSE GRANTED BY postgres;
  GRANT ink_product_owner TO postgres WITH SET TRUE GRANTED BY postgres;
  IF pg_has_role(current_user,'ink_product_owner','USAGE')
     OR NOT pg_has_role(current_user,'ink_product_owner','SET')
     OR NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member='postgres'::regrole AND grantor='postgres'::regrole
          AND NOT admin_option AND NOT inherit_option AND set_option)
  THEN RAISE EXCEPTION 'S5_ROLE_TRIAL_SET_ONLY_REQUIRED'; END IF;

  PERFORM set_config('role','ink_product_owner',true);
  IF current_user<>'ink_product_owner' OR session_user<>'postgres'
  THEN RAISE EXCEPTION 'S5_ROLE_TRIAL_OWNER_MISMATCH'; END IF;
${stages}
  PERFORM set_config('role',initial_role,true);
  IF current_user<>'postgres' OR current_setting('role') IS DISTINCT FROM initial_role
  THEN RAISE EXCEPTION 'S5_ROLE_TRIAL_RESET_FAILED'; END IF;

  REVOKE ink_product_owner FROM postgres GRANTED BY postgres;
  IF trial_memberships IS DISTINCT FROM ${roles} OR ${unexpectedRights}
     OR ${historyGuard}
  THEN RAISE EXCEPTION 'S5_ROLE_TRIAL_RESTORATION_FAILED'; END IF;
  PERFORM set_config('search_path',initial_path,true);
  RAISE NOTICE 'S5_ROLE_TRIAL_${restore ? 'RESTORE' : 'APPLY'}_OK history=78 memberships_restored=true';
END
$s5_role_trial$;
`;
}
