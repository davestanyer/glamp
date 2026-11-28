import test from 'node:test';
import assert from 'node:assert/strict';
import { installPullRefresh, observeInboxFit } from '../public/pull-refresh.js';

test('short-list pan containment follows content and viewport changes, not the row count', t => {
  const watched = new Set(), list = {};
  let resize, fits;
  const scroller = {
    clientHeight: 480, scrollHeight: 480,
    toggleAttribute(name, present) { assert.equal(name, 'data-fits'); fits = present; },
  };
  const old = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(target) { watched.add(target); }
  };
  t.after(() => { if (old) Object.defineProperty(globalThis, 'ResizeObserver', old); else delete globalThis.ResizeObserver; });
  observeInboxFit(scroller, list);
  assert.deepEqual(watched, new Set([scroller, list]));
  assert.equal(fits, true);
  scroller.scrollHeight = 481; resize(); assert.equal(fits, false);
  scroller.clientHeight = 481; resize(); assert.equal(fits, true);
  scroller.clientHeight = scroller.scrollHeight = 0; resize(); assert.equal(fits, false);
});

const finger = (y, x=20, identifier=0) => ({ clientY:y, clientX:x, identifier });
function surface() {
  const el = new EventTarget();
  el.scrollTop = 0;
  const state = { enabled:true, calls:0, phase:'idle' };
  installPullRefresh(el, {
    enabled: () => state.enabled,
    paint: (phase, height) => { state.phase = phase; state.height = height; },
    refresh: () => { state.calls++; return new Promise(resolve => { state.finish = resolve; }); },
  });
  function send(type, touches, changedTouches=touches) {
    const e = Object.assign(new Event(type,{cancelable:true}), { touches, changedTouches });
    el.dispatchEvent(e);return e.defaultPrevented;
  }
  const start = () => send('touchstart',[finger(100)]);
  const move = (dy,dx=0) => send('touchmove',[finger(100+dy,20+dx)]);
  const end = dy => send('touchend',[],[finger(100+dy)]);
  return { el,state,send,start,move,end };
}
test('one pull from the top refreshes on release; spinner follows the request lifetime', async () => {
  const s=surface();s.start();assert.equal(s.move(35),true);assert.equal(s.state.phase,'pulling');
  s.move(112);assert.equal(s.state.phase,'ready');assert.equal(s.state.calls,0);
  assert.equal(s.end(112),true);assert.equal(s.state.calls,1);assert.equal(s.state.phase,'refreshing');
  s.start();s.move(160);s.end(160);assert.equal(s.state.calls,1);assert.equal(s.state.phase,'refreshing');
  s.state.finish();await Promise.resolve();assert.equal(s.state.phase,'idle');
  s.el.scrollTop=-2;s.start();s.move(140);s.end(140);assert.equal(s.state.calls,2);
  s.state.finish();await Promise.resolve();
});
test('the list keeps following the finger beyond the new threshold with diminishing travel', () => {
  const s = surface(); s.start();
  s.move(64); assert.equal(s.state.phase, 'pulling');
  s.move(111); assert.equal(s.state.phase, 'pulling');
  s.move(112); const atThreshold = s.state.height;
  assert.equal(s.state.phase, 'ready'); assert.ok(atThreshold > 64);
  s.move(224); const further = s.state.height;
  s.move(336); assert.ok(s.state.height > further && further > atThreshold);
  assert.ok(s.state.height - further < further - atThreshold);
  s.move(111); s.end(111); assert.equal(s.state.calls, 0); assert.equal(s.state.height, 0);
});
test('taps, short or reversed pulls, ordinary scrolling, horizontal and canceled gestures do not refresh', () => {
  const s=surface();s.start();assert.equal(s.end(0),false);
  s.start();s.move(23);s.end(23);
  s.start();s.move(150);s.move(18);s.end(18);
  s.start();assert.equal(s.move(-75),false);s.end(-75);
  s.start();assert.equal(s.move(35,60),false);s.move(110);s.end(110);
  s.start();s.move(140);s.send('touchcancel',[]);s.end(140);
  s.start();s.move(140);s.send('touchstart',[finger(240),finger(241,22,1)]);s.end(140);
  s.el.scrollTop=100;s.start();s.el.scrollTop=0;assert.equal(s.move(120),false);s.end(120);
  assert.equal(s.state.calls,0);assert.equal(s.state.phase,'idle');
});
test('disabled or no-longer-visible surfaces leave touch handling native', () => {
  const s=surface();s.state.enabled=false;s.start();assert.equal(s.move(140),false);s.end(140);
  s.state.enabled=true;s.start();s.move(140);s.state.enabled=false;s.end(140);
  assert.equal(s.state.calls,0);assert.equal(s.state.phase,'idle');
});
