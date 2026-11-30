var TourAnnotations = (function () {
'use strict';
/**
 * Annotations over a Marzipano tour: pins with labels, each visible only in its own zoom range.
 *
 * One file, three users, so the rules cannot drift apart: the editor imports the pure functions,
 * the tour export writes this file out as annotations.js (src/engine/export/annotationsFile.ts
 * removes the `export` keywords), and the Ronin Creative site keeps an identical copy. It
 * must stay free of imports, and every export must be `export function`, `export async function`
 * or `export const` at the start of a line.
 *
 * Zoom is a percentage of what the visitor's device can do: 0 is the widest view, 100 the closest.
 * Marzipano's closest view depends on screen height and pixel density, so a field of view in
 * degrees that a desktop reaches may be out of reach on a phone; a percentage never is.
 */

/** The view limits every tour uses (Marzipano Tool's own): vertical and horizontal, in radians. */
const MAX_VFOV = (100 * Math.PI) / 180;
const MAX_HFOV = (120 * Math.PI) / 180;

/** Zoom points an annotation lingers past its limit, so it does not flicker at the edge. */
const LINGER = 2;
/** Rounding slack: a range that starts at 100 must still match the closest view. */
const SLACK = 0.5;

/** Narrowest and widest vertical field of view, as RectilinearView.limit.traditional gives them. */
function fovRange(width, height, faceSize, pixelRatio) {
  const max = Math.min(MAX_VFOV, 2 * Math.atan((Math.tan(MAX_HFOV / 2) * height) / width));
  const min = 2 * Math.atan((pixelRatio * height) / faceSize);
  return { min: Math.min(min, max), max };
}

/** Zoom percentage of a field of view. null when the device cannot zoom this panorama at all. */
function zoomOf(fov, range) {
  const span = Math.log(Math.tan(range.max / 2) / Math.tan(range.min / 2));
  if (!(span > 0.02)) return null;
  const z = (100 * Math.log(Math.tan(range.max / 2) / Math.tan(fov / 2))) / span;
  return Math.max(0, Math.min(100, z));
}

/** The field of view of a zoom percentage. */
function fovOf(zoom, range) {
  const t = Math.tan(range.max / 2) * Math.pow(Math.tan(range.min / 2) / Math.tan(range.max / 2), zoom / 100);
  return 2 * Math.atan(t);
}

/** Whether an annotation shows at a zoom. `was`: it shows already, so it may linger a little. */
function inZoomRange(item, zoom, was) {
  if (zoom === null) return true;
  const slack = SLACK + (was ? LINGER : 0);
  return zoom >= item.minZoom - slack && zoom <= item.maxZoom + slack;
}

/**
 * Which labels fit. Candidates: { id, x, y, width, height, priority, was } with (x, y) the point a
 * label stands on. Returns the ids that keep their label; the others shrink to a dot. A label that
 * is showing has a slightly smaller footprint, so labels do not swap back and forth.
 */
function placeLabels(candidates) {
  const order = candidates
    .map((c, index) => ({ c, index }))
    .sort((a, b) => a.c.priority - b.c.priority || (b.c.was ? 1 : 0) - (a.c.was ? 1 : 0) || a.index - b.index);
  const taken = [];
  const keep = new Set();
  for (const { c } of order) {
    const gap = c.was ? -3 : 3;
    const box = { x0: c.x - c.width / 2 - gap, x1: c.x + c.width / 2 + gap, y0: c.y - c.height - gap, y1: c.y + gap };
    if (taken.some((t) => box.x0 < t.x1 && box.x1 > t.x0 && box.y0 < t.y1 && box.y1 > t.y0)) continue;
    taken.push(box);
    keep.add(c.id);
  }
  return keep;
}

/** A link or picture address that is safe to use: http(s), mail, phone, or a path without a scheme. */
function safeUrl(url) {
  if (typeof url !== 'string') return '';
  // Browsers drop tabs, newlines and leading control characters before reading the scheme.
  const bare = Array.from(url).filter((ch) => ch.charCodeAt(0) > 32).join('');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(bare);
  if (scheme && !/^(https?|mailto|tel)$/i.test(scheme[1])) return '';
  return bare;
}

/** Annotations of every scene in an annotations.json, with unusable entries left out. */
function parseAnnotations(data) {
  const result = {};
  const scenes = data && typeof data === 'object' ? data.scenes : null;
  if (!scenes || typeof scenes !== 'object') return result;
  const clampZoom = (v, fallback) => (Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : fallback);
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  for (const key of Object.keys(scenes)) {
    if (!Array.isArray(scenes[key])) continue;
    result[key] = scenes[key]
      .filter((a) => a && Number.isFinite(a.yaw) && Number.isFinite(a.pitch) && text(a.title))
      .map((a, index) => {
        const minZoom = clampZoom(a.minZoom, 0);
        return {
          id: text(a.id) || `annotation-${index + 1}`,
          yaw: a.yaw,
          pitch: a.pitch,
          title: text(a.title),
          description: text(a.description),
          // `image` is the single photo of files written before galleries.
          images: (Array.isArray(a.images) ? a.images : [a.image]).map((path) => safeUrl(text(path))).filter(Boolean),
          link: safeUrl(text(a.link)),
          linkLabel: text(a.linkLabel),
          minZoom,
          maxZoom: Math.max(minZoom, clampZoom(a.maxZoom, 100)),
          priority: Number.isFinite(a.priority) ? a.priority : 2,
        };
      });
  }
  return result;
}

/** Reads a tour's annotations.json. A tour without one has no annotations. */
async function loadAnnotations(url) {
  try {
    const response = await fetch(url);
    return response.ok ? parseAnnotations(await response.json()) : {};
  } catch {
    return {};
  }
}

/**
 * Shows annotations in one Marzipano scene.
 *
 *   scene     Marzipano scene
 *   items     annotations of that scene (parseAnnotations)
 *   layer     element covering the viewer, where the detail card opens
 *   faceSize  the scene's cube face size in pixels
 *   resolve   turns an item's photo path into an address, or a promise of one (optional)
 *   texts     { close, more, previous, next, enlarge } (optional)
 *   onOpen    called with true when a card opens and false when it closes (optional)
 *   onHover   called when the pointer reaches a pin, to let a moving view rest (optional)
 *
 * Returns { update, close, setShown, destroy }.
 */
function mountAnnotations(options) {
  const { scene, items, layer, faceSize } = options;
  const resolve = options.resolve || ((path) => path);
  const texts = Object.assign({ close: 'Close', more: 'Learn more', previous: 'Previous photo', next: 'Next photo', enlarge: 'Enlarge photo' }, options.texts);
  const view = scene.view();
  const container = scene.hotspotContainer();
  let shown = true;
  let open = null;
  let card = null;
  let enlarged = null;
  let frame = 0;
  let destroyed = false;

  const element = (tag, className, textContent) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (textContent) node.textContent = textContent;
    return node;
  };
  // A press on a pin or the card must not also drag the view.
  const shield = (node) => {
    for (const type of ['pointerdown', 'mousedown', 'touchstart']) node.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
  };

  const pins = items.map((item) => {
    const wrap = element('div', 'ann');
    const button = element('button', 'ann-pin');
    button.type = 'button';
    button.setAttribute('aria-label', item.title);
    button.setAttribute('aria-expanded', 'false');
    const label = element('span', 'ann-pin__label', item.title);
    button.append(label, element('span', 'ann-pin__dot'));
    wrap.dataset.state = 'hidden';
    wrap.append(button);
    shield(button);
    const pin = { item, wrap, button, label, state: 'hidden', size: null, visible: false, at: null };
    pin.hotspot = container.createHotspot(wrap, { yaw: item.yaw, pitch: item.pitch });
    button.addEventListener('click', () => (open === pin ? close() : show(pin)));
    button.addEventListener('pointerenter', () => options.onHover && options.onHover());
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !open) return;
      event.stopPropagation();
      close();
    });
    return pin;
  });

  function close(returnFocus) {
    if (!open) return;
    const pin = open;
    const focused = card.contains(document.activeElement);
    if (enlarged) enlarged.close();
    open = null;
    card.remove();
    card = null;
    pin.button.setAttribute('aria-expanded', 'false');
    if (returnFocus !== false && focused) pin.button.focus({ preventScroll: true });
    if (options.onOpen) options.onOpen(false);
    schedule();
  }

  /**
   * A row of photos that swipes, with arrows and a counter when there are several. With `onPick`
   * each photo is a button. A photo that fails to load is left out.
   */
  function gallery(title, sources, start, onPick) {
    const node = element('div', 'ann-gallery');
    const strip = element('div', 'ann-gallery__strip');
    const previous = element('button', 'ann-gallery__arrow ann-gallery__arrow--previous', '\u2039');
    const next = element('button', 'ann-gallery__arrow ann-gallery__arrow--next', '\u203a');
    const count = element('span', 'ann-gallery__count');
    const slides = [];
    let current = start;
    const refresh = () => {
      current = Math.max(0, Math.min(slides.length - 1, current));
      node.dataset.count = String(slides.length);
      count.textContent = `${current + 1} / ${slides.length}`;
      previous.disabled = current === 0;
      next.disabled = current === slides.length - 1;
      slides.forEach((slide, k) => {
        const image = slide.querySelector('img');
        image.alt = `${title}, ${k + 1} / ${slides.length}`;
        if (onPick) slide.setAttribute('aria-label', `${texts.enlarge}: ${image.alt}`);
      });
    };
    const go = (k, smooth) => {
      const slide = slides[Math.max(0, Math.min(slides.length - 1, k))];
      if (!slide) return;
      const calm = !smooth || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      strip.scrollTo({ left: slide.offsetLeft, behavior: calm ? 'instant' : 'smooth' });
      current = slides.indexOf(slide);
      refresh();
    };
    for (const path of sources) {
      const slide = element(onPick ? 'button' : 'div', 'ann-gallery__slide');
      if (onPick) {
        slide.type = 'button';
        slide.addEventListener('click', () => onPick(slides.map((s) => s.source), slides.indexOf(slide), slide));
      }
      slide.source = path;
      const image = element('img');
      image.draggable = false;
      image.addEventListener('error', () => {
        slide.remove();
        slides.splice(slides.indexOf(slide), 1);
        if (slides.length) refresh();
        else node.remove();
      });
      const address = resolve(path);
      if (typeof address === 'string') image.src = address;
      else address.then((url) => { image.src = url; }, () => image.dispatchEvent(new Event('error')));
      slide.append(image);
      slides.push(slide);
      strip.append(slide);
    }
    previous.type = 'button';
    next.type = 'button';
    previous.setAttribute('aria-label', texts.previous);
    next.setAttribute('aria-label', texts.next);
    previous.addEventListener('click', () => go(current - 1, true));
    next.addEventListener('click', () => go(current + 1, true));
    // After a swipe, the photo nearest the start of the row is the current one.
    let settle = 0;
    strip.addEventListener('scroll', () => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        let best = 0;
        slides.forEach((slide, k) => {
          if (Math.abs(slide.offsetLeft - strip.scrollLeft) < Math.abs(slides[best].offsetLeft - strip.scrollLeft)) best = k;
        });
        if (slides.length && best !== current) {
          current = best;
          refresh();
        }
      }, 90);
    });
    node.append(strip, previous, next, count);
    refresh();
    return { node, go, step: (by) => go(current + by, true), index: () => current };
  }

  /** The photos over the whole window. A modal dialog, so it also works in fullscreen. */
  function enlarge(title, sources, start, from) {
    const dialog = element('dialog', 'ann-full');
    dialog.setAttribute('aria-label', title);
    const photos = gallery(title, sources, start, null);
    const shut = element('button', 'ann-full__close', '\u00d7');
    shut.type = 'button';
    shut.setAttribute('aria-label', texts.close);
    shut.addEventListener('click', () => dialog.close());
    dialog.append(photos.node, shut);
    shield(dialog);
    dialog.addEventListener('wheel', (event) => event.stopPropagation(), { passive: true });
    dialog.addEventListener('keydown', (event) => {
      // Escape closes the dialog by itself; it must not also close what is behind it.
      event.stopPropagation();
      if (event.key === 'ArrowLeft') photos.step(-1);
      else if (event.key === 'ArrowRight') photos.step(1);
    });
    dialog.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.classList.contains('ann-gallery__slide')) dialog.close();
    });
    dialog.addEventListener('close', () => {
      enlarged = null;
      dialog.remove();
      if (from.isConnected) from.focus({ preventScroll: true });
      schedule();
    });
    layer.append(dialog);
    enlarged = dialog;
    dialog.showModal();
    shut.focus({ preventScroll: true });
    photos.go(start, false);
    // The photo on screen stays on screen when the window is resized or the phone is turned.
    const keep = new ResizeObserver(() => photos.go(photos.index(), false));
    keep.observe(dialog);
    dialog.addEventListener('close', () => keep.disconnect());
  }

  function show(pin) {
    close(false);
    const { item } = pin;
    open = pin;
    card = element('div', 'ann-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', item.title);
    const shut = element('button', 'ann-card__close', '×');
    shut.type = 'button';
    shut.setAttribute('aria-label', texts.close);
    shut.addEventListener('click', () => close());
    const body = element('div', 'ann-card__body');
    body.append(element('p', 'ann-card__title', item.title));
    if (item.description) body.append(element('p', 'ann-card__text', item.description));
    if (item.link) {
      const link = element('a', 'ann-card__link', item.linkLabel || texts.more);
      link.href = item.link;
      if (/^https?:/i.test(item.link)) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      body.append(link);
    }
    const scroll = element('div', 'ann-card__scroll');
    if (item.images.length) scroll.append(gallery(item.title, item.images, 0, (sources, k, from) => enlarge(item.title, sources, k, from)).node);
    scroll.append(body);
    card.append(scroll, shut);
    shield(card);
    card.addEventListener('wheel', (event) => event.stopPropagation(), { passive: true });
    card.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') close();
    });
    layer.append(card);
    pin.button.setAttribute('aria-expanded', 'true');
    shut.focus({ preventScroll: true });
    if (options.onOpen) options.onOpen(true);
    update();
  }

  function update() {
    frame = 0;
    if (destroyed) return;
    const width = view.width();
    const height = view.height();
    if (!width || !height) return;
    const zoom = zoomOf(view.fov(), fovRange(width, height, faceSize, window.devicePixelRatio || 1));
    const candidates = [];
    for (const pin of pins) {
      const at = view.coordinatesToScreen({ yaw: pin.item.yaw, pitch: pin.item.pitch }, {});
      // Off screen counts as hidden: a pin nobody can see must not take keyboard focus.
      // Marzipano returns null for directions behind the camera.
      const inside = !!at && Number.isFinite(at.x) && Number.isFinite(at.y) && at.x >= 0 && at.x <= width && at.y >= 0 && at.y <= height;
      pin.at = at;
      pin.visible = shown && inside && inZoomRange(pin.item, zoom, pin.state !== 'hidden');
      if (!pin.visible) continue;
      // Behind the camera Marzipano takes a pin out of the layout; until it is back it measures 0.
      if (!pin.size || !pin.size.width) pin.size = { width: pin.label.offsetWidth, height: pin.label.offsetHeight + 14 };
      candidates.push({ id: pin, x: at.x, y: at.y, width: pin.size.width, height: pin.size.height, priority: pin === open ? -1 : pin.item.priority, was: pin.state === 'label' });
    }
    const labels = placeLabels(candidates);
    let unmeasured = false;
    for (const pin of pins) {
      const state = !pin.visible ? 'hidden' : labels.has(pin) ? 'label' : 'dot';
      if (pin.visible && !pin.size.width) unmeasured = true;
      if (state !== pin.state) {
        pin.state = state;
        pin.wrap.dataset.state = state;
      }
      pin.wrap.style.zIndex = pin === open ? '2' : state === 'label' ? '1' : '0';
    }
    if (unmeasured) schedule();
    if (!open) return;
    if (!open.visible) {
      // Turning a phone while a photo fills the screen can push the pin out of view.
      if (enlarged) return;
      close(false);
      return;
    }
    // Wide screens: beside the pin. Narrow ones: the stylesheet makes it a panel along the bottom.
    const sheet = width < 640;
    card.classList.toggle('ann-card--sheet', sheet);
    if (sheet) {
      card.style.transform = '';
      return;
    }
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const gap = Math.max(24, open.size.width / 2 + 12);
    const right = open.at.x + gap;
    const x = right + w + 12 <= width ? right : Math.max(12, open.at.x - gap - w);
    const y = Math.max(12, Math.min(height - h - 12, open.at.y - h / 2));
    card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function schedule() {
    if (!frame && !destroyed) frame = requestAnimationFrame(update);
  }

  view.addEventListener('change', schedule);
  // Label sizes depend on the font, which may arrive after the first measurement.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      for (const pin of pins) pin.size = null;
      schedule();
    });
  }
  schedule();

  return {
    update: schedule,
    close: () => close(false),
    setShown(value) {
      shown = value;
      if (!value) close(false);
      schedule();
    },
    destroy() {
      close(false);
      destroyed = true;
      cancelAnimationFrame(frame);
      view.removeEventListener('change', schedule);
      for (const pin of pins) if (container.hasHotspot(pin.hotspot)) container.destroyHotspot(pin.hotspot);
    },
  };
}

return { MAX_VFOV, MAX_HFOV, fovRange, zoomOf, fovOf, inZoomRange, placeLabels, safeUrl, parseAnnotations, loadAnnotations, mountAnnotations };
})();
