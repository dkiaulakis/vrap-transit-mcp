# VRAP Multilingual Transit Reports (EN + LT)

This directory contains the bilingual (`EN` + `LT`) delivery reports for **SĮ „Vilniaus rajono autobusų parkas“ (`https://vrap.mpro.site`)**, `v1.1.0`:

- **Executive Hub Overview:** [`index.html`](index.html) (English) · [`index-lt.html`](index-lt.html) (Lietuvių)
- **Client-Safe Showcase & Modernization Report:** [`client-report.html`](client-report.html) (English) · [`client-report-lt.html`](client-report-lt.html) (Lietuvių)

## Explainer Video & Public Media Hosting

- Because this GitHub repository (`dkiaulakis/vrap-transit`) is **private**, external HTML viewers and unauthenticated browsers cannot fetch raw GitHub video blobs directly.
- The 46-second Lithuanian explainer (`public/media/vrap-explainer-lt.mp4`, H.264/AAC `yuv420p` + `faststart`) is both committed inside this repository AND hosted directly on the public portal at **`https://vrap.mpro.site/media/vrap-explainer-lt.mp4`** with `Cross-Origin-Resource-Policy: cross-origin` and `Access-Control-Allow-Origin: *` (strictly scoped to `/media/*` and `/assets/*`), so `<video>` tags inside all EN/LT reports play reliably in every browser.
