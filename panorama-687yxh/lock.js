/**
 * The password screen of a protected tour (lock.js). Rebuilds the key from the password and
 * lock.json, decrypts tour.enc with it (a wrong password cannot), then starts viewer.js, which asks
 * window.TOUR_LOCK for tiles and pictures. The key exists only in this tab's memory.
 * Counterpart of src/engine/export/lock.ts.
 */
(function () {
  'use strict';

  var form = document.getElementById('lock');
  var input = document.getElementById('password');
  var button = document.getElementById('unlock');
  var note = document.getElementById('lock-note');
  var stage = document.getElementById('stage');
  var RETRY_MS = 10000;

  function say(text) { note.textContent = text; }
  function bytesOf(text) { return new TextEncoder().encode(text); }
  function locked(path) { return path.replace(/\.[a-z0-9]+$/i, '.enc'); }

  if (!window.crypto || !window.crypto.subtle) {
    say('This tour needs a secure connection. Open its https:// address.');
    input.disabled = button.disabled = true;
    return;
  }

  function get(path, signal) {
    return fetch(path, { signal: signal }).then(function (response) {
      if (!response.ok) throw new Error('Could not load ' + path);
      return response;
    });
  }

  function deriveKey(password, lock) {
    var salt = Uint8Array.from(atob(lock.salt), function (c) { return c.charCodeAt(0); });
    return crypto.subtle.importKey('raw', bytesOf(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']).then(function (material) {
      return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt, iterations: lock.iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    });
  }

  function decrypt(key, path, data) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(data, 0, 12), additionalData: bytesOf(path) }, key, new Uint8Array(data, 12));
  }

  function open(key, tour) {
    function load(path, signal) {
      var file = locked(path);
      return get(file, signal)
        .then(function (response) { return response.arrayBuffer(); })
        .then(function (data) { return decrypt(key, file, data); })
        .then(function (plain) { return URL.createObjectURL(new Blob([plain], { type: 'image/jpeg' })); });
    }

    /** A Marzipano source: like ImageUrlSource, with decryption between download and decoding. */
    function source(tiles) {
      return {
        loadAsset: function (view, tile, done) {
          var over = false;
          var abort = new AbortController();
          var stop = null;
          var timer = 0;
          var address = '';
          function finish(error, asset) {
            if (over) return;
            over = true;
            if (address) URL.revokeObjectURL(address);
            done(error, tile, asset);
          }
          var preview = tile.z === 0;
          var path = preview ? tiles + '/preview.jpg' : tiles + '/' + tile.z + '/' + tile.face + '/' + tile.y + '/' + tile.x + '.jpg';
          var rect = preview ? { x: 0, y: 'bdflru'.indexOf(tile.face) / 6, width: 1, height: 1 / 6 } : null;
          load(path, abort.signal).then(function (url) {
            if (over) { URL.revokeObjectURL(url); return; }
            address = url;
            stop = view.loadImage(url, rect, finish);
          }).catch(function (error) {
            // Marzipano asks again at once, so wait first.
            if (!over) timer = setTimeout(function () { finish(error); }, RETRY_MS);
          });
          return function cancel(error) {
            if (over) return;
            clearTimeout(timer);
            abort.abort();
            if (stop) stop(error);
            finish(error);
          };
        },
      };
    }

    var pictures = {};
    window.APP_DATA = tour.data;
    window.TOUR_LOCK = {
      annotations: tour.annotations,
      source: source,
      /** Address of a decrypted picture; kept, because pictures are shown again. */
      picture: function (path) { return pictures[path] || (pictures[path] = load(path)); },
    };
    document.title = tour.data.name;
    form.remove();
    stage.hidden = false;
    var script = document.createElement('script');
    script.src = 'viewer.js';
    document.body.append(script);
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!input.value) { say('Enter the password.'); input.focus(); return; }
    button.disabled = true;
    say('Opening…');
    Promise.all([
      get('lock.json').then(function (response) { return response.json(); }),
      get('tour.enc').then(function (response) { return response.arrayBuffer(); }),
    ]).then(function (files) {
      return deriveKey(input.value, files[0]).then(function (key) {
        return decrypt(key, 'tour.enc', files[1]).then(function (plain) {
          input.value = '';
          open(key, JSON.parse(new TextDecoder().decode(plain)));
        }, function () {
          say('Wrong password.');
          input.setAttribute('aria-invalid', 'true');
          input.select();
        });
      });
    }).catch(function () {
      say('The tour could not be loaded. Check your connection and try again.');
    }).then(function () { button.disabled = false; });
  });
  input.addEventListener('input', function () { input.removeAttribute('aria-invalid'); say(''); });
}());
