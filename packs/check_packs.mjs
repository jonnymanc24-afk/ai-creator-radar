// Checks draft packs and, with --publish, writes the ones that pass to packs.json.
// Usage: node packs/check_packs.mjs --brief packs/work/brief.json --draft packs/work/draft.json [--publish data/packs.json]
// Exit codes: 0 every pack passed, 2 some failed (the rest were published), 1 nothing usable (packs.json untouched).
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { checkPack, spokenSeconds, storyKey } from "./lib.mjs";

const { values: a } = parseArgs({ options: {
  brief: { type: "string", default: "packs/work/brief.json" },
  draft: { type: "string", default: "packs/work/draft.json" },
  publish: { type: "string" },
  "allow-sample": { type: "boolean", default: false },
} });

const brief = JSON.parse(readFileSync(a.brief, "utf8"));
let draft = { packs: [] };
if (brief.write.length) {
  try {
    draft = JSON.parse(readFileSync(a.draft, "utf8"));
    if (!Array.isArray(draft?.packs)) throw new Error('it needs a "packs" list');
  } catch (e) {
    console.log(`FAIL draft: ${e.message}`);
    draft = { packs: [] };
  }
}

const good = new Map(brief.keep.map((p) => [p.story_id, p]));
let failed = 0;
for (const { story } of brief.write) {
  const pack = draft.packs.find((p) => p?.story_id === story.id);
  const errors = pack ? checkPack(pack, story) : ["no pack was written"];
  if (errors.length) {
    failed++;
    console.log(`FAIL ${story.id}`);
    for (const e of errors) console.log(`  - ${e}`);
    continue;
  }
  console.log(`ok   ${story.id}`);
  // Only known fields go out, so nothing stray in a draft reaches the public page.
  good.set(story.id, {
    story_id: story.id,
    video: { title: pack.video.title, thumbnail_text: pack.video.thumbnail_text, hook: pack.video.hook },
    short_script: { text: pack.short_script.text, seconds: spokenSeconds(pack.short_script.text) },
    carousel: { slides: pack.carousel.slides.map(({ heading, body }) => ({ heading, body })) },
    x_post: pack.x_post,
    sources: pack.sources,
    confidence: pack.confidence,
    facts: pack.facts.map(({ claim, source, quote }) => ({ claim, source, quote })),
    written_at: brief.made_at,
    story_key: storyKey(story),
  });
}
for (const p of draft.packs) if (!brief.write.some((w) => w.story.id === p?.story_id)) console.log(`skip ${p?.story_id}: not in the brief`);

const packs = brief.order.filter((id) => good.has(id)).map((id) => good.get(id));
const nothingUsable = failed > 0 && packs.length === 0;

if (a.publish && !nothingUsable) {
  if (brief.sample && !a["allow-sample"]) {
    console.log("Not published: this is sample data.");
    process.exit(1);
  }
  const out = { generated_at: new Date().toISOString(), ...(brief.sample ? { sample: true } : {}), packs };
  if (dirname(a.publish) && !existsSync(dirname(a.publish))) mkdirSync(dirname(a.publish), { recursive: true });
  writeFileSync(a.publish + ".tmp", JSON.stringify(out, null, 2) + "\n");
  renameSync(a.publish + ".tmp", a.publish); // the page never sees a half-written file
  console.log(`Published ${packs.length} packs.`);
}
process.exit(nothingUsable ? 1 : failed ? 2 : 0);
