import test from 'node:test';
import assert from 'node:assert/strict';
import {runControlledParryWave,controlledPlan} from '../scripts/s5-load-controlled-mix.mjs';

function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(mode){
  const attacks=['A','B'];
  const gates=Object.fromEntries(attacks.map(key=>[key,deferred()]));
  const defenses=Object.fromEntries(attacks.map(key=>[key,deferred()]));
  const events=[];
  const run=runControlledParryWave({mode,attacks,
    attack:async key=>{events.push('attack:'+key);await gates[key].promise;events.push('accepted:'+key);return key;},
    defend:async key=>{events.push('defend:'+key);await defenses[key].promise;events.push('defended:'+key);},
    onAllAttacks:()=>events.push('all-attacks')});
  return {gates,defenses,events,run};
}
test('global arm preserves the shared barrier',async()=>{
  const {gates,defenses,events,run}=fixture('global');
  assert.deepEqual(events,['attack:A','attack:B']);
  gates.A.resolve();await flush();
  assert.deepEqual(events,['attack:A','attack:B','accepted:A']);
  gates.B.resolve();await flush();
  assert.deepEqual(events.slice(3),['accepted:B','all-attacks','defend:A','defend:B']);
  defenses.A.resolve();defenses.B.resolve();await run;
});
test('pair arm lets target A react before the unrelated B attack completes',async()=>{
  const {gates,defenses,events,run}=fixture('pair');
  assert.deepEqual(events,['attack:A','attack:B']);
  gates.A.resolve();await flush();
  assert.deepEqual(events.slice(2),['accepted:A','defend:A']);
  defenses.A.resolve();await flush();assert.ok(events.includes('defended:A'));
  assert.ok(!events.includes('all-attacks'));assert.ok(!events.includes('defend:B'));
  gates.B.resolve();await flush();
  assert.ok(events.includes('all-attacks'));assert.ok(events.includes('defend:B'));
  defenses.B.resolve();await run;
});
test('failed attack never triggers its defense; other in-flight pair drains before failure',async()=>{
  const {gates,defenses,events,run}=fixture('pair');
  let completed=false;
  const rejection=assert.rejects(run,/attack failed/).then(()=>{completed=true;});
  gates.A.reject(new Error('attack failed'));gates.B.resolve();await flush();
  assert.ok(!events.includes('defend:A'));assert.ok(events.includes('defend:B'));
  assert.equal(completed,false);defenses.B.resolve();await rejection;
  assert.ok(events.includes('defended:B'));assert.ok(!events.includes('all-attacks'));
});
test('pair failure rejects without retry or early termination of other pair',async()=>{
  const {gates,defenses,events,run}=fixture('pair');
  let completed=false;
  const rejection=assert.rejects(run,/parry closed/).then(()=>{completed=true;});
  gates.A.resolve();gates.B.resolve();await flush();
  defenses.A.reject(new Error('parry closed'));await flush();
  assert.equal(completed,false);defenses.B.resolve();await rejection;
  assert.equal(events.filter(x=>x==='defend:A').length,1);
  assert.equal(events.filter(x=>x==='defend:B').length,1);
});
test('diagnostic uses the registered fixed 60s assignment / movement plan',()=>{
  const p=controlledPlan(60);
  assert.equal(p.rounds,3);assert.equal(p.assignments.length,48);
  assert.equal(p.movesPerActor,7);assert.deepEqual(p.supplyOffsetMs,[0,20000,45000]);
  assert.equal(p.assignments.filter(x=>x.operation==='parry').length,16);
});
