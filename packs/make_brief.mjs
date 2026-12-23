// Picks the top gaps and writes brief.json, the input for the Claude writing step.
// Usage: node packs/make_brief.mjs --data data --out packs/work/brief.json [--max 5]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { storyKey } from "./lib.mjs";

const { values: a } = parseArgs({ options: {
  data: { type: "string", default: "data" },
  out: { type: "string", default: "packs/work/brief.json" },
  max: { type: "string", default: "5" },
  "keep-hours": { type: "string", default: "48" },
  now: { type: "string" }, // tests only
} });
const read = (name) => JSON.parse(readFileSync(join(a.data, name), "utf8"));
const now = a.now ? new Date(a.now) : new Date();

const x = read("x_stories.json");
const coverage = read("coverage.json");
const previous = existsSync(join(a.data, "packs.json")) ? read("packs.json") : { packs: [] };
const byId = new Map(x.stories.map((s) => [s.id, s]));

// Open gaps first, then narrow ones to fill the list. pipeline/refresh.mjs reads this list for the log.
const isOpen = (g) => g.coverage.gap_level === "open";
const gaps = coverage.stories
  .map((c) => ({ story: byId.get(c.story_id), coverage: c }))
  .filter((g) => g.story && g.coverage.gap_level !== "covered" && Number.isFinite(g.coverage.gap_score))
  .sort((p, q) => isOpen(q) - isOpen(p) || q.coverage.gap_score - p.coverage.gap_score)
  .slice(0, Number(a.max));

// A recent pack for an unchanged story is kept word for word, so a script does not
// change under the creator while they are filming it, and no Claude usage is spent on it.
const keep = [], write = [];
for (const g of gaps) {
  const old = previous.packs.find((p) => p.story_id === g.story.id);
  const ageHours = old?.written_at ? (now - new Date(old.written_at)) / 36e5 : Infinity;
  if (old && !previous.sample && old.story_key === storyKey(g.story) && ageHours < Number(a["keep-hours"])) keep.push(old);
  else write.push(g);
}

const brief = {
  made_at: now.toISOString(),
  ...(x.sample || coverage.sample ? { sample: true } : {}),
  order: gaps.map((g) => g.story.id),
  write, keep,
};
mkdirSync(dirname(a.out), { recursive: true });
writeFileSync(a.out, JSON.stringify(brief, null, 2) + "\n");
console.log(`${gaps.length} top gaps: ${write.length} to write, ${keep.length} kept from the last run.`);
