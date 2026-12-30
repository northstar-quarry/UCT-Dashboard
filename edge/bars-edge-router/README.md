# bars-edge-router

The Cloudflare Worker that serves member chart data. **`worker.js` in this
directory is the canonical source.**

## Why this directory exists

Until 2026-09-13 this Worker existed **only in the Cloudflare dashboard**. It was
hand-deployed, never version-controlled, and nothing in the repository recorded
that it existed. That gap caused a production outage: an audit read `app/src`,
found no absolute bars hostname, correctly concluded "the frontend only ever
calls same-origin", and *incorrectly* concluded that no browser reaches the
bars-api tier. The Worker — which forwards member browser requests straight
there — was not in the repo to contradict it. A service-credential gate shipped
on the tier and refused every paying member's equities, ETFs and indices.

**Deploy from here from now on.** If you edit the Worker in the dashboard,
copy it back into `worker.js` in the same change.

## What it does

| Request | Goes to |
| --- | --- |
| `/api/bars/UCT*` (breadth) | `WEB_ORIGIN` — breadth lives in the web pod's tables; the tier has only bars.db |
| `/api/bars/US:*`, `NASDAQ:*`, `NYSE:*` (namespaced breadth) | `WEB_ORIGIN` — **any ticker containing a colon**. Added 2026-09-16: the Library is one metric across universes, so `pct_above_50sma` is `UCTA50` *and* `US:A50`, and only the first starts with `UCT`. Until this, `US:A50` was forwarded to the tier — whose breadth DB is 16 KB and empty — and answered `symbol_not_carried`, while the same symbol returned a proper 401 on `WEB_ORIGIN`. |
| `/api/bars/<symbol>` | `BARS_ORIGIN` (bars-api tier) |
| anything else | passed through untouched to the zone's default origin (web) |
| tier network error, times out (8 s), 502/504, or any non-deliberate 5xx | falls back to `WEB_ORIGIN` |
| tier DELIBERATE 503 + Retry-After (`X-Bars-Shed: warming`/`warm-shed`, or a `warming` body) | passes to the browser, `X-Bars-Edge: tier` |
| a GET/HEAD the tier has not answered within 1.2 s (`BARS_HEDGE_MS`) | also asked of web; the first good answer is served (`X-Bars-Edge: web-hedge`). ⛔ `/api/bars/<symbol>` waits 2.5 s instead (see below) |
| a GET/HEAD after web answered for a failing or out-waited tier (the CIRCUIT BREAKER, 2026-11-21) | straight to web for 5 s in that isolate (`BARS_BREAKER_MS`, `X-Bars-Edge: web-breaker`; 20 s until 2026-12-22, when the open windows were the amplifier that filled web during a bars-api restart); a web failure still tries the tier. A tier restart (~11-15 s: a volume cannot be mounted twice) then costs a few hedges per isolate, not one per read |
| web answers a 5xx (its `X-Bars-Shed: web-busy` 503 included, 2026-12-22) | a web FAILURE, never a win: the race keeps waiting for the tier; web's 5xx reaches the browser only when the tier failed too, and it never opens the breaker |
| web has not answered within 8 s (`BARS_WEB_TIMEOUT_MS`, 2026-12-22) | the web leg is aborted (a failure); with the tier failed too the browser gets a retryable 503 (`X-Bars-Shed: edge-timeout`, `Retry-After: 2`, `X-Bars-Edge: web-timeout`), never a 20-48 s wait. A web leg that failed under an open breaker is never asked again for the same read (the tier alone answers; a tier win closes the breaker), and tier + web both unreachable is a 503 `edge-unreachable`, not a Worker exception |
| a GET/HEAD for a symbol shaped like a currency pair (`isPairShaped`: BTCUSD, 2026-12-23) | web, at once (`X-Bars-Edge: web-handoff`): the tier only ever answers a pair "ask web", and asking it first cost ~70 ms. (2026-12-25) When web fails, or has not answered in 2.5 s, an ENTITLED member's read is answered by bars-api's private coin route (`coin-standin`, `coins.js`; needs `TIER_ORIGIN_SECRET`) |
| a GET/HEAD while the breaker is open and web has not answered within 400 ms (`BARS_BREAKER_PROBE_MS`, 2026-12-01) | also asked of the tier; the first real answer (< 500) is served. A tier that answers first CLOSES the breaker (`X-Bars-Edge: tier-probe`): a deploy that restarts web and bars-api together no longer pins 20 s of reads on a booting web leader (measured 2026-12-01: 3-11 s `web-breaker` reads while the restarted tier answered in 90-300 ms) |
| `/api/bars/<symbol>` (carries `history_rev`) | hedged only at **2.5 s** (`BARS_HISTORY_REV_HEDGE_MS`, ~2.9x the tier's measured p99 of 868 ms through the edge, 2026-11-21), so a normal read never leaves the tier; a FAILURE or that long hedge opens a breaker window these reads honour, a window opened by a short-hedge win does not. `history_rev` is comparable only within one store, and web's and bars-api's differ for every series measured (70/70), so a web answer re-points the browser at web's history and it then refuses the tier's. A 10-20 s bars-api swap costs at most 2.5 s on the first read per isolate. `/api/bars-history` keeps the 1.2 s hedge |

**The fallback does not cover 401/403.** Those pass straight to the member. That
is why the tier gate was a visible outage rather than a silent degradation.
Changing it is a routing change and belongs in its own phase.

### Known route quirks — documented, deliberately NOT fixed yet

The Worker Route is `uctintelligence.com/api/bars/*`, which is
method-independent and matches sub-paths. The regex then treats the first path
segment as a ticker. So:

* `POST /api/bars/warm` → ticker `WARM` → forwarded to the tier → **405**
* `/api/bars/_debug_source/X` → ticker `_DEBUG_SOURCE` → forwarded → **404**

Both are accidental. Both are harmless today (the tier simply has no such
route). Fixing them is a routing change and must not ride along with an
entitlement change — do it in its own controlled step, after shadow mode proves
the entitlement signal is reliable.

⚰️ This said the regex's latent `/api/bars-history/...` branch must never be activated by a route. Since
2026-11-29 the route EXISTS (`uctintelligence.com/api/bars-history/*`) and the path has its OWN branch,
checked before that regex: `bars_history.js`, below. The regex branch is no longer reachable for it.

## A coin's prices: `/api/crypto/*` (coins.js, 2026-12-26)

The coins board (`markets`), a header's quote (`quote/<pair>`), a list's rows (`rows?tickers=`) and "is this a pair"
(`pairs?symbol=`) asked web alone, so every web restart (about 25 s) stopped them while the coin CHARTS went on. Web still
answers them all. When it fails, or says nothing for 1.2 s (`COIN_LIVE_HEDGE_MS`; 150 ms for the 5 s after that), bars-api
answers at `/internal/coin-live/<kind>` with the tier secret (`api/services/crypto_standin.py`), ONLY for a member whose edge
cookie verified; `X-Bars-Edge: coin-standin`. Everyone else, and the whole pair list, gets web's own answer or its failure.
The edge cookie gains the path `/api/crypto` (`CRYPTO_COOKIE_PATH`), so web is released before this Worker is deployed.
**Undo:** `npx wrangler@4.166.0 rollback <version>`; web's own answers never depended on it.

## Deep sealed history: `/api/bars-history/*` (bars_history.js, 2026-11-29)

**Why.** The web pod answers a sealed history `public, max-age=31536000, immutable` and the zone caches it.
A cache HIT never reached the origin's gate: measured 2026-11-29, an ANONYMOUS
`GET /api/bars-history/MSFT?tf=D&bars=12500&d=2026-11-27` answered 200, `cf-cache-status: HIT`, 195,794
bytes, no cookie. Every history a member had filled was readable by anyone.

**Now.** Only an ENTITLED read (valid member edge cookie, or valid render/service header) is sent to the
zone's cache: the same URL, the same cache key, the same origin on a miss, so the member hit rate is
unchanged (`X-Bars-Edge: history-cache`). Everything else (anonymous, an expired or forged token, a bearer
the edge cannot verify, any non-read) goes to the origin with `cache: "no-store"` (`X-Bars-Edge:
history-origin`): the origin's own gate answers it, so a member whose edge cookie has lapsed is still served
from the session (uncached), never refused. Any other hostname (workers.dev) is answered 404.

The edge cookie gains a sixth path, `/api/bars-history` (`api/chart_edge_token.py`
`BARS_HISTORY_COOKIE_PATH`); the history pre-warm sweep and the renderers send a service edge token there.

**Turn-on order (owner):** (1) deploy web (the cookie path, the sweep's token; harmless alone), (2) wait
one `/api/auth/me` re-mint (15 min) so members hold the new cookie, (3) `npx wrangler@4.166.0 deploy` from
here (adds the route). Verify: anonymous `curl` of a filled sealed URL answers the origin's 401 (no longer
HIT); a signed-in member's read still shows `cf-cache-status: HIT`. **Undo:** `wrangler rollback` to the
previous version (the route goes with it) or delete the route in the dashboard: everything is as before.

## Per-symbol reference reads (reference.js, 2026-12-01)

**Why.** `/api/ticker-meta/<sym>`, `/api/ticker-ipo/<sym>`, `/api/chart/markers/<sym>`, `/api/research/snapshot/<sym>`
answer the same thing to every member, and every chart flip asked web's GIL-bound leader for all of them: at 50 load-test members
their p95 was 21-27 s with web's thread pools no longer starved (2026-12-01 05:16Z ramp).

**Now.** An ENTITLED GET (valid member edge cookie, or a valid render/service header) is answered from the Cache API
when a copy exists (`X-Ref-Edge: hit`). On a miss the origin answers with the member's session, and the copy is
stored only when the origin marked the answer keepable: a 200 whose Cache-Control carries `max-age=N` (web's
`reference_cache.allow`, set only on a complete answer), with no Set-Cookie. It lives min(N, the route's cap)
seconds (`X-Ref-Edge: miss-stored` / `miss`). Anything else (anonymous, a lapsed or forged token, a non-GET) goes to
the origin uncached (`X-Ref-Edge: origin`). The key is the URL alone; the edge cookie and service header are stripped
before the origin. Any other hostname answers 404.

**Turn-on order (owner):** (1) deploy web (the four cookie paths, `api/chart_edge_token.py REFERENCE_COOKIE_PATHS`;
the snapshot's keepable header), (2) wait one `/api/auth/me` re-mint (15 min) so members hold the new cookies,
(3) `npx wrangler@4.166.0 deploy` from here (adds the four routes). Verify: a signed-in member's second read of
`/api/ticker-meta/NVDA` shows `X-Ref-Edge: hit`; an anonymous `curl` shows `X-Ref-Edge: origin` and the origin's
own answer. **Undo:** `wrangler rollback` (the routes go with it) or delete the four routes in the dashboard.

**The two PAID reads, GATED (2026-12-08): `/api/delisted/<sym>` and `/api/single-stock-etfs/<sym>`.** Their origin
gate (`require_paid` -> `is_paid_user` -> is_paid_or_trial) refuses a `comped` plan the edge entitlement
(`meets_plan_gate`) admits (review of #3549, N1). So the member token now carries one more signed claim, `g: "paid"`,
minted by `api/chart_edge_token.py gate_class` from that SAME predicate (`/api/auth/me` re-mints every 15 min, like the
token itself). A gated route meets the copy only when the verified token says `g: "paid"`; its key is the URL under
`/__ref-gate/paid/` (`cacheKeyOf`), so no other class and no ungated key can read it. Comped, a token minted before the
claim, a service header, anonymous: the origin answers uncached (`X-Ref-Edge: origin`), exactly as before. Both answers
take no member input (`delisted_registry.resolve(sym)`, `ss.lookup(symbol)`). `/api/delisted/list` and
`/api/single-stock-etfs/status|rebuild` are not reference reads: they pass through untouched.

**Freshness on a hit (2026-12-08):** the member's browser gets the origin's own `max-age` LESS the copy's age, so the edge
and the browser together never keep an answer longer than the origin said, counted from when the origin made it (before:
the full `max-age` again on every hit, up to 2x).

| Route | Edge cap | Origin `max-age` (reference_cache) | Gate class |
| --- | --- | --- | --- |
| `/api/ticker-meta/` | 3600 | 300 | none |
| `/api/ticker-ipo/` | 86400 | 86400 (final day only) | none |
| `/api/chart/markers/` | 3600 | 600 (built history only) | none |
| `/api/research/snapshot/` | 600 | 300 (non-empty only) | none |
| `/api/delisted/` | 3600 | 3600 | paid |
| `/api/single-stock-etfs/` | 300 | 300 | paid |

**Turn-on order for the gated pair (owner):** (1) deploy web (the two cookie paths and the `g` claim), (2) wait one
`/api/auth/me` re-mint (15 min), (3) `npx wrangler@4.166.0 deploy` from here (adds the two routes). Verify: a paid
member's second `/api/delisted/LEH` shows `X-Ref-Edge: hit`; a comped or anonymous read shows `X-Ref-Edge: origin` and
the origin's own 402/401. **Undo:** `npx wrangler@4.166.0 rollback <previous version id>` (the routes go with it).

**Bounded stale-while-revalidate (2026-12-11).** Measured 24 h to 2026-12-11 18:20Z: 67-74% of this cache's lookups found an
EXPIRED copy (meta and the snapshot live 300 s). The origin now opts each route in with `stale-while-revalidate=S` in its
Cache-Control (`reference_cache.allow(response, seconds, edge_stale)`); the copy is stored for its fresh time F plus
min(S, the route's `staleCapS`), with its fill time (`x-ref-stored-at`) and F (`x-ref-fresh-s`). Within F: a hit, as above.
Past F, inside F + S: served at once (`X-Ref-Edge: stale`) with `Cache-Control: private, max-age=0` (⛔ a stale copy NEVER
gets a positive browser lifetime), while ONE background refresh per key per isolate (`waitUntil`) asks the origin with
this entitled member's session and stores the new copy. Past F + S: a miss. Only a read that may meet the fresh copy
(same entitlement, same gate class, same `/__ref-gate/paid/` key) may meet the stale one, and only it starts a refresh.
The directive is for this edge only: it is removed from every answer the Worker hands a browser, including anything
else under a reference prefix that is not a reference read (`referencePassThrough`). An encoded symbol
(`NASDAQ%3ABGIN`, `%5EVIX`) is decoded before the route test and keyed ONCE, as `encodeURIComponent(symbol)` (review of
#4850 M1). A refresh is aborted after 10 s (`REFRESH_TIMEOUT_MS`), so its key is always released (L3). A copy stored before
this change (no `x-ref-fresh-s`) is a hit until the Cache API drops it, as before.

| Route | Origin stale window (reference_cache `*_EDGE_STALE_S`) | Worker `staleCapS` |
| --- | --- | --- |
| `/api/ticker-meta/` | 300 | 600 |
| `/api/research/snapshot/` | 300 | 600 |
| `/api/single-stock-etfs/` | 600 | 900 |
| `/api/chart/markers/` | 43200 | 43200 |
| `/api/delisted/` | 86400 | 86400 |
| `/api/ticker-ipo/` | 604800 | 604800 |

**Turn-on (owner), order-independent:** the origin's opt-in rides only with `REFERENCE_EDGE_SWR=1` on web (default OFF:
every header byte-identical to before), so merging changes nothing a browser sees whenever web promotes. (1) Merge.
(2) `npx wrangler@4.166.0 deploy` from here, from master (no opt-in yet = every window 0 = nothing changes). (3) Verify:
a member's `/api/ticker-meta/NVDA` still `hit`/`miss-stored`, `cache-control: private, max-age=<=300`. (4) Set
`REFERENCE_EDGE_SWR=1` on web (Railway; applies on its next restart). (5) Verify: a member's read of
`/api/ticker-meta/NVDA` more than 300 s after its last fill shows `X-Ref-Edge: stale` and `cache-control: private,
max-age=0`; no browser-facing answer carries `stale-while-revalidate`. ⛔ Never set the flag while the Worker before this
change is live: it passes the origin's Cache-Control through on a miss, so browsers would see the directive.
**Undo (the real one, review of #4850 L1):** (1) set `REFERENCE_EDGE_SWR=0` (or unset) on web: new copies get no
window, and the new Worker serves any copy still inside its window correctly (stale = `max-age=0`, refreshed). That alone
is a complete undo; the Worker may stay. (2) Only if the Worker must ALSO go back: first wait out the longest window
already stored, max(F + S) = 86400 + 604800 s (8 days, the IPO route) or purge those copies, THEN
`npx wrangler@4.166.0 rollback <previous version id>`. Rolled back sooner, the previous Worker would keep serving a
windowed copy as a plain `hit` (stale, never refreshed) until the Cache API drops it.

**Rails:** `reference.test.mjs` (node --test; the routed-Worker case needs worker.js to load, which on a box
without Vite-style extensionless resolution it skips and says so), `tests/test_edge_reference_reads.py`,
`tests/test_chart_edge_token.py`.

## Device-pack shards: `/api/barspack/*`, `/api/intradaypack/*`, `/api/earningspack/*` (packs.js, 2026-12-11)

**Why.** Cloudflare, 24 h to 2026-12-11 18:20Z: the shards answer `immutable` for a year but were DYNAMIC (no Cache Rule,
no route): 10.4 GB a day of barspack and 3.6 GB of intradaypack, 1.75-2.8 MB a shard at ~230-250 ms TTFB, every one read
from R2 by web's leader. All three are PAID at the origin (`require_bars_access`; the intraday pack is MEMBER under the
open-reads gate). ⛔⛔ NEVER a plain Cache Rule: that is the 2026-11-29 anonymous-HIT leak on `/api/bars-history`.

**Now.** A shard path (`/api/barspack/<date>/<idx|delta|hot|spark>`, `/api/intradaypack/<date>/<idx|delta>`,
`/api/earningspack/<version>/<idx>`, no query string) read by an ENTITLED request (valid member edge cookie or valid
render/service header) is answered from THIS Worker's own copy (`X-Pack-Edge: hit`), kept in the Cache API under an
internal host (`https://bars-pack.internal/<path>`): no client URL can name that key and no zone request can look it up, so
removing the route leaves nothing reachable. On a miss the origin answers with the member's session and the copy is kept
only when the origin marked the answer `immutable` with a positive max-age, 200, no Set-Cookie (`miss-stored`; `miss`
otherwise), for at most a day (date-keyed packs) or 30 days (the content-keyed earnings pack). ⛔ The member's miss
answer is the origin's, streamed UNTOUCHED (never teed or read: a tee buffered a whole decoded shard, est. 6-9 MB, per
miss); the copy is filled AFTER it (`waitUntil`) from a second origin read piped straight into the Cache API, ONE fill per
key per isolate (`X-Pack-Edge: miss-fill`, `miss-filling` while one runs), read with that member's own session (never the
edge cookie or service header) and aborted after 10 s (`FILL_TIMEOUT_MS`), so its key is always released. The copy is decoded content served without
Content-Encoding (Cloudflare compresses JSON for the browser); a hit's browser gets the origin's own Cache-Control. A
Range read or a percent-escaped shard path is not a shard: the origin's, untouched, never kept. Anything else (anonymous, lapsed or forged token, non-GET) goes to the origin uncached (`X-Pack-Edge:
origin`): its own gate answers. Manifests, `changed` and the admin boards pass through untouched. The earnings pack is
`private` at the origin and needs no change: the Worker, not the zone, keeps the copy, and its bytes take no member input
(`tests/test_edge_pack_reads.py`). The edge cookie gains three paths (`api/chart_edge_token.py PACK_COOKIE_PATHS`).

**Turn-on (owner), order-independent.** Either half alone changes nothing: without the route the new cookie paths are
ignored by the origin; without the cookie a member's read is not entitled at the edge and the origin answers (as today).
(1) Merge (web promotes on its own schedule: members hold the cookie within one `/api/auth/me` re-mint, 15 min).
(2) `npx wrangler@4.166.0 deploy` from here, from master (adds the three routes). Verify: a signed-in member's second read
of a barspack shard shows `X-Pack-Edge: hit`; an anonymous `curl` shows `X-Pack-Edge: origin` and the origin's 401; a
manifest has no `X-Pack-Edge`. **Undo:** `npx wrangler@4.166.0 rollback <previous version id>` (the routes go with it; the
copies sit on an internal key nothing else reads). The cookie paths may stay.
⛔ **A bad copy, and any same-date republish (review of #4861, L1/L2):** the copies live under `bars-pack.internal`, which
no URL purge can name, so a wrong shard stays until its cap runs out (a day; 30 days for the earnings pack) unless the
zone is purged with **Purge Everything**. A barspack or intradaypack REPUBLISHED under the same date (a repair after the
morning build) must be followed by Purge Everything, or members keep the earlier shard for up to a day (their browsers
already hold it a year: `immutable`). The earnings pack's version is a content hash, so a republish is a new URL.

**Rails:** `packs.test.mjs` (the routed-Worker case needs `--import ./test-support/extensionless.mjs`),
`tests/test_edge_pack_reads.py`, `tests/test_chart_edge_token.py`.

## Deep intraday history: `/api/hist/*` (history.js, not live until its route and bucket exist)

`history.js` answers two paths straight from the `HISTORY` R2 bucket (the history lake,
`tools/history_lake/`); no origin is asked:

* `/api/hist/v1/index/<s-SYMBOL>.json` — the symbol's index: every piece it has, with each piece's
  CRC and its place (`off`, `bytes`) in its pack, plus the symbol's split table.
* `/api/hist/v1/<series>/<s-SYMBOL>/<period>.ubh?c=<crc>&o=<off>&n=<bytes>` — one piece, read as ONE
  ranged read of `packs/<series>/<period>.pack`. The bytes must be a whole piece whose own header
  names this symbol, series, period and CRC, or the answer is 409 (the client re-reads the index).
  A piece the pack does not hold is first looked for at the same place in `<pack>.prev`, the pack a
  publish just replaced (2026-12-30: a publish refused every symbol whose new index was not up yet, for
  12 minutes). Found there it is checked, kept and answered like any other (`X-Bars-Edge: history-prev`,
  or `history-tier` through `LakePiece`). **Turn-on:** the publisher first (it writes `.prev` from its next
  run on), then `npx wrangler@4.166.0 deploy` from here. **Undo:** `npx wrangler@4.166.0 rollback <previous
  version id>`: the answer is 409 again; nothing to purge (a kept piece is keyed by its content).
  Sent with `Content-Encoding: br` and the piece header in `X-Ubh-Header`, so the browser inflates
  it natively; `immutable` for a year (the URL names one exact content). The header comment in
  `history.js` has the details.

**Entitlement is enforced on this surface** (valid member cookie or valid service header,
otherwise 401). `/api/bars/*` below is unchanged and still shadow-only. `HISTORY_PREFIX` (optional
variable) is prepended to every object key if the lake shares a bucket.

To turn it on: (1) build the packs and run `tools/history_lake/publish.py --upload` (packs first,
then indexes), (2) bind the bucket to this Worker as `HISTORY`, (3) add the Worker Route
`uctintelligence.com/api/hist/*`, (4) deploy `worker.js` and `history.js` together (Wrangler, or both
files in the dashboard editor). Until step 3 the path never reaches this Worker; until step 2 it
answers 503. Then a browser opts in with `localStorage['uct.historyLake']='1'`
(`app/src/data/barStore/historyFeed.js`) until the default changes.

## The day snapshot: `/api/hist/live1m/v1/<date>/snap-<SSSS>-<id>.bin` (live1m.js, 2026-12-21)

The universe minute frames (`live1m.js`: a minute file a minute, `today.bin` the day so far) made a page opened
mid-session read the whole day before any device copy was current (62 MB at 14:30 ET). The publisher also writes the
day **symbol-major** (`api/services/minute_snapshot.py`): the frame chain, and every symbol's rows in 256 shards,
each gzip on its own, in an object written **once** under a new name each time (`head.json` names the newest:
`snap`). Two ways to read it, both behind the same entitlement as every live1m path:

| ask | answer |
|---|---|
| `GET .../snap-<SSSS>-<id>.bin` | the whole object as stored (it is not gzip as a whole), `immutable`; the data center keeps a copy for an hour after one R2 read (`X-Bars-Edge: live1m` / `live1m-edge`) |
| `GET .../snap-<SSSS>-<id>.bin?parts=<offset>:<length>,...` | those byte ranges, read from R2 and joined in the order asked (`X-Bars-Edge: live1m-parts`), not kept. At most 40 ranges, 1 MB each, 4 MB together (ranges that touch are ONE R2 read, and at most 6 reads are in flight); a list that is not one is a 400 before R2 is asked, a range R2 answers short is a 416 (never joined), a missing object a 404 |

A device reads the chain and the shards its charts need in one `?parts=` request (a few hundred KB) and streams the
whole object behind it (`app/src/lib/minuteFrames/consumer.js`). No new route, cookie scope or binding: the path is
under `/api/hist/*` and the object is in the `LIVE1M` bucket. **Turn-on:** `npx wrangler@4.166.0 deploy` from here;
until then the path is a 404 and devices read `today.bin` as before. **Undo:** `rollback`, or
`MINUTE_FRAMES_SNAPSHOT=0` on stream-ingest (no head names a snapshot, nothing asks for one).

## First-frame seed: `/api/seed/*` (seed.js, not live until its route exists)

`seed.js` serves the first-frame seed packs (`docs/charts/first-frame-seed-format.md`) straight from
R2; no origin is asked:

* `/api/seed/v1/latest.json` — the manifest (build id, as-of session, per-timeframe url, bytes,
  sha256). `private, max-age=60`.
* `/api/seed/v1/<YYYYMMDDTHHMMZ>/<tf>.ffs` (`tf` = 1 5 15 30 60 D) — one timeframe's whole pack.
  `private, immutable` for a year; a single `Range` is answered 206 (resumed downloads); the Worker
  keeps a copy of each whole pack in the data center's Cache API under `/api/seed/__edge/`.
* `/api/seed/v1/eth/latest.json` and `/api/seed/v1/eth/<build>/<tf>.ffs` (`.delta.ffs`; `tf` = 1 5 15 30 60): the
  extended-hours packs (`api/services/ffseed_eth.py`), served the same way. 404 until that builder is armed.

Entitlement is enforced exactly as on `/api/hist/` (member cookie or service header, else 401).
Bindings: `SEED` (R2 bucket; falls back to `HISTORY`), optional `SEED_PREFIX` (default `ffseed/`,
the prefix the worker's builder `api/services/ffseed.py` uploads under in the `DATA_SYNC_BUCKET`).

To turn it on (owner): (1) arm the builder on the worker (`FFSEED_ENABLED=1`, manual worker deploy)
and confirm `ffseed/latest.json` exists in the bucket, (2) bind that bucket to this Worker as `SEED`
(or reuse `HISTORY` if it is the same bucket, with `SEED_PREFIX` if needed), (3) add the Worker
Route `uctintelligence.com/api/seed/*`, (4) deploy `worker.js` + `seed.js` together. Until step 3
the path never reaches this Worker; until step 2 it answers 503. Tests: `node --test seed.test.mjs`
(packs built by the Python encoder, `tools/ffseed_make_js_fixture.py`).

## Phase 1 — shadow entitlement (current)

The Worker reads the `uct_chart_edge` cookie, verifies it with
`env.CHART_EDGE_SECRET` (HMAC-SHA256 via Web Crypto), and **logs a
classification only**:

```
{"evt":"edge_entitlement","cls":"EDGE_ENTITLEMENT_VALID","family":"bars","method":"GET"}
```

`cls` is one of `EDGE_ENTITLEMENT_VALID | _MISSING | _EXPIRED | _INVALID`.

**Routing is identical for all four.** Nothing here can deny a request. There is
no enforcement flag to flip by accident — the branch simply does not exist yet.
The whole shadow block is wrapped in `try/catch`, so a bad binding degrades to
"no log line", never to a failed chart.

The token is minted by `api/chart_edge_token.py` and is **stripped from the
upstream request** before the origin call: the origins have no use for it, and an
entitlement artifact must never drift toward a shared cache key.

## Configuration

| Where | Name | Notes |
| --- | --- | --- |
| Cloudflare → Workers & Pages → `bars-edge-router` → Settings → Variables and Secrets | `CHART_EDGE_SECRET` | Add as **Secret** (encrypted), not a plaintext variable |
| Railway → `web` service → Variables | `CHART_EDGE_SECRET` | Must be the **same value** |
| Railway → `web` (optional) | `CHART_EDGE_TOKEN_TTL_SECONDS` | Defaults to 900 (15 min) |

**It is not `PUSH_SECRET`.** `PUSH_SECRET` is the internal service credential and
also signs webcal export tokens, capture tokens and OAuth state — rotating it
breaks every member's calendar subscription. This token is browser-held and
verified by third-party edge infrastructure, so it gets its own key with one job.

Until `CHART_EDGE_SECRET` is set on both sides, everything still works: web mints
no token, and the Worker classifies `MISSING` and routes exactly as before.

## Tests

```
node --test           # from this directory
```

Also run from the Python suite by `tests/test_chart_edge_worker_interop.py`,
which mints a token in Python and classifies it **here**, so a cross-runtime
drift (base64 padding, key encoding, integer types) fails a test instead of a
member's chart.

## Deploying

**From this directory, with Wrangler. `wrangler.json` is the deployed configuration** (since 2026-11-28):
the routes, the R2 bindings, the plain variables, observability, and the Workers Cache layout below. It was
read back from the live Worker (version `5ba3e055`, last deployed from the dashboard editor) so a deploy
from here changes none of them. `CHART_EDGE_SECRET` stays a dashboard secret (Wrangler keeps secrets);
`keep_vars: true` keeps any variable set in the dashboard (the `LAKE_TIER` / `TAIL_CACHE` switches).

```
node --test                                   # first: every rail green
npx wrangler@4.166.0 deploy --dry-run         # the bundle and bindings it would upload
npx wrangler@4.166.0 deploy                   # uses the owner's wrangler login (OAuth); prints the version id
```

**Undo a deploy:** `npx wrangler@4.166.0 rollback <previous version id>` (list them with
`npx wrangler@4.166.0 deployments list`), or Workers & Pages -> bars-edge-router -> Deployments -> the
previous one -> Rollback. Turning ONE feature off needs no rollback: set the plain variable `LAKE_TIER=0` or
`TAIL_CACHE=0` (Settings -> Variables), which the code reads on every request.

⛔ **The Worker also answers on `bars-edge-router.<account>.workers.dev`** (`workers_dev: true` in
`wrangler.json`, kept as it was). That hostname is an **anonymous alternate entrance**: `/api/hist`,
`/api/seed` and the live-minute paths refuse it (401: the edge cookie is scoped to `uctintelligence.com`,
so a browser never sends it there), but `/api/bars/*` is still SHADOW-only, so through workers.dev it
forwards to the tier exactly as the zone route does. Turning `workers_dev` off is a separate, deliberate
change (nothing in the app calls that hostname); enforcement closes it by construction.

If you edit the Worker in the dashboard, copy it back here in the same change (the dashboard editor
cannot see `entry.js`'s cached entrypoints, so a dashboard paste of `worker.js` alone REMOVES them).

## Workers Cache: the lake piece and the shared tail (2026-11-28)

`entry.js` is the module entry. It exports three entrypoints; `wrangler.json` `exports` puts a cache in
front of two of them and NOT in front of the routed one:

| Entrypoint | Cached | Reached by | What it answers |
| --- | --- | --- | --- |
| `default` (worker.js) | no | every route | everything, as before; checks entitlement on every request |
| `LakePiece` (history.js `serveLakePiece`) | yes, a year, tiered | `ctx.exports` only, after the entitlement check | one lake piece out of R2, only when it validates |
| `BarsTail` (tail.js `serveTail`) | yes, a few seconds | `ctx.exports` only, after the entitlement check | one `/api/bars/<sym>` answer from bars-api |

Neither cached entrypoint has a route, a hostname or a workers.dev URL, so nothing anonymous can reach
what they keep. `cross_version_cache: true`: a deploy does not empty the lake copy (a piece's key is its
exact content, so it is never stale).

* **Lake pieces** (`/api/hist/v1/<series>/...`): this data center's Cache API copy first (as before), then
  `LakePiece` behind Workers Cache (tiered: a piece read once at ANY data center is an upper-tier hit at the
  others), then R2, then the pack a publish just replaced. Answer header `X-Bars-Edge: history-edge |
  history-tier | history | history-prev`.
* **The shared tail** (`/api/bars/<sym>`, entitled GETs only): see tail.js's header for the rules and the
  client contract. `X-Bars-Edge: tail-cache` (a copy, with `X-Tail-Age-Ms`), `tail-fill`, or `tier` (the
  tier's own answer, not cacheable: no_data, an unverified tail, a Retry-After). Unentitled reads, `warm=1`,
  breadth and any unknown parameter take the old path unchanged.

## ⛔ Before enforcement: renderers that run OFF the web pod

Two renderers screenshot the public `/r/chart` page from the owner's PC, not from
`chart-renderer`, and so never pass through `render_house_chart`:

| Renderer | Where | Token source |
| --- | --- | --- |
| Morning Wire's Substack letter | `morning-wire/substack/chartwidget.py` | `POST /api/r/edge-service-token` (PUSH_SECRET bearer) |
| Sunday Scans | `uct-sunday-scan/sunday_scan/charts.py` | same |

Each must attach the returned `X-Chart-Edge-Token` to its `/api/bars/` requests
(same host, https — the scope `services/chart_renderer/edge_scope.py` enforces).
**Enforcement must not ship until the shadow log shows `EDGE_SERVICE_VALID` for
both.** A renderer that is denied does not error: it drops every chart that fails
its judge and ships the letter WITHOUT it — which is how the wire lost every
chart 2026-09-14..25 when the web pod's `/api/bars` gate landed, unnoticed for
ten drafts.

## TAIL_LOCAL: the whole-answer copy kept in this data center (2026-12-01; OFF until `TAIL_LOCAL=1`)

**Why.** The rig pass of 2026-12-01 (#3607's `edge-tail` / `edge-tier` Server-Timing, 66 fresh-key reads): a fill's own tier
read was p50 37 ms but ~170-190 ms on AAPL/NVDA/MSFT/TSLA/AMZN/BMI/TTEK, while bars-api's own Server-Timing for those keys
is 3-10 ms. The Worker that fills a tiered miss runs where Workers Cache puts it (an upper tier Cloudflare chooses; it
cannot be turned off or placed), far from bars-api for some keys. On top: the tiered hop (p50 41 / p90 81 ms) and one
2.5 s stall inside the cache layer (BCPC 15m: `edge-tail` 2,563 ms around a 49 ms tier read).

**Now, when on.** The gateway keeps the copy in this data center's Cache API (key on the internal host) and fills it itself
through `serveTail`: same keep rules, same TTL ceiling, a tier failure is still `TIER_FAILED`. Cost: one tier read per key per
max-age per data center (no cross-data-center sharing, no collapsing), each ~3-10 ms of bars-api work. The split path is not
used while it is on. **On:** plain variable `TAIL_LOCAL=1`. **Off:** `TAIL_LOCAL=0`. **Check:** `edge-tier` p90 drops to the
near cluster, `edge-tail - edge-tier` to ~0 on fills.

## The split tail (tail.js `readSplit` + tail_split.js, 2026-11-29; OFF until `TAIL_SPLIT=1`)

**Why.** The whole-answer copy lives 3-5 s because its forming bar moves, so 49% of member reads found it expired and
paid a full tier read (cloud rig 2026-11-28/29: p50 78.9 ms, p100 813 ms). Nearly all of an answer is CLOSED bars,
final until `history_rev` changes (`docs/architecture/bar-contract.md`).

**How.** The tier answers two new internal parameters (`api/services/bars_tail_split.py`; no client can send them):
`split=1` (the full answer + `complete_t`, the row whose bucket ends at `complete_through`) and `after=<t>` (the full
answer computed as always, minus its rows at or before `t`, plus `window_start`/`window_len`). The gateway keeps each
path's CLOSED half in this data center's Cache API (6 h; it is validated, never trusted, so age cannot make it wrong),
asks the shared copy for the TAIL half only, and stitches. `stitch` refuses unless the result is provably the full
answer (same `history_rev`/`adj_basis`/`cache_key`/grid/session, `complete_through` not backwards, the window's first
row and length exact); a refusal reads the full answer. Members never get a split field or a stripped half.
`X-Bars-Edge: tail-stitch | tail-stitch-fill` (stitched), `tail-cache | tail-fill` (whole), as before otherwise.

**Rails.** `tests/test_bars_tail_split.py` (the property over random instants, every close edge, overnight, D; writes
`__fixtures__/tail_split.json`), `tail_split.test.mjs` (the JS copy against those cases), `tail_split_gateway.test.mjs`
(through the routed Worker against a simulated tier: the member's answer IS the tier's at the copy's read instant, at
every instant; one tail read per TTL per data center; a correction refuses; a stale or passed tail half is never used).

**Intraday only** (review of #3161, M1): D/W/M never split, at the Worker (`SPLIT_TFS`) and at the tier, because W/M's
newest periods are derived on read from the stored daily rows while their identity is W/M's own `history_rev`. The
closed halves are keyed on the internal host (`bars-tail.internal`), so no zone request can match one.

**Turn on (owner):** deploy bars-api (the tier params), then set the plain variable `TAIL_SPLIT=1` on the Worker.
**Off:** `TAIL_SPLIT=0` (read on every request).

## The tier origin secret (S1, 2026-11-29): who else reads bars-api

bars-api's public Railway domain serves `/api/bars/*` and `/api/bars-history/*` UNGATED (the 2026-09-13 receipt in
`api/bars_api_main.py`: a service gate there refused every member, because this Worker forwards member reads verbatim).
Now this Worker adds `x-tier-origin-auth: <TIER_ORIGIN_SECRET>` (a Worker SECRET) to every tier fetch it makes (the
routed path and the shared-tail entrypoint; never the web hedge, never a browser answer; a client's own copy of the
header is stripped). bars-api (`api/services/tier_origin_gate.py`) classifies each data-route read `edge` / `service`
(the PUSH_SECRET bearer the web pod's proxy already sends) / `unknown`:

* `BARS_TIER_GATE` unset or `shadow` (default): counted, never refused. Read `GET /api/tier-gate/stats` on bars-api
  with the service bearer: who the unknown callers are (route family, a 24-char user-agent prefix, via Cloudflare or
  direct).
* `enforce`: an unknown read is answered 401. FAILS OPEN (counted as `enforce-without-secret`) when bars-api has no
  `TIER_ORIGIN_SECRET`, so a missing secret can never take the charts down.

**Order (owner):** (1) generate one random value; set it as the Worker secret `TIER_ORIGIN_SECRET`
(`npx wrangler@4.166.0 secret put TIER_ORIGIN_SECRET`) and as the bars-api variable of the same name; (2) deploy
bars-api and the Worker; (3) watch `/api/tier-gate/stats` through a full market day: `unknown` should be zero or
explained; (4) only then `BARS_TIER_GATE=enforce` on bars-api. Undo: `BARS_TIER_GATE=shadow` (or `off`).

## One symbol's seed window: `/api/seed/v1/<build>/<tf>/sym/<s-SYMBOL>` (seed_piece.js, 2026-11-29; OFF until `SEED_PIECE=1`)

A symbol a device does not hold (outside the cap universe, or before the packs downloaded) went to the tier (cloud
rig: cold fill p50 95 ms, p100 1,996 ms). This answers that ONE symbol's first-frame window from the PoP with no new
object written: the pack's trailer (kept per isolate and in the Cache API) gives the blob's place, and the blob is ONE
ranged R2 read, behind the `SeedPiece` entrypoint (Workers Cache, tiered, keyed by content: pack, symbol, length,
CRC). The bytes are validated (inflated length + the full column decode and CRC, `piece.js decodeBody`) before they
are kept or sent, at the entrypoint AND at the gateway; anything else is 409, a symbol the pack lacks 404.
Entitlement is enforced first (seed.js). The body is the stored blob (`Content-Encoding: gzip` for a gzip pack), the
trailer entry in `X-Ffseed-Entry` (`asof` = the pack's session, `sym_asof` = the symbol's own). (2026-12-12) The header
also carries the trailer's own facts about the symbol where it states them (`symbolFactsOf`): `whole` (the full-depth D
pack, the symbol not `partial`), `rth_whole`, `series_from`. The device store reads a piece for a symbol whose pack it does
not hold (app/src/data/deviceStore/piece.js, OFF unless `localStorage uct.deviceStore.piece = 1`) and serves it with every
rule of a pack's row. Measured 2026-12-12 from the owner's PC (16 symbols x 2 reads): cold 127-588 ms (p50 ~300 ms,
`seed-piece-tier`), warm 14-56 ms (p50 ~18 ms); 0.2-6 KB on the wire for a 5m piece (1,000 bars), 0.2-51 KB for a
full-depth D piece.

**Deploy (owner):** `npx wrangler@4.166.0 deploy` from here (adds the `SeedPiece` entrypoint; inert), then the plain
variable `SEED_PIECE=1`. **Check:** a signed-in `GET /api/seed/v1/<build from latest.json>/D/sym/s-AAPL` answers 200
with `X-Ffseed-Entry`, a second ask shows `X-Bars-Edge: seed-piece-tier`; `s-NOPE` answers 404. **Off:** `SEED_PIECE=0`.
