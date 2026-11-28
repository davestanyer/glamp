import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deadlineMonth, monthStart, shiftDay } from '../public/calendar.js';

test('deadlines are exact endingDate matches for notes and tasks, not schedule spans', () => {
  const cards = Object.freeze([
    { id: 'n', title: 'Note', isTask: false, startingDate: '2024-02-15', endingDate: '2024-02-29' },
    { id: 't', title: 'Done task', isTask: true, status: 'done', endingDate: '2024-02-29' },
    { id: 'start', title: 'Starts only', startingDate: '2024-02-29', endingDate: null },
    { id: 'created', title: 'Created only', createdAt: '2024-02-29T12:00:00Z' },
    { id: 'legacy', title: 'Undated legacy card' },
    { id: 'archived', title: 'Archived', archived: true, endingDate: '2024-02-29' },
    { id: 'march', title: 'Next month', startingDate: '2024-02-28', endingDate: '2024-03-01' },
    { id: 'bad', title: 'Malformed date', endingDate: '2024-02-30' },
  ].map(Object.freeze));
  const feb = deadlineMonth(cards, '2024-02-05');
  assert.equal(feb.count, 2);
  assert.deepEqual(feb.byDay.get('2024-02-29').map(c => c.id), ['t', 'n']);
  assert.deepEqual(feb.byDay.get('2024-02-28'), []);
  assert.deepEqual(feb.byDay.get('2024-02-15'), []);
  assert.deepEqual([...feb.byDay.values()].flat().map(c => c.id), ['t', 'n']);
  const march = deadlineMonth(cards, '2024-03-01');
  assert.equal(march.count, 1);
  assert.deepEqual(march.byDay.get('2024-03-01').map(c => c.id), ['march']);
});

test('Monday-first month grid fits the exact number of whole weeks, including leap and century years', () => {
  for (const [month, days, leading, cells] of [
    ['2024-02', 29, 3, 35], ['2021-02', 28, 0, 28], ['2024-09', 30, 6, 42],
    ['2000-02', 29, 1, 35], ['2100-02', 28, 0, 28], ['0099-12', 31, 1, 35],
  ]) {
    const { slots, byDay, count } = deadlineMonth([], `${month}-01`);
    assert.equal(slots.length, cells, month);
    assert.equal(byDay.size, days, month);
    assert.equal(count, 0, month);
    assert.equal(slots.indexOf(`${month}-01`), leading, month);
    assert.equal(slots[leading + days - 1], `${month}-${days}`, month);
    assert.equal(slots.filter(day => day === null).length, cells - days, month);
  }
});

test('calendar steps by civil days and months, not hours or fixed day counts', () => {
  for (const [day, delta, next] of [
    ['2023-12-31', 1, '2024-01-01'], ['2024-01-01', -7, '2023-12-25'],
    ['2024-02-29', 1, '2024-03-01'], ['2023-03-01', -1, '2023-02-28'],
    ['2024-03-10', 1, '2024-03-11'], ['2024-11-03', 1, '2024-11-04'],
    ['0099-12-31', 1, '0100-01-01'], ['0001-01-01', -1, null], ['9999-12-31', 1, null],
  ]) assert.equal(shiftDay(day, delta), next);
  assert.equal(monthStart('2024-01-31', 1), '2024-02-01');
  assert.equal(monthStart('2024-12-31', 1), '2025-01-01');
  assert.equal(monthStart('2025-01-15', -1), '2024-12-01');
  assert.equal(monthStart('0001-01-13', -1), null);
  assert.equal(monthStart('9999-12-03', 1), null);
});
