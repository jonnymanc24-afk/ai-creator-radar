// The cloud half of a refresh.
//   node pipeline/refresh.mjs start    X inbox, release news, YouTube.
//   (Claude follows packs/INSTRUCTIONS.md here, because that step needs a writer, not a script.)
//   node pipeline/refresh.mjs finish   checks the packs, writes the log, builds docs/ for GitHub Pages.
//   node pipeline/refresh.mjs publish  commits data/ and docs/ and pushes to main.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, DATA, FILES, readJson, tryJson, writeJson, hoursSince, check, hasPrivate } from "./lib.mjs";

const cfg = readJson(process.env.RADAR_STEPS || path.join(import.meta.dirname, "steps.json"));
const STATE = path.join(ROOT, ".radar-run.json"); // git-ignored, links start to finish
const data = (f) => path.join(DATA, f);
const now = () => new Date().toISOString();
const oneLine = (s) => s.replace(/\s+/g, " ").trim().slice(0, 200);

/** X arrives from the PC in inbox/. It goes live only together with matching coverage. */
function takeX() {
  const doc = tryJson(path.join(ROOT, "inbox", "x_stories.json"));
  const live = tryJson(data("x_stories.json"));
  if (!doc && !live) return { status: "missing", note: "No X data has arrived from the PC yet" };
  let bad = [];
  if (doc) {
    bad = check("x_stories.json", doc);
    if (!bad.length && (!live || Date.parse(doc.generated_at) > Date.parse(live.generated_at))) writeJson(data("x_stories.json"), doc);
  }
  if (bad.length) return { status: "failed", note: oneLine(`Rejected the file from the PC: ${bad[0]}`) };
  const at = readJson(data("x_stories.json")).generated_at;
  const h = hoursSince(at);
  if (h > cfg.staleAfterHours) return { status: "stale", note: `PC has not sent X data for ${Math.round(h)} hours; showing the last read`, data_from: at };
  return { status: "ok", note: `Read ${h < 1 ? "under an hour" : Math.round(h) + "h"} ago`, data_from: at };
}

/** Runs one step and returns its log entry. If it fails or writes a bad file, the last good files are put back. */
function runStep(step) {
  const before = step.writes.map((f) => [f, fs.existsSync(data(f)) ? fs.readFileSync(data(f)) : null]);
  const began = Date.now();
  const r = spawnSync(step.run[0], step.run.slice(1), {
    cwd: ROOT, encoding: "utf8", timeout: 10 * 60_000,
    // The cloud adds the YouTube key at its proxy, so Node's fetch has to use that proxy.
    env: { ...process.env, NODE_USE_ENV_PROXY: "1", RADAR_ROOT: ROOT, RADAR_DATA_DIR: DATA },
  });
  let problem = r.error ? r.error.message : r.status !== 0 ? `exit code ${r.status}` : null;
  if (!problem) for (const f of step.writes) {
    const doc = tryJson(data(f));
    problem ??= check(f, doc)[0] ?? (Date.parse(doc.generated_at) < began - 1000 ? `${f} was not refreshed` : null);
  }
  if (!problem) return { status: "ok", note: publicNote(r.stdout.trim().split("\n").at(-1)) };
  for (const [f, old] of before) old ? fs.writeFileSync(data(f), old) : fs.rmSync(data(f), { force: true });
  // Error output is not published: it could name a path or a request. It goes to the run's own output.
  console.error(`[${step.name}] ${problem}\n${r.stderr ?? ""}`);
  return { status: "failed", note: before.some(([, old]) => old) ? "Step failed; showing the last good data" : "Step failed; no data yet" };
}

const publicNote = (note) => (hasPrivate(note ?? "") ? "Details left out" : oneLine(note ?? ""));

function start() {
  const started_at = now();
  const steps = [{ name: "x", ...takeX() }];
  for (const s of cfg.steps) steps.push({ name: s.name, ...runStep(s) });
  const packs = data("packs.json");
  writeJson(STATE, { started_at, steps, packs_before: fs.existsSync(packs) ? fs.readFileSync(packs, "utf8") : null });
  for (const s of steps) console.log(`${s.name}: ${s.status} (${s.note})`);
}

function packsStep(before, started) {
  const f = data("packs.json");
  // Only go back to packs that were good themselves, so one bad file can't stop every later refresh.
  if (before) { let old = null; try { old = JSON.parse(before); } catch {} if (check("packs.json", old).length) before = null; }
  if (fs.existsSync(f)) {
    const bad = check("packs.json", tryJson(f));
    if (bad.length) {
      before ? fs.writeFileSync(f, before) : fs.rmSync(f);
      console.error(bad.join("\n"));
      return { status: "failed", note: before ? "New packs were not valid; showing the last good ones" : "New packs were not valid" };
    }
  }
  const brief = tryJson(path.join(ROOT, "packs", "work", "brief.json"));
  if (!brief || Date.parse(brief.made_at) < Date.parse(started)) {
    return fs.existsSync(data("coverage.json")) && fs.existsSync(data("x_stories.json"))
      ? { status: "failed", note: "The writing step did not run" } : { status: "skipped", note: "Waiting for X and YouTube data" };
  }
  const have = new Set((tryJson(f)?.packs ?? []).map((p) => p.story_id));
  const total = brief.order.length, done = brief.order.filter((id) => have.has(id)).length;
  if (!total) return { status: "skipped", note: "No gaps to write for" };
  return { status: done === total ? "ok" : done ? "partial" : "failed", note: `${done} of ${total} top gaps have a pack` };
}

function finish() {
  const st = tryJson(STATE);
  if (!st) throw new Error("run `start` first");
  const steps = [...st.steps, { name: "packs", ...packsStep(st.packs_before, st.started_at) }];
  const good = (s) => s.status === "ok" || (s.name === "packs" && s.status === "skipped");
  const status = steps.every(good) ? "ok" : steps.some((s) => ["ok", "partial"].includes(s.status)) ? "partial" : "failed";
  const log = tryJson(data("refresh_log.json")) ?? { runs: [] };
  log.runs = [{ started_at: st.started_at, finished_at: now(), status, steps }, ...log.runs].slice(0, cfg.keepRuns);
  writeJson(data("refresh_log.json"), log);
  build();
  fs.rmSync(STATE);
  console.log(`refresh ${status}`);
}

/** docs/ = the page plus the checked data files, and nothing else. GitHub Pages serves this folder. */
function build() {
  const out = path.join(ROOT, "docs"), site = path.join(ROOT, "site");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "data"), { recursive: true });
  if (fs.existsSync(site)) fs.cpSync(site, out, { recursive: true, filter: (p) => !path.relative(site, p).split(path.sep).some((x) => ["fixtures", "data", "node_modules", "README.md"].includes(x)) });
  fs.writeFileSync(path.join(out, ".nojekyll"), "");
  for (const f of FILES) {
    if (!fs.existsSync(data(f))) continue;
    const bad = check(f, tryJson(data(f)));
    if (bad.length) throw new Error(`Not publishing. ${bad[0]}`);
    fs.copyFileSync(data(f), path.join(out, "data", f));
  }
}

function publish() {
  const git = (...a) => spawnSync("git", a, { cwd: ROOT, encoding: "utf8" });
  const must = (...a) => { const r = git(...a); if (r.status) throw new Error(`git ${a[0]}: ${r.stderr.trim()}`); return r; };
  must("add", "-A", "--", "data", "docs");
  if (git("diff", "--cached", "--quiet").status === 0) return console.log("nothing to publish");
  must("commit", "-m", `Refresh ${now().slice(0, 16)}Z`);
  // The PC may push to inbox/ at the same moment. The two never touch the same files, so a rebase settles it.
  for (let i = 0; i < 4; i++) {
    must("pull", "--rebase", "origin", "main");
    if (git("push", "origin", "HEAD:main").status === 0) return console.log("published");
  }
  throw new Error("could not push to main");
}

const cmd = { start, finish, publish }[process.argv[2]];
if (!cmd) { console.error("use: start | finish | publish"); process.exit(2); }
cmd();
