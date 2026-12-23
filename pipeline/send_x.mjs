// Runs on the PC after the X collector: node pipeline/send_x.mjs <path to x_stories.json>
// Checks the file, then pushes it to inbox/ in the repo. It pushes that one file and nothing else.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, check, tryJson, writeJson } from "./lib.mjs";

const doc = tryJson(process.argv[2] ?? "");
const bad = check("x_stories.json", doc);
if (!bad.length && !doc.stories.length) bad.push("x_stories.json: no stories, so keeping the last read");
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }

const git = (...a) => spawnSync("git", a, { cwd: ROOT, encoding: "utf8" });
const must = (...a) => { const r = git(...a); if (r.status) { console.error(`git ${a[0]}: ${r.stderr.trim()}`); process.exit(1); } };
const rel = "inbox/x_stories.json";
must("pull", "--rebase", "origin", "main");
writeJson(path.join(ROOT, rel), doc);
must("add", "--", rel);
if (git("diff", "--cached", "--quiet", "--", rel).status !== 0) must("commit", "-m", `X read ${doc.generated_at}`, "--", rel);
for (let i = 0; i < 4; i++) {
  if (git("push", "origin", "HEAD:main").status === 0) { console.log(`sent ${doc.stories.length} stories`); process.exit(0); }
  must("pull", "--rebase", "origin", "main");
}
console.error("could not push"); process.exit(1);
