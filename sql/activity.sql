-- Apply once per workspace/branch before serving the new app. Re-runnable.
-- Requires sql/schema.sql. Apply sql/images.sql first for image-enabled
-- installations (including the default Neon bytea store). No backfill: an
-- editable byline or a last-update timestamp is not evidence of who edited.
DO $activity$
BEGIN
-- Avoid queueing live card writes behind a migration blocked by a long query.
SET LOCAL lock_timeout = '5s';
ALTER TABLE glamp.cards
  ADD COLUMN IF NOT EXISTS creation_actor text,
  ADD COLUMN IF NOT EXISTS creation_role text CHECK (creation_role IN ('owner','agent'));
ALTER TABLE glamp.card_comments
  ADD COLUMN IF NOT EXISTS creation_actor text,
  ADD COLUMN IF NOT EXISTS creation_role text CHECK (creation_role IN ('owner','agent'));
ALTER TABLE IF EXISTS glamp.card_images
  ADD COLUMN IF NOT EXISTS creation_actor text,
  ADD COLUMN IF NOT EXISTS creation_role text CHECK (creation_role IN ('owner','agent'));

CREATE TABLE IF NOT EXISTS glamp.card_activity (
  card_id uuid NOT NULL REFERENCES glamp.cards(id) ON DELETE CASCADE,
  revision bigint NOT NULL CHECK (revision >= 0),
  type text NOT NULL CHECK (type IN ('card.read','card.done','card.reopened','card.updated')),
  actor text NOT NULL CHECK (char_length(actor) BETWEEN 1 AND 60),
  actor_role text NOT NULL CHECK (actor_role IN ('owner','agent')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (card_id, revision, type),
  CHECK (type <> 'card.read' OR actor_role = 'owner')
);
CREATE INDEX IF NOT EXISTS card_activity_recent_idx ON glamp.card_activity(created_at DESC, card_id);
REVOKE ALL ON glamp.card_activity FROM PUBLIC;
-- Split-role deployments: as migration owner, grant SELECT, INSERT on
-- glamp.card_activity to the *actual* private runtime role (see access.example.sql).
-- Existing table-level grants on cards/comments/images cover their new columns.
-- Do not reapply access.example.sql wholesale to an installation with an existing
-- push policy. Do not grant runtime CREATE/ALTER, schema ownership, or PUBLIC access.
END
$activity$;
