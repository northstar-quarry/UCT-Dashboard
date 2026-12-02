# site-edge-router

A Cloudflare Worker on `uctintelligence.com/*`, the whole site. It is separate from `bars-edge-router` so bars routing risk stays isolated. Cloudflare picks the most specific route, so every bars-edge-router route keeps its requests; `tests/test_site_edge_worker.py` asserts this route by route.

**Why.** web has a Railway volume, so Railway stops the old container before the new one serves.

**The gap, measured.** Over 8 web deploys on 2026-11-28/29 (Railway HTTP logs, read-only), the old container's last 2xx to the new one's first 2xx took 33, 50, 51, 54, 60, 60, 60 and 63 s. In between, Railway answered `502` with `responseDetails: "Retried single replica"`. This Worker rides out that window, and only that.

| Request | What happens |
| --- | --- |
| GET / HEAD answered **502**, or Cloudflare's pre-connect **521/522/523/525/526/530**, or a thrown subrequest | retried, full jitter on backoff 0.5 / 1 / 2 / 4 / 8 / 10 s, at most **8 attempts**, within a **60 s** budget |
| any answer the APP stamped (`X-UCT-App: 1`, `api/app_response_stamp.py`), whatever its status | passed through: an app 502 is its own report of an upstream (OI fetch, catalysts AI, note_sync, broker_sync, flow_proxy, voice; front_app passes the stamp through), so replaying it would re-run vendor or AI work |
| one-shot GETs: OAuth callbacks (`.../callback`, single-use codes, e.g. `/api/j2/notes/connectors/{provider}/callback`) | passed through once (verification, reset and smoke login are POSTs) |
| GET / HEAD answered 503, 504, 520 or 524, or any app 4xx / 500 | passed through. The app had the request: a retry would multiply load on an overloaded pod and replay one-shot GETs. 503 stays excluded until Railway's own 503 is measured |
| POST / PUT / PATCH / DELETE | retried **only** on the pre-connect codes. Never on a thrown subrequest (the app may have committed the body) and never on any 502. The body is buffered (at most 1 MB, known length only); otherwise it is sent once |
| SSE, `/api/stream/*`, WebSocket upgrades, `/assets/*`, `/api/live-prices*`, `/api/snapshot*`, `/api/movers*` | passed straight through, once |
| after 20 requests of one route family (first path segment under `/api`) ran out of retries within 10 s, per isolate | that family passes through unretried for 10 s (the amplification guard: a real outage is not multiplied, and one stuck route does not switch retries off for the rest of the site) |
| an answer that needed retries | carries `X-Site-Edge-Retry: <attempts>` and `X-Site-Edge-Wait-Ms` |

**Cost: keep the Worker off the paths it does not help.** Add these as zone routes with **no Worker** in the dashboard (Workers Routes, Worker: None). They are more specific than `uctintelligence.com/*`, so they skip this Worker and its per-request billing. The pass-through above is the safety net if a route is missing.
- `uctintelligence.com/assets/*`
- `uctintelligence.com/api/live-prices*`
- `uctintelligence.com/api/snapshot*`
- `uctintelligence.com/api/movers*`
- `uctintelligence.com/api/stream/*`
- `uctintelligence.com/favicon*`

**Depends on the app stamp** (#3169, `X-UCT-App`). Until web carries it, every 502 counts as unstamped, so the Worker behaves as it did before this rule.

**Deploy:** the owner runs `npx wrangler deploy` from this directory. **Remove:** delete the route; requests then go straight to the origin as before.

**Tests:** `node --test` here, also run by `tests/test_site_edge_worker.py`.
