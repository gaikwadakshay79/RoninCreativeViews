/**
 * The viewer of an exported tour (viewer.js). It looks and behaves like the Ronin Creative site's
 * viewer: scene name top left, compass top right, scene thumbnails and a toolbar along the bottom,
 * a slow turn that rests while the visitor looks around, and annotations.
 *
 * A classic script without dependencies beyond Marzipano, data.js and annotations.js. It writes
 * names from data.js as text, never as HTML.
 */
(function () {
  'use strict';

  var DEG = Math.PI / 180;
  /** Slow turn, radians a second, and how long the view rests after the visitor lets go. */
  var TURN_SPEED = 0.2;
  var RESUME_AFTER_MS = 3000;
  var ZOOM_STEP = 12 * DEG;

  var data = window.APP_DATA;
  /** Set by lock.js in a password-protected tour, whose tiles and pictures are encrypted. */
  var lock = window.TOUR_LOCK || null;
  var settings = data.settings || {};
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Inside another page's frame, a vertical swipe and the wheel belong to that page. */
  var framed = window.self !== window.top;

  var stage = document.getElementById('stage');
  var mount = document.getElementById('pano');
  var hint = document.getElementById('hint');
  var title = document.getElementById('title');
  var compass = document.getElementById('compass');
  var dial = document.getElementById('dial');
  var thumbs = document.getElementById('thumbs');
  var note = document.getElementById('note');
  var closeButton = document.getElementById('close');
  var layer = document.getElementById('annotations');
  var buttons = {};
  ['in', 'out', 'turn', 'reset', 'ann', 'share', 'full'].forEach(function (id) { buttons[id] = document.getElementById('tool-' + id); });

  function label(button, text) {
    button.setAttribute('aria-label', text);
    button.title = text;
  }
  function slugOf(name) {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  function fail() {
    document.getElementById('error').hidden = false;
    stage.classList.add('pano-stage--failed');
  }

  var viewer;
  try {
    viewer = new Marzipano.Viewer(mount, { controls: { mouseViewMode: settings.mouseViewMode || 'drag', scrollZoom: !framed } });
  } catch (error) {
    fail();
    return;
  }

  var ready = false;
  viewer.stage().addEventListener('renderComplete', function (stable) {
    if (!stable || ready) return;
    ready = true;
    hint.textContent = 'Drag to look around';
    sync();
  });

  var current = 0;
  var scenes = data.scenes.map(function (item, index) {
    var tiles = 'tiles/' + item.id;
    var view = new Marzipano.RectilinearView(item.initialViewParameters, Marzipano.RectilinearView.limit.traditional(item.faceSize, 100 * DEG, 120 * DEG));
    var scene = viewer.createScene({
      source: lock ? lock.source(tiles) : Marzipano.ImageUrlSource.fromString(tiles + '/{z}/{f}/{y}/{x}.jpg', { cubeMapPreviewUrl: tiles + '/preview.jpg' }),
      geometry: new Marzipano.CubeGeometry(item.levels),
      view: view,
      pinFirstLevel: true,
    });
    // A missing tile later on only leaves a blurrier patch; fail only if nothing could be drawn.
    scene.layer().textureStore().addEventListener('textureError', function () { if (!ready && index === current) fail(); });
    var frame = 0;
    view.addEventListener('change', function () {
      if (frame || index !== current) return;
      frame = requestAnimationFrame(function () { frame = 0; turnDial(); });
    });
    return { data: item, scene: scene, view: view, slug: slugOf(item.name), annotations: null };
  });

  // ---- Scenes ----
  if (scenes.length > 1) {
    thumbs.hidden = false;
    scenes.forEach(function (item, index) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'pano-thumb';
      label(button, item.data.name);
      // The face the scene opens on, at the first level held in one tile.
      var quarter = ((Math.round(item.data.initialViewParameters.yaw / (Math.PI / 2)) % 4) + 4) % 4;
      var level = item.data.levels.findIndex(function (l) { return !l.fallbackOnly && l.size <= l.tileSize; });
      if (level >= 0) {
        var image = document.createElement('img');
        image.alt = '';
        image.width = 96;
        image.height = 64;
        var face = 'tiles/' + item.data.id + '/' + level + '/' + ['f', 'r', 'b', 'l'][quarter] + '/0/0.jpg';
        if (lock) lock.picture(face).then(function (url) { image.src = url; }, function () {});
        else image.src = face;
        button.append(image);
      }
      var number = document.createElement('span');
      number.className = 'pano-thumb__name';
      number.setAttribute('aria-hidden', 'true');
      number.textContent = String(index + 1);
      button.append(number);
      button.addEventListener('click', function () { if (index !== current) show(index); });
      thumbs.append(button);
    });
  }

  function show(index, look) {
    scenes.forEach(function (item) { if (item.annotations) item.annotations.close(); });
    current = index;
    var item = scenes[index];
    if (look) item.view.setParameters(look);
    item.scene.switchTo({ transitionDuration: calm ? 0 : 400 });
    title.textContent = item.data.name;
    Array.prototype.forEach.call(thumbs.children, function (button, k) { button.setAttribute('aria-pressed', String(k === index)); });
    // A compass that guesses would mislead: it shows only where north is known.
    compass.hidden = !Number.isFinite(item.data.north);
    buttons.ann.hidden = !item.annotations;
    turnDial();
  }

  // ---- Compass ----
  function turnDial() {
    var item = scenes[current];
    if (Number.isFinite(item.data.north)) dial.style.transform = 'rotate(' + (item.data.north - item.view.yaw() / DEG) + 'deg)';
  }
  function lookTo(target) {
    viewer.stopMovement();
    scenes[current].scene.lookTo(target, { transitionDuration: calm ? 0 : 900 });
  }
  compass.addEventListener('click', function () {
    var item = scenes[current];
    lookTo({ yaw: item.data.north * DEG, pitch: item.view.pitch(), fov: item.view.fov() });
  });

  // ---- Slow turn ----
  var rotate = Marzipano.autorotate({ yawSpeed: TURN_SPEED, targetPitch: null, targetFov: null });
  var held = calm || !settings.autorotateEnabled;
  var reading = false;
  var focused = false;
  function sync() {
    if (held || reading || focused || !ready) {
      viewer.setIdleMovement(Infinity, null);
      viewer.stopMovement();
    } else {
      viewer.startMovement(rotate);
      viewer.setIdleMovement(RESUME_AFTER_MS, rotate);
    }
    buttons.turn.setAttribute('aria-pressed', String(held));
    buttons.turn.dataset.icon = held ? 'play' : 'pause';
    label(buttons.turn, held ? 'Start turning the view' : 'Stop turning the view');
  }
  // Keyboard focus rests the view; a mouse click on a button also focuses it and must not.
  stage.addEventListener('focusin', function (event) {
    if (!event.target.matches(':focus-visible')) return;
    focused = true;
    sync();
  });
  stage.addEventListener('focusout', function () { focused = false; sync(); });
  buttons.turn.addEventListener('click', function () { held = !held; sync(); });

  // ---- Zoom and reset ----
  buttons.in.addEventListener('click', function () { scenes[current].view.offsetFov(-ZOOM_STEP); });
  buttons.out.addEventListener('click', function () { scenes[current].view.offsetFov(ZOOM_STEP); });
  buttons.reset.addEventListener('click', function () { lookTo(scenes[current].data.initialViewParameters); });

  // ---- Keyboard ----
  document.addEventListener('keydown', function (event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    var view = scenes[current].view;
    var step = 8 * DEG;
    if (event.key === 'ArrowLeft') view.offsetYaw(-step);
    else if (event.key === 'ArrowRight') view.offsetYaw(step);
    else if (event.key === 'ArrowUp') view.offsetPitch(-step);
    else if (event.key === 'ArrowDown') view.offsetPitch(step);
    else if (event.key === '+' || event.key === '=') view.offsetFov(-ZOOM_STEP);
    else if (event.key === '-') view.offsetFov(ZOOM_STEP);
    else return;
    viewer.breakIdleMovement();
    event.preventDefault();
  });

  // ---- Annotations ----
  var shown = true;
  (lock ? Promise.resolve(TourAnnotations.parseAnnotations(lock.annotations)) : TourAnnotations.loadAnnotations('annotations.json')).then(function (all) {
    scenes.forEach(function (item) {
      var items = all[item.data.id];
      if (!items || !items.length) return;
      item.annotations = TourAnnotations.mountAnnotations({
        scene: item.scene,
        items: items,
        layer: layer,
        faceSize: item.data.faceSize,
        resolve: lock ? lock.picture : undefined,
        onOpen: function (open) { reading = open; sync(); },
        onHover: function () { viewer.breakIdleMovement(); },
      });
      item.annotations.setShown(shown);
    });
    buttons.ann.hidden = !scenes[current].annotations;
  });
  buttons.ann.addEventListener('click', function () {
    shown = !shown;
    buttons.ann.dataset.icon = shown ? 'pin' : 'pin-off';
    label(buttons.ann, shown ? 'Hide annotations' : 'Show annotations');
    scenes.forEach(function (item) { if (item.annotations) item.annotations.setShown(shown); });
  });

  // ---- Sharing: the address holds the scene and the direction, as #view=scene,yaw,pitch,fov ----
  function readLink() {
    var match = /^#view=([^,]*),(-?[\d.]+),(-?[\d.]+),([\d.]+)$/.exec(window.location.hash);
    if (!match) return null;
    var index = scenes.findIndex(function (item) { return item.slug === match[1]; });
    var look = { yaw: Number(match[2]) * DEG, pitch: Number(match[3]) * DEG, fov: Number(match[4]) * DEG };
    var valid = index >= 0 && Math.abs(look.pitch) <= 90 * DEG && look.fov > 0 && look.fov < 180 * DEG && Number.isFinite(look.yaw);
    return valid ? { index: index, look: look } : null;
  }
  function currentLink() {
    var item = scenes[current];
    var view = item.view;
    var yaw = Math.atan2(Math.sin(view.yaw()), Math.cos(view.yaw()));
    var token = [item.slug, (yaw / DEG).toFixed(1), (view.pitch() / DEG).toFixed(1), (view.fov() / DEG).toFixed(1)].join(',');
    return window.location.href.split('#')[0] + '#view=' + token;
  }
  function copy(text) {
    if (window.isSecureContext && navigator.clipboard) return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return copyOldWay(text); });
    return Promise.resolve(copyOldWay(text));
  }
  function copyOldWay(text) {
    var field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    stage.append(field);
    field.select();
    try { return document.execCommand('copy'); } catch (error) { return false; } finally { field.remove(); buttons.share.focus({ preventScroll: true }); }
  }
  var noteTimer = 0;
  buttons.share.addEventListener('click', function () {
    var url = currentLink();
    function copyInstead() {
      copy(url).then(function (done) {
        if (!done) { window.prompt('Copy this link', url); return; }
        note.textContent = 'Link copied';
        note.className = 'share-note';
        buttons.share.dataset.icon = 'check';
        clearTimeout(noteTimer);
        noteTimer = setTimeout(function () { note.textContent = ''; note.className = 'visually-hidden'; buttons.share.dataset.icon = 'share'; }, 2200);
      });
    }
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      navigator.share({ title: document.title + ': ' + scenes[current].data.name, url: url }).catch(function (error) { if (error.name !== 'AbortError') copyInstead(); });
    } else copyInstead();
  });
  window.addEventListener('hashchange', function () {
    var link = readLink();
    if (!link) return;
    held = true;
    sync();
    show(link.index, link.look);
  });

  // ---- Fullscreen ----
  function isFull() { return document.fullscreenElement === stage; }
  function toggleFull() {
    if (isFull()) document.exitFullscreen();
    else stage.requestFullscreen().catch(function () {});
  }
  // Phones without the Fullscreen API already give the tour the whole window.
  buttons.full.hidden = settings.fullscreenButton === false || !document.fullscreenEnabled || !stage.requestFullscreen;
  buttons.full.addEventListener('click', toggleFull);
  closeButton.addEventListener('click', toggleFull);
  document.addEventListener('fullscreenchange', function () {
    var full = isFull();
    stage.classList.toggle('pano-stage--immersive', full);
    closeButton.hidden = !full;
    buttons.full.dataset.icon = full ? 'minimize' : 'maximize';
    buttons.full.setAttribute('aria-pressed', String(full));
    label(buttons.full, full ? 'Leave fullscreen' : 'View the panorama fullscreen');
    touchMode();
    viewer.updateSize();
  });

  // ---- Touch ----
  function inPage() { return framed && !isFull(); }
  function touchMode() {
    var value = inPage() ? 'pan-y' : 'none';
    mount.style.touchAction = value;
    mount.querySelectorAll('*').forEach(function (element) { if (element.style.touchAction) element.style.touchAction = value; });
    if (inPage()) viewer.controls().disableMethod('touchView');
    else viewer.controls().enableMethod('touchView');
  }
  // In a frame one finger dragged sideways turns the view; a vertical swipe scrolls the page.
  var touches = new Set();
  var pointer = null;
  var startX = 0;
  var lastX = 0;
  var turning = false;
  mount.addEventListener('pointerdown', function (event) {
    if (event.pointerType !== 'touch') return;
    touches.add(event.pointerId);
    pointer = touches.size === 1 ? event.pointerId : null;
    startX = lastX = event.clientX;
    turning = false;
  });
  mount.addEventListener('pointermove', function (event) {
    if (event.pointerId !== pointer || !inPage()) return;
    if (!turning) {
      if (Math.abs(event.clientX - startX) < 8) return;
      turning = true;
      lastX = event.clientX;
      return;
    }
    var view = scenes[current].view;
    var box = mount.getBoundingClientRect();
    var hfov = 2 * Math.atan(Math.tan(view.fov() / 2) * (box.width / box.height));
    view.offsetYaw((-(event.clientX - lastX) / box.width) * hfov);
    lastX = event.clientX;
    viewer.breakIdleMovement();
  });
  ['pointerup', 'pointercancel'].forEach(function (type) {
    mount.addEventListener(type, function (event) {
      touches.delete(event.pointerId);
      if (event.pointerId === pointer) pointer = null;
    });
  });

  touchMode();
  sync();
  var link = readLink();
  if (link) { held = true; sync(); }
  show(link ? link.index : 0, link && link.look);
})();
