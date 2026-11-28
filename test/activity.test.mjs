import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { databaseUrlKeys } from '../server/database-url.mjs';

describe('authenticated activity HTTP contract', { concurrency: false }, () => {
  let base, server, dir, db, owner, bot, envAgent;
  const envKeys = [...databaseUrlKeys, 'NODE_ENV', 'VERCEL', 'GLAMP_DATA_DIR', 'GLAMP_OWNER_TOKEN',
    'GLAMP_AGENT_TOKEN_HASHES', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'];
  const savedEnv = new Map(envKeys.map(key => [key, process.env[key]]));
  const bearer = token => ({ authorization: `Bearer ${token}` });

  function request(method, path, auth, body) {
    return fetch(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { origin: base, ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function api(method, path, status, auth, body) {
    const res = await request(method, path, auth, body);
    assert.equal(res.status, status, `${method} ${path}: expected ${status}, got ${res.status}`);
    if (status === 204) return assert.equal(await res.text(), '');
    return res.json();
  }
  const create = async (body, auth = owner) => (await api('POST', '/api/cards', 201, auth, body)).card;
  const edit = async (id, body, auth = owner) => (await api('PATCH', `/api/cards/${id}`, 200, auth, body)).card;
  const get = async id => (await api('GET', `/api/cards/${id}`, 200, owner)).card;
  const events = async (query = {}) => (await api('GET', `/api/activity?${new URLSearchParams(query)}`, 200, owner)).events;
  const forCard = async id => (await events({ limit: '100' })).filter(e => e.cardId === id);
  const version = id => db.prepare('SELECT revision, updated_at FROM cards WHERE id = ?').get(id);

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'glamp-activity-'));
    for (const key of envKeys) delete process.env[key];
    const envToken = randomBytes(32).toString('hex');
    const ownerToken = randomBytes(32).toString('hex');
    Object.assign(process.env, { NODE_ENV: 'test', GLAMP_DATA_DIR: dir, GLAMP_OWNER_TOKEN: ownerToken,
      GLAMP_AGENT_TOKEN_HASHES: createHash('sha256').update(envToken).digest('hex') });
    envAgent = bearer(envToken);

    // Exercise the deployed middleware ordering (including origin checks and signed sessions),
    // but never load .env, connect to cloud storage, or deliver review notifications.
    const { default: app } = await import('../index.mjs');
    app.locals.notifyReview = async () => {};
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
    const session = await request('POST', '/api/session', {}, { token: ownerToken });
    assert.equal(session.status, 200);
    assert.deepEqual(await session.json(), { authenticated: true, owner: true });
    owner = { cookie: session.headers.get('set-cookie').split(';')[0] };
    const { token } = await api('POST', '/api/agents/tokens', 201, owner, { name: 'Compass' });
    bot = bearer(token);
    db = new DatabaseSync(join(dir, 'cards.sqlite'));
  });

  after(async () => {
    try {
      if (server?.listening) await new Promise((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
        server.closeAllConnections();
      });
    } finally {
      db?.close();
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it('records who performed each write, distinguishing transitions from ordinary edits', async () => {
    const spoof = { ...bot, 'x-agent-name': 'Owner' };
    const card = await create({ title: 'Trail survey', isTask: true, author: 'Other byline' }, spoof);
    assert.equal(card.author, 'Compass');
    await edit(card.id, { status: 'done' });                        // open -> done: owner, not card.author
    await edit(card.id, { body: 'Additional notes' }, envAgent);     // still done, but not another completion
    await edit(card.id, { status: 'review' }, spoof);                // done -> review is also a reopen
    await edit(card.id, { status: 'open' });                         // review -> open is not a reopen
    const { comment } = await api('POST', `/api/cards/${card.id}/comments`, 201, spoof,
      { author: 'Other byline', body: 'Survey checked.' });
    assert.equal(comment.author, 'Compass');
    await api('POST', `/api/cards/${card.id}/comments`, 201, owner,
      { author: 'Compass', body: 'Owner followed up.' });

    const history = await forCard(card.id);
    // Compare the complete multiset, independent of same-millisecond timestamp ties.
    assert.deepEqual(history.map(e => [e.type, e.actor, e.actorRole]).sort(), [
      ['card.created', 'Compass', 'agent'], ['card.done', 'Owner', 'owner'],
      ['card.updated', 'Agent', 'agent'], ['card.reopened', 'Compass', 'agent'],
      ['card.updated', 'Owner', 'owner'], ['comment.created', 'Compass', 'agent'], ['comment.created', 'Owner', 'owner'],
    ].sort());
  });

  it('does not let an env agent claim the owner display name through a header', async () => {
    const card = await create({ title: 'Field sketch', author: 'Illustrator' });
    await edit(card.id, { body: 'A pencil sketch' }, { ...envAgent, 'x-agent-name': 'Owner' });
    const history = await forCard(card.id);
    const updates = history.filter(e => e.type === 'card.updated');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].actorRole, 'agent');
    assert.equal(updates[0].actor, 'Agent');
    const created = history.find(e => e.type === 'card.created');
    assert.equal(created.actor, 'Owner');
    assert.equal(created.actorRole, 'owner');
  });

  it('keeps self-reported bylines but never attributes env-token actions to a named bot', async () => {
    // Compass is a real token-bound bot in this workspace; its name is not a credential.
    const spoof = { ...envAgent, 'x-agent-name': 'Compass' };
    const card = await create({ title: 'Unbound submission' }, spoof);
    assert.equal(card.author, 'Compass');
    await edit(card.id, { body: 'Unbound revision' }, spoof);
    const { comment } = await api('POST', `/api/cards/${card.id}/comments`, 201, envAgent,
      { author: 'Compass', body: 'Unbound byline' });
    assert.equal(comment.author, 'Compass');
    const history = await forCard(card.id);
    assert.deepEqual(history.map(e => [e.type, e.actor, e.actorRole]).sort(), [
      ['card.created', 'Agent', 'agent'], ['card.updated', 'Agent', 'agent'], ['comment.created', 'Agent', 'agent'],
    ]);
  });

  it('records only explicit owner reads, once per revision, without touching the card', async () => {
    const card = await create({ title: 'Map legend' });
    const path = `/api/cards/${card.id}`, read = `${path}/read`;
    const initial = version(card.id);
    const reads = async () => (await forCard(card.id)).filter(e => e.type === 'card.read');
    await api('GET', '/api/activity', 401, {});
    await api('GET', '/api/cards', 200, owner);
    await api('GET', path, 200, bot);
    assert.deepEqual(await get(card.id), card);
    await api('POST', read, 401, {});
    await api('POST', read, 403, { ...bot, 'x-agent-name': 'Owner' });
    await api('POST', read, 403, { ...owner, origin: 'https://other.invalid' });
    assert.deepEqual(await reads(), []);

    await Promise.all([api('POST', read, 204, owner), api('POST', read, 204, owner)]);
    const first = await reads();
    assert.deepEqual(first.map(e => [e.actor, e.actorRole]), [['Owner', 'owner']]);
    await api('POST', read, 204, owner);
    assert.deepEqual(await reads(), first);
    assert.deepEqual(await get(card.id), card);
    assert.deepEqual(version(card.id), initial);

    const edited = await edit(card.id, { body: 'New legend' }, bot);
    const next = version(card.id);
    assert.ok(next.revision > initial.revision);
    assert.deepEqual(await get(card.id), edited);
    assert.equal((await reads()).length, 1, 'an edit and a GET are not reads');
    await api('POST', read, 204, owner);
    await api('POST', read, 204, owner);
    const allReads = await reads();
    assert.deepEqual(allReads.map(e => [e.actor, e.actorRole]), [['Owner', 'owner'], ['Owner', 'owner']]);
    assert.equal(new Set(allReads.map(e => e.id)).size, 2);
    assert.ok(allReads.some(e => e.id === first[0].id));
    assert.deepEqual(await get(card.id), edited);
    assert.deepEqual(version(card.id), next);
  });

  it('does not write the card or an activity event for a no-op PATCH', async () => {
    const card = await create({ title: 'Completed note', status: 'done' });
    const initial = version(card.id), history = await forCard(card.id);
    db.exec(`CREATE TRIGGER reject_card_update BEFORE UPDATE ON cards
      BEGIN SELECT RAISE(ABORT, 'no card write expected'); END`);
    try {
      assert.deepEqual(await edit(card.id, { status: 'done', title: card.title }), card);
    } finally {
      db.exec('DROP TRIGGER reject_card_update');
    }
    assert.deepEqual(version(card.id), initial);
    assert.deepEqual(await forCard(card.id), history);
  });

  it('filters by project and acting agent before limiting, and excludes archived history', async () => {
    const project = 'Field Guide';
    const target = await create({ title: 'Matching note', project });
    await edit(target.id, { body: 'Bot edit on an owner card' }, bot);
    // Newer near-misses: one matches only project, another only actor, the last neither.
    // Leave a SQLite timestamp tick between groups so limit=1 has a unique winner.
    await delay(5);
    const projectOnly = await create({ title: 'Index', project });
    const agentOnly = await create({ title: 'Survey', project: 'Other Guide' }, bot);
    await delay(5);
    const neither = await create({ title: 'Newest unrelated card' });
    await delay(5);
    await edit(neither.id, { body: 'Newer unrelated edit' });
    const top = async query => (await events({ ...query, limit: '1' })).map(e => [e.cardId, e.type]);
    const filters = { project: 'fIELd gUIDe', agent: 'cOMPaSS' };
    assert.deepEqual(await top({}), [[neither.id, 'card.updated']]);
    assert.deepEqual(await top({ project: filters.project }), [[projectOnly.id, 'card.created']]);
    assert.deepEqual(await top({ agent: filters.agent }), [[agentOnly.id, 'card.created']]);
    assert.deepEqual(await top(filters), [[target.id, 'card.updated']]);

    await api('POST', `/api/cards/${target.id}/comments`, 201, bot, { body: 'File this guide.' });
    await api('POST', `/api/cards/${target.id}/read`, 204, owner);
    await edit(target.id, { archived: true });
    assert.deepEqual(await events(filters), []);
    assert.deepEqual(await forCard(target.id), []);
  });

  it('does not invent an edit, completion, or read for an old, previously revised card', async () => {
    const id = randomUUID(), project = 'Paper archive';
    // Simulate a pre-activity row. A byline, revision and distinct timestamps do not identify an editor.
    db.prepare(`INSERT INTO cards (id, title, body, status, is_task, author, project, revision, created_at, updated_at)
      VALUES (?, 'Old checklist', '', 'done', 1, 'Scribe', ?, 8, '2020-03-01T00:00:00Z', '2020-04-01T00:00:00Z')`)
      .run(id, project);
    await get(id);
    const history = await events({ project });
    assert.deepEqual(history.map(e => [e.cardId, e.type]), [[id, 'card.created']]);
    assert.equal(history[0].actorRole, null, 'no authenticated creation role on a legacy row');
  });

  it('preserves the original creation attribution when the card byline changes', async () => {
    const named = await create({ title: 'Bot draft' }, bot);
    const legacyId = randomUUID();
    // Never edited before the upgrade: the original byline is still known, but not its role.
    db.prepare(`INSERT INTO cards (id, title, body, status, is_task, author, revision)
      VALUES (?, 'Legacy draft', '', 'open', 0, 'First writer', 0)`).run(legacyId);
    for (const [id, actor, role] of [[named.id, 'Compass', 'agent'], [legacyId, 'First writer', null]]) {
      const creation = async () => (await forCard(id)).filter(e => e.type === 'card.created');
      const before = await creation();
      assert.deepEqual(before.map(e => [e.actor, e.actorRole]), [[actor, role]]);
      await edit(id, { author: 'New byline' });
      assert.equal((await get(id)).author, 'New byline');
      const after = await creation();
      assert.deepEqual(after.map(e => [e.id, e.timestamp, e.actor, e.actorRole]),
        [[before[0].id, before[0].timestamp, actor, role]]);
    }
  });

  it('rolls back the entire PATCH when recording its event fails', async () => {
    const card = await create({ title: 'Survey in progress', isTask: true });
    const initial = version(card.id), history = await forCard(card.id);
    const changes = { status: 'done', title: 'Survey complete', body: 'Signed off' };
    db.exec(`CREATE TRIGGER reject_done BEFORE INSERT ON card_activity WHEN NEW.type = 'card.done'
      BEGIN SELECT RAISE(ABORT, 'test event insert failure'); END`);
    try {
      const res = await request('PATCH', `/api/cards/${card.id}`, owner, changes);
      assert.ok(res.status >= 500 && res.status <= 599, `expected server error, got ${res.status}`);
      await res.text();
      assert.deepEqual(await get(card.id), card);
      assert.deepEqual(version(card.id), initial);
      assert.deepEqual(await forCard(card.id), history);
    } finally {
      db.exec('DROP TRIGGER reject_done');
    }
    // The same operation can now succeed and produces precisely one transition event.
    assert.equal((await edit(card.id, changes)).status, 'done');
    assert.equal((await forCard(card.id)).filter(e => e.type === 'card.done').length, 1);
  });
});
