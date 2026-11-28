import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhotoZoom, MAX_PHOTO_SCALE } from '../public/photo-zoom.js';

// Deterministic pointer surface. Inputs and assertions are stage-local, but the
// module receives viewport client coordinates (including an offset and border).
function viewer({ w = 400, h = 400, iw = 800, ih = 800, observe = true } = {}) {
  const win = new EventTarget(), stage = new EventTarget(), img = new EventTarget();
  const box = { left: 73, top: 128 }, captured = new Set(), changes = [];
  let observer;
  if (observe) win.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observer = this; }
    observe(el) { assert.equal(el, stage); }
    disconnect() { this.disconnected = true; }
  };
  Object.assign(stage, {
    clientWidth: w, clientHeight: h, clientLeft: 2, clientTop: 3, ownerDocument: { defaultView: win },
    getBoundingClientRect: () => box, setPointerCapture: id => captured.add(id),
    hasPointerCapture: id => captured.has(id), releasePointerCapture: id => captured.delete(id),
  });
  const original = { width: '', height: '', transform: '', transformOrigin: '' };
  Object.assign(img, { naturalWidth: iw, naturalHeight: ih, style: { ...original } });
  const api = createPhotoZoom(stage, img, { onChange: s => changes.push(s) });
  function pointer(type, id, x, y, options = {}) {
    stage.dispatchEvent(Object.assign(new Event(type), { pointerId: id, button: 0, pointerType: 'touch',
      clientX: x + box.left + stage.clientLeft, clientY: y + box.top + stage.clientTop, ...options }));
    if (['pointerup', 'pointercancel', 'lostpointercapture'].includes(type)) captured.delete(id);
  }
  // Read the rendered image edges (left/top:50%, transform-origin:0 0).
  function edges() {
    assert.equal(img.style.transformOrigin, '0 0');
    const [, dx, dy, scale] = /^translate\(([^,]+)px, ([^)]+)px\) scale\(([^)]+)\)$/.exec(img.style.transform);
    const l = stage.clientWidth / 2 + Number(dx), t = stage.clientHeight / 2 + Number(dy);
    const w = parseFloat(img.style.width) * scale, h = parseFloat(img.style.height) * scale;
    return { l, t, r: l + w, b: t + h, w, h };
  }
  function sourceAt(x, y) {
    const e = edges();
    return [(x - e.l) / e.w, (y - e.t) / e.h];
  }
  return { api, changes, pointer, captured, edges, sourceAt, stage, img, win, observer, original };
}
function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} should be ${expected}`);
}
function samePoint(actual, expected) {
  close(actual[0], expected[0]); close(actual[1], expected[1]);
}

test('portrait and landscape contain-fit; short axis remains centered until large enough to pan', () => {
  for (const [iw, ih, w, h] of [[600, 1200, 150, 300], [1200, 300, 400, 100]]) {
    const v = viewer({ w: 400, h: 300, iw, ih });
    assert.deepEqual(v.changes, [1]);
    samePoint([v.edges().w, v.edges().h], [w, h]);
    v.api.zoomBy(2); v.api.panBy(8000, 8000);
    samePoint([v.edges().l, v.edges().t], [Math.max(0, (400 - 2*w)/2), Math.max(0, (300 - 2*h)/2)]);
    v.api.zoomBy(999); v.api.panBy(8000, 8000);
    assert.equal(v.changes.at(-1), MAX_PHOTO_SCALE);
    samePoint([v.edges().l, v.edges().t], [0, 0]);
    v.api.panBy(-16000, -16000);
    samePoint([v.edges().r, v.edges().b], [400, 300]);
    v.api.zoomBy(0.001);
    samePoint(v.sourceAt(200, 150), [0.5, 0.5]);
    assert.deepEqual(v.changes, [1, 2, MAX_PHOTO_SCALE, 1]);
  }
});

test('off-center pinch preserves the source at its moving centroid, even on already-panned images', () => {
  const v = viewer(), p = v.pointer;
  v.api.zoomBy(2); v.api.panBy(30, -10);
  p('pointerdown', 1, 110, 110); p('pointerdown', 2, 190, 170);
  const anchor = v.sourceAt(150, 140);
  p('pointermove', 1, 100, 95); p('pointermove', 2, 260, 215);
  close(v.changes.at(-1), 4);
  samePoint(v.sourceAt(180, 155), anchor);
  // Translate the pair at constant final separation. Sequential pointer samples
  // must not accumulate scale/pan error or use only the finger that moved last.
  p('pointermove', 1, 124, 124); p('pointermove', 2, 284, 244);
  close(v.changes.at(-1), 4);
  samePoint(v.sourceAt(204, 184), anchor);
  const old = v.edges();
  p('pointerup', 1, 124, 124);
  assert.deepEqual(v.edges(), old);
  p('pointermove', 2, 274, 262);
  samePoint([v.edges().l - old.l, v.edges().t - old.t], [-10, 18]);
  close(v.changes.at(-1), 4);
});

test('pinch obeys scale limits, anchoring with the effective rather than requested scale', () => {
  const v = viewer(), p = v.pointer;
  p('pointerdown', 1, 140, 180); p('pointerdown', 2, 160, 180);
  const anchor = v.sourceAt(150, 180);
  p('pointermove', 1, 70, 180); p('pointermove', 2, 230, 180); // 8x requested.
  assert.equal(v.changes.at(-1), MAX_PHOTO_SCALE);
  samePoint(v.sourceAt(150, 180), anchor);
  p('pointermove', 1, 200, 190); p('pointermove', 2, 200, 190);
  assert.equal(v.changes.at(-1), 1);
  samePoint([v.edges().l, v.edges().t], [0, 0]);
});

test('extra contact suspends without jumping; cancel and lost capture drop only the affected pointer', () => {
  const v = viewer(), p = v.pointer;
  v.api.zoomBy(2);
  p('pointerdown', 5, 100, 100); p('pointerdown', 7, 200, 200); p('pointerdown', 9, 300, 300);
  const before = v.edges();
  p('pointermove', 5, 80, 80); p('pointermove', 7, 140, 140); p('pointermove', 9, 350, 350);
  p('pointercancel', 7, 0, 0);
  assert.deepEqual(v.edges(), before);
  p('lostpointercapture', 5, 0, 0); p('pointermove', 5, 0, 0); p('pointermove', 9, 351, 348);
  samePoint([v.edges().l - before.l, v.edges().t - before.t], [1, -2]);
  assert.deepEqual(v.changes, [1, 2]);
});

test('center zoom, keyboard pan in stage pixels and reset also work during a drag', () => {
  const v = viewer(), p = v.pointer;
  v.api.zoomBy(2);
  p('pointerdown', 1, 80, 130, { pointerType: 'mouse' }); p('pointermove', 1, 90, 130);
  v.api.panBy(-40, 17);
  samePoint([v.edges().l, v.edges().t], [-230, -183]);
  const source = v.sourceAt(200, 200);
  v.api.zoomBy(1.5);
  samePoint(v.sourceAt(200, 200), source);
  const old = v.edges();
  p('pointermove', 1, 92, 134);
  samePoint([v.edges().l - old.l, v.edges().t - old.t], [2, 4]);
  v.api.reset();
  assert.equal(v.captured.size, 0);
  p('pointermove', 1, 200, 250); p('pointerup', 1, 200, 250);
  assert.deepEqual(v.changes, [1, 2, 3, 1]);
  assert.deepEqual(v.edges(), { l: 0, t: 0, r: 400, b: 400, w: 400, h: 400 });
});

test('late intrinsic size and stage rotation recompute fit and bounds without a stale drag baseline', () => {
  const v = viewer({ w: 400, h: 300, iw: 0, ih: 0 });
  assert.equal(v.edges().w, 0);
  v.img.naturalWidth = 1200; v.img.naturalHeight = 800; v.img.dispatchEvent(new Event('load'));
  close(v.edges().h, 400 * 2/3);
  v.api.zoomBy(2); v.api.panBy(-40, 25);
  const [u] = v.sourceAt(200, 150);
  v.pointer('pointerdown', 2, 110, 80);
  v.stage.clientWidth = 300; v.stage.clientHeight = 400; v.observer.callback();
  samePoint([v.edges().w, v.edges().h], [600, 400]);
  samePoint(v.sourceAt(150, 200), [u, 0.5]);
  const old = v.edges();
  v.pointer('pointermove', 2, 117, 90);
  samePoint([v.edges().l - old.l, v.edges().t - old.t], [7, 0]);
});

test('teardown detaches gestures and observer/window fallback, and is safe twice', () => {
  for (const observe of [true, false]) {
    const v = viewer({ observe });
    v.stage.clientWidth = 300;
    if (observe) v.observer.callback();
    else v.win.dispatchEvent(new Event('resize'));
    assert.equal(v.edges().w, 300);
    v.pointer('pointerdown', 3, 160, 110);
    assert.equal(v.captured.size, 1);
    v.api.destroy(); v.api.destroy();
    if (observe) assert.equal(v.observer.disconnected, true);
    v.pointer('pointerdown', 4, 100, 100); v.pointer('pointermove', 3, 270, 180);
    v.win.dispatchEvent(new Event('resize')); v.img.dispatchEvent(new Event('load'));
    v.api.resize(); v.api.panBy(10, 20); v.api.zoomBy(5); v.api.reset();
    assert.equal(v.captured.size, 0);
    assert.deepEqual(v.img.style, v.original);
    assert.deepEqual(v.changes, [1]);
  }
});
