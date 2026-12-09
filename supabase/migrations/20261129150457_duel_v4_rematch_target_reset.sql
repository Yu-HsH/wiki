-- Recreated on a disposable clone from the existing approved PR72 migration 76 candidate.
-- Preserve the production migration version 20261129150457; never run on linked production.
-- Historical approved migration 76: already applied to production on 2026-11-30.
-- Fresh duel-v4 rematches must ask for a new target. Existing waiting rematches,
-- source matches, result projections and XP are intentionally not rewritten.
-- The public action wrapper continues to own membership, room locking and
-- request replay; only the newly-created rematch INSERT changes.
do $rematch_target_reset$
declare
  target regprocedure := 'duel_v4.run_command(duel_v4.rooms,duel_v4.members,uuid,text,jsonb,timestamp with time zone)'::regprocedure;
  definition text := pg_get_functiondef(target);
  old_insert text := 'insert into duel_v4.rooms(host_id,creation_request,replay_of,target_id) values(actor,request,room.id,room.target_id)';
  new_insert text := 'insert into duel_v4.rooms(host_id,creation_request,replay_of) values(actor,request,room.id)';
  before_security jsonb;
  after_security jsonb;
begin
  if length(definition)-length(replace(definition,old_insert,'')) <> length(old_insert) then
    raise exception 'DUEL_REMATCH_TARGET_RESET_UNEXPECTED_DEFINITION';
  end if;
  select jsonb_build_object('owner',proowner,'acl',proacl,'definer',prosecdef,
    'config',proconfig,'volatility',provolatile,'parallel',proparallel)
  into before_security from pg_proc where oid=target;
  if (before_security->>'definer')::boolean then
    raise exception 'DUEL_REMATCH_TARGET_RESET_UNEXPECTED_SECURITY';
  end if;
  execute replace(definition,old_insert,new_insert);
  select jsonb_build_object('owner',proowner,'acl',proacl,'definer',prosecdef,
    'config',proconfig,'volatility',provolatile,'parallel',proparallel)
  into after_security from pg_proc where oid=target;
  if after_security is distinct from before_security then
    raise exception 'DUEL_REMATCH_TARGET_RESET_SECURITY_CHANGED';
  end if;
end
$rematch_target_reset$;
