// Runs first, before anything else, and written in old-style JavaScript on purpose: a phone never sees a
// blank page (AT-2). It sets the theme early, and if the app doesn't start, says why and offers Try again.
(function () {
  var root = document.documentElement, KEY = 'fs.settings';
  var pref = 'system';
  try { pref = (JSON.parse(localStorage.getItem(KEY)) || {}).theme || 'system'; } catch (e) { /* storage blocked */ }
  var dark = pref === 'dark' || (pref === 'system' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  root.setAttribute('data-theme', dark ? 'dark' : 'light');

  var started = false, shown = false;
  function text(tag, s, cls) { var el = document.createElement(tag); el.textContent = s; if (cls) el.className = cls; return el; }
  function show(title, why, detail) {
    var box = document.getElementById('app');
    if (started || shown || !box) return;
    shown = true;
    box.textContent = '';
    var wrap = text('div', '', 'boot boot-problem');
    wrap.setAttribute('role', 'alert');
    wrap.appendChild(text('h1', title));
    wrap.appendChild(text('p', why));
    if (detail) wrap.appendChild(text('p', detail, 'boot-detail'));
    var b = text('button', 'Try again', 'btn btn-primary');
    b.type = 'button';
    b.onclick = function () { location.reload(); };
    wrap.appendChild(b);
    box.appendChild(wrap);
  }
  // A script that fails to load (a target with a src) or to run. Pictures and fonts don't count.
  window.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t.tagName === 'SCRIPT') return show('Attic didn’t load completely', 'The connection to the HP dropped while opening. Check that this device is on your home Wi-Fi.', t.src);
    if (t && t !== window) return;
    show('Attic couldn’t start', 'This browser may be too old for Attic. Update it, or try another browser.', e.message);
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    show('Attic couldn’t start', 'Something went wrong while opening.', e.reason && e.reason.message);
  });
  var timer = setTimeout(function () {
    show('The HP isn’t answering', 'Check that the HP is on, and that this device is on your home Wi-Fi with any VPN off.', location.host);
  }, 15000);
  window.AtticBoot = { failed: function () { return shown; }, started: function () { started = true; clearTimeout(timer); } };
})();
