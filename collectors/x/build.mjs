// node build.mjs urls                  -> prints the X search addresses to open
// node build.mjs check                 -> checks out/raw/*.json and lists the usable posts
// node build.mjs stories               -> out/draft.json + out/raw/*.json => out/x_stories.json
// Every number comes from collected posts. The draft only supplies wording and grouping.
import { readFileSync, writeFileSync, readdirSync, existsSync, renameSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.env.X_OUT_DIR || join(here, 'out');
const rawDir = join(out, 'raw');
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
const save = (name, data) => {
  const f = join(out, name);
  writeFileSync(f + '.tmp', JSON.stringify(data, null, 2) + '\n');
  renameSync(f + '.tmp', f); // readers never see a half-written file
};
const fail = (reason) => {
  mkdirSync(out, { recursive: true });
  save('run.json', { finished_at: new Date().toISOString(), status: 'failed', reason });
  console.error('FAILED: ' + reason);
  process.exit(1); // the previous x_stories.json is left as it was
};
const { window_hours, searches } = json(join(here, 'queries.json'));
const cmd = process.argv[2];

// Must match checksum() in extract.js.
function checksum(row) {
  let h = 2166136261;
  for (const c of JSON.stringify(row)) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
  return h.toString(16);
}

function toPost([url, text, likes, reposts, replies, views]) {
  const [, author_handle, id] = /^https:\/\/x\.com\/([^/]+)\/status\/(\d+)$/.exec(url);
  const posted_at = new Date(Number((BigInt(id) >> 22n) + 1288834974657n)).toISOString();
  return { url, author_handle, text, posted_at, likes, reposts, replies, views };
}

function loadPosts() {
  if (!existsSync(rawDir)) fail('no searches were saved');
  const posts = new Map(), searchLog = [], readTimes = [];
  for (const { name } of searches) {
    const f = join(rawDir, name + '.json');
    if (!existsSync(f)) { searchLog.push({ name, status: 'missing', posts: 0 }); continue; }
    const r = json(f);
    const age = (Date.now() - Date.parse(r.read_at)) / 36e5;
    if (!(age < 6)) { searchLog.push({ name, status: 'stale', posts: 0 }); continue; }
    readTimes.push(r.read_at);
    let bad = 0;
    for (const row of r.posts) {
      if (row.length !== 7 || checksum(row.slice(0, 6)) !== row[6]) { bad++; continue; }
      const p = toPost(row);
      if (Date.parse(r.read_at) - Date.parse(p.posted_at) > window_hours * 36e5) continue;
      const old = posts.get(p.url);
      if (!old || (p.likes ?? -1) > (old.likes ?? -1)) posts.set(p.url, p);
    }
    searchLog.push({ name, status: r.status, posts: r.posts.length, ...(bad && { rejected_bad_copy: bad }) });
  }
  if (searchLog.some((s) => s.status === 'signed_out')) fail('X is signed out in the browser');
  if (!posts.size) fail('no usable posts: ' + JSON.stringify(searchLog));
  return { posts, searchLog, readAt: readTimes.sort().at(-1) };
}

const sum = (list, k) => {
  const known = list.map((p) => p[k]).filter((v) => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};
// Engagement (reposts count double), halved for every 18 hours of age, on a log scale:
// about 100 fresh = 40, 1,000 = 60, 10,000 = 80, 100,000 or more = 100.
const heat = (list, readAt) => {
  const s = list.reduce((t, p) => {
    const hours = Math.max(0, (Date.parse(readAt) - Date.parse(p.posted_at)) / 36e5);
    return t + ((p.likes ?? 0) + 2 * (p.reposts ?? 0) + (p.replies ?? 0)) * 0.5 ** (hours / 18);
  }, 0);
  return Math.min(100, Math.round(20 * Math.log10(1 + s)));
};

if (cmd === 'urls') {
  for (const s of searches) {
    console.log(`${s.name}\thttps://x.com/search?q=${encodeURIComponent(`${s.q} within_time:${window_hours}h`)}&src=typed_query&f=top`);
  }
} else if (cmd === 'check') {
  const { posts, searchLog } = loadPosts();
  console.log(JSON.stringify(searchLog));
  for (const p of [...posts.values()].sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0))) {
    console.log(`${p.url}\t${p.posted_at}\t${p.likes ?? '?'} likes\t${p.text}`);
  }
} else if (cmd === 'stories') {
  const { posts, searchLog, readAt } = loadPosts();
  const draft = json(join(out, 'draft.json'));
  const prevFile = join(out, 'x_stories.json');
  const prev = new Map((existsSync(prevFile) ? json(prevFile).stories : []).map((s) => [s.id, s]));
  const ids = new Set(), used = new Set(), errors = [];
  const stories = draft.stories.map((d) => {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.id || '') || ids.has(d.id)) errors.push(`bad or repeated id: ${d.id}`);
    ids.add(d.id);
    for (const k of ['title', 'summary']) if (!d[k]?.trim()) errors.push(`${d.id}: no ${k}`);
    if (!d.youtube_queries?.length) errors.push(`${d.id}: no youtube_queries`);
    if (!d.post_urls?.length) errors.push(`${d.id}: no post_urls`);
    const list = [];
    for (const u of new Set(d.post_urls || [])) {
      if (!posts.has(u)) errors.push(`${d.id}: post was not collected: ${u}`);
      else if (used.has(u)) errors.push(`${d.id}: post is in two stories: ${u}`);
      else { used.add(u); list.push(posts.get(u)); }
    }
    const first = [...list.map((p) => p.posted_at), prev.get(d.id)?.first_seen_at].filter(Boolean).sort()[0] ?? null;
    return {
      id: d.id, title: d.title, summary: d.summary, first_seen_at: first,
      x: { posts: list.length, likes: sum(list, 'likes'), reposts: sum(list, 'reposts'), replies: sum(list, 'replies'), views: sum(list, 'views') },
      heat: heat(list, readAt),
      top_posts: list.sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0)).slice(0, 3)
        .map(({ url, author_handle, text, posted_at, likes, reposts, views }) => ({ url, author_handle, text, posted_at, likes, reposts, views })),
      youtube_queries: d.youtube_queries,
    };
  }).sort((a, b) => b.heat - a.heat);
  if (errors.length) fail(errors.join('; '));
  if (!stories.length) fail('the draft has no stories');
  save('x_stories.json', { generated_at: readAt, stories });
  const partial = searchLog.some((s) => !['ok', 'empty'].includes(s.status) || s.rejected_bad_copy);
  save('run.json', { finished_at: new Date().toISOString(), status: partial ? 'partial' : 'ok', stories: stories.length, posts: posts.size, searches: searchLog });
  console.log(`${partial ? 'PARTIAL' : 'OK'}: ${stories.length} stories from ${posts.size} posts`);
} else {
  console.error('usage: node build.mjs urls | check | stories');
  process.exit(2);
}
