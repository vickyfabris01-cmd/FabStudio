// Light and dark. By default the site follows the device. A three-way control (Auto, Light, Dark) sits in the footer
// of the home and policies pages and in the account menu; the choice is remembered on this device.
// Loaded in <head> (not as a module) so the page never flashes the wrong theme.
(function () {
  var KEY = 'fp.theme';
  var ORDER = ['auto', 'light', 'dark'];
  var LABEL = { auto: 'Auto', light: 'Light', dark: 'Dark' };
  var ICON = {
    auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/>',
    dark: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>'
  };
  var device = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  var choice = 'auto';
  try { var saved = localStorage.getItem(KEY); if (ORDER.indexOf(saved) > -1) choice = saved; } catch (e) { /* private mode */ }

  function apply() {
    var theme = choice === 'auto' ? (device && device.matches ? 'light' : 'dark') : choice;
    document.documentElement.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#ffffff' : '#14121a');
    var all = document.querySelectorAll('.theme-ctl button');
    for (var i = 0; i < all.length; i++) all[i].setAttribute('aria-pressed', all[i].getAttribute('data-choice') === choice ? 'true' : 'false');
  }
  function set(next) {
    if (ORDER.indexOf(next) < 0) return;
    choice = next;
    try { localStorage.setItem(KEY, choice); } catch (e) { /* kept for this page only */ }
    apply();
  }
  // A fresh control each time (the footer and the account menu each get their own).
  function control() {
    var box = document.createElement('div');
    box.className = 'theme-ctl';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Theme');
    ORDER.forEach(function (k) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-choice', k);
      b.setAttribute('aria-pressed', k === choice ? 'true' : 'false');
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICON[k] + '</svg><span>' + LABEL[k] + '</span>';
      b.addEventListener('click', function (e) { e.stopPropagation(); set(k); });
      box.appendChild(b);
    });
    return box;
  }
  window.fpTheme = { control: control, get: function () { return choice; }, set: set };

  apply();
  if (device && device.addEventListener) device.addEventListener('change', apply);
  window.addEventListener('storage', function (e) { if (e.key === KEY) { choice = ORDER.indexOf(e.newValue) > -1 ? e.newValue : 'auto'; apply(); } });
  // The footer's theme control (home and policies). Called once on load: the footer is part of the app shell and stays across page changes (js/app.js).
  function mountFooter() {
    var foot = document.querySelector('footer.foot');
    if (!foot || foot.querySelector('.foot-theme')) return;
    var box = document.createElement('div');
    box.className = 'foot-theme';
    var label = document.createElement('b');
    label.textContent = 'Theme';
    box.appendChild(label);
    box.appendChild(control());
    foot.appendChild(box);
  }
  window.fpTheme.mountFooter = mountFooter;
  document.addEventListener('DOMContentLoaded', function () { mountFooter(); apply(); });
})();
