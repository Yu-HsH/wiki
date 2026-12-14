// Strict semantic comparison for the disposable DB78 roulette experiment.
// No product function, role, table, clock, RNG or sequence is changed here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const SCHEMAS = ['ink_product', 'ink_product_engine', 'ink_product_events'];
const UUID_SOURCE = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const UUID = new RegExp('^' + UUID_SOURCE + '$');
const IDENT = /^[a-z_][a-z0-9_]*$/;
const HASH = /^[0-9a-f]{64}$/;
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const qi = value => '"' + String(value).replaceAll('"', '""') + '"';
const RECEIPTS = 'ink_product_engine.ink_receipts_v1';
const SIGNALS = 'ink_product_events.signals_v1';
const AUDITS = {
  [RECEIPTS]: { column:'committed_at', keys:['session_id','receipt_id'] },
  [SIGNALS]: { column:'changed_at', keys:['room_id','recipient_id'] },
};

const liveCatalogSql = `SELECT coalesce(jsonb_agg(jsonb_build_object(
  'schema',n.nspname,'name',c.relname,'kind',c.relkind,'partition',c.relispartition)
  ORDER BY n.nspname,c.relname),'[]'::jsonb)
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname IN (${SCHEMAS.map(q).join(',')}) AND c.relkind IN ('r','p','S')`;

function object(value, label) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), label);
}

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  if (typeof value === 'number') assert.ok(Number.isFinite(value) &&
    (Number.isSafeInteger(value) || !Number.isInteger(value)), 'Unsafe JSON number in parity input');
  assert.notEqual(value, undefined, 'Undefined is not a database JSON value');
  return JSON.stringify(value);
}

const hash = value => createHash('sha256').update(stable(value)).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const sortedKeys = value => Object.keys(value).sort();

function parseJson(raw) {
  const value = typeof raw === 'string' ? JSON.parse(raw.trim()) : raw;
  assert.notEqual(value, undefined);
  return value;
}

function assertCatalog(catalog) {
  assert.ok(Array.isArray(catalog) && catalog.length > 0, 'Nonempty product relation catalog required');
  const names = new Set();
  for (const r of catalog) {
    assert.ok(SCHEMAS.includes(r.schema) && IDENT.test(r.name), 'Unexpected relation name');
    assert.ok(['r','S'].includes(r.kind) && !r.partition, 'Partitioned/inherited capture is unsupported');
    assert.ok(!names.has(r.schema + '.' + r.name), 'Repeated relation');
    names.add(r.schema + '.' + r.name);
  }
  assert.ok(names.has(RECEIPTS) && names.has(SIGNALS), 'Required audited relations missing');
}

/**
 * Read all table fingerprints and all sequence states on one statement snapshot.
 * The first call exports a UUID corpus and the narrow audit baseline, without
 * exporting wiki documents/links or other table rows. Later calls export complete
 * rows only for tables whose full-row fingerprint changed relative to `baseline`.
 * `response` is the tested function result, captured by the caller, not re-read.
 * Use the same baseline/catalog for every arm of one scenario. The supplied
 * connection must be a local admin observer, outside the measured backend.
 */
export async function captureRouletteSnapshot({ connection, response = null, catalog, baseline } = {}) {
  assert.ok(connection && typeof connection.exec === 'function', 'Persistent SQL connection required');
  catalog ??= baseline?.catalog ?? parseJson(await connection.exec(`SELECT (${liveCatalogSql});`));
  assertCatalog(catalog);
  const tables = catalog.filter(r => r.kind === 'r');
  if (baseline) {
    object(baseline.fingerprints, 'Missing baseline fingerprints');
    assert.equal(stable(catalog), stable(baseline.catalog), 'Baseline catalog changed');
    assert.deepEqual(sortedKeys(baseline.fingerprints), tables.map(r => r.schema + '.' + r.name).sort());
  }
  const ctes = [], selects = [];
  for (const [i, r] of tables.entries()) {
    const name = r.schema + '.' + r.name;
    const relation = qi(r.schema) + '.' + qi(r.name);
    const old = baseline?.fingerprints[name];
    if (old) assert.ok(Number.isSafeInteger(old.rows) && old.rows >= 0 && HASH.test(old.sha256));
    ctes.push(`r${i} AS MATERIALIZED (
      SELECT to_jsonb(t) AS j,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS h
      FROM ${relation} t),
      f${i} AS (SELECT count(*)::integer AS n,
        encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8')),'hex') AS h FROM r${i})`);
    const changed = old ? `(n<>${old.rows} OR h<>${q(old.sha256)})` : 'false';
    const ids = baseline ? 'NULL::jsonb' : `(SELECT coalesce(jsonb_agg(DISTINCT found.parts[1]),'[]'::jsonb)
      FROM r${i} CROSS JOIN LATERAL regexp_matches(j::text,${q(UUID_SOURCE)},'g') AS found(parts))`;
    selects.push(`SELECT ${q(name)} AS name,n,h,
      CASE WHEN ${changed} THEN (SELECT coalesce(jsonb_agg(j),'[]'::jsonb) FROM r${i}) ELSE NULL::jsonb END AS rows,
      ${ids} AS ids FROM f${i}`);
  }
  const sequences = catalog.filter(r => r.kind === 'S');
  const sequenceSql = sequences.length ? `(SELECT jsonb_object_agg(name,state) FROM (
    ${sequences.map(r => `SELECT ${q(r.schema + '.' + r.name)} AS name,
      jsonb_build_object('lastValue',last_value::text,'isCalled',is_called) AS state
      FROM ${qi(r.schema)}.${qi(r.name)}`).join('\nUNION ALL\n')}) ss)` : `'{}'::jsonb`;
  const auditSql = baseline ? 'NULL::jsonb' : `jsonb_build_object(
    ${q(RECEIPTS)},(SELECT coalesce(jsonb_agg(jsonb_build_object('session_id',session_id,
      'receipt_id',receipt_id,'committed_at',committed_at)),'[]'::jsonb) FROM ${RECEIPTS}),
    ${q(SIGNALS)},(SELECT coalesce(jsonb_agg(jsonb_build_object('room_id',room_id,
      'recipient_id',recipient_id,'changed_at',changed_at)),'[]'::jsonb) FROM ${SIGNALS}))`;
  const sql = `WITH ${ctes.join(',\n')}, all_data AS (${selects.join('\nUNION ALL\n')})
    SELECT jsonb_build_object(
      'version',1,'catalog',(${liveCatalogSql}),
      'fingerprints',(SELECT jsonb_object_agg(name,jsonb_build_object('rows',n,'sha256',h)) FROM all_data),
      'tables',(SELECT coalesce(jsonb_object_agg(name,rows) FILTER(WHERE rows IS NOT NULL),'{}'::jsonb) FROM all_data),
      'sequences',${sequenceSql},
      'fixedUuids',${baseline ? `'[]'::jsonb` : `(SELECT coalesce(jsonb_agg(DISTINCT u.value),'[]'::jsonb)
        FROM all_data d CROSS JOIN LATERAL jsonb_array_elements(d.ids) u(value))`},
      'auditBaseline',${auditSql},
      'validation',jsonb_build_object(
        'localOnly',inet_server_addr() IS NULL AND current_database()='postgres'
          AND current_setting('app.s5_latency_profile',true)='local-only',
        'receipts',(SELECT jsonb_build_object('rows',count(*)::integer,
          'invalidFingerprints',count(*) FILTER(WHERE payload_fingerprint IS DISTINCT FROM
            sha256(convert_to(canonical_payload::text,'UTF8')))::integer)
          FROM ${RECEIPTS}))
    );`;
  const result = parseJson(await connection.exec(sql, 120_000));
  assert.equal(result.validation.localOnly, true, 'Comparison capture requires the isolated local socket');
  assert.equal(stable(result.catalog), stable(catalog), 'Product relation catalog changed during capture');
  assert.equal(result.validation.receipts.invalidFingerprints, 0, 'Stored receipt fingerprint is invalid');
  assert.equal(result.validation.receipts.rows, result.fingerprints[RECEIPTS].rows);
  assert.ok(Array.isArray(result.fixedUuids) && result.fixedUuids.every(id => UUID.test(id)));
  result.response = response;
  result.capturePolicy = baseline ? 'changed-table-rows-and-full-fingerprints' : 'full-fingerprints-and-fixed-uuid-corpus';
  result.observerSqlSha256 = createHash('sha256').update(sql).digest('hex');
  return result;
}

function collectUuids(value, found = new Set()) {
  if (typeof value === 'string' && UUID.test(value)) found.add(value);
  else if (Array.isArray(value)) for (const child of value) collectUuids(child, found);
  else if (value && typeof value === 'object') for (const child of Object.values(value)) collectUuids(child, found);
  return found;
}

function microseconds(value) {
  assert.equal(typeof value, 'string', 'Audit time must be a timestamp string');
  const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d(?::?\d\d)?)$/.exec(value);
  assert.ok(m, 'Unsupported audit timestamp format');
  let offset = m[4];
  if (/^[+-]\d\d$/.test(offset)) offset += ':00';
  const base = Date.parse(m[1] + 'T' + m[2] + offset);
  assert.ok(Number.isFinite(base), 'Non-finite audit timestamp');
  return BigInt(base) * 1000n + BigInt((m[3] ?? '').padEnd(6, '0'));
}

function auditKey(row, keys) {
  return stable(keys.map(key => {
    assert.ok(Object.hasOwn(row,key), 'Missing audit row identity');
    return row[key];
  }));
}

function validateSnapshot(snapshot, before, label) {
  object(snapshot, label);
  assert.equal(snapshot.version, 1);
  assert.equal(stable(snapshot.catalog), stable(before.catalog), label + ': catalog mismatch');
  assert.deepEqual(sortedKeys(snapshot.fingerprints), sortedKeys(before.fingerprints), label + ': table scope mismatch');
  assert.equal(snapshot.validation?.localOnly, true, label + ': local capture guard');
  assert.equal(snapshot.validation?.receipts?.invalidFingerprints, 0, label + ': invalid receipt fingerprint');
  if (snapshot.fingerprints[RECEIPTS])
    assert.equal(snapshot.validation.receipts.rows, snapshot.fingerprints[RECEIPTS].rows, label + ': receipt count');
  object(snapshot.tables, label + ': changed-table rows missing');
  const changed = [];
  for (const table of sortedKeys(before.fingerprints)) {
    const fp = snapshot.fingerprints[table];
    assert.ok(Number.isSafeInteger(fp.rows) && fp.rows >= 0 && HASH.test(fp.sha256), label + ': malformed fingerprint');
    if (stable(fp) !== stable(before.fingerprints[table])) {
      changed.push(table);
      assert.ok(Array.isArray(snapshot.tables[table]), label + ': changed rows omitted for ' + table);
      assert.equal(snapshot.tables[table].length, fp.rows, label + ': row count does not match ' + table);
    } else assert.ok(!Object.hasOwn(snapshot.tables,table), label + ': unchanged table must use its full-row fingerprint');
  }
  assert.deepEqual(sortedKeys(snapshot.tables), changed, label + ': unexpected table output');
  return changed;
}

function prepare(snapshot, before, fixed, window, allowFingerprint, label) {
  const result = {response:clone(snapshot.response), tables:clone(snapshot.tables)};
  const normalized = {audit:{},receiptFingerprints:0};
  let lower,upper;
  if (window) {
    lower = microseconds(window.start); upper = microseconds(window.end);
    assert.ok(lower <= upper, label + ': inverted operation interval');
  }
  for (const [table, rule] of Object.entries(AUDITS)) {
    if (!result.tables[table]) continue;
    if (window) {
      assert.ok(Array.isArray(before.auditBaseline?.[table]), 'Audit normalization needs its exact baseline');
      const old = new Map(before.auditBaseline[table].map(row => [auditKey(row,rule.keys),row[rule.column]]));
      let count = 0;
      for (const row of result.tables[table]) {
        const previous = old.get(auditKey(row,rule.keys));
        if (row[rule.column] === previous) continue;
        const current = microseconds(row[rule.column]);
        assert.ok(current >= lower && current <= upper,
          label + ': ' + table + '.' + rule.column + ' lies outside its measured operation interval');
        row[rule.column] = {s5ValidatedWallClock:table + '.' + rule.column};
        count++;
      }
      normalized.audit[table + '.' + rule.column] = count;
    }
  }
  if (allowFingerprint) {
    // Only new receipt rows may contain a digest of freshly generated IDs.
    // The SQL capture has independently recomputed every stored fingerprint.
    for (const row of result.tables[RECEIPTS] ?? []) {
      if (fixed.has(row.receipt_id)) continue;
      assert.ok(/^\\x[0-9a-f]{64}$/.test(row.payload_fingerprint), 'Invalid bytea fingerprint format');
      row.payload_fingerprint = {s5ValidatedDigest:'sha256(canonical_payload::text)'};
      normalized.receiptFingerprints++;
    }
  }
  return {value:result,normalized};
}

function shape(value, fixed, local = new Map()) {
  if (typeof value === 'string' && UUID.test(value)) {
    if (fixed.has(value)) return ['fixedUuid',value];
    if (!local.has(value)) local.set(value,local.size);
    return ['newUuid',local.get(value)];
  }
  if (Array.isArray(value)) return ['array',...value.map(v => shape(v,fixed,local))];
  if (value && typeof value === 'object') return ['object',...Object.keys(value).sort()
    .map(k => [k,shape(value[k],fixed,local)])];
  return [typeof value,value];
}

/**
 * Compare complete game state up to a *bijective* renaming of newly created UUIDs.
 * Fixture UUIDs and explicitly fixed UUIDs cannot change. UUIDs shared by both
 * outputs are fixed conservatively as well (useful for parity-only child IDs).
 * Response/nested JSON arrays are ordered. Only top-level table row arrays are
 * multisets. Every other scalar, receipt, version, FIFO sequence and relation
 * count is preserved. No generic timestamp/key exclusion is provided.
 *
 * Optional auditWindows is {baseline:{start,end},candidate:{start,end}} with DB
 * clock timestamps measured around each operation. It validates and replaces
 * only changed receipt.committed_at and signal.changed_at values. Existing audit
 * values remain exact. It does not touch effect starts/expiry or authority time.
 */
export function compareRouletteSnapshots({ before, baseline, candidate, fixedUuids = [],
  auditWindows, allowValidatedReceiptFingerprint = false, maxSteps = 200_000 } = {}) {
  const result = {equal:false, policy:'full-state-bijective-uuid-comparison-v1',
    changedTables:[],unchangedTables:[],rowsCompared:0,newUuidPairs:0,steps:0};
  let bestFailure = null, rank = 0;
  try {
    object(before,'Missing scenario baseline');
    assert.equal(before.version,1);
    object(before.fingerprints,'Missing scenario fingerprints');
    assert.ok(Array.isArray(before.fixedUuids) && before.fixedUuids.every(v => UUID.test(v)), 'Missing fixture UUID corpus');
    assert.ok(Number.isSafeInteger(maxSteps) && maxSteps > 0);
    const fixed = new Set([...before.fixedUuids,...fixedUuids]);
    assert.ok([...fixed].every(v => UUID.test(v)), 'Invalid fixed UUID');
    const leftChanged = validateSnapshot(baseline,before,'baseline');
    const rightChanged = validateSnapshot(candidate,before,'candidate');
    assert.deepEqual(leftChanged,rightChanged,'Different tables changed');
    result.changedTables = leftChanged;
    result.unchangedTables = sortedKeys(before.fingerprints).filter(k => !leftChanged.includes(k));
    assert.equal(stable(baseline.sequences),stable(candidate.sequences),'Sequence state differs (not normalized)');
    const shared = collectUuids({response:baseline.response,tables:baseline.tables});
    const candidateIds = collectUuids({response:candidate.response,tables:candidate.tables});
    for (const id of shared) if (candidateIds.has(id)) fixed.add(id);
    const left = prepare(baseline,before,fixed,auditWindows?.baseline,
      allowValidatedReceiptFingerprint,'baseline');
    const right = prepare(candidate,before,fixed,auditWindows?.candidate,
      allowValidatedReceiptFingerprint,'candidate');
    if (auditWindows) assert.ok(auditWindows.baseline && auditWindows.candidate,'Both audit intervals are required');
    assert.equal(stable(left.normalized),stable(right.normalized),'Different audited fields changed');
    result.normalization = left.normalized;
    const leftIds = collectUuids(left.value), rightIds = collectUuids(right.value);
    const leftNew = [...leftIds].filter(id => !fixed.has(id));
    const rightNew = [...rightIds].filter(id => !fixed.has(id));
    assert.equal(leftNew.length,rightNew.length,'Different number of newly generated UUIDs');
    const forward = new Map(), reverse = new Map(), trail = [];
    function rollback(checkpoint) {
      while (trail.length > checkpoint) {
        const a = trail.pop(), b = forward.get(a);
        forward.delete(a); reverse.delete(b);
      }
    }
    function fail(path,reason,a,b) {
      const depth = path.split('/').length;
      if (!bestFailure || rank > bestFailure.rank || (rank === bestFailure.rank && depth > bestFailure.depth)) {
        const small = v => typeof v === 'string' ? v.slice(0,160) :
          v === null || typeof v !== 'object' ? v : Array.isArray(v) ? `[array:${v.length}]` : `[object:${Object.keys(v).length}]`;
        bestFailure = {path,reason,left:small(a),right:small(b),rank,depth};
      }
      return false;
    }
    function match(a,b,path) {
      result.steps++;
      if (result.steps > maxSteps) throw new Error('Comparison search budget exhausted; no equivalence established');
      if (a === null || b === null) return a === b || fail(path,'null mismatch',a,b);
      if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b)) return fail(path,'type mismatch',a,b);
      if (typeof a === 'string' && UUID.test(a)) {
        if (!UUID.test(b)) return fail(path,'UUID replaced by a non-UUID',a,b);
        if (fixed.has(a) || fixed.has(b)) return a === b || fail(path,'fixed UUID changed',a,b);
        if (forward.has(a)) return forward.get(a) === b || fail(path,'UUID reference changed',a,b);
        if (reverse.has(b)) return fail(path,'Two UUID identities collapsed',a,b);
        forward.set(a,b); reverse.set(b,a); trail.push(a); return true;
      }
      if (Array.isArray(a)) {
        if (a.length !== b.length) return fail(path,'array length changed',a,b);
        return a.every((v,i) => match(v,b[i],path + '/' + i));
      }
      if (typeof a === 'object') {
        const ak = Object.keys(a).sort(), bk = Object.keys(b).sort();
        if (stable(ak) !== stable(bk)) return fail(path,'object keys changed',ak,bk);
        return ak.every(k => match(a[k],b[k],path + '/' + k));
      }
      return Object.is(a,b) || fail(path,'scalar changed',a,b);
    }
    if (!match(left.value.response,right.value.response,'response')) {
      result.reason = 'response differs'; result.difference = bestFailure; return result;
    }
    const jobs = [], used = new Map();
    for (const table of leftChanged) {
      const ls = left.value.tables[table], rs = right.value.tables[table];
      assert.equal(ls.length,rs.length,table + ': row count changed');
      result.rowsCompared += ls.length;
      const lg = new Map(), rg = new Map();
      for (const [rows,groups] of [[ls,lg],[rs,rg]]) for (const row of rows) {
        const key = stable(shape(row,fixed));
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(row);
      }
      assert.deepEqual([...lg.keys()].sort(),[...rg.keys()].sort(),table + ': row values/shapes differ');
      let group = 0;
      for (const [key,rows] of lg) {
        const alternatives = rg.get(key);
        assert.equal(rows.length,alternatives.length,table + ': row multiplicity changed');
        const tag = table + '#' + group++;
        used.set(tag,new Set());
        // Rows containing no variable UUID are already identical by shape.
        if (![...collectUuids(rows)].some(id => !fixed.has(id))) continue;
        for (const row of rows) jobs.push({table,tag,row,alternatives});
      }
    }
    jobs.sort((a,b) => a.alternatives.length - b.alternatives.length || a.table.localeCompare(b.table));
    function solve(index) {
      if (index === jobs.length) return true;
      const job = jobs[index], occupied = used.get(job.tag);
      rank = index + 1;
      for (let i = 0; i < job.alternatives.length; i++) {
        if (occupied.has(i)) continue;
        const checkpoint = trail.length;
        if (match(job.row,job.alternatives[i],job.table + '/row')) {
          occupied.add(i);
          if (solve(index + 1)) return true;
          occupied.delete(i);
        }
        rollback(checkpoint);
      }
      return false;
    }
    if (!solve(0)) {
      result.reason = 'No consistent UUID bijection preserves all rows and references';
      result.difference = bestFailure; return result;
    }
    assert.equal(forward.size,leftNew.length,'Not every new UUID was bound');
    assert.equal(reverse.size,rightNew.length,'Not every candidate UUID was bound');
    result.equal = true;
    result.newUuidPairs = forward.size;
    result.uuidMap = Object.fromEntries([...forward.entries()].sort(([a],[b]) => a.localeCompare(b)));
    result.referenceResponseSha256 = hash(left.value.response);
    result.sequenceStateSha256 = hash(baseline.sequences);
    return result;
  } catch (error) {
    result.reason = String(error?.message ?? error).slice(0,1500);
    if (bestFailure) result.difference = bestFailure;
    return result;
  }
}

export function assertRouletteEquivalent(options) {
  const result = compareRouletteSnapshots(options);
  assert.equal(result.equal,true,JSON.stringify(result));
  return result;
}

export function selfTestRouletteComparator() {
  const a='10000000-0000-4000-9000-000000000001', b='10000000-0000-4000-9000-000000000002';
  const x='20000000-0000-4000-9000-000000000001', y='20000000-0000-4000-9000-000000000002';
  const u='30000000-0000-4000-9000-000000000001', v='30000000-0000-4000-9000-000000000002';
  const table='ink_product_engine.example';
  const zeroTime='2026-12-15T00:00:00.000000+00:00';
  const before={version:1,catalog:[{schema:'ink_product_engine',name:'example',kind:'r',partition:false}],
    fingerprints:{[table]:{rows:0,sha256:hash([])}},fixedUuids:[a,b],auditBaseline:{},sequences:{},tables:{}};
  function snap(rows,response={ok:true}) {
    return {version:1,catalog:before.catalog,fingerprints:{[table]:{rows:rows.length,sha256:hash(rows)}},
      tables:{[table]:rows},sequences:{},response,validation:{localOnly:true,receipts:{invalidFingerprints:0,rows:0}}};
  }
  const base=snap([{id:x,target:a,other:y,n:1},{id:y,target:b,other:x,n:2}],{ok:true,children:[x,y]});
  const cand=snap([{id:v,target:b,other:u,n:2},{id:u,target:a,other:v,n:1}],{ok:true,children:[u,v]});
  let checks=0;
  function check(expected,options) {
    const result=compareRouletteSnapshots({before,baseline:base,candidate:cand,...options});
    assert.equal(result.equal,expected,JSON.stringify(result));checks++;return result;
  }
  check(true);
  check(true,{candidate:clone(base)});
  check(false,{candidate:snap([{id:v,target:a,other:u,n:2},{id:u,target:a,other:v,n:1}],cand.response)});
  check(false,{candidate:snap([{id:u,target:b,other:u,n:2},{id:u,target:a,other:u,n:1}],{ok:true,children:[u,u]})});
  check(false,{candidate:snap(cand.tables[table],{ok:true,children:[v,u]})});
  check(false,{candidate:snap([cand.tables[table][0]],cand.response)});
  check(false,{candidate:snap([...cand.tables[table],cand.tables[table][0]],cand.response)});
  check(false,{candidate:snap([{...cand.tables[table][0],n:3},cand.tables[table][1]],cand.response)});
  check(false,{candidate:{...cand,sequences:{queue:{lastValue:'2',isCalled:true}}}});
  check(false,{candidate:{...cand,validation:{localOnly:true,receipts:{invalidFingerprints:1,rows:0}}}});
  check(false,{candidate:{...cand,tables:{}}});
  check(false,{candidate:{...cand,catalog:[]}});
  check(false,{maxSteps:1});
  check(false,{candidate:snap(cand.tables[table],{ok:true,children:[u,v],extra:1})});
  check(false,{candidate:snap(cand.tables[table],{ok:false,children:[u,v]})});
  const unorderedBase=snap([{id:x,peer:y},{id:y,peer:x}],{ok:true});
  const unorderedCandidate=snap([{id:v,peer:u},{id:u,peer:v}],{ok:true});
  check(true,{baseline:unorderedBase,candidate:unorderedCandidate});
  check(false,{baseline:unorderedBase,candidate:snap([{id:u,peer:u},{id:v,peer:v}],{ok:true})});

  const auditBefore=clone(before);
  auditBefore.fingerprints[RECEIPTS]={rows:0,sha256:hash([])};
  auditBefore.auditBaseline[RECEIPTS]=[];
  const fingerprint='\\x'+'0'.repeat(64);
  function withAudit(s,id,time,fp=fingerprint) {
    const copy=clone(s),row={session_id:a,receipt_id:id,committed_at:time,payload_fingerprint:fp,
      canonical_payload:{operation:'attack',payload:{grantId:id}},authority_received_at:zeroTime};
    copy.tables[RECEIPTS]=[row];copy.fingerprints[RECEIPTS]={rows:1,sha256:hash([row])};
    copy.validation.receipts.rows=1;return copy;
  }
  const ab=withAudit(base,x,'2026-12-15T00:00:01.000001+00:00');
  const ac=withAudit(cand,u,'2026-12-15T00:00:02.000002+00:00');
  const windows={baseline:{start:'2026-12-15T00:00:01.000000+00:00',end:'2026-12-15T00:00:01.000003+00:00'},
    candidate:{start:'2026-12-15T00:00:02.000000+00:00',end:'2026-12-15T00:00:02.000003+00:00'}};
  check(false,{before:auditBefore,baseline:ab,candidate:ac});
  check(true,{before:auditBefore,baseline:ab,candidate:ac,auditWindows:windows});
  check(false,{before:auditBefore,baseline:ab,candidate:ac,auditWindows:{...windows,candidate:windows.baseline}});
  const expired=clone(ac);expired.tables[RECEIPTS][0].authority_received_at='2026-12-15T00:00:00.001000+00:00';
  check(false,{before:auditBefore,baseline:ab,candidate:expired,auditWindows:windows});
  const differentDigest=withAudit(cand,u,'2026-12-15T00:00:02.000002+00:00','\\x'+'1'.repeat(64));
  check(false,{before:auditBefore,baseline:ab,candidate:differentDigest,auditWindows:windows});
  check(true,{before:auditBefore,baseline:ab,candidate:differentDigest,auditWindows:windows,allowValidatedReceiptFingerprint:true});
  return {passed:true,checks};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.deepEqual(process.argv.slice(2),['--self-test']);
  console.log(JSON.stringify(selfTestRouletteComparator()));
}
