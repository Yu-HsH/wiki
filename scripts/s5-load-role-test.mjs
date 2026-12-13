// Verify the same function bodies on an admin-only, non-superuser DB78 executor.
// Called exclusively by the pinned, unlinked stack's P job. No migration history DML.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {generateRoleTrial} from './s5-load-role-stage.mjs';

export function roleTest({db,sql,catalog,verify,guard,result,save,digest}){
  assert.equal(process.env.LOAD_CELL,'P');
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(db,'supabase_db_wiki-packet13-r2-clean158');
  guard();
  const args=['exec','-i','--user','postgres',db,'psql','-XwqAt','-h','/var/run/postgresql',
    '-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-f','-'];
  const checked=input=>execFileSync('docker',args,{input,timeout:40000,encoding:'utf8',maxBuffer:1e6}).trim();
  const fingerprint=()=>JSON.parse(checked(`BEGIN READ ONLY;
    SELECT jsonb_build_object('login',session_user,'executor',current_user,'local',inet_server_addr() IS NULL,
     'database',current_database(),'isSuper',(SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname=current_user),
     'inherits',pg_has_role(current_user,'ink_product_owner','USAGE'),'canSet',pg_has_role(current_user,'ink_product_owner','SET'),
     'createEngine',has_schema_privilege(current_user,'ink_product_engine','CREATE'),
     'createProduct',has_schema_privilege(current_user,'ink_product','CREATE'),
     'memberships',(SELECT md5(jsonb_agg(to_jsonb(m) ORDER BY m.oid)::text) FROM pg_catalog.pg_auth_members m),
     'ownerGrants',(SELECT jsonb_agg(jsonb_build_array(pg_get_userbyid(grantor),admin_option,inherit_option,set_option) ORDER BY grantor)
        FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole AND member=current_user::regrole),
     'schemas',(SELECT md5(jsonb_agg(to_jsonb(n) ORDER BY oid)::text) FROM pg_namespace n
        WHERE nspname IN ('public','ink_product','ink_product_engine','ink_product_events')),
     'rooms',(SELECT count(*) FROM ink_product.rooms),
     'history',(SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(h) ORDER BY version)::text,'UTF8')),'hex')
          FROM supabase_migrations.schema_migrations h));
    ROLLBACK;`));
  const base=fingerprint();
  assert.equal(base.login,'postgres');assert.equal(base.executor,'postgres');assert.equal(base.database,'postgres');
  assert.ok(base.local&&!base.isSuper&&!base.inherits&&!base.canSet&&!base.createEngine&&!base.createProduct);
  assert.deepEqual(base.ownerGrants,[['supabase_admin',true,false,false]]);assert.equal(base.rooms,0);
  const original=catalog();
  assert.equal(Object.keys(original).length,285);
  const apply=generateRoleTrial({restore:false}),restore=generateRoleTrial({restore:true});
  const transaction=(text,tail='')=>"BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='30s'; "+
    "SET LOCAL app.s5_trial='isolated'; SET LOCAL plpgsql.check_asserts=on;\n"+text+"\n"+tail+"\nCOMMIT;\n";
  const trial=result.rehearsal={status:'running',base,applySha:digest(apply),restoreSha:digest(restore),guards:[]};
  save();
  function check(stage){
    guard();assert.deepEqual(fingerprint(),base);
    const v=verify(original,stage);
    assert.equal(sql("SELECT count(*) FROM ink_product.rooms;"),'0');
    return v;
  }
  function negative(tag,input,expected){
    const before=catalog();
    const r=spawnSync('docker',args,{input,encoding:'utf8',timeout:45000,maxBuffer:1e6});
    assert.equal(r.status,3,tag);
    assert.match(r.stderr,expected,tag);
    assert.deepEqual(fingerprint(),base);assert.deepEqual(catalog(),before);
    trial.guards.push(tag);save();
  }
  const injected="DO $stop$ BEGIN RAISE EXCEPTION 'S5_FAIL_BEFORE_COMMIT'; END $stop$;";
  const inject=text=>{
    const reset="  PERFORM set_config('role',initial_role,true);";
    assert.equal(text.split(reset).length,2);
    return text.replace(reset,"  RAISE EXCEPTION 'S5_FAIL_AT_OWNER_RESET';\n"+reset);
  };
  negative('apply-in-owner',transaction(inject(apply)),/S5_FAIL_AT_OWNER_RESET/);
  negative('apply-rollback',transaction(apply,injected),/S5_FAIL_BEFORE_COMMIT/);
  checked(transaction(apply));trial.applied=check(2);save();
  negative('apply-repeat',transaction(apply),/S5_ALIGNED_FRAME_ORIGINAL_MISMATCH/);
  const regression=spawnSync('node_modules/.bin/supabase',['test','db','--local'],{encoding:'utf8',timeout:180000,maxBuffer:16e6});
  const summary=(regression.stdout+'\n'+regression.stderr).split('\n');
  trial.pgTAP={passed:regression.status===0&&summary.some(s=>s.includes('Result: PASS')),
    details:summary.filter(s=>/Files=|Result:|Failed test|not ok |All tests successful/.test(s)).slice(-15).map(s=>s.slice(0,210))};
  save();check(2);
  negative('restore-in-owner',transaction(inject(restore)),/S5_FAIL_AT_OWNER_RESET/);
  negative('restore-rollback',transaction(restore,injected),/S5_FAIL_BEFORE_COMMIT/);
  checked(transaction(restore));trial.reversed=check(0);save();
  negative('restore-repeat',transaction(restore),/TRAP_restore_SOURCE_DRIFT/);
  assert.ok(trial.pgTAP.passed);
  trial.status='passed';save();
  console.log('Verified restricted DB78 rehearsal and reverse, including failed transactions');
}
