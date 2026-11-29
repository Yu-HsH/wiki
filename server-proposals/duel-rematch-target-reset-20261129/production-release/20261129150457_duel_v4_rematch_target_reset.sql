-- Approved PR72 rematch target reset. Source d31ba7557d21126d422976e1052ef4e62a8d9cfa.
-- The nested candidate is byte-identical to the isolated CI-tested SQL.
-- One atomic statement: exact source/security checks, candidate, exact postconditions.
do $pr72_production_release$
declare
  target regprocedure := 'duel_v4.run_command(duel_v4.rooms,duel_v4.members,uuid,text,jsonb,timestamp with time zone)'::regprocedure;
  original_definition text := pg_get_functiondef(target);
  expected_definition text;
  original_security jsonb;
  final_security jsonb;
  other_functions_before text;
  other_functions_after text;
begin
  perform set_config('lock_timeout','5s',true);
  perform set_config('statement_timeout','60s',true);
  if (select count(*) from supabase_migrations.schema_migrations) <> 75
     or (select max(version) from supabase_migrations.schema_migrations) <> '20261128075609' then
    raise exception 'PR72_UNEXPECTED_MIGRATION_BASELINE';
  end if;
  if encode(sha256(convert_to(original_definition,'UTF8')),'hex') <> 'c577cd5fc56ddb1f3e426fc714aafeb4a7af7973a5648c8f2ba7840008a8edc9' then
    raise exception 'PR72_UNEXPECTED_FUNCTION_SHA256';
  end if;
  select jsonb_build_object('owner',pg_get_userbyid(proowner),'acl',proacl::text,'definer',prosecdef,
    'config',proconfig,'volatility',provolatile::text,'parallel',proparallel::text)
  into original_security from pg_proc where oid=target;
  if original_security is distinct from jsonb_build_object(
      'owner','postgres','acl','{postgres=X/postgres}','definer',false,
      'config',jsonb_build_array('search_path=""'),'volatility','v','parallel','u') then
    raise exception 'PR72_UNEXPECTED_FUNCTION_SECURITY';
  end if;
  select encode(sha256(convert_to(string_agg(jsonb_build_object('identity',p.oid::regprocedure::text,'definition',pg_get_functiondef(p.oid),'owner',pg_get_userbyid(p.proowner),'acl',p.proacl,'definer',p.prosecdef,'config',p.proconfig,'volatility',p.provolatile,'parallel',p.proparallel)::text,E'\n' order by p.oid::regprocedure::text),'UTF8')),'hex')
  into other_functions_before from pg_proc p join pg_namespace n on p.pronamespace=n.oid
  where n.nspname in ('public','duel_v4','ink_product') and p.prokind='f' and p.oid<>target;
  expected_definition := replace(original_definition,
    'insert into duel_v4.rooms(host_id,creation_request,replay_of,target_id) values(actor,request,room.id,room.target_id)',
    'insert into duel_v4.rooms(host_id,creation_request,replay_of) values(actor,request,room.id)');
  execute $pr72_verified_candidate$-- REVIEW CANDIDATE ONLY. Apply to a disposable local database for verification.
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
$pr72_verified_candidate$;
  if pg_get_functiondef(target) is distinct from expected_definition
     or encode(sha256(convert_to(pg_get_functiondef(target),'UTF8')),'hex') <> 'd8df2a7fc4c7ddf122a25a47456897f91961026dc1f2965edbaf89b0f6fe5f73' then
    raise exception 'PR72_UNEXPECTED_RESULT_SHA256';
  end if;
  select jsonb_build_object('owner',pg_get_userbyid(proowner),'acl',proacl::text,'definer',prosecdef,
    'config',proconfig,'volatility',provolatile::text,'parallel',proparallel::text)
  into final_security from pg_proc where oid=target;
  if final_security is distinct from original_security then
    raise exception 'PR72_FUNCTION_SECURITY_CHANGED';
  end if;
  select encode(sha256(convert_to(string_agg(jsonb_build_object('identity',p.oid::regprocedure::text,'definition',pg_get_functiondef(p.oid),'owner',pg_get_userbyid(p.proowner),'acl',p.proacl,'definer',p.prosecdef,'config',p.proconfig,'volatility',p.provolatile,'parallel',p.proparallel)::text,E'\n' order by p.oid::regprocedure::text),'UTF8')),'hex')
  into other_functions_after from pg_proc p join pg_namespace n on p.pronamespace=n.oid
  where n.nspname in ('public','duel_v4','ink_product') and p.prokind='f' and p.oid<>target;
  if other_functions_after is distinct from other_functions_before then
    raise exception 'PR72_OTHER_FUNCTION_CHANGED';
  end if;
end
$pr72_production_release$;
