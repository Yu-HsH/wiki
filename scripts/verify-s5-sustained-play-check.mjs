// Explicitly opted-in, disposable local Supabase + Chromium sustained gameplay.
// Faults below affect transport only. Game state, draws, clocks, receipts and
// progress are always produced by the public product operations.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { itemRaceActionLabel } from "../components/wiki-race/race/itemRaceGuidance.js";

export const S5_SUSTAINED_DURATION_MS = 15 * 60_000;
const STATE = "/rest/v1/rpc/get_group_items_product_state_v1";
const ACTION = "/rest/v1/rpc/act_group_items_product_v1";
const RECEIPT = "/rest/v1/rpc/get_group_items_product_receipt_v1";
const DOCUMENT = "/rest/v1/rpc/get_group_items_product_document_v1";
const ROOM = "/rest/v1/rpc/get_group_items_product_room_v1";
const TRACKER = "__s5SustainedReview";
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = value => createHash("sha256").update(String(value)).digest("hex").slice(0,24);
const safeCode = value => typeof value === "string" && /^[A-Z0-9][A-Z0-9_]{0,79}$/.test(value) ? value : null;
const MOVEMENT_ITEMS = new Set(["undo","lost_link","cannon"]);
const ITEM_OPERATIONS = { ink:"attack", shield:"protect", bookmark:"bookmark_install", trap:"trap_options" };

// The production group HUD uses action-specific accessible names. Never fall
// back to a generic button or skip a missing action: that would hide UI faults.
export function sustainedItemUseButton(panel,itemId) {
  return panel.getByRole("button",{name:itemRaceActionLabel(itemId,"group"),exact:true});
}

// STATE can remove a 1.5s warning between two Playwright locator calls.
// Snapshot the actual visible enabled DOM warning in a single non-waiting
// evaluation, then pin the click to that exact child (not a new first warning).
export async function readSustainedParryWarning(page) {
  return page.locator(".gip-attack-warning").evaluateAll(nodes=>{
    for(const node of nodes) {
      const button=node.querySelector("button.gip-parry");
      const rect=node.getBoundingClientRect();
      const style=node.ownerDocument.defaultView.getComputedStyle(node);
      if(!button||button.disabled||!rect.width||!rect.height||
        style.visibility==="hidden"||style.visibility==="collapse")continue;
      return {id:node.getAttribute("data-child-id"),expired:node.dataset.expired==="true",
        remainingMs:Number(node.dataset.remaining)};
    }
    return null;
  });
}
export function sustainedParryChildLocator(page,id) {
  return page.locator(`.gip-attack-warning[data-child-id=${JSON.stringify(id)}]`);
}
export function sustainedParryTimeoutReason({error,clickTimedOut,dispatchObserved,after}) {
  if(error?.name!=="TimeoutError"||!clickTimedOut||dispatchObserved)return null;
  if(!after)return "warning-disappeared-before-click";
  if(after.expired||Number.isFinite(after.remainingMs)&&after.remainingMs<=0)return "warning-expired-before-click";
  return null;
}

function failureDetail(error) {
  return String(error?.message??error).replace(/https?:\/\/[^\s"'<>]+/g,"[URL]")
    .replace(/\bBearer\s+\S+/gi,"Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,"[JWT REDACTED]")
    .replace(/((?:access_token|refresh_token|apikey|authorization|password)["']?\s*[:=]\s*)[^\s,}]+/gi,"$1[REDACTED]")
    .slice(0,1800);
}

export function summarizeS5SustainedFailure(error) {
  return {errorName:error?.name??"Error",check:safeCode(error?.reviewCheck),detail:failureDetail(error),
    evidence:error?.reviewEvidence??null};
}

function sourceRevision() {
  try {
    const git = args => execFileSync("git",args,{cwd:ROOT,encoding:"utf8"}).trimEnd();
    return { commit:git(["rev-parse","HEAD"]),tree:git(["rev-parse","HEAD^{tree}"]),
      uncommitted:Boolean(git(["status","--porcelain"])),
      trackedChanges:git(["status","--porcelain","--untracked-files=no"]).split("\n").filter(Boolean),
      untrackedPaths:git(["ls-files","--others","--exclude-standard"]).split("\n").filter(Boolean) };
  } catch { return {commit:null,tree:null,uncommitted:null,trackedChanges:null,untrackedPaths:null}; }
}

function distribution(values) {
  if (!values.length) return {count:0,minMs:null,medianMs:null,p95Ms:null,maxMs:null};
  const sorted=[...values].sort((a,b)=>a-b);
  return { count:sorted.length,minMs:sorted[0],medianMs:sorted[Math.floor(sorted.length/2)],
    p95Ms:sorted[Math.floor((sorted.length-1)*.95)],maxMs:sorted.at(-1) };
}

function localApi(apiUrl) {
  const parsed = new URL(apiUrl);
  assert.equal(parsed.protocol,"http:");
  assert.equal(parsed.hostname,"127.0.0.1");
  assert.ok(["54321","59321"].includes(parsed.port),"Only the pinned disposable API ports are allowed");
  return parsed;
}

/**
 * Playwright normally keeps each page visible with its own focus-emulation
 * capture handle. A second CDP session cannot release that first session's
 * handle. The public noDefaults option applies only to the default context:
 * https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp-option-no-defaults
 * Use an isolated pinned Chromium process for the lifecycle participant, then
 * own the sole focus override on a public CDP session throughout its lifetime.
 */
export async function createS5SustainedLifecycleHost(chromium) {
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),"wiki-s5-lifecycle-"));
  const child=spawn(chromium.executablePath(),[
    "--headless=new","--no-sandbox","--disable-dev-shm-usage",
    "--remote-debugging-address=127.0.0.1","--remote-debugging-port=0",
    "--user-data-dir="+profile,"--no-first-run","--no-default-browser-check",
    "--disable-background-networking","--disable-component-update","--disable-sync",
    "--metrics-recording-only","--password-store=basic","--use-mock-keychain",
    "--hide-scrollbars","--mute-audio","about:blank",
  ],{stdio:["ignore","ignore","pipe"]});
  let browser=null,cdp=null,stderr="",processError=null,closed=false,frozen=false;
  child.stderr.on("data",chunk=>{stderr=(stderr+chunk).slice(-6000);});
  child.on("error",error=>{processError=error;});
  const close=async()=>{
    if(closed)return;closed=true;
    if(cdp)await cdp.detach().catch(()=>{});
    if(browser)await browser.close().catch(()=>{});
    if(child.exitCode===null&&child.signalCode===null){
      child.kill("SIGTERM");
      const deadline=Date.now()+3000;
      while(child.exitCode===null&&child.signalCode===null&&Date.now()<deadline)await delay(50);
      if(child.exitCode===null&&child.signalCode===null){
        child.kill("SIGKILL");
        const killDeadline=Date.now()+1000;
        while(child.exitCode===null&&child.signalCode===null&&Date.now()<killDeadline)await delay(50);
      }
    }
    await fs.rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100}).catch(()=>{});
  };
  try {
    let endpoint=null;const deadline=Date.now()+15_000;
    while(Date.now()<deadline&&!endpoint){
      if(processError||child.exitCode!==null||child.signalCode!==null)
        throw Error("LIFECYCLE_CHROMIUM_START_FAILED: "+failureDetail(processError??stderr));
      try {
        const [port,route]=(await fs.readFile(path.join(profile,"DevToolsActivePort"),"utf8")).trim().split("\n");
        assert.ok(/^\d+$/.test(port)&&Number(port)>0&&Number(port)<=65535);
        assert.ok(/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(route));
        endpoint=`ws://127.0.0.1:${port}${route}`;
      } catch { await delay(100); }
    }
    assert.ok(endpoint,"Pinned Chromium exposed a loopback-only CDP endpoint");
    browser=await chromium.connectOverCDP(endpoint,{noDefaults:true,isLocal:true,timeout:15_000});
    const context=browser.contexts()[0];assert.ok(context,"Existing default context is required");
    // Keep the startup target until the game target exists; closing the last
    // window first can terminate a separately launched Chromium process.
    const startupPages=context.pages();
    return {context,browserVersion:browser.version(),close,
      async attach(page){
        assert.equal(page.context(),context);assert.equal(cdp,null);
        cdp=await context.newCDPSession(page);
        await cdp.send("Page.enable");
        await cdp.send("Runtime.enable");
        await cdp.send("Emulation.setFocusEmulationEnabled",{enabled:true});
        await Promise.all(startupPages.filter(startup=>startup!==page).map(startup=>startup.close()));
        const binding="__s5NativeLifecycleRecord",navigations=[],consoleSignals=[];
        let activeProbe=null,cycleNumber=0,lastProbe=null;
        await cdp.send("Runtime.addBinding",{name:binding});
        cdp.on("Runtime.bindingCalled",message=>{
          if(message.name!==binding||!activeProbe)return;
          try {
            const value=JSON.parse(message.payload);
            if(value.cycle!==activeProbe.cycle||!["visibilitychange","freeze","resume"].includes(value.type))return;
            activeProbe.events.push({type:value.type,trusted:value.trusted===true,hidden:value.hidden===true,
              visibility:["visible","hidden"].includes(value.visibility)?value.visibility:null,
              at:Number(value.at),ticks:Number(value.ticks),timeOrigin:Number(value.timeOrigin)});
          } catch { /* Only the probe's known scalar fields are evidence. */ }
        });
        cdp.on("Page.frameNavigated",({frame,type})=>{
          if(frame.parentId)return;
          navigations.push({atMs:Date.now(),loaderKey:digest(frame.loaderId),urlKey:digest(frame.url),
            type:type??null});
        });
        page.on("console",message=>{
          const text=message.text();
          const signal=text.includes("[vite] server connection lost")?"vite-server-connection-lost":
            text.includes("[vite] connecting")?"vite-client-connecting":
              text.includes("[vite] connected")?"vite-client-connected":null;
          if(signal)consoleSignals.push({atMs:Date.now(),signal});
        });
        const restore=async()=>{
          if(frozen){await cdp.send("Page.setWebLifecycleState",{state:"active"});frozen=false;}
          await cdp.send("Page.bringToFront");
          await cdp.send("Emulation.setFocusEmulationEnabled",{enabled:true});
        };
        const cycle=async({holdMs,wait=delay})=>{
          assert.ok([1000,12_000].includes(holdMs),"Only the preflight and scheduled lifecycle holds are allowed");
          const key="__s5NativeLifecycleProbe";
          const cycle=++cycleNumber,startedAtMs=Date.now(),navigationCount=navigations.length;
          const frameBefore=(await cdp.send("Page.getFrameTree")).frameTree.frame;
          const identityBefore=await page.evaluate(()=>({timeOrigin:performance.timeOrigin,url:location.href,
            navigationType:performance.getEntriesByType("navigation")[0]?.type??null,wasDiscarded:document.wasDiscarded===true}));
          activeProbe={cycle,events:[]};
          await page.evaluate(({key,binding,cycle})=>{
            const events=[],probe={events,ticks:0,lastTick:performance.now(),maxTickGapMs:0};
            const record=event=>{
              const value={cycle,type:event.type,trusted:event.isTrusted,hidden:document.hidden,
                visibility:document.visibilityState,at:performance.now(),ticks:probe.ticks,timeOrigin:performance.timeOrigin};
              events.push(value);window[binding](JSON.stringify(value));
            };
            for(const name of ["visibilitychange","freeze","resume"])document.addEventListener(name,record);
            const timer=setInterval(()=>{
              const now=performance.now();probe.maxTickGapMs=Math.max(probe.maxTickGapMs,now-probe.lastTick);
              probe.lastTick=now;probe.ticks++;
            },50);
            window[key]={probe,stop(){clearInterval(timer);
              for(const name of ["visibilitychange","freeze","resume"])document.removeEventListener(name,record);}};
          },{key,binding,cycle});
          let sample=null,cycleError=null;
          try {
            await delay(150);
            await cdp.send("Emulation.setFocusEmulationEnabled",{enabled:false});
            await cdp.send("Page.setWebLifecycleState",{state:"frozen"});frozen=true;
            await wait(holdMs);
            await restore();
            await page.waitForFunction(key=>{
              const events=window[key]?.probe.events;
              return events?.some(event=>event.type==="resume")&&document.visibilityState==="visible";
            },key,{timeout:3000,polling:50});
            await delay(100);
            sample=await page.evaluate(key=>window[key]?({...window[key].probe,visibility:document.visibilityState,
              hidden:document.hidden}):null,key);
          } catch(error) { cycleError=error; }
          finally {
            await restore().catch(()=>{});
            if(!sample)sample=await page.evaluate(key=>window[key]?({...window[key].probe,
              visibility:document.visibilityState,hidden:document.hidden}):null,key).catch(()=>null);
            await page.evaluate(key=>{window[key]?.stop();delete window[key];},key).catch(()=>{});
          }
          const events=activeProbe.events;activeProbe=null;
          const frameAfter=await cdp.send("Page.getFrameTree").then(value=>value.frameTree.frame).catch(()=>null);
          const identityAfter=await page.evaluate(()=>({timeOrigin:performance.timeOrigin,url:location.href,
            navigationType:performance.getEntriesByType("navigation")[0]?.type??null,wasDiscarded:document.wasDiscarded===true})).catch(()=>null);
          const frameNavigations=navigations.slice(navigationCount);
          const sameDocument=Boolean(frameAfter&&identityAfter&&frameBefore.id===frameAfter.id&&
            frameBefore.loaderId===frameAfter.loaderId&&identityBefore.timeOrigin===identityAfter.timeOrigin&&
            identityBefore.url===identityAfter.url&&frameNavigations.length===0);
          const freeze=events.find(event=>event.type==="freeze"&&event.trusted);
          const resume=events.find(event=>event.type==="resume"&&event.trusted);
          const reviewEvidence={cycle,startedAtMs,holdMs,events,freezeDurationMs:freeze&&resume?resume.at-freeze.at:null,
            timerTicksDuringFreeze:freeze&&resume?resume.ticks-freeze.ticks:null,
            maxTickGapMs:sample?.maxTickGapMs??null,nativeVisibility:sample?.visibility??null,
            nativeHidden:sample?.hidden??null,nativeVisibleAfter:sample?.visibility==="visible"&&sample?.hidden===false,
            sameDocument,frameNavigations,consoleSignals:consoleSignals.filter(value=>value.atMs>=startedAtMs),
            documentBefore:{loaderKey:digest(frameBefore.loaderId),urlKey:digest(identityBefore.url),timeOrigin:identityBefore.timeOrigin,
              navigationType:identityBefore.navigationType,wasDiscarded:identityBefore.wasDiscarded},
            documentAfter:identityAfter&&frameAfter?{loaderKey:digest(frameAfter.loaderId),urlKey:digest(identityAfter.url),timeOrigin:identityAfter.timeOrigin,
              navigationType:identityAfter.navigationType,wasDiscarded:identityAfter.wasDiscarded}:null,
            focusOverrideOwner:"single public CDP session; disabled for freeze, restored afterward"};
          lastProbe=reviewEvidence;
          try {
            assert.ok(sameDocument,"UNEXPECTED_MAIN_FRAME_NAVIGATION_DURING_LIFECYCLE");
            if(cycleError)throw cycleError;
            assert.ok(sample,"NATIVE_LIFECYCLE_PROBE_MISSING_WITHOUT_A_NAVIGATION");
            assert.ok(freeze&&resume,"Chromium emitted actual trusted freeze and resume events");
            assert.ok(events.some(event=>event.type==="visibilitychange"&&event.trusted&&event.hidden),
              "Chromium emitted a native hidden visibility transition");
            assert.equal(sample.visibility,"visible");assert.equal(sample.hidden,false);
            assert.equal(resume.ticks,freeze.ticks,"Freezable page timers stop between actual freeze and resume events");
            assert.ok(resume.at-freeze.at>=holdMs-200,"Actual freeze spans the requested wall-clock hold");
            return reviewEvidence;
          } catch(error) { error.reviewEvidence=reviewEvidence;throw error; }
        };
        return {cycle,restore,get lastProbe(){return lastProbe;},browserVersion:browser.version(),preflight:null};
      },
    };
  } catch(error){await close();throw error;}
}

/** Install before the page is created. Real frames are forwarded unchanged. */
export async function installS5SustainedTransport(context,{apiUrl}) {
  const api = localApi(apiUrl), channels = new Set(), events=[];
  let blocked=false, epoch=Date.now(), attempts=0, accepted=0, serverMessages=0, blockedAttempts=0, emoteMessages=0;
  const at=()=>Date.now()-epoch;
  const record=(kind,detail={})=>{ if(events.length<400) events.push({kind,atMs:at(),...detail}); };
  await context.routeWebSocket(address => address.hostname===api.hostname && address.port===api.port &&
    address.pathname.startsWith("/realtime/"), websocket => {
    attempts++;
    if(blocked) {
      blockedAttempts++; record("blocked-connection");
      void websocket.close({code:4001,reason:"isolated_validation_outage"}).catch(()=>{});
      return;
    }
    accepted++; record("connected-to-local-server");
    const server=websocket.connectToServer();
    const pair={websocket,server}; channels.add(pair);
    server.onMessage(message=>{
      // Persist only a known event/table counter, never payloads, URLs or tokens.
      serverMessages++;
      if(!blocked) {
        try {
          const frame=JSON.parse(String(message)),event=Array.isArray(frame)?frame[3]:frame.event;
          const payload=Array.isArray(frame)?frame[4]:frame.payload;
          if(event==="postgres_changes"&&payload?.data?.schema==="ink_product_events"&&
            payload.data.table==="emotes_v1")emoteMessages++;
        } catch { /* Binary and non-JSON messages are still forwarded unchanged. */ }
        websocket.send(message);
      }
    });
    websocket.onClose((code,reason)=>{
      channels.delete(pair); record("browser-close",{code:code??null});
      void server.close({code:code??1000,reason}).catch(()=>{});
    });
    server.onClose((code,reason)=>{
      channels.delete(pair); record("server-close",{code:code??null});
      void websocket.close({code:code??1000,reason}).catch(()=>{});
    });
  });
  return {
    begin(){epoch=Date.now();events.length=0;},
    async setBlocked(value){
      blocked=value; record(value?"block-enabled":"block-disabled");
      const previous=[...channels];
      if(value)channels.clear();
      if(value) await Promise.all(previous.flatMap(({websocket,server})=>[
        websocket.close({code:4001,reason:"isolated_validation_outage"}).catch(()=>{}),
        server.close({code:4001,reason:"isolated_validation_outage"}).catch(()=>{}),
      ]));
    },
    snapshot(){return {transport:"real loopback WebSocket (ws), unchanged frames",blocked,
      attempts,accepted,blockedAttempts,serverMessages,emoteMessages,activeConnections:channels.size,events:[...events]};},
  };
}

function observeRequests(agent,player,{apiUrl,room,session,elapsed}) {
  const records=[], pending=new WeakMap(), active=new Set(), activeRoom=new Set(), parseTasks=new Set(), receipts=new Map();
  const rounds=new Set(), progressRegressions=[],frameNavigations=[];
  let latest=null, latestAt=-1, sequence=0, lastProgress=-1;
  const stats={player,maxConcurrentStateRequests:0,maxConcurrentRoomRequests:0,invalidScopes:0,unreadableResponses:0,
    conflictingReceiptResponses:0,successfulStates:0};
  function request(request) {
    const address=new URL(request.url());
    if(address.origin!==apiUrl || request.method()!=="POST") return;
    let input; try{input=request.postDataJSON();}catch{return;}
    if(input?.p_room!==room || (address.pathname!==ROOM && input?.p_session!==session)) return;
    const kind=address.pathname===ROOM?"room":address.pathname===STATE?"state":address.pathname===ACTION?"action":
      address.pathname===RECEIPT?"receipt":address.pathname===DOCUMENT?"document":null;
    if(!kind)return;
    const record={sequence:++sequence,kind,atMs:elapsed(),endMs:null,status:null,
      operation:kind==="action"?String(input.p_operation):null,
      requestKey:input.p_request?digest(input.p_request):null,code:null,ok:null};
    records.push(record); pending.set(request,record);
    if(kind==="state") {
      active.add(request);
      stats.maxConcurrentStateRequests=Math.max(stats.maxConcurrentStateRequests,active.size);
    }
    if(kind==="room") {
      activeRoom.add(request);
      stats.maxConcurrentRoomRequests=Math.max(stats.maxConcurrentRoomRequests,activeRoom.size);
    }
  }
  function finished(request) {
    const record=pending.get(request);
    if(record) {record.endMs=elapsed();record.durationMs=record.endMs-record.atMs;}
    active.delete(request);
    activeRoom.delete(request);
  }
  function failed(request) {
    const record=pending.get(request);
    if(record) {
      const reason=request.failure()?.errorText??"";
      record.failure=/timeout|timed.out/i.test(reason)?"timeout":/abort|cancel/i.test(reason)?"aborted":
        /internet|disconnected|connection|network/i.test(reason)?"network":"other";
    }
    finished(request);
  }
  function response(reply) {
    const record=pending.get(reply.request());
    if(!record)return;
    record.status=reply.status();
    const task=(async()=>{
      let envelope; try{envelope=await reply.json();}catch{stats.unreadableResponses++;return;}
      if(!reply.ok()) {record.code=safeCode(envelope?.code);return;}
      if(record.kind==="room") {
        if(envelope?.roomId!==room||envelope.actorId!==agent.user.id)stats.invalidScopes++;
        else {record.code="ROOM_STATE";record.phase=envelope.phase;}
        return;
      }
      if(envelope?.scope?.sessionId!==session || envelope?.scope?.actorId!==agent.user.id) {
        stats.invalidScopes++;return;
      }
      const body=envelope.body;
      record.code=safeCode(body?.code); record.ok=body?.ok??null;
      if(body?.receiptId && record.requestKey) {
        record.receiptKey=digest(body.receiptId);
        const previous=receipts.get(record.requestKey);
        if(previous && previous!==record.receiptKey)stats.conflictingReceiptResponses++;
        receipts.set(record.requestKey,record.receiptKey);
      }
      if(record.kind!=="state" || body?.code!=="STATE")return;
      const version=Number(body.self?.progressVersion);
      if(Number.isSafeInteger(version)) {
        if(version<lastProgress)progressRegressions.push({atMs:record.atMs,from:lastProgress,to:version});
        lastProgress=Math.max(lastProgress,version);
      }
      record.progressVersion=version; record.moveCount=Number(body.self?.moveCount);
      record.round=Number(body.supply?.lastClosedRound); record.playerStatus=body.self?.status;
      record.serverObservedAt=body.serverObservedAt;
      if(body.self?.status==="playing" && body.readOnly===false) {
        stats.successfulStates++; latest=body;latestAt=elapsed();
        if(Number.isInteger(record.round))rounds.add(record.round);
      }
    })().catch(()=>{stats.unreadableResponses++;});
    parseTasks.add(task);void task.finally(()=>parseTasks.delete(task));
  }
  function navigated(frame) {
    if(frame===agent.page.mainFrame())frameNavigations.push({atMs:elapsed(),urlKey:digest(frame.url())});
  }
  agent.page.on("request",request);agent.page.on("requestfinished",finished);
  agent.page.on("requestfailed",failed);agent.page.on("response",response);
  agent.page.on("framenavigated",navigated);
  return {
    records,stats,frameNavigations,get latest(){return latest;},get latestAt(){return latestAt;},
    get sequence(){return sequence;},
    actionAfter(after,operation){return records.find(r=>r.sequence>after&&r.kind==="action"&&r.operation===operation);},
    movedAfter(at){return records.some(r=>r.kind==="action"&&r.operation==="normal_link"&&r.code==="MOVED"&&r.atMs>at);},
    async drain(){await Promise.all([...parseTasks]);},
    summary(){
      const states=records.filter(r=>r.kind==="state");
      const completed=states.filter(r=>Number.isFinite(r.durationMs));
      const roomRequests=records.filter(r=>r.kind==="room");
      return {...stats,stateRequests:states.length,supplyRounds:[...rounds].sort((a,b)=>a-b),
        progressRegressions,frameNavigations,latestProgressVersion:latest?.self?.progressVersion??null,
        stateConcurrencyScope:"one participant, same room/session; room metadata reads are separate",
        stateRequestGaps:distribution(states.slice(1).map((r,i)=>r.atMs-states[i].atMs)),
        roomRequests:roomRequests.length,
        roomLatencyByMinute:Array.from({length:15},(_,minute)=>({minute,
          ...distribution(roomRequests.filter(r=>Math.floor(r.atMs/60000)===minute&&Number.isFinite(r.durationMs)).map(r=>r.durationMs)),
          httpErrors:roomRequests.filter(r=>Math.floor(r.atMs/60000)===minute&&r.status>=400).length,
          timeouts:roomRequests.filter(r=>Math.floor(r.atMs/60000)===minute&&(r.failure==="timeout"||r.code==="57014")).length,
        })),
        stateLatencyByMinute:Array.from({length:15},(_,minute)=>({minute,
          ...distribution(completed.filter(r=>Math.floor(r.atMs/60000)===minute).map(r=>r.durationMs)),
          httpErrors:states.filter(r=>Math.floor(r.atMs/60000)===minute&&r.status>=400).length,
          timeouts:states.filter(r=>Math.floor(r.atMs/60000)===minute&&(r.failure==="timeout"||r.code==="57014")).length,
        })),records};
    },
    stop(){agent.page.off("request",request);agent.page.off("requestfinished",finished);
      agent.page.off("requestfailed",failed);agent.page.off("response",response);agent.page.off("framenavigated",navigated);},
  };
}

async function installDocumentObserver(page) {
  await page.locator(".gip-document article.article-content").waitFor({state:"visible",timeout:30_000});
  await page.evaluate(key=>{
    const state={observations:0,missing:0,freezeEvents:0,resumeEvents:0,visibilityEvents:[],missingSince:null,maxMissingMs:0};
    const read=()=>{
      const article=document.querySelector(".gip-document article.article-content");
      const text=article?.textContent.replace(/\s+/g," ").trim()??"";
      const title=document.querySelector("#wr-article-title")?.textContent.trim()??"";
      const route=[...document.querySelectorAll(".wr-route-list .wr-route-step > span")].map(node=>node.textContent.trim());
      state.observations++;
      if(!article||!text){state.missing++;state.missingSince??=performance.now();}
      else if(state.missingSince!==null){state.maxMissingMs=Math.max(state.maxMissingMs,performance.now()-state.missingSince);state.missingSince=null;}
      return {articlePresent:Boolean(article&&text),title,text,
        links:[...article?.querySelectorAll("a[data-wiki-title]")??[]].map(link=>link.getAttribute("data-wiki-title")),
        route,readOnly:Boolean(article?.closest(".wr-readonly")),
        reconnecting:[...document.querySelectorAll(".item-race-status[role='status']")].some(node=>node.textContent.includes("경기 연결을 다시 확인")),
        phase:document.querySelector("[data-product-group-phase]")?.getAttribute("data-product-group-phase"),
        visibility:document.visibilityState,hidden:document.hidden};
    };
    const visibility=()=>state.visibilityEvents.push({visibility:document.visibilityState,hidden:document.hidden});
    const freeze=()=>state.freezeEvents++,resume=()=>state.resumeEvents++;
    document.addEventListener("visibilitychange",visibility);
    document.addEventListener("freeze",freeze);document.addEventListener("resume",resume);
    const observer=new MutationObserver(read);observer.observe(document.body,{childList:true,subtree:true});
    window[key]={state,read,stop(){observer.disconnect();document.removeEventListener("visibilitychange",visibility);
      document.removeEventListener("freeze",freeze);document.removeEventListener("resume",resume);}};
    read();
  },TRACKER);
}

function formatDocumentSample(sample) {
  assert.ok(sample?.articlePresent,"Sustained article is present");
  const {text,links,route,...rest}=sample;
  return {...rest,articleDigest:digest(JSON.stringify([sample.title,text,links])),
    pathDigest:digest(JSON.stringify(route)),pathLength:route.length,pathHead:route.at(-1)??null};
}
async function documentSample(page) {
  return formatDocumentSample(await page.evaluate(key=>window[key]?.read()??null,TRACKER));
}
// A healthy STATE response can precede the real article render. A visible
// read-only placeholder is not an eligible baseline for a retention test.
export function sustainedPlayableDocumentReady(sample) {
  return Boolean(sample?.articlePresent&&sample.phase==="playing"&&
    sample.readOnly===false&&sample.reconnecting===false&&sample.visibility==="visible"&&
    sample.hidden===false&&sample.pathLength>0&&sample.title&&sample.title===sample.pathHead&&
    sample.articleDigest&&sample.pathDigest);
}

/** Run on the real game document before the independent 15-minute clock starts. */
export async function verifyS5GameLifecyclePreflight({agent,room,session,apiUrl}) {
  localApi(apiUrl);
  const {page,lifecycle,sustainedTransport}=agent;
  assert.ok(lifecycle?.preflight,"The blank-document native capability probe must already pass");
  const evidence={holdMs:12_000,startedAtMs:Date.now(),before:null,after:null,nativeProbe:null,
    frontend:{serving:"built-assets-via-loopback-vite-preview",mode:"s4-product-candidate"}};
  const freshState=async()=>{
    const response=await page.waitForResponse(async reply=>{
      if(reply.url()!==apiUrl+STATE||!reply.ok())return false;
      try {
        const value=await reply.json();
        return value?.scope?.sessionId===session&&value.scope.actorId===agent.user.id&&
          value.body?.code==="STATE"&&value.body.self?.status==="playing"&&value.body.readOnly===false;
      } catch { return false; }
    },{timeout:30_000});
    const {body}=await response.json();
    return {code:body.code,status:body.self.status,progressVersion:body.self.progressVersion,
      moveCount:body.self.moveCount,observedAtMs:Date.now()};
  };
  try {
    await installDocumentObserver(page);
    evidence.frontend.hmrClientResources=await page.evaluate(()=>performance.getEntriesByType("resource")
      .filter(entry=>new URL(entry.name,location.href).pathname==="/@vite/client").length);
    assert.equal(evidence.frontend.hmrClientResources,0,"The actual game page has no Vite development reload client");
    evidence.stateBefore=await freshState();
    const deadline=Date.now()+30_000;
    while(Date.now()<deadline&&!(sustainedTransport.snapshot().accepted>0&&sustainedTransport.snapshot().serverMessages>0))
      await delay(100);
    assert.ok(sustainedTransport.snapshot().accepted>0&&sustainedTransport.snapshot().serverMessages>0,
      "Actual game realtime delivered server frames before the lifecycle preflight");
    evidence.transportBefore=sustainedTransport.snapshot();
    const renderReady=evidence.renderReadiness={startedAtMs:Date.now(),samples:0,first:null,last:null};
    const renderDeadline=Date.now()+30_000;
    while(Date.now()<renderDeadline) {
      const observed=await page.evaluate(key=>window[key]?.read()??null,TRACKER);
      const sample=observed?.articlePresent?formatDocumentSample(observed):null;
      if(renderReady.samples===0)renderReady.first=sample;
      renderReady.samples++;renderReady.last=sample;
      if(sustainedPlayableDocumentReady(sample)){evidence.before=sample;break;}
      await delay(100);
    }
    renderReady.waitedMs=Date.now()-renderReady.startedAtMs;
    assert.ok(sustainedPlayableDocumentReady(evidence.before),"Real playable article, matching route and healthy visible document must render before native freeze");
    evidence.nativeProbe=await lifecycle.cycle({holdMs:12_000});
    evidence.stateAfter=await freshState();
    evidence.after=await documentSample(page);
    assert.ok(sustainedPlayableDocumentReady(evidence.after),"Game preflight recovers to a real playable article");
    assert.equal(evidence.before.articleDigest,evidence.after.articleDigest,"Game preflight preserves the current article");
    assert.equal(evidence.before.pathDigest,evidence.after.pathDigest,"Game preflight preserves the existing route");
    assert.equal(evidence.after.readOnly,false);assert.equal(evidence.after.reconnecting,false);
    assert.equal(evidence.stateAfter.progressVersion,evidence.stateBefore.progressVersion);
    assert.equal(evidence.stateAfter.moveCount,evidence.stateBefore.moveCount);
    evidence.completedAtMs=Date.now();lifecycle.gamePreflight=evidence;
    console.log("PASS actual game native lifecycle preflight (12s, same document/article/path, automatic healthy STATE)");
    return evidence;
  } catch(error) {
    error.reviewCheck="GAME_LIFECYCLE_PREFLIGHT_FAILED";
    error.reviewEvidence={...evidence,nativeProbe:error.reviewEvidence??evidence.nativeProbe};
    throw error;
  } finally {
    await page.evaluate(key=>{window[key]?.stop();delete window[key];},TRACKER).catch(()=>{});
  }
}

async function closeTools(page) {
  for(const selector of [".item-tool-close",'[aria-label="도구 선택 닫기"]']) {
    const button=page.locator(selector).first();
    if(await button.isVisible().catch(()=>false))await button.click({timeout:2000});
  }
}

export async function verifyS5SustainedPlay({agents,room,session,apiUrl,directory,localReview=false,
  loopDocuments,startCandidates,readRoom,inspectDatabase,finishAndRematch,
  releasePackageContract=null,verifyReleasePackage=null}) {
  const api=localApi(apiUrl),count=agents.length;
  assert.ok([3,8].includes(count));
  assert.equal(api.port,localReview?"59321":"54321");
  assert.equal(path.basename(directory),`s5-v4-sustained-${count}`);
  assert.equal(new Set(agents.map(a=>a.user.id)).size,count);
  assert.equal(new Set(agents.map(a=>a.context)).size,count);
  if(releasePackageContract) {
    assert.equal(localReview,false);
    assert.equal(count,8);
    assert.equal(process.env.S5_VALIDATION_DB_VARIANT,"memory-latency-release");
    assert.equal(typeof verifyReleasePackage,"function",
      "The explicit packaged gate must recheck the installed catalog, not trust a saved receipt");
  } else assert.equal(verifyReleasePackage,null);
  assert.equal(loopDocuments.length,2);
  assert.equal(startCandidates.length,2);
  assert.ok(agents[0].lifecycle?.preflight,"Native Chromium lifecycle preflight must pass before gameplay");
  assert.ok(agents[0].lifecycle?.gamePreflight,"The actual-game lifecycle preflight must pass before the 15-minute clock");
  for(const agent of agents) {
    assert.equal(new URL(agent.page.url()).origin,localReview?"http://127.0.0.1:59317":"http://127.0.0.1:5187");
    assert.ok(agent.sustainedTransport,"WebSocket interception must be installed before page navigation");
    agent.sustainedTransport.begin();
  }
  const startedAt=Date.now(),elapsed=()=>Date.now()-startedAt;
  const evidence={schemaVersion:1,outcome:"running",playerCount:count,plannedDurationMs:S5_SUSTAINED_DURATION_MS,
    sourceRevision:sourceRevision(),databaseVariant:process.env.S5_VALIDATION_DB_VARIANT,
    limitations:[
      "Disposable loopback fixtures and real local Auth sessions; no hosted or production traffic.",
      "Transport failures and sustained play do not reproduce the production database's original incident.",
      "WebSocket uses real local ws transport, not encrypted hosted wss.",
      "Native Chromium CDP visibility/freeze/resume on an isolated default context does not reproduce OS background throttling.",
      "Forced-movement items and enhanced roulette are retained, not discarded or redrawn, to avoid early completion.",
      "The immutable wiki fixture prepares item indexes through the same trusted public document RPC and pinned sanitizer used by the Edge handler.",
      "Latency is observed under the stated workload; no arbitrary healthy request-rate or percentile threshold is imposed.",
    ],lifecycleCapability:{browserVersion:agents[0].lifecycle.browserVersion,
      browserContext:"isolated Chromium process, default context, Playwright connectOverCDP(noDefaults:true)",
      preflight:agents[0].lifecycle.preflight,gamePreflight:agents[0].lifecycle.gamePreflight},
    frontendRuntime:agents[0].lifecycle.gamePreflight.frontend,
    faults:{},checkpoints:[],players:[],finishAndRematch:false};
  const watches=agents.map((a,i)=>observeRequests(a,i+1,{apiUrl,room,session,elapsed}));
  const controls=agents.map((_,i)=>({player:i+1,busy:false,paused:null,nextMoveAt:i*450,nextItemAt:6000+i*700,
    normalMoves:0,moveMinutes:new Set(),itemAttempts:0,settledItemCommands:0,acceptedItemCommands:0,
    skipReasons:{},inventorySamples:[],seenWarnings:new Set(),lastBlockedSampleAt:-10000,
    lastMoveAt:0,actionOutcomes:{},documentSamples:[],startDetourMoves:0,navigationDecisions:[]}));
  let navigationDocuments=[];
  let running=true,fatal=null,stage="initialization",workers=[],scenarioTask=null,injected=false;
  const victimIndex=count-1,victim=agents[victimIndex];
  const recordSkip=(control,reason,itemId="none")=>{
    const key=`${itemId}:${reason}`;control.skipReasons[key]=(control.skipReasons[key]??0)+1;
  };
  function fail(check) {const error=Error(check);error.reviewCheck=check;throw error;}
  function rethrowFatal(){
    const navigated=watches.find(watch=>watch.frameNavigations.length);
    if(!fatal&&navigated){
      fatal=Error(`UNEXPECTED_MAIN_FRAME_NAVIGATION_PLAYER_${navigated.stats.player}`);
      fatal.reviewCheck="UNEXPECTED_MAIN_FRAME_NAVIGATION";
      fatal.reviewEvidence={player:navigated.stats.player,frameNavigations:navigated.frameNavigations};
    }
    if(fatal)throw fatal;
  }
  async function until(check,label,timeout=30_000) {
    const end=Date.now()+timeout;
    while(Date.now()<end) {rethrowFatal();if(await check())return;await delay(250);}
    fail(label);
  }
  async function atTime(at) {while(elapsed()<at){rethrowFatal();await delay(250);}}
  async function pause(index,reason) {
    controls[index].paused=reason;
    await until(()=>!controls[index].busy,`PLAYER_${index+1}_ACTION_DID_NOT_SETTLE_BEFORE_${reason.toUpperCase()}`,35_000);
    await closeTools(agents[index].page);
  }
  async function healthy(index,after) {
    await until(async()=>{
      if(watches[index].latestAt<=after)return false;
      const state=await documentSample(agents[index].page);
      return state.phase==="playing"&&!state.readOnly&&!state.reconnecting;
    },`PLAYER_${index+1}_AUTOMATIC_RECOVERY_NOT_OBSERVED`,45_000);
  }
  async function clickCommand(index,operation,click) {
    const watch=watches[index],before=watch.sequence;
    await click();
    const end=Date.now()+2500;
    let record;
    while(Date.now()<end && !(record=watch.actionAfter(before,operation)))await delay(100);
    if(!record){recordSkip(controls[index],"ui-did-not-dispatch",operation);return null;}
    await until(()=>record.code!==null||Boolean(record.failure)||record.status>=400,
      `PLAYER_${index+1}_${operation.toUpperCase()}_NO_SETTLED_RESPONSE`,30_000);
    const code=record.code??record.failure??`HTTP_${record.status}`;
    const outcomes=controls[index].actionOutcomes;
    outcomes[`${operation}:${code}`]=(outcomes[`${operation}:${code}`]??0)+1;
    if(operation!=="normal_link"&&record.code) {
      controls[index].settledItemCommands++;
      if(record.ok===true)controls[index].acceptedItemCommands++;
    }
    return record;
  }
  async function move(index) {
    const {page}=agents[index],control=controls[index];
    await closeTools(page);
    const snapshot=await documentSample(page);
    if(snapshot.readOnly||snapshot.reconnecting){recordSkip(control,"connection-paused");return;}
    const possible=navigationDocuments.filter(doc=>doc.title!==snapshot.title);
    const unavailable=[];
    let selected,anchor;
    for(const destination of possible) {
      const link=page.locator(`.gip-document article.article-content a[data-wiki-title=${JSON.stringify(destination.title)}]`).first();
      if(!(await link.isVisible())){unavailable.push({pageId:destination.pageId,reason:"link-not-visible"});continue;}
      if(await link.getAttribute("aria-disabled")==="true"){
        unavailable.push({pageId:destination.pageId,reason:"link-disabled"});continue;
      }
      selected=destination;anchor=link;break;
    }
    const decision={atMs:elapsed(),fromTitle:snapshot.title,unavailable,
      destinationPageId:selected?.pageId??null,route:selected?.route??null,code:null};
    if(control.navigationDecisions.length<180)control.navigationDecisions.push(decision);
    if(!selected){decision.code="NOT_ATTEMPTED";recordSkip(control,"no-currently-enabled-nongoal-link");return;}
    const result=await clickCommand(index,"normal_link",()=>anchor.click({timeout:2500}));
    decision.code=result?.code??"NO_SETTLED_ACTION";
    if(result?.code!=="MOVED")return;
    await page.waitForFunction(title=>document.querySelector("#wr-article-title")?.textContent.trim()===title,
      selected.title,{timeout:20_000});
    // The roster path is refreshed by the room reader separately from the
    // article. Wait for that ordinary update before comparing both surfaces.
    await page.waitForFunction(title=>{
      const steps=[...document.querySelectorAll(".wr-route-list .wr-route-step > span")];
      return !steps.length||steps.at(-1).textContent.trim()===title;
    },selected.title,{timeout:15_000});
    const after=await documentSample(page);
    assert.equal(after.title,selected.title,"Actual clicked document rendered");
    if(after.pathLength)assert.equal(after.pathHead,selected.title,"Rendered path head follows the actual move");
    control.normalMoves++;control.moveMinutes.add(Math.floor(result.atMs/60_000));control.lastMoveAt=elapsed();
    if(selected.route==="actual-start-detour")control.startDetourMoves++;
    if(control.documentSamples.length<180)control.documentSamples.push({atMs:elapsed(),...after});
  }
  async function useItem(index) {
    const {page}=agents[index],control=controls[index],watch=watches[index];
    if(!watch.latest)return;
    const slots=await page.locator(".item-race-slot").evaluateAll(nodes=>nodes.map(node=>({
      itemId:node.getAttribute("data-item-id"),available:node.getAttribute("data-available")==="true",
      label:node.getAttribute("aria-label")??"",disabled:node.disabled})));
    if(elapsed()-control.lastBlockedSampleAt>=10_000) {
      control.lastBlockedSampleAt=elapsed();
      control.inventorySamples.push({atMs:elapsed(),slots:slots.map(({label,...slot})=>slot),
        twoReactiveSlots:slots.length===2&&slots.every(slot=>["parry","correction"].includes(slot.itemId)),
        noSelectableHeldSlot:slots.some(slot=>slot.itemId)&&!slots.some(slot=>slot.itemId&&slot.available&&!slot.disabled)});
    }
    const inventory=watch.latest.inventory??[];
    let selected;
    for(const slot of slots) {
      if(!slot.itemId)continue;
      if(MOVEMENT_ITEMS.has(slot.itemId)){recordSkip(control,"retained-to-avoid-early-goal",slot.itemId);continue;}
      if(slot.itemId==="roulette"&&slot.label.includes("강화")){
        recordSkip(control,"enhanced-auto-effects-not-in-sustained-workload",slot.itemId);continue;}
      if(slot.itemId==="parry"){recordSkip(control,"requires-live-incoming-warning",slot.itemId);continue;}
      if(slot.disabled||!slot.available){recordSkip(control,"server-ui-condition-not-available",slot.itemId);continue;}
      selected=slot;break;
    }
    if(!selected)return;
    const itemId=selected.itemId,grant=inventory.find(g=>g.itemId===itemId);
    if(!grant){recordSkip(control,"inventory-frame-not-yet-observed",itemId);return;}
    await closeTools(page);
    await page.locator(`.item-race-slot[data-item-id=${JSON.stringify(itemId)}]`).first().click({timeout:2500});
    const panel=page.locator(".gip-panel").filter({visible:true});
    const targetGroup=panel.getByRole("group",{name:"사용할 대상",exact:true});
    if(await targetGroup.count()) {
      let chosen=false;
      // Use ordinary UI target labels. Paused participants are not attacked by
      // this workload while their document retention is being measured.
      for(let n=1;n<count;n++) {
        const target=(index+n)%count;
        if(controls[target].paused)continue;
        const box=targetGroup.getByRole("checkbox",{name:`QA ${target+1}`,exact:true});
        if(await box.count()&&await box.isEnabled()){await box.check({timeout:2000});chosen=true;break;}
      }
      if(!chosen){recordSkip(control,"no-eligible-ui-target",itemId);await closeTools(page);return;}
    }
    if(itemId==="enhancement") {
      const options=panel.getByRole("group",{name:"강화할 아이템",exact:true}).getByRole("checkbox");
      const required=Math.min(grant.effectiveTier==="enhanced"?2:1,await options.count());
      for(let i=0;i<required;i++)await options.nth(i).check({timeout:2000});
    }
    const use=sustainedItemUseButton(panel,itemId);
    if(!(await use.isEnabled())){recordSkip(control,"use-disabled-by-current-contract",itemId);await closeTools(page);return;}
    control.itemAttempts++;
    const operation=ITEM_OPERATIONS[itemId]??itemId;
    const result=await clickCommand(index,operation,()=>use.click({timeout:2500}));
    if(itemId==="search"&&result?.ok===true) {
      const search=page.getByRole("dialog",{name:"문서 검색",exact:true});
      await search.waitFor({state:"visible",timeout:10_000});
      await search.getByRole("textbox").fill("테스트");
      const find=search.getByRole("button",{name:"찾기",exact:true});
      if(await find.isEnabled())await clickCommand(index,"search_execute",()=>find.click({timeout:2000}));
    }
    if(itemId==="trap"&&result?.code==="TRAP_OPTIONS") {
      const options=page.getByRole("group",{name:"깜짝상자 링크 선택",exact:true});
      await options.waitFor({state:"visible",timeout:10_000});
      for(const destination of loopDocuments) {
        const choice=options.getByRole("button",{name:new RegExp(`^(?:${destination.title}|${destination.pageId})$`)});
        if(await choice.count()&&await choice.isEnabled()){
          await clickCommand(index,"trap_install",()=>choice.click({timeout:2000}));break;
        }
      }
      const cancel=options.getByRole("button",{name:"취소",exact:true});
      if(await cancel.isVisible())await cancel.click({timeout:2000});
    }
    // Rewards are only claimed into a naturally empty slot. No test-only
    // discard/replacement or probability retries are used to free inventory.
    const reward=page.getByRole("region",{name:"임시 보상함",exact:true}).getByRole("button",{name:"보상 받기",exact:true});
    if(await reward.isVisible()&&await reward.isEnabled())await clickCommand(index,"reward_claim",()=>reward.click({timeout:2000}));
    await closeTools(page);
  }
  async function react(index) {
    const page=agents[index].page,control=controls[index],watch=watches[index];
    const observed=await readSustainedParryWarning(page);
    if(!observed)return false;
    const {id}=observed;
    assert.ok(id,"Visible enabled parry warning has a child ID");
    if(control.seenWarnings.has(id))return false;
    control.seenWarnings.add(id);
    const warning=sustainedParryChildLocator(page,id);
    const button=warning.locator("button.gip-parry");
    control.itemAttempts++;
    const before=watch.sequence;
    let clickTimedOut=false;
    try {
      await clickCommand(index,"parry",async()=>{
        try{await button.click({timeout:1200});}
        catch(error){clickTimedOut=error.name==="TimeoutError";throw error;}
      });
    }catch(error) {
      // Only a click timeout before an observed dispatch may be classified as
      // an expired/disappeared natural warning. A settled-response failure or
      // any observed public action is not converted into a benign UI skip.
      if(!clickTimedOut)throw error;
      const after=await warning.evaluateAll(nodes=>nodes.length?
        {expired:nodes[0].dataset.expired==="true",remainingMs:Number(nodes[0].dataset.remaining)}:null);
      const reason=sustainedParryTimeoutReason({error,clickTimedOut,
        dispatchObserved:Boolean(watch.actionAfter(before,"parry")),after});
      if(reason){recordSkip(control,reason,"parry");return true;}
      throw error;
    }
    return true;
  }
  async function worker(index) {
    const control=controls[index];
    while(running&&elapsed()<S5_SUSTAINED_DURATION_MS) {
      if(control.paused){await delay(250);continue;}
      control.busy=true;
      try {
        control.step="incoming-warning";
        const reacted=await react(index);
        if(!reacted&&elapsed()>=control.nextMoveAt) {
          control.step="actual-nongoal-link";
          control.nextMoveAt=elapsed()+8000;await move(index);
        } else if(!reacted&&elapsed()>=control.nextItemAt) {
          control.step="natural-item-ui";
          control.nextItemAt=elapsed()+14_000;await useItem(index);
        }
      } catch(error) {
        const failure=Error(error.reviewCheck??`PLAYER_${index+1}_WORKLOAD_${error.name?.toUpperCase()??"ERROR"}`);
        failure.reviewDetail=failureDetail(error);failure.workloadStep=control.step;
        failure.reviewCheck=failure.message;fatal??=failure;running=false;
      } finally {control.busy=false;}
      await delay(300);
    }
  }
  const summarizeDatabase=raw=>({...raw,members:raw.members.map(row=>{
    const {actorId,...rest}=row;return {player:agents.findIndex(a=>a.user.id===actorId)+1,...rest};
  })});
  const stateRoute=`${apiUrl}${STATE}`;
  const injection={requests:0,maxConcurrent:0,active:0,times:[]};
  const routeHandler=async route=>{
    let input;try{input=route.request().postDataJSON();}catch{}
    if(!injected||input?.p_room!==room||input?.p_session!==session)return route.continue();
    injection.requests++;injection.active++;injection.maxConcurrent=Math.max(injection.maxConcurrent,injection.active);
    injection.times.push(elapsed());
    try {
      await delay(250);
      await route.fulfill({status:503,headers:{"access-control-allow-origin":"*"},json:{code:"PGRST003",message:"Isolated sustained transport injection"}});
    } finally {injection.active--;}
  };
  async function scenarios() {
    await atTime(200_000);stage="state-response-outage";
    await pause(victimIndex,"state_outage");
    const before=await documentSample(victim.page);
    const missingBefore=await victim.page.evaluate(key=>window[key].state.missing,TRACKER);
    const from=elapsed();injected=true;
    const stateFault={player:victimIndex+1,startedAtMs:from,kind:"HTTP 503 / PGRST003 on real STATE requests",before};
    evidence.faults.stateResponse=stateFault;
    await until(async()=>injection.requests>0&&(await documentSample(victim.page)).reconnecting,
      "INJECTED_STATE_FAILURE_DID_NOT_ENTER_RECOVERY",20_000);
    await victim.page.screenshot({path:path.join(directory,"state-outage.png"),animations:"disabled"});
    await atTime(from+20_000);injected=false;stateFault.releasedAtMs=elapsed();
    await healthy(victimIndex,stateFault.releasedAtMs);
    stateFault.recoveredAtMs=elapsed();stateFault.after=await documentSample(victim.page);
    stateFault.missingDuringOutage=(await victim.page.evaluate(key=>window[key].state.missing,TRACKER))-missingBefore;
    assert.equal(stateFault.after.articleDigest,before.articleDigest,"503 preserves the same current article");
    assert.equal(stateFault.after.pathDigest,before.pathDigest,"503 preserves the existing path");
    assert.equal(stateFault.missingDuringOutage,0,"503 does not blank the existing article");
    stateFault.injection={...injection};delete stateFault.injection.active;
    controls[victimIndex].paused=null;
    await until(()=>watches[victimIndex].movedAfter(stateFault.recoveredAtMs),"NO_REAL_MOVE_AFTER_STATE_RECOVERY",45_000);
    stateFault.followupMove=true;

    await atTime(420_000);stage="websocket-outage";
    const wsIndex=1,wsAgent=agents[wsIndex],transport=wsAgent.sustainedTransport;
    await pause(wsIndex,"websocket_transition");
    const wsFault={player:wsIndex+1,startedAtMs:elapsed(),before:await documentSample(wsAgent.page),
      transportBefore:transport.snapshot()};
    evidence.faults.websocket=wsFault;
    assert.ok(wsFault.transportBefore.accepted>0&&wsFault.transportBefore.serverMessages>0,
      "A real local realtime connection delivered server frames before blocking");
    await transport.setBlocked(true);
    await healthy(wsIndex,wsFault.startedAtMs);
    wsFault.fallbackStateAtMs=elapsed();
    controls[wsIndex].paused=null;
    await until(()=>watches[wsIndex].movedAfter(wsFault.startedAtMs),"NO_REAL_MOVE_DURING_WEBSOCKET_FALLBACK",35_000);
    wsFault.followupMoveWhileBlocked=true;
    await atTime(wsFault.startedAtMs+40_000);
    await wsAgent.page.screenshot({path:path.join(directory,"websocket-fallback.png"),animations:"disabled"});
    wsFault.transportDuring=transport.snapshot();
    assert.ok(wsFault.transportDuring.blockedAttempts>wsFault.transportBefore.blockedAttempts,
      "Actual realtime reconnection attempts were blocked");
    const messagesBeforeRestore=wsFault.transportDuring.serverMessages;
    await transport.setBlocked(false);wsFault.releasedAtMs=elapsed();
    await until(async()=>{
      const state=transport.snapshot();
      return state.accepted>wsFault.transportBefore.accepted&&state.serverMessages>messagesBeforeRestore&&
        await wsAgent.page.getByRole("button",{name:"키온 보내기"}).isEnabled();
    },"WEBSOCKET_SUBSCRIPTION_DID_NOT_RECOVER",50_000);
    wsFault.recoveredAtMs=elapsed();
    await pause(0,"realtime_delivery_check");
    const sender=agents[0].page;
    const emotesBefore=transport.snapshot().emoteMessages;
    await sender.getByRole("button",{name:"키온 보내기"}).click({timeout:3000});
    await sender.getByRole("button",{name:/감정표현 보내기:/}).first().click({timeout:3000});
    await wsAgent.page.locator(".s5-kion-floating .s5-kion-reaction").first().waitFor({state:"visible",timeout:15_000});
    await until(()=>transport.snapshot().emoteMessages>emotesBefore,
      "RECOVERED_EMOTE_NOT_OBSERVED_ON_REAL_WEBSOCKET",15_000);
    wsFault.recoveredPlayerToPlayerDelivery=true;wsFault.transportAfter=transport.snapshot();
    controls[0].paused=null;

    await atTime(600_000);stage="visibility-and-lifecycle-resume";
    const page=agents[0].page;
    await pause(0,"lifecycle_transition");
    const lifecycle={player:1,startedAtMs:elapsed(),before:await documentSample(page),
      visibilityMechanism:"native Chromium hidden/visible transitions; no getter override or event dispatch",
      lifecycleMechanism:"owned focus override disabled; Chromium CDP Page.setWebLifecycleState frozen/active; focus restored",
      osBackgroundEquivalent:false};
    evidence.faults.visibilityResume=lifecycle;
    lifecycle.nativeProbe=await agents[0].lifecycle.cycle({holdMs:12_000,
      wait:duration=>atTime(elapsed()+duration)});
    lifecycle.resumedAtMs=elapsed();
    await healthy(0,lifecycle.resumedAtMs);
    lifecycle.recoveredAtMs=elapsed();lifecycle.after=await documentSample(page);
    lifecycle.events=await page.evaluate(key=>({freeze:window[key].state.freezeEvents,resume:window[key].state.resumeEvents,
      visibility:window[key].state.visibilityEvents}),TRACKER);
    assert.ok(lifecycle.events.freeze>=1&&lifecycle.events.resume>=1,"Chromium emitted actual freeze and resume events");
    assert.equal(lifecycle.after.articleDigest,lifecycle.before.articleDigest,"Lifecycle resume preserves the article");
    assert.equal(lifecycle.after.pathDigest,lifecycle.before.pathDigest,"Lifecycle resume preserves the existing path");
    controls[0].paused=null;
    await until(()=>watches[0].movedAfter(lifecycle.recoveredAtMs),"NO_REAL_MOVE_AFTER_LIFECYCLE_RESUME",45_000);
    lifecycle.followupMove=true;
    stage="continued-sustained-play";
  }
  try {
    const first=await inspectDatabase();evidence.database=summarizeDatabase(first);
    assert.equal(first.environment.variant,process.env.S5_VALIDATION_DB_VARIANT);
    if(releasePackageContract) {
      const proof=await verifyReleasePackage("sustained-before-workload");
      assert.deepEqual(proof,releasePackageContract);
      assert.equal(first.environment.migrationCount,proof.migrationCount);
      assert.equal(first.environment.presenceHelperExists,true,
        "The packaged DB78 baseline retains its accepted presence helper");
      evidence.releasePackage={before:proof,after:null};
    } else {
      assert.equal(first.environment.migrationCount,75,"The stated baseline has exactly 75 migrations");
      assert.equal(first.environment.presenceHelperExists,process.env.S5_VALIDATION_DB_VARIANT==="presence-review");
    }
    assert.equal(first.environment.phase2Enabled,true);
    const initialRoom=await readRoom();
    assert.equal(initialRoom.freeWiki,true);
    assert.ok(!loopDocuments.some(doc=>doc.pageId===initialRoom.target?.pageId),"Loop documents are not the actual goal");
    evidence.goalTitle=initialRoom.target.title;
    const startOptions=startCandidates.filter(doc=>doc.pageId!==initialRoom.target.pageId);
    assert.equal(startOptions.length,1,"Only the actual non-goal start candidate is available as a detour");
    assert.ok(first.members.every(member=>member.pageId===startOptions[0].pageId),
      "The fallback candidate is every participant's actual initial document");
    // Enhanced traps intentionally seal a destination for the current visit,
    // not for a short timeout. Follow another real, enabled article link to
    // leave that frame; never remove the seal or navigate through an RPC here.
    navigationDocuments=[...loopDocuments.map(doc=>({...doc,route:"preferred-loop"})),
      {...startOptions[0],route:"actual-start-detour"}];
    evidence.navigation={policy:"prefer-two-loop-documents-then-actual-start-candidate",
      goalPageId:initialRoom.target.pageId,allowedNonGoalDocuments:navigationDocuments};
    await Promise.all(agents.map(({page})=>installDocumentObserver(page)));
    await victim.page.route(stateRoute,routeHandler);
    await until(()=>watches.every(watch=>watch.latest),"EVERY_PLAYER_MUST_RECEIVE_REAL_STATE",45_000);
    workers=agents.map((_,index)=>worker(index));
    scenarioTask=scenarios().catch(error=>{fatal??=error;running=false;});
    let nextCheckpoint=60_000;
    while(elapsed()<S5_SUSTAINED_DURATION_MS) {
      rethrowFatal();
      if(elapsed()>=nextCheckpoint) {
        const probeStarted=Date.now();
        const server=summarizeDatabase(await inspectDatabase());
        evidence.checkpoints.push({atMs:elapsed(),probeDurationMs:Date.now()-probeStarted,server});
        console.log(`MEASURE S5 ${count}-player sustained ${Math.floor(elapsed()/1000)}s`,JSON.stringify({
          moves:controls.map(c=>c.normalMoves),settledItems:controls.map(c=>c.settledItemCommands),
          maxConcurrentStates:watches.map(w=>w.stats.maxConcurrentStateRequests)}));
        nextCheckpoint+=60_000;
      }
      await delay(250);
    }
    running=false;await Promise.all(workers);await scenarioTask;rethrowFatal();
    evidence.completedDurationMs=elapsed();stage="post-workload-authority-check";
    await Promise.all(agents.map(({page})=>closeTools(page)));
    // Polling remains the product's own polling. This wait does not create a
    // second STATE reader and does not feed the presence heartbeat artificially.
    const lastWorkAt=elapsed();await Promise.all(agents.map((_,i)=>healthy(i,lastWorkAt)));
    const finalServer=summarizeDatabase(await inspectDatabase());evidence.finalServer=finalServer;
    assert.equal(finalServer.members.length,count);
    assert.equal(finalServer.duplicateProductRequests,0);
    assert.equal(finalServer.duplicateEngineRequests,0);
    assert.equal(finalServer.duplicateMovementSteps,0);
    for(let i=0;i<count;i++) {
      const control=controls[i],watch=watches[i],member=finalServer.members.find(row=>row.player===i+1);
      assert.equal(member.status,"playing","No participant finished before the sustained workload ended");
      assert.equal(member.engineStatus,"playing");
      assert.equal(member.snapshotMatches,true,"Product document/progress and engine head agree after settling");
      assert.ok(member.normalMoves>=control.normalMoves,"Every observed move has a server movement record");
      assert.equal(watch.stats.invalidScopes,0);assert.equal(watch.stats.conflictingReceiptResponses,0);
      assert.ok(watch.stats.maxConcurrentStateRequests<=1,"STATE requests do not overlap for one active participant");
      assert.ok(watch.stats.maxConcurrentRoomRequests<=1,"Room metadata requests do not overlap for one active participant");
      assert.ok(watch.summary().supplyRounds.length>=3,"Natural supply advances during sustained play");
      for(let minute=0;minute<15;minute++)assert.ok(control.moveMinutes.has(minute),
        `Player ${i+1} performs an actual link move in workload minute ${minute+1}`);
      const document=await documentSample(agents[i].page);
      assert.equal(document.phase,"playing");
      if(document.pathLength)assert.equal(document.pathHead,document.title);
      control.finalDocument=document;
      control.documentObserver=await agents[i].page.evaluate(key=>{
        const {state,stop}=window[key];stop();return state;
      },TRACKER);
    }
    const faultGaps=injection.times.slice(1).map((time,index)=>time-injection.times[index]);
    assert.ok(injection.requests>=2,"The injected outage covers multiple real retries");
    assert.ok(injection.maxConcurrent<=1,"Outage retries remain single flight");
    for(let i=2;i<faultGaps.length;i++)assert.ok(!faultGaps.slice(i-2,i+1).every(gap=>gap<250),
      "No sustained sub-250ms failed STATE retry loop");
    evidence.faults.stateResponse.retryIntervals=distribution(faultGaps);
    evidence.itemUseObserved=controls.some(control=>control.acceptedItemCommands>0)&&
      finalServer.members.some(member=>member.consumedGrants>0);
    if(!evidence.itemUseObserved)evidence.limitations.push("No item command settled under the actual natural draws/conditions; item-use coverage is incomplete.");
    stage="wait-for-natural-effects-before-finish";
    evidence.naturalEffectDrain={startedAtMs:elapsed()};
    await until(async()=>{
      for(let index=0;index<count;index++) {
        const body=watches[index].latest,serverNow=Date.parse(body?.serverObservedAt);
        if(!body||body.warnings?.length)return false;
        if([...(body.effects??[]),...(body.itemEffects??[])].some(effect=>
          ["ink","stun","censor","thunder_seal"].includes(effect.kind)&&Date.parse(effect.expiresAt)>serverNow))return false;
        const enabled=await agents[index].page.evaluate(title=>{
          const article=document.querySelector(".gip-document article.article-content");
          if(!article||article.closest(".wr-readonly"))return false;
          const link=[...article.querySelectorAll("a[data-wiki-title]")].find(node=>node.dataset.wikiTitle===title);
          return Boolean(link&&link.getAttribute("aria-disabled")!=="true"&&link.getBoundingClientRect().width>0);
        },initialRoom.target.title);
        if(!enabled)return false;
      }
      return true;
    },"NATURAL_EFFECTS_OR_GOAL_LINK_DID_NOT_CLEAR_FOR_FINISH",45_000);
    evidence.naturalEffectDrain.clearedAtMs=elapsed();
    evidence.frameNavigationsBeforeFinish=watches.map(watch=>({player:watch.stats.player,events:[...watch.frameNavigations]}));
    await agents[0].page.screenshot({path:path.join(directory,"sustained-ready-to-finish.png"),animations:"disabled"});
    stage="real-goal-finish-and-rematch";
    await finishAndRematch();evidence.finishAndRematch=true;
    if(releasePackageContract) {
      const proof=await verifyReleasePackage("sustained-after-finish-and-rematch");
      assert.deepEqual(proof,releasePackageContract);
      evidence.releasePackage.after=proof;
    }
    evidence.outcome=evidence.itemUseObserved?"passed":"completed-with-natural-item-coverage-gap";
    stage="complete";
  } catch(error) {
    fatal??=error;running=false;
    evidence.outcome="failed";
    evidence.failure={stage,check:error.reviewCheck??"SUSTAINED_ASSERTION_OR_BROWSER_FAILURE",name:error.name??"Error",
      workloadStep:error.workloadStep??null,detail:error.reviewDetail??failureDetail(error),evidence:error.reviewEvidence??null};
    throw error;
  } finally {
    running=false;injected=false;
    if(evidence.outcome==="failed")fatal??=Error("SUSTAINED_CHECK_STOPPED");
    await agents[0].lifecycle.restore().catch(()=>{});
    // End every scheduled continuation before cleaning up its page/route.
    // Failure in a SELECT diagnostic must not leave a future fault timer alive.
    await Promise.allSettled([...workers,...(scenarioTask?[scenarioTask]:[])]);
    if(evidence.faults.visibilityResume)evidence.faults.visibilityResume.lastNativeProbe=agents[0].lifecycle.lastProbe;
    await Promise.all(agents.map(agent=>agent.sustainedTransport.setBlocked(false).catch(()=>{})));
    await Promise.all(agents.map(({page})=>page.evaluate(key=>{
      const tracker=window[key];if(!tracker)return;
      tracker.stop();
    },TRACKER).catch(()=>{})));
    if(evidence.outcome==="failed")await Promise.all(agents.map(({page},i)=>page.screenshot({
      path:path.join(directory,`sustained-failure-player-${i+1}.png`),animations:"disabled",timeout:12_000}).catch(()=>{})));
    await victim.page.unroute(stateRoute,routeHandler).catch(()=>{});
    await Promise.all(watches.map(watch=>watch.drain()));
    evidence.recordedAtDurationMs=elapsed();
    evidence.players=watches.map((watch,index)=>{
      const control=controls[index];
      return {...watch.summary(),normalMoves:control.normalMoves,moveMinutes:[...control.moveMinutes].sort((a,b)=>a-b),
        startDetourMoves:control.startDetourMoves,navigationDecisions:control.navigationDecisions,
        itemAttempts:control.itemAttempts,settledItemCommands:control.settledItemCommands,
        acceptedItemCommands:control.acceptedItemCommands,
        actionOutcomes:control.actionOutcomes,skipReasons:control.skipReasons,
        inventorySamples:control.inventorySamples,documentSamples:control.documentSamples,
        finalDocument:control.finalDocument??null,documentObserver:control.documentObserver??null,
        websocket:agents[index].sustainedTransport.snapshot()};
    });
    for(const watch of watches)watch.stop();
    await fs.writeFile(path.join(directory,`s5-${count}-sustained-play.json`),JSON.stringify(evidence,null,2)+"\n");
    console.log(`MEASURE S5 ${count}-player sustained outcome: ${evidence.outcome}`);
  }
}
