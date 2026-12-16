#!/usr/bin/env python3
"""Build exact, reviewed DB78 forward/reverse definitions without a database.

Input is a source-only snapshot from read-only production catalog queries. Each
derived body is pinned to its already measured PostgreSQL 17.6 definition hash.
Historical local-only experiment files are read, never edited or weakened.
"""
from __future__ import annotations
import copy
import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'server-proposals/s5-memory-latency-release-20261216'
BASELINE = OUT / 'source-baseline.json'
SOURCE_COMMIT = '51832f29c2c443380fc94a0b61048998d5123dfc'
FORWARD_NAME = '20261216124839_s5_memory_latency_release_v1.sql'
REVERSE_NAME = '20261216124842_restore_s5_memory_latency_db78_v1.sql'
HISTORY_78 = '949489aefd53b986f83e0ad3196f10244f0a5295e1a886fa6de481842d0a0ac5'

def sha(s: str | bytes) -> str:
    return hashlib.sha256(s.encode() if isinstance(s, str) else s).hexdigest()

def read(path: str) -> str:
    return (ROOT / path).read_bytes().decode('utf-8')

def once(s: str, before: str, after: str) -> str:
    assert s.count(before) == 1, f'unique source anchor required: {before[:90]!r}'
    return s.replace(before, after)

def dollar(s: str, tag: str) -> str:
    marker = '$' + tag + '$'
    return s.split(marker)[1]

def body(definition: str) -> str:
    return dollar(definition, 'function')

def checked(value: str, expected: str, label: str) -> str:
    actual = sha(value)
    assert actual == expected, f'{label}: {actual} != {expected}'
    return value

def sql_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"

def json_literal(value: object) -> str:
    return sql_literal(json.dumps(value, ensure_ascii=False, separators=(',', ':'))) + '::jsonb'

def compact_record(x: dict) -> dict:
    return {k: copy.deepcopy(x[k]) for k in ('signature', 'sha256', 'contract')}

baseline = json.loads(BASELINE.read_text())
assert baseline['sourceCommit'] == SOURCE_COMMIT
assert len(baseline['targets']) == 12 and len(baseline['dependencies']) == 45
assert baseline['baselineHistorySha256'] == HISTORY_78
versions = baseline['baselineHistoryVersions']
assert len(versions) == 78 and sha('\n'.join(versions)) == HISTORY_78
assert baseline['ownerMemberships'] == [{'set': False, 'role': 'ink_product_owner', 'admin': True,
    'member': 'postgres', 'grantor': 'supabase_admin', 'inherit': False}]
targets = {x['signature']: copy.deepcopy(x) for x in baseline['targets']}
deps = {x['signature']: copy.deepcopy(x) for x in baseline['dependencies']}
for x in [*targets.values(), *deps.values()]:
    if x.get('definition'):
        checked(x['definition'], x['sha256'], x['signature'])

source_paths = [
    'server-proposals/s5-integration-20261213/01-state.sql',
    'server-proposals/s5-integration-20261213/02-trap.sql',
    'scripts/s5-load-end-http.mjs',
    'server-proposals/s5-integration-20261213/03-state-forced-frame.sql',
    'server-proposals/s5-roulette-light-20261215/01-single-pass.sql',
    'server-proposals/s5-roulette-light-20261215/03-shared-dispatch.sql',
    'server-proposals/s5-roulette-light-20261215/04-readonly-candidates.sql',
    'server-proposals/s5-roulette-light-20261215/05-shared-sql-helpers.sql',
]
source_hashes = dict(zip(source_paths, [
    'a2f1abe59db64a4527cf12e4a47580b7c686068faaba35ad1bfeac08bfee518d',
    'cd2b2c55f694140338cb394b04e2a6a73783299ec3f20f6ee464719b5b0700ed',
    '7d0f7981c556188993e7ad3a7cb37d35980fcc071c8b483c99a1f0c3c14610fe',
    'a887b898c7c52c156f5f3a0eb16a43b3276c051e3ad6904d9bc39bb062c8d1db',
    '32288031327be644c813f27d884a668f601c0ba93ba102e69460d9a82a82a4e3',
    '890f0d9a02bc0922a4ec12aaa6e52b31154f3ca2494f9cd6ff2e022e1a1289d9',
    '06390efc888b19b1c1c6308d800bf1c939d7955e4a6f1d940b204c147d074209',
    'c865779b86396294471058d1825684e6b0a66702b706c0f71b7afc8efcb2a64b',
]))
sources = {p: read(p) for p in source_paths}
for path, value in sources.items():
    checked(value, source_hashes[path], path)
state, trap, terminal, forced, single, core, readonly, shared_sql = [sources[p] for p in source_paths]

reader_sig = 'ink_product.read_match_state_v1_grant(uuid,uuid)'
wrapper_sig = 'public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'
auto_execute_sig = 'ink_product_engine.ink_s5_phase1_auto_execute_v1(ink_product_engine.ink_members_v1,text,uuid,uuid,integer,timestamptz)'
trap_sig = 'ink_product_engine.ink_s5_phase2_trap_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)'
trap_list_sig = 'ink_product_engine.ink_s4_trap_choices_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)'
grant_sig = 'ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)'
roulette_sig = 'ink_product_engine.ink_s5_phase1_roulette_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)'
manual_sig = 'ink_product_engine.ink_s4_dispatch_v1_grant(uuid,uuid,jsonb,text,uuid,text,jsonb)'
auto_dispatch_sig = 'ink_product_engine.ink_s5_phase1_auto_dispatch_v1(timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)'
candidates_sig = 'ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)'
helper_sigs = [
    'ink_product_engine.s5_ci_first_trap_option_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)',
    'ink_product_engine.s5_ci_roulette_apply_once_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text)',
    'ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)',
    'ink_product_engine.s5_ci_auto_readonly_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)',
]
final = copy.deepcopy(targets)
helpers: dict[str, dict] = {}

def set_definition(sig: str, definition: str, expected: str) -> None:
    checked(definition, expected, sig)
    final[sig]['definition'] = definition
    final[sig]['sha256'] = expected

def add_helper(sig: str, definition: str, expected: str, template: dict, *, identity: str | None = None, names: list | None = None) -> None:
    checked(definition, expected, sig)
    c = copy.deepcopy(template['contract'])
    c.update(securityDefiner=False,
             acl='{ink_product_owner=X/ink_product_owner}', clientExecute={'anon': False, 'authenticated': False, 'service_role': False})
    if identity is not None:
        c['identityArguments'] = identity
    if names is not None:
        c['argNames'] = names
    helpers[sig] = {'signature': sig, 'definition': definition, 'sha256': expected, 'contract': c}

# State projection: original -> aligned -> terminal-compatible -> forced frame.
r = once(targets[reader_sig]['definition'], 'DECLARE r ink_product.rooms;', 'DECLARE aligned record; r ink_product.rooms;')
r = once(r, dollar(state, 'read0'), dollar(state, 'read1'))
checked(r, 'd06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c', 'state aligned')
terminal_result = subprocess.run(['node', '--input-type=module', '-e',
    "import fs from 'node:fs'; import {candidate} from './scripts/s5-load-end-http.mjs'; const v=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(JSON.stringify(candidate(...v)));"],
    cwd=ROOT, input=json.dumps([r, targets[wrapper_sig]['definition']]), text=True, capture_output=True, check=True)
r, w = json.loads(terminal_result.stdout)
checked(r, '8abbd55b486879ea81f27d6695403fc59f21c83972b0c5bdae52414aed994979', 'terminal reader')
set_definition(wrapper_sig, w, '2185dee26057dd577cc3e53d329f6da7ed1e9b4178251ded475bb1f986ff6e59')
r = once(r, '  SELECT ws AS wiki, current_member.progress_version AS progress,',
         '  SELECT ws AS wiki, current_member.progress_version AS progress,\n    engine_member AS member,')
r = once(r, '    JOIN ink_product.wiki_snapshots ws ON ws.id=current_member.snapshot_id', dollar(forced, 'join'))
r = once(r, '  s:=aligned.wiki;', '  s:=aligned.wiki;\n  e:=aligned.member;')
guards = forced.split('$guard$')
r = once(r, guards[1], guards[3])
r = once(r, '    SELECT * INTO STRICT e FROM ink_product_engine.ink_members_v1 WHERE session_id=r.session_id AND user_id=p_actor;',
         '    -- S5_FORCED_FRAME_V1: keep the member captured with b and wiki.')
set_definition(reader_sig, r, '0f229c06585779212620ab0fe9490e818a9f03e2eee92d23ff87a9e453c7365f')

# Trap first-choice helper remains equivalent to the already tested temporary
# same-time-grant path. Manual/previous-window token fallback remains intact.
t = once(deps[trap_list_sig]['definition'], 'ink_product_engine.ink_s4_trap_choices_v1(', 'ink_product_engine.s5_ci_first_trap_option_v1(')
t = once(t, 'CROSS JOIN LATERAL ink_product.course_exits(p_session,m.current_page_id,m.current_revision_id) link(destination)',
         'CROSS JOIN LATERAL (SELECT x.destination FROM ink_product.course_exits(p_session,m.current_page_id,m.current_revision_id) AS x(destination) ORDER BY x.destination LIMIT 1) link(destination)')
add_helper(helper_sigs[0], t, 'b2a8ece60f40a73e0108a71415818fa35bbb6bae3229c2312bfadb4ae7695043', deps[trap_list_sig])
a = once(targets[auto_execute_sig]['definition'], 'options:=ink_product_engine.ink_s4_trap_choices_v1(', 'options:=ink_product_engine.s5_ci_first_trap_option_v1(')
set_definition(auto_execute_sig, a, 'dc03ac0b778787b1784e812dc91eeb4ad24faece4547128e877f4acc7069f044')
t = targets[trap_sig]['definition']
t = once(t, '  v_options := ink_product_engine.ink_s4_trap_choices_v1(', dollar(trap, 'prefix').replace('\n', '\r\n') + '  v_options := ink_product_engine.ink_s4_trap_choices_v1(')
t = once(t, '  IF v_destination IS NULL THEN RETURN', '  END IF;\r\n  IF v_destination IS NULL THEN RETURN')
set_definition(trap_sig, t, '3685feedc61f2ea1e7e0d75619a1a7fd06688b42268d351478e578ab8c746855')

# A: preserve the measured pg_get_functiondef bytes, including existing response
# fields. No test clock, random override or original-rule mutation is installed.
a = once(deps[roulette_sig]['definition'], 'ink_product_engine.ink_s5_phase1_roulette_v1(', 'ink_product_engine.s5_ci_roulette_apply_once_v1(')
a = once(a, ', p_apply boolean)', ')')
start = a.index(' IF NOT p_apply THEN\r\n')
end = a.index(" success:=ink_product_engine.ink_s5_draw_v1(p_session,p_receipt,'roulette:outcome',10000)<5000;\r\n")
assert end > start
a = a[:start] + a[end:]
a = once(a, "RAISE EXCEPTION 'ROULETTE_NO_EXECUTABLE_AUTO_EFFECT';", "RAISE EXCEPTION USING ERRCODE='P1A03',MESSAGE='NO_SAFE_AUTO_PLAN';")
a = once(a, "RAISE EXCEPTION 'AUTO_ELIGIBILITY_CHANGED';", "RAISE EXCEPTION USING ERRCODE='P1A03',MESSAGE='AUTO_PLAN_CHANGED';")
add_helper(helper_sigs[1], a, '4674c8218268a326ee0a1626c0c21854d009ff56fed667750f2d259694beae67', deps[roulette_sig],
    identity=deps[roulette_sig]['contract']['identityArguments'].removesuffix(', p_apply boolean'), names=deps[roulette_sig]['contract']['argNames'][:-1])
a = once(targets[grant_sig]['definition'], "  IF p_operation='enhancement' THEN", dollar(single, 'single_pass_prefix').replace('\n', '\r\n') + "  IF p_operation='enhancement' THEN")
set_definition(grant_sig, a, 'a2b92cce72eeab34da423492e64346c93e5c45354e7d7f1c1c853db930050ac5')

# C: derive the same shared body from the two reviewed entry points.
manual_def, auto_def = targets[manual_sig]['definition'], targets[auto_dispatch_sig]['definition']
manual_body, auto_body = body(manual_def), body(auto_def)
manual_nl = '\r\n' if '\r\n' in manual_body else '\n'
auto_nl = '\r\n' if '\r\n' in auto_body else '\n'
cb = manual_body.replace('\r\n', '\n')
cb = once(cb, dollar(core, 'start_anchor'), 'BEGIN\n' + dollar(core, 'admission_branch') + '  IF p_session IS NULL')
for old, new in [('manual_clock', 'clock_branch'), ('manual_label', 'shared_label'), ('manual_operations', 'operations_branch')]:
    cb = once(cb, dollar(core, old), dollar(core, new))
cb = once(cb, dollar(core, 'order_anchor'), dollar(core, 'order_branch') + dollar(core, 'order_anchor'))
cb = once(cb, dollar(core, 'manual_reward'), dollar(core, 'reward_branch'))
checked(cb, 'd960e71ab7c85e5c8853874ecbe8cf81d8422da0d87ed3f81dd20402b6ec9719', 'C shared body')
cd = once(manual_def, manual_body, cb.replace('\n', manual_nl))
cd = once(cd, 'ink_product_engine.ink_s4_dispatch_v1_grant(',
          'ink_product_engine.s5_ci_dispatch_core_v1(p_automatic boolean, p_parent_at timestamp with time zone, ')
add_helper(helper_sigs[2], cd, 'd3886766d7e9a12991989ee83c1b65448281d709596a2dd8331e2baa35a9b321', targets[manual_sig],
    identity='p_automatic boolean, p_parent_at timestamp with time zone, ' + targets[manual_sig]['contract']['identityArguments'],
    names=['p_automatic', 'p_parent_at'] + targets[manual_sig]['contract']['argNames'])
set_definition(manual_sig, once(manual_def, manual_body, dollar(core, 'manual_wrapper').replace('\n', manual_nl)),
    'a93c357ee90019ebb0834f2aa864b1bcef06e25f5f8aeb902ed0f3217e358bd5')
set_definition(auto_dispatch_sig, once(auto_def, auto_body, dollar(core, 'auto_wrapper').replace('\n', auto_nl)),
    '188338d11a9c0391cb64dea2be0b3edd1854d584a4e6d35512edb01ab1c09c41')

# D: only known safe decisions bypass the original rollback probes.
d = targets[candidates_sig]['definition']
db = body(d)
dn = '\r\n' if '\r\n' in db else '\n'
set_definition(candidates_sig, once(d, db, dollar(readonly, 'candidate_body').replace('\n', dn)),
    'a34a6a41913cedc62b8623292ac98f100d9e8bca4068d542116055349dc946de')
dh = once(d, 'ink_product_engine.ink_s5_phase1_auto_candidates_v1(', 'ink_product_engine.s5_ci_auto_readonly_v1(')
dh = once(dh, db, dollar(readonly, 'readonly_body'))
add_helper(helper_sigs[3], dh, 'c54439ef949a274182c29e837ea30a197c98290cfb4d5b9789fe2649ca2bd76f', targets[candidates_sig])

# E: four scalar policy functions; identical metadata except prolang/prosrc.
e_hashes = {
    'ink_s5_enabled_v1': '6b7baf082d27c60dd38dc10f28ad7d12f1298ccb8e426f568a9c9f3ea18881c8',
    'ink_s5_phase1_enabled_v1': 'a459b3ee48ad7747fa172f507a2783474b9c084161d875444fae53db5ed3ae50',
    'ink_s5_phase2_enabled_v1': '2064f8a5536d97c71eddb9369cfdd9b1f59c71904a7dfeb2387ee3c4b8d0dabf',
    'ink_s5_phase3_enabled_v1': '84493193e23bcb23dab8ea28b2fdce7f76e0a7c019d5a4f250e904c5348f57b2',
}
policy_sigs = []
for name, expected in e_hashes.items():
    sig = f'ink_product_engine.{name}(uuid)'
    definition = targets[sig]['definition']
    old = body(definition)
    normalized = old.replace('\r\n', '\n').strip(' \t\r\n;')
    new = '\nBEGIN\n  RETURN (\n' + normalized.replace('p_session', '$1') + '\n  );\nEND;\n'
    ed = once(once(definition, old, new), ' LANGUAGE sql\n', ' LANGUAGE plpgsql\n')
    set_definition(sig, ed, expected)
    final[sig]['contract']['language'] = 'plpgsql'
    policy_sigs.append(sig)

# D's original-source guards are also applied to the derived installation
# sequence. E occurs later and is deliberately excluded from this intermediate.
intermediate = {**deps, **targets, **final, **helpers}
for sig in policy_sigs:
    intermediate[sig] = targets[sig]
intermediate[candidates_sig] = targets[candidates_sig]
for sig, expected in re.findall(r"\('([^']+)',\s*'([0-9a-f]{64})'\)", readonly):
    x = intermediate[sig]
    # The first 36 entries are normalized prosrc; the final five pin full def.
    full_hash = x['sha256']
    normalized_hash = sha(body(x['definition']).replace('\r\n', '\n')) if x.get('definition') else x.get('normalizedBodySha256')
    assert expected in (full_hash, normalized_hash), f'D dependency drift {sig}'

assert len(final) == 12 and len(helpers) == 4
expected_before = {**{sig: compact_record(x) for sig, x in deps.items()}, **{sig: compact_record(x) for sig, x in targets.items()}}
expected_after = {**expected_before, **{sig: compact_record(x) for sig, x in final.items()}, **{sig: compact_record(x) for sig, x in helpers.items()}}

def contract_sql(alias: str = 'p') -> str:
    p = alias
    return f"""jsonb_build_object(
      'owner',pg_get_userbyid({p}.proowner),'language',l.lanname,
      'identityArguments',pg_get_function_identity_arguments({p}.oid),
      'result',pg_get_function_result({p}.oid),'acl',{p}.proacl::text,
      'kind',{p}.prokind,'securityDefiner',{p}.prosecdef,'volatility',{p}.provolatile,
      'strict',{p}.proisstrict,'leakproof',{p}.proleakproof,'parallel',{p}.proparallel,
      'cost',{p}.procost,'rows',{p}.prorows,'config',to_jsonb({p}.proconfig),
      'argNames',to_jsonb({p}.proargnames),'argumentDefaults',{p}.pronargdefaults,
      'variadic',{p}.provariadic::text,'returnsSet',{p}.proretset,
      'clientExecute',jsonb_build_object(
        'anon',has_function_privilege('anon',{p}.oid,'execute'),
        'authenticated',has_function_privilege('authenticated',{p}.oid,'execute'),
        'service_role',has_function_privilege('service_role',{p}.oid,'execute')))"""

def history_record(v: list[str]) -> dict:
    return {'versions': v, 'count': len(v), 'last': v[-1], 'sha256': sha('\n'.join(v))}

histories = {
    'baseline': history_record(versions),
    'installed': history_record(versions + [FORWARD_NAME.split('_')[0]]),
    'restored': history_record(versions + [FORWARD_NAME.split('_')[0], REVERSE_NAME.split('_')[0]]),
}
trigger_tables = [
    'ink_grants_v1','ink_members_v1','ink_sessions_v1','ink_attack_roots_v1',
    'ink_attack_children_v1','ink_s5_lost_link_frames_v1','ink_rights_v1',
    'ink_s3_presence_v1','ink_receipts_v1','ink_consumptions_v1','ink_s5_phase1_auto_v1',
]
trigger_query = """(SELECT coalesce(jsonb_agg(jsonb_build_object(
      'schema',n.nspname,'table',c.relname,'name',t.tgname,'enabled',t.tgenabled,
      'definition',pg_get_triggerdef(t.oid)) ORDER BY n.nspname,c.relname,t.tgname),'[]'::jsonb)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname='ink_product_engine'
      AND c.relname=ANY(ARRAY[""" + ','.join(map(sql_literal, trigger_tables)) + ']::text[]))'
catalog_query = """(SELECT jsonb_object_agg(p.oid::text,to_jsonb(p))
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prokind='f' AND n.nspname IN ('public','ink_product','ink_product_engine','ink_product_events'))"""
memberships_query = '(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.oid) FROM pg_auth_members m)'
schemas_query = "(SELECT jsonb_agg(to_jsonb(n) ORDER BY n.oid) FROM pg_namespace n WHERE nspname IN ('public','ink_product','ink_product_engine','ink_product_events'))"
roles_query = "(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM pg_roles r)"

def inspect_expected(expected: dict[str, dict], stage: str) -> str:
    return f"""
  FOR v_expected IN SELECT value FROM jsonb_array_elements({json_literal(list(expected.values()))}) LOOP
    v_oid := to_regprocedure(v_expected->>'signature');
    IF v_oid IS NULL THEN RAISE EXCEPTION 'S5_RELEASE_{stage}_MISSING: %',v_expected->>'signature'; END IF;
    SELECT encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
      {contract_sql()}
      INTO STRICT v_sha,v_contract FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=v_oid;
    IF v_sha IS DISTINCT FROM v_expected->>'sha256'
       OR v_contract IS DISTINCT FROM v_expected->'contract'
    THEN RAISE EXCEPTION 'S5_RELEASE_{stage}_FUNCTION_DRIFT: %',v_expected->>'signature'; END IF;
  END LOOP;
"""

def make_sql(restore: bool) -> str:
    mode = 'RESTORE' if restore else 'APPLY'
    before, after = (expected_after, expected_before) if restore else (expected_before, expected_after)
    history = histories['installed' if restore else 'baseline']
    helper_names = [s.split('(',1)[0].split('.',1)[1] for s in helper_sigs]
    helpers_sql = ','.join(map(sql_literal, helper_sigs))
    names_sql = ','.join(map(sql_literal, helper_names))
    targets_sql = ','.join(map(sql_literal, list(targets)))
    policy_sql = ','.join(map(sql_literal, policy_sigs))
    header = f"""-- Wiki Race DB78 memory/latency selection, PostgreSQL 17.6.
-- {mode}: {'exact original function definitions and helper removal' if restore else 'state/trap/terminal/03 + A+C+D+E, auto retained'}.
-- Authored migration name comes from Supabase CLI 2.114.0 migration new.
-- One atomic DO statement; the migration executor owns the outer transaction.
-- No application-data DML, pool setting, game rule or migration-history DML.
-- Source/current DB78 definitions were read-only verified 2026-12-16 KST.
-- Historical experiment guards remain unchanged in their original files.
DO $s5_release_package$
DECLARE
  v_initial_role text := current_setting('role');
  v_initial_path text := current_setting('search_path');
  v_initial_memberships jsonb;
  v_initial_schemas jsonb;
  v_initial_roles jsonb;
  v_before_catalog jsonb;
  v_after_catalog jsonb;
  v_target_oids oid[];
  v_policy_oids oid[];
  v_helper_oids oid[];
  v_pair record;
  v_expected jsonb;
  v_oid oid;
  v_sha text;
  v_contract jsonb;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF current_database()<>'postgres' OR current_user<>'postgres' OR session_user<>'postgres'
     OR current_setting('server_version_num')<>'170006'
     OR current_setting('standard_conforming_strings')<>'on'
     OR current_setting('plan_cache_mode')<>'auto'
     OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='postgres' AND NOT rolsuper)
  THEN RAISE EXCEPTION 'S5_RELEASE_EXECUTOR_OR_VERSION_MISMATCH'; END IF;
  PERFORM set_config('search_path','',true);
  PERFORM set_config('lock_timeout','2s',true);
  PERFORM set_config('statement_timeout','30s',true);
  PERFORM pg_advisory_xact_lock(579812,3287);
  IF (SELECT count(*)={history['count']} AND max(version)={sql_literal(history['last'])}
      AND encode(sha256(convert_to(string_agg(version,E'\\n' ORDER BY version),'UTF8')),'hex')={sql_literal(history['sha256'])}
      FROM supabase_migrations.schema_migrations) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'S5_RELEASE_HISTORY_MISMATCH'; END IF;
  IF pg_has_role('postgres','ink_product_owner','USAGE') OR pg_has_role('postgres','ink_product_owner','SET')
     OR has_schema_privilege('postgres','ink_product','CREATE')
     OR has_schema_privilege('postgres','ink_product_engine','CREATE')
     OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ink_product_owner'
          AND NOT rolsuper AND NOT rolcanlogin AND NOT rolbypassrls)
     OR (SELECT count(*) FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member='postgres'::regrole)<>1
     OR NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member='postgres'::regrole AND grantor='supabase_admin'::regrole
          AND admin_option AND NOT inherit_option AND NOT set_option)
  THEN RAISE EXCEPTION 'S5_RELEASE_OWNER_CAPABILITY_BASELINE_MISMATCH'; END IF;
  -- Replacing an existing owned function also requires CREATE on its schema.
  -- The public wrapper is owner-only, but its owner deliberately lacks this
  -- capability at rest. Borrow only CREATE, never USAGE or client grants.
  IF has_schema_privilege('ink_product_owner','public','CREATE')
     OR NOT has_schema_privilege('ink_product_owner','public','USAGE')
     OR NOT has_schema_privilege('postgres','public','CREATE WITH GRANT OPTION')
  THEN RAISE EXCEPTION 'S5_RELEASE_PUBLIC_SCHEMA_CAPABILITY_BASELINE_MISMATCH'; END IF;
  IF {trigger_query} IS DISTINCT FROM {json_literal(baseline['triggers'])}
  THEN RAISE EXCEPTION 'S5_RELEASE_TRIGGER_DRIFT'; END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace
      AND p.proname=ANY(ARRAY[{names_sql}]::text[]))<>{4 if restore else 0}
  THEN RAISE EXCEPTION 'S5_RELEASE_HELPER_BASELINE_MISMATCH'; END IF;
"""
    guards = inspect_expected(before, 'BEFORE')
    capture = f"""
  SELECT array_agg(to_regprocedure(x)::oid) INTO v_target_oids FROM unnest(ARRAY[{targets_sql}]::text[]) x;
  SELECT array_agg(to_regprocedure(x)::oid) INTO v_policy_oids FROM unnest(ARRAY[{policy_sql}]::text[]) x;
  SELECT array_agg(to_regprocedure(x)::oid) INTO v_helper_oids FROM unnest(ARRAY[{helpers_sql}]::text[]) x;
  v_initial_memberships:={memberships_query};
  v_initial_schemas:={schemas_query};
  v_initial_roles:={roles_query};
  v_before_catalog:={catalog_query};
  GRANT ink_product_owner TO postgres WITH INHERIT FALSE GRANTED BY postgres;
  GRANT ink_product_owner TO postgres WITH SET TRUE GRANTED BY postgres;
  IF pg_has_role('postgres','ink_product_owner','USAGE')
     OR NOT pg_has_role('postgres','ink_product_owner','SET')
     OR NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member='postgres'::regrole AND grantor='postgres'::regrole
          AND NOT admin_option AND NOT inherit_option AND set_option)
  THEN RAISE EXCEPTION 'S5_RELEASE_SET_ONLY_REQUIRED'; END IF;
  GRANT CREATE ON SCHEMA public TO ink_product_owner;
  IF NOT has_schema_privilege('ink_product_owner','public','CREATE')
  THEN RAISE EXCEPTION 'S5_RELEASE_TEMPORARY_PUBLIC_CREATE_REQUIRED'; END IF;
  -- S5_RELEASE_PUBLIC_CREATE_READY: local rehearsal fault-injection anchor only.
  PERFORM set_config('role','ink_product_owner',true);
  IF current_user<>'ink_product_owner' OR session_user<>'postgres'
  THEN RAISE EXCEPTION 'S5_RELEASE_OWNER_CONTEXT_MISMATCH'; END IF;
"""
    changes = []
    if restore:
        for sig in reversed(list(targets)):
            definition = targets[sig]['definition']
            assert '$s5_static_definition$' not in definition
            changes.append(f'  EXECUTE $s5_static_definition${definition}$s5_static_definition$;')
        for sig in reversed(helper_sigs):
            changes.append('  EXECUTE ' + sql_literal('DROP FUNCTION ' + sig) + ';')
    else:
        # New functions are made owner-only before any changed entry point is
        # installed, and the whole statement commits atomically.
        for sig, x in helpers.items():
            definition = x['definition']
            assert '$s5_static_definition$' not in definition
            # SECURITY INVOKER is explicit in the executable text; PostgreSQL
            # omits this default in pg_get_functiondef, whose bytes are pinned.
            language = x['contract']['language']
            definition = once(definition, f' LANGUAGE {language}\n', f' LANGUAGE {language}\n SECURITY INVOKER\n')
            changes.append(f'  EXECUTE $s5_static_definition${definition}$s5_static_definition$;')
            changes.append('  EXECUTE ' + sql_literal('REVOKE ALL ON FUNCTION ' + sig + ' FROM PUBLIC, anon, authenticated, service_role') + ';')
        for sig, x in final.items():
            definition = x['definition']
            assert '$s5_static_definition$' not in definition
            changes.append(f'  EXECUTE $s5_static_definition${definition}$s5_static_definition$;')
    reset = f"""
  -- S5_RELEASE_OWNER_RESET: local rehearsal fault-injection anchor only.
  PERFORM set_config('role',v_initial_role,true);
  IF current_user<>'postgres' OR current_setting('role') IS DISTINCT FROM v_initial_role
  THEN RAISE EXCEPTION 'S5_RELEASE_RESET_FAILED'; END IF;
  REVOKE CREATE ON SCHEMA public FROM ink_product_owner;
  REVOKE ink_product_owner FROM postgres GRANTED BY postgres;
  IF {memberships_query} IS DISTINCT FROM v_initial_memberships
     OR {schemas_query} IS DISTINCT FROM v_initial_schemas
     OR {roles_query} IS DISTINCT FROM v_initial_roles
     OR pg_has_role('postgres','ink_product_owner','USAGE')
     OR pg_has_role('postgres','ink_product_owner','SET')
     OR has_schema_privilege('ink_product_owner','public','CREATE')
  THEN RAISE EXCEPTION 'S5_RELEASE_CAPABILITIES_NOT_RESTORED'; END IF;
"""
    post = inspect_expected(after, 'AFTER')
    post += f"""
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace
      AND p.proname=ANY(ARRAY[{names_sql}]::text[]))<>{0 if restore else 4}
  THEN RAISE EXCEPTION 'S5_RELEASE_HELPER_RESULT_MISMATCH'; END IF;
  v_after_catalog:={catalog_query};
  FOR v_pair IN SELECT key,value FROM jsonb_each(v_before_catalog) LOOP
    v_before:=v_pair.value;
    v_after:=v_after_catalog->v_pair.key;
    IF {str(restore).lower()} AND v_pair.key::oid=ANY(v_helper_oids) THEN
      IF v_after IS NOT NULL THEN RAISE EXCEPTION 'S5_RELEASE_HELPER_NOT_REMOVED'; END IF;
    ELSE
      IF v_after IS NULL THEN RAISE EXCEPTION 'S5_RELEASE_EXISTING_FUNCTION_REMOVED'; END IF;
      IF v_pair.key::oid=ANY(v_policy_oids) THEN
        v_before:=v_before-ARRAY['prosrc','prolang']; v_after:=v_after-ARRAY['prosrc','prolang'];
      ELSIF v_pair.key::oid=ANY(v_target_oids) THEN
        v_before:=v_before-'prosrc'; v_after:=v_after-'prosrc';
      END IF;
      IF v_before IS DISTINCT FROM v_after
      THEN RAISE EXCEPTION 'S5_RELEASE_UNEXPECTED_FUNCTION_CHANGE: %',v_pair.key; END IF;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM jsonb_each(v_after_catalog))<>(SELECT count(*) FROM jsonb_each(v_before_catalog)){('-4' if restore else '+4')}
  THEN RAISE EXCEPTION 'S5_RELEASE_UNEXPECTED_FUNCTION_COUNT'; END IF;
  IF {trigger_query} IS DISTINCT FROM {json_literal(baseline['triggers'])}
     OR (SELECT count(*)={history['count']} AND max(version)={sql_literal(history['last'])}
      AND encode(sha256(convert_to(string_agg(version,E'\\n' ORDER BY version),'UTF8')),'hex')={sql_literal(history['sha256'])}
      FROM supabase_migrations.schema_migrations) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'S5_RELEASE_HISTORY_OR_TRIGGER_MUTATION'; END IF;
  PERFORM set_config('search_path',v_initial_path,true);
  RAISE NOTICE 'S5_RELEASE_{mode}_OK definitions={12 if restore else 16} memberships_restored=true history_unchanged=true';
END
$s5_release_package$;
"""
    result = header + guards + capture + '\n'.join(changes) + reset + post
    assert result.count('-- S5_RELEASE_OWNER_RESET:') == 1
    return result

forward = make_sql(False)
reverse = make_sql(True)
for dirname, name, content in [('apply',FORWARD_NAME,forward),('rollback',REVERSE_NAME,reverse)]:
    path=OUT/dirname/name
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_bytes(content.encode('utf-8'))

payload = {
    'version': 1, 'packageId': 's5-memory-latency-release-v1',
    'postgresVersion': '17.6', 'sourceCommit': SOURCE_COMMIT,
    'planCacheMode': 'auto', 'poolDecision': 'held; no pool setting in this package',
    'frontend': 'unchanged main e16028f4fdf6ab328bd10c7b0c5484f618330054',
    'readOnlyBaselineProject': baseline['projectRef'],
    'history': histories,
    'sourceFiles': [{'path':p,'sha256':source_hashes[p]} for p in source_paths],
    'baselineSourceSha256': sha(BASELINE.read_bytes()),
    'functions': [{'signature':sig,'before':compact_record(targets[sig]),'after':compact_record(final[sig])} for sig in sorted(targets)],
    'helpers': [compact_record(helpers[sig]) for sig in helper_sigs],
    'dependencies': [compact_record(x) for x in baseline['dependencies']],
    'triggerTables': trigger_tables, 'triggers': baseline['triggers'],
    'ownerMemberships': baseline['ownerMemberships'],
    'publicSchemaCapability': {'ownerUsage':True,'ownerCreate':False,'postgresCreateGrant':True,
        'temporaryPrivilege':'CREATE','revokeBeforeCommit':True,'fullSchemaAclRestored':True},
    'artifacts': {
        'forward': {'path':'apply/'+FORWARD_NAME,'sha256':sha(forward),'bytes':len(forward.encode())},
        'reverse': {'path':'rollback/'+REVERSE_NAME,'sha256':sha(reverse),'bytes':len(reverse.encode())},
        'contractQuery': {'path':'contract-query.sql','sha256':sha(contract_sql()+'\n'),'bytes':len((contract_sql()+'\n').encode())},
    },
    'historicalRuntimeEvidence': {
        'run': 49726003161, 'cell': 'LE8F', 'sourceCommit': 'b54d29a2e1677c7942a70303647edd8197730e30',
        'artifactSha256': '9b16ed66d69a78e547f69d2b269aca6998ee5bcfaba60a8a950b84f0413d2b62',
        'scope': 'definition identity only; natural mixed-item gate remains held',
    },
}
# Content identity excludes only this self-referential field.
payload['packageSha256'] = sha(json.dumps(payload,sort_keys=True,separators=(',',':'),ensure_ascii=False))
(OUT/'manifest.json').write_text(json.dumps(payload,indent=2,ensure_ascii=False)+'\n')
(OUT/'contract-query.sql').write_text(contract_sql()+'\n')
print(json.dumps({'packageSha256':payload['packageSha256'],'manifestSha256':sha((OUT/'manifest.json').read_bytes()),
    'targets':len(final),'helpers':len(helpers),'dependencies':len(deps),'history':{k:v['sha256'] for k,v in histories.items()},
    'artifacts':payload['artifacts']},indent=2))
