// Exact-array equivalence for the one-function local roulette experiment.
// Every fixture change and both temporary function clones roll back together.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const sha = value => createHash('sha256').update(value).digest('hex');
const uuid = value => assert.match(value, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const signature = 'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamp with time zone)';
const originalName = 'ink_product_engine.ink_s5_lost_link_candidates_v1';
const cloneNames = ['s5_roulette_original_candidates_v1', 's5_roulette_candidate_candidates_v1'];
const cloneSignature = name => `pg_temp.${name}(ink_product_engine.ink_members_v1,timestamp with time zone)`;
const definitionHead = /^CREATE OR REPLACE FUNCTION ink_product_engine\.ink_s5_lost_link_candidates_v1(?=\()/;
const parseOne = raw => {
  const lines = String(raw).trim().split('\n').filter(Boolean);
  assert.equal(lines.length, 1, 'Equivalence SQL must return one JSON row');
  return JSON.parse(lines[0]);
};

export function assertExactLostLinkCloneDefinition(definition, name, expectedDefinition) {
  assert.ok(cloneNames.includes(name), 'Unexpected lost-link clone name');
  assert.equal(typeof definition, 'string');
  assert.match(expectedDefinition, definitionHead);
  const header = new RegExp(`^CREATE OR REPLACE FUNCTION (pg_temp(?:_[0-9]+)?)\\.${name}(?=\\()`);
  const match = definition.match(header);
  assert.ok(match, 'Clone must have the exact expected name in pg_temp or a numbered temp schema');
  const restored = definition.replace(header, `CREATE OR REPLACE FUNCTION ${originalName}`);
  assert.equal(restored, expectedDefinition, 'Clone must change only its qualified name');
  return { temporarySchema: match[1], exactDefinitionPreserved: true };
}

function cloneNormalizationChecks(suppliedDefinitions) {
  let accepted = 0, rejected = 0;
  for (const [index, expected] of suppliedDefinitions.entries()) {
    const name = cloneNames[index];
    for (const schema of ['pg_temp', 'pg_temp_17']) {
      const clone = expected.replace(definitionHead, `CREATE OR REPLACE FUNCTION ${schema}.${name}`);
      assertExactLostLinkCloneDefinition(clone, name, expected); accepted++;
      const changedBody = clone.replace(/\bSELECT\b/, 'SELECT DISTINCT');
      assert.notEqual(changedBody, clone, 'Normalization self-check needs an actual SQL body change');
      assert.throws(() => assertExactLostLinkCloneDefinition(changedBody, name, expected),
        /Clone must change only its qualified name/); rejected++;
    }
    const invalidSchema = expected.replace(definitionHead, `CREATE OR REPLACE FUNCTION pg_temp_untrusted.${name}`);
    assert.throws(() => assertExactLostLinkCloneDefinition(invalidSchema, name, expected),
      /exact expected name/); rejected++;
  }
  return { acceptedAliasAndNumberedDefinitions: accepted, rejectedBodyOrSchemaChanges: rejected,
    comparison: 'Only the anchored exact qualified-name header is normalized; the entire remaining definition must be byte-identical.' };
}

export async function runLostLinkEquivalence({ connection, fixture, originalDefinition, candidateDefinition, report }) {
  assert.ok(connection && typeof connection.exec === 'function');
  assert.ok(report && typeof report === 'object');
  uuid(fixture.room); uuid(fixture.session);
  assert.equal(fixture.users.length, 4); fixture.users.forEach(user => uuid(user.id));
  assert.equal(new Set(fixture.users.map(user => user.id)).size, 4);
  for (const definition of [originalDefinition, candidateDefinition]) {
    assert.equal(typeof definition, 'string'); assert.match(definition, definitionHead);
  }
  const definitions = [originalDefinition, candidateDefinition].map((definition, index) =>
    definition.replace(definitionHead, `CREATE OR REPLACE FUNCTION pg_temp.${cloneNames[index]}`));
  report.version = 1;
  report.scope = 'Whole sorted text[] equality at explicit timestamps; bounded per-case SQL calls, not an end-to-end performance claim.';
  report.originalDefinitionSha256 = sha(originalDefinition);
  report.candidateDefinitionSha256 = sha(candidateDefinition);
  report.cloneNormalizationChecks = cloneNormalizationChecks([originalDefinition, candidateDefinition]);
  report.cloneDefinitions = definitions;
  report.cases = [];
  report.mutations = [];
  report.limitations = [
    'Temporary clones differ from the supplied pg_get_functiondef only in their qualified function names. Both run as ink_product_owner with original helper dependencies.',
    'Additional pinned page, censor effect, goal override and fixed-course data are declared synthetic fixtures in this rollback-only transaction; they are not natural gameplay.',
    'Censor fixture references an existing valid receipt and member. The original censor predicate and all CHECK/FK/ordinary trigger behavior remain enabled.',
    'This is a finite exact-output regression set, not a proof over every possible database state. Full baseline restoration is independently checked by the caller.'
  ];
  const actorArray = `ARRAY[${fixture.users.map(user => q(user.id) + '::uuid').join(',')}]`;
  const guard = `DO $guard$ BEGIN
    IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
      OR current_database()<>'postgres' OR inet_server_addr() IS NOT NULL
      OR current_user<>session_user OR session_user NOT IN ('postgres','supabase_admin')
      OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper)
      OR current_setting('session_replication_role')<>'origin'
      OR (SELECT count(*) FROM ink_product.rooms)<>1
      OR NOT EXISTS(SELECT FROM ink_product.rooms WHERE id=${q(fixture.room)}::uuid
        AND session_id=${q(fixture.session)}::uuid AND phase='playing' AND free_wiki)
      OR (SELECT count(*) FROM ink_product_engine.ink_members_v1 WHERE session_id=${q(fixture.session)}::uuid
        AND user_id=ANY(${actorArray}))<>4
      OR pg_get_functiondef(${q(signature)}::regprocedure) IS DISTINCT FROM ${q(originalDefinition)}
      THEN RAISE EXCEPTION 'LOST_LINK_EQUIVALENCE_LOCAL_ORIGINAL_GUARD'; END IF;
    IF to_regprocedure(${q(cloneSignature(cloneNames[0]))}) IS NOT NULL
      OR to_regprocedure(${q(cloneSignature(cloneNames[1]))}) IS NOT NULL
      THEN RAISE EXCEPTION 'LOST_LINK_EQUIVALENCE_TEMP_NAME_EXISTS'; END IF;
  END $guard$;`;
  let began = false;
  const started = Date.now();
  const query = async sql => parseOne(await connection.exec(sql));
  let fixedAtSql;
  async function runCase(label, member, { atSql = fixedAtSql, expected, includes, excludes } = {}) {
    const memberSql = member === null ? 'NULL::ink_product_engine.ink_members_v1'
      : `jsonb_populate_record(NULL::ink_product_engine.ink_members_v1,${q(JSON.stringify(member))}::jsonb)`;
    const result = await query(`SET LOCAL ROLE ink_product_owner;
      WITH input AS MATERIALIZED(SELECT ${memberSql} AS member,${atSql} AS at),
      prior AS MATERIALIZED(SELECT pg_temp.${cloneNames[0]}(i.member,i.at) AS value FROM input i),
      next AS MATERIALIZED(SELECT pg_temp.${cloneNames[1]}(i.member,i.at) AS value FROM input i)
      SELECT jsonb_build_object('inputMember',to_jsonb(i.member),'at',i.at,'original',prior.value,'candidate',next.value,
        'equal',prior.value IS NOT DISTINCT FROM next.value,'currentUser',current_user,
        'replicationRole',current_setting('session_replication_role')) FROM input i CROSS JOIN prior CROSS JOIN next;
      RESET ROLE;`);
    const record = { index: report.cases.length, label, ...result };
    if (expected !== undefined) record.expected = expected;
    if (includes !== undefined) record.mustInclude = includes;
    if (excludes !== undefined) record.mustExclude = excludes;
    report.cases.push(record);
    assert.equal(result.currentUser, 'ink_product_owner'); assert.equal(result.replicationRole, 'origin');
    assert.equal(result.equal, true, label + ': SQL text[] comparison differs');
    assert.deepEqual(result.candidate, result.original, label + ': complete arrays differ');
    assert.ok(Array.isArray(result.original), label + ': expected text[] result');
    if (expected !== undefined) assert.deepEqual(result.original, expected, label + ': fixture coverage expectation');
    if (includes !== undefined) assert.ok(result.original.includes(includes), label + ': expected destination missing');
    if (excludes !== undefined) assert.ok(!result.original.includes(excludes), label + ': excluded destination remained');
    return result.original;
  }
  try {
    await connection.exec(`BEGIN; ${guard}`); began = true;
    // pg_get_functiondef does not include a statement terminator. Terminate
    // only the execution text; retain the exact supplied/cloned definitions.
    await connection.exec(definitions.map(definition => definition + '\n;').join('\n') + `
      DO $grant$ DECLARE temp_schema text; BEGIN
        SELECT nspname INTO STRICT temp_schema FROM pg_namespace WHERE oid=pg_my_temp_schema();
        EXECUTE format('GRANT USAGE ON SCHEMA %I TO ink_product_owner',temp_schema);
      END $grant$;
      REVOKE ALL ON FUNCTION ${cloneSignature(cloneNames[0])},${cloneSignature(cloneNames[1])} FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION ${cloneSignature(cloneNames[0])},${cloneSignature(cloneNames[1])} TO ink_product_owner;`);
    report.clones = await query(`SELECT jsonb_agg(jsonb_build_object('name',p.proname,'definition',pg_get_functiondef(p.oid),
      'source',p.prosrc,'language',l.lanname,'volatility',p.provolatile,'strict',p.proisstrict,
      'securityDefiner',p.prosecdef,'config',p.proconfig,'result',pg_get_function_result(p.oid)) ORDER BY p.proname)
      FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid IN
      (${q(cloneSignature(cloneNames[0]))}::regprocedure,${q(cloneSignature(cloneNames[1]))}::regprocedure);`);
    for (const [index, name] of cloneNames.entries()) {
      const clone = report.clones.find(value => value.name === name); assert.ok(clone);
      clone.exactDefinitionCheck = assertExactLostLinkCloneDefinition(clone.definition, name,
        [originalDefinition, candidateDefinition][index]);
      assert.equal(clone.language, 'sql'); assert.equal(clone.volatility, 's'); assert.equal(clone.strict, false);
      assert.equal(clone.securityDefiner, false); assert.deepEqual(clone.config, ['search_path=""']);
      assert.equal(clone.result, 'text[]');
    }
    report.baseline = await query(`SELECT jsonb_build_object('at',clock_timestamp(),'room',to_jsonb(r),
      'members',(SELECT jsonb_agg(to_jsonb(m) ORDER BY array_position(${actorArray},m.user_id))
        FROM ink_product_engine.ink_members_v1 m WHERE m.session_id=r.session_id),
      'pages',(SELECT jsonb_agg(jsonb_build_object('page',s.page_id,'revision',s.revision_id,'snapshot',s.id,
        'publicSnapshot',s.wiki_snapshot_id,'goal',ink_product.course_is_goal(r.session_id,s.page_id,s.revision_id),
        'hasHtml',EXISTS(SELECT FROM ink_product.wiki_documents d WHERE d.snapshot_id=s.id),
        'hasSearch',EXISTS(SELECT FROM ink_product_engine.ink_s5_search_documents_v1 d WHERE d.snapshot_id=s.id)) ORDER BY s.page_id)
        FROM ink_product.s5_room_pages_v1(r.id) p JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id),
      'fixedPages',(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.page_id) FROM ink_product.wiki_course_pages p
        JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id WHERE p.binding=r.binding),
      'receipt',(SELECT receipt_id FROM ink_product_engine.ink_receipts_v1 WHERE session_id=r.session_id ORDER BY receipt_id LIMIT 1),
      'effectCount',(SELECT count(*) FROM ink_product_engine.ink_s4_effects_v1 WHERE session_id=r.session_id))
      FROM ink_product.rooms r WHERE r.id=${q(fixture.room)}::uuid;`);
    const b = report.baseline;
    assert.equal(b.members.length, 4); assert.equal(b.pages.length, 8); assert.equal(b.fixedPages.length, 2);
    assert.equal(b.effectCount, 0, 'Equivalence requires the restored effect-free fixture'); uuid(b.receipt);
    fixedAtSql = q(b.at) + '::timestamptz';
    const frameAt = (member, page) => ({ ...member, current_page_id: page.page, current_revision_id: page.revision });
    for (const [actor, member] of b.members.entries()) for (const page of b.pages)
      await runCase(`free-wiki/actor-${actor}/pinned-${page.page}${page.goal ? '/goal-source' : ''}`,
        frameAt(member, page));
    const base = b.members[0];
    const unknownSession = randomUUID(), unknownParticipant = randomUUID();
    const malformed = [
      ['null-composite', null], ['all-null-composite', {}],
      ['unknown-session', { ...base, session_id: unknownSession }], ['null-session', { ...base, session_id: null }],
      ['unknown-page', { ...base, current_page_id: '999999999999999999' }], ['null-page', { ...base, current_page_id: null }],
      ['wrong-revision', { ...base, current_revision_id: '999999999999999999' }], ['null-revision', { ...base, current_revision_id: null }],
      ['missing-member-identity', { ...base, participant_id: unknownParticipant, user_id: randomUUID() }],
      ['different-owner-epoch', { ...base, owner_epoch: Number(base.owner_epoch) + 1 }],
      ['different-progress', { ...base, progress_version: Number(base.progress_version) + 1 }]
    ];
    for (const [index, [label, member]] of malformed.entries())
      await runCase('frame/' + label, member, index < 8 ? { expected: [] } : {});
    await runCase('frame/null-time', base, { atSql: 'NULL::timestamptz' });

    // An existing verified outgoing link gets a new public snapshot and is
    // imported/pinned by original functions. No HTML/search document is added.
    const publicId = randomUUID();
    report.unprepared = await query(`WITH destination AS MATERIALIZED(
      SELECT l.target_page_id AS page,l.target_revision_id AS revision,l.target_title_snapshot AS title
      FROM ink_product.members m JOIN public.wiki_snapshot_links l
        ON l.snapshot_id=ink_product.s5_wiki_public_id_v1(m.snapshot_id)
      WHERE m.room_id=${q(fixture.room)}::uuid AND m.actor_id=${q(fixture.users[0].id)}::uuid
        AND NOT EXISTS(SELECT FROM ink_product.s5_room_pages_v1(m.room_id) p WHERE p.page_id=l.target_page_id)
      ORDER BY l.ordinal LIMIT 1), inserted AS(
      INSERT INTO public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot)
      SELECT ${q(publicId)}::uuid,page,coalesce(revision,'999999800'),title FROM destination RETURNING *)
      SELECT to_jsonb(inserted) FROM inserted;`);
    assert.ok(report.unprepared); const extra = report.unprepared;
    const pinned = await query(`SELECT to_jsonb(ink_product.pin_free_wiki_page_v1(${q(fixture.room)}::uuid,
      ink_product.import_free_wiki_snapshot_v1(${q(publicId)}::uuid)));`); uuid(pinned);
    report.mutations.push({ kind: 'pinned-without-html-or-search', publicSnapshot: extra, productSnapshot: pinned });
    const hasPrepared = await query(`SELECT jsonb_build_object(
      'html',EXISTS(SELECT FROM ink_product.wiki_documents WHERE snapshot_id=${q(pinned)}::uuid),
      'search',EXISTS(SELECT FROM ink_product_engine.ink_s5_search_documents_v1 WHERE snapshot_id=${q(pinned)}::uuid));`);
    assert.deepEqual(hasPrepared, { html: false, search: false });
    for (const actor of [0, 1]) await runCase(`unprepared-destination/actor-${actor}`, b.members[actor], { includes: extra.page_id });
    const extraFrame = { ...base, current_page_id: extra.page_id, current_revision_id: extra.revision_id };
    await runCase('unprepared-source/no-exits', extraFrame, { expected: [] });
    await runCase('unprepared-source/wrong-revision', { ...extraFrame, current_revision_id: '999999801' }, { expected: [] });
    await connection.exec(`SAVEPOINT s5_eq_goal;
      UPDATE ink_product.rooms SET selected_goal_snapshot_id=${q(pinned)}::uuid WHERE id=${q(fixture.room)}::uuid;`);
    report.mutations.push({ kind: 'temporary-goal-is-adjacent-unprepared-page', snapshot: pinned });
    for (const actor of [0, 1]) await runCase(`goal-excluded/actor-${actor}`, b.members[actor], { excludes: extra.page_id });
    await connection.exec('ROLLBACK TO SAVEPOINT s5_eq_goal; RELEASE SAVEPOINT s5_eq_goal;');

    const beforeCensor = await runCase('censor/baseline', base);
    assert.ok(beforeCensor.length >= 2);
    const [first, second] = beforeCensor;
    const effectId = randomUUID();
    report.censorEffect = await query(`INSERT INTO ink_product_engine.ink_s4_effects_v1
      (session_id,effect_id,participant_id,owner_epoch,kind,starts_at,expires_at,progress_version,page_id,revision_id,payload,opened_receipt_id)
      VALUES(${q(fixture.session)}::uuid,${q(effectId)}::uuid,${q(base.participant_id)}::uuid,${q(base.owner_epoch)}::bigint,
        'censor',${fixedAtSql},${fixedAtSql}+interval '6 seconds',${q(base.progress_version)}::bigint,
        ${q(base.current_page_id)},${q(base.current_revision_id)},jsonb_build_object('phase1',jsonb_build_array(${q(first)}::text),
          'phase2',jsonb_build_array(${q(second)}::text),'phase2At',${fixedAtSql}+interval '3 seconds'),${q(b.receipt)}::uuid)
      RETURNING to_jsonb(ink_s4_effects_v1);`);
    report.mutations.push({ kind: 'constraint-valid-censor-filter-fixture', row: report.censorEffect,
      note: 'Uses an existing valid receipt; this is a rollback-only filter fixture, not a recorded natural attack.' });
    const without = page => beforeCensor.filter(value => value !== page);
    const timeCases = [
      ['before-start', "-interval '1 microsecond'", beforeCensor],
      ['at-start', '', without(first)],
      ['before-phase2', "+interval '3 seconds'-interval '1 microsecond'", without(first)],
      ['at-phase2', "+interval '3 seconds'", without(second)],
      ['before-expiry', "+interval '6 seconds'-interval '1 microsecond'", without(second)],
      ['at-expiry', "+interval '6 seconds'", beforeCensor],
      ['after-expiry', "+interval '6 seconds 1 microsecond'", beforeCensor]
    ];
    for (const [label, suffix, expected] of timeCases)
      await runCase('censor/' + label, base, { atSql: fixedAtSql + suffix, expected });
    for (const [label, member] of [
      ['other-owner-epoch', { ...base, owner_epoch: Number(base.owner_epoch) + 1 }],
      ['other-participant', { ...base, participant_id: b.members[1].participant_id }],
      ['other-progress', { ...base, progress_version: Number(base.progress_version) + 1 }]
    ]) await runCase('censor/' + label, member, { atSql: fixedAtSql + "+interval '1 second'", expected: beforeCensor });
    await runCase('censor/null-time', base, { atSql: 'NULL::timestamptz', expected: beforeCensor });
    await connection.exec(`UPDATE ink_product_engine.ink_s4_effects_v1 SET closed_at=${fixedAtSql}+interval '4 seconds',
      closed_receipt_id=${q(b.receipt)}::uuid WHERE session_id=${q(fixture.session)}::uuid AND effect_id=${q(effectId)}::uuid;`);
    await runCase('censor/before-close', base, { atSql: fixedAtSql + "+interval '4 seconds'-interval '1 microsecond'", expected: without(second) });
    await runCase('censor/at-close', base, { atSql: fixedAtSql + "+interval '4 seconds'", expected: beforeCensor });

    // Fixed courses require a wiki_documents row through their snapshot FK.
    // Use an already prepared cached non-goal snapshot for this branch; the
    // unprepared free-wiki destination was independently covered above.
    const fixedStart = b.fixedPages.find(page => page.page_id === '98690000');
    const fixedGoal = b.fixedPages.find(page => page.page_id === '98690001'); assert.ok(fixedStart && fixedGoal);
    const fixedExtra = b.pages.find(page => page.hasHtml && !page.goal && page.page === base.current_page_id);
    assert.ok(fixedExtra, 'Fixed-course non-goal fixture needs an existing prepared document');
    await connection.exec(`UPDATE ink_product.rooms SET free_wiki=false,selected_start_snapshot_id=NULL,
      selected_goal_snapshot_id=NULL WHERE id=${q(fixture.room)}::uuid;
      INSERT INTO ink_product.wiki_course_pages(binding,page_id,snapshot_id)
        VALUES(${q(JSON.stringify(fixture.binding))}::jsonb,${q(fixedExtra.page)},${q(fixedExtra.snapshot)}::uuid);
      INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases)
        SELECT ${q(fixedStart.id)}::uuid,s.page_id,s.canonical_title,ARRAY[]::text[]
        FROM ink_product.wiki_snapshots s WHERE s.id=${q(fixedExtra.snapshot)}::uuid;`);
    report.mutations.push({ kind: 'fixed-course-branch', roomFreeWiki: false, selectedPair: null,
      extraPreparedCourseSnapshot: fixedExtra.snapshot, sourceSnapshot: fixedStart.id, originalPolicyGoal: fixedGoal.id });
    await runCase('fixed-course/prepared-non-goal-and-goal-filter', { ...base,
      current_page_id: fixedStart.page_id, current_revision_id: fixedStart.revision_id }, { expected: [fixedExtra.page] });
    await runCase('fixed-course/goal-source-no-exits', { ...base,
      current_page_id: fixedGoal.page_id, current_revision_id: fixedGoal.revision_id }, { expected: [] });
    await runCase('fixed-course/wrong-revision', { ...base,
      current_page_id: fixedStart.page_id, current_revision_id: '999999802' }, { expected: [] });
    await runCase('fixed-course/null-session', { ...base, session_id: null,
      current_page_id: fixedStart.page_id, current_revision_id: fixedStart.revision_id }, { expected: [] });
    report.constraintCheck = await query(`SET CONSTRAINTS ALL IMMEDIATE;
      SELECT jsonb_build_object('allImmediatePassed',true,'replicationRole',current_setting('session_replication_role'),
        'originalDefinitionUnchanged',pg_get_functiondef(${q(signature)}::regprocedure)=${q(originalDefinition)});`);
    assert.equal(report.constraintCheck.originalDefinitionUnchanged, true);
    assert.ok(report.cases.length >= 40 && report.cases.length <= 70);
    await connection.exec('ROLLBACK;'); began = false; report.rolledBack = true;
    report.afterRollback = await query(`SELECT jsonb_build_object('originalDefinitionUnchanged',
      pg_get_functiondef(${q(signature)}::regprocedure)=${q(originalDefinition)},'clonesAbsent',
      to_regprocedure(${q(cloneSignature(cloneNames[0]))}) IS NULL AND to_regprocedure(${q(cloneSignature(cloneNames[1]))}) IS NULL,
      'extraPublicSnapshotAbsent',NOT EXISTS(SELECT FROM public.wiki_page_snapshots WHERE id=${q(publicId)}::uuid),
      'effectAbsent',NOT EXISTS(SELECT FROM ink_product_engine.ink_s4_effects_v1 WHERE effect_id=${q(effectId)}::uuid),
      'roomRestored',(SELECT free_wiki AND selected_start_snapshot_id=${q(b.room.selected_start_snapshot_id)}::uuid
        AND selected_goal_snapshot_id=${q(b.room.selected_goal_snapshot_id)}::uuid FROM ink_product.rooms WHERE id=${q(fixture.room)}::uuid));`);
    for (const [key, value] of Object.entries(report.afterRollback)) assert.equal(value, true, key);
    report.caseCount = report.cases.length; report.allEqual = true; report.status = 'passed';
    return report;
  } catch (error) {
    report.status = 'failed'; report.error = String(error?.message ?? error).slice(-3000);
    if (began && !connection.closed) {
      try { await connection.exec('ROLLBACK;'); report.rolledBack = true; }
      catch (rollbackError) { report.rollbackError = String(rollbackError?.message ?? rollbackError).slice(-1000); }
    }
    if (connection.closed) report.connectionClosedWithRollbackRequired = true;
    throw error;
  } finally { report.elapsedMs = Date.now() - started; report.finishedAt = new Date().toISOString(); }
}
