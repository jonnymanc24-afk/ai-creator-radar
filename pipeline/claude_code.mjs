// Writes data/claude_code.json. Notes come from the official changelog, dates from npm. No key needed.
import fs from "node:fs";
import path from "node:path";
import { DATA, writeJson } from "./lib.mjs";

const CHANGELOG = "https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md";
const NPM = "https://registry.npmjs.org/@anthropic-ai/claude-code";
const PAGE = "https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md";
const RELEASES = 10, HIGHLIGHTS = 5;

const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r;
};

export function parse(md) {
  return md.split(/^## /m).slice(1).flatMap((block) => {
    const [head, ...lines] = block.split("\n");
    const version = head.trim();
    if (!/^\d+\.\d+\.\d+/.test(version)) return [];
    return [{ version, changes: lines.filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim()) }];
  });
}

// New things first, then changes, then fixes. The changelog's order is kept inside each group.
const rank = (t) => (/^Added\b/.test(t) ? 0 : /^(Changed|Improved)\b/.test(t) ? 1 : /^Fixed\b/.test(t) ? 3 : 2);
export const highlights = (changes) => [...changes].sort((a, b) => rank(a) - rank(b)).slice(0, HIGHLIGHTS);

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  const md = await (await get(CHANGELOG)).text();
  // If npm is down, the notes are still worth showing, with unknown dates.
  const times = await get(NPM).then((r) => r.json()).then((d) => d.time, () => ({}));
  const releases = parse(md).slice(0, RELEASES).map(({ version, changes }) => ({
    version,
    published_at: times[version] ?? null,
    url: `${PAGE}#${version.replaceAll(".", "")}`,
    highlights: highlights(changes),
    change_count: changes.length,
  }));
  if (!releases.length) throw new Error("no releases found in the changelog");
  writeJson(path.join(DATA, "claude_code.json"), { generated_at: new Date().toISOString(), releases });
  console.log(`${releases.length} releases, newest ${releases[0].version}`);
}
