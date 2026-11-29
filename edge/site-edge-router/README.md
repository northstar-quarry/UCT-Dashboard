# site-edge-router

A Cloudflare Worker on `uctintelligence.com/*`, the whole site. It is separate from `bars-edge-router` so bars routing risk stays isolated. Cloudflare picks the most specific route, so `/api/bars/*`, `/api/hist/*`, `/api/seed/*` and `/api/stream/bars*` stay on bars-edge-router.

**Why.** web has a Railway volume, so Railway stops the old container before the new one serves. Every web deploy gave members ~10-20 s of 502s on everything web serves: sign-in, pages, prefs, watchlists, and every non-bars API. This Worker rides out that window.

| Request | What happens |
| --- | --- |
| GET / HEAD answered 502, 503, 504, 520-526 or 530 | retried with backoff (0.25, 0.5, 1, 2, 3, 4 s ...) within an 18 s budget |
| the app's own 503 with `Retry-After` or `X-Bars-Shed` | passed through: the app chose it, and the client handles it |
| any app 4xx / 500 | passed through as it came |
| POST / PUT / PATCH / DELETE | retried ONLY when the origin was unreachable: the subrequest threw, Cloudflare answered 521/522/523/525/526/530, or Railway answered its own fallback (`x-railway-fallback: true`). The body is buffered (at most 1 MB, known length only); otherwise it is sent once |
| SSE (`Accept: text/event-stream`), `/api/stream/*`, WebSocket upgrades | passed straight through, once |
| an answer that needed retries | carries `X-Site-Edge-Retry: <attempts>` and `X-Site-Edge-Wait-Ms` |

A request is only retried on its status, before any of its body reaches the member. Nothing is replayed once an app response has begun.

**Deploy:** `npx wrangler deploy` from this directory, by the owner. **Remove:** delete the route; requests then go straight to the origin as before.

**Tests:** `node --test` here, also run by `tests/test_site_edge_worker.py`.

**To verify on the first real deploy:** that Railway's no-healthy-deployment answer really carries `x-railway-fallback: true`. If it does not, a POST during the window is not replayed, which is the safe failure.
