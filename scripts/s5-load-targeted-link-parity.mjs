// F oracle and public movement gates. Synthetic setup never commits; ordinary
// constraints/triggers remain enabled. Fixed-clock instrumentation is confined
// to rolled-back SQL parity transactions, never HTTP or performance runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {captureRouletteSnapshot,compareRouletteSnapshots} from './s5-load-roulette-compare.mjs';
import {scenarioSetup} from './s5-load-roulette-cases.mjs';

const q=x=>"'"+String(x).replaceAll("'","''")+"'";
const j=x=>q(JSON.stringify(x))+'::jsonb';
const literal=(x,type)=>x===null?'NULL::'+type:q(x)+'::'+type;
const hash=x=>createHash('sha256').update(x).digest('hex');
const helper='ink_product.s5_ci_has_course_exit_v1';
const helperRef=helper+'(uuid,text,text,text)';
const clockRef='ink_product.authority_now_v1(uuid)';
const callers=[
  'ink_product.lock_verified_link(uuid,uuid,uuid,jsonb,jsonb)',
  'ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)',
  'ink_product_engine.ink_s3_move_v1(uuid,text,text,uuid,bigint,timestamptz,uuid)',
];
const countSql="SELECT coalesce(sum(calls),0)::text FROM pg_stat_xact_user_functions WHERE schemaname='ink_product' AND funcname='s5_ci_has_course_exit_v1';";
const unchanged=(a,b,label)=>{
  assert.deepEqual(b.fingerprints,a.fingerprints,label+' rows');
  assert.deepEqual(b.sequences,a.sequences,label+' sequences');
  assert.deepEqual(b.catalog,a.catalog,label+' relation catalog');
  assert.deepEqual(b.tables,{},label+' changed-row export');
};
const auth=(f,actor)=>`SET LOCAL ROLE authenticated;
  SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:f.users[actor].id,role:'authenticated'}))};
  SET LOCAL request.jwt.claim.sub=${q(f.users[actor].id)};`;

async function catalog(c){
  return JSON.parse(await c.exec(`SELECT jsonb_agg(jsonb_build_object('signature',p.oid::regprocedure::text,
    'definition',pg_get_functiondef(p.oid),'metadata',to_jsonb(p)-'prosrc',
    'sourceSha256',encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')) ORDER BY p.oid::regprocedure::text)
    FROM pg_proc p WHERE p.oid IN(${callers.map(x=>q(x)+'::regprocedure').join(',')});`));
}

async function sourceFacts(c,f){
  return JSON.parse(await c.exec(`SELECT jsonb_build_object('page',m.current_page_id,'revision',m.current_revision_id,
    'snapshot',s.id,'publicSnapshot',ink_product.s5_wiki_public_id_v1(s.id),
    'exits',(SELECT coalesce(jsonb_agg(x.page_id ORDER BY x.page_id),'[]')
      FROM ink_product.course_exits(m.session_id,m.current_page_id,m.current_revision_id)x(page_id)),
    'unpinnedUncached',(SELECT l.target_page_id FROM public.wiki_snapshot_links l
      WHERE l.snapshot_id=ink_product.s5_wiki_public_id_v1(s.id) AND l.target_page_id<>m.current_page_id
        AND NOT EXISTS(SELECT FROM ink_product.free_wiki_pages_v1 p WHERE p.room_id=${q(f.room)}::uuid AND p.page_id=l.target_page_id)
        AND NOT EXISTS(SELECT FROM public.wiki_page_snapshots p WHERE p.page_id=l.target_page_id)
      ORDER BY l.target_page_id LIMIT 1))
    FROM ink_product_engine.ink_members_v1 m
    JOIN ink_product.wiki_snapshots s ON s.id=(ink_product.course_document(m.session_id,m.current_page_id)).id
    WHERE m.session_id=${q(f.session)}::uuid AND m.user_id=${q(f.users[0].id)}::uuid;`));
}

async function oracle(c,cases){
  const rows=[];
  await c.exec("SET LOCAL track_functions='all';");
  for(const test of cases){
    const args=test.args.map((x,i)=>literal(x,i===0?'uuid':'text'));
    const before=Number(await c.exec(countSql));
    const result=JSON.parse(await c.exec(`SET LOCAL ROLE ink_product_owner;
      SELECT jsonb_build_object('original',(${args[3]} IN (SELECT ink_product.course_exits(${args.slice(0,3).join(',')}))),
        'candidate',${helper}(${args.join(',')}),'readOnly',current_setting('transaction_read_only'));
      RESET ROLE;`));
    const after=Number(await c.exec(countSql));
    assert.equal(after-before,1,'One actual F predicate call '+test.name);
    assert.ok([true,false,null].includes(result.original));
    assert.equal(result.candidate,result.original,'Original course_exits oracle '+test.name);
    if(Object.hasOwn(test,'expect'))assert.equal(result.original,test.expect,'Nonvacuous fixture '+test.name);
    rows.push({...test,...result,calls:{before,after,delta:after-before}});
  }
  return rows;
}

function syntheticSpec(f,facts){
  const freshPage=()=>String(98000000000000000n+BigInt('0x'+randomUUID().replaceAll('-','').slice(0,12)));
  const documents=Object.fromEntries(['source','empty','good','alias','title','foreign','unpublished','mismatch'].map(name=>[name,{
    id:randomUUID(),page:freshPage(),revision:'1',title:'F6 oracle '+name,publicId:randomUUID(),
  }]));
  documents.unpublished.publicId=facts.publicSnapshot; // A misleading pointer must not substitute for page/revision/title mapping.
  const rooms=Object.fromEntries(['fixed','free','foreign'].map(name=>{
    const id=randomUUID(),session=randomUUID();return [name,{id,session,
      binding:{...f.binding,policyDigest:hash('f6-predicate/'+id)},free:name==='free'}];
  }));
  return {documents,rooms,missing:freshPage(),aliasKey:freshPage(),mismatchKey:freshPage()};
}

function syntheticSetup(f,facts,s){
  const docs=Object.values(s.documents),d=s.documents,r=s.rooms,html='<p>F6 membership-only fixture</p>';
  return `
    INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id) VALUES
      ${docs.map(x=>'('+[x.id,x.page,x.revision,x.title,x.publicId].map(q).join(',')+')').join(',')};
    INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest) VALUES
      ${docs.map(x=>'('+[x.id,html,hash(html)].map(q).join(',')+')').join(',')};
    ${Object.values(r).map(x=>`INSERT INTO ink_product.policies
      SELECT (jsonb_populate_record(NULL::ink_product.policies,to_jsonb(p)||jsonb_build_object('binding',${j(x.binding)}))).*
      FROM ink_product.policies p JOIN ink_product.rooms base USING(binding) WHERE base.id=${q(f.room)}::uuid;
      INSERT INTO ink_product.rooms
      SELECT (jsonb_populate_record(NULL::ink_product.rooms,to_jsonb(base)||jsonb_build_object(
        'id',${q(x.id)}::uuid,'session_id',${q(x.session)}::uuid,'binding',${j(x.binding)},
        'code',${q(('F6'+x.id.replaceAll('-','').slice(0,10)).toUpperCase())},'phase','playing',
        'previous_room_id',NULL,'free_wiki',${x.free}))).*
      FROM ink_product.rooms base WHERE base.id=${q(f.room)}::uuid;`).join('\n')}
    INSERT INTO ink_product.free_wiki_pages_v1(room_id,page_id,snapshot_id) VALUES
      (${q(r.free.id)},${q(facts.page)},${q(facts.snapshot)}),
      (${q(r.free.id)},${q(d.unpublished.page)},${q(d.unpublished.id)}),
      (${q(r.free.id)},${q(s.mismatchKey)},${q(facts.snapshot)});
    INSERT INTO ink_product.wiki_course_pages(binding,page_id,snapshot_id) VALUES
      ${['source','empty','good','title'].map(name=>'('+j(r.fixed.binding)+','+q(d[name].page)+','+q(d[name].id)+')').join(',')},
      (${j(r.fixed.binding)},${q(s.aliasKey)},${q(d.alias.id)}),
      -- Each binding/snapshot pair is unique. This separate source still has a
      -- real exit; only its course-map page differs from the snapshot page.
      (${j(r.fixed.binding)},${q(s.mismatchKey)},${q(d.mismatch.id)}),
      (${j(r.foreign.binding)},${q(d.foreign.page)},${q(d.foreign.id)});
    INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES
      ${['good','alias','foreign'].map(name=>'('+q(d.source.id)+','+q(d[name].page)+','+q(d[name].title)+",'{}')").join(',')},
      (${q(d.source.id)},${q(d.title.page)},'Deliberately different canonical title','{}'),
      (${q(d.source.id)},${q(d.source.page)},${q(d.source.title)},'{}'),
      (${q(d.source.id)},${q(s.missing)},'No destination snapshot','{}'),
      (${q(d.mismatch.id)},${q(d.good.page)},${q(d.good.title)},'{}'),
      (${q(d.unpublished.id)},${q(d.good.page)},${q(d.good.title)},'{}');
    SET CONSTRAINTS ALL IMMEDIATE;`;
}

function syntheticCases(facts,s){
  const d=s.documents,r=s.rooms;
  const fixed=(name,target,expect,source=d.source.page,revision='1')=>({name,args:[r.fixed.session,source,revision,target],expect});
  const free=(name,target,expect,source=facts.page,revision=facts.revision)=>({name,args:[r.free.session,source,revision,target],expect});
  return [
    fixed('fixed-valid-link',d.good.page,true),fixed('fixed-destination-map-key-differs',d.alias.page,true),
    fixed('fixed-canonical-title-mismatch',d.title.page,false),fixed('fixed-foreign-binding-destination',d.foreign.page,false),
    fixed('fixed-missing-destination',s.missing,false),fixed('fixed-self-excluded',d.source.page,false),
    fixed('fixed-null-target-nonempty',null,null),fixed('fixed-null-target-empty',null,false,d.empty.page),
    fixed('fixed-empty-source',d.good.page,false,d.empty.page),fixed('fixed-source-map-mismatch',d.good.page,false,s.mismatchKey),
    fixed('fixed-future-revision',d.good.page,false,d.source.page,'2'),
    {name:'fixed-source-in-wrong-session',args:[r.foreign.session,d.source.page,'1',d.good.page],expect:false},
    free('free-valid-existing-source',facts.exits[0],true),free('free-unpinned-uncached-target',facts.unpinnedUncached,true),
    free('free-unpublished-source-pointer-not-authority',d.good.page,false,d.unpublished.page,'1'),
    free('free-source-map-mismatch',facts.exits[0],false,s.mismatchKey),
    free('free-future-revision',facts.exits[0],false,facts.page,String(BigInt(facts.revision)+1n)),
    free('free-null-target-nonempty',null,null),free('free-null-target-unpublished',null,false,d.unpublished.page,'1'),
  ];
}

async function fixedClock(c,at){
  const clock=JSON.parse(await c.exec(`SELECT jsonb_build_object('definition',pg_get_functiondef(p.oid),'source',p.prosrc,
    'owner',pg_get_userbyid(p.proowner),'language',l.lanname,'definer',p.prosecdef)
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=${q(clockRef)}::regprocedure;`));
  assert.equal(clock.source.replace(/\s/g,''),'SELECTclock_timestamp()');
  assert.equal(clock.owner,'ink_product_owner');assert.equal(clock.language,'sql');assert.equal(clock.definer,false);
  assert.equal(clock.definition.split('SELECT clock_timestamp()').length,2);
  const definition=clock.definition.replace('SELECT clock_timestamp()',"SELECT current_setting('app.s5_dispatch_fixed_at')::timestamptz");
  await c.exec(`DO $f6_clock$ BEGIN PERFORM set_config('app.s5_dispatch_fixed_at',${q(at)},true);END $f6_clock$;${definition};`);
  return {original:clock.definition,originalSha256:hash(clock.definition),instrumentedSha256:hash(definition)};
}

async function publicCall(c,f,actor,operation,request,payload){
  return JSON.parse(await c.exec(`${auth(f,actor)}
    DO $f6_call$ DECLARE result jsonb;err jsonb;started timestamptz;ended timestamptz;
    BEGIN started:=clock_timestamp();
      BEGIN result:=public.act_group_items_product_v1(${q(f.room)}::uuid,${q(f.session)}::uuid,${j(f.binding)},
        ${q(request)}::uuid,${q(operation)},${j(payload)});
      EXCEPTION WHEN OTHERS THEN err:=jsonb_build_object('state',SQLSTATE,'message',SQLERRM);END;
      ended:=clock_timestamp();PERFORM set_config('app.s5_f6_call',jsonb_build_object('result',result,'error',err,
        'start',started,'end',ended,'elapsedMs',extract(epoch FROM ended-started)*1000)::text,true);
    END $f6_call$;RESET ROLE;SELECT current_setting('app.s5_f6_call');`));
}

async function publicFrame(c,f,actor=0){
  return JSON.parse(await c.exec(`SELECT jsonb_build_object('participant',e.participant_id,
    'page',e.current_page_id,'revision',e.current_revision_id,'snapshot',m.snapshot_id,
    'progress',e.progress_version::text,'inventory',e.inventory_version::text)
    FROM ink_product.members m JOIN ink_product_engine.ink_members_v1 e
      ON e.session_id=${q(f.session)}::uuid AND e.participant_id=m.participant_id
    WHERE m.room_id=${q(f.room)}::uuid AND m.actor_id=${q(f.users[actor].id)}::uuid;`));
}

async function publicMovement(context,data,write,entry){
  const {f,snapshot,Connection,switcher,jsonAsync,save,arms}=context;
  const tests=[{name:'valid',code:'MOVED'},{name:'non-exit',code:'LINK_NOT_VERIFIED'},
    {name:'censor-blocked',kind:'active-censor',code:'CENSORED_LINK'},
    {name:'censor-other-exit',kind:'active-censor',code:'MOVED'},{name:'normal-trap-hit',code:'TRAP_STOPPED'}];
  for(const [index,test]of tests.entries()){
    const at=await jsonAsync('SELECT to_jsonb(clock_timestamp());'),ids={move:randomUUID(),options:randomUUID(),install:randomUUID(),invalidSnapshot:randomUUID()};
    const row={index,...test,at,ids,arms:[]};data.publicMovement.push(row);
    let before,baseline,baselineWindow;
    const c=new Connection('targeted-link-public-'+index);
    try{
      for(const arm of arms){
        await switcher.select(arm);await snapshot.restore();await c.exec('BEGIN;');
        await c.exec(scenarioSetup({f,at,kind:test.kind??'baseline'}));
        if(test.name==='normal-trap-hit'){
          const changed=await c.exec(`UPDATE ink_product_engine.ink_grants_v1 g SET item_id='trap',base_tier='normal'
            WHERE g.session_id=${q(f.session)}::uuid AND g.grant_id=${q(f.held[1].id)}::uuid AND consumed_at IS NULL
              AND owner_participant_id=(SELECT participant_id FROM ink_product_engine.ink_members_v1
                WHERE session_id=g.session_id AND user_id=${q(f.users[1].id)}::uuid) RETURNING grant_id;`);
          assert.equal(changed,f.held[1].id);
        }
        const clock=await fixedClock(c,at),frame=await publicFrame(c,f);
        const prepared=await captureRouletteSnapshot({connection:c,baseline:before});
        if(!before){before=prepared;write('public-'+index+'-before.json',before);}else unchanged(before,prepared,'Same public movement setup');
        let target=f.cached.find(x=>x.page!==frame.page),steps=[];
        if(test.kind){
          const blocked=JSON.parse(await c.exec(`SELECT payload->'phase1' FROM ink_product_engine.ink_s4_effects_v1
            WHERE session_id=${q(f.session)}::uuid AND participant_id=${q(frame.participant)}::uuid AND kind='censor';`));
          target=f.cached.find(x=>x.page!==frame.page&&(test.name==='censor-blocked'?blocked.includes(x.page):!blocked.includes(x.page)));
        }
        if(test.name==='non-exit')target={page:'999999999999999999',publicId:ids.invalidSnapshot};
        if(test.name==='normal-trap-hit'){
          const attacker=await publicFrame(c,f,1),payload={grantId:f.held[1].id,expectedInventoryVersion:attacker.inventory,targetParticipantId:frame.participant};
          await c.exec(`DO $f6_at$ BEGIN PERFORM set_config('app.s5_dispatch_fixed_at',(${q(at)}::timestamptz-interval '2 milliseconds')::text,true);END $f6_at$;`);
          const options=await publicCall(c,f,1,'trap_options',ids.options,payload);assert.equal(options.error,null);assert.equal(options.result?.body?.code,'TRAP_OPTIONS');
          const option=options.result.body.options.find(x=>f.cached.some(p=>p.page===x.pageId));assert.ok(option,'Real option in the prepared cache');
          target=f.cached.find(x=>x.page===option.pageId);steps.push(options);
          await c.exec(`DO $f6_at$ BEGIN PERFORM set_config('app.s5_dispatch_fixed_at',(${q(at)}::timestamptz-interval '1 millisecond')::text,true);END $f6_at$;`);
          const installFrame=await publicFrame(c,f,1);
          const installed=await publicCall(c,f,1,'trap_install',ids.install,{...payload,
            expectedInventoryVersion:installFrame.inventory,selectionToken:option.selectionToken});
          assert.equal(installed.error,null);assert.equal(installed.result?.body?.code,'TRAP_INSTALLED');steps.push(installed);
          await c.exec(`DO $f6_at$ BEGIN PERFORM set_config('app.s5_dispatch_fixed_at',${q(at)},true);END $f6_at$;`);
        }
        assert.ok(target);
        const payload={expectedProgressVersion:frame.progress,expectedPageId:frame.page,expectedRevisionId:frame.revision,
          expectedSnapshotId:frame.snapshot,targetPageId:target.page,targetSnapshotId:target.publicId};
        const moved=await publicCall(c,f,0,'normal_link',ids.move,payload);steps.push(moved);
        assert.equal(moved.error,null,test.name+' '+arm);assert.equal(moved.result?.body?.code,test.code);
        const current=await publicFrame(c,f);
        if(test.code==='MOVED')assert.equal(BigInt(current.progress),BigInt(frame.progress)+1n);
        else assert.deepEqual({page:current.page,snapshot:current.snapshot,progress:current.progress},
          {page:frame.page,snapshot:frame.snapshot,progress:frame.progress},'Rejected move does not navigate');
        if(test.name==='normal-trap-hit')assert.equal(await c.exec(`SELECT count(*)::text FROM ink_product_engine.ink_s4_traps_v1
          WHERE session_id=${q(f.session)}::uuid AND source_grant_id=${q(f.held[1].id)}::uuid AND close_reason='triggered';`),'1');
        const accepted=await captureRouletteSnapshot({connection:c});
        const replay=await publicCall(c,f,0,'normal_link',ids.move,payload);
        assert.equal(replay.error,null);assert.deepEqual(replay.result,moved.result,'Same public request returns its stored receipt');
        const receipt=JSON.parse(await c.exec(`${auth(f,0)}SELECT public.get_group_items_product_receipt_v1(
          ${q(f.room)}::uuid,${q(f.session)}::uuid,${j(f.binding)},${q(ids.move)}::uuid);RESET ROLE;`));
        assert.deepEqual(receipt,moved.result,'Authenticated receipt lookup returns the same result');
        const replayAfter=await captureRouletteSnapshot({connection:c,baseline:accepted});unchanged(accepted,replayAfter,'Public replay and receipt lookup');
        const outcome={steps:steps.map(x=>({result:x.result,error:x.error})),replay:replay.result,receipt},
          window={start:steps[0].start,end:replay.end};
        const after=await captureRouletteSnapshot({connection:c,baseline:before,response:outcome});let comparison;
        if(arm===arms[0]){baseline=after;baselineWindow=window;}
        else{comparison=compareRouletteSnapshots({before,baseline,candidate:after,fixedUuids:Object.values(ids),
          auditWindows:{baseline:baselineWindow,candidate:window}});assert.equal(comparison.equal,true,JSON.stringify(comparison));}
        await c.exec('SET CONSTRAINTS ALL IMMEDIATE;ROLLBACK;');
        assert.equal(JSON.parse(await c.exec(`SELECT to_jsonb(pg_get_functiondef(${q(clockRef)}::regprocedure));`)),clock.original);
        const rolledBack=await captureRouletteSnapshot({connection:c,baseline:entry});unchanged(entry,rolledBack,'Public movement rollback');
        row.arms.push({arm,outcome,window,comparison,clock,fixtureRolledBack:true,replayUnchanged:true});
        write('public-'+index+'-'+arm+'.json',{outcome,snapshot:after,comparison,clock,window,
          replayBefore:accepted.fingerprints,replayAfter:replayAfter.fingerprints});save();
      }
      row.passed=true;save();
    }finally{try{if(!c.closed)await c.exec('ROLLBACK;');}finally{await c.close();}}
  }
}

export async function targetedLinkParity({f,snapshot,Connection,switcher,jsonAsync,report,save,arms=['readonly_sql','readonly_sql_link']}){
  assert.equal(process.env.S5_TARGETED_LINK,'1');assert.equal(process.env.S5_ROULETTE_LIGHT,'parity');
  assert.equal(arms.length,2);assert.notEqual(arms[0],arms[1]);
  assert.ok(['shared','readonly','shared_sql','readonly_sql'].includes(arms[0]));
  const folder='test-results/s5-load-roulette-parity/targeted-link';fs.mkdirSync(folder,{recursive:true});
  const write=(name,value)=>fs.writeFileSync(path.join(folder,name),JSON.stringify(value));
  const data=report.targetedLinkParity={version:1,status:'running',arms,oracle:[],publicMovement:[],roles:[],
    design:'Unchanged course_exits is the exact three-valued membership oracle; public normal_link results and all table changes are compared between arms.',
    limitations:['Predicate-only synthetic rooms have no engine matches. Their setup is uncommitted and completely rolled back.',
      'Public movement gates use authenticated-role SQL, not HTTP timing. The reviewed clock accessor is replaced only inside each rollback transaction.',
      'Synthetic trap/censor setup is branch coverage, not a natural-item workload or performance measurement.']};
  let c=new Connection('targeted-link-oracle'),entry,primary;
  try{
    await switcher.select(arms[0]);await snapshot.restore();entry=await captureRouletteSnapshot({connection:c});write('entry.json',entry);
    data.originalCallers=await catalog(c);await switcher.select(arms[1]);data.candidateCallers=await catalog(c);
    for(let i=0;i<callers.length;i++){
      const original=data.originalCallers[i],candidate=data.candidateCallers[i];
      assert.equal(original.signature,candidate.signature);
      if(original.metadata.proname==='s5_ci_dispatch_core_v1'){
        // select() restores and drops C's diagnostic core before recreating it.
        // 06 itself checks that F preserves the freshly installed core OID.
        const {oid:originalOid,...originalMetadata}=original.metadata,
          {oid:candidateOid,...candidateMetadata}=candidate.metadata;
        data.recreatedCoreOids={original:originalOid,candidate:candidateOid,
          reason:'C core is dropped/recreated across arms; F installation separately guards within-arm OID and all other metadata.'};
        assert.deepEqual(originalMetadata,candidateMetadata,'Recreated core metadata unchanged except OID');
      }else assert.deepEqual(original.metadata,candidate.metadata,'Existing caller metadata including OID unchanged');
      assert.notEqual(original.sourceSha256,candidate.sourceSha256);
    }
    data.indexes=JSON.parse(await c.exec(`SELECT jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY i.indexrelid)
      FROM pg_index i WHERE i.indrelid IN('ink_product.rooms'::regclass,'ink_product.free_wiki_pages_v1'::regclass,
        'ink_product.wiki_course_pages'::regclass,'ink_product.wiki_snapshots'::regclass,'public.wiki_snapshot_links'::regclass);`));
    const facts=await sourceFacts(c,f);assert.ok(facts.exits.length>=6&&facts.unpinnedUncached);data.sourceFacts=facts;
    const target=facts.exits[0],missing=randomUUID(),actual=[
      {name:'actual-link',args:[f.session,facts.page,facts.revision,target],expect:true},
      {name:'actual-unpinned-uncached-target',args:[f.session,facts.page,facts.revision,facts.unpinnedUncached],expect:true},
      {name:'actual-self',args:[f.session,facts.page,facts.revision,facts.page],expect:false},
      {name:'actual-null-target',args:[f.session,facts.page,facts.revision,null],expect:null},
      {name:'null-session',args:[null,facts.page,facts.revision,target],expect:false},
      {name:'null-source-page',args:[f.session,null,facts.revision,target],expect:false},
      {name:'null-source-revision',args:[f.session,facts.page,null,target],expect:false},
      {name:'all-null',args:[null,null,null,null],expect:false},
      {name:'missing-session',args:[missing,facts.page,facts.revision,target],expect:false},
      {name:'missing-session-null-target',args:[missing,facts.page,facts.revision,null],expect:false},
      {name:'missing-page',args:[f.session,'999999999999999999',facts.revision,target],expect:false},
      {name:'future-source-revision',args:[f.session,facts.page,String(BigInt(facts.revision)+1n),target],expect:false},
      {name:'empty-source',args:[f.session,'',facts.revision,target],expect:false},
      {name:'empty-target',args:[f.session,facts.page,facts.revision,''],expect:false},
      {name:'missing-target',args:[f.session,facts.page,facts.revision,'999999999999999999'],expect:false},
    ];
    await c.exec('BEGIN READ ONLY;');data.oracle.push(...await oracle(c,actual));
    const actualAfter=await captureRouletteSnapshot({connection:c,baseline:entry});unchanged(entry,actualAfter,'Actual fixture oracle');await c.exec('ROLLBACK;');
    const spec=syntheticSpec(f,facts);data.syntheticFixture=spec;
    await c.exec('BEGIN;'+syntheticSetup(f,facts,spec));
    const prepared=await captureRouletteSnapshot({connection:c});write('synthetic-before.json',prepared);
    data.oracle.push(...await oracle(c,syntheticCases(facts,spec)));
    const syntheticAfter=await captureRouletteSnapshot({connection:c,baseline:prepared});unchanged(prepared,syntheticAfter,'Synthetic predicate reads');
    await c.exec('SET CONSTRAINTS ALL IMMEDIATE;ROLLBACK;');
    const rolledBack=await captureRouletteSnapshot({connection:c,baseline:entry});unchanged(entry,rolledBack,'Synthetic setup rollback');
    write('oracle.json',data.oracle);write('synthetic-after.json',syntheticAfter);write('synthetic-rollback.json',rolledBack);
    for(const role of ['anon','authenticated','service_role']){
      await c.exec("BEGIN READ ONLY;SET LOCAL track_functions='all';");const before=Number(await c.exec(countSql));
      const result=JSON.parse(await c.exec(`SET LOCAL ROLE ${role};DO $f6_role$ DECLARE value boolean;err jsonb;
        BEGIN BEGIN value:=${helper}(${q(f.session)}::uuid,${q(facts.page)},${q(facts.revision)},${q(target)});
          EXCEPTION WHEN OTHERS THEN err:=jsonb_build_object('state',SQLSTATE,'message',SQLERRM);END;
          PERFORM set_config('app.s5_f6_role',jsonb_build_object('value',value,'error',err)::text,true);
        END $f6_role$;RESET ROLE;SELECT current_setting('app.s5_f6_role');`));
      const after=Number(await c.exec(countSql));assert.equal(result.value,null);assert.equal(result.error?.state,'42501');assert.equal(after-before,0);
      const state=await captureRouletteSnapshot({connection:c,baseline:entry});unchanged(entry,state,'Direct role denial');await c.exec('ROLLBACK;');
      data.roles.push({role,result,calls:{before,after,delta:after-before},unchanged:true});
    }
    await publicMovement({f,snapshot,Connection,switcher,jsonAsync,save,arms},data,write,entry);
    assert.equal(data.oracle.length,34);assert.equal(data.publicMovement.length,5);assert.equal(data.roles.length,3);
    data.coverage={oracleCases:data.oracle.length,true:data.oracle.filter(x=>x.original===true).length,
      false:data.oracle.filter(x=>x.original===false).length,null:data.oracle.filter(x=>x.original===null).length,
      publicCases:5,publicExecutions:10,publicReplays:10,publicReceiptReads:10,directRoleDenials:3};
    data.status='passed';save();console.log('targeted-link-parity','34 original-oracle cases, 5 public movement pairs, 3 role denials','passed');
  }catch(error){primary=error;data.status='failed';data.error={message:String(error?.message??error),sqlDiagnostic:c.stderr?.slice(-3000)};save();throw error;}
  finally{
    try{
      if(!c.closed)await c.exec('ROLLBACK;');else c=new Connection('targeted-link-cleanup');
      await snapshot.restore();
      if(entry){const restored=await captureRouletteSnapshot({connection:c,baseline:entry});unchanged(entry,restored,'F final fixture restore');write('restored.json',restored);data.fixtureRestored=true;}
    }catch(error){data.status='failed';data.cleanupError=String(error?.message??error);save();if(!primary)throw error;}
    finally{await c.close();save();}
  }
}
