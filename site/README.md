# Dashboard page

Static page, no build step: `index.html`, `styles.css`, `app.js`. It reads `data/*.json` beside `index.html` (see CONTRACT.md).

- **Restyle:** colours and typefaces are the variables at the top of `styles.css`.
- **Preview with sample data:** `node fixtures/make.mjs`, then `python3 -m http.server`, then open `/?sample`. A file with `"sample": true` puts a banner and tags on the page. `fixtures/` is never published.
- **Missing or old data:** each feed is flagged separately. Late after 16 hours, out of date after 26 (`LATE_H`, `OLD_H`).
- **What counts as a gap:** `gap_level` is open and `gap_score` is at least 50 (`GAP_MIN`). Below that it reads "Quiet on X". A null `video_count` reads "Not checked".
- File content is untrusted: it is only ever inserted as text, and only https links are made clickable.
