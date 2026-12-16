// E4 oracle: the original SQL predicates are compared with the same SELECTs
// compiled as PL/pgSQL. Fixture-only policy/room rows never describe a match
// and never commit: every synthetic setup is rolled back before restoration.
// No game clock, RNG, trigger, constraint, RLS or production setting is changed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {captureRouletteSnapshot,compareRouletteSnapshots} from './s5-load-roulette-compare.mjs';

const q=v=>"'"+String(v).replaceAll("'","''")+"'";
const j=v=>q(JSON.stringify(v))+'::jsonb';
const sha=v=>createHash('sha256').update(v).digest('hex');
const functions=Object.freeze(['ink_s5_enabled_v1','ink_s5_phase1_enabled_v1',
  'ink_s5_phase2_enabled_v1','ink_s5_phase3_enabled_v1']);
const keys=Object.freeze(['enabled','phase1','phase2','phase3']);
const names=functions.map(q).join(',');
const statsSql=`SELECT coalesce(jsonb_object_agg(funcname,calls),'{}'::jsonb)
  FROM pg_catalog.pg_stat_xact_user_functions WHERE schemaname='ink_product_engine'
  AND funcname IN (${names});`;

const tests=()=>[
  {name:'null-session',input:'null'},
  {name:'missing-session',input:'missing'},
  {name:'current-session',input:'current'},
  ...[[],[1],[2],[1,2],[2,3],[1,2,3]].map(phases=>({name:'phase-policies-'+(phases.join('-')||'none'),phases})),
  ...['rulesVersion','catalogVersion','modePolicyVersion','schemaVersion'].map(key=>({
    name:'mismatched-'+key,phases:[1,2,3],bindingPatch:{[key]:'e4-disabled-v1'}})),
];

function unchanged(before,after,label){
  assert.deepEqual(after.fingerprints,before.fingerprints,label+' table data');
  assert.deepEqual(after.sequences,before.sequences,label+' sequences');
  assert.deepEqual(after.catalog,before.catalog,label+' relation catalog');
  assert.deepEqual(after.tables,{},label+' no changed table rows');
}

async function stats(c){return JSON.parse(await c.exec(statsSql));}
function delta(before,after){
  return Object.fromEntries(functions.map(name=>{
    const a=before[name]??0,b=after[name]??0;
    assert.ok(Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a>=0&&b>=a,'Monotonic invocation counters '+name);
    return [name,b-a];
  }));
}

function predicates(session){
  return `jsonb_build_object(${functions.map((name,i)=>q(keys[i])+',ink_product_engine.'+name+'('+session+')').join(',')})`;
}

function setup(f,test,ids){
  if(test.input)return '';
  assert.ok(Array.isArray(test.phases)&&(!test.phases.includes(3)||test.phases.includes(2)),'Valid phase3 FK dependency');
  const patch={...test.bindingPatch,policyDigest:sha('s5-e4-oracle/'+ids.session)};
  const policy=`(SELECT binding FROM ink_product.policies WHERE binding->>'policyDigest'=${q(patch.policyDigest)})`;
  return `
    INSERT INTO ink_product.policies
      SELECT (jsonb_populate_record(NULL::ink_product.policies,
        to_jsonb(p)||jsonb_build_object('binding',p.binding||${j(patch)}))).*
      FROM ink_product.policies p JOIN ink_product.rooms r USING(binding)
      WHERE r.id=${q(f.room)}::uuid;
    ${test.phases.includes(1)?`INSERT INTO ink_product.s5_phase1_policies_v1(binding,contract)
      VALUES(${policy},'s5-phase1-20261113-v1');`:''}
    ${test.phases.includes(2)?`INSERT INTO ink_product.s5_phase2_policies_v1(binding) VALUES(${policy});`:''}
    ${test.phases.includes(3)?`INSERT INTO ink_product.s5_phase3_policies_v1(binding) VALUES(${policy});`:''}
    INSERT INTO ink_product.rooms
      SELECT (jsonb_populate_record(NULL::ink_product.rooms,to_jsonb(r)||jsonb_build_object(
        'id',${q(ids.room)}::uuid,'session_id',${q(ids.session)}::uuid,
        'code',${q(('E4'+ids.room.replaceAll('-','').slice(0,10)).toUpperCase())},
        'binding',${policy},'phase','playing','previous_room_id',NULL))).*
      FROM ink_product.rooms r WHERE r.id=${q(f.room)}::uuid;
    DO $e4_fixture$ BEGIN
      IF (SELECT count(*) FROM ink_product.rooms WHERE id=${q(ids.room)}::uuid
          AND session_id=${q(ids.session)}::uuid AND binding=${policy})<>1 THEN
        RAISE EXCEPTION 'E4_ORACLE_FIXTURE_MISSING'; END IF;
    END $e4_fixture$;`;
}

async function catalog(c){
  return JSON.parse(await c.exec(`SELECT jsonb_agg(jsonb_build_object(
    'name',p.proname,'signature',p.oid::regprocedure::text,'language',l.lanname,
    'definition',pg_get_functiondef(p.oid),'sourceSha256',encode(sha256(convert_to(replace(p.prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex'),
    'catalog',to_jsonb(p)) ORDER BY p.proname)
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.pronamespace='ink_product_engine'::regnamespace AND p.proname IN (${names});`));
}

function compareCatalog(original,candidate){
  assert.equal(original.length,4);assert.equal(candidate.length,4);
  for(let i=0;i<4;i++){
    const a=original[i],b=candidate[i];assert.equal(a.name,b.name);
    assert.equal(a.language,'sql');assert.equal(b.language,'plpgsql');
    const clean=x=>Object.fromEntries(Object.entries(x).filter(([k])=>!['prosrc','prolang'].includes(k)));
    assert.deepEqual(clean(a.catalog),clean(b.catalog),'Only language/body changed '+a.name);
    assert.equal(a.catalog.provolatile,'s');assert.equal(b.catalog.provolatile,'s');
    assert.notEqual(a.sourceSha256,b.sourceSha256);
  }
}

async function readPredicates(c,session){
  await c.exec('SET LOCAL track_functions=\'all\';');
  const readOnly=await c.exec('SELECT current_setting(\'transaction_read_only\');');
  assert.ok(['on','off'].includes(readOnly));
  const before=await stats(c);
  const result=JSON.parse(await c.exec(`SET LOCAL ROLE ink_product_owner;
    SELECT ${predicates(session)}; RESET ROLE;`));
  const after=await stats(c),calls=delta(before,after);
  for(const key of keys)assert.equal(typeof result[key],'boolean','Boolean predicate result '+key);
  for(const name of functions)assert.equal(calls[name],1,'One actual predicate call '+name);
  return {result,calls,callCounters:{mode:'per-invocation-delta',before,after},readOnly:readOnly==='on'};
}

export async function sharedSqlParity({f,snapshot,Connection,switcher,jsonAsync,report,save,arms=['shared','shared_sql']}){
  assert.equal(process.env.S5_SHARED_SQL,'1');
  assert.equal(arms.length,2);assert.ok(['shared','readonly'].includes(arms[0]));
  assert.equal(arms[1],arms[0]+'_sql');
  const folder='test-results/s5-load-roulette-parity/shared-sql';fs.mkdirSync(folder,{recursive:true});
  const data=report.sharedSqlParity={version:1,status:'running',arms,functions,cases:[],catalogs:{},directRoles:[],
    design:'Original SQL oracle versus same SELECT in PL/pgSQL; transaction-local fixture-only policies/rooms rolled back before every snapshot restoration; no gameplay timing.',
    limitations:['Synthetic rooms test only policy predicates; they have no engine session or players and are not real games.',
      'Existing-data cases use READ ONLY transactions. Synthetic cases need a write transaction for setup; unchanged full-row fingerprints verify the STABLE helper calls do not write. No synthetic row is committed.',
      'The same-statement test deliberately removes one synthetic phase1 policy within a rolled-back transaction.',
      'Full table fingerprints are captured by CI; this does not export every unchanged base row.']};
  const write=(name,value)=>fs.writeFileSync(path.join(folder,name),JSON.stringify(value));
  let c=new Connection('shared-sql-parity'),entry,primaryError;
  try{
    await switcher.select(arms[0]);await snapshot.restore();
    entry=await captureRouletteSnapshot({connection:c});write('entry.json',entry);
    for(const [index,test]of tests().entries()){
      const ids={room:randomUUID(),session:randomUUID()};
      const session=test.input==='null'?'NULL::uuid':q(test.input==='current'?f.session:ids.session)+'::uuid';
      const row={index,...test,ids,arms:[]};data.cases.push(row);
      let before,oracle;
      for(const arm of arms){
        await switcher.select(arm);await snapshot.restore();
        await c.exec('BEGIN'+(test.input?' READ ONLY':'')+';'+setup(f,test,ids)+'SET CONSTRAINTS ALL IMMEDIATE;');
        const prepared=await captureRouletteSnapshot({connection:c,baseline:before});
        if(!before){before=prepared;write(index+'-before.json',before);}
        else unchanged(before,prepared,'Same E4 fixture '+test.name);
        if(!data.catalogs[arm]){data.catalogs[arm]=await catalog(c);write('catalog-'+arm+'.json',data.catalogs[arm]);}
        const outcome=await readPredicates(c,session);
        const after=await captureRouletteSnapshot({connection:c,baseline:before,response:outcome.result});
        unchanged(before,after,'Read-only helper '+test.name+' '+arm);
        if(arm===arms[0])oracle=outcome.result;else assert.deepEqual(outcome.result,oracle,'Original SQL oracle '+test.name);
        await c.exec('ROLLBACK;');
        const rolledBack=await captureRouletteSnapshot({connection:c,baseline:entry});
        unchanged(entry,rolledBack,'E4 case restores the single-room fixture '+test.name+' '+arm);
        row.arms.push({arm,...outcome,unchanged:true,fixtureRolledBack:true});
        write(index+'-'+arm+'.json',{outcome,snapshot:after});write(index+'-'+arm+'-rollback.json',rolledBack);save();
      }
      row.passed=true;save();
    }
    compareCatalog(data.catalogs[arms[0]],data.catalogs[arms[1]]);
    data.coverage=Object.fromEntries(keys.map(key=>{
      const values=data.cases.map(test=>test.arms[0].result[key]);
      assert.ok(values.includes(true)&&values.includes(false),'Nonvacuous true/false coverage '+key);
      return [key,{true:values.filter(Boolean).length,false:values.filter(v=>!v).length}];
    }));

    // STABLE predicates must keep the outer data-modifying statement snapshot.
    // The next separate SQL statement must observe the just-deleted policy.
    const ids={room:randomUUID(),session:randomUUID()},test={phases:[1,2,3]};
    const stable=data.stableVisibility={ids,arms:[]};let stableBefore,stableOracle;
    for(const arm of arms){
      await switcher.select(arm);await snapshot.restore();
      await c.exec('BEGIN;'+setup(f,test,ids)+'SET CONSTRAINTS ALL IMMEDIATE;');
      const prepared=await captureRouletteSnapshot({connection:c,baseline:stableBefore});
      if(!stableBefore){stableBefore=prepared;write('stable-before.json',stableBefore);}
      else unchanged(stableBefore,prepared,'Same stable-visibility fixture');
      await c.exec('SET LOCAL ROLE ink_product_owner;');
      const before=JSON.parse(await c.exec(`SELECT ${predicates(q(ids.session)+'::uuid')};`));
      const during=JSON.parse(await c.exec(`WITH changed AS (
        DELETE FROM ink_product.s5_phase1_policies_v1
        WHERE binding=(SELECT binding FROM ink_product.rooms WHERE id=${q(ids.room)}::uuid) RETURNING 1
      ) SELECT jsonb_build_object('deleted',n,'predicates',${predicates(q(ids.session)+'::uuid')})
        FROM (SELECT count(*)::integer n FROM changed) completed;`));
      const after=JSON.parse(await c.exec(`SELECT ${predicates(q(ids.session)+'::uuid')};RESET ROLE;`));
      assert.equal(during.deleted,1);assert.equal(before.phase1,true);
      assert.deepEqual(during.predicates,before,'STABLE predicates preserve the outer statement snapshot');
      assert.equal(after.phase1,false,'Next statement sees policy deletion');
      for(const key of ['enabled','phase2','phase3'])assert.equal(after[key],before[key]);
      const outcome={before,during,after};
      const afterSnapshot=await captureRouletteSnapshot({connection:c,baseline:stableBefore,response:outcome});
      let comparison;
      if(arm===arms[0])stableOracle=afterSnapshot;
      else{
        comparison=compareRouletteSnapshots({before:stableBefore,baseline:stableOracle,candidate:afterSnapshot});
        assert.equal(comparison.equal,true,JSON.stringify(comparison));
      }
      await c.exec('SET CONSTRAINTS ALL IMMEDIATE;ROLLBACK;');
      const rolledBack=await captureRouletteSnapshot({connection:c,baseline:entry});
      unchanged(entry,rolledBack,'Stable visibility restores the single-room fixture');
      stable.arms.push({arm,outcome,comparison,rollbackUnchanged:true,fixtureRolledBack:true});
      write('stable-'+arm+'.json',{outcome,snapshot:afterSnapshot,comparison});
      write('stable-rollback-'+arm+'.json',rolledBack);save();
    }
    stable.passed=true;

    await snapshot.restore();data.directRoleArm=arms[1];
    const roleBefore=await captureRouletteSnapshot({connection:c});write('roles-before.json',roleBefore);
    for(const role of ['anon','authenticated','service_role'])for(const name of functions){
      await c.exec('BEGIN READ ONLY;SET LOCAL track_functions=\'all\';');
      const before=await stats(c);
      const outcome=JSON.parse(await c.exec(`SET LOCAL ROLE ${role};
        DO $e4_role$ DECLARE result boolean;err jsonb;
        BEGIN
          BEGIN result:=ink_product_engine.${name}(${q(f.session)}::uuid);
          EXCEPTION WHEN OTHERS THEN err:=jsonb_build_object('state',SQLSTATE,'message',SQLERRM);END;
          PERFORM set_config('app.s5_e4_role_result',jsonb_build_object('result',result,'error',err)::text,true);
        END $e4_role$;RESET ROLE;SELECT current_setting('app.s5_e4_role_result');`));
      const after=await stats(c),calls=delta(before,after);
      assert.equal(outcome.result,null);assert.equal(outcome.error?.state,'42501',role+' '+name+' must be denied');
      for(const fn of functions)assert.equal(calls[fn],0,'Permission denial before helper execution');
      const afterSnapshot=await captureRouletteSnapshot({connection:c,baseline:roleBefore,response:outcome});
      unchanged(roleBefore,afterSnapshot,'Direct role denial');await c.exec('ROLLBACK;');
      const result={role,function:name,...outcome,calls,callCounters:{mode:'per-invocation-delta',before,after},unchanged:true};
      data.directRoles.push(result);write('role-'+role+'-'+name+'.json',{outcome:result,snapshot:afterSnapshot});save();
    }
    assert.equal(data.cases.length,13);assert.equal(data.directRoles.length,12);
    data.status='passed';save();console.log('shared-sql-parity','13 oracle cases, stable visibility, 12 role denials','passed');
  }catch(error){
    primaryError=error;data.status='failed';data.error={message:String(error?.message??error),sqlError:c.sqlError,sqlDiagnostic:c.stderr?.slice(-3000)};save();throw error;
  }finally{
    try{
      if(!c.closed)await c.exec('ROLLBACK;');
      else c=new Connection('shared-sql-parity-cleanup');
      await snapshot.restore();
      if(entry){const restored=await captureRouletteSnapshot({connection:c,baseline:entry});unchanged(entry,restored,'E4 final fixture restore');write('restored.json',restored);data.fixtureRestored=true;}
    }catch(error){data.status='failed';data.cleanupError=String(error?.message??error);save();if(!primaryError)throw error;}
    finally{await c.close();save();}
  }
}
