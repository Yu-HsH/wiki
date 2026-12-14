// Synthetic branch-coverage states for the isolated eight-player roulette fixture.
// Never changes function definitions or disables constraints/triggers. The caller
// restores the complete fixture before each invocation and compares all arms at
// the SAME supplied authority timestamp. These are not naturally played matches.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const q=s=>"'"+String(s).replaceAll("'","''")+"'";
const id=(session,kind,name)=>{
  const h=createHash('sha256').update('s5-roulette-case/'+session+'/'+kind+'/'+name).digest('hex').slice(0,32);
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
};
export const scenarios=Object.freeze([
  {kind:'baseline',expected:{present:['shield','undo'],absent:['parry','correction']},note:'Prepared normal history, no current attack or effect.'},
  {kind:'no-history',expected:{present:['shield'],absent:['parry','correction','undo']},note:'Synthetic initial frame: actor 0 history removed, progress and move count reset to zero.'},
  {kind:'protection-active',expected:{present:['undo'],absent:['parry','correction','shield']},note:'One unconsumed normal protection charge spanning the supplied time.'},
  {kind:'protection-expired',expected:{present:['shield','undo'],absent:['parry','correction']},note:'Expired but not yet closed protection must allow replacement.'},
  {kind:'active-stun',expected:{present:['correction'],absent:['ink','censor','trap','lost_link','parry','shield','bookmark','undo','link_index']},note:'Actor 0 has a current stun; correction is the sole executable effect.'},
  {kind:'active-censor',expected:{present:['correction','shield'],absent:['parry']},note:'Actor 0 current-frame censor is correctable.'},
  {kind:'pending-future-ink',expected:{present:['parry','shield'],absent:['correction']},note:'A normal ink attack from actor 1 is inside the parry warning interval.'},
  {kind:'pending-due-ink',expected:{present:['correction','shield'],absent:['parry']},note:'Full probes settle due ink and discover correction; pre-settlement absence is inconclusive.'},
  {kind:'protection-due-ink',expected:{present:['shield'],absent:['parry','correction']},note:'Due ink consumes protection before the full probe checks replacement.'},
]);
export const scenarioKinds=Object.freeze(scenarios.map(x=>x.kind));

// These are the columns read or written below, checked against the runtime
// catalog before constructing any synthetic row. Their source is DB78's
// 20261120024414_group_items_s5.sql tables and the reviewed S5 functions.
const columns={
  ink_sessions_v1:{session_id:'uuid',started_at:'timestamp with time zone',policy_digest:'bytea',next_acceptance_seq:'bigint'},
  ink_members_v1:{session_id:'uuid',participant_id:'uuid',user_id:'uuid',owner_epoch:'bigint',current_ink_effect_id:'uuid',progress_version:'bigint',move_count:'integer',recipient_event_seq:'bigint'},
  ink_grants_v1:{session_id:'uuid',grant_id:'uuid',owner_participant_id:'uuid',owner_epoch:'bigint',item_id:'text',base_tier:'text',slot_index:'smallint',granted_at:'timestamp with time zone',consumed_at:'timestamp with time zone',consumed_receipt_id:'uuid',source_round:'bigint'},
  ink_receipts_v1:{session_id:'uuid',receipt_id:'uuid',principal_scope:'text',principal_id:'uuid',request_id:'uuid',operation:'text',canonical_payload:'jsonb',payload_fingerprint:'bytea',binding_digest:'bytea',authority_received_at:'timestamp with time zone',outcome_code:'text',private_response:'jsonb',committed_at:'timestamp with time zone'},
  ink_rights_v1:{session_id:'uuid',right_id:'uuid',owner_participant_id:'uuid',owner_epoch:'bigint',kind:'text',source_grant_id:'uuid',right_version:'bigint',installed_at:'timestamp with time zone',expires_at:'timestamp with time zone',remaining_charges:'smallint',closed_at:'timestamp with time zone'},
  ink_s4_effects_v1:{session_id:'uuid',effect_id:'uuid',participant_id:'uuid',owner_epoch:'bigint',kind:'text',starts_at:'timestamp with time zone',expires_at:'timestamp with time zone',progress_version:'bigint',page_id:'text',revision_id:'text',payload:'jsonb',opened_receipt_id:'uuid'},
  ink_attack_roots_v1:{session_id:'uuid',root_id:'uuid',source_participant_id:'uuid',source_epoch:'bigint',grant_id:'uuid',acceptance_seq:'bigint',accepted_at:'timestamp with time zone',due_at:'timestamp with time zone',base_tier:'text',effective_tier:'text',acceptance_receipt_id:'uuid'},
  ink_attack_children_v1:{session_id:'uuid',child_id:'uuid',root_id:'uuid',target_participant_id:'uuid',target_epoch:'bigint',state:'text',warning_event_seq:'bigint'},
  ink_consumptions_v1:{session_id:'uuid',consumption_id:'uuid',receipt_id:'uuid',root_id:'uuid',grant_id:'uuid',kind:'text',unit_index:'smallint',amount:'smallint'},
  ink_moves_v1:{session_id:'uuid',actor_participant_id:'uuid',actor_epoch:'bigint'},
};
const columnValues=Object.entries(columns).flatMap(([table,names])=>Object.entries(names).map(([name,type])=>`(${q(table)},${q(name)},${q(type)})`)).join(',\n');

export function scenarioSetup({f,at,kind}) {
  const e=process.env;
  assert.deepEqual([e.GITHUB_ACTIONS,e.GITHUB_EVENT_NAME,e.GITHUB_REPOSITORY,e.GITHUB_REF,e.LOAD_DB,e.S5_ROULETTE_LIGHT],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','78','parity']);
  assert.ok(scenarioKinds.includes(kind),'Unknown roulette fixture scenario');
  assert.ok(UUID.test(f.room)&&UUID.test(f.session));
  assert.equal(f.users.length,8);assert.ok(f.users.every(u=>UUID.test(u.id)));
  assert.equal(new Set(f.users.map(u=>u.id)).size,8);
  assert.equal(f.held[0].item,'roulette');assert.ok(UUID.test(f.held[0].id));
  assert.ok(typeof at==='string' && /^\d{4}-\d{2}-\d{2}[T ]/.test(at) && Number.isFinite(Date.parse(at)),'Use a literal timestamptz string');
  // Preserve sub-millisecond precision from PostgreSQL; do not round with Date.
  const ids=Object.fromEntries(['receipt','grant','right','effect','attackReceipt','attackGrant','root','child','consumption','attackConsumption']
    .map(name=>[name,q(id(f.session,kind,name))+'::uuid']));
  const literalSession=q(f.session)+'::uuid';
  const protection=['protection-active','protection-expired','protection-due-ink'].includes(kind);
  const protectionAt=kind==='protection-expired'?"v_at-interval '9 seconds'":"v_at-interval '1 second'";
  const effect=['active-stun','active-censor'].includes(kind);
  const attack=['pending-future-ink','pending-due-ink','protection-due-ink'].includes(kind);
  const actorArray=`ARRAY[${f.users.map(u=>q(u.id)+'::uuid').sort().join(',')}]`;
  const receipt=(receipt,actor,operation,when)=>`
    v_payload:=jsonb_build_object('operation',${q(operation)},'payload',jsonb_build_object('fixtureOnly',true,'case',${q(kind)}));
    INSERT INTO ink_product_engine.ink_receipts_v1(session_id,receipt_id,principal_scope,principal_id,request_id,
      operation,canonical_payload,payload_fingerprint,binding_digest,authority_received_at,outcome_code,private_response,committed_at)
    VALUES(v_session,${receipt},'player',${actor}.user_id,${receipt},${q(operation)},v_payload,
      sha256(convert_to(v_payload::text,'UTF8')),s.policy_digest,${when},'FIXTURE_PREPARED',
      jsonb_build_object('ok',true,'code','FIXTURE_PREPARED','fixtureOnly',true),${when});`;
  return `DO $roulette_case$
DECLARE
  v_session uuid:=${literalSession};
  v_at timestamptz:=${q(at)}::timestamptz;
  m ink_product_engine.ink_members_v1;
  source_actor ink_product_engine.ink_members_v1;
  s ink_product_engine.ink_sessions_v1;
  v_payload jsonb;
  v_warning interval;
  v_accepted timestamptz;
  v_due timestamptz;
  v_target_seq bigint;
  v_exits text[];
  v_removed bigint;
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR current_setting('server_version')<>'17.6'
     OR current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
     OR current_user NOT IN ('postgres','supabase_admin')
     OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
     OR current_setting('session_replication_role')<>'origin'
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>78
     OR (SELECT count(*) FROM ink_product.rooms)<>1
     OR (SELECT count(*) FROM ink_product_engine.ink_sessions_v1)<>1
     OR NOT EXISTS (SELECT FROM ink_product.rooms WHERE id=${q(f.room)}::uuid AND session_id=v_session
       AND phase='playing' AND ink_product.is_next_v1(id))
  THEN RAISE EXCEPTION 'ROULETTE_CASE_LOCAL_FIXTURE_REQUIRED'; END IF;
  IF EXISTS (
    SELECT FROM (VALUES ${columnValues}) AS expected(table_name,column_name,type_name)
    LEFT JOIN pg_class c ON c.relnamespace='ink_product_engine'::regnamespace AND c.relname=expected.table_name
    LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname=expected.column_name AND a.attnum>0 AND NOT a.attisdropped
    WHERE a.attnum IS NULL OR format_type(a.atttypid,a.atttypmod) IS DISTINCT FROM expected.type_name
  ) THEN RAISE EXCEPTION 'ROULETTE_CASE_SOURCE_COLUMNS_CHANGED'; END IF;
  IF (SELECT array_agg(user_id ORDER BY user_id) FROM ink_product_engine.ink_members_v1
      WHERE session_id=v_session AND member_role='player' AND player_status='playing') IS DISTINCT FROM ${actorArray}
  THEN RAISE EXCEPTION 'ROULETTE_CASE_ACTOR_SCOPE'; END IF;
  SELECT * INTO STRICT s FROM ink_product_engine.ink_sessions_v1 WHERE session_id=v_session FOR UPDATE;
  SELECT * INTO STRICT m FROM ink_product_engine.ink_members_v1 WHERE session_id=v_session AND user_id=${q(f.users[0].id)}::uuid;
  SELECT * INTO STRICT source_actor FROM ink_product_engine.ink_members_v1 WHERE session_id=v_session AND user_id=${q(f.users[1].id)}::uuid;
  IF NOT isfinite(v_at) OR v_at<=s.started_at+interval '10 seconds'
     OR EXISTS (SELECT FROM ink_product_engine.ink_receipts_v1 WHERE session_id=v_session AND authority_received_at>v_at)
     OR m.current_ink_effect_id IS NOT NULL
     OR EXISTS (SELECT FROM ink_product_engine.ink_s4_effects_v1 WHERE session_id=v_session)
     OR EXISTS (SELECT FROM ink_product_engine.ink_attack_roots_v1 WHERE session_id=v_session)
     OR EXISTS (SELECT FROM ink_product_engine.ink_rights_v1 WHERE session_id=v_session AND kind='protection')
     OR NOT EXISTS (SELECT FROM ink_product_engine.ink_grants_v1 WHERE session_id=v_session AND grant_id=${q(f.held[0].id)}::uuid
       AND owner_participant_id=m.participant_id AND owner_epoch=m.owner_epoch AND item_id='roulette'
       AND base_tier='enhanced' AND consumed_at IS NULL)
  THEN RAISE EXCEPTION 'ROULETTE_CASE_BASELINE_OR_TIME_DRIFT'; END IF;
  ${kind==='no-history'?`
  DELETE FROM ink_product_engine.ink_moves_v1 WHERE session_id=v_session AND actor_participant_id=m.participant_id AND actor_epoch=m.owner_epoch;
  GET DIAGNOSTICS v_removed=ROW_COUNT;
  IF v_removed=0 THEN RAISE EXCEPTION 'ROULETTE_CASE_EXPECTED_HISTORY'; END IF;
  UPDATE ink_product_engine.ink_members_v1 SET progress_version=0,move_count=0
    WHERE session_id=v_session AND participant_id=m.participant_id AND owner_epoch=m.owner_epoch;
  `:''}
  ${protection?`
  ${receipt(ids.receipt,'m','protect',protectionAt)}
  INSERT INTO ink_product_engine.ink_grants_v1(session_id,grant_id,owner_participant_id,owner_epoch,item_id,base_tier,
    slot_index,granted_at,consumed_at,consumed_receipt_id,source_round)
  VALUES(v_session,${ids.grant},m.participant_id,m.owner_epoch,'shield','normal',NULL,
    (${protectionAt})-interval '1 second',${protectionAt},${ids.receipt},NULL);
  INSERT INTO ink_product_engine.ink_consumptions_v1(session_id,consumption_id,receipt_id,grant_id,kind,unit_index,amount)
  VALUES(v_session,${ids.consumption},${ids.receipt},${ids.grant},'grant',1,1);
  INSERT INTO ink_product_engine.ink_rights_v1(session_id,right_id,owner_participant_id,owner_epoch,kind,source_grant_id,
    right_version,installed_at,expires_at,remaining_charges)
  VALUES(v_session,${ids.right},m.participant_id,m.owner_epoch,'protection',${ids.grant},1,
    ${protectionAt},(${protectionAt})+interval '8 seconds',1);
  `:''}
  ${effect?`
  ${receipt(ids.receipt,'source_actor',kind==='active-stun'?'trap_install':'censor',"v_at-interval '1 second'")}
  ${kind==='active-censor'?`
  SELECT ARRAY(SELECT x.destination FROM ink_product.course_exits(v_session,m.current_page_id,m.current_revision_id) AS x(destination)
    ORDER BY x.destination LIMIT 2) INTO v_exits;
  IF cardinality(v_exits)=0 THEN RAISE EXCEPTION 'ROULETTE_CASE_CENSOR_EXITS_MISSING'; END IF;
  `:''}
  INSERT INTO ink_product_engine.ink_s4_effects_v1(session_id,effect_id,participant_id,owner_epoch,kind,starts_at,expires_at,
    progress_version,page_id,revision_id,payload,opened_receipt_id)
  VALUES(v_session,${ids.effect},m.participant_id,m.owner_epoch,${q(kind==='active-stun'?'stun':'censor')},
    v_at-interval '500 milliseconds',v_at+interval '8 seconds',
    ${kind==='active-stun'?"NULL,NULL,NULL,jsonb_build_object('source','fixture_only')":
      "m.progress_version,m.current_page_id,m.current_revision_id,jsonb_build_object('phase1',to_jsonb(v_exits),'phase2',to_jsonb(v_exits),'phase2At',v_at+interval '4 seconds','source','fixture_only')"},${ids.receipt});
  `:''}
  ${attack?`
  v_warning:=ink_product_engine.ink_s5_warning_window_v1(v_session);
  IF v_warning NOT IN (interval '1500 milliseconds',interval '2000 milliseconds')
  THEN RAISE EXCEPTION 'ROULETTE_CASE_WARNING_DRIFT'; END IF;
  v_accepted:=v_at${kind==='pending-future-ink'?'-v_warning/2':"-v_warning-interval '250 milliseconds'"};
  v_due:=v_accepted+v_warning;
  ${receipt(ids.attackReceipt,'source_actor','attack','v_accepted')}
  INSERT INTO ink_product_engine.ink_grants_v1(session_id,grant_id,owner_participant_id,owner_epoch,item_id,base_tier,
    slot_index,granted_at,consumed_at,consumed_receipt_id,source_round)
  VALUES(v_session,${ids.attackGrant},source_actor.participant_id,source_actor.owner_epoch,'ink','normal',NULL,
    v_accepted-interval '1 second',v_accepted,${ids.attackReceipt},NULL);
  INSERT INTO ink_product_engine.ink_attack_roots_v1(session_id,root_id,source_participant_id,source_epoch,grant_id,
    acceptance_seq,accepted_at,due_at,base_tier,effective_tier,acceptance_receipt_id)
  VALUES(v_session,${ids.root},source_actor.participant_id,source_actor.owner_epoch,${ids.attackGrant},
    s.next_acceptance_seq,v_accepted,v_due,'normal','normal',${ids.attackReceipt});
  UPDATE ink_product_engine.ink_sessions_v1 SET next_acceptance_seq=next_acceptance_seq+1 WHERE session_id=v_session;
  INSERT INTO ink_product_engine.ink_consumptions_v1(session_id,consumption_id,receipt_id,root_id,grant_id,kind,unit_index,amount)
  VALUES(v_session,${ids.attackConsumption},${ids.attackReceipt},${ids.root},${ids.attackGrant},'grant',1,1);
  UPDATE ink_product_engine.ink_members_v1 SET recipient_event_seq=recipient_event_seq+1
    WHERE session_id=v_session AND participant_id=m.participant_id RETURNING recipient_event_seq INTO STRICT v_target_seq;
  INSERT INTO ink_product_engine.ink_attack_children_v1(session_id,child_id,root_id,target_participant_id,target_epoch,state,warning_event_seq)
  VALUES(v_session,${ids.child},${ids.root},m.participant_id,m.owner_epoch,'pending',v_target_seq);
  `:''}
END
$roulette_case$;`;
}
