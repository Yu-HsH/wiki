// Disposable local DB77/DB78 data reset for the focused roulette experiment.
// This module creates only temporary tables on the supplied persistent admin
// connection. Product function definitions are audited by the caller separately:
// a reviewed original/candidate function switch must remain possible.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const SCHEMAS = ['ink_product', 'ink_product_engine', 'ink_product_events'];
const DEPENDENCIES = ['public.wiki_pages', 'public.wiki_page_snapshots', 'public.wiki_snapshot_links', 'public.profiles'];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const ident = value => '"' + String(value).replaceAll('"', '""') + '"';
const schemasSql = SCHEMAS.map(q).join(',');

// Each row is hashed in full, then the sorted hash multiset is hashed again.
// Count and duplicate rows are preserved; no table-specific key is assumed.
function fingerprintQuery(relation) {
  return `WITH rows AS MATERIALIZED (
    SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS h FROM ${relation} t
  ) SELECT count(*)::bigint AS row_count,
    encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8')),'hex') AS row_hash FROM rows`;
}

const metadataExpression = `(SELECT encode(sha256(convert_to(jsonb_build_object(
  'tables',(SELECT coalesce(jsonb_agg(jsonb_build_object('oid',c.oid,'schema',n.nspname,'name',c.relname,
    'kind',c.relkind,'persistence',c.relpersistence,'owner',c.relowner,'acl',c.relacl,'options',c.reloptions,
    'rls',c.relrowsecurity,'forceRls',c.relforcerowsecurity) ORDER BY c.oid),'[]'::jsonb)
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN (${schemasSql}) AND c.relkind IN ('r','p','S','v','m')),
  'columns',(SELECT coalesce(jsonb_agg(jsonb_build_object('table',a.attrelid,'num',a.attnum,'name',a.attname,
    'type',a.atttypid,'typmod',a.atttypmod,'collation',a.attcollation,'notNull',a.attnotnull,'identity',a.attidentity,
    'generated',a.attgenerated,'dropped',a.attisdropped,'acl',a.attacl,
    'default',(SELECT pg_get_expr(d.adbin,d.adrelid) FROM pg_attrdef d WHERE d.adrelid=a.attrelid AND d.adnum=a.attnum))
    ORDER BY a.attrelid,a.attnum),'[]'::jsonb) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN (${schemasSql}) AND a.attnum>0),
  'constraints',(SELECT coalesce(jsonb_agg(jsonb_build_object('oid',c.oid,'table',c.conrelid,'name',c.conname,
    'type',c.contype,'definition',pg_get_constraintdef(c.oid),'validated',c.convalidated,
    'deferrable',c.condeferrable,'deferred',c.condeferred) ORDER BY c.oid),'[]'::jsonb)
    FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN (${schemasSql})),
  'indexes',(SELECT coalesce(jsonb_agg(jsonb_build_object('oid',i.indexrelid,'table',i.indrelid,
    'definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,'ready',i.indisready,'live',i.indislive)
    ORDER BY i.indexrelid),'[]'::jsonb) FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN (${schemasSql})),
  'triggers',(SELECT coalesce(jsonb_agg(jsonb_build_object('oid',t.oid,'table',t.tgrelid,'name',t.tgname,
    'enabled',t.tgenabled,'definition',pg_get_triggerdef(t.oid)) ORDER BY t.oid),'[]'::jsonb)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN (${schemasSql})),
  'policies',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.oid),'[]'::jsonb) FROM pg_policy p
    JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN (${schemasSql})),
  'sequences',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.seqrelid),'[]'::jsonb) FROM pg_sequence s
    JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN (${schemasSql}))
  )::text,'UTF8')),'hex'))`;

function parseOne(raw) {
  const lines = String(raw).trim().split('\n').filter(Boolean);
  assert.equal(lines.length, 1, 'Snapshot SQL must return exactly one JSON row');
  return JSON.parse(lines[0]);
}

export function createFixtureSnapshot({ connection, fixture, databaseUser, report, expectedActors = 4 }) {
  assert.ok(connection && typeof connection.exec === 'function');
  assert.ok(fixture && UUID.test(fixture.room) && UUID.test(fixture.session));
  assert.ok(['postgres', 'supabase_admin'].includes(databaseUser));
  assert.ok([4, 8].includes(expectedActors));
  assert.ok(Array.isArray(fixture.users) && fixture.users.length === expectedActors);
  const actorIds = fixture.users.map(user => user.id).sort();
  assert.ok(actorIds.every(id => UUID.test(id)) && new Set(actorIds).size === expectedActors);
  assert.ok(report && typeof report === 'object');
  const token = 's5rf_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const meta = ident(token + '_tables');
  const state = ident(token + '_state');
  const sequences = ident(token + '_sequences');
  const dependencies = ident(token + '_dependencies');
  let captured = false, cleaned = false;
  report.version = 1;
  report.schemas = SCHEMAS;
  report.publicDependencies = DEPENDENCIES;
  report.restores = [];
  report.limitations = [
    'This resets all ordinary table rows in the three dedicated product schemas and sequence values, not buffer cache, WAL, transaction IDs, statistics, or physical bloat.',
    'Real clock time keeps advancing. Identical row hashes do not mean the same due/supply timing or identical random child UUIDs.',
    'Ordinary triggers and foreign-key triggers are suppressed only inside a local admin restoration transaction. CHECK constraints remain active; replica/always-enabled triggers are rejected. Complete row fingerprints and unchanged dependency hashes prove restoration; foreign keys are not automatically revalidated by switching replication role back.',
    'Product function definitions are intentionally outside this relation metadata fingerprint; the caller must verify the exact original/candidate function and restoration separately.',
    'Public wiki/cache/profile rows and the set of auth user IDs are checked but not restored. Other auth mutable session/token fields are not read or copied.'
  ];
  const actorArray = `ARRAY[${actorIds.map(id => q(id) + '::uuid').join(',')}]`;
  const guard = `
    IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
      OR current_database()<>'postgres' OR inet_server_addr() IS NOT NULL
      OR session_user<>${q(databaseUser)} OR current_user<>${q(databaseUser)}
      OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=session_user)
      OR current_setting('session_replication_role')<>'origin'
      THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_LOCAL_ADMIN_GUARD'; END IF;
    IF (SELECT count(*) FROM ink_product.rooms)<>1
      OR NOT EXISTS(SELECT FROM ink_product.rooms WHERE id=${q(fixture.room)}::uuid
        AND session_id=${q(fixture.session)}::uuid AND phase='playing')
      OR (SELECT count(*) FROM ink_product_engine.ink_sessions_v1)<>1
      OR (SELECT array_agg(actor_id ORDER BY actor_id) FROM ink_product.members
        WHERE room_id=${q(fixture.room)}::uuid) IS DISTINCT FROM ${actorArray}
      OR (SELECT array_agg(user_id ORDER BY user_id) FROM ink_product_engine.ink_members_v1
        WHERE session_id=${q(fixture.session)}::uuid) IS DISTINCT FROM ${actorArray}
      THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_FIXTURE_SCOPE'; END IF;`;

  const dependencySetup = DEPENDENCIES.map((relation, index) => {
    const [schema, table] = relation.split('.');
    return `INSERT INTO ${dependencies}(name,row_count,row_hash)
      SELECT ${q(relation)},row_count,row_hash FROM (${fingerprintQuery(ident(schema) + '.' + ident(table))}) d;`;
  }).join('\n') + `
    INSERT INTO ${dependencies}(name,row_count,row_hash)
    SELECT 'auth.users:id-only',count(*),encode(sha256(convert_to(coalesce(string_agg(id::text,'' ORDER BY id),''),'UTF8')),'hex') FROM auth.users;`;

  const dependencyCheck = DEPENDENCIES.map(relation => {
    const [schema, table] = relation.split('.');
    return `SELECT row_count,row_hash INTO actual_count,actual_hash FROM (${fingerprintQuery(ident(schema) + '.' + ident(table))}) d;
      IF NOT EXISTS(SELECT FROM ${dependencies} WHERE name=${q(relation)} AND row_count=actual_count AND row_hash=actual_hash)
        THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_PUBLIC_DEPENDENCY_CHANGED: %',${q(relation)}; END IF;`;
  }).join('\n') + `
    SELECT count(*),encode(sha256(convert_to(coalesce(string_agg(id::text,'' ORDER BY id),''),'UTF8')),'hex')
      INTO actual_count,actual_hash FROM auth.users;
    IF NOT EXISTS(SELECT FROM ${dependencies} WHERE name='auth.users:id-only' AND row_count=actual_count AND row_hash=actual_hash)
      THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_AUTH_USER_SET_CHANGED'; END IF;`;

  const fingerprintDynamic = `WITH rows AS MATERIALIZED (
      SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS h FROM %I.%I t)
    SELECT count(*)::bigint,encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8')),'hex') FROM rows`;

  async function failed(error) {
    // SET LOCAL is transaction scoped, so rollback also restores origin mode.
    try { await connection.exec('ROLLBACK;'); } catch (cleanupError) {
      report.rollbackError = String(cleanupError?.message ?? cleanupError).slice(-1000);
    }
    report.error = String(error?.message ?? error).slice(-2000);
    throw error;
  }

  return {
    async capture() {
      assert.ok(!captured && !cleaned, 'Capture once per dedicated snapshot connection');
      const started = Date.now();
      try {
        const raw = await connection.exec(`BEGIN ISOLATION LEVEL REPEATABLE READ;
          DO $guard$ BEGIN ${guard}
            IF EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname IN (${schemasSql}) AND (c.relkind='p' OR c.relispartition))
              OR EXISTS(SELECT FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN (${schemasSql}))
              THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_PARTITION_OR_INHERITANCE_UNSUPPORTED'; END IF;
            IF EXISTS(SELECT FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
              JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN (${schemasSql}) AND t.tgenabled IN ('A','R'))
              THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_REPLICA_TRIGGER_UNSUPPORTED'; END IF;
          END $guard$;
          CREATE TEMP TABLE ${meta}(relid oid PRIMARY KEY,schema_name text,table_name text,temp_name text,
            row_count bigint,row_hash text,insert_columns text,has_always_identity boolean) ON COMMIT PRESERVE ROWS;
          CREATE TEMP TABLE ${state}(key text PRIMARY KEY,value text) ON COMMIT PRESERVE ROWS;
          CREATE TEMP TABLE ${sequences}(relid oid PRIMARY KEY,schema_name text,sequence_name text,last_value bigint,is_called boolean) ON COMMIT PRESERVE ROWS;
          CREATE TEMP TABLE ${dependencies}(name text PRIMARY KEY,row_count bigint,row_hash text) ON COMMIT PRESERVE ROWS;
          INSERT INTO ${state} VALUES('metadata',${metadataExpression}),('captured_at',clock_timestamp()::text);
          ${dependencySetup}
          DO $capture$
          DECLARE r record; s record; temp_table text; actual_count bigint; actual_hash text; cols text; has_identity boolean;
          BEGIN
            FOR r IN SELECT c.oid,n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname IN (${schemasSql}) AND c.relkind='r' ORDER BY c.oid
            LOOP
              temp_table:=${q(token + '_t_')}||r.oid::text;
              EXECUTE format('CREATE TEMP TABLE %I ON COMMIT PRESERVE ROWS AS TABLE %I.%I',temp_table,r.nspname,r.relname);
              EXECUTE format(${q(fingerprintDynamic)},r.nspname,r.relname) INTO actual_count,actual_hash;
              SELECT string_agg(format('%I',a.attname),',' ORDER BY a.attnum),coalesce(bool_or(a.attidentity='a'),false)
                INTO cols,has_identity FROM pg_attribute a WHERE a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated='';
              IF cols IS NULL THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_NO_INSERTABLE_COLUMNS'; END IF;
              INSERT INTO ${meta} VALUES(r.oid,r.nspname,r.relname,temp_table,actual_count,actual_hash,cols,has_identity);
            END LOOP;
            IF NOT EXISTS(SELECT FROM ${meta}) THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_EMPTY_RELATION_SCOPE'; END IF;
            FOR r IN SELECT c.oid,n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname IN (${schemasSql}) AND c.relkind='S' ORDER BY c.oid
            LOOP
              EXECUTE format('SELECT last_value,is_called FROM %I.%I',r.nspname,r.relname) INTO s;
              INSERT INTO ${sequences} VALUES(r.oid,r.nspname,r.relname,s.last_value,s.is_called);
            END LOOP;
          END $capture$;
          COMMIT;
          SELECT jsonb_build_object('capturedAt',(SELECT value FROM ${state} WHERE key='captured_at'),
            'replicationRole',current_setting('session_replication_role'),
            'metadataSha256',(SELECT value FROM ${state} WHERE key='metadata'),
            'tableCount',(SELECT count(*) FROM ${meta}),
            'tables',(SELECT jsonb_agg(jsonb_build_object('oid',relid,'schema',schema_name,'table',table_name,'rows',row_count,'sha256',row_hash) ORDER BY relid) FROM ${meta}),
            'dataSha256',(SELECT encode(sha256(convert_to(jsonb_agg(jsonb_build_array(relid,row_count,row_hash) ORDER BY relid)::text,'UTF8')),'hex') FROM ${meta}),
            'sequences',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY relid),'[]'::jsonb) FROM ${sequences} s),
            'dependencies',(SELECT jsonb_agg(to_jsonb(d) ORDER BY name) FROM ${dependencies} d));`, 120_000);
        const result = parseOne(raw);
        assert.equal(result.replicationRole, 'origin');
        report.capture = { ...result, wallMs: Date.now() - started };
        captured = true;
        return report.capture;
      } catch (error) { return failed(error); }
    },

    async restore() {
      assert.ok(captured && !cleaned, 'Capture before restore');
      const started = Date.now();
      try {
        const raw = await connection.exec(`BEGIN;
          DO $before$ DECLARE actual_count bigint; actual_hash text; BEGIN
            ${guard}
            IF ${metadataExpression} IS DISTINCT FROM (SELECT value FROM ${state} WHERE key='metadata')
              THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_RELATION_METADATA_CHANGED'; END IF;
            ${dependencyCheck}
          END $before$;
          SET LOCAL session_replication_role=replica;
          DO $restore$ DECLARE r record; actual_count bigint; actual_hash text; s record; BEGIN
            FOR r IN SELECT * FROM ${meta} ORDER BY relid LOOP
              EXECUTE format('DELETE FROM %I.%I',r.schema_name,r.table_name);
            END LOOP;
            -- CHECK constraints still run under replica mode. Restore policy
            -- rows and room/session identities before dependent engine rows.
            FOR r IN SELECT * FROM ${meta} ORDER BY
              CASE WHEN table_name LIKE '%polic%' THEN 0
                WHEN schema_name='ink_product' AND table_name='rooms' THEN 1
                WHEN schema_name='ink_product_engine' AND table_name IN ('ink_sessions_v1','ink_s3_sessions_v1') THEN 2
                ELSE 3 END,relid LOOP
              EXECUTE format('INSERT INTO %I.%I (%s) %s SELECT %s FROM pg_temp.%I',
                r.schema_name,r.table_name,r.insert_columns,
                CASE WHEN r.has_always_identity THEN 'OVERRIDING SYSTEM VALUE' ELSE '' END,
                r.insert_columns,r.temp_name);
            END LOOP;
            FOR r IN SELECT * FROM ${meta} ORDER BY relid LOOP
              EXECUTE format(${q(fingerprintDynamic)},r.schema_name,r.table_name) INTO actual_count,actual_hash;
              IF actual_count IS DISTINCT FROM r.row_count OR actual_hash IS DISTINCT FROM r.row_hash
                THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_ROW_MISMATCH: %.%',r.schema_name,r.table_name; END IF;
            END LOOP;
            FOR r IN SELECT * FROM ${sequences} ORDER BY relid LOOP
              PERFORM pg_catalog.setval(r.relid::regclass,r.last_value,r.is_called);
              EXECUTE format('SELECT last_value,is_called FROM %I.%I',r.schema_name,r.sequence_name) INTO s;
              IF s.last_value IS DISTINCT FROM r.last_value OR s.is_called IS DISTINCT FROM r.is_called
                THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_SEQUENCE_MISMATCH'; END IF;
            END LOOP;
          END $restore$;
          SET LOCAL session_replication_role=origin;
          DO $after$ DECLARE actual_count bigint; actual_hash text; BEGIN
            ${guard}
            IF ${metadataExpression} IS DISTINCT FROM (SELECT value FROM ${state} WHERE key='metadata')
              THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_RELATION_METADATA_CHANGED_AFTER'; END IF;
            ${dependencyCheck}
          END $after$;
          COMMIT;
          SELECT jsonb_build_object('restoredAt',clock_timestamp(),'replicationRole',current_setting('session_replication_role'),
            'verifiedTableCount',(SELECT count(*) FROM ${meta}),'verifiedSequenceCount',(SELECT count(*) FROM ${sequences}),
            'metadataSha256',${metadataExpression},
            'baselineDataSha256',(SELECT encode(sha256(convert_to(jsonb_agg(jsonb_build_array(relid,row_count,row_hash) ORDER BY relid)::text,'UTF8')),'hex') FROM ${meta}),
            'allRowsCompared',true,'allDependenciesCompared',true);`, 120_000);
        const result = parseOne(raw);
        assert.equal(result.replicationRole, 'origin');
        assert.equal(result.metadataSha256, report.capture.metadataSha256);
        assert.equal(result.baselineDataSha256, report.capture.dataSha256);
        const record = { ...result, index: report.restores.length, wallMs: Date.now() - started };
        report.restores.push(record);
        return record;
      } catch (error) { return failed(error); }
    },

    async cleanup() {
      if (cleaned) return report.cleanup;
      if (!captured) { cleaned = true; report.cleanup = { captured: false, noOwnedSnapshot: true }; return report.cleanup; }
      try {
        const raw = await connection.exec(`DO $cleanup$ DECLARE r record; BEGIN
          IF current_setting('session_replication_role')<>'origin' THEN RAISE EXCEPTION 'ROULETTE_SNAPSHOT_CLEANUP_ROLE'; END IF;
          FOR r IN SELECT temp_name FROM ${meta} LOOP EXECUTE format('DROP TABLE pg_temp.%I',r.temp_name); END LOOP;
        END $cleanup$;
        DROP TABLE pg_temp.${meta},pg_temp.${sequences},pg_temp.${dependencies},pg_temp.${state};
        SELECT jsonb_build_object('cleanedAt',clock_timestamp(),'replicationRole',current_setting('session_replication_role'),
          'remainingOwnedTables',(SELECT count(*) FROM pg_class WHERE relnamespace=pg_my_temp_schema() AND left(relname,${token.length})=${q(token)}));`);
        const result = parseOne(raw);
        assert.equal(result.replicationRole, 'origin');
        assert.equal(result.remainingOwnedTables, 0);
        report.cleanup = result; cleaned = true;
        return result;
      } catch (error) { return failed(error); }
    }
  };
}
