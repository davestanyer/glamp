// Set touch-action before a drag begins. Observe both ends of the comparison:
// filtering changes the row height; rotation and Safari's bars change the viewport.
export function observeInboxFit(scroller, list) {
  const sync = () => scroller.toggleAttribute('data-fits', scroller.clientHeight > 0 && scroller.scrollHeight <= scroller.clientHeight);
  const observer = new ResizeObserver(sync);
  observer.observe(scroller);
  observer.observe(list);
  sync();
}

// Intercept only a one-finger, downward pull that starts at the top of the
// scroll surface. Everything else (taps, normal scrolling, pinch) stays native.
export function installPullRefresh(scroller, { enabled, paint, refresh }) {
  const threshold = 112; // Finger travel in CSS px, independent of the resisted list travel.
  const pullHeight = dy => -120 * Math.expm1(-dy / 124); // Tracks the finger, then eases toward 120px.
  let start = null, dragging = false, distance = 0, busy = false;
  function reset() {
    start = null;
    dragging = false;
    distance = 0;
    if (!busy) paint('idle', 0);
  }
  scroller.addEventListener('touchstart', e => {
    reset();
    if (busy || !enabled() || e.touches.length !== 1 || scroller.scrollTop > 0) return;
    const t = e.touches[0];
    start = { x: t.clientX, y: t.clientY, id: t.identifier };
  }, { passive: true });
  scroller.addEventListener('touchmove', e => {
    if (!start) return;
    const t = e.touches[0];
    if (!enabled() || e.touches.length !== 1 || t.identifier !== start.id || scroller.scrollTop > 0 || !e.cancelable) return reset();
    const dy = t.clientY - start.y, dx = Math.abs(t.clientX - start.x);
    if (!dragging) {
      if (Math.max(dx, Math.abs(dy)) < 4) return;
      if (dy <= 0 || dy <= dx * 1.25) return reset();
      dragging = true;
    }
    e.preventDefault();
    distance = Math.max(0, dy);
    paint(distance >= threshold ? 'ready' : 'pulling', pullHeight(distance));
  }, { passive: false });
  scroller.addEventListener('touchcancel', reset, { passive: true });
  scroller.addEventListener('touchend', async e => {
    if (!start) return;
    const last = e.changedTouches[0];
    const ready = dragging && distance >= threshold && !e.touches.length &&
      last?.identifier === start.id && last.clientY - start.y >= threshold && enabled() && scroller.scrollTop <= 0;
    if (dragging && e.cancelable) e.preventDefault(); // Don't open the row under a pull.
    if (!ready) return reset();
    busy = true;
    reset();
    paint('refreshing', 48);
    try { await refresh(); }
    finally { busy = false; reset(); }
  }, { passive: false });
}
