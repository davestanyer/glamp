export const MAX_PHOTO_SCALE = 6;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

// x/y are the image center's displacement from the stage center, in CSS pixels.
// scale=1 is contain-fit, regardless of the orientation of the image or stage.
export function createPhotoZoom(stage, img, { onChange } = {}) {
  const win = stage.ownerDocument.defaultView;
  const previous = Object.fromEntries(['width', 'height', 'transform', 'transformOrigin'].map(k => [k, img.style[k]]));
  const pointers = new Map();
  let width = 0, height = 0, fitWidth = 0, fitHeight = 0;
  let scale = 1, x = 0, y = 0, reported, start = null, destroyed = false;

  function paint() {
    const w = fitWidth * scale, h = fitHeight * scale;
    const limitX = Math.max(0, (w - width) / 2), limitY = Math.max(0, (h - height) / 2);
    x = clamp(x, -limitX, limitX);
    y = clamp(y, -limitY, limitY);
    img.style.transform = `translate(${x - w / 2}px, ${y - h / 2}px) scale(${scale})`;
    if (scale !== reported) {
      reported = scale;
      onChange?.(scale);
    }
  }

  // More than two contacts: suspend rather than let an arbitrary pair take over.
  function sample() {
    if (!pointers.size || pointers.size > 2) return null;
    const [a, b] = pointers.values();
    if (!b) return { cx: a.clientX, cy: a.clientY, span: 0 };
    return { cx: (a.clientX + b.clientX) / 2, cy: (a.clientY + b.clientY) / 2,
      span: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) };
  }
  function rebase() {
    const focus = sample();
    if (!focus) { start = null; return; }
    const rect = stage.getBoundingClientRect();
    // Offset from the image center to the source point under the initial focus.
    const dx = focus.cx - (rect.left + stage.clientLeft + width / 2 + x);
    const dy = focus.cy - (rect.top + stage.clientTop + height / 2 + y);
    start = { ...focus, scale, x, y, dx, dy };
  }
  function down(e) {
    if (e.button !== 0 || (e.target !== stage && e.target !== img)) return;
    pointers.set(e.pointerId, e);
    stage.setPointerCapture(e.pointerId);
    rebase();
  }
  function move(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, e);
    if (!start) return;
    const focus = sample();
    const factor = start.span >= 1 ? focus.span / start.span : 1;
    scale = clamp(start.scale * factor, 1, MAX_PHOTO_SCALE);
    // Anchor the same source point to the *moving* centroid. Use the effective
    // (clamped) scale. With one finger the same equation is just a translation.
    const ratio = scale / start.scale;
    x = start.x + focus.cx - start.cx + start.dx * (1 - ratio);
    y = start.y + focus.cy - start.cy + start.dy * (1 - ratio);
    const wasCoincident = start.span < 1 && focus.span >= 1;
    paint();
    if (wasCoincident) rebase();
  }
  function finish(e) {
    if (!pointers.has(e.pointerId)) return;
    if (e.type === 'pointerup') move(e); // The last contact position can arrive on up.
    pointers.delete(e.pointerId);
    rebase(); // The surviving finger starts its drag exactly where the pinch ended.
  }
  function clearPointers() {
    const ids = [...pointers.keys()];
    pointers.clear();
    start = null;
    for (const id of ids) if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
  }
  function reset() {
    if (destroyed) return;
    clearPointers();
    scale = 1; x = y = 0;
    paint();
  }
  function resize() {
    if (destroyed) return;
    width = stage.clientWidth; height = stage.clientHeight;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const fit = iw && ih ? Math.min(width / iw, height / ih) : 0;
    // Preserve the source point at the center on rotation, subject to new bounds.
    x = fitWidth ? x * (iw * fit / fitWidth) : 0;
    y = fitHeight ? y * (ih * fit / fitHeight) : 0;
    fitWidth = iw * fit; fitHeight = ih * fit;
    img.style.width = `${fitWidth}px`; img.style.height = `${fitHeight}px`;
    paint();
    rebase();
  }
  function zoomBy(factor) {
    if (destroyed || !Number.isFinite(factor) || factor <= 0) return;
    const next = clamp(scale * factor, 1, MAX_PHOTO_SCALE);
    x *= next / scale; y *= next / scale; // Fallback controls zoom around stage center.
    scale = next;
    paint();
    rebase();
  }
  function panBy(dx, dy) {
    if (destroyed || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    x += dx; y += dy;
    paint();
    rebase();
  }

  img.style.transformOrigin = '0 0';
  const events = { pointerdown: down, pointermove: move, pointerup: finish, pointercancel: finish, lostpointercapture: finish };
  for (const [type, fn] of Object.entries(events)) stage.addEventListener(type, fn);
  img.addEventListener('load', resize);
  const observer = win.ResizeObserver && new win.ResizeObserver(resize);
  if (observer) observer.observe(stage);
  else win.addEventListener('resize', resize);
  resize();

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const [type, fn] of Object.entries(events)) stage.removeEventListener(type, fn);
    clearPointers();
    img.removeEventListener('load', resize);
    if (observer) observer.disconnect();
    else win.removeEventListener('resize', resize);
    Object.assign(img.style, previous);
  }
  return { reset, resize, zoomBy, panBy, destroy };
}
