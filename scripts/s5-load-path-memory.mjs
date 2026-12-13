// Opt-in DB78 companion to s5-load-burst. Use the same disposable, prepared room.
// Only the tested public RPC and the constant observer run on the measured socket.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const json = value => q(JSON.stringify(value)) + '::jsonb';
const contextSql = `WITH groups AS (
  SELECT name,count(*) n,sum(total_bytes) reserved,sum(used_bytes) used
  FROM pg_catalog.pg_backend_memory_contexts GROUP BY name
) SELECT jsonb_build_object('pid',pg_backend_pid(),'reserved',sum(reserved),'used',sum(used),
  'contexts',sum(n),'groups',jsonb_object_agg(name,jsonb_build_array(n,reserved,used))) FROM groups;`;

export async function sample(socket, counters, previous) {
  // After COMMIT, with local role and claims reset. Never save context identifiers or SQL.
  const row = JSON.parse(await socket.exec(contextSql));
  assert.ok(row.used > 0 && row.reserved >= row.used);
  const {processes, atMs, endedAtMs} = await counters();
  const proc = processes.find(p => p.pid === row.pid);
  assert.ok(proc, 'Missing measured socket PID');
  if (previous) {
    assert.equal(row.pid, previous.pid);
    assert.equal(proc.startedTicks, previous.startedTicks);
  }
  return {...row, ...proc, atMs, endedAtMs};
}

export function delta(after, before) {
  return {
    reservedBytes: after.reserved - before.reserved,
    usedBytes: after.used - before.used,
    anonKiB: after.anonKiB - before.anonKiB,
  };
}

async function callPath(socket, f, frames, path, requests) {
  const room = q(f.room) + '::uuid', binding = json(f.binding);
  const args = `${room},${q(f.session)}::uuid,${binding}`;
  const {currentPageId:pageId, currentRevisionId:revisionId, currentSnapshotId:snapshotId,
    progressVersion} = frames[0].self;
  const frame = {pageId, revisionId, snapshotId, progressVersion:String(progressVersion)};
  let action, requestId, rpc;
  if (path === 'room') {
    rpc = `public.get_group_items_product_room_v1(${room},${binding})`;
  } else if (path === 'state') {
    rpc = `public.get_group_items_product_state_v1(${args})`;
  } else if (path === 'document') {
    rpc = `public.get_group_items_product_document_v1(${args},${json(frame)})`;
  } else {
    assert.ok(['moves','ink','roulette'].includes(path));
    action = requests(f, frames, path)[path === 'ink' ? 1 : 0];
    assert.equal(action.operation, {moves:'normal_link', ink:'attack', roulette:'roulette'}[path]);
    requestId = randomUUID();
    rpc = `public.act_group_items_product_v1(${args},${q(requestId)}::uuid,
      ${q(action.operation)}::text,${json(action.payload)})`;
  }
  const actor = f.users[action?.actor ?? 0].id;
  const response = JSON.parse(await socket.exec(`BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claims=${q(JSON.stringify({role:'authenticated',sub:actor}))};
    SET LOCAL request.jwt.claim.sub=${q(actor)};
    SELECT ${rpc};
    COMMIT;`));
  if (path === 'room') {
    assert.equal(response.roomId, f.room);
    assert.equal(response.phase, 'playing');
    assert.equal(response.players.length, 8);
    return {phase:response.phase};
  }
  const {scope, body} = response;
  assert.equal(scope.actorId, actor);
  assert.equal(scope.sessionId, f.session);
  if (path === 'state') {
    assert.equal(body.code, 'STATE');
    assert.equal(body.self.status, 'playing');
    assert.equal(body.self.currentSnapshotId, snapshotId);
    return {code:body.code};
  }
  if (path === 'document') {
    for (const [key, value] of Object.entries(frame)) assert.equal(body[key], value);
    assert.ok(body.documentHtml?.length);
    return {htmlBytes:Buffer.byteLength(body.documentHtml), links:body.links.length};
  }
  assert.equal(body.requestId, requestId);
  assert.equal(body.operation, action.operation);
  assert.equal(body.ok, true, 'Action rejected: ' + body.code);
  if (path === 'moves') {
    assert.equal(body.code, 'MOVED');
    assert.equal(String(body.pageId), action.payload.targetPageId);
  } else if (path === 'ink') {
    assert.equal(body.code, 'ATTACK_ACCEPTED');
    assert.deepEqual(body.children.map(c => c.targetParticipantId).sort(),
      [...action.payload.targetParticipantIds].sort());
  } else {
    assert.equal(body.code, 'ROULETTE_RESOLVED');
    assert.equal(typeof body.success, 'boolean');
    const effects = (body.automaticChildren ?? []).map(({itemId, code}) => ({itemId, code}));
    assert.ok(body.success ? [1,2].includes(effects.length) : effects.length === 0);
    return {code:body.code, success:body.success, effects};
  }
  return {code:body.code};
}

export async function measurePathMemory({
  f, snapshot, Connection, container, command, jsonAsync, readStates, verifyInventory, requests, report, save,
}) {
  const env = process.env;
  assert.deepEqual([env.GITHUB_ACTIONS, env.GITHUB_EVENT_NAME, env.GITHUB_REPOSITORY, env.GITHUB_REF,
    env.S5_INTEGRATED, env.LOAD_CELL, env.LOAD_DB, env.S5_PATH_MEMORY],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1','F','78','1']);
  assert.ok(!env.S5_REST_POOL && !env.S5_DEADLINE_FIRST && !env.S5_END_HTTP && !env.S5_TOPOLOGY);
  assert.deepEqual(process.argv.slice(2), ['--local-only','--db=78']);
  assert.equal(container, 'supabase_db_wiki-packet13-r2-clean158');
  assert.equal(report.sourceCommit, env.GITHUB_SHA);
  assert.equal(report.db, 78);
  assert.equal(f.users.length, 8);
  assert.equal(new Set(f.users.map(u => u.id)).size, 8);
  assert.deepEqual(f.held.map(g => g.item), ['roulette','ink','ink','ink']);
  assert.ok(report.snapshot.capture.dataSha256);
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres'
    AND current_setting('app.s5_latency_profile')='local-only' AND current_setting('server_version')='17.6'
    AND (SELECT count(*) FROM supabase_migrations.schema_migrations)=78
    AND (SELECT count(*) FROM ink_product.rooms)=1
    AND (SELECT count(*) FROM ink_product_engine.ink_sessions_v1)=1
    AND EXISTS(SELECT FROM ink_product.rooms WHERE id=${q(f.room)}::uuid AND session_id=${q(f.session)}::uuid
      AND phase='playing' AND ink_product.is_next_v1(id)));`), true);
  const {openBackendReader} = await import('./s5-load-backends.mjs');
  const counters = await openBackendReader(container, command);
  const follow = env.S5_FIRST_SUCCESS === '1';
  const counts = follow ? {room:4, state:4, roulette:12}
                        : {room:4, state:4, moves:6, document:6, ink:6, roulette:24};
  const middle = ['moves','document','ink','roulette'];
  const orders = follow ? Array.from({length:8},()=>['room','state','roulette']) :
    [middle, [...middle].reverse()].map(paths => ['room','state',...paths,'room','state']);
  report.mode = follow ? 'DB78-first-success' : 'DB78-single-backend-path-memory';
  report.design = {
    players:8, orders, counts, countsUnit:'calls per block',
    sampling:'Observer warm-up, baseline, then one post-COMMIT observation per authenticated public RPC. Each order uses a new PID.',
    fixture:'Restore and verify all rows before each call. Re-read eight HTTP states outside the socket. Actor 0 except two-target enhanced ink by actor 1.',
    groups:'Context name maps to [count, reserved bytes, used bytes]. RssAnon in KiB. Deltas are signed changes since the preceding sample.',
  };
  report.limitations = [
    'Retained memory only. The observer, SQL serialization, common paths and cache warm-up affect these deltas. No peak or exclusive allocation estimate.',
    'The isolated socket sets authenticated claims without PostgREST. No pool contention, Realtime, browser, warning settlement, or cumulative room state.',
    'Prepared inventory and independent public draws. A trap child can share a draw with another effect. No forced item or matched RNG.',
  ];
  const result = report.pathMemory = {sessions:[], draws:0, traps:0};
  async function restore() {
    const r = await snapshot.restore();
    assert.ok(r.allRowsCompared && r.allDependenciesCompared);
    assert.equal(r.baselineDataSha256, report.snapshot.capture.dataSha256);
    return r.index;
  }
  for (const [index, order] of orders.entries()) {
    const socket = new Connection('memory-' + index);
    try {
      const warm = await sample(socket, counters);
      const baseline = await sample(socket, counters, warm);
      const session = {warm, baseline, blocks:[]};
      assert.ok(result.sessions.every(s=>s.baseline.pid!==baseline.pid),'Require fresh backends');
      result.sessions.push(session);
      let previous = baseline;
      for (const path of order) {
        const start = previous;
        const block = {path, points:[]};
        session.blocks.push(block);
        for (let i = 0; i < counts[path]; i++) {
          const restoreIndex = await restore();
          const frames = await readStates(f, 'path-memory-' + restoreIndex);
          verifyInventory(f, frames);
          const response = await callPath(socket, f, frames, path, requests);
          const point = await sample(socket, counters, previous);
          block.points.push({restoreIndex, response, ...point, delta:delta(point, previous)});
          previous = point;
          if (path === 'roulette') {
            result.draws++;
            result.traps += response.effects.filter(e => e.itemId === 'trap').length;
          }
          save();
        }
        block.delta = delta(previous, start);
      }
    } finally {
      await socket.close();
    }
  }
  if(follow){
    result.firstSuccess=result.sessions.map(s=>{
      const draws=s.blocks.find(b=>b.path==='roulette').points;
      const first=draws.findIndex(p=>p.response.success);
      return {pid:s.baseline.pid,first:first<0?null:first+1,hits:draws.filter(p=>p.response.success).length,
        largest:draws.indexOf(draws.reduce((a,b)=>a.delta.anonKiB>=b.delta.anonKiB?a:b))+1};
    });
  }
  result.finalRestoreIndex = await restore();
  assert.equal(report.snapshot.restores.length, 1 + orders.flat().reduce((n,p) => n + counts[p], 0));
  assert.equal(result.draws, orders.length * counts.roulette);
  save();
}
