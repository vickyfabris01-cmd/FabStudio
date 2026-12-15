// Wireframes (skeletons): grey shapes in the exact size of the real thing, shown while a page or its data is loading.
// A classic script (not a module) so it runs the moment the page is parsed: on a hard load the right wireframe is on
// screen before any other script has downloaded. The app (js/app.js) and the pages use window.fpSk afterwards.
(function () {
  var line = function (w, h) { return '<div class="sk sk-line" style="width:' + w + (h ? ';height:' + h : '') + '"></div>'; };
  var card = function () {
    return '<div class="skc"><div class="pc-thumb sk"></div><div class="pc-row"><div class="sk sk-av"></div>' +
      '<div class="pc-bar" style="flex:1">' + line('86%', '1rem') + line('48%', '.75rem') + '</div></div></div>';
  };
  var repeat = function (fn, n) { var s = ''; for (var i = 0; i < n; i++) s += fn(i); return s; };
  var pill = function (w) { return '<div class="sk sk-pill" style="width:' + w + 'px"></div>'; };

  var api = {
    cards: function (n) { return repeat(card, n || 8); },
    chips: function () { return pill(52) + pill(70) + pill(70) + pill(84) + pill(64); },
    // the home feed: the filter chips, then the cards
    home: function () { return '<nav class="chips sk-chips" aria-hidden="true">' + api.chips() + '</nav><div class="pgrid sk-grid" aria-hidden="true">' + api.cards(8) + '</div>'; },
    // the player page: the player, title, counts, the buttons, one comment, and the "More from Fabris" list
    poem: function () {
      return '<div class="ig sk-poem" aria-hidden="true">' +
        '<div class="player-wrap"><div class="sk sk-player"></div></div>' +
        '<div class="iteminfo">' + line('72%', '1.35rem') + '<div style="height:.5rem"></div>' + line('38%', '.8rem') + '<div style="height:.8rem"></div>' + line('94%', '.85rem') + '<div style="height:.4rem"></div>' + line('60%', '.85rem') + '</div>' +
        '<div class="itembar">' + pill(86) + pill(86) + '<span class="grow"></span>' + pill(92) + pill(40) + '</div>' +
        '<div class="crow sk"></div>' +
        '<section class="more sidefeed"><div class="sk sk-line" style="width:9rem;height:1.1rem;margin:.6rem 0 .2rem"></div><div class="pgrid">' + api.cards(3) + '</div></section>' +
        '</div>';
    },
    reel: function () { return '<div style="height:100%;background:#000" aria-hidden="true"></div>'; },
    search: function () { return '<div class="sk sk-field" aria-hidden="true"></div>'; },
    profile: function () {
      return '<div class="sk-profile" aria-hidden="true"><div class="sk sk-avatar"></div>' + line('11rem', '1.6rem') + line('15rem', '.8rem') +
        '<div style="height:1.2rem"></div><div class="sk-row">' + repeat(function () { return '<div class="sk sk-thumb"></div>'; }, 3) + '</div>' +
        '<div style="height:1.2rem"></div>' + line('100%', '3.2rem') + line('100%', '3.2rem') + '</div>';
    },
    text: function () {
      return '<div class="sk-text" aria-hidden="true">' + line('55%', '2rem') + '<div style="height:1rem"></div>' +
        repeat(function (i) { return line(i % 4 === 3 ? '62%' : '100%', '.9rem'); }, 9) + '</div>';
    },
    html: function (name) { return (api[name] || api.text)(); },
    // The first paint of a hard load: pick the wireframe from the address. The app removes it when the real page is ready.
    boot: function (outlet) {
      var p = location.pathname.replace(/index\.html$/, '');
      var main = document.createElement('main');
      main.setAttribute('data-boot', '');
      if (p === '/' || p === '') { main.className = 'wrap wide'; main.innerHTML = api.home(); }
      else if (/^\/p\/[0-9a-f-]{36}\/?$/i.test(p) || /^\/poem\/?$/.test(p)) { main.className = 'wrap'; main.id = 'poem'; main.innerHTML = api.poem(); }
      else if (/^\/r\/[0-9a-f-]{36}\/?$/i.test(p)) { main.className = 'reels'; main.style.cssText = 'position:fixed;inset:0;background:#000'; main.innerHTML = api.reel(); }
      else if (/^\/search\/?$/.test(p)) { main.className = 'wrap wide'; main.innerHTML = api.search(); }
      else if (/^\/profile\/?$/.test(p)) { main.className = 'wrap profile pf'; main.innerHTML = api.profile(); }
      else if (/^\/(policies|about)\/?$/.test(p)) { main.className = 'wrap prose'; main.innerHTML = api.text(); }
      else return;
      outlet.appendChild(main);
    },
  };
  window.fpSk = api;
})();
