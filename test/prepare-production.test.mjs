import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareProduction } from '../scripts/prepare-production.mjs';

const env = { VERCEL: '1', VERCEL_ENV: 'production', DATABASE_URL: 'synthetic' };
const ready = { initialized: true, migrated: true, usable: true };
const mock = (...states) => {
  const statements = [];
  return { statements, connect: () => ({ query: async statement => {
    statements.push(statement); return statement.startsWith('SELECT') ? [states.shift()] : [];
  } }) };
};

test('development and preview builds never open a cloud connection', async () => {
  for (const e of [{}, { ...env, VERCEL_ENV: 'preview' }])
    assert.match(await prepareProduction(e, () => assert.fail('unexpected DB connection')), /^Skipped/);
});
test('production requires a configured, initialized workspace and privileges', async () => {
  await assert.rejects(prepareProduction({ ...env, DATABASE_URL: '' }, () => assert.fail()), /not configured/);
  for (const state of [{ initialized:false }, { ...ready, usable:false }]) {
    const db = mock(state); await assert.rejects(prepareProduction(env, db.connect));
    assert.equal(db.statements.length, 1); // No fallback store and no attempted grant/escalation.
  }
});
test('the additive migration runs only when needed and is checked before success', async () => {
  const applied = mock(ready);
  await prepareProduction(env, applied.connect); assert.equal(applied.statements.length, 1);
  const fresh = mock({ ...ready, migrated:false }, ready);
  await prepareProduction(env, fresh.connect); assert.equal(fresh.statements.length, 3);
  assert.match(fresh.statements[1], /CREATE TABLE IF NOT EXISTS glamp\.card_activity/i);
  const bad = mock({ ...ready, migrated:false }, { ...ready, usable:false });
  await assert.rejects(prepareProduction(env, bad.connect), /permissions/);
});
