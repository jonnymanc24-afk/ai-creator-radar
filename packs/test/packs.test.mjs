// Run: node --test packs/test/packs.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPack, xLength } from "../lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fx = (n) => join(root, "fixtures", n);
const load = (f) => JSON.parse(readFileSync(f, "utf8"));
const draft = load(fx("draft.json"));
const stories = load(fx("x_stories.json")).stories;
const storyOf = (p) => stories.find((s) => s.id === p.story_id);

const setup = ({ sample = true } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "packs-"));
  for (const n of ["x_stories.json", "coverage.json"]) {
    const o = load(fx(n));
    if (!sample) delete o.sample;
    writeFileSync(join(dir, n), JSON.stringify(o));
  }
  copyFileSync(fx("draft.json"), join(dir, "draft.json"));
  const brief = (...x) => execFileSync("node", [join(root, "make_brief.mjs"), "--data", dir, "--out", join(dir, "brief.json"), ...x]);
  const check = (...x) => spawnSync("node", [join(root, "check_packs.mjs"), "--brief", join(dir, "brief.json"), "--draft", join(dir, "draft.json"), "--publish", join(dir, "packs.json"), ...x], { encoding: "utf8" });
  return { dir, brief, check };
};

test("sample packs pass", () => {
  for (const p of draft.packs) assert.deepEqual(checkPack(p, storyOf(p)), [], p.story_id);
});

const breaks = {
  "an unsourced number": [(p) => { p.x_post = "It is 90% cheaper."; }, /90, which no fact/],
  "a small number used as a claim": [(p) => { p.x_post = "It is 3x faster."; }, /number 3,/],
  "a claim the creator tested it": [(p) => { p.video.hook = "I tested this for a week."; }, /the creator did something/],
  "a claim nobody covers it": [(p) => { p.x_post = "Nobody is talking about this."; }, /nobody is covering/],
  "a long title": [(p) => { p.video.title = "x".repeat(71); }, /limit 70/],
  "a long X post": [(p) => { p.x_post = "word ".repeat(60); }, /on X, limit 280/],
  "a script that runs long": [(p) => { p.short_script.text = "word ".repeat(120); }, /seconds, needs/],
  "too few slides": [(p) => { p.carousel.slides.length = 3; }, /3 slides/],
  "a source that backs no fact": [(p) => { p.sources.push("https://example.com/"); }, /backs no fact/],
  "an X post that is not in the story": [(p) => { p.facts[0].source = "https://x.com/a/status/1"; }, /not in the story/],
  "a missing field": [(p) => { delete p.video; }, /video.title is missing/],
};
for (const [name, [change, expected]] of Object.entries(breaks))
  test(`rejects ${name}`, () => {
    const p = structuredClone(draft.packs[0]);
    change(p);
    assert.match(checkPack(p, storyOf(p)).join("\n"), expected);
  });

test("a story backed only by X posts cannot be called confirmed", () => {
  const p = structuredClone(draft.packs[0]);
  const url = "https://x.com/sample/status/1";
  p.facts.forEach((f) => { f.source = url; });
  p.sources = [url];
  const story = { ...storyOf(p), top_posts: [{ url }] };
  assert.match(checkPack(p, story).join("\n"), /must be "reported"/);
  p.confidence = "reported";
  assert.deepEqual(checkPack(p, story), []);
});

test("X length counts links as 23 and emoji as 2", () => {
  assert.equal(xLength("a https://example.com/a/very/long/link/indeed 🚀"), 2 + 23 + 1 + 2);
});

test("picks gaps by score and leaves out covered stories", () => {
  const { dir, brief } = setup();
  brief();
  assert.deepEqual(load(join(dir, "brief.json")).order, ["claude-code-64-subagents", "deepseek-flash-1214-computer-use", "gemini-helium-launch"]);
});

test("sample data is never published by default", () => {
  const { dir, brief, check } = setup();
  brief();
  assert.equal(check().status, 1);
  assert.equal(existsSync(join(dir, "packs.json")), false);
});

test("publishes, then keeps the same packs on the next run", () => {
  const { dir, brief, check } = setup({ sample: false });
  brief();
  const r = check();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const first = load(join(dir, "packs.json"));
  brief();
  const b = load(join(dir, "brief.json"));
  assert.equal(b.write.length, 0);
  assert.equal(check().status, 0);
  assert.deepEqual(load(join(dir, "packs.json")).packs, first.packs);
  brief("--now", new Date(Date.now() + 49 * 36e5).toISOString());
  assert.equal(load(join(dir, "brief.json")).write.length, 3);
});

test("one bad pack is left out, and a broken draft leaves the live file alone", () => {
  const { dir, brief, check } = setup({ sample: false });
  const d = structuredClone(draft);
  d.packs[1].video.title = "";
  writeFileSync(join(dir, "draft.json"), JSON.stringify(d));
  brief();
  assert.equal(check().status, 2);
  assert.equal(load(join(dir, "packs.json")).packs.length, 2);

  writeFileSync(join(dir, "packs.json"), '{"packs":[]}');
  brief();
  writeFileSync(join(dir, "draft.json"), "{ not json");
  assert.equal(check().status, 1);
  assert.deepEqual(load(join(dir, "packs.json")), { packs: [] });
});
