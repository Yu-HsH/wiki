// Disposable Docker-only S5 / duel-v4 multi-account browser QA.
// No hosted project, persistent credentials, or production endpoints are used.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { chromium } from "@playwright/test";
import { parse, serialize } from "parse5";
import { createClient } from "@supabase/supabase-js";
import { buildSearchDocument } from "../supabase/functions/duel-search/document.mjs";
import { readLinkSections } from "../supabase/functions/duel-search-v4/sections.mjs";
import { repoRoot, runPsql } from "./supabase-runtime-common.mjs";
import { itemRaceBrowserRuntime } from "./item-race-review-runtime.mjs";
import { checkClockInRace, checkItemReadFailure, instrumentGroupAudio, recordStart,
  skipGroupIntro, verifyGroupAudio } from "./item-race-review-checks.mjs";
import { verifyS5LiveRecovery } from "./verify-s5-live-recovery-check.mjs";
import { createS5SustainedLifecycleHost, installS5SustainedTransport, summarizeS5SustainedFailure,
  verifyS5GameLifecyclePreflight, verifyS5SustainedPlay } from "./verify-s5-sustained-play-check.mjs";

const args = process.argv.slice(2);
const releasePackage = args[0] === "--release-package";
const runtimeArgs = releasePackage ? args.slice(1) : args;
const localReview = runtimeArgs[0] === "--review-local";
const modeArgs = localReview ? runtimeArgs.slice(1) : runtimeArgs;
const sustained = modeArgs[0] === "--sustained" ? Number(modeArgs[1]) : null;
const focused = localReview && modeArgs[0] === "--focused";
const only = focused ? modeArgs[1] : null;
assert.ok(modeArgs.length === 0 || (sustained !== null && modeArgs.length === 2 && [3,8].includes(sustained)) ||
  (focused && modeArgs.length <= 2 && (!only || ["s5","v4"].includes(only))),
  "Usage: [--review-local [--focused [s5|v4]]] | [--review-local] --sustained 3|8 | --release-package [--sustained 8]");
if (releasePackage) {
  assert.equal(localReview,false,"Release package QA uses the disposable CI stack only");
  assert.ok(sustained === null || sustained === 8,"The packaged sustained gate has eight distinct participants");
  assert.equal(process.env.S5_VALIDATION_DB_VARIANT,"memory-latency-release");
} else if (sustained !== null) assert.ok(["baseline","presence-review"].includes(process.env.S5_VALIDATION_DB_VARIANT),
  "Sustained QA requires S5_VALIDATION_DB_VARIANT=baseline|presence-review");
const { container, env, evidenceRoot } = itemRaceBrowserRuntime(localReview);
const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });
const token = randomUUID().slice(0, 8);
const browserPort = localReview ? "59317" : "5187";
const url = "http://127.0.0.1:"+browserPort;
const directory = path.join(evidenceRoot, sustained ? `s5-v4-sustained-${sustained}` : focused ? "s5-v4-focused" : "s5-v4-browser");
fs.mkdirSync(directory, { recursive: true });
let releasePackageModule, releasePackageContract;
const releasePackageChecks=[];
async function verifyReleasePackageAt(stage) {
  assert.equal(releasePackage,true);
  // This verifier reads the installed function definitions, metadata, ACLs and
  // migration history through the pinned local socket. A count or a saved
  // installer receipt alone is not evidence that the package is still active.
  releasePackageModule ??= await import("./s5-release-package.mjs");
  const proof=releasePackageModule.assertInstalledReleasePackage(container);
  assert.equal(proof.version,1);assert.equal(proof.state,"installed");
  for(const key of ["packageSha256","manifestSha256","baselineHistorySha256"])
    assert.match(proof[key],/^[0-9a-f]{64}$/);
  assert.equal(proof.verifiedFunctionCount,16);assert.equal(proof.metadataVerified,true);
  assert.ok(Number.isInteger(proof.migrationCount)&&proof.migrationCount>=78);
  assert.match(proof.lastMigration,/^\d{14}$/);
  if(releasePackageContract)assert.deepEqual(proof,releasePackageContract,
    "The exact installed release package remains unchanged throughout browser gameplay");
  const frontend=fs.readFileSync(path.join(repoRoot,"components/group-items-jungle/GroupItemsJungle.jsx"));
  const frontendBlob=createHash("sha1").update(`blob ${frontend.length}\0`).update(frontend).digest("hex");
  assert.equal(frontendBlob,"55b5d6f6b6f9a19a1a29e44c65a2838d40332c3d",
    "DB package browser verification uses the exact current main frontend, without the experimental memoization");
  releasePackageChecks.push({stage,recordedAt:new Date().toISOString(),frontendBlob,...proof});
  fs.writeFileSync(path.join(directory,"release-package-contract.json"),JSON.stringify({
    mode:"exact-installed-package-and-main-frontend",checks:releasePackageChecks,
  },null,2)+"\n");
  return proof;
}
const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
const sql = statement => {
  const result = runPsql(container, statement, { timeout: 120000 });
  if (result.status !== 0) throw Error("LOCAL SQL FAILED: " + result.stderr.slice(-2200));
  return result.stdout.trim();
};
function readSustainedSql(statement) {
  // The runtime above has already pinned the disposable Docker container.
  // Async I/O keeps Playwright's real WebSocket proxy and timers responsive
  // while a diagnostic SELECT runs. This connection cannot write game data.
  assert.ok(sustained);
  return new Promise((resolve,reject)=>{
    const child=spawn("docker",["exec","-i","--env",
      "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=10s -c lock_timeout=1s",
      container,"psql","-U","postgres","-d","postgres","-X","-v","ON_ERROR_STOP=1","-At","-P","pager=off"],
      {cwd:repoRoot,stdio:["pipe","pipe","pipe"]});
    let output="",stderr="",settled=false;
    const diagnosticError=code=>{
      const detail=stderr.replace(/https?:\/\/[^\s"'<>]+/g,"[URL]")
        .replace(/\bBearer\s+\S+/gi,"Bearer [REDACTED]")
        .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,"[JWT REDACTED]")
        .replace(/((?:access_token|refresh_token|apikey|authorization|password)["']?\s*[:=]\s*)[^\s,}]+/gi,"$1[REDACTED]")
        .trim().slice(-1800);
      const error=Error(code+(detail?": "+detail:""));error.reviewCheck=code;return error;
    };
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
    const timer=setTimeout(()=>{child.kill("SIGTERM");finish(diagnosticError("SUSTAINED_READONLY_DIAGNOSTIC_TIMEOUT"));},15_000);
    child.stdout.on("data",chunk=>{output+=chunk;if(output.length>2_000_000){child.kill("SIGTERM");finish(Error("SUSTAINED_DIAGNOSTIC_TOO_LARGE"));}});
    child.stderr.on("data",chunk=>{stderr=(stderr+chunk).slice(-6000);});
    child.on("error",()=>finish(Error("SUSTAINED_DIAGNOSTIC_PROCESS_FAILED")));
    child.on("close",code=>finish(code===0?null:diagnosticError("SUSTAINED_READONLY_DIAGNOSTIC_FAILED"),output.trim()));
    child.stdin.on("error",()=>finish(Error("SUSTAINED_DIAGNOSTIC_INPUT_FAILED")));
    child.stdin.end(statement);
  });
}
const log = message => console.log("PASS " + message);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, label, attempts = 75, interval = 450) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { const result = await check(); if (result) return result; }
    catch (error) { last = error; }
    await delay(interval);
  }
  throw Error(label + " timed out" + (last ? ": " + last.message : ""));
}
const users = [], contexts = [], lifecycleHosts = [], browserDiagnostics=new WeakMap(), fontStylesheetFixtures=[];
let browser, server, frontendBuildChild, sustainedBuildDirectory;
async function stopLocalProcess(child) {
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  child.kill("SIGTERM");
  const deadline=Date.now()+3000;
  while(child.exitCode===null&&child.signalCode===null&&Date.now()<deadline)await delay(50);
  if(child.exitCode===null&&child.signalCode===null){
    child.kill("SIGKILL");
    const killDeadline=Date.now()+1000;
    while(child.exitCode===null&&child.signalCode===null&&Date.now()<killDeadline)await delay(50);
  }
  assert.ok(child.exitCode!==null||child.signalCode!==null,"Disposable frontend process exited before removing its files");
}
async function buildSustainedFrontend(vite, browserEnv) {
  sustainedBuildDirectory=fs.mkdtempSync(path.join(os.tmpdir(),"wiki-s5-built-preview-"));
  await new Promise((resolve,reject)=>{
    const child=frontendBuildChild=spawn(process.execPath,[vite,"build","--mode","s4-product-candidate","--outDir",sustainedBuildDirectory,
      "--emptyOutDir"],{cwd:repoRoot,env:browserEnv,stdio:["ignore","pipe","pipe"]});
    let output="",settled=false,timedOut=false;
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve();};
    const timer=setTimeout(()=>{timedOut=true;void stopLocalProcess(child)
      .then(()=>finish(Error("SUSTAINED_FRONTEND_BUILD_TIMEOUT")),finish);},120_000);
    const append=chunk=>{output=(output+chunk).slice(-6000);};
    child.stdout.on("data",append);child.stderr.on("data",append);
    child.on("error",error=>finish(Error("SUSTAINED_FRONTEND_BUILD_FAILED: "+summarizeS5SustainedFailure(error).detail)));
    child.on("close",code=>finish(timedOut?Error("SUSTAINED_FRONTEND_BUILD_TIMEOUT"):code===0?null:Error("SUSTAINED_FRONTEND_BUILD_FAILED: "+
      summarizeS5SustainedFailure(Error(output)).detail)));
  });
  assert.ok(fs.existsSync(path.join(sustainedBuildDirectory,"index.html")));
  assert.ok(!fs.readFileSync(path.join(sustainedBuildDirectory,"index.html"),"utf8").includes("/@vite/client"),
    "Sustained gameplay uses built assets without the Vite development reload client");
}
async function createUser(index) {
  const username = `s5v4_${token}_${index}`, email = username + "@local.test";
  const password = `S5v4QA-${token}-${index}!`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true,
    user_metadata: { username, nickname: "QA " + index } });
  if (error || !data?.user?.id) throw Error("LOCAL Auth create: " + error?.message);
  const client = createClient(env.API_URL, env.ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  let signed;
  for (let attempt = 1; attempt <= 3; attempt++) {
    signed = await client.auth.signInWithPassword({ email, password });
    if (!signed.error && signed.data?.session) break;
    const failure = { index, attempt, name: signed.error?.name, status: signed.error?.status,
      code: signed.error?.code, message: signed.error?.message };
    console.warn("LOCAL Auth sign-in retry", JSON.stringify(failure));
    if (attempt < 3) await delay(1000 * attempt);
  }
  if (signed.error || !signed.data?.session) throw Error("LOCAL Auth sign-in failed after 3 attempts: " +
    JSON.stringify({ index, name: signed.error?.name, status: signed.error?.status,
      code: signed.error?.code, message: signed.error?.message }));
  sql("insert into public.profiles(id,username,nickname,synthetic_email) values (" +
    [data.user.id, username, "QA " + index, email].map(quote).join(",") + ") on conflict(id) do nothing;");
  const user = { id: data.user.id, client, session: signed.data.session };
  users.push(user);
  return user;
}
async function rpc(user, name, args) {
  const { data, error } = await user.client.rpc(name, args);
  if (error) throw Error(name + ": " + error.message + " (" + error.code + ")");
  return data;
}
const pageId = index => String(localReview ? 91000000+Number.parseInt(token.slice(0,6),16)*16+index : 90100+index);
const start = { title: "S5v4 Start " + token, pageId: pageId(1), revisionId: "101" };
const middle = { title: "S5v4 Middle " + token, pageId: pageId(2), revisionId: "102" };
const goal = { title: "S5v4 Goal " + token, pageId: pageId(3), revisionId: "103" };
const s5First = { title: "S5 첫 후보 " + token, pageId: pageId(11), revisionId: "111" };
const s5Second = { title: "S5 둘째 후보 " + token, pageId: pageId(12), revisionId: "112" };
const s5Candidates = [s5First, s5Second];
const s5Loops = sustained ? [
  { title: "S5 순환 문서 하나 " + token, pageId:pageId(13), revisionId:"113" },
  { title: "S5 순환 문서 둘 " + token, pageId:pageId(14), revisionId:"114" },
] : [];
const wiki = [start, middle, goal, ...s5Candidates, ...s5Loops];
const outgoing = new Map([[start, [middle]], [middle, [goal]],
  [s5First, [s5Second, ...s5Loops]], [s5Second, [s5First, ...s5Loops]]]);
for (const item of s5Loops) outgoing.set(item, [...s5Loops.filter(next=>next!==item), ...s5Candidates]);
for (const item of wiki) {
  item.snapshotId = randomUUID();
  const link = (outgoing.get(item) ?? []).map(next=>`<p><a href="/wiki/${encodeURIComponent(next.title)}">${next.title}</a></p>`).join("");
  item.html = `<div class="mw-parser-output"><h2>테스트 문서</h2>${link}</div>`;
  if(sustained) {
    const links=outgoing.get(item)??[];
    const indexed=buildSearchDocument(item.html,{currentTitle:item.title,links},{parse,serialize});
    item.searchNodes=indexed.textNodes;
    const sections=readLinkSections(indexed.documentHtml,parse);
    item.searchSections=Object.fromEntries(links.map(link=>[link.pageId,sections[link.title]??"본문"]));
  }
}
function seedWiki() {
  sql("begin; insert into public.wiki_pages(page_id,canonical_title) values " +
    wiki.map(p => `(${quote(p.pageId)},${quote(p.title)})`).join(",") + ";" +
    "insert into public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot) values " +
    wiki.map(p => `(${[p.snapshotId,p.pageId,p.revisionId,p.title].map(quote).join(",")})`).join(",") + ";" +
    "insert into public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal) values " +
    [...outgoing].flatMap(([from,links]) => links.map((to,ordinal)=>`(${[from.snapshotId,to.pageId,to.revisionId,to.title,to.title].map(quote).join(",")},${ordinal})`)).join(",") + "; commit;");
}
const binding = { namespace:"ink-s4-product", schemaVersion:"candidate-v3", rulesVersion:"ink-s5-test-v1",
  catalogVersion:"ink-s5-test-v1", modePolicyVersion:"wikipedia-s5-test-v1", policyDigest:localReview ? token.repeat(8) : "a".repeat(64) };
const s5Start = randomUUID(), s5Goal = randomUUID();
function seedS5() {
  const b = quote(JSON.stringify(binding));
  const a = quote(s5Start), z = quote(s5Goal);
  const aid = localReview ? pageId(5) : "11", zid = localReview ? pageId(6) : "22";
  const htmlA = `<p>시작</p><p><a href="/wiki/목표">목표</a></p>`, htmlB = `<p>목표</p>`;
  const statement = `BEGIN;
GRANT ink_product_owner TO postgres WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE ink_product_owner;
INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id)
  VALUES (${a},'${aid}','101','시작',gen_random_uuid()),(${z},'${zid}','102','목표',gen_random_uuid());
INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases)
  VALUES (${a},'${zid}','목표','{}'),(${z},'${aid}','시작','{}');
INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest)
  VALUES (${a},${quote(htmlA)},encode(sha256(convert_to(${quote(htmlA)},'UTF8')),'hex')),
         (${z},${quote(htmlB)},encode(sha256(convert_to(${quote(htmlB)},'UTF8')),'hex'));
INSERT INTO ink_product.policies VALUES (${b}::jsonb,3,8,1500,${a},${z});
INSERT INTO ink_product.wiki_course_pages VALUES (${b}::jsonb,'${aid}',${a}),(${b}::jsonb,'${zid}',${z});
INSERT INTO ink_product.s5_phase1_policies_v1 VALUES (${b}::jsonb,'s5-phase1-20261113-v1');
INSERT INTO ink_product.s5_phase2_policies_v1 VALUES (${b}::jsonb);
INSERT INTO ink_product.s5_phase3_policies_v1 VALUES (${b}::jsonb);
INSERT INTO ink_product.entry_policy_v1 VALUES ('review',${b}::jsonb,true,1,'group-3-8-20m-third-120s-v1')
ON CONFLICT (channel) DO UPDATE SET binding=excluded.binding,admission_enabled=true;
RESET ROLE;
REVOKE ink_product_owner FROM postgres GRANTED BY CURRENT_USER;
COMMIT;`;
  sql(statement);
  assert.equal(sql("select count(*) from pg_auth_members m join pg_roles r on r.oid=m.roleid where r.rolname='ink_product_owner' and m.grantor=(select oid from pg_roles where rolname='postgres');"),"0");
  log("S5 review-only policy seeded without persistent owner membership");
}
function fixture(title) {
  const normalized = decodeURIComponent(String(title || "").replaceAll("_", " ")).toLowerCase();
  return wiki.find(p => p.title.toLowerCase() === normalized) || start;
}
async function interceptWiki(context,actorId) {
  await context.route("https://**/*", route => route.abort("blockedbyclient"));
  if(sustained){
    // Built Vite entry modules await their CSS preloads. Aborting these exact
    // source @imports can reject the parent stylesheet and prevent App from
    // mounting. Empty local CSS keeps network isolation and uses system fonts;
    // this is not a check of hosted font loading or final font metrics.
    const stylesheets=[
      {source:"css/jungle65Fonts.css",url:"https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css"},
      {source:"css/wiki.css",url:"https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;700&family=IBM+Plex+Sans+KR:wght@400;500;700&display=swap"},
    ];
    const fixture={player:users.findIndex(user=>user.id===actorId)+1,stylesheets:stylesheets.map(item=>({
      source:item.source,origin:new URL(item.url).origin,path:new URL(item.url).pathname,requests:0}))};
    fontStylesheetFixtures.push(fixture);
    const exactUrls=new Map(stylesheets.map((item,index)=>[item.url,index]));
    await context.route(address=>exactUrls.has(address.href),async route=>{
      fixture.stylesheets[exactUrls.get(route.request().url())].requests++;
      await route.fulfill({status:200,contentType:"text/css",body:"/* Isolated QA: use system fallback fonts. */"});
    });
  }
  await context.route("**/functions/v1/wiki-snapshot", async route => {
    let body = {}; try { body = route.request().postDataJSON() || {}; } catch {}
    const item = wiki.find(p => p.pageId === String(body.pageId) && p.revisionId === String(body.revisionId));
    if (!item) return route.fulfill({status:409,json:{code:"UNKNOWN_LOCAL_FIXTURE"}});
    if(sustained&&body.includeDocument&&body.s5RoomId) {
      // Mirror the trusted Edge's immutable document preparation using its
      // actual public RPC and current-frame gate; never fake item availability.
      const {error}=await admin.rpc("prepare_s5_wiki_document_v1",{
        p_room:body.s5RoomId,p_actor:actorId,p_snapshot:item.snapshotId,
        p_html:item.html,p_nodes:item.searchNodes,p_sections:item.searchSections,
      });
      if(error)return route.fulfill({status:503,json:{code:"LOCAL_DOCUMENT_INDEX_PREPARATION_FAILED"}});
    }
    return route.fulfill({status:200,json:{snapshotId:item.snapshotId,pageId:item.pageId,revisionId:item.revisionId,
      canonicalTitle:item.title,documentHtml:item.html,links:[]}});
  });
  await context.route("https://ko.wikipedia.org/**", route => {
    const request = new URL(route.request().url()), params = request.searchParams;
    const item = fixture(params.get("page") || params.get("titles") ||
      (request.pathname.includes("/page/summary/") ? decodeURIComponent(request.pathname.split("/").at(-1)) : ""));
    const next = outgoing.get(item) ?? [];
    let data;
    if (request.pathname === "/w/api.php" && params.get("list") === "random")
      data = {query:{random:[{id:start.pageId,title:start.title,ns:0}]}};
    else if (request.pathname === "/w/api.php" && params.get("prop") === "links")
      data = {query:{pages:{[item.pageId]:{pageid:item.pageId,title:item.title,
        links:next.map(link=>({ns:0,title:link.title}))}}}};
    else if (request.pathname === "/w/api.php" && params.get("action") === "parse")
      data = {parse:{title:item.title,pageid:item.pageId,revid:item.revisionId,text:{"*":item.html}}};
    else if (request.pathname.includes("/page/summary/"))
      data = {title:item.title,pageid:item.pageId,revision:item.revisionId,extract:"Isolated fixture"};
    else if (request.pathname === "/w/api.php" && params.get("list") === "search")
      data = {query:{search:wiki.map(p=>({title:p.title,snippet:"Test"}))}};
    else return route.fulfill({status:404,json:{code:"UNSUPPORTED_LOCAL_WIKI"}});
    return route.fulfill({status:200,json:data,headers:{"access-control-allow-origin":"*"}});
  });
}
async function actor(user, width=390, groupAudio=false) {
  const lifecycleHost=sustained&&user.id===users[0].id
    ? await createS5SustainedLifecycleHost(chromium) : null;
  if(lifecycleHost)lifecycleHosts.push(lifecycleHost);
  const context = lifecycleHost?.context ?? await browser.newContext({viewport:{width,height:844},serviceWorkers:"block",
    reducedMotion:focused ? "no-preference" : "reduce"});
  contexts.push(context);
  await context.addInitScript(session=>{
    if (location.hostname==="127.0.0.1") localStorage.setItem("sb-127-auth-token",JSON.stringify(session));
  },user.session);
  if(sustained)await context.addInitScript(()=>{
    window.__s5BootPreloadErrors=[];
    window.addEventListener("vite:preloadError",event=>{
      if(window.__s5BootPreloadErrors.length<10)window.__s5BootPreloadErrors.push(String(event.payload?.message??"VITE_PRELOAD_ERROR"));
    });
  });
  if (groupAudio) await instrumentGroupAudio(context);
  await interceptWiki(context,user.id);
  const sustainedTransport = sustained ? await installS5SustainedTransport(context,{apiUrl:env.API_URL}) : null;
  const page = await context.newPage();
  const errors=[];
  const diagnostics={pageErrors:[],consoleErrors:[],resources:[],page};
  browserDiagnostics.set(context,diagnostics);
  page.on("pageerror",error=>{
    errors.push(error.message);
    if(sustained){
      const detail=summarizeS5SustainedFailure(error).detail;
      diagnostics.pageErrors.push({name:error.name??"Error",detail});
      console.error("SUSTAINED BROWSER PAGE ERROR: "+detail);
    }
  });
  if(sustained){
    const requests=new WeakMap();
    page.on("request",request=>{
      const address=new URL(request.url()),type=request.resourceType();
      if(!["document","script","stylesheet","font"].includes(type))return;
      const record={type,origin:address.origin,path:address.pathname,status:null,failure:null};
      requests.set(request,record);diagnostics.resources.push(record);
    });
    page.on("response",response=>{const record=requests.get(response.request());if(record)record.status=response.status();});
    page.on("requestfailed",request=>{const record=requests.get(request);if(record)
      record.failure=summarizeS5SustainedFailure(Error(request.failure()?.errorText??"REQUEST_FAILED")).detail;});
    page.on("console",message=>{
      if(message.type()==="error"&&diagnostics.consoleErrors.length<20)
        diagnostics.consoleErrors.push(summarizeS5SustainedFailure(Error(message.text())).detail);
    });
  }
  let lifecycle=null;
  if(lifecycleHost){
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({reducedMotion:"reduce"});
    lifecycle=await lifecycleHost.attach(page);
    try {
      lifecycle.preflight=await lifecycle.cycle({holdMs:1000});
      console.log("PASS native Chromium lifecycle capability preflight (trusted freeze/resume, timers paused)");
    } catch(error) {
      error.reviewCheck="LIFECYCLE_CAPABILITY_PREFLIGHT_FAILED";
      throw error;
    }
  }
  return {user,context,page,errors,sustainedTransport,lifecycle};
}
async function navigate(actor, relative) {
  await actor.page.goto(url + relative, {waitUntil:"domcontentloaded",timeout:60000});
}
async function createItemRoom(actor, mode) {
  const segment = mode === "duel" ? "duel-v4" : "group-items";
  await navigate(actor,"/multiplayer?mode="+mode);
  await actor.page.getByRole("checkbox",{name:"아이템전으로 진행"}).check({timeout:20000});
  await actor.page.getByRole("button",{name:"방 생성",exact:true}).click();
  try {
    await actor.page.waitForURL(new RegExp("/multiplayer/"+segment+"/[a-f0-9-]{36}$"),{timeout:20000});
  } catch (error) {
    await actor.page.screenshot({path:path.join(directory,mode+"-create-failed.png")});
    throw Error(error.message+"\n"+(await actor.page.locator("body").innerText()).slice(-700));
  }
  const code = actor.page.locator(".wr-room-code-value");
  await code.waitFor({state:"visible",timeout:20000});
  return { code:(await code.innerText()).trim(), roomId:actor.page.url().split("/").at(-1) };
}
async function joinItemRoom(actor, mode, room, code) {
  const segment = mode === "duel" ? "duel-v4" : "group-items";
  await navigate(actor,"/multiplayer?mode="+mode);
  await actor.page.getByRole("textbox",{name:"방 코드"}).fill(code);
  await actor.page.getByRole("button",{name:"참가",exact:true}).click();
  await actor.page.waitForURL("**/multiplayer/"+segment+"/"+room,{timeout:20000});
}
async function readyGroup(room,members,agents) {
  for(let i=0;i<members.length;i++){
    const page=agents[i].page;
    const candidate=s5Candidates[i % s5Candidates.length];
    const search=page.getByRole("search",{name:"내 문서 후보 검색"});
    await search.getByRole("textbox").fill(candidate.title);
    await search.getByRole("button",{name:"검색",exact:true}).click();
    await page.getByRole("list",{name:"문서 후보 검색 결과"})
      .getByRole("button").filter({hasText:candidate.title}).click();
    await page.getByRole("button",{name:"후보 취소",exact:true}).waitFor({state:"visible"});
    await page.getByRole("button",{name:"준비",exact:true}).click({timeout:20000});
    await waitFor(()=>sql("select ready from ink_product.members where room_id="+quote(room)+
      " and actor_id="+quote(members[i].id))==="t",
      `S5 player ${i+1} ready acknowledged`,75,300);
  }
}
async function verifyS5FinishAndRematch(count, room, members, agents) {
  const started=await rpc(members[0],"get_group_items_product_room_v1",{p_room:room,p_binding:null});
  assert.equal(started.freeWiki,true,"S5 browser flow must use a new free-Wikipedia room");
  assert.ok(s5Candidates.some(candidate=>candidate.title===started.target?.title),"S5 must draw a submitted goal");
  const link = a=>a.page.locator(`article.article-content a[data-wiki-title="${started.target.title}"]`);
  // Every player must reach the seeded goal through the actual article click,
  // not by direct SQL updates or a fabricated terminal state.
  for(let i=0;i<count;i++){
    try {
      await link(agents[i]).waitFor({state:"visible",timeout:7000});
    } catch(error) {
      const dom=await agents[i].page.evaluate(()=>({
        phase:document.querySelector("[data-product-group-phase]")?.getAttribute("data-product-group-phase"),
        documentSource:document.querySelector("[data-product-document-source]")?.getAttribute("data-product-document-source"),
        article:document.querySelector("article.article-content")?.innerHTML.slice(0,1400),
        anchors:[...document.querySelectorAll("article a")].map(a=>({html:a.outerHTML,visible:!!a.getClientRects().length})),
        failure:document.querySelector(".gip-document")?.innerText.slice(0,700),
      }));
      console.error("S5 ARTICLE DIAGNOSTIC",JSON.stringify({count,player:i+1,dom}));
      await agents[i].page.screenshot({path:path.join(directory,`s5-${count}-missing-goal-anchor.png`),animations:"disabled"});
      throw error;
    }
    await link(agents[i]).click();
    await waitFor(()=>sql("select status from ink_product.members where room_id="+quote(room)+
      " and actor_id="+quote(members[i].id))==="finished",
      `S5 ${count} player ${i+1} real goal completion`,70,300);
    if(i===0){
      const first=agents[0].page;
      await first.getByRole("heading",{name:"1위 완주"}).waitFor({state:"visible"});
      await first.getByRole("button",{name:/관전하기/}).click();
      const watching=first.getByRole("region",{name:"상대 문서 관전"});
      await watching.getByRole("heading",{name:"경로 비교"}).waitFor({state:"visible"});
      assert.equal(await first.locator(".item-race-slots").count(),0);
      const progress=await rpc(members[0],"get_group_items_product_room_v1",{p_room:room,p_binding:null});
      const own=progress.players.find(player=>player.participantId===progress.participantId);
      assert.equal(own.rank,1);
      assert.equal(own.pathTitles.at(-1),progress.target.title);
      assert.ok(progress.players.filter(player=>player.status==="playing").every(player=>player.pathTitles==null));
    }
  }
  await waitFor(()=>sql("select phase from ink_product.rooms where id="+quote(room))==="finished",
    `S5 ${count} authoritative terminal`,100,400);
  const resultCount=()=>Number(sql("select count(*) from ink_product.results where room_id="+quote(room)));
  const projected=()=>Number(sql("select count(*) from ink_product.result_projection_v1 where room_id="+quote(room)));
  const xpCount=()=>Number(sql("select count(*) from public.xp_ledger where source_id in ("+
    "select participant_id from ink_product.results where room_id="+quote(room)+")"));
  await waitFor(()=>resultCount()===count&&projected()===count&&xpCount()>=count,
    `S5 ${count} complete result and XP projection`,65,350);
  const rankXp=sql("select string_agg(rank::text||':'||xp::text,',' order by rank) from ink_product.results where room_id="+quote(room));
  const expected=Array.from({length:count},(_,i)=>`${i+1}:${[70,55,45][i]??35}`).join(",");
  assert.equal(rankXp,expected,`S5 ${count} ranking XP`);
  for(let i=0;i<count;i++){
    const a=agents[i];
    await a.page.locator('[data-product-group-phase="finished"]').waitFor({state:"visible",timeout:30000});
    await a.page.locator('section[aria-label="아이템 그룹 결과"]').waitFor({state:"visible"});
    const times=await a.page.locator(".wr-standings-list .wr-srow-time").allTextContents();
    assert.ok(times.length===count && times.every(time=>/^\d{2}:\d{2}$/.test(time)),JSON.stringify(times));
    const expectedXp=[70,55,45][i]??35;
    const ownRoom=await rpc(members[i],"get_group_items_product_room_v1",{p_room:room,p_binding:null});
    assert.equal(ownRoom.phase,"finished");
    const own=ownRoom.results.find(row=>row.participantId===ownRoom.participantId);
    assert.equal(own?.xp,expectedXp,`S5 ${count} member ${i+1} XP`);
    assert.ok(ownRoom.players.every(player=>player.status==="finished" && player.moveCount>=1));
    assert.ok(ownRoom.players.every(player=>player.pathTitles?.at(-1)===ownRoom.target.title));
  }
  await agents[0].page.reload({waitUntil:"domcontentloaded"});
  await agents[0].page.locator('section[aria-label="아이템 그룹 결과"]').waitFor({state:"visible",timeout:20000});
  assert.equal(await agents[0].page.locator(".wr-standings-list .wr-srow").first().evaluate(row=>{
    const time=row.querySelector(".wr-srow-time").getBoundingClientRect();
    const moves=row.querySelector(".wr-srow-moves").getBoundingClientRect();
    return time.right<=moves.left || moves.right<=time.left || time.bottom<=moves.top || moves.bottom<=time.top;
  }),true,"S5 result time and moves must not share a cell");
  log(`S5 ${count} real goal clicks, result DOM, all ranks/XP and F5 verified`);
  const before={results:resultCount(),projection:projected(),xp:xpCount()};
  const host=agents[0].page;
  await host.getByRole("button",{name:"같은 멤버로 다시 준비하기"}).click();
  await host.waitForURL(next=>/\/multiplayer\/group-items\/[a-f0-9-]{36}$/.test(next.pathname) && next.pathname!=="/multiplayer/group-items/"+room,{timeout:20000});
  const nextRoom=host.url().split("/").at(-1);
  assert.notEqual(nextRoom,room,"S5 rematch room must be new");
  const next=await rpc(members[0],"get_group_items_product_room_v1",{p_room:nextRoom,p_binding:null});
  assert.equal(next.phase,"waiting");
  assert.equal(next.players.length,1,"S5 rematch starts with host, no implicit member rejoin");
  assert.equal(sql("select previous_room_id from ink_product.rooms where id="+quote(nextRoom)),room);
  assert.equal(sql(`select enabled from private.exploration_hint_options_v1 where mode='group_items' and room_id=${quote(nextRoom)}`),"t");
  assert.equal(sql(`select count(*) from private.exploration_hint_documents_v1 where room_id=${quote(nextRoom)}`),"0");
  for(const guest of agents.slice(1)) {
    await guest.page.getByRole("button",{name:"재경기 준비방 참가",exact:true}).click({timeout:25000});
    await guest.page.waitForURL("**/multiplayer/group-items/"+nextRoom,{timeout:15000});
  }
  assert.equal(sql(`select count(*) from ink_product.members where room_id=${quote(nextRoom)} and (ready or target_candidate_id is not null)`),"0");
  await readyGroup(nextRoom,members,agents);
  assert.equal(Number(sql("select count(*) from ink_product.members where room_id="+quote(nextRoom)+
    " and status='waiting' and ready")),count);
  await host.reload({waitUntil:"domcontentloaded"});
  await host.getByRole("button",{name:"경기 시작"}).waitFor({state:"visible",timeout:30000});
  await host.getByRole("button",{name:"경기 시작"}).click();
  await host.locator('[data-product-group-phase="playing"]').waitFor({state:"visible",timeout:25000});
  assert.equal(Number(sql("select count(*) from ink_product.members where room_id="+quote(nextRoom)+" and status='playing'")),count);
  assert.deepEqual({results:resultCount(),projection:projected(),xp:xpCount()},before,
    `S5 ${count} rematch must not duplicate old results/XP`);
  await host.screenshot({path:path.join(directory,`s5-${count}-finished-rematch.png`),animations:"disabled"});
  log(`S5 ${count} UI rematch, all players rejoin/ready, fresh restart, old result/XP immutable`);
}


async function verifyS5LatencyBrowser() {
  // The browser performs real fetches through Playwright's local-only delayed
  // route. This intentionally tests UI time presentation, NOT the server parry RPC.
  const context=await browser.newContext({viewport:{width:390,height:844},
    serviceWorkers:"block",reducedMotion:"reduce"});
  contexts.push(context);
  const page=await context.newPage();
  let requests=0,deadline=null;
  await page.route("**/__s5_rtt_probe",async route=>{
    const n=requests++;
    if(n===1) await delay(1400); // upstream delay BEFORE server observation
    const serverObservedAt=Date.now();
    if(n<2)deadline=serverObservedAt+1500;
    await route.fulfill({status:200,contentType:"application/json",
      body:JSON.stringify({serverObservedAt,deadline,seq:n+1})});
  });
  await page.goto(url+"/login",{waitUntil:"domcontentloaded"});
  await page.evaluate(async()=>{
    const module=await import("/tests/s5ReactionBrowserHarness.jsx");
    module.initialize();
  });
  const send=()=>page.evaluate(async()=>{
    const started=performance.now();
    const response=await fetch("/__s5_rtt_probe");
    if(!response.ok)throw Error("LOCAL_CLOCK_PROBE_FAILED");
    const sample=await response.json();
    return window.__s5ReactionBrowser.accept(sample,performance.now()-started);
  });
  await send(); // Establish the clock while the network round trip is short.
  const slow=await send();
  assert.ok(slow.rtt>=1300&&slow.rtt<5000,"actual delayed fetch RTT: "+slow.rtt);
  assert.ok(slow.legacyNow-slow.fixedNow>=1200,
    "the old conservative effect clock must retain the pre-server latency");
  await delay(150); // original presentation would already have closed
  const fast=await send();
  assert.equal(requests,3,"fast baseline, delayed read, fast follow-up");
  assert.ok(fast.rtt<400,"fast follow-up request must be fast: "+fast.rtt);
  assert.equal(fast.deadline,deadline);
  const before=await page.evaluate(()=>window.__s5ReactionBrowser.frame());
  assert.ok(before.legacyNow>=deadline,
    "original warning clock must have prematurely expired for this test to be meaningful");
  assert.ok(before.fixedNow<deadline,
    "S5 warning clock must still precede the authoritative deadline");
  await page.waitForFunction(()=> {
    const legacy=document.querySelector('[data-reaction-clock="legacy"] button.gip-parry');
    const fixed=document.querySelector('[data-reaction-clock="fixed"] button.gip-parry');
    return legacy?.disabled===true&&fixed?.disabled===false;
  },null,{timeout:2000});
  await page.screenshot({path:path.join(directory,"s5-reaction-clock-high-rtt.png"),animations:"disabled"});
  await page.locator('[data-reaction-clock="fixed"] button.gip-parry').click();
  const clicks=await page.evaluate(()=>window.__s5ReactionBrowser.clicks());
  assert.equal(clicks,1,"fixed S5 timed parry remains directly clickable");
  // Both paths always retain the exact same received authority deadline.
  const frame=await page.evaluate(()=>window.__s5ReactionBrowser.frame());
  assert.equal(frame.fixedDeadline,frame.legacyDeadline);
  assert.equal(frame.fixedDeadline,deadline);
  log("S5 actual Chromium 1400ms pre-observation delay then fast response: legacy early-disabled, fixed 64px reaction clickable");
  await context.close();
}

function engineSql(statement) {
  return sql(`begin; grant ink_product_owner to postgres with set true; set local role ink_product_owner;
    ${statement}
    reset role; revoke ink_product_owner from postgres granted by current_user; commit;`);
}

async function checkReviewedS5(room, session, agents) {
  const [host, guest, third] = agents;
  const args = {p_room:room,p_session:session,p_binding:binding};
  const read = async actor => (await rpc(actor.user,"get_group_items_product_state_v1",args)).body;
  const held = async actor => {
    const body = await read(actor);
    const grant = body.inventory.find(Boolean);
    return grant && { body, grant };
  };
  const setItem = (grant, item) => engineSql(`update ink_product_engine.ink_grants_v1
    set item_id=${quote(item)},base_tier='normal' where session_id=${quote(session)} and grant_id=${quote(grant)} and consumed_at is null;`);
  const act = (actor, operation, payload, request=randomUUID()) =>
    rpc(actor.user,"act_group_items_product_v1",{...args,p_request:request,p_operation:operation,p_payload:payload}).then(result=>result.body);

  await checkClockInRace({mode:"s5",receiver:guest,attacker:host,route:url+"/multiplayer/group-items/"+room,directory,waitFor,
    async prepare(attacker, receiver) {
      const first = await waitFor(()=>held(attacker),"S5 natural supply for attack",110,300);
      const second = await waitFor(()=>held(receiver),"S5 natural supply for parry",110,300);
      setItem(first.grant.grantId,"ink");
      setItem(second.grant.grantId,"parry");
    },
    async attack(attacker, receiver) {
      const hit = await read(receiver);
      const { body, grant } = await held(attacker);
      const result = await act(attacker,"attack",{grantId:grant.grantId,expectedInventoryVersion:body.self.inventoryVersion,
        targetParticipantIds:[hit.self.participantId]});
      assert.equal(result.code,"ATTACK_ACCEPTED",JSON.stringify(result));
      assert.equal(Date.parse(result.dueAt)-Date.parse(result.authorityReceivedAt),1500);
      return result;
    }});

  const roulette = await waitFor(()=>held(guest),"S5 held grant for roulette",90,300);
  setItem(roulette.grant.grantId,"roulette");
  await guest.page.locator(".item-race-settings summary").click();
  await guest.page.locator(".item-race-settings summary").click();
  await guest.page.evaluate(()=>window.dispatchEvent(new Event("online")));
  await guest.page.locator('.item-race-slot[data-item-id="roulette"]').waitFor({state:"visible"});
  const rouletteInput = {
    grantId:roulette.grant.grantId,expectedInventoryVersion:roulette.body.self.inventoryVersion,
  };
  // This fixture commits a real failed draw without changing the engine RNG.
  const penalty = JSON.parse(sql(`begin;
    set local request.jwt.claim.sub = ${quote(guest.user.id)};
    create temp table review_roulette(body jsonb) on commit drop;
    do $review$
    declare reply jsonb;
    begin
      for attempt in 1..30 loop
        begin
          reply := public.act_group_items_product_v1(${quote(room)},${quote(session)},${quote(JSON.stringify(binding))}::jsonb,
            gen_random_uuid(),'roulette',${quote(JSON.stringify(rouletteInput))}::jsonb)->'body';
          if reply->>'success'='true' then raise exception using errcode='P1901'; end if;
          insert into review_roulette values(reply);
          return;
        exception when sqlstate 'P1901' then null;
        end;
      end loop;
      raise exception 'No failed roulette draw for the local fixture';
    end $review$;
    select body from review_roulette;
    commit;`).split(/\r?\n/).find(line=>line.startsWith("{")));
  assert.equal(penalty.code,"ROULETTE_RESOLVED");
  assert.equal(penalty.success,false);
  const feedback = page=>page.getByText("약화저주에 맞았어요",{exact:true});
  const curseSounds = ({page})=>page.evaluate(()=>window.reviewItemSounds.filter(sound=>sound==="weakening_curse/apply.wav").length);
  await guest.page.evaluate(()=>window.dispatchEvent(new Event("online")));
  await waitFor(async()=>!(await read(guest)).inventory.some(grant=>grant?.grantId===roulette.grant.grantId),"S5 roulette grant consumed");
  // Allow the actual recipient SSE/WSS and presentation to consume that commit.
  await guest.page.waitForFunction(()=>!document.querySelector('.item-race-slot[data-item-id="roulette"]'));
  assert.equal((await read(guest)).weakeningHits.length,0);
  assert.equal(await feedback(guest.page).count(),0);
  assert.equal(await curseSounds(guest),0);
  assert.equal(sql(`select count(*) from ink_product_engine.ink_s5_modifiers_v1
    where session_id=${quote(session)} and source_receipt=${quote(penalty.receiptId)} and kind='weakening';`),"1");

  const caster = await waitFor(()=>held(third),"S5 held grant for curse");
  setItem(caster.grant.grantId,"weakening");
  const target = roulette.body.self.participantId;
  const request = randomUUID();
  const payload = {grantId:caster.grant.grantId,expectedInventoryVersion:caster.body.self.inventoryVersion,targetParticipantId:target};
  const invalid = await act(third,"weakening",{...payload,targetParticipantId:caster.body.self.participantId});
  assert.equal(invalid.ok,false);
  const applied = await act(third,"weakening",payload,request);
  assert.equal(applied.code,"WEAKENING_APPLIED");
  await feedback(guest.page).waitFor({state:"visible",timeout:5500});
  await guest.page.screenshot({path:path.join(directory,"s5-r2-recipient-curse.png")});
  const hits = (await read(guest)).weakeningHits;
  assert.equal(hits.length,1);
  assert.equal((await act(third,"weakening",payload,request)).receiptId,applied.receiptId);
  assert.deepEqual((await read(guest)).weakeningHits,hits);
  const others = await Promise.all([read(host),read(third)]);
  assert.deepEqual(others.map(body=>body.weakeningHits),[[],[]]);
  const sounds = await Promise.all(agents.map(curseSounds));
  assert.deepEqual(sounds,[0,1,0]);
  fs.writeFileSync(path.join(directory,"s5-r2-curse.json"),JSON.stringify({
    roulette:{ code:penalty.code, success:false, hitCount:0, incomingSoundCount:0 },
    curse:{ code:applied.code, hits, sounds, registeredOnlyForRecipient:true, invalidCode:invalid.code },
  },null,2)+"\n");
  log("R2 real self roulette applies without a curse cue; real successful curse has one recipient cue and audio");

  await checkItemReadFailure({page:third.page,directory,waitFor});
}

// SELECT-only diagnostics. The sustained workload never writes game state,
// grants, clocks, item probabilities, or transport results directly to SQL.
async function inspectSustainedDatabase(room,session) {
  return JSON.parse(await readSustainedSql(`select jsonb_build_object(
    'environment',jsonb_build_object(
      'variant',${quote(process.env.S5_VALIDATION_DB_VARIANT ?? '')},
      'migrationCount',(select count(*) from supabase_migrations.schema_migrations),
      'presenceHelperExists',to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') is not null,
      'phase2Enabled',exists(select from ink_product.rooms r join ink_product.s5_phase2_policies_v1 p using(binding)
        where r.session_id=${quote(session)} and r.binding->>'schemaVersion'='candidate-v3'),
      'functionDigests',(select jsonb_object_agg(name,case when oid is null then null else
        encode(sha256(convert_to(pg_get_functiondef(oid),'UTF8')),'hex') end)
        from (values
          ('grantReader',to_regprocedure('ink_product.read_match_state_v1_grant(uuid,uuid)')),
          ('legacyReader',to_regprocedure('ink_product.read_match_state_v1_legacy(uuid,uuid)')),
          ('presenceHelper',to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)'))
        ) f(name,oid))),
    'duplicateProductRequests',(select count(*) from
      (select 1 from ink_product.match_receipts where room_id=${quote(room)}
       group by room_id,actor_id,owner_epoch,request_id having count(*)>1) duplicates),
    'duplicateEngineRequests',(select count(*) from
      (select 1 from ink_product_engine.ink_receipts_v1 where session_id=${quote(session)}
       group by session_id,principal_scope,principal_id,request_id having count(*)>1) duplicates),
    'duplicateMovementSteps',(select count(*) from
      (select 1 from ink_product_engine.ink_moves_v1 where session_id=${quote(session)}
       group by session_id,receipt_id,receipt_step having count(*)>1) duplicates),
    'productReceiptCount',(select count(*) from ink_product.match_receipts where room_id=${quote(room)}),
    'engineReceiptCount',(select count(*) from ink_product_engine.ink_receipts_v1 where session_id=${quote(session)}),
    'members',(select coalesce(jsonb_agg(jsonb_build_object(
      'actorId',m.actor_id,'status',m.status,'engineStatus',e.player_status,
      'progressVersion',e.progress_version,'productProgressVersion',m.progress_version,
      'moveCount',e.move_count,'pageId',e.current_page_id,
      'snapshotMatches',m.progress_version=e.progress_version and d.page_id=e.current_page_id and d.revision_id=e.current_revision_id,
      'normalMoves',(select count(*) from ink_product_engine.ink_moves_v1 mv
        where mv.session_id=e.session_id and mv.actor_participant_id=e.participant_id and mv.operation='normal_link'),
      'naturalGrants',(select count(*) from ink_product_engine.ink_grants_v1 g
        where g.session_id=e.session_id and g.owner_participant_id=e.participant_id and g.source_round is not null),
      'consumedGrants',(select count(*) from ink_product_engine.ink_grants_v1 g
        where g.session_id=e.session_id and g.owner_participant_id=e.participant_id and g.consumed_at is not null)
    ) order by m.admission_order),'[]'::jsonb)
    from ink_product.members m join ink_product_engine.ink_members_v1 e
      on e.session_id=${quote(session)} and e.participant_id=m.participant_id and e.owner_epoch=m.owner_epoch
    left join ink_product.wiki_snapshots d on d.id=m.snapshot_id
    where m.room_id=${quote(room)}));`));
}

async function groupRound(count) {
  const members=users.slice(0,count);
  const agents=[];
  for(let i=0;i<count;i++) {
    const a=await actor(members[i],focused ? (i===0 ? 1280 : 390) : (i===0 ? 390 : 1280),focused);
    agents.push(a);
  }
  const {roomId:room,code}=await createItemRoom(agents[0],"group");
  for(const guest of agents.slice(1)) await joinItemRoom(guest,"group",room,code);
  if (localReview && !focused && count===3) {
    await rpc(members[0],"configure_exploration_hints_v1",{p_mode:"group_items",p_room:room,p_enabled:true});
  }
  await readyGroup(room,members,agents);
  if (focused) {
    const rejoined = await actor(members[1],390,true);
    await Promise.all(agents.map(({page})=>page.waitForFunction(()=>window.reviewSoundReady)));
    await skipGroupIntro(agents[2].page);
    const confirm = await recordStart(agents,"s5",directory);
    const requestedAt = Date.now();
    await agents[0].page.getByRole("button",{name:"경기 시작",exact:true}).click({timeout:15000});
    const epoch = sql(`select floor(extract(epoch from scheduled_start_at)*1000) from ink_product.rooms where id=${quote(room)};`);
    const normalStart = confirm({requestedAt,
      serverStartedAt:async()=>Date.parse((await rpc(members[0],"get_group_items_product_room_v1",
        {p_room:room,p_binding:binding})).lifecycle?.started_at),
      verify:async startMs=>{
        assert.equal(startMs,Number(epoch));
        await verifyGroupAudio(agents,rejoined.page,directory,startMs);
      },
    });
    const resumedStart = (async()=>{
      await navigate(rejoined,"/multiplayer/group-items/"+room);
      await rejoined.page.locator('[data-countdown-stage="countdown"]').waitFor({state:"visible",timeout:12_000});
      assert.equal(await rejoined.page.locator(".item-race-intro").count(),0);
      await rejoined.page.screenshot({path:path.join(directory,"s5-rejoined-during-reservation.png")});
    })();
    await Promise.all([normalStart,resumedStart]);
    const session=await waitFor(()=>sql("select session_id from ink_product.rooms where id="+quote(room)),"S5 playing session");
    await checkReviewedS5(room,session,agents);
    for(const a of agents) assert.equal(a.errors.length,0,a.errors.join("; "));
    return;
  }
  await agents[0].page.getByRole("button",{name:"경기 시작",exact:true}).click({timeout:20000});
  await agents[0].page.locator('[data-countdown-stage="intro"] .wr-cinematic-stage').waitFor({state:"visible"});
  await agents[0].page.waitForFunction(()=>{
    const tick=document.querySelector('[data-countdown-stage="countdown"] .countdown-number');
    return tick?.textContent==="3" && !document.querySelector(".item-race-intro");
  },null,{timeout:12000});
  const session=await waitFor(()=>sql("select session_id from ink_product.rooms where id="+quote(room)), "S5 initialized room");
  for(const a of agents) {
    await a.page.locator('[data-product-group-phase="playing"]').waitFor({state:"visible",timeout:40000});
    await a.page.getByRole("button",{name:"키온 보내기"}).waitFor({state:"visible",timeout:40000});
  }
  log(`S5 ${count} authenticated Chromium clients see active gameplay and Kion dock`);
  if(count===3 && !sustained) {
    if (localReview) {
      const responses = await Promise.all(members.map(async ({session})=>{
        const response = await fetch(env.API_URL+"/functions/v1/exploration-hints",{
          method:"POST",headers:{apikey:env.ANON_KEY,Authorization:"Bearer "+session.access_token,"Content-Type":"application/json"},
          body:JSON.stringify({mode:"group_items",roomId:room}),
        });
        const data = await response.json();
        assert.equal(response.status,200,JSON.stringify(data));
        assert.deepEqual(data.titles,[]);
        return { status:response.status, titles:data.titles, nextAt:data.nextAt };
      }));
      assert.ok(responses.every(response=>Date.parse(response.nextAt)>Date.now()));
      assert.ok(responses.every(response=>response.nextAt===responses[0].nextAt));
      fs.writeFileSync(path.join(directory,"s5-local-hint-edge.json"),JSON.stringify(responses,null,2)+"\n");
      log("Pinned exploration-hints Edge invoked by three separate signed S5 sessions");
    }
    const sender=agents[0].page, recipient=agents[1].page;
    await waitFor(()=>sender.getByRole("button",{name:"키온 보내기"}).isEnabled(),"S5 Kion WSS join",80,300);
    await sender.getByRole("button",{name:"키온 보내기"}).click();
    await sender.getByRole("button",{name:/감정표현 보내기:/}).first().click();
    await recipient.locator(".s5-kion-floating .s5-kion-reaction").first().waitFor({state:"visible",timeout:15000});
    log("S5 player-to-player real WSS Kion delivery");
    await sender.screenshot({path:path.join(directory,"s5-kion-mobile-390.png"),animations:"disabled"});
    await waitFor(()=>sql("select count(*) from ink_product_engine.ink_grants_v1 where session_id="+quote(session)+" and source_round=1;") === "3",
      "S5 20-second natural supply",100,500);
    log("S5 natural first supply: 3 recipients at 20 seconds, no worker");
    await agents[0].page.reload({waitUntil:"domcontentloaded"});
    await agents[0].page.getByRole("button",{name:"키온 보내기"}).waitFor({state:"visible",timeout:20000});
    for(const width of [320,360,390,430]) {
      await agents[0].page.setViewportSize({width,height:width===320?720:width===360?800:width===390?844:932});
      await agents[0].page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
      const values=await agents[0].page.evaluate(()=>({width:document.documentElement.clientWidth,
        overflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth),
        height:window.innerHeight,
        dock:document.querySelector(".s5-kion-floating")?.getBoundingClientRect().toJSON()}));
      assert.equal(values.overflow,0,`S5 ${width}px horizontal overflow`);
      assert.ok(values.dock?.width>0 && values.dock?.height>0,`S5 ${width}px floating dock must be visible`);
      assert.ok(values.dock.x>=-1 && values.dock.right<=width+1 && values.dock.y>=-1 && values.dock.bottom<=values.height+1,
        `S5 ${width}px dock clipped: ${JSON.stringify(values.dock)}`);
      await agents[0].page.screenshot({path:path.join(directory,`s5-game-mobile-${width}.png`),animations:"disabled"});
    }
    log("S5 actual 320/360/390/430px mobile viewport + F5 layout");
  }
  if (sustained) {
    await verifyS5GameLifecyclePreflight({agent:agents[0],room,session,apiUrl:env.API_URL});
    await verifyS5SustainedPlay({ agents, room, session, apiUrl:env.API_URL, directory, localReview,
      releasePackageContract,verifyReleasePackage:releasePackage ? verifyReleasePackageAt : null,
      loopDocuments:s5Loops.map(({title,pageId})=>({title,pageId})),
      startCandidates:s5Candidates.map(({title,pageId})=>({title,pageId})),
      readRoom:()=>rpc(members[0],"get_group_items_product_room_v1",{p_room:room,p_binding:binding}),
      inspectDatabase:()=>inspectSustainedDatabase(room,session),
      finishAndRematch:()=>verifyS5FinishAndRematch(count,room,members,agents) });
  } else if (count === 3) {
    await verifyS5LiveRecovery({ agents, room, session, apiUrl:env.API_URL,
      directory, localReview,
      finishAndRematch:()=>verifyS5FinishAndRematch(count,room,members,agents) });
  } else {
    await verifyS5FinishAndRematch(count,room,members,agents);
  }
  for(const a of agents) assert.equal(a.errors.length,0,`S5 page error: ${a.errors.join("; ")}`);
  await Promise.all(agents.map(a=>a.context.close()));
  log(`S5 ${count}-player match browser phase completed`);
}
async function duelRound() {
  const members=users.slice(0,2);
  sql("insert into duel_v4.admission(user_id,expires_at) values "+
    members.map(u=>`(${quote(u.id)},clock_timestamp()+interval '1 hour')`).join(",")+";");
  const agents=[];
  for(let i=0;i<2;i++) agents.push(await actor(members[i],focused && i===0 ? 1280 : 390));
  const host=agents[0].page, guest=agents[1].page;
  const {roomId:room,code}=await createItemRoom(agents[0],"duel");
  await joinItemRoom(agents[1],"duel",room,code);
  log("duel v4 actual UI create and join with two distinct Auth users");
  // The normal client UI exercises both snapshot preparation and target/start commands.
  const search=host.getByRole("search",{name:"목표 문서 검색"});
  await search.getByRole("textbox").fill(goal.title);
  await search.getByRole("button",{name:"검색",exact:true}).click();
  await host.getByRole("list",{name:"목표 문서 검색 결과"})
    .getByRole("button",{name:goal.title,exact:true}).click();
  await waitFor(async()=>!(await host.getByRole("button",{name:"게임 시작"}).isEnabled())?false:true,
    "duel v4 target saved",55,350);
  if (focused) {
    const confirm = await recordStart(agents,"v4",directory);
    const requestedAt = Date.now();
    await host.getByRole("button",{name:"게임 시작"}).click();
    await confirm({requestedAt,
      serverStartedAt:async()=>Date.parse((await rpc(members[0],"get_duel_v4_state",{p_room:room})).startedAt),
    });
    const read = who=>rpc(who.user,"get_duel_v4_state",{p_room:room});
    await checkClockInRace({mode:"v4",receiver:agents[1],attacker:agents[0],route:url+"/multiplayer/duel-v4/"+room,directory,waitFor,
      async prepare(attacker, receiver) {
        const [offense, defense] = await waitFor(async()=>{
          const all = await Promise.all([read(attacker),read(receiver)]);
          const grants = all.map(state=>state.inventory[0]);
          return grants.every(Boolean) && grants;
        },"v4 natural supplies for attack and parry",110,300);
        sql(`update duel_v4.grants set item_id='ink',base_tier='normal',enhanced=false,weakened=false where id=${quote(offense.id)};
             update duel_v4.grants set item_id='parry',base_tier='normal',enhanced=false,weakened=false where id=${quote(defense.id)};`);
      },
      async attack(attacker) {
        const grant = (await read(attacker)).inventory.find(item=>item.itemId==="ink");
        const result = await rpc(attacker.user,"act_duel_v4",{p_room:room,p_request:randomUUID(),p_operation:"item",p_input:{grantId:grant.id}});
        assert.equal(result.code,"ATTACK_WARNING",JSON.stringify(result));
        const timing = JSON.parse(sql(`select json_build_object('dueAt',due_at,'windowMs',extract(epoch from (due_at-g.consumed_at))*1000)
          from duel_v4.attacks a join duel_v4.grants g on g.id=a.grant_id where g.id=${quote(grant.id)};`));
        assert.equal(timing.windowMs,2000);
        return timing;
      },
    });
    for(const a of agents) assert.equal(a.errors.length,0,a.errors.join("; "));
    return;
  }
  await host.getByRole("button",{name:"게임 시작"}).click();
  await waitFor(async()=>Boolean((await rpc(members[0],"get_duel_v4_state",{p_room:room})).startedAt),
    "duel v4 actual UI start",70,400);
  for(const a of agents) await a.page.locator(".duel-v4-document").waitFor({state:"visible",timeout:30000});
  log("duel v4 actual UI start, document and two-slot inventory dock");
  sql(`update duel_v4.grants set item_id='ink' where room_id=${quote(room)} and user_id=${quote(members[0].id)} and slot=1;
       update duel_v4.grants set item_id='parry' where room_id=${quote(room)} and user_id=${quote(members[1].id)} and slot=1;`);
  await host.reload({waitUntil:"domcontentloaded"});
  await guest.reload({waitUntil:"domcontentloaded"});
  await host.locator('[data-duel-v4-item="ink"]').waitFor({state:"visible",timeout:20000});
  await guest.locator('[data-duel-v4-item="parry"]').waitFor({state:"visible",timeout:20000});
  await host.locator('[data-duel-v4-item="ink"]').click();
  await host.getByRole("complementary",{name:"아이템 사용",exact:true})
    .getByRole("button",{name:"사용하기",exact:true}).click();
  // A parry inventory slot has the same accessible name as the timed attack response.
  // Only the 64px response control proves the incoming warning is actionable.
  const parry=guest.locator(".duel-v4-warning button.duel-v4-parry");
  try {
    await parry.waitFor({state:"visible",timeout:3500});
  } catch (error) {
    await guest.screenshot({path:path.join(directory,"duel-v4-missing-parry-warning.png"),animations:"disabled"});
    const actual=await rpc(members[1],"get_duel_v4_state",{p_room:room});
    throw Error("Timed parry response was not visible: "+JSON.stringify({
      warningCount:actual.warnings?.length,warningIds:actual.warnings?.map(w=>w.id),
      errors:await guest.locator(".duel-v4-messages").innerText(),
      inventory:actual.inventory?.map(i=>i.itemId),reason:error.message}));
  }
  const box=await parry.boundingBox();
  await guest.screenshot({path:path.join(directory,"duel-v4-parry-mobile-before-click.png"),animations:"disabled"});
  console.log("MEASURE duel v4 parry at 390px",JSON.stringify(box));
  assert.ok(box?.width>=63&&box?.height>=63,"actual 390px parry touch target >=64px: "+JSON.stringify(box));
  await parry.click();
  await guest.screenshot({path:path.join(directory,"duel-v4-parry-desktop.png"),animations:"disabled"});
  log("duel v4 real ink attack and mobile parry input");
  for(const width of [320,360,390,430]) {
    await host.setViewportSize({width,height:width===320?720:width===360?800:width===390?844:932});
    await host.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
    const overflow=await host.evaluate(()=>Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth));
    assert.equal(overflow,0,`duel v4 ${width}px horizontal overflow`);
    await host.screenshot({path:path.join(directory,`duel-v4-game-${width}.png`),animations:"disabled"});
  }
  log("duel v4 actual 320/360/390/430px responsive game");
  const original=await rpc(members[0],"get_duel_v4_state",{p_room:room});
  await host.reload({waitUntil:"domcontentloaded"});
  const restored=await rpc(members[0],"get_duel_v4_state",{p_room:room});
  assert.equal(restored.players.find(p=>p.id===members[0].id).moves,
    original.players.find(p=>p.id===members[0].id).moves,"F5 no phantom move");
  for(const a of agents) assert.equal(a.errors.length,0,"duel v4 page errors: "+a.errors.join("; "));
  log("duel v4 F5 authoritative progress retained");

  // Normal goal arrival must close the real result projection and show both players
  // their authoritative XP in a browser, followed by an actual UI rematch.
  const link=title=>host.locator('article.article-content a[data-wiki-title]').filter({hasText:title}).first();
  await link(middle.title).waitFor({state:"visible",timeout:30000});
  await link(middle.title).click();
  await waitFor(async()=>Number((await rpc(members[0],"get_duel_v4_state",{p_room:room}))
    .players.find(p=>p.id===members[0].id).moves)===1,"duel v4 first actual link move",80,300);
  await link(goal.title).waitFor({state:"visible",timeout:25000});
  await link(goal.title).click();
  await host.locator('section[aria-label="경기 결과"]').waitFor({state:"visible",timeout:25000});
  await guest.locator('section[aria-label="경기 결과"]').waitFor({state:"visible",timeout:25000});
  const winner=await rpc(members[0],"get_duel_v4_state",{p_room:room});
  const loser=await rpc(members[1],"get_duel_v4_state",{p_room:room});
  assert.equal(winner.winnerId,members[0].id);
  assert.equal(winner.finishReason,"normal_finish");
  assert.equal(winner.xp,50);
  assert.equal(loser.xp,25);
  assert.equal(winner.players.find(p=>p.id===members[0].id).moves,2);
  await host.getByTestId("result-xp").getByText("+50 XP",{exact:true}).waitFor({state:"visible"});
  await guest.getByTestId("result-xp").getByText("+25 XP",{exact:true}).waitFor({state:"visible"});
  const resultRoom=sql("select result_room_id from duel_v4.rooms where id="+quote(room));
  const history=()=>Number(sql("select count(*) from public.match_history where room_id="+quote(resultRoom)));
  const ledger=()=>Number(sql("select count(*) from public.xp_ledger where source_id in ("+
    "select id from public.match_history where room_id="+quote(resultRoom)+")"));
  assert.equal(history(),1,"duel v4 exactly one historical result");
  assert.equal(ledger(),2,"duel v4 winner and loser each got one XP entry");
  await host.reload({waitUntil:"domcontentloaded"});
  await host.locator('section[aria-label="경기 결과"]').waitFor({state:"visible",timeout:20000});
  const old={history:history(),xp:ledger()};
  await host.getByRole("button",{name:"같은 멤버로 다시 준비하기"}).click();
  await host.waitForURL(next=>/\/multiplayer\/duel-v4\/[a-f0-9-]{36}$/.test(next.pathname) && next.pathname!=="/multiplayer/duel-v4/"+room,{timeout:20000});
  const nextRoom=host.url().split("/").at(-1);
  assert.notEqual(nextRoom,room);
  await guest.getByRole("button",{name:"재경기 준비방 참가",exact:true}).click({timeout:25000});
  await guest.waitForURL(new RegExp("/multiplayer/duel-v4/"+nextRoom+"$"),{timeout:20000});
  assert.equal(Number(sql("select count(*) from duel_v4.members where room_id="+quote(nextRoom))),2);
  assert.equal(Number(sql("select count(*) from duel_v4.grants where room_id="+quote(nextRoom))),0);
  assert.deepEqual({history:history(),xp:ledger()},old,"duel v4 rematch no old XP/result duplication");
  // The ordinary migration-only gate supports both the old and reviewed
  // server. Always choose the next target explicitly instead of assuming the
  // former target was copied. The candidate gate also verifies the empty UI.
  const rematchState=await rpc(members[0],"get_duel_v4_state",{p_room:nextRoom});
  if(process.env.DUEL_REMATCH_TARGET_RESET_REVIEW === "1") {
    assert.equal(rematchState.target,null,"fresh rematch has no inherited target");
    assert.equal(await host.getByRole("button",{name:"게임 시작"}).isEnabled(),false,
      "host must choose a target before starting the rematch");
    await host.reload({waitUntil:"domcontentloaded"});
    await host.getByRole("search",{name:"목표 문서 검색"}).waitFor({state:"visible",timeout:20000});
    assert.equal(await host.getByRole("button",{name:"게임 시작"}).isEnabled(),false,
      "reload must not restore the previous target or enable start");
    const guestRematch=await rpc(members[1],"get_duel_v4_state",{p_room:nextRoom});
    assert.equal(guestRematch.target,null,"guest sees the same empty rematch target");
    await host.screenshot({path:path.join(directory,"duel-v4-rematch-target-empty.png"),animations:"disabled"});
  }
  if(rematchState.target) await host.getByRole("button",{name:"목표 변경",exact:true}).click();
  const rematchSearch=host.getByRole("search",{name:"목표 문서 검색"});
  await rematchSearch.getByRole("textbox").fill(middle.title);
  await rematchSearch.getByRole("button",{name:"검색",exact:true}).click();
  await host.getByRole("list",{name:"목표 문서 검색 결과"})
    .getByRole("button",{name:middle.title,exact:true}).click();
  await waitFor(async()=>(await rpc(members[0],"get_duel_v4_state",{p_room:nextRoom})).target?.title===middle.title,
    "rematch target saved independently of the old match",55,350);
  assert.equal((await rpc(members[0],"get_duel_v4_state",{p_room:room})).target?.title,goal.title,
    "choosing the next target must not rewrite the finished source target");
  await waitFor(()=>host.getByRole("button",{name:"게임 시작"}).isEnabled(),"rematch target enables start",55,350);
  await host.getByRole("button",{name:"게임 시작"}).click();
  await waitFor(async()=>Boolean((await rpc(members[0],"get_duel_v4_state",{p_room:nextRoom})).startedAt),
    "duel v4 rematch starts with new inventory",80,350);
  assert.equal(Number(sql("select count(*) from duel_v4.grants where room_id="+quote(nextRoom)+
    " and consumed_at is null")),2);
  await host.screenshot({path:path.join(directory,"duel-v4-finished-rematch.png"),animations:"disabled"});
  log("duel v4 real two-link finish, result DOM/XP, F5, UI rematch target reselection and new supply");
  for(const a of agents) assert.equal(a.errors.length,0,"duel v4 page errors: "+a.errors.join("; "));
  await Promise.all(agents.map(a=>a.context.close()));

}
try {
  if(releasePackage)releasePackageContract=await verifyReleasePackageAt("before-fixture");
  seedWiki(); seedS5();
  for(let i=0;i<(sustained ?? (focused?3:8));i++) await createUser(i+1);
  const vite=path.join(repoRoot,"node_modules","vite","bin","vite.js");
  const browserEnv={...process.env,VITE_SUPABASE_URL:env.API_URL,VITE_SUPABASE_ANON_KEY:env.ANON_KEY,
    VITE_DUEL_ITEMS_V4_ENTRY:"1",VITE_GROUP_ITEMS_S5_ENTRY:"1",VITE_ENABLE_MODE_SERVER_FOLLOWUP:"1",VITE_MAINTENANCE:""};
  if(sustained)await buildSustainedFrontend(vite,browserEnv);
  server=spawn(process.execPath,[vite,...(sustained?["preview","--outDir",sustainedBuildDirectory]:[]),
    "--host","127.0.0.1","--port",browserPort,"--strictPort","--mode","s4-product-candidate"],{
    cwd:repoRoot,env:browserEnv,stdio:sustained?["ignore","pipe","pipe"]:"ignore"});
  if(sustained){
    let serverOutput="",serverError=null,ready=false;
    const append=chunk=>{serverOutput=(serverOutput+stripVTControlCharacters(String(chunk))).slice(-4000);};
    server.stdout.on("data",append);server.stderr.on("data",append);server.on("error",error=>{serverError=error;});
    const expectedHtml=fs.readFileSync(path.join(sustainedBuildDirectory,"index.html"),"utf8"),deadline=Date.now()+30_000;
    while(Date.now()<deadline&&!ready){
      if(serverError||server.exitCode!==null||server.signalCode!==null)
        throw Error("SUSTAINED_PREVIEW_EXITED: "+summarizeS5SustainedFailure(serverError??Error(serverOutput)).detail);
      if(serverOutput.includes(url)){
        try{
          const response=await fetch(url+"/login");
          if(response.ok){
            const html=await response.text();
            assert.ok(html===expectedHtml,"The owned preview serves the exact built index");
            assert.ok(!html.includes("/@vite/client"));ready=true;
          }
        } catch(error){if(error.name==="AssertionError")throw error;}
      }
      if(!ready)await delay(100);
    }
    assert.ok(ready,"The owned loopback preview is ready with the exact built assets");
  } else await waitFor(async()=>{try{return(await fetch(url+"/login")).status<500}catch{return false}},"Vite QA host",100,300);
  browser=await chromium.launch({headless:true});
  const failures=[];
  async function caseRun(name,work){
    const starting=contexts.length;
    try { await work(); log(name+" PASS"); }
    catch(error) {
      failures.push(name+": "+error.message); console.error("FAIL "+name,error.stack);
      if(sustained){
        const startup=await Promise.all(contexts.slice(starting).map(async(context,index)=>{
          const diagnostic=browserDiagnostics.get(context),page=diagnostic?.page;
          const document=await page?.evaluate(()=>({readyState:document.readyState,path:location.pathname,
            rootChildren:document.getElementById("root")?.childElementCount??null,
            scripts:[...document.scripts].map(script=>{try{return new URL(script.src,location.href).pathname;}catch{return null;}}),
            preloadErrors:window.__s5BootPreloadErrors??[],
            text:document.body?.textContent?.trim().slice(0,250)??null})).catch(()=>null);
          if(document){
            document.text=document.text?summarizeS5SustainedFailure(Error(document.text)).detail:null;
            document.preloadErrors=document.preloadErrors.map(value=>summarizeS5SustainedFailure(Error(value)).detail);
          }
          return {player:index+1,pageErrors:diagnostic?.pageErrors??[],consoleErrors:diagnostic?.consoleErrors??[],
            resources:diagnostic?.resources??[],document};
        }));
        fs.writeFileSync(path.join(directory,"browser-failure-diagnostics.json"),JSON.stringify(startup,null,2)+"\n");
      }
      if(sustained&&!fs.existsSync(path.join(directory,`s5-${sustained}-sustained-play.json`))) {
        fs.writeFileSync(path.join(directory,"sustained-runner-failure.json"),JSON.stringify({
          outcome:"failed",stage:"group-setup-before-sustained-check",playerCount:sustained,
          databaseVariant:process.env.S5_VALIDATION_DB_VARIANT,...summarizeS5SustainedFailure(error),
        },null,2)+"\n");
        await Promise.all(contexts.slice(starting).map(async(context,index)=>{
          const page=context.pages().at(-1);
          await page?.screenshot({path:path.join(directory,`sustained-setup-failure-${index+1}.png`),
            animations:"disabled",timeout:12_000}).catch(()=>{});
        }));
      }
    }
    finally {
      await Promise.all(contexts.splice(starting).map(context=>context.close().catch(()=>{})));
    }
  }
  if (sustained) {
    await caseRun(`S5 ${sustained}-player sustained 15 minutes`,()=>groupRound(sustained));
  } else {
    if (!focused) await caseRun("S5 1400ms pre-server RTT reaction UI",verifyS5LatencyBrowser);
    if (!only || only==="v4") await caseRun("duel v4 two-player",duelRound);
    if (!only || only==="s5") {
      for(const count of focused?[3]:[3,4,8]) await caseRun("S5 "+count+"-player",()=>groupRound(count));
    }
  }
  if(releasePackage)await verifyReleasePackageAt("after-browser-cases");
  if(failures.length) throw Error("ISOLATED BROWSER GATE FAILURES: "+failures.join(" | "));
  console.log("PASS LOCAL S5/DUEL-V4 MULTIACCOUNT BROWSER GATE");
} catch(error) {
  if(sustained&&!fs.existsSync(path.join(directory,`s5-${sustained}-sustained-play.json`))&&
    !fs.existsSync(path.join(directory,"sustained-runner-failure.json"))) {
    fs.writeFileSync(path.join(directory,"sustained-runner-failure.json"),JSON.stringify({
      outcome:"failed",stage:"disposable-runtime-or-fixture-setup",playerCount:sustained,
      databaseVariant:process.env.S5_VALIDATION_DB_VARIANT,...summarizeS5SustainedFailure(error),
    },null,2)+"\n");
  }
  throw error;
} finally {
  try {
    if(sustained)fs.writeFileSync(path.join(directory,"font-stylesheet-fixtures.json"),JSON.stringify({
      mode:"exact-source-imports-local-empty-css",externalNetworkAllowed:false,
      limitation:"System fallback fonts; hosted font loading and final font metrics are not validated.",
      players:fontStylesheetFixtures,
    },null,2)+"\n");
  } finally {
    await Promise.all(lifecycleHosts.map(host=>host.close()));
    await browser?.close().catch(()=>{});
    if(sustained)await Promise.all([stopLocalProcess(server),stopLocalProcess(frontendBuildChild)]);
    else server?.kill("SIGTERM");
    if(sustainedBuildDirectory)fs.rmSync(sustainedBuildDirectory,{recursive:true,force:true,maxRetries:3,retryDelay:100});
    // Never manipulate hosted users/data; workflow disposes the local DB volume.
  }
}
