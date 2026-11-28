import { createPhotoZoom, MAX_PHOTO_SCALE } from './photo-zoom.js';

// Reuse the authorized attachment URL supplied by the gallery; opening a viewer
// does not navigate to the file, edit the card, or change the app's history.
export function installPhotoViewer(dialog) {
  const get = id => dialog.querySelector(`#${id}`);
  const image = get('photo-full'), stage = get('photo-stage'), status = get('photo-status');
  const caption = get('photo-caption'), plus = get('photo-plus'), minus = get('photo-minus'), fit = get('photo-fit');
  let zoom = null, opener = null, scale = 1;
  function controls(value = scale) {
    scale = value;
    const ready = image.complete && image.naturalWidth > 0;
    plus.disabled = !ready || scale >= MAX_PHOTO_SCALE;
    fit.disabled = minus.disabled = !ready || scale <= 1;
    stage.classList.toggle('magnified', scale > 1);
  }
  function clear() {
    zoom?.destroy();
    zoom = null;
    image.removeAttribute('src');
    image.alt = caption.textContent = status.textContent = '';
    const target = opener;
    opener = null;
    if (target?.isConnected) target.focus({preventScroll:true});
  }
  function close() {
    if (dialog.open) dialog.close();
    if (opener) clear();
  }
  get('photo-close').addEventListener('click', close);
  dialog.addEventListener('close', () => { if (!dialog.open && opener) clear(); });
  image.addEventListener('load', () => { if (dialog.open) { status.textContent = ''; controls(); } });
  image.addEventListener('error', () => { if (dialog.open) { status.textContent = 'Image could not be loaded.'; controls(); } });
  plus.addEventListener('click', () => zoom?.zoomBy(1.5));
  minus.addEventListener('click', () => zoom?.zoomBy(1 / 1.5));
  fit.addEventListener('click', () => zoom?.reset());
  dialog.addEventListener('keydown', e => {
    if (!zoom || e.altKey || e.metaKey || e.ctrlKey) return;
    const arrows = { ArrowLeft:[48,0], ArrowRight:[-48,0], ArrowUp:[0,48], ArrowDown:[0,-48] };
    if (Object.hasOwn(arrows, e.key)) zoom.panBy(...arrows[e.key]);
    else if (e.key === '+' || e.key === '=') zoom.zoomBy(1.5);
    else if (e.key === '-') zoom.zoomBy(1 / 1.5);
    else if (e.key === '0') zoom.reset();
    else return;
    e.preventDefault();
  });
  return {
    open(url, alt, trigger) {
      if (dialog.open) return;
      opener = trigger;
      image.alt = caption.textContent = alt;
      status.textContent = 'Loading image…';
      image.src = url;
      dialog.showModal();
      controls(1);
      zoom = createPhotoZoom(stage, image, { onChange: controls });
    }, close,
  };
}
