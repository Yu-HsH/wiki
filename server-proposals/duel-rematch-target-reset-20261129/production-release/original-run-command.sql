CREATE OR REPLACE FUNCTION duel_v4.run_command(room duel_v4.rooms, member duel_v4.members, request uuid, operation text, input jsonb, at_time timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  actor uuid:=member.user_id;
  opponent uuid;
  destination uuid;
  result_room uuid;
  next_room uuid;
  next_code text;
  projected_start text;
  projected_page text;
  projected_revision text;
  result text;
  trap_result text;
begin
  select m.user_id into opponent from duel_v4.members m where m.room_id=room.id and m.user_id<>actor;
  if operation='rematch' then
    if room.finished_at is null or not duel_v4.can_enter(actor) then
      raise check_violation using message='REMATCH_NOT_AVAILABLE';
    end if;
    select n.id,n.code into next_room,next_code from duel_v4.rooms n where n.replay_of=room.id;
    if next_room is null then
      insert into duel_v4.rooms(host_id,creation_request,replay_of,target_id) values(actor,request,room.id,room.target_id)
      returning id,code into next_room,next_code;
      insert into duel_v4.members(room_id,user_id,seat) values(next_room,actor,1);
      perform duel_v4.publish(next_room);
      return jsonb_build_object('ok',true,'code','REMATCH_CREATED','roomId',next_room);
    end if;
    perform public.join_duel_v4_room(next_code);
    return jsonb_build_object('ok',true,'code','REMATCH_JOINED','roomId',next_room);
  end if;

  if operation in ('target','start') then
    if room.started_at is not null or room.host_id<>actor or not duel_v4.can_enter(actor) then
      raise check_violation using message='DUEL_V4_HOST_ENTRY_REQUIRED';
    end if;
    destination:=(input->>'snapshotId')::uuid;
    select s.canonical_title_snapshot,s.page_id,s.revision_id into projected_start,projected_page,projected_revision
    from public.wiki_page_snapshots s where s.id=destination;
    if not found then raise check_violation using message='WIKI_SNAPSHOT_REQUIRED'; end if;
    if operation='target' then
      update duel_v4.rooms set target_id=destination where id=room.id;
      return jsonb_build_object('ok',true,'code','TARGET_SAVED');
    end if;
    if room.target_id is null or opponent is null or not duel_v4.can_enter(opponent) then
      raise check_violation using message='DUEL_V4_START_NOT_READY';
    end if;
    if exists(select from public.wiki_page_snapshots s where id=room.target_id and s.page_id=projected_page) then
      raise check_violation using message='START_EQUALS_TARGET';
    end if;
    -- Separate, non-joinable result projection with no v3 room_players.
    insert into public.game_rooms(room_code,host_user_id,mode,status,use_items,is_public,started_at,game_starts_at,
      duel_start_title,duel_start_page_id,duel_start_revision_id)
    values('V4-'||room.id,actor,'duel','playing',false,false,at_time,at_time,projected_start,projected_page,projected_revision)
    returning id into result_room;
    update duel_v4.rooms set started_at=at_time,start_id=destination,result_room_id=result_room where id=room.id
      returning * into room;
    update duel_v4.members set snapshot_id=destination,path=array[destination],last_seen_at=at_time where room_id=room.id;
    perform duel_v4.supply(room,at_time);
    return jsonb_build_object('ok',true,'code','STARTED');
  end if;

  if room.started_at is null or room.finished_at is not null then
    raise check_violation using message='DUEL_V4_MATCH_NOT_ACTIVE';
  end if;
  if operation in ('move','bookmark') and exists(select from duel_v4.effects e where e.room_id=room.id and e.user_id=actor
    and e.kind in ('stun','cannon_stun','trap_stun') and e.ended_at is null and e.starts_at<=at_time and at_time<e.expires_at) then
    raise check_violation using message='STUNNED';
  end if;
  case operation
    when 'move' then
      if (input->>'fromSnapshotId')::uuid is distinct from member.snapshot_id
        or (input->>'expectedProgressVersion')::bigint is distinct from member.progress_version then
        raise check_violation using message='STALE_PAGE';
      end if;
      select s.id into destination from public.wiki_snapshot_links l
        join public.wiki_page_snapshots s on s.page_id=l.target_page_id
        where l.snapshot_id=member.snapshot_id and s.id=(input->>'snapshotId')::uuid
          and (l.target_revision_id is null or l.target_revision_id=s.revision_id);
      if not found or destination=member.snapshot_id then raise check_violation using message='INVALID_WIKI_LINK'; end if;
      select page_id into projected_page from public.wiki_page_snapshots where id=destination;
      if duel_v4.exit_blocked(room.id,actor,projected_page,at_time) then
        raise check_violation using message='LINK_CENSORED';
      end if;
      trap_result:=duel_v4.trip_trap(room,member,projected_page,at_time);
      if trap_result in ('sealed','stopped') then
        return jsonb_build_object('ok',true,'code','TRAP_STOPPED');
      end if;
      perform duel_v4.move(room,member,destination,'link',request,at_time);
      if trap_result='arrival' then
        if not exists(select from duel_v4.rooms r where r.id=room.id and r.finished_at is not null) then
          insert into duel_v4.effects(room_id,user_id,kind,tier,starts_at,expires_at)
          values(room.id,actor,'trap_stun','weakened',at_time,at_time+interval '1 second');
        end if;
        result:='TRAP_ARRIVAL';
      else
        result:='MOVED';
      end if;
    when 'bookmark' then
      if member.bookmark_uses<1 or member.bookmarked_id=member.snapshot_id or member.bookmark_expires_at<=at_time then
        raise check_violation using message='BOOKMARK_NOT_AVAILABLE';
      end if;
      perform duel_v4.move(room,member,member.bookmarked_id,'bookmark',request,at_time);
      result:='BOOKMARK_RETURNED';
    when 'item' then
      result:=duel_v4.activate(room,member,opponent,request,input,at_time);
    when 'forfeit' then
      perform duel_v4.finish(room,opponent,'forfeit',at_time);
      result:='FORFEITED';
    else
      raise check_violation using message='UNKNOWN_DUEL_V4_COMMAND';
  end case;
  return jsonb_build_object('ok',true,'code',result);
end $function$
