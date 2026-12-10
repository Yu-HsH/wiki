// Passive Playwright metadata observer for the disposable S5 Realtime profile.
// No routing, proxy, page injection, DOM polling, credentials, headers, URL query,
// raw request/response body, article text, profile or nickname is retained.
// snapshot(epochMs) uses Date.now() timestamps and preserves negative setup times.
// latestState is a strict subset of the real response:
// {scope:{sessionId}, body:{code,ok,readOnly,serverObservedAt,
//   self:{currentPageId,currentRevisionId,currentSnapshotId,progressVersion,moveCount,status},
//   supply:{lastClosedRound}}}. Optional fields remain absent.

const RPC_KINDS = new Map([
  ["get_group_items_product_room_v1", "room"],
  ["get_group_items_product_state_v1", "state"],
  ["get_group_items_product_document_v1", "document"],
  ["get_group_items_product_receipt_v1", "receipt"],
  ["act_group_items_product_v1", "action"],
  ["act_group_items_product_room_v1", "room_action"],
  ["prepare_s5_wiki_document_v1", "prepare"],
]);
const OPERATIONS = new Set([
  "create", "join", "candidate", "ready", "unready", "start", "start_scheduled", "leave", "rematch",
  "normal_link", "attack", "parry", "protect", "resume", "bookmark_install", "bookmark_return",
  "censor", "correction", "undo", "trap_options", "trap_install", "lost_link", "search", "link_index",
  "enhancement", "weakening", "thunder", "thief", "roulette", "cannon", "search_execute",
  "joker_claim", "reward_claim", "reward_discard",
]);
const MAX_HTTP_ROWS = 20000;
const MAX_WS_ROWS = 20000;
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value : undefined;
const counter = value => typeof value === "string" && /^\d{1,20}$/.test(value) ? value
  : Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined;
const code = value => typeof value === "string" && /^[A-Z0-9][A-Z0-9_]{0,79}$/.test(value) ? value : undefined;
const isoTime = value => typeof value === "string" && value.length <= 40 &&
  /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d/.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
const statusName = value => ["waiting", "playing", "finished", "left", "retired", "disconnected"].includes(value) ? value : undefined;
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const compact = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
const percentile = (sorted, ratio) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)] : null;

function stateMetadata(data) {
  const body = data?.body;
  if (!body || !uuid(data?.scope?.sessionId)) return null;
  const self = body.self;
  const ok = data?.ok ?? body.ok;
  return {
    scope: { sessionId: uuid(data.scope.sessionId) },
    body: compact({
      code: code(data?.code ?? body.code), ok: typeof ok === "boolean" ? ok : undefined,
      readOnly: typeof body.readOnly === "boolean" ? body.readOnly : undefined,
      serverObservedAt: isoTime(body.serverObservedAt),
      self: self ? compact({ currentPageId: counter(self.currentPageId), currentRevisionId: counter(self.currentRevisionId),
        currentSnapshotId: uuid(self.currentSnapshotId), progressVersion: counter(self.progressVersion),
        moveCount: counter(self.moveCount), status: statusName(self.status) }) : undefined,
      supply: body.supply ? compact({ lastClosedRound: counter(body.supply.lastClosedRound) }) : undefined,
    }),
  };
}

function responseMetadata(kind, data) {
  const body = data?.body ?? data;
  const ok = data?.ok ?? body?.ok;
  const common = compact({ code: code(data?.code ?? body?.code), ok: typeof ok === "boolean" ? ok : undefined });
  if (kind === "state") return stateMetadata(data) ?? common;
  if (kind === "room") return compact({ ...common, phase: statusName(data?.phase), sessionId: uuid(data?.sessionId),
    version: counter(data?.version), freeWiki: typeof data?.freeWiki === "boolean" ? data.freeWiki : undefined,
    serverObservedAt: isoTime(data?.serverObservedAt), playersCount: Array.isArray(data?.players) ? data.players.length : undefined });
  if (kind === "document") return compact({ ...common, snapshotId: uuid(body?.snapshotId), wikiSnapshotId: uuid(body?.wikiSnapshotId),
    pageId: counter(body?.pageId), revisionId: counter(body?.revisionId), progressVersion: counter(body?.progressVersion),
    linksCount: Array.isArray(body?.links) ? body.links.length : undefined,
    htmlPresent: typeof body?.documentHtml === "string" ? body.documentHtml.length > 0 : false });
  if (kind === "prepare") return { prepared: data === true };
  return common;
}

function decodedFrame(frame) {
  const raw = frame?.payload;
  const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : null;
  if (!text || text.length > 1000000 || !/^[\s]*[\[{]/.test(text)) return null;
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed) && parsed.length >= 5)
    return { ref: parsed[1], topic: parsed[2], event: parsed[3], payload: parsed[4] };
  return parsed && typeof parsed === "object" ? parsed : null;
}

export function createObserver({ page, actorIndex, actorId, apiUrl, roomId, phase = () => "unknown" }) {
  if (!page?.on || !uuid(actorId) || !uuid(roomId) || !Number.isSafeInteger(actorIndex))
    throw new Error("INVALID_S5_OBSERVER_SCOPE");
  const api = new URL(apiUrl);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(api.hostname)) throw new Error("LOCAL_S5_OBSERVER_ONLY");
  const topics = new Set(["group-items-signals:" + roomId + ":" + actorId, "realtime:group-items-signals:" + roomId + ":" + actorId]);
  const requests = [], webSockets = [], internals = [];
  const byRequest = new WeakMap(), activeRequests = new Set(), sockets = new Map(), metadataTasks = new Set();
  const kindCounts = Object.fromEntries([...new Set(RPC_KINDS.values())].map(kind => [kind,
    { requests: 0, completed: 0, failed: 0, pending: 0, maxConcurrent: 0 }]));
  const totals = { signalJoinRequests: 0, signalJoinAcks: 0, signalBindingAcks: 0, signalFrames: 0,
    signalRejoinRequests: 0, activeWebSockets: 0, activeSignalSubscriptions: 0, webSocketOpens: 0,
    webSocketCloses: 0, channelErrors: 0, signalSystemErrors: 0, requestFailures: 0, networkFailures: 0, httpErrors: 0,
    responseMetadataFailures: 0, unparsedWebSocketFrames: 0, droppedHttpRows: 0, droppedWebSocketRows: 0 };
  let stopped = false, stoppedAtEpochMs = null, nextRequest = 0, nextSocket = 0, latest = null;
  const currentPhase = () => {
    try { const value = phase(); return typeof value === "string" && /^[a-z0-9_-]{1,64}$/i.test(value) ? value : "unknown"; }
    catch { return "unknown"; }
  };
  const internal = name => { if (internals.length < 100) internals.push({ atEpochMs: Date.now(), code: name }); };
  const wsRecord = row => {
    if (webSockets.length < MAX_WS_ROWS) webSockets.push({ atEpochMs: Date.now(), phase: currentPhase(), ...row });
    else totals.droppedWebSocketRows += 1;
  };
  const subscription = (info, active) => {
    if (info.subscribed === active) return;
    info.subscribed = active;
    totals.activeSignalSubscriptions += active ? 1 : -1;
  };
  function fail(row, kind) {
    if (!row.failed) { row.failed = true; totals.requestFailures += 1; kindCounts[row.kind].failed += 1; }
    row.failureKind ??= kind;
  }
  function finish(request, failed = false) {
    const row = byRequest.get(request);
    if (!row || row.endedAtEpochMs != null) return;
    row.endedAtEpochMs = Date.now(); row.elapsedMs = performance.now() - row.monotonicStart;
    delete row.monotonicStart;
    activeRequests.delete(request); kindCounts[row.kind].pending -= 1; kindCounts[row.kind].completed += 1;
    if (failed) { totals.networkFailures += 1; fail(row, "network"); }
  }
  function onRequest(request) {
    if (stopped) return;
    try {
      const url = new URL(request.url());
      if (url.origin !== api.origin) return;
      const match = /^\/rest\/v1\/rpc\/([a-z0-9_]+)$/.exec(url.pathname);
      const kind = match && RPC_KINDS.get(match[1]);
      if (!kind) return;
      const row = { id: ++nextRequest, actorIndex, phase: currentPhase(), kind, rpc: match[1],
        method: ["GET", "POST", "HEAD"].includes(request.method()) ? request.method() : "other",
        startedAtEpochMs: Date.now(), monotonicStart: performance.now() };
      try {
        const payload = request.postDataJSON();
        row.requestedRoomMatches = payload?.p_room === roomId;
        if (kind === "action" || kind === "room_action") row.operation = OPERATIONS.has(payload?.p_operation) ? payload.p_operation : "other";
      } catch { row.requestedRoomMatches = false; }
      byRequest.set(request, row); activeRequests.add(request);
      const count = kindCounts[kind]; count.requests += 1; count.pending += 1;
      count.maxConcurrent = Math.max(count.maxConcurrent, count.pending);
      if (requests.length < MAX_HTTP_ROWS) requests.push(row); else totals.droppedHttpRows += 1;
    } catch { internal("REQUEST_METADATA_HANDLER_FAILED"); }
  }
  function onResponse(response) {
    const row = byRequest.get(response.request());
    if (!row) return;
    row.status = response.status(); row.responseAtEpochMs = Date.now();
    if (row.status >= 400) { totals.httpErrors += 1; fail(row, "http"); }
    const task = (async () => {
      try {
        const data = await response.json();
        row.response = responseMetadata(row.kind, data);
        if (row.kind === "state" && row.requestedRoomMatches && row.response?.scope?.sessionId &&
          (!data?.scope?.actorId || data.scope.actorId === actorId)) {
          const priorTime = Date.parse(latest?.body?.serverObservedAt), nextTime = Date.parse(row.response.body?.serverObservedAt);
          if (!latest || latest.scope.sessionId !== row.response.scope.sessionId || !Number.isFinite(priorTime) ||
            !Number.isFinite(nextTime) || nextTime >= priorTime) latest = copy(row.response);
        }
      } catch { totals.responseMetadataFailures += 1; row.responseMetadataUnavailable = true; }
    })();
    metadataTasks.add(task); task.then(() => metadataTasks.delete(task), () => metadataTasks.delete(task));
  }
  const onFinished = request => finish(request);
  const onFailed = request => finish(request, true);
  const signalFilter = filter => filter?.event === "*" && filter?.schema === "ink_product_events" &&
    filter?.table === "signals_v1" && filter?.filter === "recipient_id=eq." + actorId;
  function onWebSocket(socket) {
    if (stopped) return;
    try {
      const url = new URL(socket.url());
      if (!["ws:", "wss:"].includes(url.protocol) || url.hostname !== api.hostname || url.port !== api.port ||
        !url.pathname.startsWith("/realtime/v1/")) return;
      const info = { id: ++nextSocket, subscribed: false, isClosed: false, systemErrorGeneration: 0, joins: new Map() };
      totals.activeWebSockets += 1; totals.webSocketOpens += 1;
      wsRecord({ socket: info.id, event: "socket_open", connectionIndex: totals.webSocketOpens });
      const frame = (direction, value) => {
        let message;
        try { message = decodedFrame(value); } catch { totals.unparsedWebSocketFrames += 1; return; }
        if (!message) { totals.unparsedWebSocketFrames += 1; return; }
        if (!topics.has(message.topic)) return;
        const payload = message.payload;
        if (direction === "sent" && message.event === "phx_join") {
          const matchingFilter = Array.isArray(payload?.config?.postgres_changes) && payload.config.postgres_changes.some(signalFilter);
          info.joins.set(String(message.ref), { matchingFilter, systemErrorGeneration: info.systemErrorGeneration });
          totals.signalJoinRequests += 1;
          if (totals.signalJoinRequests > 1) totals.signalRejoinRequests += 1;
          wsRecord({ socket: info.id, event: "signal_join_sent", matchingFilter });
        } else if (direction === "received" && message.event === "phx_reply" && info.joins.has(String(message.ref))) {
          const join = info.joins.get(String(message.ref)); info.joins.delete(String(message.ref));
          const filters = payload?.response?.postgres_changes;
          const bindingMatches = filters === undefined || (Array.isArray(filters) && filters.some(signalFilter));
          const accepted = payload?.status === "ok" && join.matchingFilter && bindingMatches &&
            join.systemErrorGeneration === info.systemErrorGeneration;
          if (accepted) {
            totals.signalJoinAcks += 1;
            if (Array.isArray(filters)) totals.signalBindingAcks += 1;
            subscription(info, true);
          }
          wsRecord({ socket: info.id, event: "signal_join_ack", accepted,
            status: ["ok", "error", "timeout"].includes(payload?.status) ? payload.status : "other",
            bindingVerifiedInReply: Array.isArray(filters) && bindingMatches });
        } else if (direction === "received" && message.event === "postgres_changes") {
          const change = payload?.data ?? payload;
          if (change?.schema !== "ink_product_events" || change?.table !== "signals_v1") return;
          const row = change.record ?? change.new;
          if (row?.room_id !== roomId || row?.recipient_id !== actorId) return;
          totals.signalFrames += 1;
          wsRecord(compact({ socket: info.id, event: "signal", roomId, recipientId: actorId,
            changeType: ["INSERT", "UPDATE", "DELETE"].includes(change.type ?? change.eventType) ? change.type ?? change.eventType : "other",
            version: counter(row.version), changedAt: isoTime(row.changed_at), committedAt: isoTime(change.commit_timestamp) }));
        } else if (["phx_error", "phx_close", "phx_leave"].includes(message.event)) {
          if (message.event === "phx_error") totals.channelErrors += 1;
          subscription(info, false);
          wsRecord({ socket: info.id, event: message.event, direction });
        } else if (direction === "received" && message.event === "system") {
          if (payload?.status === "error") {
            totals.signalSystemErrors += 1; info.systemErrorGeneration += 1; subscription(info, false);
          }
          wsRecord({ socket: info.id, event: "signal_system", status: ["ok", "error", "timeout"].includes(payload?.status) ? payload.status : "other",
            activeSignalSubscription: info.subscribed });
        }
      };
      const safely = (direction, value) => { try { frame(direction, value); } catch { internal("WEBSOCKET_FRAME_HANDLER_FAILED"); } };
      const sent = value => safely("sent", value), received = value => safely("received", value);
      const closed = () => {
        if (info.isClosed) return;
        info.isClosed = true; subscription(info, false);
        totals.activeWebSockets -= 1; totals.webSocketCloses += 1;
        wsRecord({ socket: info.id, event: "socket_close" });
      };
      const error = () => wsRecord({ socket: info.id, event: "socket_error" });
      Object.assign(info, { sent, received, closed, error }); sockets.set(socket, info);
      socket.on("framesent", sent); socket.on("framereceived", received); socket.on("close", closed); socket.on("socketerror", error);
    } catch { internal("WEBSOCKET_METADATA_HANDLER_FAILED"); }
  }
  page.on("request", onRequest); page.on("response", onResponse);
  page.on("requestfinished", onFinished); page.on("requestfailed", onFailed); page.on("websocket", onWebSocket);

  function counts() {
    return { ...totals, stateRequests: kindCounts.state.requests, roomRequests: kindCounts.room.requests,
      pendingStateRequests: kindCounts.state.pending, pendingRoomRequests: kindCounts.room.pending,
      maxConcurrentStateRequests: kindCounts.state.maxConcurrent, maxConcurrentRoomRequests: kindCounts.room.maxConcurrent,
      byKind: copy(kindCounts) };
  }
  function snapshot(workloadEpochMs) {
    if (!Number.isFinite(workloadEpochMs)) throw new Error("S5_OBSERVER_EPOCH_REQUIRED");
    const http = requests.map(row => { const { monotonicStart, ...safe } = row;
      return compact({ ...copy(safe), atMs: row.startedAtEpochMs - workloadEpochMs,
        endedAtMs: row.endedAtEpochMs == null ? undefined : row.endedAtEpochMs - workloadEpochMs }); });
    const ws = webSockets.map(row => ({ ...row, atMs: row.atEpochMs - workloadEpochMs }));
    const buckets = new Map();
    const bucket = atMs => { const fromMs = Math.floor(atMs / 10000) * 10000;
      if (!buckets.has(fromMs)) buckets.set(fromMs, { fromMs, untilMs: fromMs + 10000, requests: {}, failures: 0, signals: 0, joinAcks: 0 });
      return buckets.get(fromMs); };
    for (const row of http) { const group = bucket(row.atMs); group.requests[row.kind] = (group.requests[row.kind] ?? 0) + 1; if (row.failed) group.failures += 1; }
    for (const row of ws) { if (row.event === "signal") bucket(row.atMs).signals += 1;
      if (row.event === "signal_join_ack" && row.accepted) bucket(row.atMs).joinAcks += 1; }
    const summaries = Object.fromEntries(Object.keys(kindCounts).map(kind => {
      const rows = http.filter(row => row.kind === kind), times = rows.filter(row => !row.failed && Number.isFinite(row.elapsedMs)).map(row => row.elapsedMs).sort((a, b) => a - b);
      return [kind, { ...copy(kindCounts[kind]), measuredSuccesses: times.length, medianMs: times.length ? (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2 : null,
        p95Ms: percentile(times, 0.95), maxMs: times.at(-1) ?? null, eightSecondOrLongerCount: rows.filter(row => row.elapsedMs >= 8000).length }];
    }));
    return { version: 1, actorIndex, workloadEpochMs, observedAtEpochMs: Date.now(), stoppedAtEpochMs, counts: counts(),
      http, webSockets: ws, buckets10s: [...buckets.values()].sort((a, b) => a.fromMs - b.fromMs), summaries,
      latestState: copy(latest), internalMetadataErrors: copy(internals), limitations: [
        "Passive HTTP and local unproxied WebSocket events only; no DOM or rendering sample is taken by this helper.",
        "RPC starts/finishes and per-kind concurrency are observed. Product invalidation source, queued/coalesced read attempts and exact callback handling are not observable here.",
        "A signal frame is a received matching signals_v1 row, not proof that the application callback finished or issued a new RPC.",
        "Socket openings/rejoins are counted; their cause is not inferred. Only matched join requests and successful replies count as signalJoinAcks.",
        "signalJoinAcks is cumulative. A matching-topic system status=error increments signalSystemErrors and clears observed subscription activity until a new matching join succeeds; a system ok frame alone does not prove recovery.",
        "Response JSON is decoded in the observer process and reduced immediately to allowlisted metadata; this adds some observation overhead.",
        "drain waits for response metadata already being decoded. It does not wait for future requests or stop the application's timers.",
      ] };
  }
  async function drain() { while (metadataTasks.size) await Promise.allSettled([...metadataTasks]); }
  function stop() {
    if (stopped) return;
    stopped = true; stoppedAtEpochMs = Date.now();
    page.off("request", onRequest); page.off("response", onResponse); page.off("requestfinished", onFinished);
    page.off("requestfailed", onFailed); page.off("websocket", onWebSocket);
    for (const [socket, info] of sockets) { socket.off("framesent", info.sent); socket.off("framereceived", info.received);
      socket.off("close", info.closed); socket.off("socketerror", info.error); }
  }
  return { snapshot, drain, stop, get latestState() { return copy(latest); }, get counts() { return counts(); } };
}
