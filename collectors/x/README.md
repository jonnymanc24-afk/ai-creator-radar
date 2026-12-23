# X collector

Finds AI stories taking off on X and writes `out/x_stories.json`. Claude follows [RUN.md](RUN.md) in the Claude desktop app, using a browser already signed in to X. It only reads.

| File | Job |
|---|---|
| `queries.json` | The searches and the time window |
| `extract.js` | Reads the posts on an open X page |
| `build.mjs` | Checks the posts, does the maths and writes the output |
| `RUN.md` | The steps for one run |
| `out/` | Collected data. Not committed |

## Output

`x_stories.json` has `generated_at` and `stories`, hottest first. Times are ISO UTC, and a count X didn't show is `null`.

- `x.posts` is how many collected posts matched the story, not every post on X. The other `x` counts are totals across those posts.
- `first_seen_at` is the time of the earliest post collected for the story, kept from run to run while the story stays in the file.
- `heat` is likes, replies and double-counted reposts, halved for every 18 hours of a post's age, on a log scale from 0 to 100. A total of about 1,000 scores 60, and 10,000 scores 80.

X doesn't show view counts in signed-in search results, so `views` is usually `null`.

`run.json` says how the last run went: `ok`, `partial` or `failed`, with a reason. A failed run leaves the previous `x_stories.json` alone, so check `generated_at` to see how old it is.
