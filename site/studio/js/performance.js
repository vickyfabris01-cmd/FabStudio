// The Performance page: tabs Overall, Lives and Posts. Only numbers that are saved are shown (see stats-data.js).
import { h } from './ui.js';
import { loadStats, summarize, fmtLiveTime, loadAccounts, accountSeries } from './stats-data.js';

// The graph library (Chart.js, self-hosted) is only loaded when this page needs it.
let chartLib = null;
const loadChart = () => window.Chart ? Promise.resolve(window.Chart) : (chartLib ||= new Promise((res, rej) => {
  const s = document.createElement('script');
  s.src = '/shared/vendor/chart.umd.js';
  s.onload = () => res(window.Chart);
  s.onerror = () => { chartLib = null; rej(new Error('The graph could not load.')); };
  document.head.append(s);
}));

export async function performanceView(nav) {
  const body = h('div', { class: 'perf-body' }, h('p', { class: 'muted' }, 'Loading the numbers…'));
  const names = [['overall', 'Overall'], ['lives', 'Lives'], ['posts', 'Posts']];
  const tabs = h('div', { class: 'row c-tabs perf-tabs' });
  const el = h('section', { class: 'view perf' }, h('div', { class: 'toolbar' }, h('h2', {}, 'Performance')), tabs, body);
  let data = null; let tab = 'overall'; let acc; let chart = null; let accRange = 30;   // acc: undefined = loading, null = not available

  const stat = (label, value, sub) => h('div', { class: 'home-tile' }, h('span', { class: 'muted small' }, label), h('b', {}, value == null ? '–' : String(value)), sub ? h('span', { class: 'muted small' }, sub) : null);
  const rank = (title, list, f, unit, open) => h('div', { class: 'perf-col card' }, h('h3', {}, title),
    list.length ? h('ol', { class: 'perf-list' }, list.map((x) => h('li', {}, h('button', { class: 'perf-row', type: 'button', onclick: () => open(x.id) }, h('span', { class: 'grow perf-t' }, x.title), h('b', {}, String(f(x))), h('span', { class: 'muted small' }, ' ' + unit)))))
      : h('p', { class: 'muted small' }, 'Nothing yet.'));

  // Total accounts: two tiles and a line graph of the total over time.
  function accountsCard() {
    if (acc === undefined) return h('p', { class: 'muted small' }, 'Loading accounts…');
    if (acc === null) return h('p', { class: 'muted small' }, 'Accounts are not available yet. Run migration 018_accounts_and_suggestion_variety.sql in Supabase.');
    const canvas = h('canvas', { 'aria-label': 'Total accounts over time', role: 'img' });
    const series = accountSeries(acc, accRange);
    const ranges = [[7, '7 days'], [30, '30 days'], [0, 'All']];
    const btns = h('div', { class: 'row c-tabs' }, ranges.map(([r, l]) => h('button', { class: 'tab' + (r === accRange ? ' on' : ''), type: 'button', onclick: () => { accRange = r; paint(); } }, l)));
    const card = h('div', { class: 'card acc-card' }, h('h3', {}, 'Accounts'),
      h('div', { class: 'perf-tiles' }, stat('Total accounts', acc.total), stat(accRange ? `New in ${accRange} days` : 'Since the first account', series.added)),
      btns, h('div', { class: 'acc-chart' }, canvas));
    loadChart().then((Chart) => {
      if (!canvas.isConnected) return;
      const css = getComputedStyle(document.documentElement);
      const accent = css.getPropertyValue('--accent').trim() || '#86c4ad';
      const muted = css.getPropertyValue('--muted').trim() || '#9a93a8';
      chart = new Chart(canvas, {
        type: 'line',
        data: { labels: series.labels, datasets: [{ label: 'Total accounts', data: series.totals, borderColor: accent, backgroundColor: accent + '2a', fill: true, tension: 0.25, pointRadius: series.labels.length > 40 ? 0 : 3, borderWidth: 2 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { grid: { display: false }, ticks: { color: muted, maxTicksLimit: 6 } }, y: { beginAtZero: true, grid: { color: 'rgba(128,128,128,.18)' }, ticks: { color: muted, precision: 0 } } },
        },
      });
    }, (e) => canvas.replaceWith(h('p', { class: 'muted small' }, e.message || 'The graph could not load.')));
    return card;
  }

  function paint() {
    if (chart) { chart.destroy(); chart = null; }
    tabs.replaceChildren(...names.map(([k, l]) => h('button', { class: 'tab' + (k === tab ? ' on' : ''), type: 'button', onclick: () => { tab = k; paint(); } }, l)));
    if (!data) return;
    const s = summarize(data);
    const openLive = (id) => nav.openLive(id); const openPost = (id) => nav.open(id);
    if (tab === 'overall') {
      body.replaceChildren(h('div', { class: 'perf-tiles' },
        stat('Views, posts', s.postViews), stat('Views, lives', s.liveViews), stat('Likes, posts', s.likes), stat('Comments, posts', s.comments),
        stat('Posts', s.postCount), stat('Lives', s.liveCount), stat('Total live time', s.liveMinutes ? fmtLiveTime(s.liveMinutes) : null),
        stat('Highest peak watching', s.highestPeak || null), stat('Love on lives', s.liveLove), stat('Chat messages in lives', s.liveChats)),
      accountsCard(),
      h('p', { class: 'muted small' }, 'Love on posts is no longer counted. Figures come from what is saved online.'));
    } else if (tab === 'lives') {
      body.replaceChildren(h('div', { class: 'perf-cols' },
        rank('Most watched', s.rank.liveViews, (l) => l.views, 'views', openLive),
        rank('Highest peak', s.rank.livePeak, (l) => l.peak, 'watching', openLive),
        rank('Most loved', s.rank.liveLove, (l) => l.love, 'love', openLive)));
    } else {
      body.replaceChildren(h('div', { class: 'perf-cols' },
        rank('Most viewed', s.rank.postViews, (p) => p.views, 'views', openPost),
        rank('Most liked', s.rank.postLikes, (p) => p.likes, 'likes', openPost),
        rank('Most commented', s.rank.postComments, (p) => p.comments, 'comments', openPost)));
    }
  }
  paint();
  loadAccounts().then((a) => { acc = a; paint(); });
  loadStats().then((d) => { data = d; paint(); }, (e) => { body.replaceChildren(h('p', { class: 'error' }, (e.message || String(e)) + (navigator.onLine ? ' Did you run migration 007_live_log.sql?' : ''))); });
  return el;
}
