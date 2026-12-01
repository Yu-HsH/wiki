# S5-77 production function preimage — READ-ONLY CAPTURE

**Status:** Captured from production before migration 77. **This is NOT a full database backup** and must not be used as a full database restore.

- Supabase project ref: `ctdpyrmitljgrcgfvndn`
- Captured time: 2026-12-01 19:30:55.480768 KST
- Migration count: 76, latest version: `20261129150457`
- Target PR/commit: [#76](https://github.com/Yu-HsH/wiki/pull/76) / `aa1d5f187ad4342072119cbf865ec746f1b6e050`
- Public schema preimage ACL: `{pg_database_owner=UC/pg_database_owner,=U/pg_database_owner,postgres=U/pg_database_owner,anon=U/pg_database_owner,authenticated=U/pg_database_owner,service_role=U/pg_database_owner,ink_product_owner=U/pg_database_owner}`
- Existing owner role membership: `[{"set":false,"admin":true,"member":"postgres","grantor":"supabase_admin","inherit":false}]`
- **Do not execute the following definitions over a future environment without rechecking the live current functions/permissions and a separately approved forward-only correction migration.**
- This file contains no user rows, XP, game results, database passwords or Storage objects. A separate full recoverable Supabase backup is required for production rollout.

## `get_group_items_product_state_before_followup(uuid,uuid,jsonb)`

- Owner: `ink_product_owner`
- SECURITY DEFINER: `true`
- ACL: `{ink_product_owner=X/ink_product_owner}`
- Proconfig: `{"search_path=\"\""}`
- Exact `md5(pg_get_functiondef)`: `2216fb50c1a403781c44afda47caeeca`

```sql
CREATE OR REPLACE FUNCTION public.get_group_items_product_state_before_followup(p_room uuid, p_session uuid, p_binding jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r ink_product.rooms; m ink_product.members; body jsonb;
BEGIN
  SELECT * INTO r FROM ink_product.rooms WHERE id=p_room AND session_id=p_session AND binding=p_binding;
  SELECT * INTO m FROM ink_product.members WHERE room_id=r.id AND actor_id=ink_product.request_actor_v1();
  IF m.actor_id IS NULL THEN RAISE EXCEPTION 'PRODUCT_MATCH_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  IF r.phase='finished' OR m.status IN ('finished','left') THEN
    body := '{"ok":true,"code":"SESSION_TERMINAL","readOnly":true,"canAct":false}';
  ELSE
    IF m.status<>'playing' OR to_regprocedure('ink_product.read_match_state_v1(uuid,uuid)') IS NULL THEN
      RAISE EXCEPTION 'PRODUCT_MATCH_ENGINE_UNAVAILABLE' USING ERRCODE='55000';
    END IF;
    EXECUTE 'SELECT ink_product.read_match_state_v1($1,$2)' INTO body USING r.id,m.actor_id;
    IF jsonb_typeof(body) IS DISTINCT FROM 'object' OR body->>'code' IS DISTINCT FROM 'STATE' THEN
      RAISE EXCEPTION 'PRODUCT_INVALID_ENGINE_STATE';
    END IF;
    -- State polling is also a server-authoritative wake-up path for *active*
    -- matches. Presence was just refreshed by read_match_state_v1; an idle
    -- browser must not need to click/use an item to receive due supplies.
    IF ink_product.advance_due_room_v1(r.id) THEN
      SELECT * INTO r FROM ink_product.rooms WHERE id=p_room AND session_id=p_session AND binding=p_binding;
      SELECT * INTO m FROM ink_product.members WHERE room_id=r.id AND actor_id=ink_product.request_actor_v1();
      IF r.phase='finished' OR m.status IN ('finished','left') THEN
        body := '{"ok":true,"code":"SESSION_TERMINAL","readOnly":true,"canAct":false}';
      ELSE
        EXECUTE 'SELECT ink_product.read_match_state_v1($1,$2)' INTO body USING r.id,m.actor_id;
        IF body->>'code' IS DISTINCT FROM 'STATE' THEN RAISE EXCEPTION 'PRODUCT_INVALID_ENGINE_STATE'; END IF;
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('scope',ink_product.match_scope(r,m),'body',body || jsonb_build_object(
    'binding',r.binding,'sessionId',r.session_id,'testOnly',false));
END $function$

```

## `ink_product.read_match_state_v1_grant(uuid,uuid)`

- Owner: `ink_product_owner`
- SECURITY DEFINER: `false`
- ACL: `{ink_product_owner=X/ink_product_owner}`
- Proconfig: `{"search_path=\"\""}`
- Exact `md5(pg_get_functiondef)`: `ef88164eee8bde0dc6111706bc4edf98`

```sql
CREATE OR REPLACE FUNCTION ink_product.read_match_state_v1_grant(p_room uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE r ink_product.rooms; m ink_product.members; s ink_product.wiki_snapshots; b jsonb; key text; effects jsonb; w jsonb; e ink_product_engine.ink_members_v1; now_at timestamptz := clock_timestamp();
BEGIN
  IF p_actor IS DISTINCT FROM ink_product.request_actor_v1() THEN RAISE EXCEPTION 'PRODUCT_ACTOR_MISMATCH'; END IF;
  SELECT * INTO STRICT r FROM ink_product.rooms WHERE id=p_room AND phase='playing';
  SELECT * INTO STRICT m FROM ink_product.members WHERE room_id=r.id AND actor_id=p_actor AND status='playing';
  SELECT * INTO STRICT s FROM ink_product.wiki_snapshots WHERE id=m.snapshot_id;
  INSERT INTO ink_product_engine.ink_s3_presence_v1 VALUES (r.session_id,m.participant_id,m.owner_epoch,clock_timestamp())
    ON CONFLICT (session_id,participant_id,owner_epoch) DO UPDATE SET observed_at=EXCLUDED.observed_at
    WHERE ink_product_engine.ink_s3_presence_v1.observed_at<EXCLUDED.observed_at-interval '2 seconds';
  b := ink_product_engine.get_group_item_s4_state_v1(r.session_id,ink_product_engine.ink_s4_client_binding_v1(),0);
  b := jsonb_set(b,'{self}',(b->'self') || jsonb_build_object('currentPageId',s.page_id,'currentRevisionId',s.revision_id,'currentSnapshotId',s.id));
  IF ink_product_engine.ink_s5_enabled_v1(r.session_id) THEN
    SELECT * INTO STRICT e FROM ink_product_engine.ink_members_v1 WHERE session_id=r.session_id AND user_id=p_actor;
    b := jsonb_set(b,'{inventory}',(SELECT coalesce(jsonb_agg(i.value || jsonb_build_object('baseTier',g.base_tier,
        'modifierKinds',ink_product_engine.ink_s5_grant_modifiers_v2(r.session_id,g.grant_id),
        'effectiveTier',ink_product_engine.ink_s5_grant_tier_v2(r.session_id,g.grant_id,g.base_tier)) ORDER BY i.ordinality),'[]')
      FROM jsonb_array_elements(b->'inventory') WITH ORDINALITY AS i(value,ordinality)
      JOIN ink_product_engine.ink_grants_v1 g ON g.session_id=r.session_id AND g.grant_id=(i.value->>'grantId')::uuid));
    b := jsonb_set(b,'{results}',(SELECT coalesce(jsonb_agg(i.value || jsonb_build_object('defenseKind',CASE
        WHEN c.outcome='reflected' OR (c.outcome='blocked' AND c.resolution_receipt_id=c.parry_attempt_receipt_id) THEN 'parry'
        WHEN c.outcome IN ('blocked','reflection_blocked') THEN 'protection' END) ORDER BY i.ordinality),'[]')
      FROM jsonb_array_elements(b->'results') WITH ORDINALITY AS i(value,ordinality)
      JOIN ink_product_engine.ink_attack_children_v1 c ON c.session_id=r.session_id AND c.child_id=(i.value->>'childId')::uuid));
    b := b || jsonb_build_object('s5TestOnly',true,'s5ModifierPolicy','grant-v2','modifiers',ink_product_engine.ink_s5_modifier_state_v1(e,now_at))
      || jsonb_build_object('lastForcedMove',(SELECT jsonb_build_object('moveId',mv.move_id,'operation',mv.operation,
        'receiptStep',mv.receipt_step,'pageId',mv.to_page_id,'revisionId',mv.to_revision_id,'progressVersion',mv.version_after::text)
        FROM ink_product_engine.ink_moves_v1 mv WHERE (mv.session_id,mv.actor_participant_id,mv.actor_epoch,mv.version_after)=
          (r.session_id,e.participant_id,e.owner_epoch,e.progress_version) AND mv.operation IN ('lost_link','cannon')))
      || ink_product_engine.ink_s5_navigation_state_v1(r.session_id,e,now_at)
      || ink_product_engine.ink_s5_joker_state_v1(r.session_id,e);
  END IF;
  IF ink_product_engine.ink_s5_phase2_enabled_v1(r.session_id)THEN b:=b||jsonb_build_object('phase2Policy',true,'search',ink_product_engine.ink_s5_phase2_search_state_v1(e,now_at));END IF;
  RETURN b;
END $function$

```

## Recovery guard

Restoration must be performed by a new forward-only migration after the resulting deployed function definitions and server permissions are compared against an approved deployment baseline. Do not revert migration history by repair/delete.
