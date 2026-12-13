// Actual GroupItemsJungle + S5WikiViewer with isolated state/document transports.
// This measures article DOM work, not hosted RPC latency or whole-game capacity.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = "components/group-items-jungle/GroupItemsJungle.jsx";
const baseline = process.env.S5_LINK_PROFILE_BASELINE || "e16028f4fdf6ab328bd10c7b0c5484f618330054";
assert.match(baseline, /^[0-9a-f]{40}$/);
const baselineSource = execFileSync("git", ["show", `${baseline}:${sourcePath}`], { cwd:root, encoding:"utf8" });
const candidateFile = await fs.readFile(path.join(root, sourcePath), "utf8");
const proposedMemo = process.argv.includes("--proposed-memo");
let candidateSource = candidateFile;
// Test the proposed change without modifying the product source before evidence.
if (proposedMemo) {
  const oldImport = 'import React, { useCallback, useEffect, useRef, useState } from "react";';
  const oldPages = '  const censoredPages = new Set(view?.censoredPages ?? []);';
  const oldTitles = '  const censoredTitles = (article?.links ?? []).filter(link=>censoredPages.has(link.pageId))\n    .map(link=>link.canonicalTitle ?? link.title);';
  for (const fragment of [oldImport, oldPages, oldTitles]) assert.ok(candidateFile.includes(fragment), "Proposal requires the original censor derivation");
  candidateSource = candidateSource.replace(oldImport, oldImport.replace("useEffect,", "useEffect, useMemo,"))
    .replace(oldPages, '  const censoredPageKey = JSON.stringify(view?.censoredPages ?? []);\n  const censoredPages = useMemo(() => new Set(JSON.parse(censoredPageKey)), [censoredPageKey]);')
    .replace(oldTitles, '  const censoredTitles = useMemo(() => (article?.links ?? []).filter(link=>censoredPages.has(link.pageId))\n    .map(link=>link.canonicalTitle ?? link.title), [article?.links, censoredPages]);');
}
const baselineOnly = process.argv.includes("--baseline-only");
const integrated = process.env.S5_INTEGRATED === "1";
const iterations = 80;
const outputDirectory = path.join(root, "test-results/latency");
await fs.mkdir(outputDirectory, { recursive:true });

const entry = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import GroupItemsJungle from "./components/group-items-jungle/GroupItemsJungle.jsx";
import { createProductItemPresentation } from "./components/group-items-jungle/productPresentation.js";
import { createFinalAssetPresentation } from "./components/group-items-jungle/finalAssetPresentation.js";
import { recoveryScope as scope, recoveryState, recoveryJournal } from "./tests/helpers/groupItemRecoveryFixture.js";

const count = Number(new URL(location.href).searchParams.get("links"));
const integrated = ${integrated};
let links = Array.from({ length:count }, (_, index) => ({ pageId:String(index+2), title:"문서 "+(index+2), canonicalTitle:"문서 "+(index+2) }));
let moves = 0, revision = 1, effects = [], listener, setPaused;
let activePage = "1";
const stats = { actions:0, reads:0, ready:[], clicks:[] };
const transport = {
  async state() {
    stats.reads++;
    const envelope = recoveryState({ moves });
    if (integrated) envelope.body.self.currentPageId = activePage;
    envelope.body.stateRevision = String(revision);
    envelope.body.itemEffects = effects;
    return envelope;
  },
  async act(_scope, command) {
    stats.actions++;
    stats.clicks.push(command.operation);
    if (command.operation === "normal_link") {
      if (integrated) {
        activePage = command.payload.targetPageId;
        stats.lastTarget = activePage;
        effects = effects.filter(effect => effect.kind !== "trap_seal");
      }
      moves++; revision++;
    }
    return { scope, body:{ok:true, requestId:command.requestId, receiptId:"receipt-"+stats.actions, operation:command.operation, code:"MOVED"} };
  },
  async receipt() { return {scope,body:{code:"REQUEST_NOT_OBSERVED"}}; },
};
const presentation = createFinalAssetPresentation(createProductItemPresentation(), () => null);
const journal = recoveryJournal();
const makeRequestId = () => crypto.randomUUID();
const lifecycle = { started_at:new Date(Date.now()-60000).toISOString(), deadline_at:new Date(Date.now()+1140000).toISOString() };
const subscribe = callback => { listener=callback; callback(true,true,false); return () => {listener=null;}; };
const loadDocument = async frame => {
  const destinations = integrated ? links.filter(link => link.pageId !== frame.pageId) : links;
  return { ...frame, title:"성능 검증 문서 "+moves,
  html:'<h2 id="section">격리 문서 '+moves+'</h2>'+destinations.map(link=>'<p>문서 내용과 설명. <a href="#" data-wiki-title="'+link.title+'">'+link.title+'</a> 이어지는 문장입니다.</p>').join(""), links:destinations };
};
function Host() {
  const [paused, updatePaused] = useState(false);
  setPaused = updatePaused;
  return <MemoryRouter><GroupItemsJungle room={scope} supported={scope} scope={scope}
    transport={transport} journal={journal} makeRequestId={makeRequestId}
    loadDocument={loadDocument} warningWindowMs={1500} subscribe={subscribe}
    itemPresentation={presentation} lifecycle={lifecycle} enteredFromLobby={false}
    connectionFailure={paused ? {kind:"connection"} : null}
    onItemReady={onReady} /></MemoryRouter>;
}
const onReady = (_scope, ready) => stats.ready.push(ready);
const app = createRoot(document.getElementById("root"));
window.__linkFixture = {
  stats:() => structuredClone(stats),
  censor(ids) {
    const now=Date.now();
    effects = ids.length ? [{effectId:"censor-fixture",kind:"censor",startsAt:new Date(now-100).toISOString(),expiresAt:new Date(now+60000).toISOString(),payload:{phase1:ids,phase2:[],phase2At:null}}] : [];
    revision++;
    listener?.(false,true,true);
  },
  timedCensor() {
    const now=Date.now();
    effects=[{effectId:"censor-timed",kind:"censor",startsAt:new Date(now-100).toISOString(),expiresAt:new Date(now+1400).toISOString(),payload:{phase1:["2"],phase2:["3"],phase2At:new Date(now+600).toISOString()}}];
    revision++;
    listener?.(false,true,true);
  },
  pause: value => setPaused(value),
  advanceDocument() {
    moves++; revision++;
    if (integrated) activePage = String(9000000+moves);
    listener?.(false,true,true);
  },
  ...(integrated ? {
    replaceLinks() {
      links = links.map(link => link.pageId === "4" ? {pageId:"4", title:"새 제목 4", canonicalTitle:"새 제목 4"} :
        link.pageId === "5" ? {pageId:"8000005",title:"추가 링크",canonicalTitle:"추가 링크"} : {...link});
      this.advanceDocument();
    },
    overlap(withCensor) {
      const now = Date.now();
      const startsAt = new Date(now-100).toISOString();
      effects = [{effectId:"seal-4",kind:"trap_seal",startsAt,expiresAt:"9999-12-31T23:59:59.000Z",
        payload:{source:"trap",destinationPageId:"4"}}];
      if (withCensor) effects.push({effectId:"censor-4-6",kind:"censor",startsAt,expiresAt:new Date(now+60000).toISOString(),
        payload:{phase1:["4","6"],phase2:[],phase2At:null}});
      revision++; listener?.(false,true,true);
    },
  } : {}),
  unmount:() => app.unmount(),
};
app.render(<Host/>);
`;

async function bundle(source) {
  assert.equal((source.match(/function draw\(\) \{/g) || []).length, 1, "Expected the actual 50ms draw function");
  const instrumented = source.replace("function draw() {", "function draw() { window.__profileDraw();");
  return (await build({
    stdin:{ contents:entry, loader:"jsx", resolveDir:root, sourcefile:"s5-link-profile-fixture.jsx" },
    bundle:true, write:false, format:"iife", platform:"browser", target:"es2022", minify:true,
    define:{"import.meta.env":"{}", "process.env.NODE_ENV":'"production"'},
    loader:{".css":"empty", ".svg":"dataurl", ".png":"dataurl", ".webp":"dataurl", ".woff2":"dataurl"},
    plugins:[{name:"profile-exact-parent",setup(builder) {
      builder.onLoad({filter:/[\\/]GroupItemsJungle\.jsx$/}, () => ({contents:instrumented,loader:"jsx",resolveDir:path.dirname(path.join(root,sourcePath))}));
    }}],
    logLevel:"silent",
  })).outputFiles[0].text;
}

const scripts = { baseline:await bundle(baselineSource) };
if (!baselineOnly) scripts.candidate = await bundle(candidateSource);
const html = '<!doctype html><meta charset="utf-8"><title>S5 isolated link profile</title><style>body{font:16px sans-serif}article{max-width:800px}p{margin:2px}a{color:blue}.duel-item-censored{color:gray}</style><div id="root"></div><script src="/fixture.js"></script>';
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/fixture.js") {
    const variant = new URL(req.headers.referer).searchParams.get("variant");
    res.writeHead(200, {"content-type":"text/javascript"}); res.end(scripts[variant]);
  } else if (url.pathname === "/") { res.writeHead(200,{"content-type":"text/html"}); res.end(html); }
  else { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
// Some development images expose only a Chromium launcher without its binary.
// Prefer Playwright's pinned installation; use the system browser only when real.
const executablePath = process.env.JUNGLE65_BROWSER_PATH ||
  (existsSync(chromium.executablePath()) ? chromium.executablePath() :
    existsSync("/usr/lib/chromium/chromium") ? "/usr/bin/chromium" : undefined);
const browser = await chromium.launch({headless:true,executablePath});
const results = [];
const errors = [];
let currentPage, currentStep = "starting";

async function installProbe(page) {
  await page.addInitScript(() => {
    const profile = window.__linkProfile = {draws:0, scans:0, visits:0, queryMs:0, walkMs:0, longTasks:[], startDraw:0, startedAt:0, limit:0, completed:null};
    let requestedLimit=0;
    // Capture before the next 50ms draw so both variants contain exactly the
    // requested number of real draw calls, without pausing or replacing timers.
    window.__profileDraw=() => {
      if (requestedLimit) {
        Object.assign(profile,{scans:0,visits:0,queryMs:0,walkMs:0,longTasks:[],startDraw:profile.draws,startedAt:performance.now(),limit:requestedLimit,completed:null});
        requestedLimit=0;
      }
      if (profile.limit && !profile.completed && profile.draws-profile.startDraw>=profile.limit) {
        profile.completed={...profile,completed:undefined,longTasks:[...profile.longTasks],
          elapsedMs:performance.now()-profile.startedAt,actualDraws:profile.draws-profile.startDraw};
      }
      profile.draws++;
    };
    const lists = new WeakSet();
    const query = Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll = function(selector) {
      const start=performance.now();
      const result=query.call(this,selector);
      if (selector === 'a[data-wiki-title]' && this.classList.contains('article-content')) {
        profile.scans++; profile.visits+=result.length; profile.queryMs+=performance.now()-start; lists.add(result);
      }
      return result;
    };
    const each=NodeList.prototype.forEach;
    NodeList.prototype.forEach=function(...args) {
      if (!lists.has(this)) return each.apply(this,args);
      const start=performance.now();
      try { return each.apply(this,args); } finally {profile.walkMs+=performance.now()-start;}
    };
    new PerformanceObserver(list => {
      for (const item of list.getEntries()) if(item.startTime>=profile.startedAt) profile.longTasks.push(item.duration);
    }).observe({type:"longtask",buffered:false});
    window.__resetLinkProfile=limit => {requestedLimit=limit;};
  });
}

try {
  for (const linkCount of baselineOnly ? [3000] : [20,3000]) {
    for (const variant of Object.keys(scripts)) {
      const page=await browser.newPage({viewport:{width:1200,height:900}});
      currentPage=page;
      currentStep=`${variant}/${linkCount}: initial document`;
      page.on("pageerror",error => errors.push({variant,linkCount,message:error.message}));
      await page.route("**/*",route => new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
      await installProbe(page);
      await page.goto(`${origin}/?variant=${variant}&links=${linkCount}`);
      await page.waitForFunction(count=>document.querySelectorAll("article.article-content a").length===count && window.__linkFixture.stats().ready.at(-1)===true && window.__linkProfile.draws>=10,linkCount);
      await page.evaluate(count=>window.__resetLinkProfile(count),iterations);
      await page.waitForFunction(()=>Boolean(window.__linkProfile.completed));
      const measured=await page.evaluate(()=>window.__linkProfile.completed);
      assert.equal(measured.actualDraws,iterations,"Both variants use the same number of actual draw calls");
      const result={variant,linkCount,...measured};
      results.push(result);
      if (variant === "baseline") assert.ok(measured.scans>=iterations-2,"Unchanged article scans reproduce the baseline defect");
      else {
        assert.equal(measured.scans,0,"Unchanged censor set must not rescan the article");
        const anchor=id=>`article.article-content a[data-wiki-title="문서 ${id}"]`;
        currentStep=`${variant}/${linkCount}: censor update`;
        await page.evaluate(()=>window.__linkFixture.censor(["2"]));
        await page.waitForFunction(()=>document.querySelector('article a[data-wiki-title="문서 2"]')?.classList.contains("duel-item-censored"));
        assert.equal(await page.locator(anchor(2)).getAttribute("aria-disabled"),"true");
        const actionsBefore=await page.evaluate(()=>window.__linkFixture.stats().actions);
        await page.locator(anchor(2)).dispatchEvent("click");
        assert.equal(await page.evaluate(()=>window.__linkFixture.stats().actions),actionsBefore,"Censored movement is blocked");
        currentStep=`${variant}/${linkCount}: unchanged active censor`;
        await page.evaluate(()=>window.__linkFixture.censor(["2"]));
        await page.evaluate(()=>window.__resetLinkProfile(20));
        await page.waitForFunction(()=>window.__linkProfile.completed?.limit===20);
        result.unchangedActiveCensor=await page.evaluate(()=>window.__linkProfile.completed);
        assert.equal(result.unchangedActiveCensor.actualDraws,20);
        assert.equal(result.unchangedActiveCensor.scans,0,"Same active censor values in a new snapshot must not rescan the article");
        currentStep=`${variant}/${linkCount}: read-only transition`;
        await page.evaluate(()=>window.__linkFixture.pause(true));
        await page.waitForFunction(()=>document.querySelector('article a[data-wiki-title="문서 3"]')?.getAttribute("aria-disabled")==="true");
        await page.locator(anchor(3)).dispatchEvent("click");
        assert.equal(await page.evaluate(()=>window.__linkFixture.stats().actions),actionsBefore,"Read-only movement is blocked");
        await page.evaluate(()=>window.__linkFixture.pause(false));
        await page.waitForFunction(()=>!document.querySelector('article a[data-wiki-title="문서 3"]')?.hasAttribute("aria-disabled"));
        assert.equal(await page.locator(anchor(2)).getAttribute("aria-disabled"),"true","Existing censor survives read-only recovery");
        currentStep=`${variant}/${linkCount}: document replacement`;
        await page.evaluate(()=>window.__linkFixture.advanceDocument());
        await page.waitForFunction(()=>document.getElementById("wr-article-title")?.textContent==="성능 검증 문서 1" && document.querySelector('article a[data-wiki-title="문서 2"]')?.getAttribute("aria-disabled")==="true");
        assert.equal(await page.locator(anchor(2)).getAttribute("aria-disabled"),"true","New document receives current censor");
        currentStep=`${variant}/${linkCount}: timed censor`;
        await page.evaluate(()=>window.__linkFixture.timedCensor());
        await page.waitForFunction(()=>document.querySelector('article a[data-wiki-title="문서 3"]')?.classList.contains("duel-item-censored"));
        assert.equal(await page.locator(anchor(2)).getAttribute("aria-disabled"),null,"Phase switch releases old target");
        await page.waitForFunction(()=>!document.querySelector("article a.duel-item-censored"));
        currentStep=`${variant}/${linkCount}: allowed movement`;
        await page.locator(anchor(3)).dispatchEvent("click");
        await page.waitForFunction(previous=>window.__linkFixture.stats().actions===previous+1,actionsBefore);
        result.regression={censorApplied:true,censoredClickBlocked:true,unchangedActiveCensor:true,readOnlyClickBlocked:true,readOnlyRecovery:true,documentReplacement:true,timeDrivenPhaseSwitch:true,timeDrivenExpiry:true,allowedMove:true};
        if (integrated) {
          const replaced = 'article.article-content a[data-wiki-title="새 제목 4"]';
          const documentAt = number => page.waitForFunction(n =>
            document.getElementById("wr-article-title")?.textContent === "성능 검증 문서 " + n, number);
          const blocked = (selector, expected) => page.waitForFunction(({selector,expected}) => {
            const link = document.querySelector(selector);
            if (!link || link.classList.contains("duel-item-censored") !== expected) return false;
            return expected ? link.getAttribute("aria-disabled")==="true" && link.getAttribute("tabindex")==="-1" :
              !link.hasAttribute("aria-disabled") && !link.hasAttribute("tabindex") && link.hasAttribute("href");
          }, {selector,expected});
          currentStep = `${variant}/${linkCount}: changed destinations with unchanged blocked id`;
          await documentAt(2);
          await page.evaluate(()=>window.__linkFixture.censor(["4"]));
          await blocked(anchor(4),true);
          await page.evaluate(()=>window.__linkFixture.replaceLinks());
          await documentAt(3);
          await blocked(replaced,true);
          await blocked('article.article-content a[data-wiki-title="추가 링크"]',false);
          assert.equal(await page.locator(anchor(4)).count(),0);
          assert.equal(await page.locator(anchor(5)).count(),0);
          currentStep = `${variant}/${linkCount}: censor and trap overlap`;
          await page.evaluate(()=>window.__linkFixture.overlap(true));
          await blocked(anchor(6),true);
          await blocked(replaced,true);
          await page.evaluate(()=>window.__linkFixture.overlap(false));
          await blocked(anchor(6),false);
          await blocked(replaced,true);
          await page.locator(replaced).dispatchEvent("click");
          assert.equal(await page.evaluate(()=>window.__linkFixture.stats().actions),actionsBefore+1);
          currentStep = `${variant}/${linkCount}: keyboard navigation and trap release on new visit`;
          await page.locator(anchor(6)).press("Enter");
          await documentAt(4);
          await blocked(replaced,false);
          const outcome = await page.evaluate(()=>window.__linkFixture.stats());
          assert.equal(outcome.actions,actionsBefore+2);
          assert.equal(outcome.lastTarget,"6");
          Object.assign(result.regression, {changedLinkList:true,renamedBlockedDestination:true,
            trapCensorOverlap:true,trapOnlyClickBlocked:true,releasedKeyboardMove:true,
            trapClearedOnNewVisit:true,keyboardTarget:outcome.lastTarget});
        }
      }
      await page.evaluate(()=>window.__linkFixture.unmount());
      await page.close();
      currentPage=null;
    }
  }
  assert.deepEqual(errors,[]);
  const evidence={schemaVersion:1,createdAt:new Date().toISOString(),baselineCommit:baseline,comparedSourcePath:sourcePath,
    baselineFileSha256:createHash("sha256").update(baselineSource).digest("hex"),
    candidateWorkingTree:!proposedMemo,candidateKind:proposedMemo ? "bundle-only proposed memo" : "working-tree source",
    candidateParent:execFileSync("git",["rev-parse","HEAD"],{cwd:root,encoding:"utf8"}).trim(),
    candidateInputFileSha256:createHash("sha256").update(candidateFile).digest("hex"),
    candidateFileSha256:createHash("sha256").update(candidateSource).digest("hex"),browser:browser.version(),
    iterations,results,errors, ...(integrated ? {integrated:true} : {}),
    limitations:["Actual production React parent and viewer; synthetic local state/document transports, no Supabase traffic.","Only the compared GroupItemsJungle source is replaced with the baseline commit; shared component dependencies come from the same current checkout.","20/3000-link deterministic HTML sizes are controlled fixtures, not a representative distribution of user documents.","CSS/assets are omitted for component isolation; counters and measured JS walks do not measure whole-page rendering or input p95.","Instrumented querySelectorAll/NodeList.forEach timings include probe overhead in both variants.","No claim about hosted SQL timeouts or server capacity follows from these measurements."],
  };
  const output=path.join(outputDirectory,baselineOnly ? "s5-link-dom-baseline.json" : "s5-link-dom-profile.json");
  await fs.writeFile(output,JSON.stringify(evidence,null,2)+"\n");
  console.log(JSON.stringify({passed:true,output,results:results.map(({variant,linkCount,actualDraws,scans,visits,queryMs,walkMs,regression})=>({variant,linkCount,actualDraws,scans,visits,queryMs,walkMs,regression}))}));
} catch (error) {
  const state=currentPage && !currentPage.isClosed() ? await currentPage.evaluate(()=>({
    profile:window.__linkProfile,fixture:window.__linkFixture?.stats(),
    title:document.getElementById("wr-article-title")?.textContent,
    bodyText:document.body.textContent.slice(0,1200),
  })).catch(()=>null) : null;
  await fs.writeFile(path.join(outputDirectory,"s5-link-dom-failure.json"),JSON.stringify({
    passed:false,baselineCommit:baseline,currentStep,message:error.message,results,errors,state,
  },null,2)+"\n");
  console.error(JSON.stringify({passed:false,currentStep,message:error.message,errors}));
  throw error;
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
