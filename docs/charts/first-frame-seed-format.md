# First-frame seed: pack format `UFFSEED1`, version 1

A chart opened at random (any stock, any timeframe, a ticker nobody has viewed) must draw in under
20 ms. One network round trip is longer than that, so the bars a chart's FIRST FRAME needs are kept
on the member's device: one file per timeframe, every symbol's newest N bars, read by a Worker in
~0.3-2 ms. This document is the byte-level contract between the server that builds those files
(`api/services/ffseed.py`, `api/services/ffseed_format.py`) and the browser that reads them.

It is the history lake's pack (`tools/history_lake/FORMAT.md` section 9, `UBHPACK1`) with a lighter
per-symbol blob: the lake's piece BODY only, raw or gzip, never Brotli (Chrome's
`DecompressionStream` has no Brotli; it has `gzip`, `deflate`, `deflate-raw`). The body is byte for
byte a lake piece body, so `app/src/data/historyLake/piece.js` `decodeBody` decodes it unchanged.

## 1. What a pack holds

| tf   | `tunit` (s) | N (newest bars) | which bars                                                         |
|------|-------------|-----------------|--------------------------------------------------------------------|
| `1`  | 60          | 1000            | regular session only                                               |
| `5`  | 300         | 1000            | regular session only                                               |
| `15` | 900         | 1000            | regular session only                                               |
| `30` | 1800        | 1000            | regular session only                                               |
| `60` | 1800        | 1000            | regular session only, the `'60'` key's stored 09:30-anchored grid  |
| `D`  | 86400       | FULL (60000)    | the WHOLE served daily series (section 11)                                          |

* **D is the whole series (2026-11-28, owner decision, zero-network switch PR 3.1; was 350).** Section 11.
  `FFSEED_DEPTH_D=350` on the worker restores the shallow first-paint window.
* **Intraday depth 1000 (2026-11-28, owner decision, zero-network switch PR 1.6).** `1` `5` `15` `30` were 600 / 300 /
  300 / 300: a device copy draws a view whole only from `COVER_ROWS` (600, `app/src/data/barStore/coverRows.js`) rows
  on, so a 300-row copy never covered and every present-day intraday switch on a never-viewed ticker waited for the
  network. `FFSEED_DEPTH_<tf>` on the worker overrides each (a variable, no code). Sizes: section 7.
* **The bars are `/api/bars`' bars**, value for value: the builder reads them through the two calls
  `/api/bars` answers a warm request with (`bars_sqlite.get_bars` + `bars_fetch._fmt_sqlite_bars`:
  split-adjusted, sanitized, 4-decimal store grain), reading the same row count the chart's first
  paint asks for. A chart that paints the seed and then receives the server's answer sees the same
  bars where they overlap (pinned by `tests/test_ffseed.py`, which runs the real serve path).
* **Regular session** = the client's `isRthBar` (`app/src/components/chart/barTime.js`):
  09:30 <= ET minute of the bar's START < the session close, 16:00, or 13:00 on an NYSE early-close
  day. On `60` that keeps 09:30, 10:30 ... 14:30 and the 15:30 half bar (12:30 on a half day); the
  pre-market 09:00 bar and every clock hour are dropped. The `60e` (clock-hour, extended) grid is
  not seeded.
* **As-of session.** Only bars of sessions up to the build's as-of session (the last closed
  session) are included, so a build never freezes a forming bar. A symbol whose newest bar is older
  than the as-of session is LEFT OUT (its server answer would differ: the request path heals it).
* A symbol may hold fewer than N bars (a recent listing): the server has no more either.
* A stored 60m series still on the pre-2026-11-10 clock-hour layout is left out (`old_grid`):
  `/api/bars` rebuilds such a series (a store write) before serving it, and the builder never writes.

## 2. Files and manifest

```
R2 (DATA_SYNC_BUCKET)                          edge URL (seed.js, entitlement required)
ffseed/latest.json                             /api/seed/v1/latest.json            private, max-age=60
ffseed/<build>/<tf>.ffs                        /api/seed/v1/<build>/<tf>.ffs       private, immutable, 1 year
```

`<build>` is the build's UTC time `YYYYMMDDTHHMMZ`; `<tf>` is one of `1 5 15 30 60 D`. Packs are
uploaded first and `latest.json` last, so a manifest never names a pack that is not there. The two
newest builds are kept (`FFSEED_KEEP`), and while a session already published is rebuilt (a gated
retry, a force: section 9) also the build that session's first build diffed against (section 10,
"Which base").

`latest.json` (compact JSON, keys sorted; wrapped here):

```json
{"asof":"2026-11-18","basis":"served","build":"20261119T0131Z","built_at":1795138260,
 "comp":"gzip","grid":"rth","kind":"ffseed","v":1,"universe":{"count":3639},
 "tfs":{"5":{"bars":1085400,"bytes":5839102,"depth":300,"key":"ffseed/20261119T0131Z/5.ffs",
             "sha256":"9f2c...","short":12,"symbols":3618,"tunit":300,
             "skipped":{"error":0,"incomplete":7,"inexact":0,"no_bars":9,"old_grid":0,"stale":12},
             "complete":{"floor":0.9,"last_bucket":1795035300,"proven":true,"reach_last":3571,"share":0.987},
             "url":"/api/seed/v1/20261119T0131Z/5.ffs"}, "...": {}},
 "refused":{"30":{"reason":"2104 of 3541 symbols reach the session's last bucket (59.4%), floor 90%",
                  "symbols":3541,"symbol_floor":1500,"incomplete":0,"complete":{"...":"as above"}}},
 "splits":{"session":"2026-11-19","symbols":{"BRK-B":2.0,"ZZREV":0.1}}}
```

(Numbers in this example are illustrative; section 7 has measured sizes.) A client compares
`build` with what it holds, downloads each changed `url`, checks `bytes` and `sha256`
(`crypto.subtle.digest('SHA-256', ...)`), and only then swaps the file in. A pack that fails the
check is discarded whole.

### `complete` and `refused`: an intraday pack is whole through the session's last bucket (2026-11-21)

Every intraday entry carries `complete`: `reach_last` of its `symbols` end at `last_bucket`, the as-of
session's last regular bucket on that timeframe's grid (15:59 / 15:55 / 15:45 / 15:30 / the 15:30 hour;
three hours earlier on an early close), `share` = their ratio. For 5m / 15m / 30m / 60m `proven` is true:
a symbol is in the pack only when the post-close pass proved its session complete (section 9;
`skipped.incomplete` counts the ones left out), and the pack is published only when `share >= floor`.
A symbol with no print in the last bucket is complete and still lowers `share`. 1m is measured only
(`floor` null). A daily entry has no `complete`.

A 5m / 15m / 30m / 60m pack under its symbol floor or its completeness floor is **refused alone**: it is
not uploaded, `tfs` does not name it, and `refused[tf]` says why. The other timeframes are published.
A device skips a timeframe the manifest does not name (`engine.ingestAll`), so it keeps the generation
it holds. When that generation's as-of day is OLDER than the new manifest's, the split guard (which reads
the new manifest's `splits`) refuses it past its own as-of day and the chart loads that timeframe from
the network. When it is the SAME as-of day (a rebuild of a session that refused the timeframe) the held
generation keeps being read: a refusal never removes what a device already holds. `refused` is a new key:
older readers ignore it.

### `splits`: the next session's basis changes (the device's split guard)

The packs are split-adjusted AS OF `asof`. On the next session the server's answer for a symbol
that splits that day is on a new basis (every older bar rescaled), so a device copy of that symbol
must not be joined to it. `splits` tells the device which symbols those are:

```json
"splits": {"session": "2026-11-19", "symbols": {"BRK-B": 2.0, "ZZREV": 0.1, "ZZODD": null}}
```

| key       | meaning                                                                          |
|-----------|----------------------------------------------------------------------------------|
| `session` | the first NYSE trading day after `asof` (`nextSessionISO(asof)` on the device)   |
| `symbols` | an OBJECT: seed symbol (seed spelling, `BRK-B`) -> ratio, shares after per share before (`2.0` a 2-for-1, `0.1` a 1-for-10 reverse), `null` when the vendor gave no usable ratio. Every seed symbol with a split executing on `session`. |

* `symbols` is an object, not an array, because the device reads `Object.keys(splits.symbols)`
  (`app/src/data/deviceStore/engine.js` `_splitsOf`): an array there would yield the keys `"0"`,
  `"1"`, ... and name nobody, i.e. fail OPEN.
* **Field present** = the source answered completely for `session`. `{}` therefore means "no seed
  symbol splits next session", never "could not ask". **Field absent** = the source could not
  answer (no key, an error on any page, a truncated answer): the device keeps its guard closed and
  uses no copy past `asof`. A build never fails for want of this list; it publishes without it.
  Except (2026-11-22): a REBUILD of a session already published (a gated retry, a force) whose own read
  fails keeps the published manifest's `splits` when it is for the same `session` (that read answered
  completely for it), rather than replacing it with a manifest that has none (which would close every
  device's guard for that session). What that list cannot know is the same as below, as of its own read.
* **Source.** The store's bars are Massive aggregates fetched `adjusted=true`, which adjust for
  splits only (forward and reverse; never dividends or spin-offs), and the serve path heals a split
  factor the store missed from FMP's split list (`bars_sanitize._fetch_meta`). So a split is the
  only corporate action that rebases a served series. The list is:
  1. Massive `/v3/reference/splits` with `execution_date` = `session`, one paginated read for the
     whole market (`reference_corp_actions.fetch_confirmed_splits_strict`, the D5 confirmed
     source). Announced splits carry their future execution date, so this can answer at build time
     (20:15 ET on `asof`). It is the only source whose answer can produce the field.
  2. plus any seed symbol whose split list in the serve path's FMP cache dates a split on `session`
     (cache only: the build never calls the vendor). It can add a name, never remove one, and its
     silence proves nothing (the cache can be cold or a week old), which is why it cannot be the
     source of the field on its own.
* **What it cannot know.** A split announced after the build (after 20:15 ET on `asof`) and executed
  the next morning, or one Massive has not recorded by then. Exchanges require notice well ahead of
  a split's execution date, so this is the residual case, not the common one; the server's own
  answer still reaches the chart and repaints it.
* Only the session after `asof` is covered. A device whose seed is older than that (no build for a
  session) has no list for today and keeps its guard closed.

## 3. Pack layout

All integers little-endian.

```
blob 0 | blob 1 | ... | blob k-1 | trailer (ASCII JSON) | u64 trailer length | "UFFSEED1"
```

The last 8 bytes are the magic `55 46 46 53 45 45 44 31` ("UFFSEED1"); the 8 bytes before them are
the trailer's length T; the trailer is the T bytes before those. Blobs are in symbol order (sorted
by code point) and do not overlap; a pack is a pure function of its inputs.

### Trailer

```json
{"asof":"2026-11-18","basis":"served","build":"20261119T0131Z","comp":"gzip","depth":300,
 "fields":["off","len","bars","first","last","asof","crc","body","pscale","vscale"],
 "grid":"rth","kind":"ffseed","tf":"5","tunit":300,"v":1,
 "symbols":{"AAPL":[0,1612,300,1794326400,1795110900,20261118,3711563254,2611,10000,1], ...}}
```

| key       | meaning                                                                        |
|-----------|--------------------------------------------------------------------------------|
| `v`       | 1. A reader refuses any other value.                                           |
| `kind`    | `"ffseed"`                                                                     |
| `tf`      | `1` `5` `15` `30` `60` `D`                                                     |
| `tunit`   | seconds; the table in section 1; must agree with `tf`                          |
| `basis`   | `"served"` (split-adjusted, sanitized: what `/api/bars` sends)                 |
| `grid`    | `"rth"` (regular-session view)                                                 |
| `comp`    | `"gzip"`: each blob is ONE gzip member (RFC 1952) holding the body; `"raw"`: the blob IS the body |
| `depth`   | N, the most bars any symbol has                                                |
| `asof`    | the as-of session, `YYYY-MM-DD`                                                |
| `build`   | the build id (equals the URL's)                                                |
| `fields`  | the names of a symbol entry's 10 numbers, in order (fixed in version 1)        |
| `symbols` | ticker (as `/api/bars` names it, e.g. `BRK-B`) -> its entry                    |
| `whole`   | OPTIONAL (2026-11-28, section 11): `true` = every symbol's window is its WHOLE served series as of `asof`, except those in `partial`. Absent: nothing is known whole |
| `partial` | with `whole` only: the symbols whose window may not be their whole series (a list, usually empty) |

`whole` and `partial` are new keys, not a version change (section 8): an older reader ignores them and
treats every copy as it always did. A reader that knows them refuses a file whose `whole` is not `true`
or whose `partial` is not a list of strings (`ffseed_format.read_trailer`, `codec.wholeOf`).

**`rth_whole` (2026-12-07, intraday packs only, OPTIONAL).** A list of the pack's symbols whose window is EVERY
regular-session bar the server can serve of them at this timeframe: a thin or young ticker, packed with fewer rows
than `depth` from every row the store holds, and proved to have nothing older (`ffseed_intraday.whole_series`: the
depth request for it began at or before the serve path's own reach, `bars_fetch` max_lookback, or the symbol's first
daily bar lies 7 or more days inside that request). A device paints such a copy at once in a regular-hours view
however few rows it holds (`barStore/prefetch._viewRows`); without the name a copy short of 600 rows waits for the
server. It is not `whole`: the copy holds the regular session only, so no join is skipped on it. Written only when a
symbol is named. An older reader ignores it (section 8); a reader that knows it refuses a file whose list is empty,
is not a list of strings, names a symbol the file does not hold, or sits on a D / W / M pack
(`ffseed_format.read_trailer`, `codec.rthWholeOf`). The delta carries the new pack's list the same way as `whole`
(section 10). `FFSEED_RTH_WHOLE=0` on the worker stops the builder naming any symbol.

Symbol entry, 10 non-negative integers:

| # | field    | meaning                                                                      |
|---|----------|------------------------------------------------------------------------------|
| 0 | `off`    | first byte of the symbol's blob in the file                                  |
| 1 | `len`    | blob length in bytes                                                         |
| 2 | `bars`   | bar count n (>= 1)                                                           |
| 3 | `first`  | start of the first bar, epoch seconds UTC (D: UTC midnight of its date)      |
| 4 | `last`   | start of the last bar, same units                                            |
| 5 | `asof`   | the as-of session this symbol's series was read as of, YYYYMMDD              |
| 6 | `crc`    | CRC-32 of the decoded columns (section 4)                                    |
| 7 | `body`   | length of the DEcompressed body                                              |
| 8 | `pscale` | power of ten 1 ... 1e9; price = integer / pscale                             |
| 9 | `vscale` | power of ten 1 ... 1e9; volume = integer / vscale                            |

## 4. Body (identical to the lake piece body, FORMAT.md section 3)

8 columns, each exactly n unsigned LEB128 varints (7 bits per byte, least-significant group first,
high bit set on every byte but the last), one column after another, no padding:

| # | column | value for bar i                                               |
|---|--------|---------------------------------------------------------------|
| 1 | `T`    | `t[0] / tunit`, then `(t[i] - t[i-1]) / tunit` (>= 1)          |
| 2 | `O`    | `zz(o[i] - c[i-1])`, `c[-1] = 0`                               |
| 3 | `H`    | `zz(h[i] - max(o[i], c[i]))`                                   |
| 4 | `L`    | `zz(min(o[i], c[i]) - l[i])`                                   |
| 5 | `C`    | `zz(c[i] - o[i])`                                              |
| 6 | `V`    | `floor(v[i] / vscale)`                                         |
| 7 | `VF`   | `v[i] mod vscale`                                              |
| 8 | `N`    | 0 (`/api/bars` carries no transaction count; kept so the lake decoder reads the body as is) |

`t` is epoch seconds, `o h l c` integers at `pscale`, `v` an integer at `vscale`;
`zz(x) = 2x` for x >= 0, `-2x - 1` for x < 0. `crc` = CRC-32 (IEEE, zlib) of the seven decoded
columns `t o h l c v n` in that order, each value written as 8 bytes little-endian.

Exactness: the encoder picks, per symbol, the smallest power of ten (<= 1e9) at which EVERY price
satisfies `integer / pscale == price` in IEEE doubles (and likewise volume), and refuses a series no
such scale can hold. Division of an exact integer by a power of ten is correctly rounded in both
Python and JavaScript, so `o / pscale` IS the double the JSON answer parses to. Every decoded value
is below 2^53, so plain Numbers hold them.

**A price past the store's grain (2026-12-29, `FFSEED_ROUND_TO_GRAIN`, on unless `0`).** The store keeps 4 decimals; a few
old rows a split repair wrote hold 6, and until then one of them kept the whole ticker out of that timeframe's packs (GE, DHR,
IP and KMB had no daily copy). The builder now packs such a price at the grain (`ffseed_format.at_grain`, the store's own
rounding), so the pack holds what the store will hold once it is re-grained; nothing in the format changes. Only where no
candle can move: from a dollar up, where the page keeps the drawn price when the server's is the same at the grain, or in a
bar older than the 600 rows of the server's first D / W / M answer; never a price the rounding moves by over half a percent, never
a volume that is not whole. Any other such row leaves the ticker out as before (`skipped.off_grain`). One line a build names them:
`[ffseed] build=...: N series hold prices past the store's grain and are packed at the grain (...)`.

## 5. Decoding, step by step (the browser)

1. **Trailer** (once per file, keep it in the Worker): `n = file.length`; check bytes
   `[n-8, n)` == "UFFSEED1"; `T` = u64 LE at `n-16`; parse bytes `[n-16-T, n-16)` as JSON; check
   `v == 1`, `kind == "ffseed"`, `fields` equals the list above, `tunit` matches `tf`. Turn
   `symbols` into a Map.
2. **Find the symbol**: `[off, len, bars, first, last, asof, crc, body, pscale, vscale] =
   symbols[SYM]`; a missing symbol is a miss (fall through to the network).
3. **Read the blob**: bytes `[off, off + len)` (an OPFS sync access handle can `read` just those).
4. **Inflate** when `comp == "gzip"`: `new Response(new Blob([blob]).stream().pipeThrough(new
   DecompressionStream('gzip'))).arrayBuffer()` (or any sync inflate); the result must be exactly
   `body` bytes. `comp == "raw"`: the blob is the body.
5. **Decode the columns**: `decodeBody({bars, first, last, tunit, vscale, body, crc}, bodyBytes)`
   from `app/src/data/historyLake/piece.js` does exactly FORMAT.md section 4 steps 6-8: read 8 x n
   varints (multiply, never shift: shifts are 32-bit in JS), rebuild
   `t += T*tunit; o = cPrev + unzz(O); c = o + unzz(C); h = max(o,c) + unzz(H); l = min(o,c) - unzz(L);
   v = V*vscale + VF`, check `t` strictly increases, `t[0] == first`, `t[n-1] == last`, and the
   column CRC. Any failed check: the entry is corrupt, do not paint it.
6. **Served bars**: `t` as is for intraday (epoch seconds); for `D`
   `new Date(t * 1000).toISOString().slice(0, 10)`. `o/h/l/c = integer / pscale`;
   `v = vscale === 1 ? integer : integer / vscale`. These are the `{t,o,h,l,c,v}` rows
   `/api/bars` sends, already in the regular-session view.

**Cost, measured** (Node 24 on the dev PC, real 1m/60m/D packs, per symbol, after the trailer is
parsed once in ~0.05 ms): inflate with `DecompressionStream('gzip')` 0.25-0.37 ms, with a sync
gunzip 0.04-0.10 ms; `decodeBody` including its column CRC 0.18-0.58 ms (60m, 1000 bars, is the
top of the range). So ~0.5-1 ms a symbol on the async path, ~0.25-0.7 ms with a sync inflate; a
`raw` pack (section 7: about 1.6x the bytes) skips the inflate entirely.

`tests/test_ffseed_format.py` (Python reference reader `ffseed_format.read_served`) and
`edge/bars-edge-router/seed.test.mjs` (the steps above in JavaScript, against packs built by the
Python encoder) pin this procedure.

## 6. Worked example

A 5m pack holding one symbol, `XYZ`, three bars of 2026-11-19 (as-of 2026-11-19), built with
`comp = "raw"` so the body is visible (reproduce: `PackBuilder("5", asof="2026-11-19",
build="20261120T0131Z", depth=300, comp="raw")`, `add_served("XYZ", bars)`, `finish()`):

| t (ET)  | t (epoch)  | o      | h      | l      | c      | v     |
|---------|------------|--------|--------|--------|--------|-------|
| 09:30   | 1795098600 | 101.25 | 101.50 | 101.10 | 101.40 | 12000 |
| 09:35   | 1795098900 | 101.40 | 101.45 | 101.00 | 101.05 | 8500  |
| 09:40   | 1795099200 | 101.05 | 101.30 | 101.05 | 101.30 | 9100  |

Every price is exact at 2 decimals, so `pscale = 100` (o = 10125, 10140, 10105 ...); every volume
is whole, so `vscale = 1`. The file is 353 bytes:

```
bytes 0-31    the body (32 bytes):
  T   ae 9b ed 02 | 01 | 01      5983662 (= 1795098600/300), +1, +1
  O   9a 9e 01 | 00 | 00         zz(10125-0)=20250, zz(10140-10140)=0, zz(10105-10105)=0
  H   14 | 0a | 00               zz(10150-10140)=20, zz(10145-10140)=10, zz(10130-10130)=0
  L   1e | 0a | 00               zz(10125-10110)=30, zz(10105-10100)=10, zz(10105-10105)=0
  C   1e | 45 | 32               zz(15)=30, zz(-35)=69, zz(25)=50
  V   e0 5d | b4 42 | 8c 47      12000, 8500, 9100
  VF  00 | 00 | 00
  N   00 | 00 | 00
bytes 32-336  the trailer (305 bytes of ASCII JSON):
  {"asof":"2026-11-19","basis":"served","build":"20261120T0131Z","comp":"raw","depth":300,
   "fields":["off","len","bars","first","last","asof","crc","body","pscale","vscale"],
   "grid":"rth","kind":"ffseed",
   "symbols":{"XYZ":[0,32,3,1795098600,1795099200,20261119,3736269093,32,100,1]},
   "tf":"5","tunit":300,"v":1}                          (one line in the file)
bytes 337-344 31 01 00 00 00 00 00 00                   trailer length 305 (u64 LE)
bytes 345-352 55 46 46 53 45 45 44 31                   "UFFSEED1"
```

Reading `XYZ`: entry `[0, 32, 3, ...]` -> bytes 0-31 -> (raw, no inflate) -> T gives
`t = 5983662*300, +300, +300`; O/C give `o0 = 0 + 10125`, `c0 = 10125 + 15 = 10140`,
`o1 = 10140 + 0`, `c1 = 10140 - 35 = 10105`, ...; H/L give `h0 = max(10125, 10140) + 10 = 10150`,
`l0 = min(10125, 10140) - 15 = 10110`; dividing by `pscale` gives back 101.25, 101.5, 101.1, 101.4.
The column CRC over the decoded t/o/h/l/c/v/n is 3736269093.

With `comp = "gzip"` (the default) the same symbol's blob is 48 bytes, one gzip member starting
`1f 8b 08 00 00 00 00 00 02 ff`, and its entry is `[0, 48, 3, 1795098600, 1795099200, 20261119,
3736269093, 32, 100, 1]` (`len` 48, `body` still 32). On real windows (hundreds of bars) gzip
roughly halves a body; see section 7.

## 7. Measured sizes, cap universe

Measured 2026-11-20 with `tools/ffseed_measure.py` (as-of 2026-11-18, `api/data/cap_universe.json`,
3,639 symbols; the builder's own selection and encoder). Intraday bars came from the history lake on
this PC brought to the store's grain (4-decimal prices, whole shares), D from a copy of `bars.db`
through the real serve formatter; the production worker's store will differ slightly (and
split-adjusts intraday), not by enough to move these sizes.

| tf | N | symbols | bars | pack (gzip blobs) | bytes/bar | raw blobs (approx.) | whole file gzipped again |
|----|---|---------|------|-------------------|-----------|---------------------|--------------------------|
| `1`  | 600  | 3,545 | 2,100,421 | **11.2 MB** | 5.2  | 22.3 MB | 11.0 MB |
| `5`  | 300  | 3,545 | 1,059,160 | **7.4 MB**  | 6.7  | 12.4 MB | 7.2 MB  |
| `15` | 300  | 3,545 | 1,062,400 | **8.7 MB**  | 7.9  | 13.4 MB | 8.4 MB  |
| `30` | 300  | 3,545 | 1,062,037 | **9.3 MB**  | 8.5  | 13.9 MB | 9.0 MB  |
| `60` | 1000 | 3,545 | 3,520,114 | **30.2 MB** | 8.5  | 47.0 MB | 30.0 MB |
| `D`  | 350  | 3,545 | 1,224,231 | **12.8 MB** | 10.2 | 18.8 MB | 12.6 MB |
| all  |      |       | 10.0 M    | **79.5 MB** |      | 127.8 MB |        |

(MB = 10^6 bytes. bytes/bar excludes the trailer, ~0.28-0.29 MB per pack.)

**Re-measured 2026-11-28 at the new depths** (zero-network PRs 1.6 and 3.1; as-of 2026-11-25, the same builder
and encoder, intraday from the history lake's 2026 packs, D from a `bars.db` copy; build seconds on the dev PC
under shared load, one timeframe at a time as the worker runs them):

| tf | N | symbols | bars | pack | bytes/bar | short | build |
|----|---|---------|------|------|-----------|-------|-------|
| `1`  | 1000 | 3,528 | 3,452,540 | **18.1 MB** | 5.15 | 135 | 167 s |
| `5`  | 1000 | 3,528 | 3,474,076 | **22.6 MB** | 6.41 | 98  | 89 s  |
| `15` | 1000 | 3,528 | 3,511,578 | **26.0 MB** | 7.33 | 40  | 104 s |
| `30` | 1000 | 3,528 | 3,507,231 | **28.0 MB** | 7.89 | 44  | 117 s |
| `60` | 1000 | 3,528 | 3,501,709 | **30.1 MB** | 8.53 | 56  | 120 s |
| `D`  | FULL | 3,527 | 16,664,317 | **128.8 MB** | 7.71 | whole: all (partial 0) | 115 s |

`1` `5` `15` `30` at 1000 are 94.7 MB together, +58.1 MB over 600 / 300 / 300 / 300 (36.6 MB). `short`: the
store holds fewer than N regular-session bars (recent listings), packed as they are.

The full-depth D pack (section 11) is 128.8 MB for every cap-universe symbol's whole served series (mean
~4,725 sessions; 2003 or the listing onward), every symbol whole. All six packs: 253.6 MB, the device's OPFS
footprint on a desktop that holds them all. **The nightly D delta** (2026-11-24 -> 2026-11-25): **232 KB**
(3,516 one-row merges, 11 whole `replace` records for splits, 19 removals), built in 23 s: a device that holds
the pack downloads ~0.23 MB a night, not the pack.

* 94 of the 3,639 symbols were left out of every timeframe: no bars, or a series that ends before
  the as-of session (names no longer trading). 0 refused as inexact.
* `60` at N = 1000 is 38% of the total; N = 500 would save ~15 MB.
* Gzipping the whole file again saves ~2%: the edge serves the packs as stored.
* `raw` blobs are ~1.6x the bytes and skip the per-symbol inflate (section 5).
* The ~13k barspack universe (`FFSEED_UNIVERSE=barspack`) would be roughly 3x these, mostly
  smaller names (fewer bars, smaller varints).

## 8. Versioning

* The magic's trailing `1` and the trailer's `v` are the version. A change to the body, the entry
  layout or the framing is version 2 with a new magic (`UFFSEED2`); a reader refuses what it does not
  know and falls back to the network. Adding a trailer key is not a version change (readers ignore
  unknown keys); changing `fields` is.
* **Trailer version 2 (2026-12-19): `t_base`, a series from before 1970.** The body holds no negative
  time, so BA, CAT, DIS, IBM, JNJ, PG ... were packed from 1970 on as `partial` (no device W / M at all) and
  AEP, BP, CVX, KO, XOM ... had no device W / M (`before-1970`). A D / W / M symbol whose series starts
  before 1970 now holds every time of its record (body, entry `first` / `last`, column CRC) as
  `t - T_BASE`, where `T_BASE` = -5364662400 (1800-01-01 UTC; the only value allowed), and the trailer names
  it: `t_base: {SYM: -5364662400}`. A reader decodes and proves the record exactly as in version 1, then
  adds the base to every `t`. A pack with the key says `v: 2`, one without it `v: 1` (byte for byte as
  before); a reader refuses a trailer whose `v` and key disagree, a value other than `T_BASE`, a name the
  file does not hold, or the key on an intraday pack. The magic and the framing are unchanged: a
  version-1-only reader refuses `v: 2` WHOLE and reads that timeframe from the network, so it never takes
  a stored time for a true one. A row older than 1800 is still not held (ffseed `clip_before_floor`: the
  symbol is packed from 1800 on, `partial`). The edge piece route never serves a symbol named in `t_base`
  (a piece carries no base). The delta of a version-2 pack is `UFFSDLT3` (section 10).
* **Dual-publish (2026-12-19; `api/services/ffseed.py` `V2_DIR`, `FFSEED_V1`).** A tab opened before the
  deploy runs the version 1 reader until it reloads (members keep chart tabs open all day; the desktop app
  loads the live site), and it would refuse every version 2 D / W / M pack whole. So, while `FFSEED_V1` is on
  (the default), the builder writes both:
  * **version 1, byte for byte as before**, at the same keys (`ffseed/<build>/D.ffs`, `ext/D.ffs`, `W.ffs`,
    `M.ffs`, deltas `<tf>.delta.ffs`, `UFFSDLT2`), named where they always were (`tfs`, `ext`). Each `t_base`
    symbol is rebuilt as version 1 built it (clipped at 1970, `partial`) and spliced into the version 2 pack
    (`ffseed_parallel.PackPool.v1_of`, `ffseed_format.splice`); the W / M exceptions are built from the
    version 1 D packs with the 1970 floor (`ffseed_wm_exceptions.after_publish`).
  * **version 2** at `ffseed/<build>/v2/<tf>.ffs` (`v2/ext/D.ffs`, deltas `v2/<tf>.delta.ffs`, `UFFSDLT3`),
    served at `/api/seed/v1/<build>/v2/...` (pieces `/api/seed/v1/<build>/v2/D/sym/<s-SYM>`), named in the
    same `latest.json` under a new key, `v2: {"tfs": {tf: entry}, "ext": {"D": entry}}`, only for a pack whose
    versions differ. Its delta is from the base build's `v2` entry, or that build's own entry where it has
    none (the first dual build: devices hold version 1 then; a keep / merge across a base change is refused,
    so a device holding the other version takes the full pack, never a wrong one). A new reader lays the `v2`
    entries over `tfs` / `ext` (`engine.v2Overlay`) and, on a 404 at a version 2 file, ingests that
    timeframe's version 1 entry of the same manifest, never the network.
  Cost of the second copy: the D packs (main ~128.8 MB, ext) are uploaded twice a night and the version 2
  delta beside the version 1 one; the W / M exceptions (a few MB) twice. Storage is twice the D / W / M bytes
  of the `FFSEED_KEEP` builds kept (old builds are pruned with everything under `<build>/`, `v2/` included).
* **Retiring version 1.** After a week of version 2 reads with no version 1 read (the edge's request log of
  `/api/seed/v1/<build>/D.ffs` against `/api/seed/v1/<build>/v2/D.ffs`), set `FFSEED_V1=0`: the old keys
  then hold version 2, the manifest names no `v2` field, and a version 2 reader reads `tfs` as it does
  any manifest without one. A tab still on the version 1 reader then refuses those packs whole and reads
  from the network, as it would have at the deploy.
* The manifest's `v` versions the manifest; `build` changes every build and is the only cache key a
  client needs. `splits` was added to manifest v1 on 2026-11-20 (a new key: older readers ignore it,
  and a reader that needs it treats its absence as "unknown").

## 9. Freshness: the nightly build and a daily delta (design)

**Where it runs.** On the `worker` service (`start_ffseed_builder()` in `api/worker_main.py`, dark
until `FFSEED_ENABLED=1`), next to the D/W/M barspack: the worker holds the fullest `bars.db` and
makes zero provider calls to build. Once per closed session, after 20:15 ET (the extended session
has ended and the regular-session bars' repair window has had hours to land), it builds every
timeframe, uploading each pack as soon as it is built (one pack in memory at a time) and the
manifest last. Worker deploys are manual (`docs/runbooks/worker-deploys.md`).

**1m for the whole universe** (`api/services/ffseed_onemin.py`). The worker's prewarm keeps 1m current only
for its ACTIVE intraday set (watchlists, breadth drill lists, UCT20, candidates, theme holdings;
`PREWARM_1M_CAP`), so the first builds seeded 1m for 1,270 symbols against ~3,545 elsewhere. Each nightly
build (`ffseed.nightly`) therefore runs, in order:

1. **the 1m pass** (it also runs on its own as soon as the session has closed: from 16:20 ET,
   `FFSEED_1M_AFTER_MIN`, and on the first builder tick after a worker boot past that point, recorded in
   `<DATA_DIR>/.last_ffseed_1m_pass` once it completed; the run inside the build then costs nothing for
   the symbols it already brought current, and the build never starts before it): every cap_universe
   symbol whose stored 1m does not reach the as-of session's last
   regular minute gets that session's 1m (plus the session before when the store lacks it too) from the
   provider's split-adjusted range read, written the way the serve path's range repairs write
   (`provider_check` + `put_bars`). Symbols the prewarm keeps current cost no call. 2 threads
   (`FFSEED_1M_WORKERS`), at most 45 min (`FFSEED_1M_DEADLINE_S`, past it the build goes ahead with what
   it has); `FFSEED_1M_BACKFILL=0` turns it off;
2. **the intraday completion pass** (`api/services/ffseed_intraday.py`, 2026-11-21). The worker's prewarm
   fetches a symbol's 15m / 30m / 60m once per session (its job skips an intraday series whose newest
   bar already bears the session's date) and the universe crawler does the same for the long tail's 5m,
   so those series stop mid-session with a bucket caught while forming as their last row (build
   20261121T0137Z: 6 of 3,541 symbols' 30m reached the last bucket). It runs only in the session's
   **quiet gap** (`cannot_run`): after the as-of session's extended hours have ended and before the
   next trading day's 04:00 ET, and a pass still running when the gap closes stops there. Outside the
   gap it is skipped, the build publishes D and 1m, and the gated timeframes wait for the retry below.
   For every universe symbol: the session's **5m and 15m** from the provider at that timespan
   (`bars_fetch._fetch_intraday_range`, from the stored tail's day when the store stops before the
   session; written with `provider_check` + `put_bars`), then **30m and 60m** re-derived from the
   stored 15m with the serve path's one derivation (`bars_fetch._derive_from_stored_base`) over
   exactly the days the 15m request covered (it starts at the oldest of the 15m / 30m / 60m tails). Never
   rolled up from 1m: the provider's volumes are fractional and the store keeps each bar's integer
   part, so summed minutes fall 1 to 5 shares short of the provider's own 5m / 15m bar (measured).
   Two requests a symbol (~7,300 a night), 2 threads (`FFSEED_INTRADAY_WORKERS`), at most 90 min
   (`FFSEED_INTRADAY_DEADLINE_S`); `FFSEED_INTRADAY_BACKFILL=0` turns it off (the build then refuses
   those timeframes). **A thin day (2026-12-07):** a symbol whose answer holds no bar of the session
   is also proven complete when its stored daily shows under `FFSEED_THIN_DAY_SHARES` shares that
   day (default 1,000; 0 = off) and no intraday record of the day carries a share of volume: a day
   of odd-lot prints, which the provider's intraday need not hold and `/api/bars` answers the same
   way. Counted `thin`; the builder packs it like a quiet symbol (measured before the rule: 1,357
   symbols' 5m in no pack). What it proved is the ledger `<DATA_DIR>/ffseed_intraday_complete.json`: per
   timeframe and symbol `[the store's revision of the series right after the pass's write, the first
   day written, the check instant of the rows written]` (the instant since 2026-11-22), so any later
   write voids the entry. A 30m / 60m re-derived from a 15m an earlier pass proved is written with that
   15m's recorded check instant (an older entry without one: the session's settle instant), or with the
   15m's own seal when a later provider check sealed it (`sealed_checked_at`: a seal is not a write, so
   the 15m proof stands, and the serve path seals the derived series at that same instant), whichever is
   newer; never the wall clock, so a newer check's seal still wins over it. An answer proves the session only
   when it is **whole**: it holds bars of the as-of day (an empty answer never proves anything) and no
   other record of that day shows a trade in a later bucket: the stored 1m (the 1m pass's own read),
   the stored 5m, 15m, 30m and 60m (read before the pass writes; a 30m / 60m bar's start is mapped onto
   the answer's grid), and the other timeframe's answer of the same pass. Otherwise nothing is written
   and it is counted (`short_answer`, logged with the record that contradicts it; `empty`);
3. the build and publish, then the marker. 5m / 15m / 30m / 60m pack only proven symbols and are
   refused one at a time under their floors (section 2, `complete` and `refused`); D and 1m as before.
   **A refused gated timeframe is not final for the night** (`<DATA_DIR>/.ffseed_gated_retry`): on
   later ticks, while that session is still the newest closed one and its quiet gap is open, the pass
   runs again, at most `FFSEED_GATED_RETRIES` (2) times, and the session is rebuilt and published
   again only when the pass proved something new FOR A REFUSED TIMEFRAME (its own series, or the 15m a
   refused 30m / 60m derives from; a re-proof of a timeframe that was published does not republish) and
   the pass ended before the quiet gap closed (a pass that ran past 04:00 ET is not followed by a
   build: the next session's fetches are writing the store). A retry is counted before its work, in the
   file and in the worker process: when the file cannot be written the process count still bounds it,
   and a count in the file that is not a whole number counts as spent, never as zero. A republish diffs
   against the build devices held before that session (section 10, "Which base"). This also covers a
   forced rebuild that refused (the force itself stays one-shot, and its refusals get fresh retries)
   and a `FFSEED_BUILD_AFTER_MIN` set before the extended close;
4. **the 1m retention**: a symbol keeps its newest 5 sessions of 1m (`FFSEED_1M_KEEP_SESSIONS`, 0 = off;
   `bars_sqlite.prune_before`, a prefix trim that bumps the series' history revision) ONLY when the pass
   itself filled it (the long-tail ledger `<DATA_DIR>/ffseed_1m_longtail.json`: per symbol the first
   session the pass ever fetched and the newest day it was in the active set), it is not in today's
   active set and has not been for `FFSEED_1M_INACTIVE_DAYS` (default 10) days, and it holds no 1m older
   than the pass's first fetch for it (so rows the pass could not have written, e.g. a once-active
   symbol's deep history, are never touched). Nothing is trimmed while the active set is unknown (no
   prewarm pass in this process yet). A trim does not travel through the R2 deltas (a serving pod merges
   them by INSERT only); web and bars-api keep the rows until they install a whole snapshot. None of
   1, 2 and 4 can stop a publish.

**Forcing a rebuild of a session already built** (e.g. to rebuild 2026-11-20 with full 1m over the weekend):
set `FFSEED_FORCE_ASOF=2026-11-20` on the worker (a variable change needs the worker to restart to be read:
deploy it as usual). On its next tick (at most 30 min after boot plus `FFSEED_BOOT_DELAY`) the builder runs
the whole nightly sequence for that session once and records it in `<DATA_DIR>/.last_ffseed_forced`, so
the variable may stay set; unset it at your convenience. It is refused (logged, nothing built) unless the
session IS the newest closed session: publishing an older build after a newer one would roll every device
back. It runs only in that session's **quiet gap** (2026-11-22; from the extended close + 60 s to the next
trading day's 04:00 ET): before the gap it waits and runs on the first tick after it opens; after the gap
(e.g. Friday's force set on Monday morning, when Friday is still the newest closed session until 20:15) it
is refused, because the pass could not run and the force would publish every gated timeframe refused.
Both are logged once and neither is spent (`.last_ffseed_forced` is not written). A force that still
refuses a timeframe gives it fresh gated retries, and its log line says how many (or that there are none,
and why). `status()` reports `forced_session`.

**Daily delta**: built, section 10.

## 10. The daily delta (`UFFSDLT2`)

A device that holds build N of a timeframe downloads only what changed to reach build N+1; anyone else
(no copy, another base, a failed check) downloads the full pack, which is always published. Builder:
`api/services/ffseed_delta.py`; reference applier: `ffseed_delta.apply_delta_iter`.

### Files and manifest

```
R2 ffseed/<build>/<tf>.delta.ffs          edge /api/seed/v1/<build>/<tf>.delta.ffs   private, immutable
```

The manifest's timeframe entry gains, ONLY when the delta was proven (below):

```json
"delta": {"base": "20261120T1430Z", "base_asof": "2026-11-19", "bytes": 2034411,
          "key": "ffseed/20261121T0131Z/5.delta.ffs", "ops": {"keep": 3, "merge": 3480, "remove": 4, "replace": 61},
          "sha256": "...", "symbols": 3548, "url": "/api/seed/v1/20261121T0131Z/5.delta.ffs"}
```

A client holding exactly build `base` of that timeframe (and nothing else) may apply it; it checks
`bytes` and `sha256` as for a pack. No `delta` key: take the full pack.

### Which base (2026-11-22)

A session's FIRST build diffs each timeframe against the manifest published when it starts: the build
devices hold (the previous session's), and it records that manifest on the worker
(`<DATA_DIR>/.ffseed_delta_base.json`, keyed on its as-of day). A REBUILD of a session already published
(a gated retry, a force: same `asof` as the published manifest) diffs each timeframe against that recorded
manifest, not against the session's own earlier build, because devices hold the previous session's build
overnight and a delta for another base is refused on the device (`other-base`, `engine.js`
`_deltaRefusal`): every device would download every full pack (79.5 MB, section 7, against 16.2 MB for the
first real nightly delta). A timeframe the recorded build does not hold (it refused it) diffs against the
published one instead, and so does one whose recorded pack is gone from R2 or gives no proven delta (never
no delta for that reason alone). While such rebuilds run, the prune keeps the recorded build on R2 as well
as the newest `FFSEED_KEEP`, so a second rebuild still finds it; the next session's first build prunes as
usual. No record (another as-of day, an unreadable or malformed file, e.g. a `tfs` that is not an object):
the rebuild diffs against the published build, as before, and logs it. A published manifest that is
malformed the same way is no base at all (no delta), never an error that stops the build.

**The manifest format does not change.** `delta.base` and `base_asof` simply name that older build, which
is exactly what a device holding it checks. The cost lands on the few devices that took the session's
first build between its publish and the rebuild: they hold neither base and download the full pack.

**Known behaviour, kept on purpose (review of #2450).** (1) A device that took a session's first build
downloads every full pack it holds on a same-session republish (a gated retry or a force), since every delta
names the previous session's build. (2) A force outside its session's quiet gap no longer republishes D and
1m during the day: it waits for the gap or is refused (section 9), and the next session's own build
supersedes it. (3) The after-the-gap check bounds a retry's pass, not its build: a pass that ends just
before the gap closes still builds, and that build may run past 04:00 ET (a symbol voided by the next
session's writes is left out as incomplete, never published stale); a forced or late nightly is not
checked after its pass at all. (4) A same-session rebuild whose split read failed carries the published
list as of that list's own read (section 2).

### The evening D: an entry's own `build`, and a `chain` (2026-12-23, `api/services/ffseed_dfirst.py`)

With `FFSEED_D_FIRST=1` the worker publishes the session's D pack BEFORE its night of intraday passes, once bars-api's
own daily of the session is final (its mark `bars-final/daily.json`, written by `bars_live_store` after its grouped-daily
pass at or after 20:10 ET; the daily row moves with every snapshot poll until 20:00 ET, so nothing earlier is published).
The manifest devices hold is republished with ONLY its D entries replaced (main and `v2`), each naming its OWN build:

    {"build": "<A>", "asof": "<A's session>", "tfs": {"D": {..., "build": "<B>", "delta": {"base": "<A>", ...},
     "splits": {"session": "<the next session>", ...}, "chain": [<A's D entry, "build": "<A>", its delta from A-1>]},
     "5": {... A's entry ...}, ...}, "dfirst": {"asof": "<the session>", "build": "<B>", "at": ..., "symbols": ...}}

A device reads an entry's own `build` first (`engine.js` `_entryAt`, `due`), so it takes B's D by its delta and nothing
else. The manifest's build, as-of, split list, absent list and every other entry stay A's. An entry naming its own build
may carry its own `splits` (the next session's list, read as the night's build reads it): the device keeps that list with
the pack, so B's D holds after midnight ET like the night's; without one, the manifest's (A's) list decides and B's D
refuses after midnight. A device two builds behind takes B's `chain` step (A's entry, by its delta from A-1) and then B.
B holds only the tickers whose session row equals bars-api's rows file (`bars-final/daily-rows.json.gz`, its sha256 in
the mark) and that the worker's own final pass made the vendor's; the others are not in B (they ask the server). The ext
D and W / M are not republished. `heldAsof` (the successor look) counts D only when no other main pack is held.

The night's build then diffs D against B (the build devices that read the evening manifest hold) and adds a `chain`:
`"chain": [<B's D entry, its delta from A>]`. A device still on A, whose delta is refused as `other-base`, takes the step
by ITS delta first, then the entry by its own (`engine.js` `_chainStep`; one hop; a step is taken by its delta or not at
all, never its full pack). No URL changes meaning: B and the night's build have their own build ids and keys.
A same-session rebuild of the night (the pre-open pass, a gated retry) diffs D against B as well and chains onto the
recorded (evening) manifest, and no publish prunes a build a base's D entry names (`ffseed_dfirst.held_builds`).

### Layout

The pack framing of section 3 with its own magic, so neither reader can take one for the other, and the
trailer GZIP-compressed (one gzip member, mtime 0; the u64 is the compressed length):

```
blob 0 | ... | blob k-1 | gzip(trailer, ASCII JSON) | u64 trailer length | "UFFSDLT2"
```

Version 1 (`"UFFSDLT1"`, the same JSON trailer uncompressed, `v` 1) is still read by the server's reader and
the device's, never written. Why version 2: the trailer is ~0.3 MB per timeframe whatever the night changed
(one 12-number entry per symbol), 1.75 MB of the first real nightly delta's 16.2 MB (2026-11-21; D: 0.14 MB
of bars in a 0.43 MB delta); gzip takes it to 20-28% (0.42 MB for all six).

**Version 3 (`"UFFSDLT3"`, 2026-12-19)** is version 2 plus the new pack's `t_base` (section 8), written exactly
when the new pack has one, so a reader that knows only versions 1-2 refuses it (and then the version-2 full
pack) instead of rebuilding a pack without the base. Entries are of STORED times, as the pack's records are; a
symbol whose base differs between the base and the new build (its first night packed whole from before 1970)
is always `replace`, and an applier refuses a `keep` / `merge` across a base change. The device writes `v: 2`
and the `t_base` into the pack it rebuilds, and its read-back holds them equal to the delta's.

Trailer: `v` 2 (1 under `"UFFSDLT1"`), `kind` `"ffseed-delta"`, `tf`, `tunit`, `basis`, `grid`, `comp`, `depth`, `asof` and
`build` (the NEW build), `base` and `base_asof` (the build it applies to), `fields`, `symbols`, and, when the new
pack has them, its `whole` and `partial` (section 11): the device writes them into the pack it rebuilds, and the
builder's proof (`verify_delta`) refuses a delta that does not carry exactly the new pack's.
`fields` = `["op","off","len","rows","bars","first","last","asof","crc","body","pscale","vscale"]`:

| field           | meaning                                                                          |
|-----------------|----------------------------------------------------------------------------------|
| `op`            | 0 keep, 1 merge, 2 replace, 3 remove                                             |
| `off`, `len`    | the blob in the file (0, 0 for keep and remove)                                  |
| `rows`          | bars in the blob                                                                 |
| `bars` `first` `last` `crc` | the NEW window, exactly as its full-pack entry states them (section 3) |
| `asof`          | the new as-of session, YYYYMMDD                                                  |
| `body`          | the blob's decompressed length                                                   |
| `pscale` `vscale` | the NEW window's scales; a blob is encoded at them                             |

Every symbol of the base and of the new build has exactly one entry. A blob is a body (section 4) at the
entry's scales, raw or gzip per `comp`; a merge blob's own rows carry no CRC: the applied window's does.

### Applying one symbol (the device)

* **remove** (3): drop the symbol.
* **replace** (2): the blob is the whole new window: decode it exactly as a pack entry (section 5).
* **keep** (0) and **merge** (1):
  1. take the base window's rows with `first <= t <= last` (base entry, decoded as in section 5);
  2. rescale them to the entry's `pscale`/`vscale`: multiply by `new / old` when the new scale is larger,
     divide when smaller (exact by construction: every kept row is part of the new window);
  3. merge only: decode the blob's `rows` rows (section 5 step 5, without its CRC check) and put each one
     in place of the kept row with the same `t`, or add it;
  4. the result must have `bars` rows, start at `first`, end at `last`, and its column CRC (section 4)
     must equal `crc`. Anything else: discard the delta and download the full pack.

### Which op the builder picks

`replace` for a symbol new in the build, for every symbol the BASE manifest's next-session `splits`
names for this as-of session (its basis changed), and whenever a merge cannot reproduce the new window
(a bar the server removed inside the overlap, a base row that is not exact at the new scales) or would
not be smaller than the full window. `keep` when the kept base rows ARE the new window. Otherwise
`merge`, whose blob holds the new session's bars plus every overlapping bar whose values changed.

### Fail-safe

Before a delta is uploaded the builder applies it to the base with the independent reference applier
and compares the result with the new pack, every symbol, every column, both scales, and the symbol set.
Any difference, a base whose bytes do not match the base manifest's `sha256` (it is read from the
worker's own copy of the last build, `<DATA_DIR>/ffseed_cache/`, else from R2), or any error: no delta
for that timeframe, and the manifest carries none. The full packs are uploaded first and never depend on
it.

### The device (`app/src/data/deviceStore/delta.js`, `engine.js` `_ingestDelta`)

The device store tries the delta first when the generation it holds for a timeframe IS `delta.base` (by its
commit marker and by its own trailer's `build`), and takes the full pack otherwise. In order:

1. **Download** `delta.url` (resolved against the manifest like the pack's) whole, into memory: exactly
   `delta.bytes`, its sha256 equal to `delta.sha256`. No Range, no resume: a broken download is a fallback.
2. **Parse** it (`parseDelta`: magic, `v`, `kind`, `fields`, `tf`/`tunit`, `comp`, every entry's shape). Its
   `build` must be the manifest's, its `base` the held build and the manifest's `delta.base`. Every symbol of
   the held build must have an entry; the new set (every entry but `remove`) must be non-empty and match the
   manifest's `symbols` and `bars`.
3. **Rebuild** the new pack, one symbol at a time, in code-point order, into a NEW generation file
   (`<tf>.<gen>.pack`, no `.prog`): `replace` copies the delta's blob; an unchanged `keep` copies the held
   blob; any other `keep` or `merge` decodes the held rows, keeps `first <= t <= last`, rescales them
   exactly, upserts the merge rows (a tie: the blob's row), re-encodes the body (section 4) and gzips it with
   fflate. The trailer is the pack trailer of section 3 with the new build's `asof`/`build` and each symbol's
   NEW entry (`bars first last asof crc pscale vscale` from the delta; `off len body` where this file holds
   it), plus the keys `via: "delta"` and `base`.
4. **Read it all back** through the reader: the trailer parses, every symbol is there with the entry written,
   and every record decodes (`decodeRecord`) to the new build's `bars`, `first`, `last` and column `crc`.
   This is section 10's apply step 4 on the bytes as stored, and the device's ONE check of the result: the
   rebuilt file is not byte-identical to the server's (another gzip encoder), so the manifest's full-pack
   `sha256` cannot be compared.
5. **Commit** as for a download: the marker `<tf>.<gen>.ok` (`bytes` = this file's size, `src` = the
   manifest's full-pack `{sha256, bytes}` this generation stands for, `via: "delta"`), the swap, the older
   generations removed. A later manifest naming the same build and full-pack `bytes` is `current`.

Any failure at any step removes the new generation's file and downloads the full pack; the held
generation serves every read until a new one is committed. A crash mid-write leaves an unmarked file no
reader opens, removed by the next ingest. Measured (Node, this repository's dev PC, synthetic 60m records of
1,000 bars): ~1.5-2.5 ms of worker time per symbol, the worker handing back control every 12 ms so other
tabs' reads keep being answered. Tests: `app/src/data/deviceStore/delta.test.js` against deltas the server
built (`tools/ffseed_make_delta_js_fixture.py`, pinned by `tests/test_ffseed_delta_js_fixture.py`).

## 11. The full-depth daily pack (2026-11-28, zero-network switch PR 3.1)

**Why.** A D / W / M switch on a never-viewed ticker should need no network at all. With a 350-session D copy
the device could paint the newest rows, but the chart still asked the origin for its tail and the edge for
the deep history (`/api/bars-history`) and waited for that join; W and M were not served at all (a shallow D
window cannot build them). The D pack now holds every symbol's WHOLE served series.

**What a window is** (`ffseed.daily_full_window`): exactly what a daily chart holds once its history joined.

* the TAIL: the chart's first-paint read (`FIRST_PAINT_READ["D"]` = 600 rows through the serve formatter), as
  the shallow seed read it;
* the DEEP history: one read of the whole stored series (up to `n` = 60000 rows, the history route's own
  ceiling) through the same formatter, which is what `/api/bars-history` serves from the worker's store;
* joined by the client's seam rule (`utils/historyPrepend.prependOlder`): the deep bars older than the tail's
  first bar, then the tail; when the closes at that bar differ by more than 2% the join is refused and the deep
  read alone is the window (the client turns the split off and asks the full depth from `/api/bars`, the same
  formatter over the whole series). Pinned by `tests/test_ffseed_full_daily.py` against the real
  `/api/bars` warm path and the real `serve_bars_history`, a deep split included.

**Whole.** A symbol whose store read returned fewer than `n` rows holds nothing older: its window starts at the
series' first served bar. The trailer says `whole: true` and lists any other symbol in `partial` (section 3). A symbol whose
oldest prices cannot be held exactly beside its newest (huge reverse splits) is packed from where they can, as `partial`.
(2026-12-30, `FFSEED_DAILY_START` on the worker, off until armed) Fewer rows than asked for says only what THIS store holds:
368 whole copies of build `20261229T0754Z` started later than the daily `/api/bars` answers. So `ffseed_daily_start.py` holds
every start against the one bars-api states (`wm-served/daily-ends.json`, written each evening) before the packs are read, and
adds the missing days where each one is proven to be bars-api's own row. A copy of up to 600 rows whose start nothing else
proves is whole when it starts where bars-api's answer does; one found to start later is `partial`, however long it is.
On the device a whole copy carries `whole` (engine.js), the bar store records its first bar (`wholeFrom`,
source.js / persist.js) and asks no deep history join for an entry that still starts there
(`network.deepPending`); its tail asks only the newest 30 rows. An entry the server's answer rebuilds onto
another basis no longer starts there and is due its history again.

**W and M** are NOT served from the device yet. PR 3.3 built the derivation from a whole D copy
(`resample.deriveServed`, behind `tfs.DEVICE_WM_FROM_FULL_D`, OFF): `tools/ffseed_wm_parity.py` found that
`/api/bars?tf=W|M` serves the STORED vendor W / M rows, which are not this D resampled (volume, the pre-2004
adjustment history, a few recent weeks), so a derived W / M would differ from the server's. The newest week
equals the server's for 200 / 200 symbols. Next: seed the stored W / M rows as their own packs.
(2026-12-10) The W and M packs are EXCEPTIONS packs (`api/services/ffseed_wm_exceptions.py`; manifest entry
`exceptions: true`, no `whole` in the trailer): per ticker, main and ext together, only the completed bars the server serves
and this build's D pack does not give when resampled (the newest completed bar when there is none). A ticker in them is
proven: its daily with those bars laid over IS the server's answer. `series_from` holds the `history_rev` bars-api stated
for the ticker's rows. A device uses one only with a D copy of the same build (`resample.composeServed`).
(2026-12-15) `ended` (OPTIONAL): symbol -> the last session (unix s, 00:00 UTC of its date, before the trailer's `asof`) of a
series whose daily ENDED before the as-of session (halted, acquired, thin; `api/services/wm_served.py` `ended_on`: /api/bars
answers it from the store, not the delisted branch). Its server W / M are its STORED rows, so its exceptions cover every
period through the one holding that session; a device composes them only from a D copy whose last row is that session
(`codec.endedOf`, `resample.composeServed`). A ticker that trades again is not marked at the next build.
(2026-12-21) **Which main tickers have no W / M copy, and why, is said by every build.** A ticker in neither pack is
painted by the server on every W / M switch (build `20261219T1041Z`: 125 of the main D pack's 3,585 tickers had no W
copy, 112 no M copy). The worker logs one line a timeframe and format version, `[ffseed] W/M main coverage build=...
tf=W v2: N of M main tickers have a device copy (P%), K without: {reason: [EVERY ticker]}`, and an ERROR line
`[ffseed] W/M MAIN COVERAGE BELOW FLOOR` when P is under `FFSEED_WM_MAIN_FLOOR_PCT` (worker, read per build, default 97;
0 = no ERROR line). The reasons are the build's own (`seam`, `server-lacks`, `split`, `ended-moved`, `before-floor`,
`too-many`), `d-partial` (the ticker's D copy is not its whole series) and, for a ticker bars-api published no rows of,
`not-served:<its reason>` from `wm-served/left-out.json` (`api/services/wm_served.py` `LEFT_KEY`, written before its
packs: `overlay-daily-hole`, `error-OffGrainError` (since 2026-12-29 only a price under a dollar, "A price past the store's
grain" above), `ended:ended-unsettled`, `no-completed` ...). From outside:
`python tools/ffseed_wm_parity.py --packs --symbols KO,XOM` prints the same count and compares the device's answer
(this build's D pack record with the pack's bars laid over, through the shipped `resample.js`) with what a chart holds.

(2026-12-30, `FFSEED_WM_LEFT_OUT`, off until armed) A name bars-api's export left out for a session without a trade in the
period in progress may still have a record: the export states the rows `/api/bars` answers of it apart
(`wm-served/<tf>.left-out.ffs`), and the W / M step proves them like the others (`api/services/ffseed_wm_left_out.py`). Nothing
in the format changes and a device cannot tell such a record from the others: its `series_from` is the `history_rev` bars-api
stated with those rows. The period holding the as-of session is never in it, as in every record: the device draws it from its
daily, also when that session was its last one (`resample.yearend.test.js`: 2026-12-31 read on the days after).

**The daily delta** is one merged row per symbol per night (the new session's bar, plus any bar the serve path
changed: a corrections-ledger edit, a healed split); a symbol named in the base manifest's `splits` is a whole
`replace` record. The window grows by one row instead of sliding.

**Fetch policy on the device.** Unchanged in kind (section 9, `client.js`, `engine.js`): after the page's first
chart paint and an idle period, one timeframe at a time, `priority: 'low'`, `cache: 'no-store'`, resumable Range
downloads (the edge answers 206 from R2), the generation verified (size, sha256, trailer, one record decoded)
before it is committed and the held one serving throughout; a delta is rebuilt into a new generation and read
back in full. New for the full-depth pack: the START of every download waits a random 0-10 minutes
(`workerCore.DOWNLOAD_JITTER_MS`, owner ruling 2026-11-28), so members opening the app together do not start
together, and the page's synchronous cache is bounded by bytes as well as keys (`client.SYNC_CACHE_MAX_BYTES`,
32 MiB beside `SYNC_CACHE_MAX` 96 keys). (2026-12-26) The moment is drawn once per manifest build and kept across page
loads (`deviceStore/jitterKeep.js`, `jitter.json` beside the packs); a download whose response or next chunk does not
come for 45 s (busy pauses excluded) is aborted and resumed from its bytes within the same ingest
(`engine.DOWNLOAD_STALL_MS`, `DOWNLOAD_RETRIES`); a first seed that failed is asked once more
(`workerCore.FIRST_SEED_RETRY_MS`).

## 12. The extended-hours packs (2026-12-10)

Section 1's packs hold the regular session only, so an intraday chart showing extended hours waits for the server.
`api/services/ffseed_eth.py` (worker, `FFSEED_ETH_ENABLED=1`, dark) also builds, for the 1,500 most traded symbols (`FFSEED_ETH_SYMBOLS`) of the main universe, the newest 1000
rows of BOTH sessions at 1 / 5 / 15 / 30 / 60 minutes, in this same format (the trailer's `grid` still says `rth`; the
manifest says `"session": "eth"`, and its 60 is the extended clock grid, the chart's `60e`).

- Their own manifest, `ffseed/eth/latest.json`, and builds, `ffseed/eth/<build>/<tf>.ffs` (and `.delta.ffs`, section 10).
  `ffseed/latest.json` is not touched. Built once a session, after the main build is published, and again (2026-12-12,
  `rebuild_due`) when the 1m post-market of their symbols is read after them or the main packs are rebuilt.
- Only symbols proven complete for the as-of day: every entry says `complete.proven`, and a device reads no other.
- A device takes them only when its switch is on and the account shows extended hours (`app/src/data/deviceStore/extHours.js`),
  under its own slots (`e5.<gen>.pack`). The switch (`ethSwitch.js`): this browser's `localStorage uct.deviceStore.eth` (`1` on,
  `0` off), else the server's word, `ETH_PACKS_ENABLED` on web (`1`: every browser; `N%`: that share, by a draw each browser
  keeps for itself; default off), sent as the cookie `uct_eth_packs` beside every sign-in answer. No deploy either way.
- A browser's FIRST download of them starts at a moment of its own, 0 to 10 minutes after a page that wants them settled (kept
  across reloads), once the member pauses, and after the main packs (`app/src/data/deviceStore/ethFirst.js`, `client.js`).
  `uct.deviceStore.eth = 1` (by hand) does not wait.
- (2026-12-13) THEIR EXT PACKS, `FFSEED_ETH_EXT=1` (worker; dark): the extended-hours rows of the EXT universe (the
  tickers of section 1's ext packs, the device's x slots), `ffseed/eth/<build>/ext/<tf>.ffs` (and `.delta.ffs`), named in
  the extended-hours manifest under `ext`, each entry with its own `build` (the pre-open re-publish carries the session's
  as they are). Built after the main extended packs are uploaded, which do not change; most traded first under their own
  read deadline (`FFSEED_ETH_EXT_DEADLINE_S`, 600 s; `FFSEED_ETH_EXT_SYMBOLS`, 0 = all). A device keeps them under slots
  `y1` .. `y60` beside an `e` pack of the same build, reads one through the page's `e` slot for a ticker the `e` pack does
  not hold (its rule reads `ext:<rule>`), and gives up their room first. Measured on build 20261212T2131Z: the RTH ext
  packs hold 8,199 (1m) to 9,437 (15m) tickers, 17.6 to 47.3 MB a timeframe.
- (2026-12-29) MOST TRADED FIRST, AND A CUT SAYS SO. Both lists are read by 20-session dollar volume, so a build its
  deadline stops leaves out the least traded (before, `FFSEED_ETH_SYMBOLS=0` read the main list by letter: build
  20261229T0409Z ended at "PCB", without SPY, QQQ or TSLA). Over 2% of the list not read (the deadline, or a read that
  failed): one log line that starts with `ETH-PACKS-CUT` (its counts, the most traded tickers in no pack of the build), and
  `cut` in the manifest (the main packs'; the wider list's is in its log line only). A cut rebuild that holds over 2% fewer
  tickers at any timeframe than the held build of the same session is held back, once per main build. No file shows the
  order: a pack writes its symbols sorted.
- (2026-12-26) THE JUNK FLOOR, `FFSEED_ETH_FLOOR` (worker; default `2026-12-11`, read per build): every `e` and `y` pack
  holds only rows whose ET session is on or after it. The worker's store still holds the fallback vendor's extended-hours
  bars from before #4511 (volume 0 / 1, prices the vendor never printed; ~June to 2026-12-09, `api/services/bars_junk_remove.py`),
  and the extended 60m is the hourly resample of those 15m rows. Older extended depth comes from the history lake, built
  from the vendor's own minute files, which the client already prepends below a pack copy's oldest row. A copy the floor
  cut never carries `series_from` (it is not the whole series), so nothing on a device treats its first row as the
  series' start. Section 1's regular-hours packs (main and `x`) are not affected. Until enough clean sessions pass, a copy
  holds fewer than `depth` rows (a liquid name: e15 ~16 sessions, e30 ~31, e60 ~62 at full depth); no format, manifest
  or device change goes with it. The manifest names it (`junk_floor`) and counts the symbol-timeframes it made shallower
  (`counts.floored`). `0` / `off` = no floor, once the worker's junk remover has cleaned the packs' universe.
- (2026-12-29) THE EXTENDED 1m, AS FAR BACK AS IT IS PROVEN (`e1`, `y1`; `ffseed_eth.py` THE 1m): a symbol the post-close
  pass proved quiet on the as-of session now has its 1m too (its 5m to 60m were packed already), and a 5m bucket the 1m is
  short of cuts the copy after that bucket, where it dropped the symbol. A cut copy holds fewer rows than `depth` and never
  carries `series_from`. One that would begin in the as-of session itself is still dropped: until the history lake's
  morning run (about 07:49 ET) its rows end the session before, so the copy shares no bar with them and the page would
  draw it alone. No format, manifest entry or device rule changes; the manifest's `counts` name `1m_quiet`, `1m_cut` and
  `1m_short`. `FFSEED_ETH_1M_PARTS=0` on the worker = as before.
- (2026-12-30) THE OLDER ROWS ARE THE SERVER'S OWN PAGE, `FFSEED_ETH_OLDER` (worker; dark;
  `api/services/ffseed_eth_older.py`): the junk floor leaves most copies under the 600 rows a chart paints at once. With `1`
  a copy holds, below the worker's rows, the answer the chart itself asks for first (`bars=960&session=eth`, 600 rows at
  60m) through the last closed session, read once on a closed day and kept on the worker's volume; under a short one go the
  history lake's rows, joined as the page joins them. The build of that very session packs the page alone, a later one adds
  the worker's rows of the sessions after it, so no closed session of a copy has two sources; such a copy is never longer
  than that first answer, whatever `depth` says. A page is used for 21 days at most. The junk floor holds as before for the
  worker's own rows. A page with nothing older on the server and in the lake states `series_from` (its first
  row). The manifest entry names the sessions of the pages in a pack (`older`: {session: records}); a pack of which at least
  half is pages of its own session carries `served` too (`older: true` in it), and the one writer then publishes none of the
  worker's rows for its symbols. No format or device rule changes.
- (2027-01-02) THE EXT PACKS ALONE, ONCE MORE, `FFSEED_ETH_EXT_AGAIN` (worker; dark): when a later read of those pages has
  ended, one request builds the extended-hours ext packs again beside the manifest's main ones, under a build id of their
  own. The manifest keeps its `build` and its `tfs`; every `ext` entry names that other `build` (as a carried one names
  its own) and has its delta from the ext pack devices hold. A device needs no new rule for it.
