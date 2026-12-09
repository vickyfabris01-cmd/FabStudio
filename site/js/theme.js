// Light and dark. By default the site follows the device. The header button cycles Auto > Light > Dark and the
// choice is remembered on this device. Loaded in <head> (not as a module) so the page never flashes the wrong theme.
(function () {
  var KEY = 'fp.theme';
  var ORDER = ['auto', 'light', 'dark'];
  var NAME = { auto: 'follows your device', light: 'light', dark: 'dark' };
  var ICON = {
    auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/>',
    dark: '<path d="M20 14.5A8.5 8.5 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z"/>'
  };
  var device = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  var choice = 'auto';
  try { var saved = localStorage.getItem(KEY); if (ORDER.indexOf(saved) > -1) choice = saved; } catch (e) { /* private mode */ }

  function apply() {
    var theme = choice === 'auto' ? (device && device.matches ? 'light' : 'dark') : choice;
    document.documentElement.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#ffffff' : '#14121a');
    var btn = document.getElementById('themebtn');
    if (!btn) return;
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICON[choice] + '</svg>';
    var label = 'Theme: ' + NAME[choice] + '. Tap to change.';
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }

  apply();
  if (device && device.addEventListener) device.addEventListener('change', apply);
  window.addEventListener('storage', function (e) { if (e.key === KEY) { choice = ORDER.indexOf(e.newValue) > -1 ? e.newValue : 'auto'; apply(); } });
  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.getElementById('themebtn');
    if (btn) btn.addEventListener('click', function () {
      choice = ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length];
      try { localStorage.setItem(KEY, choice); } catch (e) { /* kept for this page only */ }
      apply();
    });
    apply();
  });
})();
