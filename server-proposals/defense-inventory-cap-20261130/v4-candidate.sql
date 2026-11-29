-- Review candidate: apply only in a disposable database until separately approved.
-- The caller owns the transaction. Existing grants and pending cards are untouched.
-- Public room locks/receipts remain the authority for all acquisition paths.

create function duel_v4.defense_held(p_room uuid,p_actor uuid,p_except uuid default null)
returns boolean language sql stable set search_path='' as $$
  select exists(select from duel_v4.grants g
    where (g.room_id,g.user_id)=(p_room,p_actor) and g.consumed_at is null
      and g.slot in (1,2) and g.id is distinct from p_except
      and g.item_id in ('parry','shield','correction'))
$$;

create function duel_v4.can_receive_item(p_room uuid,p_actor uuid,p_item text,p_except uuid default null)
returns boolean language sql stable set search_path='' as $$
  select p_item not in ('parry','shield','correction')
    or not duel_v4.defense_held(p_room,p_actor,p_except)
$$;

create function duel_v4.reward_draw_for(p_room uuid,p_actor uuid,weakened boolean,excluded text default null)
returns text language plpgsql volatile set search_path='' as $$
declare roll integer; category integer; pool text[];
  blocked boolean:=duel_v4.defense_held(p_room,p_actor)
    or coalesce(excluded in ('parry','shield','correction'),false);
begin
  -- Retain relative category weights when the defense category is ineligible.
  -- With no defense restriction, use the established draw without changing it.
  if not blocked then return duel_v4.reward_draw(weakened,excluded); end if;
  roll:=floor(random()*(case when weakened then 2 else 75 end));
  category:=case when weakened then case roll when 0 then 0 else 2 end
    when roll<25 then 0 when roll<50 then 2 when roll<60 then 3 else 4 end;
  pool:=case category when 0 then array['ink','censor','trap','lost_link']
    when 2 then array['bookmark','undo','search','link_index']
    when 3 then array['thunder','thief','roulette','cannon']
    else array['enhancement','weakening'] end;
  if excluded is not null then pool:=array_remove(pool,excluded); end if;
  return pool[1+floor(random()*cardinality(pool))::integer];
end $$;

revoke all on function duel_v4.defense_held(uuid,uuid,uuid),
  duel_v4.can_receive_item(uuid,uuid,text,uuid),duel_v4.reward_draw_for(uuid,uuid,boolean,text)
  from public,anon,authenticated,service_role;

-- Fail closed if any expected acquisition boundary has changed. Replacing the
-- existing definition preserves its identity, owner, ACL and execution settings.
create function pg_temp.defense_cap_v4_patch(target regprocedure,needle text,replacement text)
returns void language plpgsql set search_path='' as $$
declare definition text:=pg_get_functiondef(target); before_security jsonb; after_security jsonb;
begin
  if strpos(definition,chr(13)||chr(10))>0 then
    needle:=replace(needle,chr(10),chr(13)||chr(10));
    replacement:=replace(replacement,chr(10),chr(13)||chr(10));
  end if;
  if length(definition)-length(replace(definition,needle,''))<>length(needle) then
    raise exception 'DEFENSE_CAP_UNEXPECTED_DEFINITION: %',target;
  end if;
  select jsonb_build_object('owner',proowner,'acl',proacl,'definer',prosecdef,
    'config',proconfig,'volatility',provolatile,'parallel',proparallel)
    into before_security from pg_proc where oid=target;
  execute replace(definition,needle,replacement);
  select jsonb_build_object('owner',proowner,'acl',proacl,'definer',prosecdef,
    'config',proconfig,'volatility',provolatile,'parallel',proparallel)
    into after_security from pg_proc where oid=target;
  if before_security is distinct from after_security then
    raise exception 'DEFENSE_CAP_SECURITY_CHANGED: %',target;
  end if;
end $$;

select pg_temp.defense_cap_v4_patch('duel_v4.supply(duel_v4.rooms,timestamptz)',
  $old$from duel_v4.catalog where review_enabled order by gen_random_uuid() limit 1$old$,
  $new$from duel_v4.catalog where review_enabled
      and duel_v4.can_receive_item(room.id,owner.user_id,item_id)
      order by gen_random_uuid() limit 1$new$);

select pg_temp.defense_cap_v4_patch('duel_v4.activate_base(duel_v4.rooms,duel_v4.members,uuid,uuid,jsonb,timestamptz)',
  $old$and other.consumed_at is null and (tier='normal' or duel_v4.tier(other)=tier) order by gen_random_uuid() limit 1$old$,
  $new$and other.consumed_at is null and (tier='normal' or duel_v4.tier(other)=tier)
        and duel_v4.can_receive_item(room.id,member.user_id,other.item_id)
        order by gen_random_uuid() limit 1$new$);

select pg_temp.defense_cap_v4_patch('duel_v4.activate_with_rewards(duel_v4.rooms,duel_v4.members,uuid,uuid,jsonb,timestamptz)',
  $old$first_item:=duel_v4.reward_draw(tier='weakened');$old$,
  $new$first_item:=duel_v4.reward_draw_for(room.id,member.user_id,tier='weakened');$new$);
select pg_temp.defense_cap_v4_patch('duel_v4.activate_with_rewards(duel_v4.rooms,duel_v4.members,uuid,uuid,jsonb,timestamptz)',
  $old$duel_v4.reward_draw(tier='weakened',first_item)$old$,
  $new$duel_v4.reward_draw_for(room.id,member.user_id,tier='weakened',first_item)$new$);

select pg_temp.defense_cap_v4_patch('duel_v4.resolve_attack(duel_v4.attacks,uuid,text,timestamptz,boolean)',
  $old$array[duel_v4.reward_draw(false)]$old$,
  $new$array[duel_v4.reward_draw_for(a.room_id,destination,false)]$new$);
select pg_temp.defense_cap_v4_patch('duel_v4.trip_trap(duel_v4.rooms,duel_v4.members,text,timestamptz)',
  $old$array[duel_v4.reward_draw(false)]$old$,
  $new$array[duel_v4.reward_draw_for(room.id,member.user_id,false)]$new$);

select pg_temp.defense_cap_v4_patch('duel_v4.deliver_reward(duel_v4.reward_candidates,smallint,timestamptz)',
  $old$begin
  insert into duel_v4.grants$old$,
  $new$begin
  if not duel_v4.can_receive_item(candidate.room_id,candidate.user_id,candidate.item_id) then
    raise check_violation using message='DEFENSE_LIMIT_REACHED';
  end if;
  insert into duel_v4.grants$new$);
select pg_temp.defense_cap_v4_patch('duel_v4.offer_rewards(uuid,uuid,uuid,text[],text,timestamptz)',
  $old$exit when slot is null or candidate.id is null;$old$,
  $new$exit when slot is null or candidate.id is null;
    -- A disclosed FIFO head stays unchanged until explicit replacement/discard.
    exit when not duel_v4.can_receive_item(p_room,p_actor,candidate.item_id);$new$);

select pg_temp.defense_cap_v4_patch('public.resolve_duel_v4_reward(uuid,uuid,uuid,boolean,uuid,text)',
  $old$      update duel_v4.grants g set consumed_at=at_time,consumed_request=p_request
      where g.id=p_replace and (g.room_id,g.user_id)=(p_room,actor) and g.consumed_at is null
      returning g.slot into slot;$old$,
  $new$      select g.slot into slot from duel_v4.grants g
      where g.id=p_replace and (g.room_id,g.user_id)=(p_room,actor) and g.consumed_at is null;$new$);
select pg_temp.defense_cap_v4_patch('public.resolve_duel_v4_reward(uuid,uuid,uuid,boolean,uuid,text)',
  $old$    else
      granted:=duel_v4.deliver_reward(candidate,slot,at_time);$old$,
  $new$    elsif not duel_v4.can_receive_item(p_room,actor,candidate.item_id,p_replace) then
      reply:=jsonb_build_object('ok',false,'code','DEFENSE_LIMIT_REACHED');
    else
      if p_replace is not null then
        update duel_v4.grants set consumed_at=at_time,consumed_request=p_request where id=p_replace;
      end if;
      granted:=duel_v4.deliver_reward(candidate,slot,at_time);$new$);

select pg_temp.defense_cap_v4_patch('duel_v4.project(duel_v4.rooms,uuid,timestamptz)',
  $old$'linkIndex',duel_v4.link_index_state(room,actor,at_time),$old$,
  $new$'inventoryPolicy','defense-cap-v1',
    'linkIndex',duel_v4.link_index_state(room,actor,at_time),$new$);

drop function pg_temp.defense_cap_v4_patch(regprocedure,text,text);
