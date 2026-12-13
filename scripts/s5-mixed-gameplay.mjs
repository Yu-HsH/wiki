// Diagnostic UI workload only. Passive metadata observers never route, proxy,
// inject faults, rewrite clocks, grant items, or call an action RPC themselves.
import assert from 'node:assert/strict';

export const MIXED_DURATION_MS = 900_000;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const STATE = '/rest/v1/rpc/get_group_items_product_state_v1';
const ACTION = '/rest/v1/rpc/act_group_items_product_v1';
const KION = '/rest/v1/rpc/send_group_items_kion_v1';
const RETAINED_MOVEMENT_ITEMS = new Set(['lost_link']);
const ITEM_OPERATIONS = { ink: 'attack', shield: 'protect', bookmark: 'bookmark_install', trap: 'trap_options' };
const safeCode = value => typeof value === 'string' && /^[A-Z0-9_]{1,80}$/.test(value) ? value : null;
const matchOutcomes = new Set(['PRODUCT_MATCH_READ_ONLY', 'PRODUCT_MATCH_UNAVAILABLE',
  'PRODUCT_MATCH_ENGINE_UNAVAILABLE', 'PRODUCT_MATCH_STARTING', 'SESSION_TERMINAL', 'MATCH_FINISHED']);
const cleanError = value => String(value?.message ?? value).replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g, '[JWT]')
  .replace(/https?:\/\/[^\s"'<>]+/g, '[URL]').replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]').slice(-1800);

export function naturalItemDecision(slot, grant, safety = {}) {
  if (!slot?.itemId) return { use: false, reason: 'empty-slot' };
  if (RETAINED_MOVEMENT_ITEMS.has(slot.itemId) && !safety.lostLinkAllowed)
    return { use: false, reason: 'retained-to-avoid-unprepared-destination' };
  if (slot.itemId === 'undo' && !safety.undoAllowed) return { use: false, reason: 'undo-requires-observed-normal-move' };
  if (slot.itemId === 'cannon' && !safety.cannonAllowed) return { use: false, reason: 'cannon-requires-known-nongoal-current-frames' };
  if (slot.itemId === 'roulette' && (grant?.effectiveTier === 'enhanced' || slot.label?.includes('강화')) && !safety.enhancedRouletteAllowed)
    return { use: false, reason: 'enhanced-auto-effects-outside-workload' };
  if (slot.itemId === 'parry') return { use: false, reason: 'requires-live-incoming-warning' };
  if (slot.disabled || !slot.available) return { use: false, reason: 'server-ui-condition-not-available' };
  if (!grant) return { use: false, reason: 'inventory-frame-not-yet-observed' };
  return { use: true, operation: ITEM_OPERATIONS[slot.itemId] ?? slot.itemId };
}

// Attach before route navigation so that the actual clients' subscriptions
// and initial inventory are observed. State body is retained only in memory as
// a narrow inventory/supply subset; raw payloads, headers and tokens are absent.
export function attachMixedObserver({ page, actorIndex, actorId, apiUrl, roomId, phase }) {
  const api = new URL(apiUrl);
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  const records = [], frames = [], tasks = new Set(), pending = new WeakMap(), socketHandlers = [];
  const observedPageIds = new Set();
  const stats = { successfulStates: 0, invalidScopes: 0, unreadableResponses: 0, kionJoinAcks: 0,
    kionFrames: 0, kionSystemErrors: 0, droppedRows: 0 };
  const integrated = process.env.S5_INTEGRATED === '1';
  const audit=process.env.S5_TOPOLOGY ? (stats.scopeAudit={signals:0,emotes:0,badRoom:0,badRecipient:0,absent:0,
    decodeErrors:0,badRequest:0,sessions:[]}) : null;
  const outcomes = [];
  if (integrated) Object.assign(stats, { terminalResponses: 0, outcomeCounts: {}, omittedOutcomes: 0 });
  function observeOutcome(row, outcome, responseAtEpochMs) {
    if (!matchOutcomes.has(outcome)) return;
    row.outcome = outcome;
    row.responseAtEpochMs = responseAtEpochMs;
    stats.outcomeCounts[outcome] = (stats.outcomeCounts[outcome] ?? 0) + 1;
    if (outcome === 'SESSION_TERMINAL' || outcome === 'MATCH_FINISHED') stats.terminalResponses++;
    // Keep state responses out of the action queue and retain only timestamps,
    // scoped request metadata and an exact allowlisted value. No response text.
    if (outcomes.length < 256) outcomes.push(row);
    else stats.omittedOutcomes++;
  }
  const topic = 'mode-kion:race:' + roomId + ':' + actorId;
  let sequence = 0, latest = null, stopped = false;
  const push = (rows, row) => { if (rows.length < 20000) rows.push(row); else stats.droppedRows++; };
  function request(request) {
    if (stopped) return;
    const url = new URL(request.url());
    if (url.origin !== api.origin || request.method() !== 'POST' || ![STATE, ACTION, KION].includes(url.pathname)) return;
    let input; try { input = request.postDataJSON(); } catch { return; }
    if (input?.p_room !== roomId) { if(audit)audit.badRequest++; return; }
    const kind = url.pathname === STATE ? 'state' : url.pathname === ACTION ? 'action' : 'kion';
    const row = { sequence: ++sequence, actor: actorIndex, phase: phase(), kind,
      operation: kind === 'action' ? String(input.p_operation).slice(0, 40) : null,
      atEpochMs: Date.now(), endEpochMs: null, status: null, code: null, ok: null };
    pending.set(request, row);
    if (kind !== 'state') push(records, row);
  }
  const finished = request => {
    const row = pending.get(request);
    if (row) { row.endEpochMs = Date.now(); row.elapsedMs = row.endEpochMs - row.atEpochMs; }
  };
  const failed = request => {
    const row = pending.get(request);
    if (row) row.failure = /timeout/i.test(request.failure()?.errorText ?? '') ? 'timeout' : 'network';
    finished(request);
  };
  function response(response) {
    const row = pending.get(response.request());
    if (!row) return;
    row.status = response.status();
    const responseAtEpochMs = integrated ? Date.now() : undefined;
    const task = (async () => {
      let envelope;
      try { envelope = await response.json(); } catch { stats.unreadableResponses++; row.failure = 'unreadable-response'; return; }
      if (integrated && (row.status === 400 || row.status === 403)) {
        observeOutcome(row, [envelope?.message, envelope?.name, envelope?.code].find(value => matchOutcomes.has(value)), responseAtEpochMs);
      }
      if (row.kind === 'kion') {
        row.code = safeCode(envelope?.code); row.ok = envelope?.accepted === true;
        const event = envelope?.event;
        if (row.ok && event?.room_id === roomId && event?.recipient_id === actorId) {
          row.event = { senderParticipantId: event.sender_participant_id, emoteId: event.emote_id, sentAt: event.sent_at };
        }
        return;
      }
      if (response.status() >= 400) { row.code = safeCode(envelope?.code); return; }
      if (envelope?.scope?.actorId !== actorId || !envelope?.scope?.sessionId) {
        stats.invalidScopes++; row.failure = 'invalid-scope'; return;
      }
      if(audit){
        const id=envelope.scope.sessionId;
        let entry=audit.sessions.find(x=>x.id===id);
        if(!entry){entry={id,state:0,action:0};audit.sessions.push(entry);}
        entry[row.kind]++;
      }
      const body = envelope.body;
      row.code = safeCode(body?.code); row.ok = body?.ok === true;
      if (integrated) observeOutcome(row, row.code, responseAtEpochMs);
      if (row.kind !== 'state' || body?.code !== 'STATE') return;
      const serverObservedAt = body.serverObservedAt;
      if (latest && Date.parse(latest.serverObservedAt) > Date.parse(serverObservedAt)) return;
      latest = { atEpochMs: Date.now(), sessionId: envelope.scope.sessionId, serverObservedAt,
        readOnly: body.readOnly, status: body.self?.status, progressVersion: body.self?.progressVersion,
        currentPageId: body.self?.currentPageId,
        lastClosedRound: body.supply?.lastClosedRound,
        // Keep only the time bounds of effects eligible for correction. Server
        // checks the actual frame, eligibility, protection and receipt ordering.
        correctionWindows: [...(body.effects ?? []), ...(body.itemEffects ?? [])]
          .filter(effect => ['ink', 'censor', 'stun', 'thunder_seal'].includes(effect.kind))
          .map(effect => ({ starts: Date.parse(effect.kind === 'thunder_seal' ? effect.payload?.sealStartsAt : effect.startsAt),
            expires: Date.parse(effect.expiresAt) })),
        protected: Boolean(body.protection),
        inventory: (Array.isArray(body.inventory) ? body.inventory : []).map(grant => ({
          itemId: grant.itemId, slotIndex: grant.slotIndex, effectiveTier: grant.effectiveTier, grantId: grant.grantId,
        })) };
      if (latest.status === 'playing' && latest.currentPageId != null) observedPageIds.add(String(latest.currentPageId));
      stats.successfulStates++;
    })().catch(error => { row.failure = 'metadata-handler'; stats.unreadableResponses++; });
    tasks.add(task); void task.finally(() => tasks.delete(task));
  }
  function websocket(socket) {
    const url = new URL(socket.url());
    if (url.hostname !== api.hostname || url.port !== api.port || !url.pathname.startsWith('/realtime/v1/')) return;
    const joins = new Set();
    function frame(direction, value) {
      try {
        const raw = typeof value.payload === 'string' ? value.payload : Buffer.isBuffer(value.payload) ? value.payload.toString('utf8') : '';
        if (!raw || raw.length > 1000000) return;
        const decoded = JSON.parse(raw), message = Array.isArray(decoded)
          ? { ref: decoded[1], topic: decoded[2], event: decoded[3], payload: decoded[4] } : decoded;
        // Observe both tables before topic, room and recipient filtering. Counters only.
        if(audit && direction==='received' && message?.event==='postgres_changes'){
          const packet=message.payload?.data??message.payload;
          if(packet?.schema==='ink_product_events' && ['signals_v1','emotes_v1'].includes(packet?.table)){
            const rec=packet.record??packet.new;
            if(!rec?.room_id||!rec?.recipient_id)audit.absent++;
            else {
              audit[packet.table==='signals_v1'?'signals':'emotes']++;
              if(rec.room_id!==roomId)audit.badRoom++;
              if(rec.recipient_id!==actorId)audit.badRecipient++;
            }
          }
        }
        if (![topic, 'realtime:' + topic].includes(message?.topic)) return;
        const payload = message.payload;
        if (direction === 'sent' && message.event === 'phx_join') joins.add(String(message.ref));
        if (direction === 'received' && message.event === 'phx_reply' && joins.has(String(message.ref))) {
          joins.delete(String(message.ref)); if (payload?.status === 'ok') stats.kionJoinAcks++;
        }
        if (direction === 'received' && message.event === 'system' && payload?.status === 'error') stats.kionSystemErrors++;
        if (direction !== 'received' || message.event !== 'postgres_changes') return;
        const data = payload?.data ?? payload, row = data?.record ?? data?.new;
        if (data?.schema !== 'ink_product_events' || data?.table !== 'emotes_v1' ||
            row?.room_id !== roomId || row?.recipient_id !== actorId) return;
        stats.kionFrames++;
        push(frames, { atEpochMs: Date.now(), phase: phase(), actor: actorIndex,
          senderParticipantId: row.sender_participant_id, emoteId: row.emote_id, sentAt: row.sent_at });
      } catch { if(audit && direction==='received')audit.decodeErrors++; }
    }
    const sent = value => frame('sent', value), received = value => frame('received', value);
    socket.on('framesent', sent); socket.on('framereceived', received);
    socketHandlers.push({ socket, sent, received });
  }
  page.on('request', request); page.on('requestfinished', finished); page.on('requestfailed', failed);
  page.on('response', response); page.on('websocket', websocket);
  return {
    records, frames, stats, get sequence() { return sequence; }, get latest() { return latest; },
    get observedPageIds() { return [...observedPageIds]; },
    after: (after, operation, kind = 'action') => records.find(row => row.sequence > after && row.kind === kind &&
      (kind !== 'action' || row.operation === operation)),
    async drain() { await Promise.allSettled([...tasks]); },
    snapshot() { return { actor: actorIndex, stats: { ...stats, ...(integrated ? { outcomeCounts: { ...stats.outcomeCounts } } : {}) },
      ...(integrated ? { outcomes: outcomes.map(({sequence,kind,phase,atEpochMs,responseAtEpochMs,endEpochMs,status,outcome}) =>
        ({sequence,kind,phase,atEpochMs,responseAtEpochMs,endEpochMs,status,outcome})) } : {}),
      observedPageIds: [...observedPageIds], records: records.map(row => ({ ...row })),
      frames: frames.map(row => ({ ...row })), latest: latest ? { ...latest, inventory: latest.inventory.map(({ itemId, effectiveTier }) => ({ itemId, effectiveTier })) } : null }; },
    stop() {
      stopped = true; page.off('request', request); page.off('requestfinished', finished); page.off('requestfailed', failed);
      page.off('response', response); page.off('websocket', websocket);
      for (const { socket, sent, received } of socketHandlers) { socket.off('framesent', sent); socket.off('framereceived', received); }
    },
  };
}

export async function runMixedGameplay({ actors, fixture, epochMs, report, actions, domSample, save, config }) {
  const { players = 4, durationMs = MIXED_DURATION_MS, heavy = false } = config ?? {};
  assert.ok([4, 6, 8].includes(players) && [MIXED_DURATION_MS, 1200000, 300000].includes(durationMs));
  assert.equal(typeof heavy, 'boolean');
  assert.equal(actors.length, players); assert.equal(fixture.loops.length, 2);
  assert.equal(new Set(actors.map(actor => actor.context)).size, players, 'Independent browser contexts per room');
  assert.ok(actors.every((actor, index) => actor.index === index));
  const nicknames = fixture.nicknames ?? actors.map((_, i) => 'Realtime ' + i);
  assert.equal(nicknames.length, players); assert.equal(new Set(nicknames).size, players);
  assert.ok(actors.every(actor => actor.mixedObserver && actor.mixedObserver.latest?.sessionId === fixture.session));
  const endEpochMs = epochMs + durationMs, minutes = durationMs / 60000;
  const normalMoveIntervalMs = heavy ? 3000 : 8000, itemAttemptIntervalMs = heavy ? 2000 : config ? 5000 : 14000;
  const kionIntervalMs = heavy ? 5000 : 30000, plannedKionSends = durationMs / kionIntervalMs;
  const nameFor = index => nicknames[index];
  const integrated = Boolean(config) && process.env.S5_INTEGRATED === '1';
  const closure = fixture.evidence?.movementClosure;
  if (integrated) {
    assert.equal(closure?.verified, true);
    assert.equal(closure.session, fixture.session);
    assert.ok(fixture.cached.every(doc => doc.page !== closure.goalPage &&
      fixture.safeNavigationPages.includes(doc.page) &&
      closure.safeSources.some(s => s.page === doc.page && s.revision === doc.revision && s.isGoal === false)));
    report.alternateLinks = [];
    report.kionReservations = [];
    report.uiInteractions = [];
  }
  // Pin one observed control. A locator retry must not click a later dialog.
  async function interact(index, locator, action, detail, stillCurrent = () => true) {
    if (!integrated) return locator[action]({ timeout: 2000 });
    const trace = { actor: index, atEpochMs: Date.now(), action, ...detail, attempted: false };
    report.uiInteractions.push(trace);
    let element;
    try {
      [element] = await locator.elementHandles();
      if (!element || !await element.isVisible()) { trace.result = 'disappeared-before-action'; return false; }
      if (!await element.isEnabled() || !stillCurrent()) { trace.result = 'changed-before-action'; return false; }
      trace.attempted = true;
      await element[action]({ timeout: 2000 });
      trace.result = 'completed';
      return true;
    } catch (error) {
      trace.result = 'failed'; trace.error = cleanError(error);
      throw error;
    } finally {
      trace.endedAtEpochMs = Date.now();
      if (element) await element.dispose();
    }
  }
  async function closeTools(page) {
    for (const selector of ['.item-tool-close', '[aria-label="도구 선택 닫기"]', '[aria-label="감정표현 선택 닫기"]']) {
      const button = page.locator(selector).first();
      if (await button.isVisible()) await interact(actors.findIndex(actor => actor.page === page), button, 'click', {selector});
    }
  }
  Object.assign(report, { startedAtEpochMs: epochMs, plannedDurationMs: durationMs, scheduledEndEpochMs: endEpochMs,
    policy: { players, heavy, normalMoveIntervalMs, itemAttemptIntervalMs, kionIntervalMs,
      kionSenders: 'one rotating sender per room each ' + kionIntervalMs / 1000 + ' seconds', naturalItemsOnly: true, faultInjection: false,
      ...(config ? { defense: 'Prioritize a real warning or a currently observed correctable effect. Coordinate ink (up to two targets), censor and thunder toward synthetic players holding defenses. Other targets rotate.' } : {}),
      retainedItems: [
        ...(!fixture.lostLinkClosureVerified ? RETAINED_MOVEMENT_ITEMS : []),
        ...(!fixture.enhancedRouletteClosureVerified ? ['enhanced roulette'] : []),
      ], grantMutations: 0, clockRewrites: 0,
      itemSelection: 'Rotate through eligible natural inventory slots so an unavailable conditional item cannot starve another slot',
      lostLink: 'Allowed only after the parent fixture proves the original engine candidate closure stays in prepared non-goal fixture documents',
      enhancedRoulette: 'Requires verified movement closure, fresh actual safe player frames and observed page history wholly inside the prepared non-goal fixture set after an ordinary move',
      undo: 'UI enabled after an observed ordinary move; DB validates prior normal-link frame',
      cannon: 'Only while all observed current frames are prepared non-goal fixtures; target must differ',
      trap: 'First offered loop if available, otherwise first offered known non-goal fixture link; no rerolls' },
    actors: [], kion: [], errors: [], coverageGaps: [] });
  const controls = actors.map((actor, index) => ({ actor: index, normalMoves: 0, moveMinutes: [], itemAttempts: 0,
    acceptedItemCommands: 0, settledItemCommands: 0, itemOutcomes: {}, skips: {}, inventorySamples: [],
    documentSamples: [], nextItemSlot: 0, nextMoveAt: epochMs + 1000 + index * (config ? Math.floor(normalMoveIntervalMs / players) : 1500),
    nextItemAt: epochMs + (heavy ? 1500 : 4000) + index * (config ? Math.floor(itemAttemptIntervalMs / players) : 2100),
    nextKionAt: epochMs + (heavy ? 2000 : 10000) + index * kionIntervalMs, lastInventoryAt: 0, warnings: new Set() }));
  const correctionAfter = actors.map(() => 0);
  const correctionReady = index => {
    const state = actors[index].mixedObserver.latest;
    if (!config || !state || state.protected || !state.inventory.some(g => g.itemId === 'correction')) return false;
    const now = Date.parse(state.serverObservedAt) + Date.now() - state.atEpochMs;
    return state.correctionWindows.some(({ starts, expires }) => starts <= now && now < expires);
  };
  const snapshot = () => { report.actors = controls.map(({ nextMoveAt, nextItemAt, nextKionAt, lastInventoryAt, warnings, ...control }) => ({ ...control })); };
  const skip = (index, reason, item = '') => {
    const key = reason + (item ? ':' + item : ''); controls[index].skips[key] = (controls[index].skips[key] ?? 0) + 1;
  };
  async function until(check, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { const result = await check(); if (result) return result; await delay(75); }
    throw Error(label + ' timeout');
  }
  async function command(index, operation, click, kind = 'action') {
    const watch = actors[index].mixedObserver, before = watch.sequence;
    await click();
    let row;
    const dispatchedUntil = Date.now() + 3000;
    while (Date.now() < dispatchedUntil && !(row = watch.after(before, operation, kind))) await delay(75);
    if (!row) { skip(index, 'ui-did-not-dispatch', operation); return null; }
    await until(() => row.code !== null || row.failure || row.status >= 400, 'Actual UI response: ' + operation, 20000);
    if (kind === 'action') {
      const outcome = operation + ':' + (row.code ?? row.failure ?? 'HTTP_' + row.status);
      controls[index].itemOutcomes[outcome] = (controls[index].itemOutcomes[outcome] ?? 0) + 1;
      if (operation !== 'normal_link') {
        controls[index].settledItemCommands++;
        if (row.ok) controls[index].acceptedItemCommands++;
      }
    }
    if (row.failure || row.status >= 400) report.errors.push({ actor: index, atEpochMs: Date.now(), step: operation,
      error: row.failure ?? 'HTTP_' + row.status });
    return row;
  }
  async function move(index) {
    const actor = actors[index], { page } = actor;
    await closeTools(page);
    const before = await domSample(actor);
    if (before.phase !== 'playing' || !before.articlePresent || before.readOnly) {
      skip(index, 'move-currently-unavailable'); return;
    }
    // A nonfatal item rejection also renders statusBanner. Actual read-only
    // state and link eligibility govern movement; a stale rejection is not a lock.
    let target = fixture.loops.find(document => document.title !== before.title);
    assert.ok(target);
    const linkTo = doc => page.locator('.gip-document article.article-content a[data-wiki-title=' + JSON.stringify(doc.title) + ']').first();
    let anchor = linkTo(target);
    const eligible = async link => await link.isVisible() &&
      await link.getAttribute('aria-disabled', integrated ? { timeout: 1500 } : undefined) !== 'true';
    if (!await eligible(anchor)) {
      if (!integrated) { skip(index, 'no-enabled-nongoal-link'); return; }
      const source = fixture.documents.find(doc => doc.title === before.title);
      const attempt = { actor: index, atEpochMs: Date.now(), source: source?.page, unavailable: target.page, selected: null };
      report.alternateLinks.push(attempt);
      // An enhanced trap can seal the chosen link for the remainder of this visit.
      // Never navigate to an unprepared article or bypass disabled links.
      const candidates = fixture.cached.filter(doc => source && doc.page !== source.page && doc.page !== target.page &&
        closure.cachedEdges.some(edge => edge.source === source.page && edge.target === doc.page));
      for (const candidate of candidates) {
        const alternative = linkTo(candidate);
        if (!await eligible(alternative)) continue;
        const current = await domSample(actor);
        if (current.title !== before.title || current.phase !== 'playing' || current.readOnly || !current.articlePresent) {
          attempt.frameChanged = true; skip(index, 'frame-changed-before-alternate'); return;
        }
        target = candidate; anchor = alternative; attempt.selected = target.page;
        break;
      }
      if (!attempt.selected) { skip(index, 'no-enabled-nongoal-link'); return; }
    }
    const record = { actor: index, room: fixture.room, phase: 'mixed', atMs: Date.now(), operation: 'normal_link', targetPage: target.page, before };
    actions.push(record);
    const response = await command(index, 'normal_link', () => anchor.click({ timeout: 3000 }));
    Object.assign(record, { status: response?.status ?? null, code: response?.code ?? null, ok: response?.ok ?? null });
    if (response?.code === 'MOVED') {
      await page.waitForFunction(title => document.querySelector('#wr-article-title')?.textContent?.trim() === title,
        target.title, { timeout: 15000 });
      record.uiElapsedMs = Date.now() - record.atMs;
      record.rpcElapsedMs = response.elapsedMs ?? null;
      record.rpcSentAtMs = response.atEpochMs;
      record.rpcEndedAtMs = response.endEpochMs;
      record.after = await domSample(actor); record.success = record.after.title === target.title;
      assert.equal(record.success, true);
      const control = controls[index]; control.normalMoves++;
      const minute = Math.floor((record.atMs - epochMs) / 60000);
      if (!control.moveMinutes.includes(minute)) control.moveMinutes.push(minute);
      if (control.documentSamples.length < 150) control.documentSamples.push({ atEpochMs: Date.now(), ...record.after });
    }
    record.elapsedMs = Date.now() - record.atMs;
  }
  async function claimReward(index) {
    const reward = actors[index].page.getByRole('region', { name: '임시 보상함', exact: true })
      .getByRole('button', { name: '보상 받기', exact: true });
    if (await reward.isVisible() && await reward.isEnabled())
      await command(index, 'reward_claim', () => reward.click({ timeout: 2000 }));
  }
  async function item(index, correcting = false) {
    const actor = actors[index], { page } = actor, control = controls[index], latest = actor.mixedObserver.latest;
    if (!latest || latest.sessionId !== fixture.session || latest.readOnly || latest.status !== 'playing') {
      skip(index, 'item-state-unavailable'); return;
    }
    const slots = await page.locator('.item-race-slot').evaluateAll(nodes => nodes.map((node, slotIndex) => ({
      slotIndex,
      itemId: node.getAttribute('data-item-id'), available: node.getAttribute('data-available') === 'true',
      label: node.getAttribute('aria-label') ?? '', disabled: node.disabled,
    })));
    if (Date.now() - control.lastInventoryAt >= 10000) {
      control.lastInventoryAt = Date.now();
      control.inventorySamples.push({ atEpochMs: Date.now(), lastClosedRound: latest.lastClosedRound,
        slots: slots.map(({ label, ...slot }) => slot),
        inventory: latest.inventory.map(({ itemId, effectiveTier }) => ({ itemId, effectiveTier })) });
    }
    const currentFramesSafe = actors.every(value => {
      const state = value.mixedObserver.latest;
      return state?.status === 'playing' && Date.now() - state.atEpochMs < 10000 &&
        fixture.safeNavigationPages.includes(String(state.currentPageId));
    });
    const historyKnownSafe = actors.every(value => value.mixedObserver.observedPageIds.length > 0 &&
      value.mixedObserver.observedPageIds.every(page => fixture.safeNavigationPages.includes(page)));
    const safety = {
      undoAllowed: control.normalMoves > 0,
      lostLinkAllowed: fixture.lostLinkClosureVerified === true && currentFramesSafe,
      enhancedRouletteAllowed: fixture.enhancedRouletteClosureVerified === true && currentFramesSafe && historyKnownSafe && control.normalMoves > 0,
      historyKnownSafe,
      cannonAllowed: currentFramesSafe && actors.some(value => String(value.mixedObserver.latest?.currentPageId) !== String(latest.currentPageId)),
    };
    let selected, grant;
    const orderedSlots = slots.map((_, offset) => slots[(control.nextItemSlot + offset) % slots.length]);
    for (const slot of orderedSlots) {
      if (correcting && slot.itemId !== 'correction') continue;
      if (config && slot.itemId === 'correction' && !correctionReady(index)) {
        skip(index, 'no-current-correctable-effect', slot.itemId); continue;
      }
      const candidate = config ? latest.inventory.find(value => value.slotIndex === slot.slotIndex && value.itemId === slot.itemId)
        : latest.inventory[slot.slotIndex]?.itemId === slot.itemId ? latest.inventory[slot.slotIndex]
        : latest.inventory.find(value => value.itemId === slot.itemId);
      const decision = naturalItemDecision(slot, candidate, safety);
      if (decision.use) {
        selected = slot; grant = candidate;
        control.nextItemSlot = (slot.slotIndex + 1) % slots.length;
        break;
      }
      if (slot.itemId) skip(index, decision.reason, slot.itemId);
    }
    if (!selected) { if (!correcting) await claimReward(index); return; }
    await closeTools(page);
    const itemId = selected.itemId;
    const slotButton = page.locator('.item-race-slot').nth(selected.slotIndex);
    const sameGrant = () => actor.mixedObserver.latest?.inventory.some(value => value.slotIndex === selected.slotIndex &&
      value.grantId === grant.grantId && value.effectiveTier === grant.effectiveTier);
    if (config && (!sameGrant() || await slotButton.getAttribute('data-item-id', { timeout: 1500 }) !== itemId)) {
      skip(index, 'inventory-changed-before-open', itemId); return;
    }
    await slotButton.click({ timeout: 2500 });
    const panel = page.locator('.gip-panel').filter({ visible: true });
    const targetGroup = panel.getByRole('group', { name: '사용할 대상', exact: true });
    const selectedTargets = [];
    if (await targetGroup.count()) {
      const rotation = config ? control.itemAttempts % (players - 1) : 0;
      const targets = Array.from({ length: players - 1 }, (_, n) => (index + 1 + (n + rotation) % (players - 1)) % players);
      if (config && ['ink', 'censor', 'thunder'].includes(itemId)) {
        const score = target => {
          const state = actors[target].mixedObserver.latest;
          return (state?.inventory.filter(value => ['parry', 'correction'].includes(value.itemId)).length ?? 0)
            + (state?.protected ? 0.5 : 0);
        };
        targets.sort((a, b) => score(b) - score(a));
      }
      for (const target of targets) {
        if (itemId === 'cannon' && String(actors[target].mixedObserver.latest?.currentPageId) === String(latest.currentPageId)) continue;
        const checkbox = targetGroup.getByRole('checkbox', { name: nameFor(target), exact: true });
        const eligible = integrated
          ? await checkbox.evaluateAll(nodes => nodes.length === 1 && !nodes[0].disabled)
          : await checkbox.count() && await checkbox.isEnabled({ timeout: 1500 });
        if (eligible) {
          const checked = await interact(index, checkbox, 'check', {itemId, target}, sameGrant);
          if (integrated && !checked) {
            skip(index, 'target-or-grant-changed-before-check', itemId);
            await closeTools(page);
            return;
          }
          selectedTargets.push(target);
          if (!config || itemId !== 'ink' || selectedTargets.length >= 2) break;
        }
      }
      if (!selectedTargets.length) { skip(index, 'no-eligible-ui-target', itemId); await closeTools(page); return; }
    }
    if (itemId === 'enhancement') {
      const options = panel.getByRole('group', { name: '강화할 아이템', exact: true }).getByRole('checkbox');
      const required = Math.min(grant.effectiveTier === 'enhanced' ? 2 : 1, await options.count());
      for (let i = 0; i < required; i++) await options.nth(i).check({ timeout: 2000 });
    }
    // Current product labels vary: search/trap/bookmark/link_index do not say
    // "사용하기". The existing component's single action button is authoritative.
    const use = panel.locator('button.gip-use');
    if (config && (!sameGrant() || !await use.isVisible())) {
      skip(index, 'inventory-or-panel-changed-before-use', itemId); await closeTools(page); return;
    }
    if (!await use.isEnabled({ timeout: 1500 })) { skip(index, 'use-disabled-by-current-contract', itemId); await closeTools(page); return; }
    const guardedMovement = ['cannon', 'lost_link'].includes(itemId) || itemId === 'roulette' && grant.effectiveTier === 'enhanced';
    if (guardedMovement) {
      const safeAtClick = actors.every(value => {
        const state = value.mixedObserver.latest;
        return state?.status === 'playing' && Date.now() - state.atEpochMs < 10000 &&
          fixture.safeNavigationPages.includes(String(state.currentPageId));
      });
      const historySafeAtClick = actors.every(value => value.mixedObserver.observedPageIds.length > 0 &&
        value.mixedObserver.observedPageIds.every(page => fixture.safeNavigationPages.includes(page)));
      if (!safeAtClick || itemId === 'roulette' && !historySafeAtClick) {
        skip(index, 'navigation-evidence-changed-before-click', itemId); await closeTools(page); return;
      }
    }
    control.itemAttempts++;
    const operation = ITEM_OPERATIONS[itemId] ?? itemId;
    const record = { actor: index, room: fixture.room, phase: 'mixed', atMs: Date.now(), operation, itemId, selectedTargets,
      tier: grant.effectiveTier, source: 'naturally-drawn-inventory-ui',
      ...(['undo', 'cannon', 'lost_link'].includes(itemId) || itemId === 'roulette' && grant.effectiveTier === 'enhanced' ? { movementSafety: { ...safety,
        observedFrames: actors.map(value => ({ actor: value.index, page: value.mixedObserver.latest?.currentPageId, status: value.mixedObserver.latest?.status,
          observedAtEpochMs: value.mixedObserver.latest?.atEpochMs })),
        observedPageHistory: actors.map(value => ({ actor: value.index, pages: value.mixedObserver.observedPageIds })) } } : {}) };
    actions.push(record);
    const response = await command(index, operation, () => use.click({ timeout: 2500 }));
    Object.assign(record, { status: response?.status ?? null, code: response?.code ?? null, ok: response?.ok ?? null,
      success: response?.ok === true, elapsedMs: Date.now() - record.atMs });
    if (itemId === 'search' && response?.ok) {
      const dialog = page.getByRole('dialog', { name: '문서 검색', exact: true });
      await dialog.waitFor({ state: 'visible', timeout: 10000 });
      await dialog.getByRole('textbox').fill('본문');
      const find = dialog.getByRole('button', { name: '찾기', exact: true });
      if (await find.isEnabled()) {
        const execution = await command(index, 'search_execute', () => find.click({ timeout: 2000 }));
        if (integrated) record.searchExecution = { status: execution?.status ?? null, code: execution?.code ?? null,
          ok: execution?.ok ?? null, panelVisibleAfterResponse: await dialog.isVisible() };
      }
    }
    if (itemId === 'trap' && response?.code === 'TRAP_OPTIONS') {
      const choices = page.getByRole('group', { name: '깜짝상자 링크 선택', exact: true });
      await choices.waitFor({ state: 'visible', timeout: 10000 });
      let attempted = false, installation;
      for (const document of fixture.loops) {
        const choice = choices.getByRole('button', { name: document.title, exact: true });
        const numericChoice = choices.getByRole('button', { name: document.page, exact: true });
        const available = await choice.count() ? choice : numericChoice;
        if (await available.count() && await available.isEnabled()) {
          attempted = true; record.trapSelection = 'loop';
          installation = await command(index, 'trap_install', () => available.click({ timeout: 2000 })); break;
        }
      }
      if (!attempted) {
        const safeLabels = new Set(fixture.documents.flatMap(document => document.links.flatMap(link => [link.title, link.page])));
        const offered = choices.getByRole('button');
        for (let i = 0; i < await offered.count(); i++) {
          const choice = offered.nth(i), label = (await choice.textContent())?.trim();
          if (!safeLabels.has(label) || !await choice.isEnabled()) continue;
          attempted = true; record.trapSelection = 'other-offered-nongoal-fixture-link';
          installation = await command(index, 'trap_install', () => choice.click({ timeout: 2000 })); break;
        }
      }
      if (!attempted) skip(index, 'no-known-nongoal-natural-trap-option', itemId);
      if (integrated) record.trapInstall = { attempted, status: installation?.status ?? null,
        code: installation?.code ?? null, ok: installation?.ok ?? null, failure: installation?.failure ?? null };
      if (integrated && installation?.status === 200 && installation.code && !installation.failure) {
        // PlayingGroup dismisses the chooser on every settled installation
        // receipt, including TRAP_SELECTION_STALE. Keep rejection and timeout.
        record.trapInstall.autoDismissed = false;
        await choices.waitFor({ state: 'hidden', timeout: 3500 });
        record.trapInstall.autoDismissed = true;
      } else {
        const cancel = choices.getByRole('button', { name: '취소', exact: true });
        if (await cancel.isVisible()) await interact(index, cancel, 'click', {selector:'trap-cancel'});
      }
    }
    await claimReward(index); await closeTools(page);
  }
  async function react(index) {
    const page = actors[index].page, control = controls[index];
    const warning = page.locator('.gip-attack-warning:has(button.gip-parry:not(:disabled))').first();
    if (!await warning.isVisible()) return false;
    const id = await warning.evaluateAll(nodes => nodes[0]?.dataset.childId);
    if (!id || control.warnings.has(id)) return false;
    control.warnings.add(id);
    const button = page.locator('.gip-attack-warning[data-child-id=' + JSON.stringify(id) + '] button.gip-parry');
    if (!await button.evaluateAll(nodes => nodes.length === 1 && !nodes[0].disabled)) return false;
    control.itemAttempts++;
    try { await command(index, 'parry', () => button.click({ timeout: 1200 })); }
    catch (error) {
      const remaining = await page.evaluate(childId => {
        const node = [...document.querySelectorAll('.gip-attack-warning')].find(element => element.dataset.childId === childId);
        return node ? { expired: node.dataset.expired === 'true', ms: Number(node.dataset.remaining) } : null;
      }, id);
      if (error.name === 'TimeoutError' && (!remaining || remaining.expired || remaining.ms <= 0)) skip(index, 'warning-expired-before-click', 'parry');
      else throw error;
    }
    return true;
  }
  async function kion(index, scheduledAtEpochMs) {
    const actor = actors[index], page = actor.page;
    const record = { actor: index, scheduledAtEpochMs, atEpochMs: Date.now(), accepted: false, delivered: false, recipients: [] };
    report.kion.push(record);
    await closeTools(page);
    // The real accessible name includes the visible 🙂 emoji. Scope the
    // existing trigger instead of treating an unmatched exact name as disabled.
    const button = page.locator('.s5-kion-floating .wr-kion-picker__trigger');
    const triggerCount = await button.count();
    record.trigger = { count: triggerCount, visible: null, enabled: null, label: null };
    if (triggerCount !== 1) {
      record.skipped = triggerCount ? 'kion-trigger-ambiguous' : 'kion-trigger-missing';
      skip(index, record.skipped); return;
    }
    record.trigger.visible = await button.isVisible();
    record.trigger.enabled = await button.isEnabled();
    record.trigger.label = (await button.textContent())?.trim() ?? '';
    if (!record.trigger.visible || !record.trigger.enabled) {
      record.skipped = record.trigger.visible ? 'kion-trigger-disabled' : 'kion-trigger-hidden';
      skip(index, record.skipped); return;
    }
    await button.click({ timeout: 3000 });
    const response = await command(index, 'kion', () => page.getByRole('button', { name: '감정표현 보내기: 안녕!', exact: true })
      .click({ timeout: 3000 }), 'kion');
    record.accepted = response?.ok === true; record.code = response?.code ?? null;
    record.rpcElapsedMs = response?.elapsedMs ?? null;
    if (!record.accepted || !response.event) return;
    const expected = response.event;
    const recipients = actors.filter(other => other.index !== index);
    await Promise.all(recipients.map(async other => {
      const delivery = { actor: other.index, websocket: false, rendered: false };
      record.recipients.push(delivery);
      try {
        const frame = await until(() => other.mixedObserver.frames.find(value => value.atEpochMs >= record.atEpochMs &&
          value.senderParticipantId === expected.senderParticipantId && value.emoteId === expected.emoteId &&
          Date.parse(value.sentAt) === Date.parse(expected.sentAt)),
        'Real recipient Kion WebSocket delivery', 12000);
        delivery.websocket = true; delivery.frameAtEpochMs = frame.atEpochMs;
        delivery.deliveryElapsedMs = frame.atEpochMs - record.atEpochMs;
        await other.page.locator('.s5-kion-floating .s5-kion-reaction')
          .filter({ has: other.page.locator('.s5-kion-reaction__sender[title=' + JSON.stringify(nameFor(index)) + ']') })
          .first().waitFor({ state: 'visible', timeout: 4000 });
        delivery.rendered = true;
        delivery.visibleElapsedMs = Date.now() - record.atEpochMs;
      } catch (error) { delivery.error = cleanError(error); }
    }));
    record.delivered = record.recipients.every(value => value.websocket && value.rendered);
    record.elapsedMs = Date.now() - record.atEpochMs;
  }
  async function worker(index) {
    const control = controls[index];
    const observer = actors[index].mixedObserver;
    const frame = () => ({ page: observer.latest?.currentPageId, progress: observer.latest?.progressVersion,
      status: observer.latest?.status, sequence: observer.sequence });
    // The last heavy send falls only 500 ms before the normal worker cutoff.
    // Reserve its sender only. No earlier send, extra send or forced click.
    const finalSend = () => integrated && heavy && control.nextKionAt === endEpochMs - 3000;
    let reserved = false;
    while (Date.now() < endEpochMs - 2500 || (finalSend() && Date.now() < endEpochMs)) {
      let step = 'incoming-warning';
      const entry = integrated ? frame() : undefined;
      try {
        if (finalSend() && Date.now() >= control.nextKionAt) {
          step = 'kion'; const scheduled = control.nextKionAt; control.nextKionAt += players * kionIntervalMs;
          await kion(index, scheduled);
        } else if (config && await react(index)) { /* The warning deadline is shorter than other ordinary actions. */ }
        else if (finalSend() && Date.now() >= control.nextKionAt - 3250) {
          if (!reserved) report.kionReservations.push({ actor: index, atEpochMs: Date.now(), scheduledAtEpochMs: control.nextKionAt });
          reserved = true;
        } else if (Date.now() >= correctionAfter[index] && correctionReady(index)) {
          step = 'correction'; correctionAfter[index] = Date.now() + 1500;
          await item(index, true);
        } else if (Date.now() >= control.nextKionAt) {
          step = 'kion'; const scheduled = control.nextKionAt; control.nextKionAt += players * kionIntervalMs;
          await kion(index, scheduled);
        } else if (!config && await react(index)) { /* Keep the legacy scheduling order. */ }
        else if (Date.now() >= control.nextMoveAt) {
          step = 'normal-link'; control.nextMoveAt = Date.now() + normalMoveIntervalMs; await move(index);
        } else if (Date.now() >= control.nextItemAt) {
          step = 'natural-item'; control.nextItemAt = Date.now() + itemAttemptIntervalMs; await item(index);
        }
      } catch (error) {
        const failure = { actor: index, atEpochMs: Date.now(), step, error: cleanError(error) };
        if (integrated) Object.assign(failure, { entry, exit: frame(),
          commands: observer.records.filter(r => r.sequence > entry.sequence).map(r => ({ operation: r.operation, code: r.code, status: r.status })) });
        report.errors.push(failure);
        // Do not replay a command whose dispatch may already have succeeded.
        await closeTools(actors[index].page).catch(err => { if (integrated) failure.dismissError = cleanError(err); });
      }
      snapshot(); await delay(250);
    }
  }
  // A selector contract problem must fail before the observation window,
  // while a real disabled/connection state remains observed without bypassing it.
  report.kionTriggerPreflight = [];
  for (const actor of actors) {
    const trigger = actor.page.locator('.s5-kion-floating .wr-kion-picker__trigger');
    const count = await trigger.count();
    const evidence = { actor: actor.index, count,
      visible: count === 1 ? await trigger.isVisible() : null,
      enabled: count === 1 ? await trigger.isEnabled() : null,
      label: count === 1 ? (await trigger.textContent())?.trim() ?? '' : null };
    report.kionTriggerPreflight.push(evidence); save();
    assert.equal(count, 1, 'Exactly one actual race Kion picker trigger for actor ' + actor.index);
    assert.equal(evidence.visible, true, 'Actual race Kion picker trigger is visible for actor ' + actor.index);
  }
  snapshot(); save();
  const workers = actors.map((_, index) => worker(index));
  while (Date.now() < endEpochMs) await delay(Math.min(500, endEpochMs - Date.now()));
  report.windowEndedAtEpochMs = Date.now();
  const results = await Promise.allSettled(workers);
  results.forEach((result, actor) => {
    if (result.status === 'rejected') report.errors.push({ actor, atEpochMs: Date.now(), step: 'worker', error: cleanError(result.reason) });
  });
  await Promise.all(actors.map(actor => actor.mixedObserver.drain()));
  snapshot(); report.endedAtEpochMs = Date.now(); report.observedMs = report.windowEndedAtEpochMs - epochMs;
  report.passiveObservers = actors.map(actor => actor.mixedObserver.snapshot());
  report.kionAttempts = report.kion.length;
  report.kionAccepted = report.kion.filter(value => value.accepted).length;
  report.kionDelivered = report.kion.filter(value => value.delivered).length;
  report.coverage = {
    allActorsMoved: controls.every(value => value.normalMoves > 0),
    allActorsMovedEachMinute: controls.every(value => Array.from({ length: minutes }, (_, minute) => minute).every(minute => value.moveMinutes.includes(minute))),
    totalNormalMoves: controls.reduce((sum, value) => sum + value.normalMoves, 0),
    totalItemAttempts: controls.reduce((sum, value) => sum + value.itemAttempts, 0),
    totalAcceptedItemCommands: controls.reduce((sum, value) => sum + value.acceptedItemCommands, 0),
    itemActors: controls.filter(value => value.acceptedItemCommands > 0).map(value => value.actor),
    allKionAcceptedAndDelivered: report.kionAttempts > 0 && report.kionAttempts === report.kionAccepted && report.kionAccepted === report.kionDelivered,
    plannedKionSends, achievedKionSends: report.kionAccepted,
    plannedKionRecipientDeliveries: plannedKionSends * (players - 1),
    receivedKionFrames: report.kion.flatMap(event => event.recipients).filter(entry => entry.websocket).length,
    visibleKionReactions: report.kion.flatMap(event => event.recipients).filter(entry => entry.rendered).length,
  };
  report.itemCommandsByMinute = Array.from({ length: minutes }, (_, minute) => {
    const rows = actors.flatMap(actor => actor.mixedObserver.records).filter(row => row.phase === 'mixed' &&
      row.kind === 'action' && row.operation !== 'normal_link' && Math.floor((row.atEpochMs - epochMs) / 60000) === minute);
    return { minute, attempted: rows.length, accepted: rows.filter(row => row.ok === true).length,
      operations: [...new Set(rows.map(row => row.operation))] };
  });
  if (!report.coverage.allActorsMovedEachMinute) report.coverageGaps.push('At least one actor/minute did not contain a successful ordinary move; inspect natural effects and UI skips.');
  for (const control of controls) if (!control.acceptedItemCommands)
    report.coverageGaps.push('Actor ' + control.actor + ': no accepted natural item command. Retained/reactive/full inventory is not rerolled.');
  if (!report.coverage.allKionAcceptedAndDelivered || report.kionAttempts !== plannedKionSends)
    report.coverageGaps.push('Some planned Kion sends lacked UI dispatch, server acknowledgment, real recipient frame, or visible reaction; inspect each record.');
  save(); return report;
}
