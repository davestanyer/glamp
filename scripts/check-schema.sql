-- Run scripts/check-schema.sh, NOT psql "$DATABASE_URL". No cloud credentials.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF inet_server_addr() IS NOT NULL OR current_setting('listen_addresses') <> ''
    OR current_setting('cluster_name') <> 'glamp_schema_smoke'
    OR current_setting('data_directory') !~ '^(/private)?/var/tmp/glamp-schema\.[[:alnum:]]+/data$' THEN
    RAISE EXCEPTION 'Refusing to run outside the throwaway scripts/check-schema.sh cluster';
  END IF;
END $$;
SELECT version();
CREATE ROLE glamp_owner;
CREATE ROLE glamp_app LOGIN;
CREATE ROLE unrelated LOGIN;
GRANT CREATE ON DATABASE postgres TO glamp_owner;

-- Any attempt to write the legacy table, even an UPDATE matching zero rows,
-- must fail the run. No fixture uses real application data.
CREATE TABLE public.cards (legacy_marker text);
INSERT INTO public.cards VALUES ('unchanged');
CREATE FUNCTION public.reject_card_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Unexpected write to public.cards'; END $$;
CREATE TRIGGER reject_card_write BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.cards
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_card_write();
GRANT ALL ON public.cards TO glamp_owner, glamp_app;

SET ROLE glamp_owner;
\ir ../sql/schema.sql
\ir ../sql/push.sql

\set legacy '00000000-0000-4000-8000-000000000001'
\set card '00000000-0000-4000-8000-000000000002'
-- Upgrade a populated installation WITHOUT images. An old byline and a
-- nonzero revision don't establish who updated a card or even who created it.
INSERT INTO glamp.cards (id,title,author,revision) VALUES (:'legacy','before replay','Old byline',7);
INSERT INTO glamp.card_comments (id,card_id,author,body) VALUES
  ('00000000-0000-4000-8000-000000000005',:'legacy','Comment byline','before replay');
\ir ../sql/activity.sql
DO $$ BEGIN
  IF to_regclass('glamp.card_images') IS NOT NULL OR EXISTS (SELECT FROM glamp.card_activity) THEN
    RAISE EXCEPTION 'Activity migration created an optional image table or fabricated history';
  END IF;
END $$;
INSERT INTO glamp.card_activity (card_id,revision,type,actor,actor_role,created_at) VALUES
  (:'legacy',7,'card.read','Owner','owner','2026-01-01T00:00:00Z');

-- Now exercise the WITH-images path, including an image predating its upgrade.
\ir ../sql/images.sql
INSERT INTO glamp.card_images (id,card_id,object_key,name,content_type,size) VALUES
  ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001',
   'card-images/00000000-0000-4000-8000-000000000004','before.png','image/png',10);
INSERT INTO glamp.push_subscriptions VALUES ('fixture','{"auth":"test-only"}');
\ir ../sql/schema.sql
\ir ../sql/images.sql
\ir ../sql/push.sql
\ir ../sql/activity.sql

-- Example split deployment: only the migration role owns objects. The runtime
-- needs a role-specific RLS policy in addition to schema/table permissions.
GRANT USAGE ON SCHEMA glamp TO glamp_app;
GRANT INSERT ON glamp.push_subscriptions TO glamp_app;
SET ROLE glamp_app;
DO $$ BEGIN
  INSERT INTO glamp.push_subscriptions VALUES ('no-policy','{}');
  RAISE EXCEPTION 'Grants alone unexpectedly allowed insert without a backend policy';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS: grants alone are insufficient for non-owner';
END $$;
SET ROLE glamp_owner;
REVOKE INSERT ON glamp.push_subscriptions FROM glamp_app;
REVOKE USAGE ON SCHEMA glamp FROM glamp_app;
\ir ../sql/access.example.sql
-- Replay after runtime grants exist; repeatable DDL must preserve them too.
\ir ../sql/activity.sql

SET ROLE glamp_app;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM glamp.cards WHERE title = 'before replay' AND author = 'Old byline'
      AND revision = 7 AND creation_actor IS NULL AND creation_role IS NULL) OR NOT EXISTS (
    SELECT FROM glamp.card_comments WHERE body = 'before replay' AND author = 'Comment byline'
      AND creation_actor IS NULL AND creation_role IS NULL
  ) OR NOT EXISTS (SELECT FROM glamp.card_images WHERE name = 'before.png' AND creation_actor IS NULL AND creation_role IS NULL)
    OR NOT EXISTS (SELECT FROM glamp.push_subscriptions WHERE subscription->>'auth' = 'test-only') THEN
    RAISE EXCEPTION 'Legacy data or unknown attribution not preserved through replay';
  END IF;
  IF (SELECT count(*) FROM glamp.card_activity) <> 1 OR NOT EXISTS (
    SELECT FROM glamp.card_activity a JOIN glamp.cards c ON c.id = a.card_id WHERE c.title = 'before replay'
      AND a.revision = 7 AND a.type = 'card.read' AND a.actor = 'Owner' AND a.actor_role = 'owner'
      AND a.created_at = '2026-01-01T00:00:00Z'
  ) THEN RAISE EXCEPTION 'Activity lost, changed or synthesized during replay'; END IF;
  IF has_table_privilege(current_user, 'glamp.card_activity', 'UPDATE, DELETE, TRUNCATE')
    OR has_schema_privilege(current_user, 'glamp', 'CREATE') THEN
    RAISE EXCEPTION 'Runtime role can rewrite history or create schema objects';
  END IF;
END $$;
INSERT INTO glamp.cards (id,title,creation_actor,creation_role) VALUES (:'card','app write','Fixture','agent');
INSERT INTO glamp.card_images (id,card_id,object_key,name,content_type,size,creation_actor,creation_role) VALUES
  ('00000000-0000-4000-8000-000000000003',:'card',
   'card-images/00000000-0000-4000-8000-000000000003','fixture.png','image/png',10,'Fixture','agent');
INSERT INTO glamp.card_comments (id,card_id,author,body,creation_actor,creation_role) VALUES
  ('00000000-0000-4000-8000-000000000006',:'card','Display byline','app comment','Owner','owner');

-- Neon PATCH statement from server/cards.mjs, including parameter inference
-- and the UPDATE's actual RETURNING projection (not a Neon transport test).
PREPARE patch_card AS
WITH changed AS (UPDATE glamp.cards SET title = $1, body = $2, status = $3, is_task = $4,
  starting_date = $5, ending_date = $6, author = $7, assignee = $8, project = $9, archived = $10,
  updated_at = statement_timestamp(), revision = revision + 1,
  creation_actor = CASE WHEN revision = 0 THEN coalesce(creation_actor, author) ELSE creation_actor END
  WHERE id = $11 AND revision = $12 RETURNING id, title, body, status, is_task,
    to_char(starting_date, 'YYYY-MM-DD') AS starting_date, to_char(ending_date, 'YYYY-MM-DD') AS ending_date,
    author, assignee, project, archived, created_at, updated_at, revision), recorded AS (
  INSERT INTO glamp.card_activity (card_id, revision, type, actor, actor_role, created_at)
  SELECT id, revision, $13, $14, $15, updated_at FROM changed
) SELECT * FROM changed;
EXECUTE patch_card('winner','','done',true,NULL,NULL,'Editable byline',NULL,NULL,false,:'card',0,'card.done','Fixture','agent');
EXECUTE patch_card('stale','','open',true,NULL,NULL,NULL,NULL,NULL,false,:'card',0,'card.updated','Other','agent');

PREPARE read_card AS INSERT INTO glamp.card_activity (card_id, revision, type, actor, actor_role)
  VALUES ($1, $2, 'card.read', 'Owner', 'owner') ON CONFLICT (card_id, revision, type) DO NOTHING;
EXECUTE read_card(:'card',1);
EXECUTE read_card(:'card',1);
DO $$
DECLARE card uuid := '00000000-0000-4000-8000-000000000002';
BEGIN
  BEGIN
    -- Matching revision, but an agent read violates the event constraint.
    -- The failed event must roll back the otherwise-valid card update.
    EXECUTE format($patch$EXECUTE patch_card('invalid','','open',true,NULL,NULL,NULL,NULL,NULL,false,
      %L,1,'card.read','Fixture','agent')$patch$, card);
    RAISE EXCEPTION 'Accepted agent read event';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF NOT EXISTS (SELECT FROM glamp.cards c JOIN glamp.card_activity a ON a.card_id = c.id
    WHERE c.id = card AND c.revision = 1 AND c.title = 'winner' AND c.status = 'done'
      AND c.creation_actor = 'Fixture' AND c.creation_role = 'agent' AND c.updated_at = a.created_at
      AND a.revision = c.revision AND a.type = 'card.done' AND a.actor = 'Fixture' AND a.actor_role = 'agent')
    OR NOT EXISTS (SELECT FROM glamp.card_activity WHERE card_id = card AND revision = 1 AND type = 'card.read' AND actor_role = 'owner')
    OR (SELECT count(*) FROM glamp.card_activity WHERE card_id = card) <> 2 THEN
    RAISE EXCEPTION 'CAS update, event rollback, or read coalescing failed';
  END IF;
  BEGIN
    INSERT INTO glamp.card_activity (card_id,revision,type,actor,actor_role) VALUES
      ('00000000-0000-4000-8000-000000000099',1,'card.updated','Fixture','agent');
    RAISE EXCEPTION 'Accepted orphan activity';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO glamp.card_activity (card_id,revision,type,actor,actor_role) VALUES (card,2,'card.updated','Fixture','admin');
    RAISE EXCEPTION 'Accepted unknown activity role';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
SET ROLE glamp_owner;
DELETE FROM glamp.cards WHERE id = :'card';
SET ROLE glamp_app;
DO $$ BEGIN
  IF EXISTS (SELECT FROM glamp.card_images WHERE name = 'fixture.png') OR EXISTS (
    SELECT FROM glamp.card_activity WHERE card_id = '00000000-0000-4000-8000-000000000002'
  ) THEN
    RAISE EXCEPTION 'Image or activity FK cascade failed';
  END IF;
END $$;
INSERT INTO glamp.push_subscriptions VALUES ('second','{}');
DELETE FROM glamp.push_subscriptions WHERE id = 'second';
INSERT INTO glamp.push_subscriptions VALUES ('fixture','{"auth":"updated"}')
  ON CONFLICT (id) DO UPDATE SET subscription = EXCLUDED.subscription;
DO $$ BEGIN
  IF (SELECT count(*) FROM glamp.push_subscriptions) <> 1 OR NOT EXISTS (
    SELECT FROM glamp.push_subscriptions WHERE subscription->>'auth' = 'updated'
  ) THEN RAISE EXCEPTION 'App subscription lifecycle failed'; END IF;
END $$;

SET ROLE unrelated;
DO $$ BEGIN
  PERFORM subscription FROM glamp.push_subscriptions;
  RAISE EXCEPTION 'Unrelated role unexpectedly has access';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS: unrelated role denied (42501)';
END $$;
-- Simulate a reader with explicit ACLs: RLS should still hide the seeded row.
SET ROLE glamp_owner;
GRANT USAGE ON SCHEMA glamp TO unrelated;
GRANT SELECT ON glamp.push_subscriptions TO unrelated;
SET ROLE unrelated;
DO $$ BEGIN
  IF has_table_privilege(current_user, 'glamp.card_activity', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'Unrelated role has activity privileges';
  END IF;
  IF EXISTS (SELECT subscription FROM glamp.push_subscriptions) THEN
    RAISE EXCEPTION 'Unrelated reader can see subscription secrets';
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT array_agg(legacy_marker) FROM public.cards) IS DISTINCT FROM ARRAY['unchanged'] OR EXISTS (
    SELECT FROM pg_tables WHERE schemaname='public' AND tablename <> 'cards'
  ) THEN RAISE EXCEPTION 'public schema was modified'; END IF;
END $$;
\echo PASS: activity migration (+/- images), replay, split privileges, atomic update/events, FK cascade, subscription and public.cards isolation
