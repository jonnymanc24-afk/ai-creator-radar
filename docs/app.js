'use strict';
// Reads the JSON files described in CONTRACT.md. All file content is untrusted
// text: it goes in through textContent, and only https links become links.
{
const DIR = new URLSearchParams(location.search).has('sample') ? 'fixtures/data/' : 'data/';
const LATE_H = 16, OLD_H = 26;           // refreshes are up to 14 hours apart: one missed, then two missed
const GAP_MIN = 50;                      // below this an uncovered story is quiet on X, not a gap worth making
const FEEDS = [
  ['x_stories', 'X stories', 'stories'], ['coverage', 'YouTube coverage', 'stories'], ['packs', 'Content packs', 'packs'],
  ['claude_code', 'Claude Code', 'releases'], ['channel', 'Channel', 'latest_videos'], ['refresh_log', 'Refresh log', 'runs']];
const data = {}, raw = {}, problem = {};
let picked = null, tab = 'video', wide = matchMedia('(min-width:900px)');
let sweptOnce = false;

const $ = id => document.getElementById(id);
const arr = v => Array.isArray(v) ? v.filter(x => x != null) : [];
const num = v => typeof v === 'number' && isFinite(v) ? v : null;
const link = u => { try { const x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch { return null; } };
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(k => k != null && k !== false).map(k => k instanceof Node ? k : String(k)));
  return e;
}
function s(tag, props, ...kids) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props || {})) k.startsWith('on') ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  e.append(...kids); return e;
}
const a = (url, text) => { const u = link(url); return u ? h('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, text) : h('span', {}, text); };
const big = v => num(v) == null ? 'Unknown' : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
const count = (n, one, many) => `${big(n)} ${n === 1 ? one : many}`;
const ts = v => { const t = Date.parse(v); return isNaN(t) ? null : t; };
const day = v => ts(v) == null ? 'date unknown' : new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(ts(v));
const clock = v => ts(v) == null ? 'Time unknown' : new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(ts(v));
function agoText(t) {
  const m = Math.max(0, Math.round((Date.now() - t) / 6e4));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} days ago`;
}
const ago = v => ts(v) == null ? h('span', {}, 'time unknown') : h('span', { 'data-ago': ts(v) }, agoText(ts(v)));
const empty = (title, text) => h('div', { class: 'empty' }, h('b', {}, title), text);

/* ---- freshness ---- */
const stamp = k => k === 'refresh_log' ? ts(arr(data[k]?.runs)[0]?.finished_at ?? arr(data[k]?.runs)[0]?.started_at) : ts(data[k]?.generated_at);
function state(k) {
  if (problem[k] === 'missing') return ['late', 'waiting'];
  if (problem[k]) return ['bad', problem[k]];
  if (!data[k]) return ['wait', 'loading'];
  const t = stamp(k);
  if (t == null) return ['late', 'no timestamp'];
  const hrs = (Date.now() - t) / 36e5;
  return [hrs > OLD_H ? 'bad' : hrs > LATE_H ? 'late' : 'ok', agoText(t)];
}
function freshness() {
  document.querySelectorAll('[data-ago]').forEach(e => e.textContent = agoText(+e.dataset.ago));
  const st = FEEDS.map(([k, name]) => [name, ...state(k)]);
  $('feeds').replaceChildren(...st.map(([name, c, t]) => h('li', { 'data-s': c }, `${name}: ${t}`)));
  const missing = FEEDS.filter(([k]) => problem[k]).length, stale = st.filter(x => x[1] !== 'ok').length - missing;
  const run = arr(data.refresh_log?.runs)[0];
  const [c, t] = st.some(x => x[1] === 'wait') ? ['wait', 'Loading']
    : missing === FEEDS.length ? ['bad', 'No data yet']
    : missing ? ['late', `Waiting for ${missing} of ${FEEDS.length} feeds`]
    : stale ? [st.some(x => x[1] === 'bad') ? 'bad' : 'late', `${stale} of ${FEEDS.length} feeds out of date`]
    : run?.status === 'failed' ? ['bad', 'Last refresh failed']
    : run?.status === 'partial' ? ['late', 'Last refresh was partial'] : ['ok', 'All feeds current'];
  $('health').dataset.s = c;
  if ($('health').textContent !== t) $('health').textContent = t;
}
const missingBox = (k, what) => problem[k] === 'unreadable'
  ? empty(`${what} could not be read`, 'The file arrived but is damaged. The next refresh should replace it.')
  : empty(`No ${what[0].toLowerCase() + what.slice(1)} yet`, 'This fills in after the next refresh that includes it.');

/* ---- joining stories ---- */
const LEVEL = { open: 'Open gap', narrow: 'Narrow gap', covered: 'Covered', quiet: 'Quiet on X' };
function stories() {
  const cov = new Map(arr(data.coverage?.stories).map(c => [c.story_id, c]));
  const packs = new Map(arr(data.packs?.packs).map(p => [p.story_id, p]));
  return arr(data.x_stories?.stories).map(x => {
    const c = cov.get(x.id) || null;
    const checked = c && num(c.video_count) != null, score = checked ? num(c.gap_score) : null;   // no count means not checked, never a gap
    let level = checked && LEVEL[c.gap_level] ? c.gap_level : 'unknown';
    if (level === 'open' && (score ?? 0) < GAP_MIN) level = 'quiet';
    return { ...x, x: x.x || {}, cov: checked ? c : null, pack: packs.get(x.id) || null, score, level };
  }).sort((p, q) => (q.score ?? -1) - (p.score ?? -1) || (num(q.heat) ?? 0) - (num(p.heat) ?? 0));
}

/* ---- hero ---- */
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
function hero(list) {
  const open = list.filter(x => x.level === 'open').length, checked = list.some(x => x.cov);
  $('headline').textContent = !data.x_stories ? 'No X scan to show yet'
    : !list.length ? 'The last scan found no stories'
    : !checked ? 'Stories found, YouTube not checked yet'
    : open ? `${WORDS[open] || open} ${open === 1 ? 'story YouTube has' : 'stories YouTube has'} barely touched`
    : 'No open gaps right now';
  $('subline').textContent = !data.x_stories ? 'Gaps appear here after the first scan of X.'
    : !list.length ? 'The next scan runs later today.'
    : !checked ? 'Gap scores appear once coverage has been counted.'
    : `${open ? 'Widest' : 'Closest to one'}: ${list[0].title}`;
  $('scope').replaceChildren(list.length && checked ? scope(list.filter(x => x.score != null).slice(0, 9)) : scope([]));
}
function scope(list) {
  const C = 300, R = 268, svg = s('svg', { viewBox: '0 0 600 332', role: 'group', 'aria-label': 'Radar of stories. The further from the centre, the wider the gap.' });
  const arc = r => `M${C - r} ${C}A${r} ${r} 0 0 1 ${C + r} ${C}`;
  svg.append(s('path', { d: arc(R + 18) + 'Z', fill: 'var(--panel)' }));
  for (const f of [.25, .5, .75, 1]) svg.append(s('path', { d: arc(R * f), fill: 'none', stroke: 'var(--line)', 'stroke-width': f === 1 ? 2 : 1 }));
  for (let d = 0; d <= 180; d += 6) {
    const t = d * Math.PI / 180, q = d % 30 ? 8 : 18, x = Math.cos(t), y = Math.sin(t);
    svg.append(s('line', { x1: C + x * (R + 18), y1: C - y * (R + 18), x2: C + x * (R + 18 - q), y2: C - y * (R + 18 - q), stroke: 'var(--soft)', 'stroke-width': 1.5 }));
  }
  if (!sweptOnce && list.length) { svg.append(s('line', { class: 'sweep', x1: C, y1: C, x2: C - R, y2: C, stroke: 'var(--accent)', 'stroke-width': 3 })); sweptOnce = true; }
  const lab = (x, t, anchor) => { const e = s('text', { x, y: 324, 'text-anchor': anchor }); e.textContent = t; svg.append(e); };
  lab(C, 'well covered', 'middle'); lab(14, 'wide open', 'start'); lab(586, 'wide open', 'end');
  // Angle only spreads the blips out; distance is the gap score and size is heat on X.
  const n = list.length, order = [];
  for (let i = 0; i < n; i++) order.push((i * (n % 2 ? 2 : n / 2 % 2 ? n / 2 + 2 : n / 2 + 1)) % (n || 1));
  const slots = new Set(order).size === n ? order : list.map((_, i) => i);
  list.forEach((x, i) => {
    const t = (164 - (n > 1 ? slots[i] * 148 / (n - 1) : 74)) * Math.PI / 180, r = 34 + (R - 34 - 8) * Math.min(100, Math.max(0, x.score)) / 100;
    const cx = C + Math.cos(t) * r, cy = C - Math.sin(t) * r, go = () => pick(x.id, true);
    const g = s('g', { class: 'blip', 'data-l': x.level, 'data-id': x.id, tabindex: 0, role: 'button', 'aria-label': `${i + 1}. ${x.title}, gap score ${x.score}`, onclick: go, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } } },
      s('circle', { class: 'hit', cx, cy, r: 38 }), s('circle', { class: 'dot', cx, cy, r: 13 + (num(x.heat) ?? 40) * .12 }), s('text', { x: cx, y: cy, dy: '.34em' }));
    g.lastChild.textContent = i + 1; svg.append(g);
  });
  return svg;
}

/* ---- gap list ---- */
const videoCount = c => c.count_is_minimum ? `${big(c.video_count)}+ videos` : count(c.video_count, 'video', 'videos');
function gapList(list) {
  if (!data.x_stories) return $('list').replaceChildren(h('li', {}, missingBox('x_stories', 'Stories from X')));
  if (!list.length) return $('list').replaceChildren(h('li', {}, empty('Nothing took off on X', 'The scan ran and found no stories worth listing.')));
  // X hides view counts in signed-in searches. Without them X shows its heat, on its own 0-100 scale, since likes and views can't share one.
  const views = list.some(x => num(x.x.views) != null);
  $('gaps-note').textContent = views ? 'Bars compare views on X with views on YouTube for the same story.'
    : 'X bars show heat: likes, reposts and replies, with newer posts counting more. YouTube bars show views.';
  const top = Math.max(1, ...list.flatMap(x => [num(x.x.views) ?? 0, num(x.cov?.total_views) ?? 0]));
  const track = (cls, v, text) => h('span', { class: 'track ' + cls }, num(v) != null && h('i', { style: { width: `${v / top * 52}%` } }), h('span', {}, text));
  $('list').replaceChildren(...list.map((x, i) => h('li', { class: 'row', 'data-l': x.level, 'data-id': x.id },
    h('button', { class: 'pick', type: 'button', 'aria-expanded': 'false', onclick: () => pick(x.id) },
      h('span', { class: 'rank' }, i + 1), h('h3', {}, x.title || 'Untitled story'),
      h('span', { class: 'score' }, x.score ?? '?', h('small', {}, LEVEL[x.level] || 'Not checked')),
      h('span', { class: 'duel' },
        h('span', {}, 'X'), views ? track('', x.x.views, num(x.x.views) == null ? 'Views unknown' : `${big(x.x.views)} views`)
          : track('', num(x.heat) == null ? null : x.heat / 100 * top, num(x.x.likes) == null ? 'Likes unknown' : `${big(x.x.likes)} likes`),
        h('span', {}, 'YouTube'), track('yt', x.cov?.total_views, !x.cov ? 'Not checked yet' : x.cov.video_count === 0 ? 'No videos' : `${big(x.cov.total_views)} views, ${videoCount(x.cov)}`)),
      (x.pack || x.cov?.on_my_channel) && h('span', { class: 'ready' }, [x.pack && 'Content pack ready', x.cov?.on_my_channel && 'Already on the tracked channel'].filter(Boolean).join('. '))))));
}
function pick(id, scroll) {
  picked = !wide.matches && picked === id && !scroll ? null : id;
  showPicked();
  const row = [...document.querySelectorAll('.row')].find(r => r.dataset.id === id);
  if (scroll || (!wide.matches && picked)) row?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
}
function showPicked() {
  const list = stories();
  if (!list.some(x => x.id === picked)) picked = null;
  if (wide.matches && !picked) picked = list[0]?.id ?? null;
  document.querySelectorAll('.detail').forEach(e => e.remove());
  document.querySelectorAll('.blip').forEach(b => b.classList.toggle('on', b.dataset.id === picked));
  document.querySelectorAll('.row').forEach(r => {
    const on = r.dataset.id === picked; r.classList.toggle('on', on); r.firstChild.setAttribute('aria-expanded', on);
  });
  const x = list.find(x => x.id === picked); if (!x) return;
  const host = wide.matches ? $('side') : [...document.querySelectorAll('.row')].find(r => r.dataset.id === picked);
  host.append(detail(x));
}

/* ---- story detail and content pack ---- */
function detail(x) {
  const fact = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, big(v)));
  const posts = arr(x.top_posts), vids = arr(x.cov?.top_videos);
  return h('div', { class: 'detail' },
    wide.matches && h('h3', {}, x.title),
    x.summary && h('p', {}, x.summary),
    ts(x.first_seen_at) != null && h('p', { class: 'note' }, 'First seen on X ', ago(x.first_seen_at)),
    pack(x),
    Object.values(x.x).some(v => num(v) != null) && h('dl', { class: 'facts' }, fact('Posts', x.x.posts), fact('Likes', x.x.likes), fact('Reposts', x.x.reposts), fact('Replies', x.x.replies), num(x.x.views) != null && fact('Views', x.x.views)),
    h('div', { class: 'ev' },
      h('div', {}, h('h4', {}, 'Top posts on X'), posts.length ? h('ul', { class: 'links' }, posts.map(p => h('li', {}, p.text || 'Post text unavailable', h('small', {}, a(p.url, '@' + String(p.author_handle || 'unknown').replace(/^@/, '')), `, ${big(p.likes)} likes, `, ago(p.posted_at))))) : h('p', { class: 'note' }, 'No posts were saved for this story.')),
      h('div', {}, h('h4', {}, 'On YouTube so far'),
        x.cov?.on_my_channel && h('p', { class: 'note' }, 'The tracked channel has already covered this.'),
        x.cov?.stale && h('p', { class: 'note' }, 'This count is from an earlier refresh, checked ', ago(x.cov.checked_at), '.'),
        x.cov?.low_confidence && h('p', { class: 'note' }, 'Rough count: this story had no search terms of its own.'),
        vids.length ? h('ul', { class: 'links' }, vids.map(v => h('li', {}, a(v.url, v.title || 'Untitled video'), h('small', {}, `${v.channel || 'Unknown channel'}, ${big(v.views)} views, `, ago(v.published_at)))))
          : h('p', { class: 'note' }, !x.cov ? 'Coverage has not been checked yet.' : x.cov.video_count === 0 ? 'No videos found. You would be first.' : 'No videos were listed.'),
        arr(x.cov?.official_videos).length > 0 && h('p', { class: 'note' }, 'From the company itself, not counted: ', arr(x.cov.official_videos).flatMap((v, i) => [i ? ', ' : '', a(v.url, v.title || 'Untitled video')])))));
}
function copyBtn(text, what) {
  const b = h('button', { class: 'copy', type: 'button', 'aria-label': `Copy ${what}`, onclick: async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Select the text to copy'; }
    setTimeout(() => b.textContent = 'Copy', 2000);
  } }, 'Copy'); return b;
}
const block = (title, text, body) => h('div', { class: 'block' }, h('div', { class: 'bh' }, h('h4', {}, title), text && copyBtn(text, title.toLowerCase())), body);
// X counts a link as 23 and emoji or CJK characters as 2.
const xLength = t => [...new Intl.Segmenter().segment(t.replace(/https?:\/\/\S+/g, 'x'.repeat(23)))].reduce((n, { segment: g }) => n + (/\p{Extended_Pictographic}|[\u1100-\u1fff\u2e80-\uffef]/u.test(g) ? 2 : [...g].length), 0);
const none = what => h('p', { class: 'note' }, `This pack has no ${what}.`);
const PANES = {
  video: ['Video', p => { const v = p.video; if (!v) return none('video angle'); const t = v.thumbnail_text || '';
    return [h('div', { class: 'block' }, t && h('div', { class: 'thumb', role: 'img', 'aria-label': `Thumbnail mock-up: ${t}` }, h('b', { class: t.length > 22 ? 'long' : null }, t))),
      block('Title', v.title, h('p', { class: 'vt', style: { marginTop: 0 } }, v.title || 'No title')), block('Opening hook', v.hook, h('p', { class: 'say' }, v.hook || 'No hook'))]; }],
  short: ['Short', p => { const v = p.short_script; if (!v?.text) return none('Short script');
    return [block(num(v.seconds) == null ? 'Short script' : `${v.seconds}-second script`, v.text, h('p', { class: 'say' }, v.text)), h('p', { class: 'note', style: { marginTop: '10px' } }, `${v.text.trim().split(/\s+/).length} words`)]; }],
  carousel: ['Carousel', p => { const sl = arr(p.carousel?.slides); if (!sl.length) return none('carousel');
    const strip = h('div', { class: 'slides', tabindex: 0, role: 'group', 'aria-label': `${sl.length} carousel slides`, onkeydown: e => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); move(d); } } },
      sl.map((x, i) => h('div', { class: 'slide' }, h('div', {}, h('h5', {}, x.heading || ''), x.body && h('p', {}, x.body), h('span', {}, `${i + 1} of ${sl.length}`)))));
    const move = d => strip.scrollBy({ left: d * (strip.firstChild.offsetWidth + 10), behavior: 'smooth' });
    return [h('div', { class: 'bh', style: { marginBottom: '12px' } }, h('div', { class: 'nav' }, h('button', { type: 'button', 'aria-label': 'Previous slide', onclick: () => move(-1) }, '<'), h('button', { type: 'button', 'aria-label': 'Next slide', onclick: () => move(1) }, '>')),
      copyBtn(sl.map((x, i) => `${i + 1}. ${x.heading || ''}\n${x.body || ''}`).join('\n\n'), 'all slides')), strip]; }],
  post: ['X post', p => { const t = p.x_post; if (!t) return none('X post'); const n = xLength(t);
    return [block('X post', t, h('div', { class: 'post say' }, t)), h('p', { class: 'note', style: { marginTop: '10px' } }, h('span', { class: n > 280 ? 'over' : null }, `${n} of 280 characters`), ' Nothing is posted from here.')]; }]
};
function pack(x) {
  if (!x.pack) return problem.packs || !data.packs ? missingBox('packs', 'Content packs') : empty('No content pack for this story', 'Packs are written for the top gaps only.');
  const keys = Object.keys(PANES), box = h('div'), all = h('div', {}, box), src = arr(x.pack.sources).filter(link);
  function draw(focus) {
    const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Content pack' }, keys.map(k => h('button', { type: 'button', role: 'tab', id: 'tab-' + k, 'aria-controls': 'pane', 'aria-selected': String(k === tab), tabindex: k === tab ? 0 : -1,
      onclick: () => { tab = k; draw(true); },
      onkeydown: e => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { tab = keys[(keys.indexOf(k) + d + keys.length) % keys.length]; draw(true); } } }, PANES[k][0])));
    box.replaceChildren(tabs, h('div', { class: 'pane', role: 'tabpanel', id: 'pane', 'aria-labelledby': 'tab-' + tab }, PANES[tab][1](x.pack)));
    if (focus) box.querySelector('[aria-selected=true]').focus({ preventScroll: true });
  }
  draw();
  if (x.pack.confidence === 'reported') all.prepend(h('p', { class: 'warn' }, h('b', {}, 'Not confirmed. '), 'The main claim is not confirmed. Check it before you record.'));
  const facts = arr(x.pack.facts);
  if (facts.length) all.append(h('details', { class: 'run facts-list' }, h('summary', {}, h('span', {}, `Fact check, ${count(facts.length, 'claim', 'claims')}`)),
    h('ul', {}, facts.map(f => h('li', {}, f.claim, f.quote && h('q', {}, f.quote), link(f.source) && a(f.source, new URL(f.source).hostname.replace(/^www\./, '')))))));
  if (src.length) all.append(h('p', { class: 'src' }, 'Sources: ', src.map(u => a(u, new URL(u).hostname.replace(/^www\./, '')))));
  return all;
}

/* ---- channel ---- */
function channel() {
  const d = data.channel; if (!d) return $('channel').replaceChildren(missingBox('channel', 'Channel stats'));
  const c = d.channel || {}, vids = arr(d.latest_videos), kp = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, big(v)));
  const max = Math.max(2, ...vids.map(v => num(v.vs_usual) ?? 0)) * 1.05;
  $('channel').replaceChildren(
    h('p', { class: 'muted' }, [c.title, c.handle && '@' + String(c.handle).replace(/^@/, '')].filter(Boolean).join(', ')),
    c.is_example && h('p', { class: 'note' }, 'Example channel. This page is not run by or connected to it.'),
    h('dl', { class: 'kpis' }, kp('Subscribers', c.subscribers), kp('Total views', c.total_views), kp('Videos', c.video_count), kp('Usual views per video', d.baseline?.median_views), num(d.baseline?.shorts_median_views) != null && kp('Usual views per Short', d.baseline.shorts_median_views)),
    vids.length ? h('div', {}, h('p', { class: 'note key' }, `Orange line: this channel’s usual${d.baseline?.method ? ` (${d.baseline.method})` : ''}`),
      vids.map(v => { const r = num(v.vs_usual); return h('div', { class: 'vid' },
        h('div', {}, a(v.url, v.title || 'Untitled video'), h('div', { class: 'note' }, `${v.format === 'short' ? 'Short, ' : ''}${day(v.published_at)}, ${big(v.views)} views, ${big(v.likes)} likes, ${big(v.comments)} comments`)),
        h('div', { class: 'vs', 'aria-hidden': 'true' }, r != null && h('i', { style: { width: `${r / max * 100}%` } }), h('u', { style: { left: `${100 / max}%` } })),
        h('div', { class: 'vl' }, r == null ? 'Not enough older videos to compare' : `${r.toFixed(1)}x usual${v.still_growing ? ' so far' : ''}`)); }))
      : empty('No recent videos', 'The latest uploads appear here after the next refresh.'));
}

/* ---- releases and log ---- */
function releases() {
  const d = data.claude_code; if (!d) return $('releases').replaceChildren(missingBox('claude_code', 'Release news'));
  const r = arr(d.releases); if (!r.length) return $('releases').replaceChildren(empty('No releases found', 'New Claude Code versions appear here.'));
  const one = x => h('div', { class: 'rel' }, h('h3', {}, a(x.url, x.version || 'Unknown version'), h('span', {}, day(x.published_at))),
    arr(x.highlights).length ? h('ul', {}, arr(x.highlights).map(t => h('li', {}, t))) : h('p', { class: 'note' }, 'No highlights listed.'),
    x.change_count > arr(x.highlights).length && h('p', { class: 'note' }, `${count(x.change_count, 'change', 'changes')} in all`));
  $('releases').replaceChildren(h('div', { class: 'stack' }, r.slice(0, 3).map(one), r.length > 3 && h('details', { class: 'rel' }, h('summary', {}, `${r.length - 3} earlier`), r.slice(3).map(one))));
}
function log() {
  const d = data.refresh_log; if (!d) return $('log').replaceChildren(missingBox('refresh_log', 'Refresh log'));
  const S = { ok: ['ok', 'Complete'], partial: ['late', 'Partial'], failed: ['bad', 'Failed'], stale: ['late', 'Out of date'], missing: ['wait', 'Waiting'], skipped: ['wait', 'Skipped'] },
    NAME = { x: 'X stories', claude_code: 'Claude Code releases', channel: 'Channel stats', coverage: 'YouTube coverage', packs: 'Content packs', youtube: 'YouTube' }, st = v => S[v] || ['wait', v || 'Unknown'];
  const runs = arr(d.runs); if (!runs.length) return $('log').replaceChildren(empty('No refreshes yet', 'Every run is listed here, including the ones that fail.'));
  $('log').replaceChildren(h('div', { class: 'stack' }, runs.slice(0, 14).map((r, i) => {
    const secs = ts(r.finished_at) != null && ts(r.started_at) != null ? Math.round((ts(r.finished_at) - ts(r.started_at)) / 1e3) : null, [c, t] = st(r.status);
    return h('details', { class: 'run', open: i === 0 && r.status !== 'ok' }, h('summary', {}, h('span', {}, clock(r.started_at)), h('span', { class: 'state', 'data-s': c }, t)),
      h('ul', {}, h('li', { class: 'muted' }, secs == null ? 'Did not record a finish time' : secs < 90 ? `Took ${secs} seconds` : `Took ${Math.round(secs / 60)} minutes`),
        arr(r.steps).map(x => { const [c2, t2] = st(x.status); return h('li', { class: 'state', 'data-s': c2 }, `${NAME[x.name] || x.name}: ${t2.toLowerCase()}${x.note ? '. ' + x.note : ''}`); })));
  })));
}

/* ---- load ---- */
const TAGS = { 'gaps-h': ['x_stories', 'coverage', 'packs'], 'chan-h': ['channel'], 'cc-h': ['claude_code'], 'log-h': ['refresh_log'] };
function safely(id, fn) { try { fn(); } catch (e) { console.error(e); $(id).replaceChildren(empty('This section could not be shown', 'Its data is in a shape the page does not expect.')); } }
function render(changed) {
  if (['x_stories', 'coverage', 'packs'].some(k => changed.has(k))) safely('list', () => { const l = stories(); hero(l); gapList(l); showPicked(); });
  if (changed.has('channel')) safely('channel', channel);
  if (changed.has('claude_code')) safely('releases', releases);
  if (changed.has('refresh_log')) safely('log', log);
  $('sample').hidden = !FEEDS.some(([k]) => data[k]?.sample);
  for (const [id, ks] of Object.entries(TAGS)) { $(id).querySelector('.tag')?.remove(); if (ks.some(k => data[k]?.sample)) $(id).append(h('span', { class: 'tag' }, 'Sample')); }
  freshness();
}
function greet() {                        // by the clock on the device that is reading
  const hr = new Date().getHours();
  $('greeting').textContent = hr >= 4 && hr < 12 ? 'Sir, here is your morning recap. Wake up and grind, successful day ahead of you.'
    : hr >= 12 && hr < 17 ? 'Sir, here is your afternoon recap. Keep up the grind, successful day ahead of you.'
    : 'Sir, here is your evening recap. Rest up, then grind, successful day ahead of you tomorrow.';
}
async function load() {
  const changed = new Set();
  await Promise.all(FEEDS.map(async ([k, , list]) => {
    let text = null, bad = null, d = null;
    try { const r = await fetch(`${DIR}${k}.json`, { cache: 'no-cache' }); if (r.ok) text = await r.text(); else bad = 'missing'; } catch { bad = 'missing'; }
    if (bad && data[k]) return;                       // keep what is on screen; its age keeps counting
    if (text != null) try { d = JSON.parse(text); if (!d || !Array.isArray(d[list])) throw 0; } catch { bad = 'unreadable'; d = null; }
    const now = bad || text; if (raw[k] === now) return;
    raw[k] = now; problem[k] = bad; data[k] = d; changed.add(k);
  }));
  if (changed.size) render(changed);
}
wide.addEventListener('change', showPicked);
addEventListener('visibilitychange', () => { if (!document.hidden) { greet(); load(); } });
setInterval(() => { greet(); freshness(); }, 6e4); setInterval(load, 6e5);
greet(); load();
}
