// Disposable Docker-only verification of the approved defense inventory policy.
// Production's registered rematch migration is staged by this workflow only;
// no linked database, root migration history edit, or hosted credential is used.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { EXPECTED_CLI_VERSION, TARGET_PROJECT_ID, expectedDbContainer,
  inspectContainer, readProjectId, repoRoot, runCli, runPsql } from "./supabase-runtime-common.mjs";
import { parseTapTranscript } from "./supabase-runtime-validation.mjs";

assert.equal(process.env.CI,"true");
assert.equal(process.env.GITHUB_ACTIONS,"true");
assert.ok(!process.env.WIKI_VALIDATION_WORKDIR && !process.env.SUPABASE_DB_CONTAINER);
assert.equal(readProjectId(),TARGET_PROJECT_ID);
const version=runCli(["--version"]);assert.equal(version.status,0);assert.equal(version.stdout.trim(),EXPECTED_CLI_VERSION);
const container=expectedDbContainer(),inspected=inspectContainer(container);
assert.equal(inspected.status,0);assert.equal(JSON.parse(inspected.stdout).State?.Health?.Status,"healthy");
const proposal=path.join(repoRoot,"server-proposals/defense-inventory-cap-20261130");
const directory=path.join(repoRoot,"test-results/defense-inventory");fs.mkdirSync(directory,{recursive:true});
const hash=value=>createHash("sha256").update(value).digest("hex");
const quoted=value=>"'"+String(value).replaceAll("'","''")+"'";
const source=args=>execFileSync("git",args,{cwd:repoRoot,encoding:"utf8"}).trim();
let sqlCalls=0;
function sql(statement){
  sqlCalls+=1;
  const result=runPsql(container,statement,{timeout:120000,maxBuffer:32*1024*1024});
  if(result.status!==0){
    const redact=value=>String(value).replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,"[JWT REDACTED]").replace(/\bsb_secret_[A-Za-z0-9_-]+/g,"[SECRET REDACTED]");
    const failure={status:result.status,stdout:redact(result.stdout).slice(-18000),stderr:redact(result.stderr).slice(-7000)};
    fs.writeFileSync(path.join(directory,`sql-failure-${sqlCalls}.json`),JSON.stringify(failure,null,2)+"\n");
    throw Error("DEFENSE_REVIEW_LOCAL_SQL_FAILED: "+failure.stderr);
  }
  return result.stdout.trim();
}
const metadataSql=`select jsonb_build_object(
 'migrationCount',(select count(*) from supabase_migrations.schema_migrations),
 'lastMigration',(select max(version) from supabase_migrations.schema_migrations),
 'rematchDefinitionHash',encode(sha256(convert_to(pg_get_functiondef('duel_v4.run_command(duel_v4.rooms,duel_v4.members,uuid,text,jsonb,timestamptz)'::regprocedure),'UTF8')),'hex'),
 'roles',(select coalesce(jsonb_agg(to_jsonb(m) order by m.roleid,m.member,m.grantor),'[]') from pg_auth_members m),
 'functions',(select jsonb_object_agg(p.oid::regprocedure::text,jsonb_build_object(
   'definition',pg_get_functiondef(p.oid),'owner',pg_get_userbyid(proowner),'acl',proacl,
   'definer',prosecdef,'config',proconfig,'volatility',provolatile,'parallel',proparallel))
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where p.prokind='f' and (n.nspname in ('public','private','duel_v4','duel_v4_events') or n.nspname like 'ink\\_%' escape '\\'))
 )::text;`;
const metadata=()=>JSON.parse(sql(metadataSql));
const baseline=fs.readFileSync(path.join(proposal,"baseline/20261129150457_duel_v4_rematch_target_reset.sql"),"utf8");
assert.equal(hash(baseline),"f0a266be990545e352b773cde9f57fdf1efd80b3c1d951abeec0ff326c14f8f2");
const initial=metadata();
assert.equal(initial.migrationCount,76);assert.equal(initial.lastMigration,"20261129150457");
assert.equal(initial.rematchDefinitionHash,"d8df2a7fc4c7ddf122a25a47456897f91961026dc1f2965edbaf89b0f6fe5f73");
const candidates=["v4-candidate.sql","s5-candidate.sql"].map(file=>({file,body:fs.readFileSync(path.join(proposal,file),"utf8")}));
sql("begin;\n"+candidates.map(item=>item.body).join("\n")+"\ncommit;");
const patched=metadata();
assert.equal(patched.migrationCount,76);assert.equal(patched.lastMigration,initial.lastMigration);
assert.equal(patched.rematchDefinitionHash,initial.rematchDefinitionHash);
assert.deepEqual(patched.roles,initial.roles,"Temporary owner membership is restored exactly");
const changed=Object.keys(initial.functions).filter(name=>JSON.stringify(initial.functions[name])!==JSON.stringify(patched.functions[name]));
const added=Object.keys(patched.functions).filter(name=>!initial.functions[name]);
const expectedChanged=["duel_v4.supply","duel_v4.activate_base","duel_v4.activate_with_rewards",
 "duel_v4.resolve_attack","duel_v4.trip_trap","duel_v4.deliver_reward","duel_v4.offer_rewards",
 "public.resolve_duel_v4_reward","duel_v4.project",
 "ink_product_engine.ink_s5_phase2_tick_v1","ink_product_engine.ink_s3_supply_latest_v1",
 "ink_product_engine.ink_s5_phase1_roulette_v1","ink_product_engine.ink_s5_phase1_thief_v1",
 "ink_product_engine.ink_s5_phase3_shield_bonus_v1","ink_product_engine.ink_s5_phase4_trap_shield_bonus_v1",
 "ink_product_engine.ink_s5_phase2_reward_v1","ink_product_engine.ink_s5_phase2_deliver_v1","ink_product.read_match_state_v1_grant"];
const expectedAdded=["duel_v4.defense_held","duel_v4.can_receive_item","duel_v4.reward_draw_for",
 "ink_product_engine.ink_s5_defense_held_v1","ink_product_engine.ink_s5_defense_reward_v1"];
const canonical=name=>name.startsWith("resolve_duel_v4_reward(")?"public."+name.split("(")[0]:name.split("(")[0];
assert.deepEqual(changed.map(canonical).sort(),expectedChanged.sort(),"Only reviewed acquisition/projection functions change");
assert.deepEqual(added.map(canonical).sort(),expectedAdded.sort(),"Only five private policy helpers are added");
assert.equal(Object.keys(patched.functions).length,Object.keys(initial.functions).length+added.length);
for(const name of changed){
  const {definition:oldDefinition,...before}=initial.functions[name];
  const {definition:newDefinition,...after}=patched.functions[name];
  assert.deepEqual(after,before,`Security/owner/config retained: ${name}`);
}
for(const name of added){
 const meta=patched.functions[name];
 assert.equal(meta.definer,false);assert.deepEqual(meta.config,['search_path=""']);
 assert.equal(meta.owner,name.startsWith("duel_v4.")?"postgres":"ink_product_owner");
 assert.equal(sql(`select has_function_privilege('authenticated',${quoted(name)},'execute') or has_function_privilege('anon',${quoted(name)},'execute') or has_function_privilege('service_role',${quoted(name)},'execute');`),"f");
}

const tests=[];
for(const file of ["v4-regression.sql","s5-regression.sql"]){
 const regression=fs.readFileSync(path.join(proposal,file),"utf8");
 const transcript=sql("set app.defense_cap_review='local-only';\n"+regression).replace(/\r\n/g,"\n");
 fs.writeFileSync(path.join(directory,file.replace(".sql","-pgtap.log")),transcript+"\n");
 const plans=[...transcript.matchAll(/^\s*1\.\.(\d+)\s*$/gm)].map(match=>Number(match[1]));
 assert.equal(plans.length,1,`Complete plan in ${file}`);
 assert.ok(plans[0]>=25,`A substantive public-command regression executes in ${file}`);
 const tap=parseTapTranscript(transcript,plans[0]);assert.equal(tap.pass,true,tap.detail);
 tests.push({file,sha256:hash(regression),assertions:plans[0],pass:tap.pass,detail:tap.detail});
}

// Rehearse exact original function/owner/ACL restoration without retaining it.
// Existing cards are never rewritten; new helper removal is only this local drill.
const restoreGrant=`create temp table _defense_restore_membership on commit drop as select inherit_option,set_option from pg_auth_members
 where roleid='ink_product_owner'::regrole and member='postgres'::regrole and grantor='postgres'::regrole;
 grant ink_product_owner to postgres with inherit true;
 grant ink_product_owner to postgres with set true;`;
const restoreRole=`do $$begin
 if not exists(select from pg_temp._defense_restore_membership) then revoke ink_product_owner from postgres;
 else
 if not(select inherit_option from pg_temp._defense_restore_membership) then grant ink_product_owner to postgres with inherit false;end if;
 if not(select set_option from pg_temp._defense_restore_membership) then grant ink_product_owner to postgres with set false;end if;
 end if;end $$;`;
const restoreSql=changed.map(name=>initial.functions[name].definition+";").join("\n")+"\n"+
 [...added].reverse().map(name=>`drop function ${name};`).join("\n");
const restored=JSON.parse(sql("begin;\n"+restoreGrant+"\n"+restoreSql+"\n"+restoreRole+"\n"+metadataSql+"\nrollback;")
 .split("\n").find(line=>line.startsWith("{")));
assert.deepEqual(restored,initial,"Exact original definitions, ACLs, settings and membership restore in the rollback drill");
assert.deepEqual(metadata(),patched,"Candidate remains installed after rollback of restoration drill");
const result={status:"passed",completedAt:new Date().toISOString(),
 source:{commit:source(["rev-parse","HEAD"]),tree:source(["rev-parse","HEAD^{tree}"]),trackedChanges:source(["status","--porcelain","--untracked-files=no"]).split("\n").filter(Boolean)},
 baseline:{migrations:76,lastMigration:initial.lastMigration,rematchDefinitionSha256:initial.rematchDefinitionHash,registeredMigrationSha256:hash(baseline)},
 candidates:candidates.map(item=>({file:item.file,sha256:hash(item.body)})),
 changedFunctions:changed,addedPrivateFunctions:added,securityPreserved:true,roleMembershipPreserved:true,
 tests,restorationDrill:true,
 limits:["Disposable Docker and synthetic accounts only","No root migration registration or production write","Concurrent connections and real browser actions are separate workflow steps"]};
fs.writeFileSync(path.join(directory,"defense-cap-summary.json"),JSON.stringify(result,null,2)+"\n");
console.log("PASS defense cap: "+tests.map(item=>item.file+" "+item.assertions).join("; ")+"; exact scope/security/restoration");
