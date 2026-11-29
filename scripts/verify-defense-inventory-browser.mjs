// Real authenticated reward clicks. Synthetic local fixture writes only prepare
// the bag/card; all claims and discards use the application's public RPC path.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";

async function choices({mode,page,stage,read,directory,waitFor}){
 const captures=[];
 const prepare=async(items,reward)=>{
  const seeded=await stage(items,reward);
  await page.reload({waitUntil:"domcontentloaded"});
  const controls=page.getByTestId("item-reward-actions");
  await controls.waitFor({state:"visible",timeout:12000});
  const state=await read();assert.equal(state.inventoryPolicy,"defense-cap-v1");
  return {seeded,controls};
 };
 let {seeded,controls}=await prepare(["parry"],"shield");
 assert.equal(await controls.locator('[data-reward-action="claim"]').isDisabled(),true,"Empty slot cannot receive another defense");
 const replace=controls.locator(`[data-replace-grant-id="${seeded[0]}"]`);
 assert.equal(await replace.isEnabled(),true,"The held defense can be explicitly replaced even with an empty slot");
 await page.screenshot({path:path.join(directory,`${mode}-defense-empty-slot-replace.png`),animations:"disabled"});
 await replace.click();
 await waitFor(async()=>{const inv=(await read()).inventory.filter(Boolean);return inv.some(g=>g.itemId==="shield")&&!inv.some(g=>(g.id??g.grantId)===seeded[0]);},mode+" actual defense replacement");
 captures.push({case:"empty-slot",disabledClaim:true,actualReplacement:true});
 await page.reload({waitUntil:"domcontentloaded"});
 assert.ok((await read()).inventory.filter(Boolean).some(g=>g.itemId==="shield"),"F5 preserves received card");

 ({seeded,controls}=await prepare(["parry","correction"],"shield"));
 assert.equal(await controls.locator('[data-reward-action="replace"]').count(),2);
 for(const id of seeded)assert.equal(await controls.locator(`[data-replace-grant-id="${id}"]`).isDisabled(),true,"Legacy excess cannot be perpetuated by replacing one defense");
 await page.screenshot({path:path.join(directory,`${mode}-defense-legacy-excess.png`),animations:"disabled"});
 await controls.locator('[data-reward-action="discard"]').click();
 await waitFor(async()=>await page.getByTestId("item-reward-actions").count()===0,mode+" conflicting reward discard");
 assert.deepEqual((await read()).inventory.filter(Boolean).map(g=>g.id??g.grantId).sort(),[...seeded].sort(),"Discard preserves both previously owned cards");
 captures.push({case:"legacy-excess",bothReplacementsDisabled:true,actualDiscardPreservesCards:true});

 ({seeded,controls}=await prepare(["parry","ink"],"correction"));
 assert.equal(await controls.locator(`[data-replace-grant-id="${seeded[1]}"]`).isDisabled(),true,"Nondefense replacement cannot create a second defense");
 const legal=controls.locator(`[data-replace-grant-id="${seeded[0]}"]`);assert.equal(await legal.isEnabled(),true);await legal.click();
 await waitFor(async()=>{const inv=(await read()).inventory.filter(Boolean);return inv.some(g=>g.itemId==="correction")&&inv.some(g=>(g.id??g.grantId)===seeded[1]);},mode+" actual eligible replacement");
 captures.push({case:"mixed-bag",nondefenseReplacementDisabled:true,actualDefenseReplacement:true});
 fs.writeFileSync(path.join(directory,`${mode}-defense-rewards.json`),JSON.stringify({status:"passed",completedAt:new Date().toISOString(),cases:captures},null,2)+"\n");
}

export async function verifyV4DefenseRewards({room,agent,sql,rpc,directory,waitFor}){
 const who=agent.user.id;
 const stage=(items,reward)=>{
  const ids=items.map(()=>randomUUID()),offer=randomUUID();
  sql(`begin;update duel_v4.grants set consumed_at=clock_timestamp(),consumed_request=gen_random_uuid()
   where room_id=${quote(room)} and user_id=${quote(who)} and consumed_at is null;
   update duel_v4.reward_candidates set resolved_at=clock_timestamp() where room_id=${quote(room)} and user_id=${quote(who)} and resolved_at is null;
   update duel_v4.rooms set started_at=clock_timestamp()-make_interval(secs=>case when supply_round=0 then 3 else 23+(supply_round-1)*25 end::integer) where id=${quote(room)};
   insert into duel_v4.grants(id,room_id,user_id,slot,item_id,base_tier,granted_at) values
   ${items.map((item,i)=>`(${quote(ids[i])},${quote(room)},${quote(who)},${i+1},${quote(item)},'normal',clock_timestamp())`).join(",")};
   ${reward?`insert into duel_v4.reward_candidates(room_id,user_id,origin,ordinal,item_id,tier,offered_at)
   values(${quote(room)},${quote(who)},${quote(offer)},1,${quote(reward)},'enhanced',clock_timestamp());`:""}commit;`);
  return ids;
 };
 await choices({mode:"v4",page:agent.page,stage,read:()=>rpc(agent.user,"get_duel_v4_state",{p_room:room}),directory,waitFor});
 stage(["ink"],null);
}

export async function verifyS5DefenseRewards({room,session,agent,binding,sql,engineSql,rpc,directory,waitFor}){
 const args={p_room:room,p_session:session,p_binding:binding};
 const read=async()=>(await rpc(agent.user,"get_group_items_product_state_v1",args)).body;
 const own=(await read()).self;
 const stage=(items,reward)=>{
  const ids=items.map(()=>randomUUID()),receipt=randomUUID(),candidate=randomUUID();
  engineSql(`do $fixture$declare m ink_product_engine.ink_members_v1;g ink_product_engine.ink_grants_v1;at_time timestamptz:=clock_timestamp();last_round bigint;begin
   select * into strict m from ink_product_engine.ink_members_v1 where session_id=${quote(session)} and participant_id=${quote(own.participantId)};
   select coalesce(max(closed_through_round),0) into last_round from ink_product_engine.ink_supply_rounds_v1 where session_id=m.session_id;
   update ink_product_engine.ink_sessions_v1 set started_at=at_time-make_interval(secs=>case when last_round=0 then 3 else 23+(last_round-1)*25 end::integer) where session_id=m.session_id;
   perform ink_product_engine.ink_s3_record_v1(m.session_id,${quote(receipt)},'worker','a3500000-0000-4000-9000-000000000007',${quote(receipt)},'defense_browser_fixture','{}',at_time,jsonb_build_object('ok',true,'code','REVIEW','receiptId',${quote(receipt)}));
   for g in select * from ink_product_engine.ink_grants_v1 where session_id=m.session_id and owner_participant_id=m.participant_id and owner_epoch=m.owner_epoch and consumed_at is null loop
    perform ink_product_engine.ink_s2_spend_grant_v1(g,at_time,${quote(receipt)},null);end loop;
   update ink_product_engine.ink_s5_joker_candidates_v1 set resolved_receipt_id=${quote(receipt)} where session_id=m.session_id and participant_id=m.participant_id and resolved_receipt_id is null;
   update ink_product_engine.ink_s5_phase2_rewards_v1 q set closed_at=at_time,reason='discarded'
    where q.session_id=m.session_id and closed_at is null and exists(select from ink_product_engine.ink_s5_joker_candidates_v1 c where c.session_id=q.session_id and c.candidate_id=q.candidate_id and c.participant_id=m.participant_id);
   ${items.map((item,i)=>`insert into ink_product_engine.ink_grants_v1(session_id,grant_id,owner_participant_id,owner_epoch,item_id,base_tier,slot_index,granted_at)
   values(m.session_id,${quote(ids[i])},m.participant_id,m.owner_epoch,${quote(item)},'normal',${i},at_time);`).join("\n")}
   update ink_product_engine.ink_members_v1 set inventory_version=inventory_version+1 where session_id=m.session_id and participant_id=m.participant_id;
   ${reward?`insert into ink_product_engine.ink_s5_joker_candidates_v1(session_id,offer_id,candidate_id,ordinal,participant_id,owner_epoch,item_id,base_tier,offered_at)
   values(m.session_id,${quote(receipt)},${quote(candidate)},1,m.participant_id,m.owner_epoch,${quote(reward)},'enhanced',at_time);`:""}
   perform ink_product_engine.ink_s2_next_event_v1(m.session_id,m.participant_id);
  end $fixture$;`);
  return ids;
 };
 await choices({mode:"s5",page:agent.page,stage,read,directory,waitFor});
 stage(["undo"],null);
}
