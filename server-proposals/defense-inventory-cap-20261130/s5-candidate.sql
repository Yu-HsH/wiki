-- Review candidate only. Execute in a disposable database until separately approved.
-- Current phase2+ S5 acquisition policy: one unused defense across parry/shield/correction.
-- Existing grants, active effects, instant roulette grants and legacy policies are preserved.
-- The caller must wrap v4-candidate.sql and this file in one transaction.

DO $guard$
BEGIN
 IF current_user<>'postgres' THEN RAISE EXCEPTION 'S5_DEFENSE_MIGRATOR_CONTEXT_REQUIRED';END IF;
 IF to_regprocedure('ink_product_engine.ink_s5_defense_held_v1(ink_product_engine.ink_members_v1,uuid)') IS NOT NULL
 OR to_regprocedure('ink_product_engine.ink_s5_defense_reward_v1(uuid,ink_product_engine.ink_members_v1,uuid,integer,boolean,text)') IS NOT NULL THEN
  RAISE EXCEPTION 'S5_DEFENSE_HELPER_EXISTS';
 END IF;
END $guard$;

CREATE TEMP TABLE _s5_defense_owner_grant ON COMMIT DROP AS
 SELECT inherit_option,set_option FROM pg_auth_members
 WHERE roleid='ink_product_owner'::regrole AND member='postgres'::regrole AND grantor='postgres'::regrole;
GRANT ink_product_owner TO postgres WITH INHERIT TRUE;
GRANT ink_product_owner TO postgres WITH SET TRUE;

CREATE FUNCTION ink_product_engine.ink_s5_defense_held_v1(
 p_member ink_product_engine.ink_members_v1,p_replaced uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT ink_product_engine.ink_s5_phase2_enabled_v1((p_member).session_id) AND EXISTS(
  SELECT FROM ink_product_engine.ink_grants_v1 g
  WHERE (g.session_id,g.owner_participant_id,g.owner_epoch)=
   ((p_member).session_id,(p_member).participant_id,(p_member).owner_epoch)
   AND g.consumed_at IS NULL AND g.slot_index IN(0,1)
   AND g.item_id IN('parry','shield','correction')
   AND g.grant_id IS DISTINCT FROM p_replaced)
$$;
ALTER FUNCTION ink_product_engine.ink_s5_defense_held_v1(ink_product_engine.ink_members_v1,uuid) OWNER TO ink_product_owner;
REVOKE ALL ON FUNCTION ink_product_engine.ink_s5_defense_held_v1(ink_product_engine.ink_members_v1,uuid)
 FROM PUBLIC,anon,authenticated,service_role;

-- A receipt keeps its existing success roll. Only item selection uses the new
-- versioned domain and an eligible category pool. Remaining category weights
-- stay 25:25:10:15 (attack:exploration:risk:modifier); weakened stays 1:1.
-- p_excluded is the first reward, so even an empty bag cannot receive two defenses.
CREATE FUNCTION ink_product_engine.ink_s5_defense_reward_v1(
 p_session uuid,p_member ink_product_engine.ink_members_v1,p_receipt uuid,
 p_ordinal integer,p_weakened boolean,p_excluded text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE blocked boolean;roll integer;category integer;pool text[];domain text;
BEGIN
 IF NOT ink_product_engine.ink_s5_phase2_enabled_v1(p_session) THEN
  RETURN ink_product_engine.ink_s5_phase1_reward_after_v1(p_session,p_receipt,p_ordinal,p_weakened,p_excluded);
 END IF;
 IF p_member.session_id IS DISTINCT FROM p_session OR p_ordinal NOT IN(1,2)
 OR p_receipt IS NULL OR p_weakened IS NULL THEN RAISE EXCEPTION 'INVALID_REWARD_CONTEXT';END IF;
 blocked:=ink_product_engine.ink_s5_defense_held_v1(p_member,NULL)
  OR coalesce(p_excluded IN('parry','shield','correction'),false);
 domain:=jsonb_build_array('defense-cap-v1',p_member.participant_id,p_member.owner_epoch,
  blocked,p_excluded,p_ordinal)::text;
 IF p_weakened THEN
  roll:=ink_product_engine.ink_s5_draw_v1(p_session,p_receipt,domain||':category',CASE WHEN blocked THEN 2 ELSE 3 END);
  category:=CASE WHEN blocked THEN CASE roll WHEN 0 THEN 0 ELSE 2 END ELSE roll END;
 ELSE
  roll:=ink_product_engine.ink_s5_draw_v1(p_session,p_receipt,domain||':category',CASE WHEN blocked THEN 75 ELSE 100 END);
  category:=CASE WHEN blocked THEN
   CASE WHEN roll<25 THEN 0 WHEN roll<50 THEN 2 WHEN roll<60 THEN 3 ELSE 4 END
   ELSE CASE WHEN roll<25 THEN 0 WHEN roll<50 THEN 1 WHEN roll<75 THEN 2 WHEN roll<85 THEN 3 ELSE 4 END END;
 END IF;
 pool:=CASE category WHEN 0 THEN ARRAY['ink','censor','trap','lost_link']
  WHEN 1 THEN ARRAY['parry','shield','correction'] WHEN 2 THEN ARRAY['bookmark','undo','search','link_index']
  WHEN 3 THEN ARRAY['thunder','thief','roulette','cannon'] ELSE ARRAY['enhancement','weakening'] END;
 IF p_excluded IS NOT NULL THEN pool:=array_remove(pool,p_excluded);END IF;
 RETURN pool[1+ink_product_engine.ink_s5_draw_v1(p_session,p_receipt,domain||':item',cardinality(pool))];
END $$;
ALTER FUNCTION ink_product_engine.ink_s5_defense_reward_v1(uuid,ink_product_engine.ink_members_v1,uuid,integer,boolean,text) OWNER TO ink_product_owner;
REVOKE ALL ON FUNCTION ink_product_engine.ink_s5_defense_reward_v1(uuid,ink_product_engine.ink_members_v1,uuid,integer,boolean,text)
 FROM PUBLIC,anon,authenticated,service_role;

-- Every replacement must match one exact reviewed fragment. Keep CRLF bodies
-- byte-preserving outside each fragment and preserve function security attributes.
CREATE FUNCTION pg_temp.s5_defense_patch(p_target regprocedure,p_before text,p_after text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE definition text:=pg_get_functiondef(p_target);needle text;replacement text;security_before jsonb;security_after jsonb;
BEGIN
 needle:=CASE WHEN position(p_before IN definition)>0 THEN p_before ELSE replace(p_before,E'\n',E'\r\n') END;
 replacement:=CASE WHEN needle=p_before THEN p_after ELSE replace(p_after,E'\n',E'\r\n') END;
 IF length(definition)-length(replace(definition,needle,''))<>length(needle) THEN
  RAISE EXCEPTION 'S5_DEFENSE_DEFINITION_DRIFT: %',p_target;END IF;
 SELECT jsonb_build_object('owner',pg_get_userbyid(proowner),'acl',proacl,'definer',prosecdef,
  'config',proconfig,'volatility',provolatile,'parallel',proparallel) INTO security_before FROM pg_proc WHERE oid=p_target;
 IF security_before->>'owner'<>'ink_product_owner' OR (security_before->>'definer')::boolean
 OR security_before->'config' IS DISTINCT FROM jsonb_build_array('search_path=""') THEN
  RAISE EXCEPTION 'S5_DEFENSE_SECURITY_DRIFT: %',p_target;END IF;
 EXECUTE replace(definition,needle,replacement);
 SELECT jsonb_build_object('owner',pg_get_userbyid(proowner),'acl',proacl,'definer',prosecdef,
  'config',proconfig,'volatility',provolatile,'parallel',proparallel) INTO security_after FROM pg_proc WHERE oid=p_target;
 IF security_after IS DISTINCT FROM security_before THEN RAISE EXCEPTION 'S5_DEFENSE_SECURITY_CHANGED: %',p_target;END IF;
END $$;

SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase2_tick_v1(uuid,timestamptz,uuid,boolean)',
 $before$draw:=sha256(cfg.private_rng_seed||convert_to(jsonb_build_array('phase2-natural-v1',p_session,m.participant_id,m.owner_epoch,v_round)::text,'UTF8'));
    draw_id:=md5(encode(draw,'hex'))::uuid;
    item:=ink_product_engine.ink_s5_phase1_reward_v1(p_session,draw_id,1,false);$before$,
 $after$draw:=sha256(cfg.private_rng_seed||convert_to(jsonb_build_array('phase2-natural-defense-cap-v1',p_session,m.participant_id,m.owner_epoch,v_round,ink_product_engine.ink_s5_defense_held_v1(m,NULL))::text,'UTF8'));
    draw_id:=md5(encode(draw,'hex'))::uuid;
    item:=ink_product_engine.ink_s5_defense_reward_v1(p_session,m,draw_id,1,false,NULL);$after$);

-- A trusted draw bypass must also respect the acquisition invariant. This does
-- not run for temporary grants used by roulette automatic effects.
SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s3_supply_latest_v1(uuid,uuid,timestamptz,bigint,bigint[],bigint,text,bytea,bytea,uuid)',
 $before$      v_grant := pg_catalog.gen_random_uuid();$before$,
 $after$      IF p_item IN('parry','shield','correction') AND ink_product_engine.ink_s5_defense_held_v1(v_member,NULL) THEN
        RAISE EXCEPTION 'DEFENSE_LIMIT_REACHED';
      END IF;
      v_grant := pg_catalog.gen_random_uuid();$after$);

SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase1_roulette_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)',
 $before$items:=ARRAY[ink_product_engine.ink_s5_phase1_reward_v1(p_session,p_receipt,1,p_tier='weakened')];
 items:=array_append(items,ink_product_engine.ink_s5_phase1_reward_after_v1(p_session,p_receipt,2,p_tier='weakened',items[1]));$before$,
 $after$items:=ARRAY[ink_product_engine.ink_s5_defense_reward_v1(p_session,p_member,p_receipt,1,p_tier='weakened',NULL)];
 items:=array_append(items,ink_product_engine.ink_s5_defense_reward_v1(p_session,p_member,p_receipt,2,p_tier='weakened',items[1]));$after$);

SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase1_thief_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)',
 $before$  AND g.consumed_at IS NULL AND (p_tier='normal' OR$before$,
 $after$  AND g.consumed_at IS NULL
  AND (g.item_id NOT IN('parry','shield','correction') OR NOT ink_product_engine.ink_s5_defense_held_v1(p_member,NULL))
  AND (p_tier='normal' OR$after$);

SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase1_thief_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)',
 $before$ink_product_engine.ink_s5_draw_v1(p_session,p_receipt,'thief:transfer',cardinality(candidates))$before$,
 $after$ink_product_engine.ink_s5_draw_v1(p_session,p_receipt,CASE WHEN ink_product_engine.ink_s5_phase2_enabled_v1(p_session) THEN 'defense-cap-v1:thief:transfer' ELSE 'thief:transfer' END,cardinality(candidates))$after$);

SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase1_roulette_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)',
 $before$CASE WHEN gifts IS NULL THEN 'offered' ELSE 'held' END$before$,
 $after$CASE WHEN gifts IS NULL OR jsonb_array_length(gifts)=0 THEN 'offered' ELSE 'held' END$after$);
SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase1_thief_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)',
 $before$CASE WHEN gifts IS NULL THEN 'offered' ELSE 'held' END$before$,
 $after$CASE WHEN gifts IS NULL OR jsonb_array_length(gifts)=0 THEN 'offered' ELSE 'held' END$after$);

SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase3_shield_bonus_v1(uuid,uuid,timestamptz,uuid,uuid)',
 $before$item:=ink_product_engine.ink_s5_phase1_reward_v1(p_session,offer,1,false);$before$,
 $after$item:=ink_product_engine.ink_s5_defense_reward_v1(p_session,m,offer,1,false,NULL);$after$);
SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase4_trap_shield_bonus_v1(uuid,uuid,uuid,timestamptz,uuid)',
 $before$item:=ink_product_engine.ink_s5_phase1_reward_v1(p_session,offer,1,false);$before$,
 $after$item:=ink_product_engine.ink_s5_defense_reward_v1(p_session,m,offer,1,false,NULL);$after$);

-- Validate the resulting bag before consuming the old card. The same helper
-- also rejects replacing only one of two legacy defenses with a new defense.
SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase2_reward_v1(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)',
 $before$   slot:=old.slot_index;PERFORM ink_product_engine.ink_s2_spend_grant_v1(old,p_at,p_receipt,NULL);
  ELSE slot:=(ink_product_engine.ink_s5_joker_free_slots_v1(p_member))[1];END IF;
  IF slot IS NULL THEN RETURN jsonb_build_object('accepted',false,'code','INVENTORY_FULL');END IF;$before$,
 $after$   slot:=old.slot_index;
  ELSE slot:=(ink_product_engine.ink_s5_joker_free_slots_v1(p_member))[1];END IF;
  IF c.item_id IN('parry','shield','correction') AND ink_product_engine.ink_s5_defense_held_v1(p_member,old.grant_id) THEN
   RETURN jsonb_build_object('accepted',false,'code','DEFENSE_LIMIT_REACHED');
  END IF;
  IF slot IS NULL THEN RETURN jsonb_build_object('accepted',false,'code','INVENTORY_FULL');END IF;
  IF old.grant_id IS NOT NULL THEN PERFORM ink_product_engine.ink_s2_spend_grant_v1(old,p_at,p_receipt,NULL);END IF;$after$);

SELECT pg_temp.s5_defense_patch(
 'ink_product_engine.ink_s5_phase2_deliver_v1(ink_product_engine.ink_members_v1,integer,timestamptz,uuid)',
 $before$  IF reply->>'accepted'<>'true' THEN RAISE EXCEPTION 'AUTO_REWARD_DELIVERY_CHANGED';END IF;$before$,
 $after$  IF reply->>'code'='DEFENSE_LIMIT_REACHED' THEN EXIT;END IF;
  IF reply->>'accepted'<>'true' THEN RAISE EXCEPTION 'AUTO_REWARD_DELIVERY_CHANGED';END IF;$after$);

SELECT pg_temp.s5_defense_patch(
 'ink_product.read_match_state_v1_grant(uuid,uuid)',
 $before$jsonb_build_object('phase2Policy',true,'search',ink_product_engine.ink_s5_phase2_search_state_v1(e,now_at))$before$,
 $after$jsonb_build_object('phase2Policy',true,'inventoryPolicy','defense-cap-v1','search',ink_product_engine.ink_s5_phase2_search_state_v1(e,now_at))$after$);

DROP FUNCTION pg_temp.s5_defense_patch(regprocedure,text,text);
DO $restore$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_temp._s5_defense_owner_grant) THEN REVOKE ink_product_owner FROM postgres;
 ELSE
  IF NOT(SELECT inherit_option FROM pg_temp._s5_defense_owner_grant) THEN GRANT ink_product_owner TO postgres WITH INHERIT FALSE;END IF;
  IF NOT(SELECT set_option FROM pg_temp._s5_defense_owner_grant) THEN GRANT ink_product_owner TO postgres WITH SET FALSE;END IF;
 END IF;
END $restore$;
