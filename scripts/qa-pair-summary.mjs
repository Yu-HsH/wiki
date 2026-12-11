// Offline summarizer. Retain only timestamps (relative), timings, counts and fixed enums.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const mode=process.argv[2];
assert.ok(['items','normal'].includes(mode));
const file=mode==='items'?'test-results/s5-load-browser/report.json':'test-results/qa-pair/normal.json';
const r=JSON.parse(fs.readFileSync(file,'utf8'));
assert.equal(r.sourceCommit,process.env.GITHUB_SHA);
const epoch=r.workloadEpochMs,room=r.rooms?.[0]??r;
const stats=rows=>{
  const nums=rows.filter(Number.isFinite).sort((a,b)=>a-b),n=nums.length;
  if(!n)return {n:0,median:null,p95:null,max:null};
  return {n,median:(nums[(n-1)>>1]+nums[n>>1])/2,p95:nums[Math.ceil(n*.95)-1],max:nums[n-1]};
};
const actions=(room.actions??[]).filter(x=>x.operation==='normal_link').map(x=>({
  actor:x.actor,t:x.atMs-epoch,ms:x.uiElapsedMs??x.elapsedMs??null,ok:x.success===true
}));
const obs=r.observers??[];
const rpc=obs.flatMap(o=>o.http.filter(x=>x.phase==='mixed'&&x.operation==='normal_link').map(x=>({
 actor:o.actorIndex,t:x.startedAtEpochMs-epoch,ms:x.elapsedMs??null,ok:x.status===200&&!x.failed&&!x.failure&&x.response?.ok!==false
})));
const sockets=obs.flatMap(o=>o.webSockets.filter(x=>['socket_open','socket_close','socket_error'].includes(x.event)).map(x=>({
  actor:o.actorIndex,t:x.atEpochMs-epoch,event:x.event,reopen:x.event==='socket_open'&&x.connectionIndex>1
})));
function bucket(from,to){
 const during=x=>x.t>=from&&x.t<to;
 const a=actions.filter(during),h=rpc.filter(during),s=sockets.filter(during);
 return {from,to,perPlayer:[0,1,2,3].map(i=>a.filter(x=>x.ok&&x.actor===i).length),
  UI:stats(a.filter(x=>x.ok).map(x=>x.ms)),HTTP:stats(h.filter(x=>x.ok).map(x=>x.ms)),
  rejected:a.filter(x=>!x.ok).length,httpErrors:h.filter(x=>!x.ok).length,
  reopen:s.filter(x=>x.reopen).length,close:s.filter(x=>x.event==='socket_close').length,
  socketErrors:s.filter(x=>x.event==='socket_error').length};
}
const windows=[0,60000,120000,180000,240000].map(t=>bucket(t,t+60000));
const all=bucket(0,300000);
const report={mode,maintenance:r.pairMaintenance??null,sha:r.sourceCommit,db:mode==='items'?r.workload?.dbLevel:r.dbLevel,status:r.status,
 durationMs:room.gameplay?.observedMs??r.observedWorkloadMs,errors:r.errors?.length??0,collectorErrors:r.collectorErrors?.length??0,
 startupOffsetMs:room.offsetFromStartMs??(r.sessionStartedAt?epoch-Date.parse(r.sessionStartedAt):null),
 gaps:(r.requiredCoverageMissing??[]).filter(x=>/^[a-zA-Z0-9_-]+$/.test(x)),
 observedPlayers:obs.length,serverMoveCounts:r.serverMoveCounts??null,all,windows,actions,rpc,sockets};
report.pass=report.db===78 && report.status==='completed' && report.durationMs>=300000 &&
 !report.errors&&!report.collectorErrors&&!report.gaps.length&&report.observedPlayers===4 &&
 obs.every(o=>o.webSockets.some(x=>x.event==='socket_open')) &&
 all.perPlayer.join(',')==='38,38,37,37'&&all.UI.n===150&&all.HTTP.n===150&&
 !all.rejected&&!all.httpErrors&&!all.reopen&&!all.close&&!all.socketErrors&&
 windows.every(w=>w.perPlayer.every(n=>n>0));
fs.mkdirSync('test-results/paired-summary',{recursive:true});
fs.writeFileSync('test-results/paired-summary/'+mode+'.json',JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,actions:undefined,rpc:undefined,sockets:undefined}));
if(process.env.GITHUB_STEP_SUMMARY){
 const table=windows.map(w=>[w.from/1000+'–'+w.to/1000,w.UI.n,w.UI.median,w.UI.p95,w.UI.max,w.HTTP.n,w.HTTP.median?.toFixed(1),w.HTTP.p95?.toFixed(1),w.reopen,w.close].join(' | '));
 fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,['### '+mode+' / '+(report.pass?'PASS':'REVIEW'),
 'Four synthetic users. Elapsed from playable workload start. Passive item grants only. No active item or emoji clicks.',
 '','s | UI n | UI median ms | UI p95 | UI max | RPC n | RPC median ms | RPC p95 | socket reopen | close',
 '---|---|---|---|---|---|---|---|---|---',...table,''].join('\n'));
}
if(!report.pass)process.exitCode=1;
