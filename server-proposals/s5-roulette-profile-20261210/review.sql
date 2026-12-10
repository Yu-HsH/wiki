-- Local-only review body for ink_s5_lost_link_candidates_v1; not a migration.
-- Installed only by scripts/s5-roulette-profile-candidate.mjs after its DB77,
-- socket, superuser, source-hash, metadata and uniqueness guards pass.
-- This file is a function body, not a standalone CREATE/installation script.
--
-- Materialize exactly the relation used by course_document, once per call.
-- "Room destinations" means pinned/course snapshots, not prepared HTML:
-- intentionally do not join wiki_documents or ink_s5_search_documents_v1.
-- Keep the original course_exits authority, goal/censor tests, DISTINCT and sort.
-- V2 also materializes the eligible join before goal/censor evaluation so those
-- predicates cannot be pushed onto every exit before destination existence.
WITH room_destinations AS MATERIALIZED (
  SELECT s.id,s.page_id,s.revision_id
  FROM ink_product.rooms r
  CROSS JOIN LATERAL ink_product.s5_room_pages_v1(r.id) p
  JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id AND s.page_id=p.page_id
  WHERE r.session_id=(p_member).session_id
),
eligible_exits AS MATERIALIZED (
  SELECT x.page_id,dest.page_id AS destination_page_id,dest.revision_id AS destination_revision_id
  FROM ink_product.course_exits((p_member).session_id,(p_member).current_page_id,(p_member).current_revision_id) AS x(page_id)
  JOIN room_destinations AS dest ON dest.page_id=x.page_id
  WHERE x.page_id<>(p_member).current_page_id AND dest.id IS NOT NULL
)
SELECT coalesce(array_agg(DISTINCT x.page_id ORDER BY x.page_id),ARRAY[]::text[])
FROM eligible_exits AS x
WHERE NOT ink_product.course_is_goal((p_member).session_id,x.destination_page_id,x.destination_revision_id)
  AND NOT ink_product_engine.ink_s4_censored_v1((p_member).session_id,p_member,x.page_id,p_at)
