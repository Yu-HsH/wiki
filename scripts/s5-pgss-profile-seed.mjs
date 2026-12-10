// Disposable PGSS experiment only. The caller supplies a guarded local SQL callback.
// No connection, environment access, child process, hosted endpoint or stats reset here.
// Order: prepare -> caller's ONE reset -> seed (one text verification) -> no-text evidence -> drop.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
const ident = value => '"' + String(value).replaceAll('"', '""') + '"';
const parse = value => JSON.parse(String(value).trim());
const schema = 's5_pgss_profile_seed', table = 'seed_values';
const relation = schema + '.' + table;
const marker = 'S5_PGSS_SYNTHETIC_V1';
const prefix = 'SELECT /*' + marker + ':';
const entryCount = 512, batchSize = 16;
const contexts = new WeakMap();
const spec = Object.freeze({
  version: 1, entryCount, batchSize, schema, table, columns: entryCount, rows: 1,
  smallCanonicalQueryBytes: 128, largeCanonicalQueryBytes: 32768,
  canonicalText: 'UTF-8 ASCII SELECT, with surrounding whitespace and an optional final semicolon removed',
  distinction: 'Each top-level SELECT reads a different integer column (varattno); padding alone does not create entries.',
  scope: 'Synthetic PGSS query-text width experiment; not a measurement or reproduction of production history size.',
  limitations: [
    'Only the synthetic 512-entry set is held equal. Setup, observers and the reused gameplay harness add other PGSS entries.',
    'Query IDs can differ between fresh databases because relation OIDs can differ; compare count, shape and canonical text hashes across cells.',
    'The one includeText=true setup verification reads and can warm the PGSS text file. Later first calls are not physical cold-cache measurements.',
    'Returned query-byte sums describe live PGSS entries, not allocated file length, stale text, filesystem cache residency or production capacity.',
    'All texts are generated harmless ASCII comments and identifiers. No production query text, literals or credentials are copied.'
  ]
});
const definitionSha256 = sha256(JSON.stringify(spec));
const guardSql = `DO $s5_pgss_guard$ BEGIN
  IF current_setting('app.s5_pgss_profile',true) IS DISTINCT FROM 'local-only'
    OR current_database()<>'postgres' OR inet_server_addr() IS NOT NULL
    OR current_user<>session_user OR session_user NOT IN ('postgres','supabase_admin')
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolsuper) THEN
    RAISE EXCEPTION 'S5 PGSS seed requires the caller-guarded disposable local superuser connection';
  END IF;
END $s5_pgss_guard$;`;

function contextFor(sql) {
  assert.equal(typeof sql, 'function');
  const context = contexts.get(sql);
  assert.ok(context && !context.dropped, 'Call preparePgssSeed first with the same guarded SQL callback');
  return context;
}
function statementFor(index, bytes) {
  const suffix = '*/ c' + String(index).padStart(3, '0') + ' FROM ' + relation;
  const remaining = bytes - Buffer.byteLength(prefix + suffix);
  assert.ok(remaining >= 1);
  const statement = prefix + 'x'.repeat(remaining) + suffix;
  assert.equal(Buffer.byteLength(statement), bytes);
  return statement;
}
const entryKey = row => [row.databaseOid, row.userOid, row.queryId, row.toplevel].join('/');
function queryIdLiteral(value) {
  assert.equal(typeof value, 'string', 'Keep queryid as a decimal string, never a JavaScript Number');
  assert.match(value, /^-?\d+$/);
  const integer = BigInt(value);
  assert.ok(integer >= -(1n << 63n) && integer <= (1n << 63n) - 1n, 'queryid must fit signed int64');
  return quote(value);
}

export function selfCheckPgssSeed() {
  const variants = [];
  let expectedShapeSha256;
  for (const [name, bytes] of [['small', spec.smallCanonicalQueryBytes], ['large', spec.largeCanonicalQueryBytes]]) {
    const columns = [], hashes = [], shapes = [];
    for (let index = 0; index < entryCount; index++) {
      const statement = statementFor(index, bytes);
      const match = /^SELECT \/\*S5_PGSS_SYNTHETIC_V1:x+\*\/ c(\d{3}) FROM s5_pgss_profile_seed\.seed_values$/.exec(statement);
      assert.ok(match, 'One bounded harmless SELECT with one block comment is required');
      assert.equal(Number(match[1]), index); assert.equal(Buffer.byteLength(statement), bytes);
      columns.push(match[1]); hashes.push(sha256(statement));
      shapes.push(statement.replace(/\/\*[^]*?\*\//, '/*synthetic*/'));
    }
    assert.equal(new Set(columns).size, entryCount); assert.equal(new Set(hashes).size, entryCount);
    const shapeSha256 = sha256(shapes.join('\n'));
    if (expectedShapeSha256) assert.equal(shapeSha256, expectedShapeSha256, 'Only comment width may differ');
    expectedShapeSha256 = shapeSha256;
    variants.push({ name, entries: entryCount, canonicalQueryBytes: bytes, canonicalTotalBytes: bytes * entryCount,
      canonicalTextSetSha256: sha256(hashes.sort().join('\n')), shapeSha256 });
  }
  for (const id of ['-9223372036854775808', '9223372036854775807', '9007199254740993', '0'])
    assert.equal(queryIdLiteral(id), "'" + id + "'");
  for (const id of ['-9223372036854775809', '9223372036854775808', '1e3', '1;SELECT', 9007199254740992])
    assert.throws(() => queryIdLiteral(id));
  return { version: 1, status: 'generator-checks-passed', definitionSha256, variants,
    int64StringsPreserved: true, databaseExecuted: false,
    limitation: 'Pure generator checks do not establish PostgreSQL queryid distinctness or stored-text preservation; CI SQL evidence is required.' };
}

export async function preparePgssSeed({ sql }) {
  assert.equal(typeof sql, 'function');
  assert.ok(!contexts.has(sql), 'Do not reuse one callback for multiple seed preparations');
  const discovered = parse(await sql(`${guardSql}
    SELECT jsonb_build_object('observedAt',clock_timestamp(),'database',current_database(),
      'databaseOid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
      'userOid',(SELECT oid::text FROM pg_roles WHERE rolname=current_user),'sessionUser',session_user,
      'statsSchema',n.nspname,'extensionVersion',e.extversion)
    FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pg_stat_statements';`));
  assert.match(discovered.statsSchema, /^[a-z_][a-z0-9_]*$/);
  assert.match(discovered.databaseOid, /^\d+$/); assert.match(discovered.userOid, /^\d+$/);
  const statsSchema = ident(discovered.statsSchema);
  const columns = Array.from({ length: entryCount }, (_, i) => 'c' + String(i).padStart(3, '0') + ' integer NOT NULL');
  const values = Array.from({ length: entryCount }, (_, i) => i + 1);
  // No IF NOT EXISTS: a prior object is a setup failure, never an object we may overwrite.
  const prepared = parse(await sql(`BEGIN;
    ${guardSql}
    CREATE SCHEMA ${schema};
    REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC,anon,authenticated,service_role;
    COMMENT ON SCHEMA ${schema} IS ${quote(marker)};
    CREATE TABLE ${relation} (${columns.join(',')});
    REVOKE ALL ON TABLE ${relation} FROM PUBLIC,anon,authenticated,service_role;
    COMMENT ON TABLE ${relation} IS ${quote(marker)};
    INSERT INTO ${relation} VALUES (${values.join(',')});
    SELECT jsonb_build_object('preparedAt',clock_timestamp(),'relationOid',${quote(relation)}::regclass::oid::text,
      'columnCount',(SELECT count(*) FROM pg_attribute WHERE attrelid=${quote(relation)}::regclass AND attnum>0 AND NOT attisdropped),
      'rowCount',(SELECT count(*) FROM ${relation}),
      'statsReset',(SELECT stats_reset FROM ${statsSchema}.pg_stat_statements_info));
    COMMIT;`, { timeoutMs: 30000 }));
  assert.equal(prepared.columnCount, entryCount); assert.equal(prepared.rowCount, 1);
  const context = { discovered, statsSchema, prepared, textReads: 0, keys: null, seeded: false, dropped: false };
  contexts.set(sql, context);
  return { version: 1, spec, definitionSha256, ...discovered, ...prepared,
    resetRequiredBeforeSeed: true, resetPerformedByThisHelper: false };
}

export async function pgssSeedEvidence({ sql, includeText = false }) {
  assert.equal(typeof includeText, 'boolean');
  const context = contextFor(sql);
  if (includeText) {
    assert.equal(context.textReads, 0, 'Only one text-reading setup verification is allowed; reuse its returned evidence');
    assert.equal(context.seedInProgress, true, 'Text verification is restricted to the seed setup stage');
    context.textReads++;
  }
  const ids = context.keys?.map(row => row.queryId) ?? [];
  const keyFilter = ids.length ? 'query_id::bigint=ANY(ARRAY[' + ids.map(queryIdLiteral).join(',') + ']::bigint[])' : 'false';
  const seedFilter = includeText ? 'left(btrim(query),length(' + quote(prefix) + '))=' + quote(prefix) : keyFilter;
  const canonical = "regexp_replace(btrim(query),';$','')";
  const textFields = includeText ? `,'queryBytes',octet_length(query),'canonicalBytes',octet_length(${canonical}),
      'canonicalSha256',encode(sha256(convert_to(${canonical},'UTF8')),'hex')` : '';
  const output = parse(await sql(`${guardSql}
    WITH all_entries AS MATERIALIZED (
      SELECT dbid::text AS database_oid,userid::text AS user_oid,queryid::text AS query_id,
        toplevel,calls,rows,total_exec_time,stats_since,minmax_stats_since${includeText ? ',query' : ''}
      FROM ${context.statsSchema}.pg_stat_statements(${includeText ? 'true' : 'false'})
    ), seed_entries AS MATERIALIZED (
      SELECT * FROM all_entries WHERE database_oid=${quote(context.discovered.databaseOid)}
        AND user_oid=${quote(context.discovered.userOid)} AND toplevel AND (${seedFilter})
    ) SELECT jsonb_build_object('observedAt',clock_timestamp(),'includeText',${includeText ? 'true' : 'false'},
      'info',(SELECT jsonb_build_object('dealloc',dealloc,'statsReset',stats_reset) FROM ${context.statsSchema}.pg_stat_statements_info),
      'settings',jsonb_build_object('track',current_setting('pg_stat_statements.track'),
        'trackUtility',current_setting('pg_stat_statements.track_utility'),'max',current_setting('pg_stat_statements.max')),
      'globalEntryCount',(SELECT count(*) FROM all_entries),
      'databaseEntryCount',(SELECT count(*) FROM all_entries WHERE database_oid=${quote(context.discovered.databaseOid)}),
      'seedEntryCount',(SELECT count(*) FROM seed_entries),
      'seedDistinctQueryIds',(SELECT count(DISTINCT query_id) FROM seed_entries),
      'seedCalls',(SELECT coalesce(sum(calls),0) FROM seed_entries),
      'seedRows',(SELECT coalesce(sum(rows),0) FROM seed_entries),
      'queryBytes',${includeText ? "(SELECT jsonb_build_object('sum',coalesce(sum(octet_length(query)),0),'min',min(octet_length(query)),'max',max(octet_length(query))) FROM seed_entries)" : 'NULL'},
      'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('databaseOid',database_oid,'userOid',user_oid,
        'queryId',query_id,'toplevel',toplevel,'calls',calls,'rows',rows,'totalExecMs',total_exec_time,
        'statsSince',stats_since,'minmaxStatsSince',minmax_stats_since${textFields}) ORDER BY query_id),'[]'::jsonb) FROM seed_entries));`,
  { timeoutMs: 30000 }));
  output.knownKeysAvailable = Boolean(context.keys);
  output.expectedSeedEntryCount = entryCount;
  output.seedKeySha256 = sha256(output.entries.map(entryKey).sort().join('\n'));
  output.scope = includeText ? 'One synthetic-set text inspection during setup; text content is not returned.' :
    'pg_stat_statements(false), filtered to known database/user/top-level/queryid keys; no query text or size is read.';
  if (context.keys) {
    const expected = context.keys.map(entryKey).sort(), actual = output.entries.map(entryKey).sort();
    output.validation = {
      knownKeysRetained: JSON.stringify(actual) === JSON.stringify(expected),
      exactEntryCount: output.seedEntryCount === entryCount && output.seedDistinctQueryIds === entryCount,
      callsAndRowsRemainOne: output.entries.every(row => row.calls === 1 && row.rows === 1),
      statsResetUnchanged: output.info.statsReset === context.seedInfo.statsReset,
      deallocationSinceSeed: output.info.dealloc - context.seedInfo.dealloc,
      entryStatsSinceUnchanged: output.entries.every(row => context.keys.some(before =>
        entryKey(before) === entryKey(row) && before.statsSince === row.statsSince && before.minmaxStatsSince === row.minmaxStatsSince))
    };
  }
  return output;
}

export async function seedPgssHistory({ sql, large, onProgress = () => {} }) {
  assert.equal(typeof large, 'boolean'); assert.equal(typeof onProgress, 'function');
  const context = contextFor(sql);
  assert.equal(context.seeded, false, 'Do not seed twice or reset after seeding');
  assert.ok(!context.seedInProgress, 'One serial seed is allowed per preparation');
  const began = performance.now(), bytes = large ? spec.largeCanonicalQueryBytes : spec.smallCanonicalQueryBytes;
  const result = { version: 1, large, spec, definitionSha256, targetCanonicalQueryBytes: bytes,
    targetCanonicalTotalBytes: entryCount * bytes, batches: [], completed: false };
  result.before = await pgssSeedEvidence({ sql });
  assert.notEqual(result.before.info.statsReset, context.prepared.statsReset, 'Caller must reset PGSS after prepare and before seed');
  assert.ok(Date.parse(result.before.info.statsReset) >= Date.parse(context.prepared.preparedAt), 'Reset must follow seed-table setup');
  assert.equal(result.before.info.dealloc, 0, 'A fresh reset without intervening eviction is required');
  assert.equal(result.before.settings.track, 'top', 'The experiment requires top-level statement tracking');
  assert.ok(Number(result.before.settings.max) > result.before.globalEntryCount + entryCount, 'Insufficient PGSS entry capacity');
  context.seedInProgress = true;
  await onProgress({ stage: 'pgss-seed-start', large, definitionSha256, targetCanonicalQueryBytes: bytes,
    targetCanonicalTotalBytes: result.targetCanonicalTotalBytes, before: result.before });
  const expectedHashes = new Set();
  try {
    for (let from = 0; from < entryCount; from += batchSize) {
      const until = Math.min(entryCount, from + batchSize);
      const statements = Array.from({ length: until - from }, (_, i) => statementFor(from + i, bytes));
      for (const statement of statements) expectedHashes.add(sha256(statement));
      const payload = guardSql + '\n' + statements.join(';\n') + ';\n', start = performance.now();
      const actual = String(await sql(payload, { timeoutMs: 30000 })).trim().split(/\r?\n/);
      const expected = Array.from({ length: until - from }, (_, i) => String(from + i + 1));
      assert.deepEqual(actual, expected, 'Every top-level SELECT must return its one known integer');
      const batch = { from, untilExclusive: until, statements: statements.length, returnedRows: actual.length,
        canonicalQueryBytes: bytes, payloadBytes: Buffer.byteLength(payload), payloadSha256: sha256(payload), elapsedMs: performance.now() - start };
      result.batches.push(batch); await onProgress({ stage: 'pgss-seed-batch', ...batch });
    }
    result.setupEvidence = await pgssSeedEvidence({ sql, includeText: true });
    await onProgress({ stage: 'pgss-seed-text-evidence', evidence: result.setupEvidence });
    const evidence = result.setupEvidence;
    assert.equal(evidence.seedEntryCount, entryCount); assert.equal(evidence.seedDistinctQueryIds, entryCount);
    assert.equal(evidence.seedCalls, entryCount); assert.equal(evidence.seedRows, entryCount);
    assert.equal(evidence.info.statsReset, result.before.info.statsReset); assert.equal(evidence.info.dealloc, 0);
    assert.ok(evidence.entries.every(row => row.calls === 1 && row.rows === 1 && row.canonicalBytes === bytes));
    assert.equal(new Set(evidence.entries.map(row => row.canonicalSha256)).size, entryCount);
    assert.deepEqual(new Set(evidence.entries.map(row => row.canonicalSha256)), expectedHashes, 'PGSS must retain every complete generated text');
    // Store exact keys as decimal strings: PostgreSQL queryid is a signed 64-bit value.
    context.keys = evidence.entries.map(({ databaseOid, userOid, queryId, toplevel, statsSince, minmaxStatsSince }) =>
      ({ databaseOid, userOid, queryId, toplevel, statsSince, minmaxStatsSince }));
    context.seedInfo = evidence.info; context.seeded = true;
    result.seedKeys = context.keys;
    result.canonicalTextSetSha256 = sha256([...expectedHashes].sort().join('\n'));
    result.actualQueryBytes = evidence.queryBytes;
    result.elapsedMs = performance.now() - began; result.completed = true;
    await onProgress({ stage: 'pgss-seed-complete', large, seedEntryCount: evidence.seedEntryCount,
      seedDistinctQueryIds: evidence.seedDistinctQueryIds, actualQueryBytes: result.actualQueryBytes,
      canonicalTextSetSha256: result.canonicalTextSetSha256, elapsedMs: result.elapsedMs });
    return result;
  } finally { context.seedInProgress = false; }
}

export async function dropPgssSeed({ sql }) {
  assert.equal(typeof sql, 'function');
  const context = contexts.get(sql);
  if (!context || context.dropped) return { skipped: true, reason: 'No successfully prepared, owned seed object remains in this helper' };
  const result = parse(await sql(`BEGIN;
    ${guardSql}
    DO $s5_pgss_drop_guard$ BEGIN
      IF to_regclass(${quote(relation)})::oid IS DISTINCT FROM ${quote(context.prepared.relationOid)}::oid
        OR obj_description(${quote(relation)}::regclass,'pg_class') IS DISTINCT FROM ${quote(marker)}
        OR obj_description(${quote(schema)}::regnamespace,'pg_namespace') IS DISTINCT FROM ${quote(marker)} THEN
        RAISE EXCEPTION 'Refusing to drop an unexpected PGSS seed object';
      END IF;
    END $s5_pgss_drop_guard$;
    DROP TABLE ${relation};
    DROP SCHEMA ${schema};
    SELECT jsonb_build_object('droppedAt',clock_timestamp(),'schemaAbsent',to_regnamespace(${quote(schema)}) IS NULL,
      'tableAbsent',to_regclass(${quote(relation)}) IS NULL,'statsResetPerformed',false);
    COMMIT;`, { timeoutMs: 30000 }));
  assert.equal(result.schemaAbsent, true); assert.equal(result.tableAbsent, true);
  context.dropped = true;
  return result;
}

// This optional direct invocation only inspects generated strings; it cannot reach a database.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.deepEqual(process.argv.slice(2), ['--self-check']);
  console.log(JSON.stringify(selfCheckPgssSeed(), null, 2));
}
