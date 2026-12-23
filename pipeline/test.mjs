// node --test pipeline/test.mjs   Uses a scratch git repo and made-up data. No network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { highlights, parse } from "./claude_code.mjs";

const here = import.meta.dirname;
const ago = (h) => new Date(Date.now() - h * 36e5).toISOString();
const story = { id: "test-story", title: "Test", summary: "s", first_seen_at: ago(3), heat: 80, x: { posts: 3, likes: 1, reposts: 1, replies: null, views: null }, top_posts: [{ url: "https://x.com/a/status/1" }], youtube_queries: ["q"] };
const xdoc = (h, extra = {}) => ({ generated_at: ago(h), stories: [{ ...story, ...extra }] });
const pack = { story_id: "test-story", video: { title: "t", thumbnail_text: "t", hook: "h" }, short_script: { text: "t", seconds: 30 }, carousel: { slides: [{ heading: "h", body: "b" }] }, x_post: "p", sources: ["https://x.com/a/status/1"] };

function world({ youtube = "ok" } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "radar-"));
  const sh = (cwd, ...a) => { const r = spawnSync(a[0], a.slice(1), { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  sh(tmp, "git", "init", "-q", "--bare", "-b", "main", "origin.git");
  const clone = (n) => { sh(tmp, "git", "clone", "-q", "origin.git", n); const d = path.join(tmp, n); sh(d, "git", "config", "user.email", "t@example.com"); sh(d, "git", "config", "user.name", "t"); return d; };
  const cloud = clone("cloud");
  fs.mkdirSync(path.join(cloud, "site", "fixtures"), { recursive: true });
  fs.writeFileSync(path.join(cloud, "site", "index.html"), "<h1>Radar</h1>");
  fs.writeFileSync(path.join(cloud, "site", "fixtures", "x.json"), "{}");
  fs.writeFileSync(path.join(cloud, ".gitignore"), ".radar-run.json\n");
  sh(cloud, "git", "checkout", "-q", "-B", "main"); sh(cloud, "git", "add", "-A"); sh(cloud, "git", "commit", "-qm", "init"); sh(cloud, "git", "push", "-q", "origin", "main");
  const pc = clone("pc");
  const fake = path.join(tmp, "yt.mjs"), steps = path.join(tmp, "steps.json");
  const w = { tmp, cloud, pc, setYoutube: (m) => fs.writeFileSync(fake, m === "ok"
    ? `import fs from "node:fs"; const t=new Date().toISOString(), d=process.env.RADAR_DATA_DIR; fs.mkdirSync(d,{recursive:true});
       fs.writeFileSync(d+"/coverage.json",JSON.stringify({generated_at:t,stories:[{story_id:"test-story",video_count:0,total_views:0,newest_video_at:null,top_videos:[],gap_score:90,gap_level:"open"}]}));
       fs.writeFileSync(d+"/channel.json",JSON.stringify({generated_at:t,channel:{},baseline:{},latest_videos:[]})); console.log("see C:/Users/me/x");`
    : `throw new Error("quota at C:/Users/someone/secret")`) };
  w.setYoutube(youtube);
  fs.writeFileSync(steps, JSON.stringify({ staleAfterHours: 14, keepRuns: 60, steps: [{ name: "coverage", run: ["node", fake], writes: ["coverage.json", "channel.json"] }] }));
  w.run = (root, script, ...args) => spawnSync("node", [path.join(here, script), ...args], { encoding: "utf8", env: { ...process.env, RADAR_ROOT: root, RADAR_STEPS: steps } });
  w.send = (doc) => { const f = path.join(tmp, "x.json"); fs.writeFileSync(f, JSON.stringify(doc)); return w.run(pc, "send_x.mjs", f); };
  w.packs = (packs = [pack]) => fs.writeFileSync(path.join(cloud, "data", "packs.json"), JSON.stringify({ generated_at: ago(0), packs }));
  w.brief = () => { const d = path.join(cloud, "packs", "work"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "brief.json"), JSON.stringify({ made_at: new Date().toISOString(), order: ["test-story"] })); };
  w.refresh = () => { sh(cloud, "git", "pull", "-q", "--rebase", "origin", "main"); for (const c of ["start", "finish", "publish"]) { if (c === "finish") w.brief(); const r = w.run(cloud, "refresh.mjs", c); assert.equal(r.status, 0, c + r.stderr); } return w.live("refresh_log.json").runs[0]; };
  w.live = (f) => JSON.parse(sh(tmp, "git", "--git-dir", "origin.git", "show", `main:docs/data/${f}`));
  w.files = () => sh(tmp, "git", "--git-dir", "origin.git", "ls-tree", "-r", "--name-only", "main").trim().split("\n");
  fs.mkdirSync(path.join(cloud, "data"), { recursive: true });
  return w;
}
const step = (run, n) => run.steps.find((s) => s.name === n);

test("a normal run publishes the page, the data and an ok log", () => {
  const w = world();
  assert.equal(w.send(xdoc(0.5)).status, 0);
  w.packs();
  assert.equal(w.refresh().status, "ok");
  assert.equal(step(w.live("refresh_log.json").runs[0], "coverage").note, "Details left out");
  assert.equal(w.live("x_stories.json").stories[0].id, "test-story");
  assert.ok(w.files().includes("docs/index.html"));
  assert.ok(!w.files().some((f) => f.startsWith("docs/fixtures") || f.includes("radar-run")));
});

test("PC off: X is stale, the other steps still refresh", () => {
  const w = world();
  w.send(xdoc(30)); w.packs();
  const run = w.refresh();
  assert.equal(run.status, "partial");
  assert.equal(step(run, "x").status, "stale");
  assert.equal(step(run, "coverage").status, "ok");
  assert.equal(w.live("x_stories.json").stories.length, 1);
});

test("no X data ever: the page still publishes", () => {
  const run = world().refresh();
  assert.equal(step(run, "x").status, "missing");
  assert.equal(run.status, "partial");
});

test("a failed step keeps the last good data and leaks nothing into the log", () => {
  const w = world();
  w.send(xdoc(0.5)); w.packs(); w.refresh();
  const good = w.live("coverage.json").generated_at;
  w.setYoutube("fail");
  const run = w.refresh();
  assert.equal(step(run, "coverage").status, "failed");
  assert.equal(w.live("coverage.json").generated_at, good);
  assert.ok(!JSON.stringify(run).includes("Users"));
  assert.equal(w.live("refresh_log.json").runs.length, 2);
});

test("missing or broken packs are logged", () => {
  const w = world();
  w.send(xdoc(0.5));
  assert.equal(step(w.refresh(), "packs").status, "failed");
  w.packs([{ story_id: "test-story" }]);
  // Broken before the run started: dropped and logged, and the rest still publishes.
  assert.equal(step(w.refresh(), "packs").status, "failed");
  assert.ok(!w.files().includes("docs/data/packs.json"));
});

test("packs broken during the run fall back to the last good ones", () => {
  const w = world();
  w.send(xdoc(0.5)); w.packs(); w.refresh();
  w.run(w.cloud, "refresh.mjs", "start");
  fs.writeFileSync(path.join(w.cloud, "data", "packs.json"), "{oops");
  assert.equal(w.run(w.cloud, "refresh.mjs", "finish").status, 0);
  w.run(w.cloud, "refresh.mjs", "publish");
  assert.equal(step(w.live("refresh_log.json").runs[0], "packs").status, "failed");
  assert.equal(w.live("packs.json").packs.length, 1);
});

test("the PC refuses to send private data, sample data or an empty read", () => {
  const w = world();
  for (const doc of [xdoc(0.5, { summary: "C:\\Users\\me\\x" }), xdoc(0.5, { summary: "AIza" + "a".repeat(35) }), { ...xdoc(0.5), sample: true }, { generated_at: ago(0), stories: [] }])
    assert.equal(w.send(doc).status, 1);
  assert.ok(!w.files().some((f) => f.startsWith("inbox")));
});

test("the PC and the cloud can push at the same time", () => {
  const w = world();
  w.packs();
  w.run(w.cloud, "refresh.mjs", "start"); w.run(w.cloud, "refresh.mjs", "finish");
  assert.equal(w.send(xdoc(0.5)).status, 0);
  const p = w.run(w.cloud, "refresh.mjs", "publish");
  assert.equal(p.status, 0, p.stderr);
  assert.ok(w.files().includes("inbox/x_stories.json"));
});

test("changelog parsing puts new features first", () => {
  const [r] = parse("# Changelog\n\n## 1.2.3\n\n- Fixed a\n- Changed b\n- Added c\n");
  assert.equal(r.version, "1.2.3");
  assert.deepEqual(highlights(r.changes), ["Added c", "Changed b", "Fixed a"]);
});
