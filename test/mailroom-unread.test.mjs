import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isMailUnread, unreadVersion } from '../public/mailroom.js';

// Use civil dates in the viewer's timezone. The timeline crosses the US DST boundary.
const today = new Date(2026, 2, 8, 17);
const old = new Date(2026, 2, 3, 10).toISOString();
const task = { id:'t', isTask:true, status:'open', createdAt:old, updatedAt:old, endingDate:'2026-03-08' };
const forced = { forceUnread: { t:true } };

test('only active tasks with an explicit due date of today are eligible for Unread', () => {
  for (const attrs of [{ endingDate:null }, { endingDate:null, startingDate:'2026-03-08' },
    { endingDate:'2026-03-09', startingDate:'2026-03-07' }, { endingDate:'2026-03-07' }, { status:'done' }, { archived:true }]) {
    const card = { ...task, createdAt:today.toISOString(), updatedAt:today.toISOString(), ...attrs };
    assert.equal(isMailUnread(card, {}, today), false);
    assert.equal(isMailUnread(card, forced, today), false, 'a manual override must not bypass eligibility');
  }
  for (const status of ['open', 'review']) assert.equal(isMailUnread({ ...task, status }, {}, today), true);
});

test('arrival of the due day makes a previously seen task eligible even after a prior mark-all', () => {
  const previousDay = new Date(2026, 2, 7, 23, 59, 59, 999);
  const midnight = new Date(2026, 2, 8);
  const state = { seenAt:{t:old}, allReadBefore:previousDay.toISOString() };
  assert.equal(isMailUnread(task, state, previousDay), false);
  assert.equal(isMailUnread(task, state, midnight), true);
  assert.equal(unreadVersion(task, today), midnight.toISOString());
  state.seenAt.t = unreadVersion(task, today);
  assert.equal(isMailUnread(task, state, today), false);
  assert.equal(isMailUnread(task, {...state,...forced}, today), true);
  assert.equal(isMailUnread(task, {...state,...forced}, new Date(2026, 2, 9)), false);
  assert.equal(isMailUnread(task, {allReadBefore:today.toISOString()}, today), false);
  assert.equal(isMailUnread({...task, updatedAt:today.toISOString()}, state, today), true);
});

test('notes retain their per-version read state; a due date on a note does not create a second unread', () => {
  const seen = { seenAt:{t:old} };
  for (const endingDate of [null, '2026-03-07','2026-03-08','2026-03-09']) {
    const note = { ...task, isTask:false, status:'done', endingDate };
    assert.equal(isMailUnread(note, {}, today), true);
    assert.equal(isMailUnread(note, seen, today), false);
    assert.equal(isMailUnread(note, {...seen,...forced}, today), true);
    assert.equal(isMailUnread({...note, updatedAt:today.toISOString()}, seen, today), true);
  }
});
