import fs from "node:fs";
import path from "node:path";

// The repo root. RADAR_ROOT lets the tests point at a scratch copy.
export const ROOT = process.env.RADAR_ROOT || path.resolve(import.meta.dirname, "..");
export const DATA = path.join(ROOT, "data");
export const FILES = ["x_stories.json", "coverage.json", "packs.json", "claude_code.json", "channel.json", "refresh_log.json"];

export const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
export const tryJson = (f) => { try { return readJson(f); } catch { return null; } };
export function writeJson(f, value) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + ".tmp", JSON.stringify(value, null, 2) + "\n");
  fs.renameSync(f + ".tmp", f);
}
export const hoursSince = (iso) => (Date.now() - Date.parse(iso)) / 36e5;

const isTime = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\dT.*(Z|\+00:00)$/.test(v) && !Number.isNaN(Date.parse(v));
const numOrNull = (v) => v === null || (typeof v === "number" && Number.isFinite(v));
const text = (v) => typeof v === "string" && v.trim() !== "";
const link = (v) => typeof v === "string" && /^https:\/\//.test(v);

const shape = {
  "x_stories.json": ["stories", (s, e) => {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(s.id ?? "")) e("id is not a slug");
    if (!text(s.title)) e("title missing");
    if (!(s.heat >= 0 && s.heat <= 100)) e("heat is not 0-100");
    for (const k of ["posts", "likes", "reposts", "replies", "views"]) if (!numOrNull(s.x?.[k])) e(`x.${k} is not a number or null`);
    if (!Array.isArray(s.youtube_queries)) e("youtube_queries missing");
    if (!Array.isArray(s.top_posts)) e("top_posts missing");
    else for (const p of s.top_posts) if (!/^https:\/\/(x|twitter)\.com\//.test(p.url ?? "")) e("top_posts url is not an X link");
  }],
  "coverage.json": ["stories", (s, e) => {
    if (!text(s.story_id)) e("story_id missing");
    if (!numOrNull(s.gap_score)) e("gap_score is not a number or null");
    if (![null, "open", "narrow", "covered"].includes(s.gap_level)) e("gap_level is unknown");
    if (!Array.isArray(s.top_videos)) e("top_videos missing");
  }],
  "packs.json": ["packs", (p, e) => {
    if (!text(p.story_id)) e("story_id missing");
    for (const k of ["title", "thumbnail_text", "hook"]) if (!text(p.video?.[k])) e(`video.${k} missing`);
    if (!text(p.short_script?.text)) e("short_script.text missing");
    if (!p.carousel?.slides?.length) e("carousel has no slides");
    if (!text(p.x_post)) e("x_post missing");
    if (!Array.isArray(p.sources) || !p.sources.every(link)) e("sources must be https links");
  }],
  "claude_code.json": ["releases", (r, e) => {
    if (!text(r.version)) e("version missing");
    if (r.published_at !== null && !isTime(r.published_at)) e("published_at is not UTC");
    if (!link(r.url)) e("url missing");
    if (!Array.isArray(r.highlights)) e("highlights missing");
  }],
  "channel.json": ["latest_videos", (v, e) => {
    if (!text(v.id)) e("id missing");
    if (!numOrNull(v.vs_usual)) e("vs_usual is not a number or null");
  }],
};

// Text that must never reach the public repo.
const PRIVATE = [
  [/AIza[0-9A-Za-z_-]{30,}/, "a Google API key"],
  [/\b(gh[pousr]_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{30,})/, "a GitHub token"],
  [/\bsk-ant-[0-9A-Za-z_-]{20,}/, "a Claude API key"],
  [/\b(auth_token|ct0)["']?\s*[=:]\s*["']?[0-9a-f]{20,}/i, "an X cookie"],
  [/[A-Za-z]:(\\|\\\\|\/)Users(\\|\/)/, "a local Windows path"],
];

export const hasPrivate = (t) => PRIVATE.some(([re]) => re.test(t));

/** Returns a list of problems; an empty list means the file may be published. */
export function check(name, doc) {
  const problems = [];
  if (!doc || typeof doc !== "object") return [`${name}: missing or not JSON`];
  const raw = JSON.stringify(doc);
  for (const [re, what] of PRIVATE) if (re.test(raw)) problems.push(`${name}: contains ${what}`);
  if (doc.sample === true || doc.is_sample === true || doc._sample) problems.push(`${name}: is sample data`);
  if (name === "refresh_log.json") return problems;
  if (!isTime(doc.generated_at)) problems.push(`${name}: generated_at is not a UTC time`);
  else if (hoursSince(doc.generated_at) < -0.25) problems.push(`${name}: generated_at is in the future`);
  const [list, item] = shape[name];
  if (!Array.isArray(doc[list])) problems.push(`${name}: ${list} is missing`);
  else doc[list].forEach((x, i) => item(x ?? {}, (m) => problems.push(`${name}: ${list}[${i}] ${m}`)));
  return problems;
}
