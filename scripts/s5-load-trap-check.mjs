// Isolated F only. The caller owns the loopback psql connection, validated
// fixture and reviewed DDL. No token, seed or grant leaves this transaction.
import assert from 'node:assert/strict';

const uuid=value=>{
  assert.match(value,/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  return "'"+value+"'::uuid";
};
const firstName='ink_product_engine.s5_ci_first_trap_option_v1';
const choices='ink_product_engine.ink_s4_trap_choices_v1';
const trap='ink_product_engine.ink_s5_phase2_trap_v1';

export async function checkTrap({f,connection,plan}){
  assert.equal(plan.firstName,firstName);
  assert.equal(typeof plan.installSql,'string');
  assert.equal(f.users.length,8);
  assert.equal(f.held[0].item,'roulette');
  const session=uuid(f.session),grant=uuid(f.held[0].id),target=uuid(f.users[4].id);
  const run=async statement=>JSON.parse(await connection.exec(statement));
  const fingerprint=`SELECT jsonb_build_object(
    'helperAbsent',NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='ink_product_engine' AND p.proname='s5_ci_first_trap_option_v1'),
    'source',(SELECT md5(string_agg(pg_get_functiondef(p.oid),',' ORDER BY p.oid)) FROM pg_proc p
      JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='ink_product_engine'
      AND p.proname IN ('ink_s5_phase2_trap_v1','ink_s5_phase1_auto_execute_v1','ink_s4_trap_choices_v1')),
    'effects',(SELECT count(*) FROM ink_product_engine.ink_s4_effects_v1 WHERE session_id=${session}),
    'traps',(SELECT count(*) FROM ink_product_engine.ink_s4_traps_v1 WHERE session_id=${session}),
    'grant',(SELECT item_id FROM ink_product_engine.ink_grants_v1 WHERE session_id=${session} AND grant_id=${grant} AND consumed_at IS NULL)
  );`;
  const before=await run(fingerprint);
  assert.ok(before.helperAbsent&&before.source&&before.grant==='roulette'&&!before.effects&&!before.traps);
  const suite=async candidate=>run(`DO $verify$
    DECLARE
      sid uuid:=${session}; gid uuid:=${grant}; rec uuid;
      a ink_product_engine.ink_members_v1; b ink_product_engine.ink_members_v1;
      other ink_product_engine.ink_members_v1;
      held ink_product_engine.ink_grants_v1;
      t timestamptz:=to_timestamp((floor(extract(epoch from transaction_timestamp())/10)+1)*10);
      dt timestamptz; arg jsonb; opts jsonb; prev jsonb; older jsonb; reply jsonb; picked jsonb;
      cases jsonb:='{}'; want text; name_case text; tok text; dst text; expected_dst text;
      n integer:=0; empty_cases integer:=0; status_code text; first_page text; last_page text;
    BEGIN
      ASSERT current_user='ink_product_owner' AND inet_server_addr() IS NULL;
      SELECT * INTO STRICT held FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=gid;
      SELECT * INTO STRICT a FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND participant_id=held.owner_participant_id;
      SELECT * INTO STRICT b FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=${target};
      SELECT receipt_id INTO STRICT rec FROM ink_product_engine.ink_receipts_v1 WHERE session_id=sid ORDER BY receipt_id LIMIT 1;
      ASSERT ink_product_engine.ink_s5_phase2_enabled_v1(sid);
      opts:=${choices}(sid,a,b.participant_id,gid,t);
      prev:=${choices}(sid,a,b.participant_id,gid,t-interval '1 microsecond');
      older:=${choices}(sid,a,b.participant_id,gid,t-interval '10 seconds 1 microsecond');
      ASSERT jsonb_array_length(opts)=870 AND opts<>prev AND prev<>older;
      ASSERT ${choices}(sid,a,b.participant_id,gid,t-interval '10 seconds')=prev;
      ASSERT ${choices}(sid,a,b.participant_id,gid,t+interval '10 seconds'-interval '1 microsecond')=opts;
      first_page:=opts->0->>'pageId'; last_page:=opts->-1->>'pageId';
      ASSERT first_page<>last_page;
      ${candidate?`
      FOR other IN SELECT * FROM ink_product_engine.ink_members_v1 WHERE session_id=sid LOOP
        FOREACH dt IN ARRAY ARRAY[t-interval '1 microsecond',t,t+interval '10 seconds'-interval '1 microsecond',t+interval '10 seconds'] LOOP
          picked:=${choices}(sid,a,other.participant_id,gid,dt);
          ASSERT ${firstName}(sid,a,other.participant_id,gid,dt)=
            (CASE WHEN jsonb_array_length(picked)>0 THEN jsonb_build_array(picked->0) ELSE '[]'::jsonb END);
          n:=n+1;
          IF jsonb_array_length(picked)=0 THEN empty_cases:=empty_cases+1; END IF;
        END LOOP;
      END LOOP;
      ASSERT n=32 AND empty_cases=4;
      ASSERT ${firstName}(sid,a,NULL,gid,t)='[]'::jsonb AND ${choices}(sid,a,NULL,gid,t)='[]'::jsonb;
      ASSERT ${firstName}(NULL,a,b.participant_id,gid,t)='[]'::jsonb AND ${choices}(NULL,a,b.participant_id,gid,t)='[]'::jsonb;
      ASSERT ${firstName}(sid,a,b.participant_id,gid,NULL)=jsonb_build_array(${choices}(sid,a,b.participant_id,gid,NULL)->0);
      `:''}
      arg:=jsonb_build_object('grantId',gid,'expectedInventoryVersion',a.inventory_version::text,'targetParticipantId',b.participant_id);
      reply:=${trap}(sid,a,'trap_options',arg,t,rec,'normal');
      ASSERT reply->>'code'='TRAP_OPTIONS' AND reply->'options'=opts;
      ${candidate?`ASSERT reply=current_setting('app.s5_manual_options')::jsonb;`:
          `PERFORM set_config('app.s5_manual_options',reply::text,true);`}
      FOREACH name_case IN ARRAY ARRAY['first','last','previous-first','previous-last','expired','invalid',
        'wrong-grant','stale-progress','censor','seal','already-armed','enhanced','weakened','self','malformed'] LOOP
        BEGIN
          tok:=opts->0->>'selectionToken'; expected_dst:=first_page; want:='TRAP_INSTALLED';
          IF name_case IN ('last','previous-last') THEN tok:=opts->-1->>'selectionToken'; expected_dst:=last_page; END IF;
          IF name_case='previous-first' THEN tok:=prev->0->>'selectionToken'; END IF;
          IF name_case='previous-last' THEN tok:=prev->-1->>'selectionToken'; END IF;
          IF name_case='expired' THEN tok:=older->0->>'selectionToken'; want:='TRAP_SELECTION_STALE'; END IF;
          IF name_case='invalid' THEN tok:='not-a-token'; want:='TRAP_SELECTION_STALE'; END IF;
          IF name_case='wrong-grant' THEN
            tok:=${choices}(sid,a,b.participant_id,gen_random_uuid(),t)->0->>'selectionToken';
            want:='TRAP_SELECTION_STALE';
          END IF;
          IF name_case='stale-progress' THEN
            UPDATE ink_product_engine.ink_members_v1 SET progress_version=progress_version+1
              WHERE session_id=sid AND participant_id=b.participant_id;
            want:='TRAP_SELECTION_STALE';
          END IF;
          IF name_case IN ('censor','seal') THEN
            INSERT INTO ink_product_engine.ink_s4_effects_v1(session_id,effect_id,participant_id,owner_epoch,kind,
              starts_at,expires_at,progress_version,page_id,revision_id,payload,opened_receipt_id)
              VALUES(sid,gen_random_uuid(),b.participant_id,b.owner_epoch,CASE WHEN name_case='seal' THEN 'trap_seal' ELSE 'censor' END,
                t,t+interval '6 seconds',b.progress_version,b.current_page_id,b.current_revision_id,
                CASE WHEN name_case='seal' THEN jsonb_build_object('destinationPageId',first_page)
                  ELSE jsonb_build_object('phase1',jsonb_build_array(first_page)) END,rec);
            want:=CASE WHEN name_case='seal' THEN 'TRAP_SEALED_LINK' ELSE 'CENSORED_LINK' END;
          END IF;
          IF name_case='already-armed' THEN
            reply:=${trap}(sid,a,'trap_install',arg||jsonb_build_object('selectionToken',tok),t,rec,'normal');
            ASSERT reply->>'code'='TRAP_INSTALLED';
            want:='TRAP_ALREADY_ARMED';
          END IF;
          picked:=arg||jsonb_build_object('selectionToken',tok);
          IF name_case='self' THEN picked:=picked||jsonb_build_object('targetParticipantId',a.participant_id); want:='TARGET_NOT_AVAILABLE'; END IF;
          IF name_case='malformed' THEN picked:=picked||jsonb_build_object('selectionToken',3); want:='INVALID_INPUT'; END IF;
          reply:=${trap}(sid,a,'trap_install',picked,t,rec,
            CASE WHEN name_case IN ('enhanced','weakened') THEN name_case ELSE 'normal' END);
          status_code:=reply->>'code';
          ASSERT status_code=want AND (reply->>'accepted')::boolean=(want='TRAP_INSTALLED'),name_case;
          IF want='TRAP_INSTALLED' THEN
            SELECT destination INTO STRICT dst FROM ink_product_engine.ink_s4_traps_v1
              WHERE session_id=sid AND trap_id=(reply->>'trapId')::uuid AND participant_id=b.participant_id AND phase2_contract;
            ASSERT dst=expected_dst,name_case;
          ELSIF name_case<>'already-armed' THEN
            ASSERT NOT EXISTS(SELECT FROM ink_product_engine.ink_s4_traps_v1 WHERE session_id=sid);
          END IF;
          cases:=cases||jsonb_build_object(name_case,status_code);
          RAISE EXCEPTION USING ERRCODE='P5L01',MESSAGE='rollback single trap case';
        EXCEPTION WHEN SQLSTATE 'P5L01' THEN NULL;
        END;
      END LOOP;
      PERFORM set_config('app.s5_trap_test',jsonb_build_object('cases',cases,'manualOptions',jsonb_array_length(opts),
        'firstComparisons',n,'emptyAmongComparisons',empty_cases)::text,true);
    END
    $verify$;
    SELECT current_setting('app.s5_trap_test')::jsonb;`);
  let original,candidate;
  try{
    await connection.exec(`BEGIN ISOLATION LEVEL READ COMMITTED;
      SET LOCAL plpgsql.check_asserts=on;
      SET LOCAL ROLE ink_product_owner;
      DO $local$ BEGIN
        ASSERT inet_server_addr() IS NULL AND current_database()='postgres'
          AND current_setting('app.s5_latency_profile',true)='local-only';
      END $local$;
      UPDATE ink_product_engine.ink_grants_v1 SET item_id='trap' WHERE session_id=${session} AND grant_id=${grant};`);
    original=await suite(false);
    await connection.exec(plan.installSql);
    candidate=await suite(true);
    assert.deepEqual(candidate.cases,original.cases);
    assert.equal(Object.keys(candidate.cases).length,15);
    assert.equal(candidate.firstComparisons,32);
  }finally{
    if(!connection.closed)await connection.exec('ROLLBACK;');
  }
  assert.deepEqual(await run(fingerprint),before);
  return {status:'passed',...candidate,manualArrayEqual:true,extraFirstChecks:['null-target','null-session','null-time'],
    rolledBack:true,scope:'Private first option and phase-2 trap calls. Held grant converted only within rollback. Full manual reply compared in SQL. No HTTP or automatic draw in this check.'};
}
