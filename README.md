# D-Ticket Route

A Deutschlandticket-first live journey planner for Germany, as an installable web app:
**https://hasmukh5414.github.io/dticket-route/**

- Deutschlandticket routes first (RE, RB, S-Bahn, U-Bahn, tram, bus, ferry); routes that need ICE/IC, FlixTrain or mountain railways are listed separately with € and buy links
- Live delays, cancellations and platform changes from DELFI (every German operator) via [Transitous](https://transitous.org) (MOTIS, RAPTOR-based routing)
- Optional live-data server compares DB (bahn.de / DB Navigator, D-Ticket-only mode) and regional systems, picked automatically from where you travel: EFA systems (Bayern-Fahrplan, bwegt Baden-Württemberg, VRR NRW, VRN, VVO Sachsen, efa.de Niedersachsen/Bremen) and HAFAS systems (saarVV, S-Bahn München, RMV, NVV, VBB, BVG, mobil.nrw, NAH.SH, VBN, VMT, INSA, AVV, VSN, INVG, RSAG, VOS)
- Live tracking every minute with automatic re-planning, notifications, live vehicle position on a map, full trip view, departure boards
- Walking detail: distance, uphill/downhill, stairs and lifts, step-by-step directions, Google Maps link; options for walking speed, avoiding hills, step-free, bikes and extra change time
- Earlier/later connections, editable time, sorting (best, departure, arrival, fewest changes, least walking), reliability rating, saved journeys and favourite routes

## Live-data server (Cloudflare Worker, free)

DB and the regional systems don't allow requests straight from a browser, so `worker/` contains a small proxy.

1. Create a free Cloudflare account and an API token with the **Edit Cloudflare Workers** template.
2. In this repo: Settings → Secrets and variables → Actions → add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. Run the **Deploy live-data worker** action (or push a change under `worker/`).
4. Put the worker address (`https://dticket-route.<your-subdomain>.workers.dev`) into `config.json` or the app's Settings.

Data: [Transitous sources](https://transitous.org/sources/), map and walking data © OpenStreetMap contributors. Non-commercial personal use.
