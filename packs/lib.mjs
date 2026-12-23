import { createHash } from "node:crypto";

// Changes when the story itself changes, not when its like counts move.
export const storyKey = (s) =>
  createHash("sha256").update(JSON.stringify([s.title, s.summary])).digest("hex").slice(0, 12);

export const LIMITS = {
  title: 70, thumbnailWords: 4, thumbnailChars: 26, hookWords: 45,
  shortSecondsMin: 24, shortSecondsMax: 32, slidesMin: 5, slidesMax: 8,
  slideHeading: 45, slideBody: 160, xPost: 280, quote: 200,
};

const words = (t) => t.trim().split(/\s+/).filter(Boolean);

// 2.6 spoken words a second. A word with a digit in it ("$1.50", "2.1.352") takes longer to say.
export const spokenSeconds = (t) =>
  Math.round(words(t).reduce((n, w) => n + (/\d/.test(w) ? 2 : 1), 0) / 2.6);

// X counts any link as 23 characters, and emoji and CJK characters as 2.
export const xLength = (t) => {
  let n = 0;
  const rest = t.replace(/https?:\/\/\S+/g, () => { n += 23; return ""; });
  for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(rest)) {
    const c = segment.codePointAt(0);
    const light = c <= 0x10ff || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037);
    n += light && !/\p{Extended_Pictographic}/u.test(segment) ? 1 : 2;
  }
  return n;
};

// Numbers as written, without thousands commas: "$1.50" -> "1.50", "2.1.352" -> "2.1.352".
const NUMBER = /\d[\d,]*(?:\.\d+)*/g;
const numbers = (t) => [...t.matchAll(NUMBER)].map((m) => ({
  value: m[0].replace(/,/g, ""),
  after: t.slice(m.index + m[0].length, m.index + m[0].length + 1),
  before: t.slice(Math.max(0, m.index - 1), m.index),
}));

const BANNED = [
  [/\bI(?:'ve| have)? (?:just )?(?:tested|tried|built|used|ran|switched|spent|been using)\b/i, "says the creator did something nobody has confirmed"],
  [/\b(?:nobody|no one|no-one)(?:'s| is| has)?\b.{0,20}\b(?:talking|covering|covered|noticed|made)\b/i, "claims nobody is covering it"],
  [/\b(?:game[- ]changer|revolutionary|mind[- ]blowing|insane|unleash|supercharge)\b/i, "uses a hype word"],
  [/—/, "uses an em dash"],
];

const isX = (u) => /^https:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(u);

export function checkPack(pack, story) {
  const errors = [];
  const bad = (m) => errors.push(m);
  const text = (v, name, max) => {
    if (typeof v !== "string" || !v.trim()) { bad(`${name} is missing`); return ""; }
    if (max && v.length > max) bad(`${name} is ${v.length} characters, limit ${max}`);
    return v;
  };

  const title = text(pack?.video?.title, "video.title", LIMITS.title);
  const thumb = text(pack?.video?.thumbnail_text, "video.thumbnail_text", LIMITS.thumbnailChars);
  if (words(thumb).length > LIMITS.thumbnailWords) bad(`video.thumbnail_text has ${words(thumb).length} words, limit ${LIMITS.thumbnailWords}`);
  const hook = text(pack?.video?.hook, "video.hook");
  if (words(hook).length > LIMITS.hookWords) bad(`video.hook has ${words(hook).length} words, limit ${LIMITS.hookWords}`);

  const script = text(pack?.short_script?.text, "short_script.text");
  const secs = spokenSeconds(script);
  if (script && (secs < LIMITS.shortSecondsMin || secs > LIMITS.shortSecondsMax))
    bad(`short_script.text reads in about ${secs} seconds, needs ${LIMITS.shortSecondsMin} to ${LIMITS.shortSecondsMax}`);

  const slides = Array.isArray(pack?.carousel?.slides) ? pack.carousel.slides : [];
  if (slides.length < LIMITS.slidesMin || slides.length > LIMITS.slidesMax)
    bad(`carousel has ${slides.length} slides, needs ${LIMITS.slidesMin} to ${LIMITS.slidesMax}`);
  slides.forEach((s, i) => {
    text(s?.heading, `slide ${i + 1} heading`, LIMITS.slideHeading);
    text(s?.body, `slide ${i + 1} body`, LIMITS.slideBody);
  });

  const post = text(pack?.x_post, "x_post");
  if (xLength(post) > LIMITS.xPost) bad(`x_post counts as ${xLength(post)} characters on X, limit ${LIMITS.xPost}`);

  // Every fact names its source, and every number in the copy must be in a fact.
  const facts = Array.isArray(pack?.facts) ? pack.facts : [];
  if (facts.length < 2) bad("facts needs at least 2 entries");
  const storyPosts = new Set((story.top_posts ?? []).map((p) => p.url));
  facts.forEach((f, i) => {
    text(f?.claim, `fact ${i + 1} claim`);
    text(f?.quote, `fact ${i + 1} quote`, LIMITS.quote);
    const src = text(f?.source, `fact ${i + 1} source`);
    if (src && !/^https:\/\/[^\s]+$/.test(src)) bad(`fact ${i + 1} source is not an https link`);
    if (isX(src) && !storyPosts.has(src)) bad(`fact ${i + 1} cites an X post that is not in the story`);
  });
  const factSources = new Set(facts.map((f) => f?.source));
  const sources = Array.isArray(pack?.sources) ? pack.sources : [];
  if (!sources.length) bad("sources is empty");
  for (const s of sources) if (!factSources.has(s)) bad(`source ${s} backs no fact`);
  for (const s of factSources) if (s && !sources.includes(s)) bad(`sources leaves out ${s}`);

  if (!["confirmed", "reported"].includes(pack?.confidence)) bad('confidence must be "confirmed" or "reported"');
  if (pack?.confidence === "confirmed" && sources.every(isX)) bad('only X posts back this, so confidence must be "reported"');

  const known = new Set(facts.flatMap((f) => numbers(String(f?.quote ?? "")).map((n) => n.value)));
  const copy = { "video.title": title, "video.thumbnail_text": thumb, "video.hook": hook, "short_script.text": script, x_post: post.replace(/https?:\/\/\S+/g, "") };
  slides.forEach((s, i) => { copy[`slide ${i + 1}`] = `${s?.heading ?? ""}\n${s?.body ?? ""}`; });
  for (const [where, t] of Object.entries(copy)) {
    for (const n of numbers(t)) {
      // "3 things" and "step 2" are structure. "3x", "$3" and "3%" are claims.
      const structural = /^(?:[1-9]|10)$/.test(n.value) && !/[$€£]/.test(n.before) && /^[\s.,:;!?)]?$/.test(n.after);
      if (!structural && !known.has(n.value)) bad(`${where} has the number ${n.value}, which no fact quote contains`);
    }
    for (const [re, why] of BANNED) if (re.test(t)) bad(`${where} ${why}: "${t.match(re)[0]}"`);
  }
  return errors;
}
