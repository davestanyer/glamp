// Trusted Vercel production build only. Never migrate from a request, preview,
// developer machine or client. A failed check prevents promoting the new build.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { databaseUrl } from '../server/database-url.mjs';

const readiness = `SELECT
    to_regclass('glamp.cards') IS NOT NULL AND to_regclass('glamp.card_comments') IS NOT NULL AS initialized,
    to_regclass('glamp.card_activity') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM (VALUES ('cards'), ('card_comments'), ('card_images')) AS t(name)
      CROSS JOIN (VALUES ('creation_actor'), ('creation_role')) AS c(name)
      WHERE (t.name <> 'card_images' OR to_regclass('glamp.card_images') IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=to_regclass('glamp.' || t.name)
          AND a.attname=c.name AND a.attnum>0 AND NOT a.attisdropped)
    ) AS migrated,
    has_table_privilege(current_user,to_regclass('glamp.card_activity'),'SELECT') AND
    has_table_privilege(current_user,to_regclass('glamp.card_activity'),'INSERT') AS usable`;

export async function prepareProduction(env, connect = url => neon(url)) {
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'production') return 'Skipped (not a Vercel production build).';
  const url = databaseUrl(env);
  if (!url) throw new Error('Production database is not configured.');
  const sql = connect(url);
  const check = async () => (await sql.query(readiness, []))[0];
  let status = await check();
  if (!status?.initialized) throw new Error('Initialize the private Glamp schema before deployment.');
  if (!status.migrated) {
    await sql.query(await readFile(new URL('../sql/activity.sql', import.meta.url), 'utf8'), []);
    status = await check();
  }
  if (!status?.migrated || !status.usable) throw new Error('Activity migration or runtime permissions missing.');
  return 'Production activity schema verified.';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(await prepareProduction(process.env)); }
  catch {
    // Never include raw driver messages, connection strings or database details in build logs.
    console.error('Glamp production schema check failed. Verify the private database connection, apply sql/activity.sql with the migration owner, grant the runtime role SELECT and INSERT on glamp.card_activity, then redeploy.');
    process.exitCode = 1;
  }
}
