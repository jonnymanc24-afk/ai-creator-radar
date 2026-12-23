// Runs inside an open X page. Reads the posts already shown on screen, scrolling
// for more. It only reads the page: no clicks, no network calls, no cookies or storage.
// The last expression's value is the result.
await (async () => {
  const MAX_POSTS = 25, MAX_SCROLLS = 12;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const num = (s) => {
    const m = /([\d,.]+)\s*([KMB])?/i.exec(s || '');
    if (!m) return null;
    const n = parseFloat(m[1].replace(/,/g, ''));
    return Number.isFinite(n) ? Math.round(n * ({ K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1)) : null;
  };
  // Must match checksum() in build.mjs. Catches copying mistakes between page and file.
  const checksum = (p) => {
    let h = 2166136261;
    for (const c of JSON.stringify([p.url, p.posted_at, p.text, p.likes, p.reposts, p.replies, p.views])) {
      h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
    }
    return h.toString(16);
  };
  // X serves two page layouts, so each lookup covers both.
  const POST = 'article[data-testid="tweet"], article:has([data-post-avatar])';
  const read = (a) => {
    const link = [...a.querySelectorAll('a[href*="/status/"]')].find((l) => l.id.endsWith('-time') || l.querySelector('time'));
    const m = /^\/([^/]+)\/status\/(\d+)/.exec(link?.getAttribute('href') || '');
    if (!m) return null; // adverts have no timestamp link
    if ([...a.querySelectorAll('span, div')].some((e) => !e.children.length && /^(Ad|Promoted)$/.test(e.textContent.trim()))) return null;
    const label = [...a.querySelectorAll('[role="group"][aria-label]')].map((g) => g.getAttribute('aria-label')).find((l) => /\d+ (likes?|views?|reposts?|repl)/i.test(l)) || '';
    // X leaves a count out of the label when it has none to show: that is unknown, so null.
    const count = (word) => num(new RegExp(`([\\d,.]+\\s*[KMB]?)\\s+${word}`, 'i').exec(label)?.[1]);
    const text = (a.querySelector('[data-testid="tweetText"], [id$="-text"]')?.innerText || '').replace(/\s+/g, ' ').trim();
    const p = {
      url: `https://x.com/${m[1]}/status/${m[2]}`, author_handle: m[1],
      // A post's id contains the exact time it was created.
      posted_at: new Date(Number((BigInt(m[2]) >> 22n) + 1288834974657n)).toISOString(),
      text: [...text].slice(0, 280).join(''),
      likes: count('likes?'), reposts: count('reposts?'), replies: count('repl(?:y|ies)'), views: count('views?'),
    };
    return { ...p, sum: checksum(p) };
  };
  const seen = new Map();
  const collect = () => document.querySelectorAll(POST).forEach((a) => {
    const p = read(a);
    if (p && seen.size < MAX_POSTS && !seen.has(p.url)) seen.set(p.url, p);
  });
  for (let i = 0; i < 10 && !document.querySelector(POST); i++) await sleep(1000);
  for (let i = 0, idle = 0; i < MAX_SCROLLS && seen.size < MAX_POSTS && idle < 3; i++) {
    const before = seen.size;
    collect();
    idle = seen.size === before ? idle + 1 : 0;
    window.scrollBy(0, window.innerHeight * 1.5);
    await sleep(1200);
  }
  collect();
  const body = document.body.innerText;
  const status = seen.size ? 'ok'
    : /onboarding|\/login/.test(location.href) || document.querySelector('input[autocomplete="username"]') ? 'signed_out'
    : /something went wrong|try reloading/i.test(body) ? 'x_error'
    : /no results for/i.test(body) ? 'empty' : 'unknown';
  return { status, url: location.href, read_at: new Date().toISOString(), posts: [...seen.values()] };
})()
