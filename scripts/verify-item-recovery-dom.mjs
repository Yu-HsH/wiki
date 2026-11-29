// Interaction/state verification only: JSDOM does not verify visual geometry.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
const {JSDOM, VirtualConsole} = await import(process.env.WIKI_REVIEW_DOM_MODULE || "jsdom");
const root=process.cwd();
const output=path.resolve(root,".temp/review-20261129");
await fs.mkdir(output,{recursive:true});
const bundle=await build({entryPoints:["tests/browser-fixtures/item-recovery.jsx"],bundle:true,write:false,
  format:"iife",platform:"browser",target:"es2022",logLevel:"silent",
  define:{"import.meta.env":"{}","process.env.NODE_ENV":'"test"'},
  loader:{".css":"empty",".svg":"dataurl",".png":"dataurl",".webp":"dataurl",".woff2":"dataurl"}});
const errors=[];
const logs=new VirtualConsole();
logs.on("jsdomError",error => { if(!/Not implemented: (HTMLMediaElement|window.scroll)/.test(error.message)) errors.push(error.message); });
logs.on("error",(...args) => errors.push(args.map(String).join(" ")));
const dom=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',{
  url:"http://localhost/isolated-recovery",runScripts:"dangerously",pretendToBeVisual:true,virtualConsole:logs,
  beforeParse(window) {
    window.scrollTo=()=>{};
    window.HTMLElement.prototype.scrollIntoView=()=>{};
    window.matchMedia=() => ({matches:false,addEventListener(){},removeEventListener(){}});
    window.ResizeObserver=class {observe(){} disconnect(){}};
    window.fetch=async () => {throw new Error("External network is disabled in this fixture");};
  },
});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,label,timeout=12000) {
  const started=performance.now();
  while(!check()) {
    if(performance.now()-started>timeout) throw new Error(`Timed out: ${label}; ${errors.join(" | ")}`);
    await wait(25);
  }
}
const document=dom.window.document;
try {
  dom.window.eval(bundle.outputFiles[0].text);
  const review=dom.window.__recoveryReview;
  await until(()=>document.body.textContent.includes("회복 검증 문서"),"initial document");
  await until(()=>review.stats().ready.at(-1)===true,"initial actions enabled");
  const before=review.stats().calls.length;
  review.mode("offline"); review.storm();
  await until(()=>review.stats().ready.at(-1)===false,"outage pauses actions");
  assert.ok(document.body.textContent.includes("연결이 끊겨도 이 본문은 유지됩니다."));
  document.querySelector("a[data-wiki-title]").dispatchEvent(new dom.window.MouseEvent("click",{bubbles:true,cancelable:true}));
  assert.equal(review.stats().actions,0,"outage cannot submit movement");
  await wait(300);
  assert.ok(review.stats().calls.length-before<=2,"timer storm cannot immediately retry after a timeout");
  await until(()=>review.stats().calls.length-before>=3,"multiple failed reads");
  review.mode("healthy"); review.storm();
  await until(()=>review.stats().ready.at(-1)===true,"automatic recovery");
  assert.ok(document.body.textContent.includes("회복 검증 문서"));
  assert.equal(review.stats().maxActive,1,"at most one item state RPC per client");
  document.querySelector("a[data-wiki-title]").dispatchEvent(new dom.window.MouseEvent("click",{bubbles:true,cancelable:true}));
  await until(()=>review.stats().actions===1,"movement resumes after recovery");
  await until(()=>document.body.textContent.includes("이동 검증 문서"),"new authoritative document");
  review.delay(3000); review.signal();
  await until(()=>review.stats().active===1,"read in progress before exit");
  review.unmount();
  await until(()=>review.stats().active===0,"exit aborts read",1000);
  assert.ok(review.stats().aborted>0);
  assert.deepEqual(errors,[]);
  const result={passed:true,scope:"JSDOM component interactions; no visual geometry or live database",...review.stats()};
  await fs.writeFile(path.join(output,"recovery-dom.json"),JSON.stringify(result,null,2));
  console.log(JSON.stringify({passed:true,maxActive:result.maxActive,stateReads:result.calls.length,actions:result.actions,aborted:result.aborted}));
} finally {dom.window.close();}
