import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activityActorLabel, newestFirst, receivedLabel } from '../public/mailroom.js';

test('received labels use civil days rather than 24-hour intervals or UTC dates', () => {
  // Construct dates in the process timezone. Adjacent local minutes can straddle midnight.
  const now = new Date(2026, 2, 9, 0, 1);
  assert.equal(receivedLabel(new Date(2026, 2, 8, 23, 59).toISOString(), now), 'Yesterday');
  assert.equal(receivedLabel(new Date(2026, 2, 9, 0, 0).toISOString(), now), 'Today');
  const older = new Date(2025, 10, 25, 23);
  assert.equal(receivedLabel(older.toISOString(), now), new Intl.DateTimeFormat(undefined, { year:'numeric', day:'numeric', month:'short' }).format(older));
});

test('inbox orders both kinds by receipt, independent of deadline, updates or status', () => {
  const older = { id:'older', createdAt:'2026-03-09T04:23:00.000Z', updatedAt:'2026-03-12T08:00:00.000Z', isTask:true, endingDate:'2026-03-11', status:'review' };
  const newer = { id:'newer', createdAt:'2026-03-09T04:24:00.000Z', isTask:false };
  assert.deepEqual([older,newer].sort(newestFirst).map(c=>c.id), ['newer','older']);
});

test('Activity gives unattributed events a display label without relabeling known actors', () => {
  assert.equal(activityActorLabel({ actor: 'Unknown actor', actorRole: null }), 'Default agent');
  assert.equal(activityActorLabel({ actor: null, actorRole: null }), 'Default agent');
  assert.equal(activityActorLabel({ actor: 'Scout', actorRole: 'agent' }), 'Scout');
  assert.equal(activityActorLabel({ actor: 'Unknown actor', actorRole: 'agent' }), 'Unknown actor');
  assert.equal(activityActorLabel({ actor: 'Agent', actorRole: 'agent' }), 'Agent');
  assert.equal(activityActorLabel({ actor: 'Owner', actorRole: 'owner' }), 'You');
});
