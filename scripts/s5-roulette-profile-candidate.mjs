// One-function local-only experiment. No migration, public RPC or rules changes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export const LOST_LINK_SIGNATURE = 'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamp with time zone)';
export const LOST_LINK_ORIGINAL_SHA256 = 'f804f02aa1c38567fb649ad1dcc70ebc4e49d607dd3547214084f51bbe2eed72';
export const LOST_LINK_CANDIDATE_SHA256 = 'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4';
export const LOST_LINK_CANDIDATE_BODY = '\n' + fs.readFileSync(new URL(
  '../server-proposals/s5-roulette-profile-20261210/review.sql', import.meta.url), 'utf8');

const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const hash = value => createHash('sha256').update(value).digest('hex');
const uuid = value => assert.match(value, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);

// Measured DB77 baseline 954064ba715d94f2d2da6b2114b7de994dab648a,
// 2026-12-10, focused baseline run 48483250773. These are pg_get_functiondef SHA256s.
export const LOST_LINK_DEPENDENCIES = Object.freeze([
  ['ink_product.course_document(uuid,text)', '401138c903da97a58aec437eb5133c18340b45174199bf761e260a7392062f41'],
  ['ink_product.course_exits(uuid,text,text)', '8dd6e0516ebb21484559a8ed86de482fb98cb77084fcfb9e76f97c30817dd535'],
  ['ink_product.course_is_goal(uuid,text,text)', 'd07fe14b6375207d8bceeb64a7684fc49d3e5607e58b2b0ec6347354572041de'],
  ['ink_product.s5_room_pages_v1(uuid)', '79f23a3f33847518f6b5e72592266a2cad2769a1ee4536acd2dd5be4f0ab4496'],
  ['ink_product_engine.ink_s4_censored_v1(uuid,ink_product_engine.ink_members_v1,text,timestamp with time zone)',
    '006d8a4acd4169fd51a65f5e945a0129b71704b2793efca1696c60b39e566f0e'],
]);

const uniqueKeys = [
  ['ink_product.rooms', 'rooms_pkey', 'p', ['id']],
  ['ink_product.rooms', 'rooms_session_id_key', 'u', ['session_id']],
  ['ink_product.wiki_course_pages', 'wiki_course_pages_pkey', 'p', ['binding', 'page_id']],
  ['ink_product.free_wiki_pages_v1', 'free_wiki_pages_v1_pkey', 'p', ['room_id', 'page_id']],
  ['ink_product.wiki_snapshots', 'wiki_snapshots_pkey', 'p', ['id']],
];

const captureSql = `SELECT jsonb_build_object('oid',p.oid::text,'definition',pg_get_functiondef(p.oid),
  'source',p.prosrc,'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
  'metadata',to_jsonb(p)-'prosrc','owner',pg_get_userbyid(p.proowner),'acl',p.proacl::text,
  'language',l.lanname,'config',p.proconfig,'securityDefiner',p.prosecdef,
  'strict',p.proisstrict,'leakproof',p.proleakproof,'volatility',p.provolatile,'parallel',p.proparallel)
  FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(${q(LOST_LINK_SIGNATURE)});`;

function guardSql(databaseUser, fixture) {
  const dependencies = LOST_LINK_DEPENDENCIES.map(([signature, sha]) => `(${q(signature)},${q(sha)})`).join(',\n');
  const constraints = uniqueKeys.map(([table, name, type, columns]) =>
    `(${q(table)},${q(name)},${q(type)},ARRAY[${columns.map(q).join(',')}]::text[])`).join(',\n');
  return `DO $lost_link_local_guard$
  DECLARE helper record; key_spec record;
  BEGIN
    IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
      OR inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
      OR current_setting('server_version')<>'17.6'
      OR current_setting('standard_conforming_strings')<>'on'
      OR current_user<>session_user OR session_user<>${q(databaseUser)}
      OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper)
      OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>77
      OR (SELECT max(version) FROM supabase_migrations.schema_migrations)<>'20261201094219'
      OR NOT EXISTS(SELECT FROM ink_product.rooms WHERE id=${q(fixture.room)}::uuid
        AND session_id=${q(fixture.session)}::uuid AND binding=${q(JSON.stringify(fixture.binding))}::jsonb)
    THEN RAISE EXCEPTION 'LOST_LINK_CANDIDATE_LOCAL_DB77_GUARD'; END IF;

    FOR helper IN SELECT * FROM (VALUES ${dependencies}) AS d(signature,sha256) LOOP
      IF to_regprocedure(helper.signature) IS NULL OR
        encode(sha256(convert_to(pg_get_functiondef(to_regprocedure(helper.signature)),'UTF8')),'hex')
          IS DISTINCT FROM helper.sha256
      THEN RAISE EXCEPTION 'LOST_LINK_CANDIDATE_DEPENDENCY_CHANGED: %',helper.signature; END IF;
    END LOOP;

    -- course_document is scalar SQL. The set join is equivalent only while a
    -- session has one room and each branch supplies at most one snapshot/page.
    FOR key_spec IN SELECT * FROM (VALUES ${constraints}) AS k(relation_name,constraint_name,kind,columns) LOOP
      IF NOT EXISTS(
        SELECT FROM pg_constraint c JOIN pg_index i ON i.indexrelid=c.conindid
        WHERE c.conrelid=to_regclass(key_spec.relation_name) AND c.conname=key_spec.constraint_name
          AND c.contype::text=key_spec.kind AND c.convalidated AND NOT c.condeferrable AND NOT c.condeferred
          AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive
          AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts=cardinality(key_spec.columns)
          AND (SELECT array_agg(a.attname::text ORDER BY u.ordinality)
            FROM unnest(c.conkey) WITH ORDINALITY u(attnum,ordinality)
            JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=u.attnum
            WHERE NOT a.attisdropped)=key_spec.columns)
      THEN RAISE EXCEPTION 'LOST_LINK_CANDIDATE_UNIQUENESS_CHANGED: %',key_spec.constraint_name; END IF;
    END LOOP;
    IF NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='ink_product.rooms'::regclass
      AND attname='free_wiki' AND atttypid='boolean'::regtype AND attnotnull AND NOT attisdropped)
    THEN RAISE EXCEPTION 'LOST_LINK_CANDIDATE_ROOM_BRANCH_CHANGED'; END IF;
  END $lost_link_local_guard$;`;
}

function assertOriginal(original) {
  assert.ok(original, 'Original lost-link helper is missing');
  assert.equal(original.sha256, LOST_LINK_ORIGINAL_SHA256);
  assert.equal(hash(original.definition), LOST_LINK_ORIGINAL_SHA256);
  assert.equal(original.owner, 'ink_product_owner');
  assert.equal(original.acl, '{ink_product_owner=X/ink_product_owner}');
  assert.equal(original.language, 'sql');
  assert.deepEqual(original.config, ['search_path=""']);
  assert.equal(original.securityDefiner, false); assert.equal(original.strict, false);
  assert.equal(original.leakproof, false); assert.equal(original.volatility, 's');
  assert.equal(original.parallel, 'u');
  assert.equal(original.definition.split(original.source).length, 2, 'Original body must occur exactly once');
}

/** Caller runs install/restore only between idle trials, never during gameplay. */
export function createLostLinkCandidate({ sqlAsync, jsonAsync, databaseUser, fixture, report = {} }) {
  assert.equal(process.env.CI, 'true'); assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.ok(process.env.RUNNER_TEMP);
  assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === 'unix:///var/run/docker.sock');
  assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === 'default');
  assert.ok(['postgres', 'supabase_admin'].includes(databaseUser));
  assert.equal(typeof sqlAsync, 'function'); assert.equal(typeof jsonAsync, 'function');
  uuid(fixture.room); uuid(fixture.session);
  assert.equal(fixture.binding?.schemaVersion, 'candidate-v3');
  assert.equal(fixture.users.length, 4); fixture.users.forEach(user => {
    uuid(user.id);
    if (user.client) assert.equal(new URL(user.client.supabaseUrl).origin, 'http://127.0.0.1:54321');
  });
  const guard = guardSql(databaseUser, fixture);
  let original, candidateDefinition, candidateSha, needsRestore = false;
  report.scope = 'One original lost-link candidate helper body, guarded disposable DB77 only';
  report.candidateVersion = 'v2';
  report.signature = LOST_LINK_SIGNATURE; report.originalSha256 = LOST_LINK_ORIGINAL_SHA256;
  report.dependencies = LOST_LINK_DEPENDENCIES;
  report.proofConstraints = uniqueKeys;
  report.installs = []; report.restores = [];

  async function install() {
    assert.equal(needsRestore, false, 'Restore the active candidate before installing again');
    await sqlAsync(guard);
    const before = await jsonAsync(captureSql); assertOriginal(before);
    if (!original) {
      original = before;
      candidateDefinition = original.definition.replace(original.source, LOST_LINK_CANDIDATE_BODY);
      candidateSha = hash(candidateDefinition);
      assert.equal(candidateSha, LOST_LINK_CANDIDATE_SHA256, 'Candidate source bytes must match the reviewed V2 definition');
      report.original = original; report.candidateDefinition = candidateDefinition;
      report.candidateSha256 = candidateSha; report.candidateBodySha256 = hash(LOST_LINK_CANDIDATE_BODY);
    } else assert.deepEqual(before, original, 'Original definition/metadata/OID must be restored exactly');
    // Mark before dispatch so cleanup can inspect/restore even after an uncertain
    // client response to COMMIT. Restoration never overwrites an unknown body.
    needsRestore = true;
    const event = { startedAt: new Date().toISOString(), expectedSha256: candidateSha };
    report.installs.push(event);
    await sqlAsync(`BEGIN;
      ${guard}
      DO $lost_link_install$
      DECLARE target regprocedure:=to_regprocedure(${q(LOST_LINK_SIGNATURE)}); actual jsonb;
      BEGIN
        SELECT to_jsonb(p)-'prosrc' INTO actual FROM pg_proc p WHERE p.oid=target;
        IF target::oid IS DISTINCT FROM ${q(original.oid)}::oid
          OR actual IS DISTINCT FROM ${q(JSON.stringify(original.metadata))}::jsonb
          OR pg_get_functiondef(target) IS DISTINCT FROM ${q(original.definition)}
        THEN RAISE EXCEPTION 'LOST_LINK_CANDIDATE_ORIGINAL_CHANGED'; END IF;
        EXECUTE ${q(candidateDefinition)};
        SELECT to_jsonb(p)-'prosrc' INTO actual FROM pg_proc p WHERE p.oid=target;
        IF actual IS DISTINCT FROM ${q(JSON.stringify(original.metadata))}::jsonb
          OR pg_get_functiondef(target) IS DISTINCT FROM ${q(candidateDefinition)}
        THEN RAISE EXCEPTION 'LOST_LINK_CANDIDATE_METADATA_OR_DEFINITION_CHANGED'; END IF;
      END $lost_link_install$;
      COMMIT;`);
    const after = await jsonAsync(captureSql);
    assert.equal(after.sha256, candidateSha); assert.equal(after.oid, original.oid);
    assert.deepEqual(after.metadata, original.metadata);
    event.completedAt = new Date().toISOString(); event.actualSha256 = after.sha256;
    event.oid = after.oid; event.metadataPreserved = true;
    return { sha256: candidateSha, oid: original.oid };
  }

  async function restore() {
    if (!needsRestore) return;
    assert.ok(original && candidateDefinition);
    const event = { startedAt: new Date().toISOString() }; report.restores.push(event);
    await sqlAsync(`BEGIN;
      ${guard}
      DO $lost_link_restore$
      DECLARE target regprocedure:=to_regprocedure(${q(LOST_LINK_SIGNATURE)}); actual jsonb; definition text;
      BEGIN
        SELECT to_jsonb(p)-'prosrc',pg_get_functiondef(p.oid) INTO actual,definition FROM pg_proc p WHERE p.oid=target;
        IF target::oid IS DISTINCT FROM ${q(original.oid)}::oid
          OR actual IS DISTINCT FROM ${q(JSON.stringify(original.metadata))}::jsonb
          OR definition NOT IN (${q(original.definition)},${q(candidateDefinition)})
        THEN RAISE EXCEPTION 'LOST_LINK_CANDIDATE_RESTORE_REFUSES_UNKNOWN_FUNCTION'; END IF;
        IF definition IS DISTINCT FROM ${q(original.definition)} THEN EXECUTE ${q(original.definition)}; END IF;
        SELECT to_jsonb(p)-'prosrc',pg_get_functiondef(p.oid) INTO actual,definition FROM pg_proc p WHERE p.oid=target;
        IF actual IS DISTINCT FROM ${q(JSON.stringify(original.metadata))}::jsonb
          OR definition IS DISTINCT FROM ${q(original.definition)}
        THEN RAISE EXCEPTION 'LOST_LINK_CANDIDATE_EXACT_RESTORE_FAILED'; END IF;
      END $lost_link_restore$;
      COMMIT;`);
    const restored = await jsonAsync(captureSql); assert.deepEqual(restored, original);
    needsRestore = false;
    event.completedAt = new Date().toISOString(); event.sha256 = restored.sha256;
    event.oid = restored.oid; event.exactDefinitionAndMetadataRestored = true;
  }

  return { install, restore, isInstalled: () => needsRestore };
}
