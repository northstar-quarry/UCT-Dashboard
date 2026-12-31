"""Real-user speed measurement (desktop speed plan Step 10.1, owner OK 2026-11-11).

Every page load in a browser or the desktop app may send ONE small report
(`app/src/lib/perfBeacon.js`): how long the page took to become usable and how
long each `/api/*` call took, measured by the member's own browser. This is the
instrument that tells us which pages are slow for which members, so speed work
is aimed at what members actually feel instead of at the owner's PC.

NUMBERS AND ENUMS ONLY, so there is nothing to scrub
----------------------------------------------------
A field is either a whole number of milliseconds in a sane range, a member of a
fixed set, or matches a short anchored pattern of lowercase words. Anything else
REFUSES the report (counted `invalid`), never cleans it:

  * `page`     `/` + the first path segment only (`/charts`, `/options-flow`);
               never a ticker, id or query string
  * `client`   `browser`, `desktop`, `ios` or `android` (the app shells, 2026-12-19)
  * `form`     optional, `phone`, `tablet` or `desktop` (the device, not the viewport;
               absent from older pages, stored as '')
  * timings    `ttfb`, `fcp`, `lcp`, `dom_ready`, `load`, `long_task_ms`
               (0..MAX_MS), `long_tasks` (count)
  * `api`      up to MAX_API entries of `{route, ms, ok}`: `route` is
               `/api/<word>` or `/api/<word>/<word>` where a word is lowercase
               letters, digits after the first letter, `-` or `_` in the first
               segment and letters and `-` only in the second (no digits, so no
               ids); `ms` 0..MAX_MS; `ok` true/false
  * country    from Cloudflare's `CF-IPCountry` header (two letters), never from
               the body; nothing finer than a country is stored

No member id, no IP, no URL ever reaches a row, and NOTHING DERIVED FROM AN IP IS
KEPT PAST ITS USE OR UNDER A KEY ANYONE ELSE CAN HOLD. The quotas need "the same
sender again within the hour": an HMAC of the IP under a random key that exists
only in this process's memory for that clock hour (`_key`), in a quota table of
its own whose rows are deleted once an hour old. A page-load row holds no key.

(Until 2026-11-24 it did: `perf_loads.rate_key` was a SHA-256 of the IP under a
constant in this public repo, kept 30 days, so anyone holding a copy of the
store could recompute every row over all of IPv4. `migrate()` blanks every one
at startup and rebuilds the file so they leave its pages too. Copies of the
store made BEFORE that still hold them: delete old backups.)

Chart-switch speed: the second kind of report (2026-11-23)
----------------------------------------------------------
The goal is "key press to the charts drawn in under 40 ms for every member", and
nothing measured it outside a test rig. The page now counts it
(`app/src/lib/switchSpeed.js`) and sends the COUNTS when it is hidden or left:
`{page, client, kind: "switches", switches: {v, cells, counters}}`, where

  * `cells`     up to MAX_SWITCH_CELLS lists of exactly 16 whole numbers: five
                indexes (timeframe class, device store on, trigger, route, inside
                the regular session: SWITCH_TF / 0-1 / SWITCH_TRIGGER /
                SWITCH_ROUTE / 0-1) and one count per time bucket
                (SWITCH_BUCKET_EDGES_MS: 0-16, 16-25, 25-33, 33-40, 40-50 ... 500+)
  * `counters`  one whole number per SWITCH_COUNTERS: switches that gave no
                sample, by why
  * `scr`       OPTIONAL (2026-12-29): the same samples split by the screen the
                press was made on, `[screen, n0 .. n10]` rows, `screen` an index
                of SWITCH_SCREEN (a fixed list of eleven names: never a path or
                a ticker), each screen once. Summed per ET day and client as day
                counters `scr:<screen>:b<i>` (no new table, no new key on a
                cell; a rig's as `scrrig:`). A page from before sends none: its
                samples are the day's `unknown` screen, worked out when read.
  * `rest`      OPTIONAL (2026-12-29): the same samples split by how the chart
                the press showed had been waiting, `[state, n0 .. n10]` rows,
                `state` an index of SWITCH_REST (none, awake, resting). Day
                counters `rest:<state>:b<i>`, members only. A page from before
                sends none: `unknown`, worked out when read.
  * `eth`       OPTIONAL (2026-12-29): one number for the whole report, 1 or 0:
                are the extended-hours copies switched ON for this device (the
                page's ethSwitchOn(), asked as the report is built)? The report's own
                samples are summed under it per ET day and client as day
                counters `eth:<on|off|no-store>:b<i>` (`no-store`: the cells
                whose device store is off, where no copy is kept either way),
                of those the extended session's as `ethx:<side>:b<i>`, one
                `eth:<side>:reports` a report, and its `ds` rows as
                `ethds:<on|off>:<ds>:all|over60`. A page from before sends
                none: `unknown`, worked out when read.
  * `ethp`      OPTIONAL (2026-12-29): of the same samples, those of a chart that
                shows extended hours (a device-store page, intraday), split by
                what the chart was drawn from: `[from, session, n0 .. n10]`
                rows, `from` an index of SWITCH_ETHP, `session` 1 inside the
                regular one. Summed under the report's `eth` side as day
                counters `ethp:<on|off>:<from>:<ext|rth>:b<i>`: on the devices
                with the copies, whether a copy answered; on the others, the
                same charts without one, to compare with.
  * `live`      OPTIONAL (2026-12-30): of the same samples, those of a chart whose
                price is moving (intraday, its session running), each once:
                `[trigger, session, what, n0 .. n10]` rows, `what` an index of
                SWITCH_LIVE: press to the picture AND its current candle
                (`candle`), the same presses' pictures alone (`picture`), and,
                by the picture's time, those with no candle to wait for
                (`quiet`) and those left before it came (`left`). Day counters
                `live:<trigger>:<what>:<ext|rth>:b<i>`, members only. A page
                from before sends none.
  * `dsx`       OPTIONAL (2026-12-29): `ds` rows of the states added after
                SWITCH_DS_BASE, sent apart so a server from before them
                ignores the key and keeps the report. Counted as `ds` rows.

INTEGERS ONLY. No ticker, no list, nothing typed: there is no field a string
could sit in. An unknown key, a string, a fraction, a count over
MAX_SWITCH_COUNT, more than MAX_SWITCH_TOTAL switches in all, an index outside
its list, a cell twice or too many cells REFUSES the whole report. The lists
here are the page's own, pinned equal by tests/test_perf_beacon.py.

The door is anonymous, so a sender can invent counts. What bounds one sender's
weight in a pooled share: SWITCH_RATE_LIMIT reports an hour holding no more than
SWITCH_TOTAL_PER_HOUR switches together (about twice what a real page can make;
a report that would pass it is dropped whole). And what shows it: `senders`,
the DISTINCT senders that added to a cell that day. One sender behind most of a
cell is one page, not the membership. `reports` / `reports_all_under` count
each report once whatever it claims.

To count distinct senders, `perf_switch_senders` keeps one row per day, cell and
sender. The sender is an HMAC of the IP under a random key that exists ONLY IN
THIS PROCESS'S MEMORY and only for that ET day (`_key`): never on disk, in the
repo or in the environment. Someone holding a copy of the file cannot recompute
a row from an address, and once the day is over nobody can, the server included.
A restart mid-day makes a new key, and so does a second server process, so a
returning sender is counted again that day: `senders` is exact within one
process between restarts, and an upper bound across restarts and processes.
The quotas are per process in the same way (the admin read's legend says both).
Rows of an earlier day are deleted (see "What is deleted, and when"); the count
stays in `perf_switch_days.senders`.

What is kept is a MERGE, never a report: per ET day, client and combination, the
summed counts, how many reports added to them and in how many of those every
switch was under 40 ms (`perf_switch_days`), and the summed counters
(`perf_switch_counters`). Nothing per page load, per member or per switch
exists to be read back. `perf_switch_sends` holds a time and the salted hash for
one hour, only to count the quota (SWITCH_RATE_LIMIT).

What is deleted, and when
-------------------------
Quota rows once an hour old; a day's sender rows once that ET day is over.
Three things do it, so it does not wait for a report to arrive: every write,
the admin read (`switch_summary`), and a timer (`startup`: one daemon thread per
process, every HOUSEKEEP_EVERY_S). A quiet weekend does not keep Friday's rows.

Storage and bounds
------------------
Own SQLite file `PERF_BEACON_DB_PATH` (default `<DATA_DIR>/perf_beacon.db`,
read at call time). Rows kept RETENTION_DAYS, pruned on write at most hourly;
loads hard-capped at MAX_LOADS (oldest deleted in the same transaction). The
switch days are kept SWITCH_RETENTION_DAYS (at most one row per day, client and
combination, so they are bounded by the calendar).

Interactions: the third kind of report (2026-12-01, zero-network design C1)
-------------------------------------------------------------------------
`app/src/lib/interactionSpeed.js` counts what a member feels on EVERY
interaction (the browser's Event Timing, input to the next paint), the switch
samples again with the board's shape and the device's class, and where long
animation frames spend their time. `{page, client, kind: "interactions",
interactions: {v, env, build, cells, counters, loaf}}`, where

  * `env`       five whole numbers: memory, cores, pixel-ratio and viewport
                classes (RUM_MEM / RUM_CORES / RUM_DPR / RUM_VW) and a cohort
                bitmask (RUM_COHORT; its `rig` bit, 2026-12-02, is an
                automated browser: `navigator.webdriver`, the speed rig)
  * `build`     the entry chunk's 8-character content hash, or ''
  * `cells`     up to RUM_MAX_CELLS lists of 19 whole numbers: measure, type,
                charts, widget-type bitmask (RUM_WIDGETS), linked groups, most
                charts in one group, finest timeframe class (RUM_TF); one count
                per bucket of RUM_BUCKET_EDGES_MS (a sample AT an edge is in the
                bucket below it here); and the longest sample in ms (p100)
  * `counters`  one whole number per RUM_COUNTERS
  * `loaf`      null, or `{s, opt, scripts}`: a 0-99 draw made once per page, 1
                when the page opted in (localStorage `uct.rum.detail`), and up to
                RUM_MAX_SCRIPTS `[chunk, fn, pos, count, total_ms, max_ms,
                forced_ms]`. A chunk is an /assets/ file's name WITHOUT its hash
                or one of RUM_CHUNK_BUCKETS; a function a JS identifier path.
                KEPT only for a page whose draw is under PERF_RUM_DETAIL_PCT (25
                when unset, 0 keeps none) or that opted in: the rest is counted
                as `rum:detail-skipped` and dropped.
  * `buf`       OPTIONAL (2026-12-02; a page that made no such decision, and a
                page from before it, send none): what the chart's double buffer
                decided per chart per press, `[type, outcome, count]` rows, each
                (type, outcome) once: `type` a RUM_TYPES index (the press's own),
                `outcome` a RUM_BUFFER index ('flip', or the reason the prepared
                layer was refused and the chart took the full switch). Summed
                per ET day and client as `buf:<type>:<outcome>` in
                `perf_switch_counters` (no new table; a report whose cohort has
                the `rig` bit is summed apart, as `bufrig:<type>:<outcome>`);
                the read's `buffer` gives flips, full switches, the hit rate and
                the reasons per client, type and `rig` (false: members).

Every number is rebuilt from a checked whole number and every name matched by an
anchored pattern (`validate_interaction_report`), so nothing else can be stored:
no symbol, no text, no URL beyond a chunk name, no member id. Merged per ET day
into `perf_interaction_days` (one row per day, client, cell and env: the summed
counts, the longest sample, how many reports) and `perf_loaf_scripts` (one row
per day, build and script: count, total, longest and forced-layout ms, reports).
Quota: INTERACTION_RATE_LIMIT reports per IP hash an hour (its own table,
`perf_interaction_sends`, deleted once an hour old); both tables kept
INTERACTION_RETENTION_DAYS and capped at a row ceiling (a report that would open
a row past it is dropped whole).

Kill switch
-----------
`PERF_BEACON_ENABLED`: unset or anything but `0/false/no/off` means ON. OFF
answers `{enabled: false}` (the page stops sending) and never deletes a row.
"""
from __future__ import annotations

import hashlib
import hmac
import math
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from api.services import bg_lane

KILL_SWITCH = "PERF_BEACON_ENABLED"
_OFF_VALUES = frozenset({"0", "false", "no", "off"})

CLIENTS = frozenset({"browser", "desktop", "ios", "android"})
#: the device class of a page-load report (app/src/lib/perfBeacon.js formFactor); optional, '' when absent
FORMS = frozenset({"phone", "tablet", "desktop"})
# `candles` = when the page's first chart had its bars (the `uct:first-chart-paint` mark); absent on
# pages without a chart. Added after the first deploy: `_connect` adds the column to an older store.
TIMINGS = ("ttfb", "fcp", "lcp", "dom_ready", "load", "long_task_ms", "candles")
MAX_MS = 120_000
MAX_LONG_TASKS = 10_000
MAX_API = 40
MAX_BODY_BYTES = 8 * 1024
RATE_LIMIT = 60                # loads per IP hash per hour
GLOBAL_LIMIT_PER_HOUR = 50_000
MAX_LOADS = 300_000
RETENTION_DAYS = 30
PRUNE_EVERY_S = 3600

# -- chart-switch speed (the module docstring says what each is; app/src/lib/switchSpeed.js holds the same lists) --
KINDS = frozenset({"load", "switches", "ew", "interactions"})
# -- the edge-window shadow week (2026-11-29, app/src/data/deviceStore/ewShadow.js holds the same lists): one count per
# (timeframe, outcome) of comparing the edge's seed window with the painted /api/bars answer. Stored as day counters
# named `ew:<tf>:<outcome>` in perf_switch_counters (no new table), under the switch reports' own quotas.
EW_VERSION = 1
EW_TFS = ("1", "5", "15", "30", "60", "D")
EW_OUTCOMES = ("ok", "mismatch", "missing", "extra", "absent", "refused", "error", "nopack")
MAX_EW_COUNT = 10_000
#: ⛔ (review of #3179, F3) the beacon is anonymous by construction, so anyone can post counts. The shadow week GATES
#: painting from the edge, so only reports sent WITH a valid member session count toward it (`ew:`); the rest are
#: kept apart (`ewanon:`) and shown, never used in `clean_pct`.
EW_AUTHED_PREFIX = "ew:"
EW_ANON_PREFIX = "ewanon:"
SWITCH_VERSION = 1
SWITCH_TF = ("intraday-1m", "intraday-other", "daily-plus")
#: (2026-12-09) `tf` and `range` APPENDED: a chart's own timeframe / range press (app lib/switchSpeed.js TRIGGER_TF / _RANGE)
SWITCH_TRIGGER = ("list-key", "click", "typed", "other", "tf", "range")
SWITCH_ROUTE = ("other", "decision", "now", "deferred", "daily-hold", "prepare")
SWITCH_BUCKET_EDGES_MS = (16, 25, 33, 40, 50, 60, 100, 150, 250, 500)
SWITCH_UNDER_MS = 40
#: (owner ruling 2026-12-04) THE GOAL: press -> pixels <= 60 ms, every interaction. Both reports also carry the share at
#: or under it (an edge of SWITCH_BUCKET_EDGES_MS, which moved 66 -> 60 for it: Event Timing's 56 passes, 64 fails).
GOAL_MS = 60
#: (2026-12-08) the device store's state for a switch (`ds`, app lib/switchSpeed.js SWITCH_DS, pinned equal by
#: tests/test_perf_beacon_ds.py): why it is off (`off:*`), or what the on store holds for the finest chart's timeframe.
SWITCH_DS = ("unknown", "off:killed", "off:stored-0", "off:stored-other", "off:rollout", "off:metered",
             "off:no-media", "off:media-pointer", "off:media-hover", "off:media-width", "off:media", "no-worker", "no-opfs",
             "no-quota", "starting", "seeding", "gap", "ready", "unserved",
             # (2026-12-12) APPENDED (sent by index): held, but a "no room" stands for it (its next build cannot land)
             "held:no-room",
             # (2026-12-29) APPENDED: held, but it no longer serves (every read answers null until the night's build lands)
             "held:expired")
#: A report's `ds` rows are kept as day counters `ds:<tf>:<ds>:b<i>` (members) and `dsrig:<tf>:<ds>:b<i>` (the rig) in
#: perf_switch_counters (no new table, as `region:` and `ew:`), so they never touch perf_switch_days' cells or key.
SWITCH_DS_PREFIX = "ds:"
SWITCH_DS_RIG_PREFIX = "dsrig:"
#: (2026-12-29) the screen a switch was made on (`scr`, app lib/switchSpeed.js SWITCH_SCREEN, pinned equal by
#: tests/test_perf_beacon_screen.py; APPEND ONLY: sent by index). `unknown` (index 0) is never sent by a page: it is the
#: name of the samples no report put on a screen (a page from before the list), worked out by the reader as the day's
#: histogram less the named screens'. Kept as day counters `scr:<screen>:b<i>` (members) and `scrrig:<screen>:b<i>` (the
#: rig), as `ds:` is: one more split of the same samples, so no cell, key, bucket or share of perf_switch_days changes.
SWITCH_SCREEN = ("unknown", "charts", "screener", "themes", "terminal", "popup", "dark-pool", "review", "research",
                 "breadth", "other")
SWITCH_SCREEN_PREFIX = "scr:"
SWITCH_SCREEN_RIG_PREFIX = "scrrig:"
#: (2026-12-29) how the chart a press showed had been waiting (`rest`, app lib/switchSpeed.js SWITCH_REST, pinned equal by
#: tests/test_perf_beacon_rest.py; APPEND ONLY: sent by index): `none` (every chart was drawn for the press), `awake` (one
#: drawn ahead was shown) or `resting` (one shown had gone to rest, app boardLayer.js useLayerRest: its whole subtree is
#: restyled in the press's frame). `unknown` is the reader's name for the samples no report named, as a screen's. Kept as
#: day counters `rest:<state>:b<i>`; members only: a rig's report adds to none of them.
SWITCH_REST = ("unknown", "none", "awake", "resting")
SWITCH_REST_PREFIX = "rest:"
#: (2026-12-29) "the extended-hours copies are switched on for this device" (`eth`, one number per report: the page's
#: ethSwitchOn(), app/src/data/deviceStore/ethSwitch.js, asked as the report is built). It says SWITCHED ON, not downloading:
#: the copies are kept only where the device store is on too and the account's chart shows extended hours. So a report's
#: samples are summed as `eth:on|off:b<i>` from its cells whose device store is ON (the pages the two can be compared
#: over) and `eth:no-store:b<i>` from the others; `unknown` is the reader's name for the samples of reports that sent no
#: `eth` (a page from before). Its `ds` rows are summed beside them as `ethds:<on|off>:<ds>:all|over60`, so the
#: "no room" words can be read per side. Members only: a rig's report adds to none of them.
SWITCH_ETH = ("unknown", "on", "off", "no-store")
SWITCH_ETH_PREFIX = "eth:"
SWITCH_ETH_DS_PREFIX = "ethds:"
#: (review of #6721) for the comparison of the two sides: `eth:<side>:reports`, how many reports made up a side that day
#: (one busy member can be a whole side), and `ethx:<side>:b<i>`, the side's samples of the EXTENDED session alone (the
#: copies change nothing in regular hours; the rest of a side is its regular session).
SWITCH_ETH_EXT_PREFIX = "ethx:"
#: (2026-12-29) WHAT A CHART THAT SHOWS EXTENDED HOURS WAS DRAWN FROM (`ethp`, app lib/switchSpeed.js SWITCH_ETHP, pinned
#: equal by tests/test_perf_beacon_ethp.py): no extended-hours copy's rows, the copy's with a server answer on them (asked
#: ahead of the press, or waited for), or the copy alone; a group of charts counts as its weakest. Counted at the chart's
#: first drawn pass, only on a page whose device store is on and only where such a copy could answer (extended hours,
#: intraday, no date). Kept as day counters `ethp:<on|off>:<from>:<ext|rth>:b<i>`, members only, and only when the report
#: says its `eth` side. So `on` says whether the copies answer presses, and how fast; `off` is all `none`: the same charts
#: without the copies.
SWITCH_ETHP = ("none", "joined", "copy")
SWITCH_ETHP_SESSION = ("ext", "rth")          # the row's session index: 1 = inside the regular session, as a cell's
SWITCH_ETHP_PREFIX = "ethp:"
SWITCH_ETHP_KEYS = tuple(f"{side}:{frm}:{ses}" for side in ("on", "off") for ses in SWITCH_ETHP_SESSION for frm in SWITCH_ETHP)
#: ⭐ (2026-12-30) THE PICTURE AND ITS CURRENT CANDLE (`live`, app lib/switchSpeed.js SWITCH_LIVE, pinned equal by
#: tests/test_perf_beacon_live.py). A member: "every time i switch to new chart on intraday timeframe there is a little lag in
#: loading the current price"; every other number here ends at the picture. Per press of a chart whose price is moving,
#: exactly one of `candle` (the frame in which every such chart of the group has the running candle, its picture included;
#: the same press's picture alone is then in `picture`), `quiet` (nothing traded: there was none to wait for) and `left`
#: (another press, a closed chart, a hidden page or the report came first). Kept as day counters
#: `live:<trigger>:<what>:<ext|rth>:b<i>`, members only.
SWITCH_LIVE = ("picture", "candle", "quiet", "left")
SWITCH_LIVE_PREFIX = "live:"
SWITCH_LIVE_KEYS = tuple(f"{trig}:{what}:{ses}" for trig in SWITCH_TRIGGER for ses in SWITCH_ETHP_SESSION for what in SWITCH_LIVE)
#: (2026-12-29, review of #6721) THE STATES A SERVER FROM BEFORE 2026-12-29 KNOWS: SWITCH_DS[:SWITCH_DS_BASE]. A `ds` row
#: of a state outside a server's list refuses the WHOLE report, and the page has forgotten those counts by then: in the
#: minutes of a deploy, and after a rollback of web, every report holding a new state was lost. A server ignores a key it
#: does not know, so a page sends the rows of the later states under their own key, `dsx` (app/src/lib/perfBeacon.js
#: SWITCH_DS_BASE, pinned equal): an older server drops those rows and keeps the report. Read here beside `ds`, and a
#: `dsx` state THIS server does not know either (a page newer than it) is filed as `unknown`, never refused.
SWITCH_DS_BASE = 20
SWITCH_MAX_DSX_ROWS = 64
SWITCH_COUNTERS = ("superseded", "abandoned", "unpressed", "untracked", "unclocked", "overflow", "released")
#: (2026-12-09) which rule held a `daily-hold` switch (app/src/hooks/useSymbolHandoff.js dailyHoldWhy; lib/switchSpeed.js
#: holds the same list). A report's OPTIONAL `holds`: one pair [switches, of them under GOAL_MS] per (trigger, rule),
#: trigger-major. Stored as day counters `hold:<trigger>:<rule>:all|under60` (a rig's under SWITCH_RIG_PREFIX).
#: A page from before sends no `holds`, and is valid as ever.
SWITCH_HOLD_WHY = ("promote", "deep-uncounted", "deep-device", "deep-short")
SWITCH_HOLD_PREFIX = "hold:"
MAX_SWITCH_CELLS = 64
MAX_SWITCH_COUNT = 100_000
MAX_SWITCH_TOTAL = 6_000       # every count of one report together: more than a page can make between two sends
SWITCH_RATE_LIMIT = 30         # switch reports per IP hash per hour (the page sends at most one per 5 minutes)
# ...and the SWITCHES those reports may hold together, per IP hash per hour: about twice what a real page can make
# (one every 1.2 s is 3,000 an hour). Never under MAX_SWITCH_TOTAL, so a legal report alone is never over it.
SWITCH_TOTAL_PER_HOUR = MAX_SWITCH_TOTAL
SWITCH_RETENTION_DAYS = 90
_SWITCH_DIMS = (len(SWITCH_TF), 2, len(SWITCH_TRIGGER), len(SWITCH_ROUTE), 2)
_SWITCH_NB = len(SWITCH_BUCKET_EDGES_MS) + 1
_SWITCH_UNDER = SWITCH_BUCKET_EDGES_MS.index(SWITCH_UNDER_MS) + 1   # the buckets wholly under SWITCH_UNDER_MS
_SWITCH_GOAL = SWITCH_BUCKET_EDGES_MS.index(GOAL_MS) + 1             # ...and under GOAL_MS
_SWITCH_B = tuple(f"b{i}" for i in range(_SWITCH_NB))
_SWITCH_KEY = ("day", "client", "tf", "dev_store", "trig", "route", "rth")
_ET = ZoneInfo("America/New_York")

# -- interactions (the module docstring says what each is; app/src/lib/interactionSpeed.js holds the same lists) --
RUM_VERSION = 1
RUM_BUCKET_EDGES_MS = SWITCH_BUCKET_EDGES_MS
RUM_UNDER_MS = 40
RUM_MEASURES = ("input", "content")
RUM_TYPES = ("flip-key", "flip-click", "typed", "tf", "scroll", "menu", "other")
RUM_WIDGETS = ("chart", "watchlist", "themes", "scanner", "fundamentals", "breadth", "indexes", "marketcontext", "aisearch",
               "news", "notebook", "profile", "alerts", "calendar", "optionsflow", "periodsort", "nhnl", "nhnlPulse",
               "volumescan", "scatter", "tradeExchangeNews", "researchLibrary", "screener", "cot", "modelbook",
               "tradeExchangeHeadline", "indicators", "portfolio", "other")
RUM_TF = ("intraday-1m", "intraday-other", "daily-plus", "none")
RUM_MEM = ("unknown", "<=1", "2", "4", ">=8")
RUM_CORES = ("unknown", "<=2", "<=4", "<=8", "<=16", ">16")
RUM_DPR = ("unknown", "1x", "1.5x", "2x", "3x+")
RUM_VW = ("unknown", "<=640", "<=1024", "<=1440", "<=1920", "<=2560", ">2560")
RUM_COHORT = ("device-store", "board-keepalive", "board-premount", "rum-detail", "rig")
RUM_COUNTERS = ("overflow", "fast-inferred", "loaf-overflow", "unclocked", "unmatched-mark")
RUM_BUFFER = ("flip", "stale", "no-front", "no-slot", "no-shadow", "shadow-other-row", "shadow-other-tf", "shadow-other-session", "shadow-unreported", "shadow-short", "sym", "tf", "session", "settings", "cutoff", "anchor", "tf-replay", "ext-dated", "sym-and-tf", "view-short", "view-frame", "view-lock", "view-zoom", "view-anchor", "view-price", "view-reserve", "view-dwm", "view-offset", "view-locked-past", "view-unknown", "other", "shadow-abandoned", "device-hold", "date-replay", "saved-hold", "view-choice", "open-panel")
BUFFER_PREFIX = "buf:"
BUFFER_RIG_PREFIX = "bufrig:"         # the same decisions from an automated browser (cohort `rig`), kept apart
_RIG_BIT = 1 << RUM_COHORT.index("rig")
RUM_CHUNK_BUCKETS = ("(none)", "(ext)", "(blob)", "(3p)", "(page)", "(asset)", "(unattributed)")
RUM_MAX_CELLS = 64
RUM_MAX_SCRIPTS = 20
RUM_MAX_COUNT = 100_000
RUM_MAX_TOTAL = 6_000
RUM_MAX_MS = 60_000
RUM_MAX_CHARTS = 16
RUM_MAX_GROUPS = 8
RUM_MAX_POS = 100_000_000
RUM_MAX_SCRIPT_MS = 10_000_000
RUM_DETAIL_FLAG = "PERF_RUM_DETAIL_PCT"
RUM_DETAIL_DEFAULT_PCT = 25
INTERACTION_RATE_LIMIT = 30
INTERACTION_RETENTION_DAYS = 30
MAX_INTERACTION_ROWS = 200_000
MAX_LOAF_ROWS = 100_000
_RUM_NB = len(RUM_BUCKET_EDGES_MS) + 1
_RUM_B = tuple(f"b{i}" for i in range(_RUM_NB))
_RUM_DIMS = (len(RUM_MEASURES), len(RUM_TYPES), RUM_MAX_CHARTS + 1, 2 ** len(RUM_WIDGETS), RUM_MAX_GROUPS + 1,
             RUM_MAX_CHARTS + 1, len(RUM_TF))
_RUM_ENV = (len(RUM_MEM), len(RUM_CORES), len(RUM_DPR), len(RUM_VW), 2 ** len(RUM_COHORT))
_RUM_CELL_COLS = ("measure", "itype", "charts", "wmask", "groups", "maxg", "tf")
_RUM_ENV_COLS = ("mem", "cores", "dpr", "vw", "cohort")
_RUM_KEY = ("day", "client", *_RUM_CELL_COLS, *_RUM_ENV_COLS, "build")
_RUM_UNDER = RUM_BUCKET_EDGES_MS.index(RUM_UNDER_MS) + 1     # buckets 0..3 hold samples <= 40 ms
_RUM_GOAL = RUM_BUCKET_EDGES_MS.index(GOAL_MS) + 1            # buckets 0..5 hold samples <= 60 ms (the goal)
_BUILD_RE = re.compile(r"(?:[A-Za-z0-9_-]{8})?")
_CHUNK_RE = re.compile(r"[A-Za-z0-9_.-]{1,40}")
_FN_RE = re.compile(r"(?:[A-Za-z_$][\w$.]{0,59})?", re.ASCII)

_PAGE_RE = re.compile(r"/[a-z0-9-]{0,40}")
_API_RE = re.compile(r"/api/[a-z][a-z0-9_-]{0,40}(?:/[a-z][a-z-]{0,40})?")
_COUNTRY_RE = re.compile(r"[A-Z]{2}")

# -- members' switch speed by coarse region (2026-12-08). The country (CF-IPCountry) is mapped to one of REGIONS in
# memory and ONLY the region is stored, as day counters `region:<REGION>:under60|over60` in perf_switch_counters. A
# missing or unreadable header, Cloudflare's XX (unknown) and T1 (Tor) are UNKNOWN; any other country is OTHER.
REGIONS = ("NA", "EU", "APAC", "OTHER", "UNKNOWN")
REGION_PREFIX = "region:"
_REGION_OF: dict[str, str] = {
    **dict.fromkeys(("US CA MX GT BZ SV HN NI CR PA CU DO HT JM BS BB TT PR AG DM GD KN LC VC BM KY TC VG VI AW CW SX "
                     "BQ MF BL GP MQ PM GL AI MS").split(), "NA"),
    **dict.fromkeys(("AD AL AT BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV "
                     "MC MD ME MK MT NL NO PL PT RO RS RU SE SI SK SM UA VA XK AX SJ").split(), "EU"),
    **dict.fromkeys(("AU NZ JP KR KP CN HK MO TW MN SG MY ID TH VN PH KH LA MM BN TL IN PK BD LK NP BT MV FJ PG SB VU "
                     "NC PF WS TO KI TV NR PW FM MH GU MP AS CK NU NF CX CC").split(), "APAC"),
    "XX": "UNKNOWN", "T1": "UNKNOWN",
}
#: the speed rig's and the A/B testers' switches (report field `rig: 1`), kept apart from the members' as day counters:
#: `swrig:b0`..`swrig:b10` (the histogram over every cell), `swrig:reports` and `swrig:<counter>`. Never in
#: perf_switch_days, perf_switch_senders or a `region:` counter.
SWITCH_RIG_PREFIX = "swrig:"
#: (review of #4331) a region's day is shown only from this many DISTINCT senders and this many switches: below either,
#: one member's day-by-day activity could be read from it. Senders are counted like a cell's (`_sender_key`, the day's
#: in-memory key; perf_region_senders rows are deleted when the ET day is over), into `region:<R>:senders`.
REGION_MIN_SENDERS = 5
REGION_MIN_SWITCHES = 50

_SCHEMA = """
CREATE TABLE IF NOT EXISTS perf_loads (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at   REAL NOT NULL,
    page         TEXT NOT NULL,
    client       TEXT NOT NULL,
    country      TEXT NOT NULL DEFAULT '',
    ttfb         INTEGER, fcp INTEGER, lcp INTEGER, dom_ready INTEGER, load INTEGER,
    long_task_ms INTEGER, long_tasks INTEGER, candles INTEGER,
    rate_key     TEXT NOT NULL,
    form         TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_perf_loads_created ON perf_loads(created_at);
CREATE TABLE IF NOT EXISTS perf_load_sends (
    created_at REAL NOT NULL,
    rate_key   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_perf_load_sends ON perf_load_sends(rate_key, created_at);
CREATE TABLE IF NOT EXISTS perf_api (
    load_id  INTEGER NOT NULL REFERENCES perf_loads(id) ON DELETE CASCADE,
    route    TEXT NOT NULL,
    ms       INTEGER NOT NULL,
    ok       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_perf_api_load ON perf_api(load_id);
""" + f"""
CREATE TABLE IF NOT EXISTS perf_switch_days (
    day        TEXT NOT NULL,
    client     TEXT NOT NULL,
    tf         INTEGER NOT NULL,
    dev_store  INTEGER NOT NULL,
    trig       INTEGER NOT NULL,
    route      INTEGER NOT NULL,
    rth        INTEGER NOT NULL,
    {", ".join(f"{b} INTEGER NOT NULL" for b in _SWITCH_B)},
    reports    INTEGER NOT NULL,
    reports_all_under INTEGER NOT NULL,
    senders    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY ({", ".join(_SWITCH_KEY)})
);
CREATE TABLE IF NOT EXISTS perf_switch_senders (
    day        TEXT NOT NULL,
    client     TEXT NOT NULL,
    tf         INTEGER NOT NULL,
    dev_store  INTEGER NOT NULL,
    trig       INTEGER NOT NULL,
    route      INTEGER NOT NULL,
    rth        INTEGER NOT NULL,
    sender     TEXT NOT NULL,
    PRIMARY KEY ({", ".join(_SWITCH_KEY)}, sender)
);
CREATE TABLE IF NOT EXISTS perf_switch_counters (
    day     TEXT NOT NULL,
    client  TEXT NOT NULL,
    name    TEXT NOT NULL,
    n       INTEGER NOT NULL,
    PRIMARY KEY (day, client, name)
);
CREATE TABLE IF NOT EXISTS perf_region_senders (
    day     TEXT NOT NULL,
    region  TEXT NOT NULL,
    sender  TEXT NOT NULL,
    PRIMARY KEY (day, region, sender)
);
CREATE TABLE IF NOT EXISTS perf_switch_sends (
    created_at REAL NOT NULL,
    rate_key   TEXT NOT NULL,
    switches   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_perf_switch_sends ON perf_switch_sends(rate_key, created_at);
CREATE TABLE IF NOT EXISTS perf_interaction_days (
    day TEXT NOT NULL, client TEXT NOT NULL,
    measure INTEGER NOT NULL, itype INTEGER NOT NULL, charts INTEGER NOT NULL, wmask INTEGER NOT NULL,
    groups INTEGER NOT NULL, maxg INTEGER NOT NULL, tf INTEGER NOT NULL,
    mem INTEGER NOT NULL, cores INTEGER NOT NULL, dpr INTEGER NOT NULL, vw INTEGER NOT NULL, cohort INTEGER NOT NULL,
    build TEXT NOT NULL,
    {", ".join(f"{b} INTEGER NOT NULL" for b in _RUM_B)},
    max_ms  INTEGER NOT NULL,
    reports INTEGER NOT NULL,
    PRIMARY KEY ({", ".join(_RUM_KEY)})
);
CREATE TABLE IF NOT EXISTS perf_loaf_scripts (
    day TEXT NOT NULL, build TEXT NOT NULL, chunk TEXT NOT NULL, fn TEXT NOT NULL, pos INTEGER NOT NULL,
    n INTEGER NOT NULL, total_ms INTEGER NOT NULL, max_ms INTEGER NOT NULL, forced_ms INTEGER NOT NULL,
    reports INTEGER NOT NULL,
    PRIMARY KEY (day, build, chunk, fn, pos)
);
CREATE TABLE IF NOT EXISTS perf_interaction_sends (
    created_at REAL NOT NULL,
    rate_key   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_perf_interaction_sends ON perf_interaction_sends(rate_key, created_at);
"""

_lock = threading.Lock()
_last_prune = 0.0

# Set while the one-time rebuild has the store (`migrate`). ⛔ A REPORT THAT ARRIVES MEANWHILE IS DROPPED, NEVER PARKED
# ON `_lock`: every beacon POST runs in the app's shared threadpool (run_in_threadpool), and a worker waiting out a
# rebuild is a worker every other sync route has lost. After a deploy the reloading pages send their reports together.
_migrating = threading.Event()


@contextmanager
def _report_lock():
    """`with _report_lock() as locked:` the store's lock for one report (`locked` True), or False AT ONCE when the
    one-time rebuild has the store or is asking for it. Reports still wait for each other, in 50 ms slices, so a
    waiting one sees the rebuild start and gives way."""
    held = False
    while not _migrating.is_set():
        if _lock.acquire(timeout=0.05):
            held = True
            break
    if held and _migrating.is_set():
        _lock.release()
        held = False
    try:
        yield held
    finally:
        if held:
            _lock.release()

# -- the keys: random, held in MEMORY only, one per period, forgotten when the period's use is over --
# ⛔ NEVER a constant, an env var or a file. What a key protects is "the same sender again" (a function of the IP);
# with the key in the repo or beside the store, anyone holding a copy of the store recomputes every row over all of
# IPv4 in minutes. A restart forgets them all, which costs only what the callers say it costs.
_keys: dict[tuple[str, Any], bytes] = {}
_keys_lock = threading.Lock()


def _key(kind: str, period: Any) -> bytes:
    """The key of (kind, period), made on first use: ('day', '2026-11-18'), ('hour', <hours since the epoch>)."""
    with _keys_lock:
        k = _keys.get((kind, period))
        if k is None:
            k = _keys[(kind, period)] = secrets.token_bytes(32)
        return k


def _forget_keys(now: float) -> None:
    """Drop every key whose use is over: a day's at the ET day change; an hour's once the NEXT hour is over too (the
    hourly quota looks back one hour, so it needs the hour before)."""
    hour, day = int(now // 3600), switch_day(now)
    with _keys_lock:
        for kind, period in list(_keys):
            if (kind == "day" and period != day) or (kind == "hour" and period < hour - 1):
                del _keys[(kind, period)]


def _mac(key: bytes, ip: str | None, n: int) -> str:
    return hmac.new(key, (ip or "unknown").encode(), hashlib.sha256).hexdigest()[:n]
_migrated: set[str] = set()  # store paths already checked for columns added after the first deploy


def enabled() -> bool:
    return (os.environ.get(KILL_SWITCH) or "").strip().lower() not in _OFF_VALUES


def _db_path() -> str:
    explicit = os.environ.get("PERF_BEACON_DB_PATH")
    if explicit:
        return explicit
    return os.path.join(os.environ.get("DATA_DIR") or "/data", "perf_beacon.db")


def _connect() -> sqlite3.Connection:
    path = _db_path()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    conn = sqlite3.connect(path, timeout=2.0)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=2000")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA secure_delete=ON")       # a deleted quota or sender row is zeroed in its page, not just unlinked
    conn.executescript(_SCHEMA)
    if path not in _migrated:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(perf_loads)")}
        if "candles" not in cols:
            conn.execute("ALTER TABLE perf_loads ADD COLUMN candles INTEGER")
        if "form" not in cols:
            conn.execute("ALTER TABLE perf_loads ADD COLUMN form TEXT NOT NULL DEFAULT ''")
        _migrated.add(path)
    return conn


def _ms(v: Any, cap: int = MAX_MS) -> int | None:
    """A whole number of ms in range, None when absent; raises ValueError on anything else."""
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError("not a number")
    if v < 0 or v > cap:
        raise ValueError("out of range")
    return int(round(v))


def validate(report: Any) -> dict[str, Any]:
    """The stored shape, or ValueError. Pure: no I/O."""
    if not isinstance(report, dict):
        raise ValueError("not an object")
    page = report.get("page")
    if not isinstance(page, str) or not _PAGE_RE.fullmatch(page):
        raise ValueError("page")
    client = report.get("client")
    if client not in CLIENTS:
        raise ValueError("client")
    out: dict[str, Any] = {"page": page, "client": client}
    form = report.get("form")
    if form is not None and form not in FORMS:
        raise ValueError("form")
    out["form"] = form or ""
    for k in TIMINGS:
        out[k] = _ms(report.get(k))
    out["long_tasks"] = _ms(report.get("long_tasks"), MAX_LONG_TASKS)
    api = report.get("api") or []
    if not isinstance(api, list) or len(api) > MAX_API:
        raise ValueError("api")
    calls = []
    for a in api:
        if not isinstance(a, dict):
            raise ValueError("api entry")
        route = a.get("route")
        if not isinstance(route, str) or not _API_RE.fullmatch(route):
            raise ValueError("api route")
        ms = _ms(a.get("ms"))
        if ms is None or not isinstance(a.get("ok"), bool):
            raise ValueError("api entry")
        calls.append((route, ms, 1 if a["ok"] else 0))
    out["api"] = calls
    return out


def _whole(v: Any, cap: int) -> int:
    """A whole number 0..cap exactly as JSON carried it (never a bool, a fraction or a string), or ValueError."""
    if type(v) is not int or v < 0 or v > cap:
        raise ValueError("not a whole number in range")
    return v


#: The keys a switches report and its `switches` field MUST hold. ⭐ (2026-12-09) A key beyond them and the known optional
#: ones (`rig`, `ds`, `dsx`, `holds`, `scr`, `rest`, `eth`, `ethp`, `live`) is IGNORED, never refused: it is a field a newer page
#: sends (the deploy overlap, when a new page reaches the old server for a few seconds), and refusing the report for it
#: lost that window's member switches whole.
#: An ignored key is never read, stored or echoed. Every REQUIRED and every known optional field stays strict: a
#: malformed one refuses the report whole, and a report of nothing but unknown keys lacks the required ones (invalid).
_SWITCHES_REQUIRED = frozenset({"v", "cells", "counters"})
_SWITCH_REPORT_REQUIRED = frozenset({"page", "client", "kind", "switches"})


def validate_switches(sw: Any) -> dict[str, Any]:
    """The `switches` field as {'cells': [(key, counts)], 'counters': [...]}, or ValueError. Pure: no I/O.
    The keys v / cells / counters, and whole numbers in range everywhere: there is nothing to clean. Any other key but
    the known optional ones is ignored (_SWITCHES_REQUIRED)."""
    # `rig` (2026-12-08, optional: older pages send none, and are members): 1 = an automated browser
    # `ds` (2026-12-08, optional likewise): [[tf, ds, n0 .. n10], ...], the same samples split by SWITCH_DS
    # `holds` (2026-12-09, optional: older pages send none): the daily hold's rules (SWITCH_HOLD_WHY)
    # `scr` (2026-12-29, optional likewise): [[screen, n0 .. n10], ...], the same samples split by SWITCH_SCREEN
    # `rest` (2026-12-29, optional likewise): [[state, n0 .. n10], ...], the same samples split by SWITCH_REST
    # `eth` (2026-12-29, optional likewise): 1 or 0, the extended-hours copies switched on for this device
    # `ethp` (2026-12-29, optional likewise): [[from, session, n0 .. n10], ...], the extended charts' by SWITCH_ETHP
    # `live` (2026-12-30, optional likewise): [[trigger, session, what, n0 .. n10], ...], the moving charts' by SWITCH_LIVE
    if not isinstance(sw, dict) or not _SWITCHES_REQUIRED <= set(sw):
        raise ValueError("switches keys")
    rig = _whole(sw["rig"], 1) if "rig" in sw else 0
    if type(sw["v"]) is not int or sw["v"] != SWITCH_VERSION:
        raise ValueError("switches version")
    cells, counters = sw["cells"], sw["counters"]
    if not isinstance(cells, list) or len(cells) > MAX_SWITCH_CELLS:
        raise ValueError("switches cells")
    if not isinstance(counters, list) or len(counters) != len(SWITCH_COUNTERS):
        raise ValueError("switches counters")
    out, seen = [], set()
    for c in cells:
        if not isinstance(c, list) or len(c) != len(_SWITCH_DIMS) + _SWITCH_NB:
            raise ValueError("switch cell")
        key = tuple(_whole(v, size - 1) for v, size in zip(c, _SWITCH_DIMS))
        counts = [_whole(v, MAX_SWITCH_COUNT) for v in c[len(_SWITCH_DIMS):]]
        if key in seen or not any(counts):
            raise ValueError("switch cell twice or empty")
        seen.add(key)
        out.append((key, counts))
    if sum(sum(counts) for _, counts in out) > MAX_SWITCH_TOTAL:
        raise ValueError("switches total")
    totals = [_whole(v, MAX_SWITCH_COUNT) for v in counters]
    if not out and not any(totals):
        raise ValueError("switches empty")
    return {"cells": out, "counters": totals, "rig": bool(rig), "ds": _validate_ds(sw.get("ds"), out, sw.get("dsx")),
            "holds": _hold_names(sw.get("holds"), out), "scr": _validate_split(sw.get("scr"), out, SWITCH_SCREEN, "scr"),
            "rest": _validate_split(sw.get("rest"), out, SWITCH_REST, "rest"),
            "eth": _whole(sw["eth"], 1) if "eth" in sw else None, "ethp": _validate_ethp(sw.get("ethp"), out),
            "live": _validate_live(sw.get("live"), out)}


def _validate_ds(rows: Any, cells: list, more: Any = None) -> list:
    """A report's `ds` rows, and its `dsx` rows (`more`: the states added after SWITCH_DS_BASE, sent apart), as
    [((tf, ds), counts)], or ValueError. Absent: []. Each (tf, ds) once, never empty, and per timeframe class never more
    samples than the report's cells hold, the two together (they are the same samples, split another way). A `ds` row
    names a state of this server's list or the report is refused, as ever; a `dsx` row may name one this server does not
    know yet, and its samples are then filed as `unknown` (merged with any other `unknown` row of that timeframe)."""
    if rows is None and more is None:
        return []
    if rows is not None and (not isinstance(rows, list) or len(rows) > len(SWITCH_TF) * len(SWITCH_DS)):
        raise ValueError("switches ds")
    if more is not None and (not isinstance(more, list) or len(more) > SWITCH_MAX_DSX_ROWS):
        raise ValueError("switches dsx")
    got: dict[tuple[int, int], list[int]] = {}
    seen = set()
    per_tf = [0] * len(SWITCH_TF)
    for lenient, part in ((False, rows or []), (True, more or [])):
        for r in part:
            if not isinstance(r, list) or len(r) != 2 + _SWITCH_NB:
                raise ValueError("switch ds row")
            said = (_whole(r[0], len(SWITCH_TF) - 1), _whole(r[1], 255 if lenient else len(SWITCH_DS) - 1))
            counts = [_whole(v, MAX_SWITCH_COUNT) for v in r[2:]]
            if said in seen or not any(counts):
                raise ValueError("switch ds row twice or empty")
            seen.add(said)
            per_tf[said[0]] += sum(counts)
            key = said if said[1] < len(SWITCH_DS) else (said[0], 0)          # a state not known here: `unknown`
            got[key] = [a + b for a, b in zip(got[key], counts)] if key in got else counts
    for tf in range(len(SWITCH_TF)):
        if per_tf[tf] > sum(sum(c) for k, c in cells if k[0] == tf):
            raise ValueError("switches ds total")
    return list(got.items())


def _ds_names(rows: list, prefix: str) -> list[tuple[str, int]]:
    """The day counters of a report's `ds` rows: `<prefix><tf>:<ds>:b<i>` per non-zero bucket."""
    return [(f"{prefix}{SWITCH_TF[tf]}:{SWITCH_DS[d]}:b{i}", n) for (tf, d), counts in rows for i, n in enumerate(counts) if n]


def _validate_split(rows: Any, cells: list, names: tuple[str, ...], what: str) -> list:
    """A report's rows of one split (`scr` by SWITCH_SCREEN, `rest` by SWITCH_REST) as [(index in `names`, counts)], or
    ValueError. Absent: []. Each name once, never empty, at most one row per name, and IN EVERY BUCKET never more samples
    than the report's cells hold there (they are the same samples, split another way): so a split can never outweigh the
    cells, in the whole or under GOAL_MS."""
    if rows is None:
        return []
    if not isinstance(rows, list) or len(rows) > len(names):
        raise ValueError(f"switches {what}")
    out, seen = [], set()
    for r in rows:
        if not isinstance(r, list) or len(r) != 1 + _SWITCH_NB:
            raise ValueError(f"switch {what} row")
        at = _whole(r[0], len(names) - 1)
        counts = [_whole(v, MAX_SWITCH_COUNT) for v in r[1:]]
        if at in seen or not any(counts):
            raise ValueError(f"switch {what} row twice or empty")
        seen.add(at)
        out.append((at, counts))
    for i in range(_SWITCH_NB):
        if sum(c[i] for _, c in out) > sum(c[i] for _, c in cells):
            raise ValueError(f"switches {what} total")
    return out


def _split_names(rows: list, prefix: str, names: tuple[str, ...]) -> list[tuple[str, int]]:
    """The day counters of one split's rows: `<prefix><name>:b<i>` per non-zero bucket."""
    return [(f"{prefix}{names[s]}:b{i}", n) for s, counts in rows for i, n in enumerate(counts) if n]


def _validate_ethp(rows: Any, cells: list) -> list:
    """A report's `ethp` rows as [((from, session), counts)], or ValueError. Absent: []. Each pair once, never empty, and
    FOR EACH SESSION IN EVERY BUCKET never more samples than the report's cells of that session hold there (they are some
    of the same samples)."""
    if rows is None:
        return []
    if not isinstance(rows, list) or len(rows) > len(SWITCH_ETHP) * len(SWITCH_ETHP_SESSION):
        raise ValueError("switches ethp")
    out, seen = [], set()
    for r in rows:
        if not isinstance(r, list) or len(r) != 2 + _SWITCH_NB:
            raise ValueError("switch ethp row")
        key = (_whole(r[0], len(SWITCH_ETHP) - 1), _whole(r[1], len(SWITCH_ETHP_SESSION) - 1))
        counts = [_whole(v, MAX_SWITCH_COUNT) for v in r[2:]]
        if key in seen or not any(counts):
            raise ValueError("switch ethp row twice or empty")
        seen.add(key)
        out.append((key, counts))
    rth_i = _SWITCH_KEY.index("rth") - 2          # the cell key has no day / client
    for ses in range(len(SWITCH_ETHP_SESSION)):
        for i in range(_SWITCH_NB):
            if sum(c[i] for k, c in out if k[1] == ses) > sum(c[i] for k, c in cells if k[rth_i] == ses):
                raise ValueError("switches ethp total")
    return out


def _validate_live(rows: Any, cells: list) -> list:
    """A report's `live` rows as [((trigger, session, what), counts)], or ValueError. Absent: []. Each key once, never empty,
    and for each trigger and session: as many `candle` as `picture` samples (the same presses) and in no bucket more candles
    up to it than pictures (a candle never comes before its picture); and in every bucket never more pictures (`picture`,
    `quiet` and `left` together) than the report's INTRADAY cells of that trigger and session hold there."""
    if rows is None:
        return []
    if not isinstance(rows, list) or len(rows) > len(SWITCH_LIVE_KEYS):
        raise ValueError("switches live")
    out, seen = [], set()
    for r in rows:
        if not isinstance(r, list) or len(r) != 3 + _SWITCH_NB:
            raise ValueError("switch live row")
        key = (_whole(r[0], len(SWITCH_TRIGGER) - 1), _whole(r[1], len(SWITCH_ETHP_SESSION) - 1), _whole(r[2], len(SWITCH_LIVE) - 1))
        counts = [_whole(v, MAX_SWITCH_COUNT) for v in r[3:]]
        if key in seen or not any(counts):
            raise ValueError("switch live row twice or empty")
        seen.add(key)
        out.append((key, counts))
    trig_i, rth_i = _SWITCH_KEY.index("trig") - 2, _SWITCH_KEY.index("rth") - 2          # the cell key has no day / client
    tf_i, daily = _SWITCH_KEY.index("tf") - 2, SWITCH_TF.index("daily-plus")
    candle, none = SWITCH_LIVE.index("candle"), [0] * _SWITCH_NB
    by = {key: counts for key, counts in out}
    for trig, ses in {k[:2] for k in by}:
        came, drawn = by.get((trig, ses, candle), none), by.get((trig, ses, SWITCH_LIVE.index("picture")), none)
        if sum(came) != sum(drawn) or any(sum(came[:i]) > sum(drawn[:i]) for i in range(1, _SWITCH_NB)):
            raise ValueError("switches live candle")
        for i in range(_SWITCH_NB):
            if (sum(c[i] for k, c in out if k[:2] == (trig, ses) and k[2] != candle)
                    > sum(c[i] for k, c in cells if k[trig_i] == trig and k[rth_i] == ses and k[tf_i] != daily)):
                raise ValueError("switches live total")
    return out


def _live_names(rows: list) -> list[tuple[str, int]]:
    """The day counters of a report's `live` rows: `live:<trigger>:<what>:<ext|rth>:b<i>` per non-zero bucket."""
    return [(f"{SWITCH_LIVE_PREFIX}{SWITCH_TRIGGER[trig]}:{SWITCH_LIVE[what]}:{SWITCH_ETHP_SESSION[ses]}:b{i}", n)
            for (trig, ses, what), counts in rows for i, n in enumerate(counts) if n]


def _eth_names(row: dict[str, Any]) -> list[tuple[str, int]]:
    """The day counters of a report that says `eth` (SWITCH_ETH): its cells' histograms as `eth:<on|off>:b<i>` (device
    store on) and `eth:no-store:b<i>` (off), of those the extended session's as `ethx:<side>:b<i>`, one
    `eth:<side>:reports` for each side the report has a sample on, its `ds` rows as `ethds:<on|off>:<ds>:all|over60`, and
    its `ethp` rows as `ethp:<on|off>:<from>:<ext|rth>:b<i>`. None: no counter."""
    if row.get("eth") is None:
        return []
    side = "on" if row["eth"] else "off"
    hist = {side: [0] * _SWITCH_NB, "no-store": [0] * _SWITCH_NB}
    ext = {side: [0] * _SWITCH_NB, "no-store": [0] * _SWITCH_NB}
    store_i = _SWITCH_KEY.index("dev_store") - 2          # the cell key has no day / client
    rth_i = _SWITCH_KEY.index("rth") - 2
    for key, counts in row["cells"]:
        k = side if key[store_i] else "no-store"
        for i, n in enumerate(counts):
            hist[k][i] += n
            if not key[rth_i]:
                ext[k][i] += n
    names = [(f"{SWITCH_ETH_PREFIX}{k}:b{i}", n) for k, h in hist.items() for i, n in enumerate(h) if n]
    names += [(f"{SWITCH_ETH_EXT_PREFIX}{k}:b{i}", n) for k, h in ext.items() for i, n in enumerate(h) if n]
    names += [(f"{SWITCH_ETH_PREFIX}{k}:reports", 1) for k, h in hist.items() if any(h)]
    for (_tf, d), counts in row.get("ds") or []:
        names.append((f"{SWITCH_ETH_DS_PREFIX}{side}:{SWITCH_DS[d]}:all", sum(counts)))
        if any(counts[_SWITCH_GOAL:]):
            names.append((f"{SWITCH_ETH_DS_PREFIX}{side}:{SWITCH_DS[d]}:over60", sum(counts[_SWITCH_GOAL:])))
    names += [(f"{SWITCH_ETHP_PREFIX}{side}:{SWITCH_ETHP[frm]}:{SWITCH_ETHP_SESSION[ses]}:b{i}", n)
              for (frm, ses), counts in row.get("ethp") or [] for i, n in enumerate(counts) if n]
    return names


def _hold_names(holds: Any, cells: list) -> list[tuple[str, int]]:
    """A report's `holds` as [(day-counter name, n)], or ValueError. Absent: none. Exactly one pair per (trigger, rule),
    whole numbers in range, each pair's `under60` at most its `all`, and no more held switches than the report's
    `daily-hold` cells hold (a switch held by two rules at once counts under both, so the cap is per rule)."""
    if holds is None:
        return []
    if not isinstance(holds, list) or len(holds) != len(SWITCH_TRIGGER) * len(SWITCH_HOLD_WHY) * 2:
        raise ValueError("switches holds")
    vals = [_whole(v, MAX_SWITCH_COUNT) for v in holds]
    held = [0] * len(SWITCH_TRIGGER)
    route_i = _SWITCH_KEY.index("route") - 2          # the cell key has no day / client
    trig_i = _SWITCH_KEY.index("trig") - 2
    hold_route = SWITCH_ROUTE.index("daily-hold")
    for key, counts in cells:
        if key[route_i] == hold_route:
            held[key[trig_i]] += sum(counts)
    names = []
    for t, trig in enumerate(SWITCH_TRIGGER):
        for w, why in enumerate(SWITCH_HOLD_WHY):
            i = (t * len(SWITCH_HOLD_WHY) + w) * 2
            n_all, n_under = vals[i], vals[i + 1]
            if n_under > n_all or n_all > held[t]:
                raise ValueError("switches holds")
            if n_all:
                names.append((f"{SWITCH_HOLD_PREFIX}{trig}:{why}:all", n_all))
            if n_under:
                names.append((f"{SWITCH_HOLD_PREFIX}{trig}:{why}:under60", n_under))
    return names


def validate_switch_report(report: Any) -> dict[str, Any]:
    """A `kind: "switches"` report, or ValueError: page, client, kind and switches (any other key is ignored:
    _SWITCH_REPORT_REQUIRED)."""
    if not isinstance(report, dict) or not _SWITCH_REPORT_REQUIRED <= set(report):
        raise ValueError("switch report keys")
    page = report["page"]
    if not isinstance(page, str) or not _PAGE_RE.fullmatch(page):
        raise ValueError("page")
    client = report["client"]
    if not isinstance(client, str) or client not in CLIENTS:
        raise ValueError("client")
    return {"client": client, **validate_switches(report["switches"])}


def validate_ew_report(report: Any) -> dict[str, Any]:
    """A `kind: "ew"` report, or ValueError: page, client, kind and ew, and nothing else; every count a known
    `<tf>:<outcome>` with a whole number 1..MAX_EW_COUNT, all of them together at most MAX_SWITCH_TOTAL."""
    if not isinstance(report, dict) or set(report) != {"page", "client", "kind", "ew"}:
        raise ValueError("ew report keys")
    page, client = report["page"], report["client"]
    if not isinstance(page, str) or not _PAGE_RE.fullmatch(page):
        raise ValueError("page")
    if client not in CLIENTS:
        raise ValueError("client")
    ew = report["ew"]
    if not isinstance(ew, dict) or set(ew) != {"v", "counts"} or ew["v"] != EW_VERSION:
        raise ValueError("ew")
    counts = ew["counts"]
    if not isinstance(counts, dict) or not counts or len(counts) > len(EW_TFS) * len(EW_OUTCOMES):
        raise ValueError("ew counts")
    names = []
    for k, n in counts.items():
        tf, _, outcome = str(k).partition(":")
        if tf not in EW_TFS or outcome not in EW_OUTCOMES:
            raise ValueError("ew name")
        if type(n) is not int or not 1 <= n <= MAX_EW_COUNT:
            raise ValueError("ew count")
        names.append((f"{tf}:{outcome}", n))
    if sum(n for _, n in names) > MAX_SWITCH_TOTAL:
        raise ValueError("ew total")
    return {"client": client, "names": names}


def _rum_bucket_of(ms: int) -> int:
    """The bucket of a sample in the interactions report: the first edge it does not exceed (an edge is IN its bucket)."""
    b = 0
    while b < len(RUM_BUCKET_EDGES_MS) and ms > RUM_BUCKET_EDGES_MS[b]:
        b += 1
    return b


def validate_interactions(f: Any) -> dict[str, Any]:
    """The `interactions` field as {'env','build','cells','counters','loaf'}, or ValueError. Pure: no I/O. Every
    number a whole one in its range, every name an anchored match, and nothing else: there is nothing to clean."""
    if not isinstance(f, dict) or set(f) - {"buf"} != {"v", "env", "build", "cells", "counters", "loaf"}:
        raise ValueError("interactions keys")
    if type(f["v"]) is not int or f["v"] != RUM_VERSION:
        raise ValueError("interactions version")
    env = f["env"]
    if not isinstance(env, list) or len(env) != len(_RUM_ENV):
        raise ValueError("interactions env")
    env_t = tuple(_whole(v, size - 1) for v, size in zip(env, _RUM_ENV))
    build = f["build"]
    if not isinstance(build, str) or not _BUILD_RE.fullmatch(build):
        raise ValueError("interactions build")
    cells, counters = f["cells"], f["counters"]
    if not isinstance(cells, list) or len(cells) > RUM_MAX_CELLS:
        raise ValueError("interactions cells")
    if not isinstance(counters, list) or len(counters) != len(RUM_COUNTERS):
        raise ValueError("interactions counters")
    out, seen = [], set()
    for c in cells:
        if not isinstance(c, list) or len(c) != len(_RUM_DIMS) + _RUM_NB + 1:
            raise ValueError("interaction cell")
        key = tuple(_whole(v, size - 1) for v, size in zip(c, _RUM_DIMS))
        counts = [_whole(v, RUM_MAX_COUNT) for v in c[len(_RUM_DIMS):-1]]
        mx = _whole(c[-1], RUM_MAX_MS)
        if key in seen or not any(counts):
            raise ValueError("interaction cell twice or empty")
        top = max(i for i, n in enumerate(counts) if n)
        # the longest sample sits in the highest bucket counted (0 only when every sample was too fast to time)
        if (mx == 0 and top != 0) or (mx > 0 and _rum_bucket_of(mx) != top):
            raise ValueError("interaction cell max")
        seen.add(key)
        out.append((key, counts, mx))
    if sum(sum(counts) for _, counts, _ in out) > RUM_MAX_TOTAL:
        raise ValueError("interactions total")
    totals = [_whole(v, RUM_MAX_COUNT) for v in counters]
    loaf = f["loaf"]
    scripts = None
    if loaf is not None:
        if not isinstance(loaf, dict) or set(loaf) != {"s", "opt", "scripts"}:
            raise ValueError("loaf keys")
        draw, opt = _whole(loaf["s"], 99), _whole(loaf["opt"], 1)
        rows = loaf["scripts"]
        if not isinstance(rows, list) or len(rows) > RUM_MAX_SCRIPTS:
            raise ValueError("loaf scripts")
        found, seen_s = [], set()
        for r in rows:
            if not isinstance(r, list) or len(r) != 7:
                raise ValueError("loaf script")
            chunk, fn = r[0], r[1]
            if not isinstance(chunk, str) or not (chunk in RUM_CHUNK_BUCKETS or _CHUNK_RE.fullmatch(chunk)):
                raise ValueError("loaf chunk")
            if not isinstance(fn, str) or not _FN_RE.fullmatch(fn):
                raise ValueError("loaf fn")
            pos = _whole(r[2], RUM_MAX_POS)
            if chunk in RUM_CHUNK_BUCKETS and (fn or pos):
                raise ValueError("loaf bucket with a name")      # not one of our chunks: the page never names it
            n = _whole(r[3], RUM_MAX_COUNT)
            total, mx, forced = _whole(r[4], RUM_MAX_SCRIPT_MS), _whole(r[5], RUM_MAX_MS), _whole(r[6], RUM_MAX_SCRIPT_MS)
            if n < 1 or mx > total or forced > total or (chunk, fn, pos) in seen_s:
                raise ValueError("loaf script numbers")
            seen_s.add((chunk, fn, pos))
            found.append((chunk, fn, pos, n, total, mx, forced))
        scripts = {"draw": draw, "opt": opt, "scripts": found}
    buf: list[tuple[int, int, int]] = []
    if "buf" in f:
        rows_b = f["buf"]
        if not isinstance(rows_b, list) or not rows_b or len(rows_b) > len(RUM_TYPES) * len(RUM_BUFFER):
            raise ValueError("interactions buf")
        seen_b = set()
        for r in rows_b:
            if not isinstance(r, list) or len(r) != 3:
                raise ValueError("buf row")
            itype, outcome, n = _whole(r[0], len(RUM_TYPES) - 1), _whole(r[1], len(RUM_BUFFER) - 1), _whole(r[2], RUM_MAX_COUNT)
            if n < 1 or (itype, outcome) in seen_b:
                raise ValueError("buf row twice or empty")
            seen_b.add((itype, outcome))
            buf.append((itype, outcome, n))
    if not out and not any(totals) and not (scripts and scripts["scripts"]) and not buf:
        raise ValueError("interactions empty")
    return {"env": env_t, "build": build, "cells": out, "counters": totals, "loaf": scripts, "buf": buf}


def validate_interaction_report(report: Any) -> dict[str, Any]:
    """A `kind: "interactions"` report, or ValueError: page, client, kind and interactions, and nothing else."""
    if not isinstance(report, dict) or set(report) != {"page", "client", "kind", "interactions"}:
        raise ValueError("interaction report keys")
    page, client = report["page"], report["client"]
    if not isinstance(page, str) or not _PAGE_RE.fullmatch(page):
        raise ValueError("page")
    if not isinstance(client, str) or client not in CLIENTS:
        raise ValueError("client")
    return {"client": client, **validate_interactions(report["interactions"])}


def rum_detail_pct() -> int:
    """PERF_RUM_DETAIL_PCT: the share of pages (by their 0-99 draw) whose long-frame detail is kept. 25 when unset or
    unreadable; clamped to 0..100."""
    raw = (os.environ.get(RUM_DETAIL_FLAG) or "").strip()
    try:
        return max(0, min(100, int(raw))) if raw else RUM_DETAIL_DEFAULT_PCT
    except ValueError:
        return RUM_DETAIL_DEFAULT_PCT


_RUM_UPSERT = (
    f"INSERT INTO perf_interaction_days ({', '.join(_RUM_KEY)}, {', '.join(_RUM_B)}, max_ms, reports)"
    f" VALUES ({', '.join('?' * (len(_RUM_KEY) + _RUM_NB + 1))}, 1)"
    f" ON CONFLICT({', '.join(_RUM_KEY)}) DO UPDATE SET "
    + ", ".join(f"{b} = {b} + excluded.{b}" for b in _RUM_B)
    + ", max_ms = MAX(max_ms, excluded.max_ms), reports = reports + 1"
)
_LOAF_UPSERT = (
    "INSERT INTO perf_loaf_scripts (day, build, chunk, fn, pos, n, total_ms, max_ms, forced_ms, reports)"
    " VALUES (?,?,?,?,?,?,?,?,?,1) ON CONFLICT(day, build, chunk, fn, pos) DO UPDATE SET"
    " n = n + excluded.n, total_ms = total_ms + excluded.total_ms, max_ms = MAX(max_ms, excluded.max_ms),"
    " forced_ms = forced_ms + excluded.forced_ms, reports = reports + 1"
)
_RUM_WHERE = " AND ".join(f"{k}=?" for k in _RUM_KEY)
_LOAF_WHERE = "day=? AND build=? AND chunk=? AND fn=? AND pos=?"


def _new_rows(conn: sqlite3.Connection, table: str, where: str, keys: list[tuple]) -> int:
    """How many of `keys` have no row yet in `table` (`where` names the key columns)."""
    return sum(1 for k in keys if conn.execute(f"SELECT 1 FROM {table} WHERE {where}", k).fetchone() is None)


def _record_interactions(row: dict[str, Any], ip: str | None, now: float) -> dict[str, int]:
    """Merge one interactions report into its day under its own hourly quota and the global one; a report over a
    quota, or one that would open rows past the cells' ceiling, is dropped whole (detail past ITS ceiling: dropped)."""
    global _last_prune
    key, key_before = _rate_keys(ip, now)
    loaf = row["loaf"]
    keep_detail = bool(loaf and loaf["scripts"] and (loaf["opt"] == 1 or loaf["draw"] < rum_detail_pct()))
    with _report_lock() as locked:
        if not locked:
            return {"stored": 0, "dropped": 1, "invalid": 0}
        conn = _connect()
        try:
            hour_ago = now - 3600
            mine = conn.execute("SELECT COUNT(*) FROM perf_interaction_sends WHERE rate_key IN (?,?) AND created_at>?",
                                (key, key_before, hour_ago)).fetchone()[0]
            if mine >= INTERACTION_RATE_LIMIT:
                return {"stored": 0, "dropped": 1, "invalid": 0}
            total = conn.execute("SELECT COUNT(*) FROM perf_interaction_sends WHERE created_at>?", (hour_ago,)).fetchone()[0]
            if total >= GLOBAL_LIMIT_PER_HOUR:
                return {"stored": 0, "dropped": 1, "invalid": 0}
            day, client, build, env = switch_day(now), row["client"], row["build"], row["env"]
            cell_keys = [(day, client, *cell, *env, build) for cell, _, _ in row["cells"]]
            rows_now = conn.execute("SELECT COUNT(*) FROM perf_interaction_days").fetchone()[0]
            if rows_now + _new_rows(conn, "perf_interaction_days", _RUM_WHERE, cell_keys) > MAX_INTERACTION_ROWS:
                return {"stored": 0, "dropped": 1, "invalid": 0}
            if keep_detail:
                script_keys = [(day, build, s[0], s[1], s[2]) for s in loaf["scripts"]]
                loaf_now = conn.execute("SELECT COUNT(*) FROM perf_loaf_scripts").fetchone()[0]
                if loaf_now + _new_rows(conn, "perf_loaf_scripts", _LOAF_WHERE, script_keys) > MAX_LOAF_ROWS:
                    keep_detail = False
            with conn:
                conn.execute("DELETE FROM perf_interaction_sends WHERE created_at <= ?", (hour_ago,))
                conn.execute("INSERT INTO perf_interaction_sends (created_at, rate_key) VALUES (?,?)", (now, key))
                for k, (_, counts, mx) in zip(cell_keys, row["cells"]):
                    conn.execute(_RUM_UPSERT, (*k, *counts, mx))
                if keep_detail:
                    conn.executemany(_LOAF_UPSERT, [(day, build, *s) for s in loaf["scripts"]])
                names = [(f"rum:{name}", n) for name, n in zip(RUM_COUNTERS, row["counters"]) if n]
                if loaf and loaf["scripts"] and not keep_detail:
                    names.append(("rum:detail-skipped", 1))
                buf_prefix = BUFFER_RIG_PREFIX if env[4] & _RIG_BIT else BUFFER_PREFIX
                names.extend((f"{buf_prefix}{RUM_TYPES[t]}:{RUM_BUFFER[o]}", n) for t, o, n in row["buf"])
                if names:
                    conn.executemany(
                        "INSERT INTO perf_switch_counters (day, client, name, n) VALUES (?,?,?,?)"
                        " ON CONFLICT(day, client, name) DO UPDATE SET n = n + excluded.n",
                        [(day, client, name, n) for name, n in names])
                if now - _last_prune > PRUNE_EVERY_S:
                    _prune(conn, now)
                    _last_prune = now
            return {"stored": 1, "dropped": 0, "invalid": 0}
        finally:
            conn.close()


def _record_ew(row: dict[str, Any], ip: str | None, now: float, authed: bool = False) -> dict[str, int]:
    """Add one shadow report's counts to its day, under the switch reports' quotas (one send, `held` = its counts).
    `authed`: the report came with a valid member session (the router decides); only those count toward the gate."""
    held = sum(n for _, n in row["names"])
    prefix = EW_AUTHED_PREFIX if authed else EW_ANON_PREFIX
    key, key_before = _rate_keys(ip, now)
    with _report_lock() as locked:
        if not locked:
            return {"stored": 0, "dropped": 1, "invalid": 0}
        conn = _connect()
        try:
            hour_ago = now - 3600
            mine, mine_held = conn.execute(
                "SELECT COUNT(*), COALESCE(SUM(switches), 0) FROM perf_switch_sends WHERE rate_key IN (?,?) AND created_at>?",
                (key, key_before, hour_ago)).fetchone()
            if mine >= SWITCH_RATE_LIMIT or mine_held + held > SWITCH_TOTAL_PER_HOUR:
                return {"stored": 0, "dropped": 1, "invalid": 0}
            day, client = switch_day(now), row["client"]
            with conn:
                conn.execute("INSERT INTO perf_switch_sends (created_at, rate_key, switches) VALUES (?,?,?)", (now, key, held))
                conn.executemany(
                    "INSERT INTO perf_switch_counters (day, client, name, n) VALUES (?,?,?,?)"
                    " ON CONFLICT(day, client, name) DO UPDATE SET n = n + excluded.n",
                    [(day, client, prefix + name, n) for name, n in row["names"]])
            return {"stored": 1, "dropped": 0, "invalid": 0}
        finally:
            conn.close()


def ew_summary(days: int = 7, now: float | None = None) -> list[dict[str, Any]]:
    """Per ET day: every `<tf>:<outcome>` shadow count, and the day's checks, clean share and difference total."""
    now = time.time() if now is None else now
    first = switch_day(now - (max(1, days) - 1) * 86400)
    conn = _connect()
    try:
        rows = conn.execute("SELECT day, name, SUM(n) FROM perf_switch_counters WHERE day >= ?"
                            " AND (name LIKE 'ew:%' OR name LIKE 'ewanon:%')"
                            " GROUP BY day, name ORDER BY day DESC, name", (first,)).fetchall()
    finally:
        conn.close()
    out: dict[str, dict[str, Any]] = {}
    for day, name, n in rows:
        d = out.setdefault(day, {"day": day, "counts": {}, "unauthenticated": {}})
        if name.startswith(EW_AUTHED_PREFIX):
            d["counts"][name[len(EW_AUTHED_PREFIX):]] = n
        else:
            d["unauthenticated"][name[len(EW_ANON_PREFIX):]] = n
    for d in out.values():
        c = d["counts"]
        compared = sum(n for k, n in c.items() if k.split(":")[1] in ("ok", "mismatch", "missing", "extra"))
        ok = sum(n for k, n in c.items() if k.endswith(":ok"))
        d["compared"] = compared
        d["differences"] = compared - ok
        d["clean_pct"] = round(100.0 * ok / compared, 2) if compared else None
    return sorted(out.values(), key=lambda d: d["day"], reverse=True)


def report_kind(report: Any) -> str:
    """'load' (no `kind`: every page-load report) or 'switches'; ValueError for anything else."""
    if not isinstance(report, dict):
        raise ValueError("not an object")
    kind = report.get("kind", "load")
    if not isinstance(kind, str) or kind not in KINDS:
        raise ValueError("kind")
    return kind


def switch_day(now: float) -> str:
    """The ET calendar day a report is merged under (when it ARRIVED: a session's switches land on its day)."""
    return datetime.fromtimestamp(now, _ET).strftime("%Y-%m-%d")


def country_from(header: str | None) -> str:
    v = (header or "").strip().upper()
    return v if _COUNTRY_RE.fullmatch(v) else ""


def region_of(header: str | None) -> str:
    """The coarse region (REGIONS) of a CF-IPCountry header: never the country itself."""
    c = country_from(header)
    return _REGION_OF.get(c, "OTHER") if c else "UNKNOWN"


def _rate_keys(ip: str | None, now: float) -> tuple[str, str]:
    """A sender for the hourly quotas: (under this clock hour's key, under the hour before's). New rows are written
    under the first; a count looks for both, so the quota holds over any 60 minutes, across the clock hour too. After a
    restart the keys are new and the quota starts again: a sender may send up to its limit once more that hour."""
    hour = int(now // 3600)
    return _mac(_key("hour", hour), ip, 24), _mac(_key("hour", hour - 1), ip, 24)


def _sender_key(ip: str | None, day: str) -> str:
    """A sender, for ONE ET day's distinct count: an HMAC under that day's in-memory key. It joins nothing across days,
    and nothing at all once the key is forgotten."""
    return _mac(_key("day", day), ip, 16)


def _delete_outlived(conn: sqlite3.Connection, now: float) -> dict[str, int]:
    """Delete every row whose use is over: quota rows an hour old, sender rows of an earlier ET day (their counts stay
    in the day's row). How many of each."""
    return {
        "load_sends": conn.execute("DELETE FROM perf_load_sends WHERE created_at <= ?", (now - 3600,)).rowcount,
        "switch_sends": conn.execute("DELETE FROM perf_switch_sends WHERE created_at <= ?", (now - 3600,)).rowcount,
        "senders": conn.execute("DELETE FROM perf_switch_senders WHERE day < ?", (switch_day(now),)).rowcount
                   + conn.execute("DELETE FROM perf_region_senders WHERE day < ?", (switch_day(now),)).rowcount,
        "interaction_sends": conn.execute("DELETE FROM perf_interaction_sends WHERE created_at <= ?", (now - 3600,)).rowcount,
    }


def _prune(conn: sqlite3.Connection, now: float) -> None:
    conn.execute("DELETE FROM perf_loads WHERE created_at < ?", (now - RETENTION_DAYS * 86400,))
    first = switch_day(now - SWITCH_RETENTION_DAYS * 86400)
    conn.execute("DELETE FROM perf_switch_days WHERE day < ?", (first,))
    conn.execute("DELETE FROM perf_switch_counters WHERE day < ?", (first,))
    rum_first = switch_day(now - INTERACTION_RETENTION_DAYS * 86400)
    conn.execute("DELETE FROM perf_interaction_days WHERE day < ?", (rum_first,))
    conn.execute("DELETE FROM perf_loaf_scripts WHERE day < ?", (rum_first,))
    _delete_outlived(conn, now)


def housekeep(now: float | None = None) -> dict[str, int]:
    """Delete what has outlived its use and forget the keys of past periods, whether or not a report arrives. Called by
    the admin read and by the timer (`startup`). No store yet: nothing to do, and none is made."""
    now = time.time() if now is None else now
    _forget_keys(now)
    # (while the one-time rebuild has the store this does not wait for it either: the next beat deletes)
    if _migrating.is_set() or not os.path.exists(_db_path()):
        return {"load_sends": 0, "switch_sends": 0, "senders": 0, "interaction_sends": 0}
    with _lock:
        conn = _connect()
        try:
            with conn:
                return _delete_outlived(conn, now)
        finally:
            conn.close()


HOUSEKEEP_EVERY_S = 600
#: Set to "1" and `startup()` starts nothing, on any service.
HOUSEKEEPING_SWITCH = "PERF_BEACON_HOUSEKEEPING_DISABLED"
#: ⛔ OFF RAILWAY THE HOUSEKEEPING IS OPT-IN. The app's lifespan calls `startup()`, and a test that runs the real lifespan
#: (or a laptop's dev server) must not leave a thread that deletes from, blanks or rebuilds whatever store the environment
#: points at (`/data` on a developer PC can be a real one). So it starts on a Railway service (RAILWAY_SERVICE_NAME, set
#: by Railway on every deployed service) or when this is "1"; never off Railway otherwise. (Not the root conftest's job:
#: it is self-protected, tools/agent_ci_required.py.)
HOUSEKEEPING_OPT_IN = "PERF_BEACON_HOUSEKEEPING_ENABLED"


def _housekeeping_wanted() -> bool:
    if os.environ.get(HOUSEKEEPING_SWITCH) == "1":
        return False
    return bool((os.environ.get("RAILWAY_SERVICE_NAME") or "").strip()) or os.environ.get(HOUSEKEEPING_OPT_IN) == "1"
_housekeeper: threading.Thread | None = None
_housekeeper_stop = threading.Event()
_boot_done = threading.Event()       # set once the thread's start-of-process work is done


#: The background lane's name for the one-time rebuild (api/services/bg_lane.py: after the boot settles, one sweep at a time).
LANE = "perf-beacon-migrate"
#: A rebuild writes a whole copy of the store to the temp directory and then through the write-ahead log on the store's
#: own volume: about twice the file at its peak. It is not started with less than this many times the file free in
#: EVERY place it may write (this volume has filled before).
REBUILD_FREE_FACTOR = 3
_OLDER_INDEX = "ix_perf_loads_rate"


def _free_bytes(directory: str) -> int:
    return shutil.disk_usage(directory).free


def _temp_dirs() -> list[str]:
    """Every directory the rebuild's temporary copy may land in, that exists. ⛔ NOT JUST PYTHON'S. SQLite picks its temp
    directory in its own order (SQLITE_TMPDIR, TMPDIR, /var/tmp, /tmp ...), Python's `tempfile` in another, and which
    one a given build uses is not worth guessing: every candidate is asked, and the least free decides."""
    out: list[str] = []
    seen: set[str] = set()
    for d in (os.environ.get("SQLITE_TMPDIR"), os.environ.get("TMPDIR"), "/var/tmp", "/tmp", tempfile.gettempdir()):
        if not d or not os.path.isdir(d):
            continue
        key = os.path.normcase(os.path.abspath(d))
        if key not in seen:
            seen.add(key)
            out.append(d)
    return out


def _room_to_rebuild(path: str) -> tuple[bool, int, int]:
    """(is there room, the store's bytes, the least free bytes over every place a rebuild may write: the store's own
    volume and each candidate temp directory)."""
    size = sum(os.path.getsize(p) for p in (path, path + "-wal") if os.path.exists(p))
    free = min([_free_bytes(os.path.dirname(path) or ".")] + [_free_bytes(d) for d in _temp_dirs()])
    return free >= REBUILD_FREE_FACTOR * size, size, free


def _rebuild(conn: sqlite3.Connection) -> None:
    """Rewrite the whole file and empty its write-ahead log, so nothing an older build left in its pages survives.
    Its temporary copy goes to DISK whatever this build or this connection defaults to: a copy of the whole store in
    memory is RAM the pod does not have to spare, and nothing the space check above could see."""
    conn.execute("PRAGMA temp_store=FILE")
    conn.execute("VACUUM")
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")


def _has_older_index(conn: sqlite3.Connection) -> bool:
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?", (_OLDER_INDEX,)).fetchone() is not None


def rebuild_pending() -> bool:
    """Is this a store an older build wrote that has NOT yet been rebuilt? (Its marker, the older build's index, is
    still there.) False when there is no store."""
    path = _db_path()
    if not os.path.exists(path):
        return False
    conn = sqlite3.connect(path, timeout=2.0)
    try:
        return _has_older_index(conn)
    finally:
        conn.close()


def migrate() -> int:
    """Blank every `perf_loads.rate_key` an older build stored (a SHA-256 of the IP under a constant in the public repo,
    kept 30 days), then REBUILD the file so the old values leave its pages and its write-ahead log, not only its rows.
    Idempotent: a second run finds nothing. Returns how many rows it blanked; no store, nothing to do.

    Two steps, on purpose:
      1. THE BLANKING, at once and whatever becomes of step 2: one UPDATE.
      2. THE REBUILD, only when it is safe, and again at every start until it has SUCCEEDED. What says "not yet" is
         the older build's index: it is dropped only after the rebuild, never with the blanking (it holds no key once
         the rows are blank). No room on the disk (`_room_to_rebuild`), or the rebuild failing: it stays, and the next
         start tries again.
    ⛔ THE REBUILD DOES NOT DEPEND ON A ROW BEING BLANKED. An older build pruned rows (30-day retention, the row ceiling)
    without zeroing them, so their keys sit in the file's FREE space with no row holding them; a store whose keyed rows
    were all pruned has nothing to blank and everything to rebuild.
    ⛔ NOBODY WAITS FOR IT. While it runs, a report is dropped (`_report_lock`) and the housekeeping beat skips: the
    lock it holds is never something a request thread queues on."""
    path = _db_path()
    if not os.path.exists(path):
        return 0
    _migrating.set()
    try:
        with _lock:
            conn = _connect()
            try:
                with conn:
                    n = conn.execute("UPDATE perf_loads SET rate_key='' WHERE rate_key<>''").rowcount
                if _has_older_index(conn):
                    ok, size, free = _room_to_rebuild(path)
                    if not ok:
                        print(f"[perf-beacon] rebuild SKIPPED: the store is {size} bytes and {free} are free where it would "
                              f"be rebuilt (needs {REBUILD_FREE_FACTOR}x); it is tried again at the next start")
                    else:
                        try:
                            _rebuild(conn)
                            with conn:
                                conn.execute(f"DROP INDEX IF EXISTS {_OLDER_INDEX}")      # the marker goes only now
                        except sqlite3.Error as e:
                            print(f"[perf-beacon] rebuild FAILED ({type(e).__name__}); it is tried again at the next start")
                return n
            finally:
                conn.close()
    finally:
        _migrating.clear()


def _wait_for_the_boot_to_settle(stop: threading.Event | None) -> bool:
    """Wait out the background lane's settle window (BG_LANE_SETTLE_S after the process started; nothing to wait for
    where the lane is not active). With `stop`, wakes at once when it is set. False: told to stop meanwhile."""
    while bg_lane.enabled():
        rem = bg_lane.settle_remaining()
        if rem <= 0:
            break
        nap = min(rem, bg_lane.SETTLE_POLL_S)
        if stop is None:
            time.sleep(nap)
        elif stop.wait(nap):
            return False
    return stop is None or not stop.is_set()


def _at_boot(stop: threading.Event | None = None) -> None:
    """What the housekeeping thread does once, before its first beat: the cheap deletes at once; then the one-time
    rebuild of an older build's store, NOT in the boot: after the lane's settle window and as one turn of the lane
    (the minutes after a deploy belong to the members' reloading tabs)."""
    housekeep()
    if not _wait_for_the_boot_to_settle(stop):
        return
    with bg_lane.turn(LANE):
        n = migrate()
    print(f"[perf-beacon] blanked {n} stored rate key(s); rebuild {'still pending' if rebuild_pending() else 'not pending'}")


def _housekeeping(every_s: float, stop: threading.Event) -> None:
    try:
        _at_boot(stop)
    except Exception as e:          # a measurement's housekeeping never takes the process down
        print(f"[perf-beacon] startup housekeeping failed (non-fatal): {type(e).__name__}")
    _boot_done.set()
    while not stop.wait(every_s):
        try:
            housekeep()
        except Exception as e:
            print(f"[perf-beacon] housekeeping failed (non-fatal): {type(e).__name__}")
        # (2026-12-12) the daily field digest of the days that are over (CHART_FIELD_DIGEST_ENABLED: off; reads this store)
        try:
            from api.services import chart_field_digest
            chart_field_digest.step()
        except Exception as e:
            print(f"[perf-beacon] field digest failed (non-fatal): {type(e).__name__}")


def startup(every_s: float = HOUSEKEEP_EVERY_S) -> bool:
    """Start this process's ONE housekeeping thread (api/main.py's lifespan calls it, and stops it with `shutdown`): a
    daemon that does the start-of-process work off the boot path, then `housekeep()` every `every_s`. True when this
    call started it; False when one is running, when PERF_BEACON_HOUSEKEEPING_DISABLED=1 says not to, or off a Railway
    service without PERF_BEACON_HOUSEKEEPING_ENABLED=1 (see HOUSEKEEPING_OPT_IN)."""
    global _housekeeper, _housekeeper_stop
    if not _housekeeping_wanted():
        return False
    with _keys_lock:
        if _housekeeper is not None and _housekeeper.is_alive():
            return False
        _housekeeper_stop = threading.Event()       # this thread's own: a stop meant for an earlier one is not its
        _boot_done.clear()
        _housekeeper = threading.Thread(target=_housekeeping, args=(every_s, _housekeeper_stop),
                                        name="perf-beacon-housekeeping", daemon=True)
        _housekeeper.start()
        return True


def shutdown(wait_s: float = 2.0) -> None:
    """Stop the housekeeping thread (the lifespan's shutdown half calls it). It wakes at once from its beat and from the
    settle wait; one in the middle of a delete or the rebuild finishes that first, and this waits at most `wait_s` for
    it (it is a daemon: the process never waits for it to exit)."""
    global _housekeeper
    t = _housekeeper
    _housekeeper_stop.set()
    if t is not None:
        t.join(timeout=wait_s)
    _housekeeper = None


_SWITCH_UPSERT = (
    f"INSERT INTO perf_switch_days ({', '.join(_SWITCH_KEY)}, {', '.join(_SWITCH_B)}, reports, reports_all_under)"
    f" VALUES ({', '.join('?' * (len(_SWITCH_KEY) + _SWITCH_NB))}, 1, ?)"
    f" ON CONFLICT({', '.join(_SWITCH_KEY)}) DO UPDATE SET "
    + ", ".join(f"{b} = {b} + excluded.{b}" for b in _SWITCH_B)
    + ", reports = reports + 1, reports_all_under = reports_all_under + excluded.reports_all_under"
)


_SWITCH_CELL_WHERE = " AND ".join(f"{k}=?" for k in _SWITCH_KEY)


def _record_switches(row: dict[str, Any], ip: str | None, now: float, region: str = "UNKNOWN") -> dict[str, int]:
    """Merge one switches report into its day. Its own hourly quota per IP hash (reports, and the switches they hold
    together), and the global one. A report over a quota is dropped whole, never trimmed. A member's report also adds
    its switches under and over GOAL_MS to its region's day counters; a rig report (`rig`) goes ONLY to the
    SWITCH_RIG_PREFIX counters."""
    global _last_prune
    held = sum(sum(counts) for _, counts in row["cells"])
    key, key_before = _rate_keys(ip, now)
    with _report_lock() as locked:
        if not locked:
            return {"stored": 0, "dropped": 1, "invalid": 0}      # the one-time rebuild has the store
        conn = _connect()
        try:
            hour_ago = now - 3600
            mine, mine_held = conn.execute(
                "SELECT COUNT(*), COALESCE(SUM(switches), 0) FROM perf_switch_sends WHERE rate_key IN (?,?) AND created_at>?",
                (key, key_before, hour_ago)).fetchone()
            if mine >= SWITCH_RATE_LIMIT or mine_held + held > SWITCH_TOTAL_PER_HOUR:
                return {"stored": 0, "dropped": 1, "invalid": 0}
            total = conn.execute("SELECT COUNT(*) FROM perf_switch_sends WHERE created_at>?", (hour_ago,)).fetchone()[0]
            if total >= GLOBAL_LIMIT_PER_HOUR:
                return {"stored": 0, "dropped": 1, "invalid": 0}
            day, client = switch_day(now), row["client"]
            sender = _sender_key(ip, day)
            with conn:
                conn.execute("DELETE FROM perf_switch_sends WHERE created_at <= ?", (hour_ago,))
                conn.execute("INSERT INTO perf_switch_sends (created_at, rate_key, switches) VALUES (?,?,?)", (now, key, held))
                if row["rig"]:
                    hist = [sum(c[i] for _, c in row["cells"]) for i in range(_SWITCH_NB)]
                    names = [(f"{SWITCH_RIG_PREFIX}b{i}", n) for i, n in enumerate(hist) if n]
                    names.append((f"{SWITCH_RIG_PREFIX}reports", 1))
                    names.extend((f"{SWITCH_RIG_PREFIX}{name}", n) for name, n in zip(SWITCH_COUNTERS, row["counters"]) if n)
                    names.extend(_ds_names(row.get("ds") or [], SWITCH_DS_RIG_PREFIX))
                    names.extend(_split_names(row.get("scr") or [], SWITCH_SCREEN_RIG_PREFIX, SWITCH_SCREEN))
                    names.extend((f"{SWITCH_RIG_PREFIX}{name}", n) for name, n in row.get("holds", []))
                    conn.executemany(
                        "INSERT INTO perf_switch_counters (day, client, name, n) VALUES (?,?,?,?)"
                        " ON CONFLICT(day, client, name) DO UPDATE SET n = n + excluded.n",
                        [(day, client, name, n) for name, n in names])
                    return {"stored": 1, "dropped": 0, "invalid": 0}
                under = sum(sum(c[:_SWITCH_GOAL]) for _, c in row["cells"])
                first_in_region = conn.execute("INSERT OR IGNORE INTO perf_region_senders (day, region, sender) VALUES (?,?,?)",
                                               (day, region, sender)).rowcount
                for name, n in ((f"{REGION_PREFIX}{region}:under60", under), (f"{REGION_PREFIX}{region}:over60", held - under),
                                (f"{REGION_PREFIX}{region}:reports", 1), (f"{REGION_PREFIX}{region}:senders", first_in_region)):
                    if n:
                        conn.execute("INSERT INTO perf_switch_counters (day, client, name, n) VALUES (?,?,?,?)"
                                     " ON CONFLICT(day, client, name) DO UPDATE SET n = n + excluded.n", (day, client, name, n))
                for cell, counts in row["cells"]:
                    all_under = 0 if any(counts[_SWITCH_UNDER:]) else 1
                    conn.execute(_SWITCH_UPSERT, (day, client, *cell, *counts, all_under))
                    # this sender's first report into this cell today: one more distinct sender
                    first = conn.execute(
                        f"INSERT OR IGNORE INTO perf_switch_senders ({', '.join(_SWITCH_KEY)}, sender)"
                        f" VALUES ({', '.join('?' * (len(_SWITCH_KEY) + 1))})", (day, client, *cell, sender)).rowcount
                    if first:
                        conn.execute(f"UPDATE perf_switch_days SET senders = senders + 1 WHERE {_SWITCH_CELL_WHERE}",
                                     (day, client, *cell))
                conn.executemany(
                    "INSERT INTO perf_switch_counters (day, client, name, n) VALUES (?,?,?,?)"
                    " ON CONFLICT(day, client, name) DO UPDATE SET n = n + excluded.n",
                    [(day, client, name, n) for name, n in [*zip(SWITCH_COUNTERS, row["counters"]), *row.get("holds", [])] if n]
                    + [(day, client, name, n) for name, n in _ds_names(row.get("ds") or [], SWITCH_DS_PREFIX)]
                    + [(day, client, name, n) for name, n in _split_names(row.get("scr") or [], SWITCH_SCREEN_PREFIX, SWITCH_SCREEN)]
                    + [(day, client, name, n) for name, n in _split_names(row.get("rest") or [], SWITCH_REST_PREFIX, SWITCH_REST)]
                    + [(day, client, name, n) for name, n in _eth_names(row)]
                    + [(day, client, name, n) for name, n in _live_names(row.get("live") or [])])
                if now - _last_prune > PRUNE_EVERY_S:
                    _prune(conn, now)
                    _last_prune = now
            return {"stored": 1, "dropped": 0, "invalid": 0}
        finally:
            conn.close()


def record(report: Any, *, ip: str | None, country_header: str | None, now: float | None = None,
           authed: bool = False) -> dict[str, int]:
    """Store one report: a page load, or the chart-switch counts (`kind`). {'stored','dropped','invalid'};
    never raises for bad input."""
    global _last_prune
    now = time.time() if now is None else now
    try:
        kind = report_kind(report)
        row = (validate_switch_report(report) if kind == "switches" else validate_ew_report(report) if kind == "ew"
               else validate_interaction_report(report) if kind == "interactions" else validate(report))
    except ValueError:
        return {"stored": 0, "dropped": 0, "invalid": 1}
    _forget_keys(now)
    if kind == "switches":
        return _record_switches(row, ip, now, region_of(country_header))
    if kind == "ew":
        return _record_ew(row, ip, now, authed=authed)
    if kind == "interactions":
        return _record_interactions(row, ip, now)
    key, key_before = _rate_keys(ip, now)
    with _report_lock() as locked:
        if not locked:
            return {"stored": 0, "dropped": 1, "invalid": 0}      # the one-time rebuild has the store
        conn = _connect()
        try:
            hour_ago = now - 3600
            mine = conn.execute("SELECT COUNT(*) FROM perf_load_sends WHERE rate_key IN (?,?) AND created_at>?",
                                (key, key_before, hour_ago)).fetchone()[0]
            if mine >= RATE_LIMIT:
                return {"stored": 0, "dropped": 1, "invalid": 0}
            total = conn.execute("SELECT COUNT(*) FROM perf_loads WHERE created_at>?", (hour_ago,)).fetchone()[0]
            if total >= GLOBAL_LIMIT_PER_HOUR:
                return {"stored": 0, "dropped": 1, "invalid": 0}
            with conn:
                # the quota's own table: a time and the hour's key, deleted once an hour old
                conn.execute("DELETE FROM perf_load_sends WHERE created_at <= ?", (hour_ago,))
                conn.execute("INSERT INTO perf_load_sends (created_at, rate_key) VALUES (?,?)", (now, key))
                # ⛔ the page-load row itself holds NO key: `rate_key` stays in the table only because older stores
                # have the column (NOT NULL), and it is always written empty
                cur = conn.execute(
                    f"INSERT INTO perf_loads (created_at,page,client,country,{','.join(TIMINGS)},long_tasks,rate_key,form)"
                    f" VALUES (?,?,?,?,{','.join('?' * len(TIMINGS))},?,'',?)",
                    (now, row["page"], row["client"], country_from(country_header), *(row[k] for k in TIMINGS),
                     row["long_tasks"], row.get("form", "")))
                load_id = cur.lastrowid
                conn.executemany("INSERT INTO perf_api (load_id,route,ms,ok) VALUES (?,?,?,?)",
                                 [(load_id, r, ms, ok) for r, ms, ok in row["api"]])
                over = conn.execute("SELECT COUNT(*) FROM perf_loads").fetchone()[0] - MAX_LOADS
                if over > 0:
                    conn.execute("DELETE FROM perf_loads WHERE id IN (SELECT id FROM perf_loads ORDER BY id LIMIT ?)", (over,))
                if now - _last_prune > PRUNE_EVERY_S:
                    _prune(conn, now)
                    _last_prune = now
            return {"stored": 1, "dropped": 0, "invalid": 0}
        finally:
            conn.close()


def _pct(values: list[int], p: float) -> int | None:
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    k = max(0, min(len(vals) - 1, math.ceil(p / 100 * len(vals)) - 1))
    return vals[k]


def summary(hours: int = 24, now: float | None = None) -> dict[str, Any]:
    """Per page and client: count and p50/p75/p95 of each timing; per API route: count, p50, p95, failure share;
    per country: count and p75 lcp. The admin read of 10.1."""
    now = time.time() if now is None else now
    since = now - hours * 3600
    conn = _connect()
    try:
        loads = conn.execute(
            f"SELECT page, client, country, form, {', '.join(TIMINGS)} FROM perf_loads WHERE created_at > ?",
            (since,)).fetchall()
        api = conn.execute(
            "SELECT a.route, a.ms, a.ok FROM perf_api a JOIN perf_loads l ON l.id = a.load_id WHERE l.created_at > ?",
            (since,)).fetchall()
    finally:
        conn.close()
    pages: dict[tuple[str, str], list] = {}
    countries: dict[str, list] = {}
    forms: dict[tuple[str, str], list] = {}
    for page, client, country, form, *t in loads:
        pages.setdefault((page, client), []).append(t)
        countries.setdefault(country or "??", []).append(t[2])
        forms.setdefault((client, form or "unknown"), []).append(t[2])
    page_rows = []
    for (page, client), rows in sorted(pages.items(), key=lambda kv: -len(kv[1])):
        entry: dict[str, Any] = {"page": page, "client": client, "loads": len(rows)}
        for i, name in enumerate(TIMINGS):
            col = [r[i] for r in rows]
            entry[name] = {"p50": _pct(col, 50), "p75": _pct(col, 75), "p95": _pct(col, 95)}
        page_rows.append(entry)
    routes: dict[str, list] = {}
    for route, ms, ok in api:
        routes.setdefault(route, []).append((ms, ok))
    api_rows = sorted(
        ({"route": r, "calls": len(v), "p50": _pct([m for m, _ in v], 50), "p95": _pct([m for m, _ in v], 95),
          "failed_pct": round(100 * sum(1 for _, ok in v if not ok) / len(v), 1)} for r, v in routes.items()),
        key=lambda x: -(x["p95"] or 0))
    country_rows = sorted(({"country": c, "loads": len(v), "lcp_p75": _pct(v, 75)} for c, v in countries.items()),
                          key=lambda x: -x["loads"])
    form_rows = sorted(({"client": c, "form": f, "loads": len(v), "lcp_p75": _pct(v, 75)} for (c, f), v in forms.items()),
                       key=lambda x: -x["loads"])
    return {"hours": hours, "loads": len(loads), "pages": page_rows, "api": api_rows, "countries": country_rows,
            "forms": form_rows}


#: What the read's names mean, and what it does NOT hold. Fixed text: nothing here comes from a report.
#: What the reads' `screens` rows mean. Fixed text: nothing here comes from a report.
SCREENS_LEGEND = (
    "(2026-12-29 onward) members' switches per ET day x client x the screen the press was made on (`screens_rig`: the "
    "rig's): charts = the /charts board, screener = the /screener boards, themes = a row of the Themes widget, "
    "terminal, popup = the ticker popup on any page, dark-pool, review = the screener's Review charts, research, "
    "breadth = the breadth drill, other = any other page. The same samples as the cells, split another way: a screen is "
    "not crossed with trigger, timeframe class or route. Only what reports NAMED is here: a page from before sends no "
    "screen, and its switches are the day's histogram less these rows (the daily digest names that rest `unknown`). "
    "under_60 counts samples UNDER 60 ms, as everywhere in this read.")

SWITCH_LEGEND: dict[str, Any] = {
    "screens": SCREENS_LEGEND,
    "holds_by_day": "(2026-12-09) the members' daily-hold switches per ET day by trigger and the rule that held them: "
                    "promote (the set not in memory yet), deep-uncounted (rows not countable, the deep history due, the "
                    "device copy not painting), deep-device (the deep history due, no answered rows covering the view, the "
                    "device copy not painting), deep-short (the same, the device copy painting but short of the view). "
                    "`all` and `under60` (samples UNDER 60 ms). A switch held by two charts for two rules counts under both. "
                    "Pages from before 2026-12-09 send none.",
    "sample": "ms from the time of the input event in flight when the board switched the symbol to the first animation "
              "frame after every chart of the linked group had drawn it. Not in it: the rest of that frame, the "
              "compositor, vsync, the display (about one refresh interval more).",
    "tf": {
        "intraday-1m": "the group's finest chart is on 1 minute",
        "intraday-other": "its finest chart is on another count of minutes (5m to 4h, custom ones included)",
        "daily-plus": "every chart of the group is on D, W, M or a multiple",
    },
    "trigger": {
        "list-key": "ArrowUp, ArrowDown or Space outside a text field: walking a list",
        "click": "any pointer event that changed the symbol: a list row, an alert row, a menu, a badge on the chart. "
                 "It is NOT only lists; do not read its share as list behaviour",
        "typed": "a key pressed in a text field (the Enter of a typed ticker), or the chart header's search, a picked "
                 "result included",
        "other": "any other input event (a hotkey outside a text field)",
        "tf": "(2026-12-09 onward) a timeframe button or menu choice on one chart: press to the first frame after that "
              "chart drew the timeframe pressed WITH bars. One chart, not a linked group; the symbol is unchanged",
        "range": "(2026-12-09 onward) a range button on one chart (3M ... Origin): press to the first frame after the "
                 "chart's view moved; an Origin that loads history first counts its wait. The symbol is unchanged",
    },
    "route": {
        "other": "nothing reported how the charts were shown",
        "decision": "decided in the press: every chart could show it at once, one synchronous render",
        "now": "not decided in the press, but every chart held its rows (at most the wait for its panes' columns)",
        "deferred": "held first by the burst rule (a press inside a run of presses), then shown as `now`",
        "daily-hold": "a D/W/M chart had to promote or join its set first",
        "prepare": "an intraday chart had to wait for its rows (the server, the lake or the device)",
    },
    "counters": {
        "superseded": "switches the next press on the same group replaced before their frame; a held arrow makes many",
        "abandoned": "switches still waiting when the page was hidden",
        "unpressed": "the symbol changed with no input event in flight (a link, a layout restore, a list that sets it "
                     "from an effect): not timed. It should stay near zero for list presses",
        "untracked": "a chart of the group had no paint identity, so its draw could not be seen",
        "unclocked": "the press or the sample had no usable time (under 0 or over 60 s)",
        "overflow": f"past the page's own caps ({MAX_SWITCH_CELLS} combinations or {MAX_SWITCH_TOTAL:,} samples between two sends)",
        "released": "the symbol was switched while a key's release was the event in flight: never timed (the sample would "
                    "start when the key was let go). Nothing does this today; anything above zero is a new key-up handler "
                    "that switches a symbol",
    },
    "senders": "distinct senders that added to the cell that day. One sender behind most of a cell's switches is one "
               "page, not the membership. Counted with a key held only in the server's memory for that day, so a "
               "restart of the server mid-day, or a second server process, counts a returning sender again: exact "
               "within one process between restarts, and an upper bound across restarts and processes.",
    "ds": "(2026-12-08 onward) the same switches split by the device store's state for the group's finest chart, per ET "
          "day x client x timeframe class x ds (SWITCH_DS): `off:<why>` (killed, stored-0, stored-other, rollout, metered, "
          "no-media, media-pointer, media-hover, media-width: a mouse in a window under 1025 CSS px, media), no-worker, "
          "no-opfs, no-quota (the pack not held for want of room), starting (no facts yet), seeding (the pack not held "
          "yet), gap (held, the minute feed has a regular-session hole today), ready, unserved, held:no-room (2026-12-12 "
          "onward: held, but a 'no room' stands for it, so its next build cannot land), held:expired (2026-12-29 onward: "
          "held, but past the sessions it may answer for, so every read goes to the server until the night's build "
          "lands: a returning browser's first minutes of a day; before that date such a switch read `ready`), unknown (a "
          "page from before it). `ds` is members only, `ds_rig` the rig's. No trigger, route, rth or sender count is "
          "carried. ⚠️ No `ds` row reached this store before the 2026-12-29 build: the page counted them and its beacon "
          "left them out of the report.",
    "rig": "an automated browser (navigator.webdriver, or localStorage `uct.rum.rig` = '1': the speed rig, the A/B testers) "
           "marks its report `rig: 1` and its switches are in none of these cells, days or sender counts. From the "
           "2026-12-08 deploy (#4331) onward only: switches stored before it include the rig's. Read them in "
           "GET /api/admin/perf/field-switches `rig_by_day`.",
    "quota": "what one sender may add: reports and switches per hour, counted per process with a key held only in that "
             "process's memory. A restart starts the count again, and each server process counts for itself, so the "
             "bound is per process and per restart.",
    "not_sampled": [
        "every chart host but the /charts board: the breadth drill, the terminal, the screener, the phone workspace",
        "pop-out windows, mostly: a click or a ticker typed INSIDE a pop-out is `unpressed` (never timed); a key relayed "
        "from a pop-out to the main window IS timed, from the relay (a little after the real key) to the MAIN window's "
        "frame. Treat a pop-out's switches as a coverage gap",
        "a symbol changed with no input event in flight: counted `unpressed`, not timed",
        "a switch whose chart never draws (a ticker with no data, a chart closed mid-switch): `superseded` at the next press",
    ],
}


def _under(counts: list[int]) -> tuple[int, int, float | None]:
    total, under = sum(counts), sum(counts[:_SWITCH_UNDER])
    return total, under, (round(100 * under / total, 1) if total else None)


def _goal_share(counts: list[int]) -> dict[str, Any]:
    """The goal's numbers for one histogram: switches at or under GOAL_MS, their share, and how many were over it."""
    total, goal = sum(counts), sum(counts[:_SWITCH_GOAL])
    return {"under_60": goal, "under_60_pct": round(100 * goal / total, 1) if total else None, "over_60": total - goal}


def _holds_of(day_counters: dict[str, int]) -> dict[str, dict[str, int]]:
    """A day's `hold:<trigger>:<rule>:<side>` counters as {"<trigger>:<rule>": {"all", "under60"}}; a name outside the
    fixed lists is not read."""
    out: dict[str, dict[str, int]] = {}
    for trig in SWITCH_TRIGGER:
        for why in SWITCH_HOLD_WHY:
            n_all = day_counters.get(f"{SWITCH_HOLD_PREFIX}{trig}:{why}:all", 0)
            if n_all:
                out[f"{trig}:{why}"] = {"all": n_all, "under60": day_counters.get(f"{SWITCH_HOLD_PREFIX}{trig}:{why}:under60", 0)}
    return out


def switch_summary(days: int = 7, now: float | None = None) -> dict[str, Any]:
    """The chart-switch read: for each of the last `days` ET days (today included), the merged histogram of every
    combination with its share under SWITCH_UNDER_MS, and the day's totals and counters.

    `cells[]`: day, client, tf, store, trigger, route, rth (the names, never the indexes), `n` (a count per bucket of
    `bucket_edges_ms`, the last being "that and above"), `switches`, `under_40`, `under_40_pct`, `reports` (how many
    reports added to the cell), `reports_all_under_40` (in how many of them EVERY switch of the cell was under) and
    `senders` (how many DISTINCT senders added to it that day).
    `by_day[]`: the same totals over every combination and client, and each SWITCH_COUNTERS sum.
    `legend`: what each name means and what is NOT sampled (SWITCH_LEGEND)."""
    now = time.time() if now is None else now
    housekeep(now)       # the read itself deletes what is over: a quiet store does not wait for the next report
    first = switch_day(now - (max(1, days) - 1) * 86400)
    conn = _connect()
    try:
        rows = conn.execute(
            f"SELECT {', '.join(_SWITCH_KEY)}, {', '.join(_SWITCH_B)}, reports, reports_all_under, senders FROM perf_switch_days"
            f" WHERE day >= ? ORDER BY day DESC, {', '.join(_SWITCH_KEY[1:])}", (first,)).fetchall()
        counter_rows = conn.execute(
            "SELECT day, name, SUM(n) FROM perf_switch_counters WHERE day >= ? GROUP BY day, name", (first,)).fetchall()
        ds_rows = _ds_read(conn, first)
        scr_rows = _scr_read(conn, first)
    finally:
        conn.close()
    cells: list[dict[str, Any]] = []
    day_counts: dict[str, list[int]] = {}
    for day, client, tf, dev_store, trig, route, rth, *rest in rows:
        counts, reports, all_under, senders = list(rest[:_SWITCH_NB]), rest[_SWITCH_NB], rest[_SWITCH_NB + 1], rest[_SWITCH_NB + 2]
        total, under, pct = _under(counts)
        cells.append({
            "day": day, "client": client, "tf": SWITCH_TF[tf], "store": bool(dev_store), "trigger": SWITCH_TRIGGER[trig],
            "route": SWITCH_ROUTE[route], "rth": bool(rth), "n": counts, "switches": total, "under_40": under,
            "under_40_pct": pct, **_goal_share(counts), "reports": reports, "reports_all_under_40": all_under,
            "senders": senders})
        merged = day_counts.setdefault(day, [0] * _SWITCH_NB)
        for i, n in enumerate(counts):
            merged[i] += n
    counters: dict[str, dict[str, int]] = {}
    for day, name, n in counter_rows:
        counters.setdefault(day, {})[name] = n
    by_day = []
    for day in sorted(set(day_counts) | set(counters), reverse=True):
        total, under, pct = _under(day_counts.get(day, [0] * _SWITCH_NB))
        by_day.append({"day": day, "switches": total, "under_40": under, "under_40_pct": pct,
                       **_goal_share(day_counts.get(day, [0] * _SWITCH_NB)),
                       **{name: counters.get(day, {}).get(name, 0) for name in SWITCH_COUNTERS}})
    # (2026-12-09) the members' daily holds per ET day, by trigger and rule: {day: {"typed:deep-device": {"all", "under60"}}}
    holds = {day: h for day in sorted(counters, reverse=True) if (h := _holds_of(counters[day]))}
    return {"days": days, "bucket_edges_ms": list(SWITCH_BUCKET_EDGES_MS), "under_ms": SWITCH_UNDER_MS, "goal_ms": GOAL_MS,
            "by_day": by_day, "cells": cells, "ds": ds_rows["members"], "ds_rig": ds_rows["rig"], "holds_by_day": holds,
            "screens": scr_rows["members"], "screens_rig": scr_rows["rig"], "legend": SWITCH_LEGEND}


# -- the field read of the goal (GET /api/admin/perf/field-switches, 2026-12-08) -----------------------------------
# "Every chart switch under GOAL_MS for every member, location and computer", answered from what is already stored:
# perf_switch_days pooled to trigger x timeframe class x in-session per day (client, store and route summed), and the
# same samples split by the device classes the interactions report carries (its `content` measure). Reads only;
# nothing new is collected.

#: What the field read's names mean and what it cannot say. Fixed text: nothing here comes from a report.
FIELD_LEGEND: dict[str, Any] = {
    "cells": "perf_switch_days pooled per ET day x trigger x tf x rth (clients, device store and route summed). "
             "under_60 counts samples UNDER 60 ms (a sample of exactly 60 is in the bucket above); under_40 likewise.",
    "senders": "a pooled cell's distinct senders are not stored: senders_at_least is the largest one cell's count, "
               "senders_at_most the sum over its cells. Each cell's own count is exact within one server process "
               "between restarts and an upper bound across them (SWITCH_LEGEND['senders']).",
    "members": "a page marked as an automated browser (navigator.webdriver, or localStorage `uct.rum.rig` = '1': the "
               "speed rig and the A/B testers) sends `rig: 1`; its switches are kept apart (`rig_by_day`) and are in no "
               "cell, day total, sender count or region. A page from before 2026-12-08, or an unmarked automated "
               "browser, is counted as a member.",
    "ds": "members' switches per ET day x client x timeframe class x the device store's state (`ds_rig`: the rig's); "
          "the names: SWITCH_LEGEND['ds'] (GET /api/admin/perf `switches.legend`).",
    "screens": SCREENS_LEGEND,
    "env": "the interactions report's `content` samples (the same press-to-drawn number), members only (cohort `rig` "
           "excluded), per ET day x type x board tf x one device class at a time. le_60 counts samples AT OR UNDER 60 ms "
           "(an edge is in its own bucket there). type: flip-key = a list key or a hotkey, flip-click = a pointer, "
           "typed = a typed or picked ticker. tf here is the BOARD's finest chart, not the switched group's. No rth and "
           "no sender count are carried there. Kept INTERACTION_RETENTION_DAYS; sent only by pages whose interaction "
           "instrument started (after load).",
    "not_carried": {
        "connection": "no report carries a network class (navigator.connection). Not stored anywhere.",
        "region_detail": "switches carry a coarse region only (by_region), per day and not per trigger or tf; "
                         "interactions carry none.",
    },
    "by_region": "members' switches per ET day and coarse region (NA, EU, APAC, OTHER, UNKNOWN), from Cloudflare's "
                 "country header mapped on the server; the country itself is never stored. under_60 counts samples "
                 "UNDER 60 ms. `reports` and `senders` (distinct senders that day, counted like a cell's: exact within "
                 "one server process between restarts, an upper bound across them) show one sender filling a region. "
                 f"A region's day with fewer than {REGION_MIN_SENDERS} senders or {REGION_MIN_SWITCHES} switches is "
                 "shown only as `suppressed`, so no member's day can be read from it. Counted from 2026-12-08 on.",
}

_ENV_DIMS = (("memory", 4, RUM_MEM), ("cores", 5, RUM_CORES), ("dpr", 6, RUM_DPR), ("viewport", 7, RUM_VW))


def _shares(counts: list[int], under: int, goal: int, prefix: str) -> dict[str, Any]:
    total, u, g = sum(counts), sum(counts[:under]), sum(counts[:goal])
    pct = (lambda x: round(100 * x / total, 1) if total else None)
    return {"samples" if prefix == "le" else "switches": total, f"{prefix}_60": g, f"{prefix}_60_pct": pct(g),
            f"{prefix}_40": u, f"{prefix}_40_pct": pct(u)}


def _ds_read(conn: sqlite3.Connection, first: str) -> dict[str, list[dict[str, Any]]]:
    """(2026-12-08) The `ds` day counters as rows per ET day x client x timeframe class x ds, members (`members`) apart
    from the rig (`rig`), newest day first. `store`: whether the device store was on for those switches (every `off:*`
    name is off; `unknown` says nothing). A name outside the fixed lists is not read."""
    rows = conn.execute(
        "SELECT day, client, name, SUM(n) FROM perf_switch_counters WHERE day >= ? AND (name LIKE ? OR name LIKE ?)"
        " GROUP BY day, client, name", (first, SWITCH_DS_PREFIX + "%", SWITCH_DS_RIG_PREFIX + "%")).fetchall()
    acc: dict[tuple, list[int]] = {}
    for day, client, name, n in rows:
        rig = name.startswith(SWITCH_DS_RIG_PREFIX)
        tf, _, rest = name[len(SWITCH_DS_RIG_PREFIX if rig else SWITCH_DS_PREFIX):].partition(":")
        ds, _, b = rest.rpartition(":")
        if tf not in SWITCH_TF or ds not in SWITCH_DS or not b.startswith("b") or not b[1:].isdigit() or int(b[1:]) >= _SWITCH_NB:
            continue
        k = (rig, day, client, tf, ds)
        acc.setdefault(k, [0] * _SWITCH_NB)[int(b[1:])] += int(n)
    out: dict[str, list[dict[str, Any]]] = {"members": [], "rig": []}
    for (rig, day, client, tf, ds), counts in sorted(acc.items()):
        out["rig" if rig else "members"].append({
            "day": day, "client": client, "tf": tf, "ds": ds,
            "store": None if ds == "unknown" else not ds.startswith("off:"), "n": counts,
            **_shares(counts, _SWITCH_UNDER, _SWITCH_GOAL, "under")})
    for v in out.values():
        v.sort(key=lambda x: x["day"], reverse=True)               # newest day first, the rest in key order (stable)
    return out


def named_counts(day_counters: dict[str, int], prefix: str, names: tuple[str, ...]) -> dict[str, list[int]]:
    """A day's `<prefix><name>:b<i>` counters as {name: one count per bucket}, for the names of one fixed list (the
    screens, the eth sides); a name outside it or a bucket outside the histogram is not read."""
    out: dict[str, list[int]] = {}
    for counter, n in day_counters.items():
        if not counter.startswith(prefix):
            continue
        name, _, b = counter[len(prefix):].rpartition(":")
        if name not in names or not b.startswith("b") or not b[1:].isdigit() or int(b[1:]) >= _SWITCH_NB:
            continue
        out.setdefault(name, [0] * _SWITCH_NB)[int(b[1:])] += int(n)
    return out


def eth_report_counts(day_counters: dict[str, int]) -> dict[str, int]:
    """A day's `eth:<side>:reports` counters as {side: reports}: how many reports made up each side."""
    out: dict[str, int] = {}
    for side in SWITCH_ETH:
        n = int(day_counters.get(f"{SWITCH_ETH_PREFIX}{side}:reports", 0) or 0)
        if n:
            out[side] = n
    return out


def eth_ds_counts(day_counters: dict[str, int]) -> dict[str, dict[str, dict[str, int]]]:
    """A day's `ethds:<on|off>:<ds>:all|over60` counters as {side: {ds: {"switches", "over_60"}}}; a side, a state or an
    ending outside the fixed lists is not read."""
    out: dict[str, dict[str, dict[str, int]]] = {}
    for counter, n in day_counters.items():
        if not counter.startswith(SWITCH_ETH_DS_PREFIX):
            continue
        side, _, rest = counter[len(SWITCH_ETH_DS_PREFIX):].partition(":")
        ds, _, what = rest.rpartition(":")
        if side not in ("on", "off") or ds not in SWITCH_DS or what not in ("all", "over60"):
            continue
        cur = out.setdefault(side, {}).setdefault(ds, {"switches": 0, "over_60": 0})
        cur["switches" if what == "all" else "over_60"] += int(n)
    return out


def _scr_read(conn: sqlite3.Connection, first: str) -> dict[str, list[dict[str, Any]]]:
    """(2026-12-29) The `scr` day counters as rows per ET day x client x screen, members (`members`) apart from the rig
    (`rig`), newest day first. Only what reports NAMED: the samples of pages that sent no `scr` are in no row here (the
    daily digest names them `unknown`: its day's histogram less these)."""
    rows = conn.execute(
        "SELECT day, client, name, SUM(n) FROM perf_switch_counters WHERE day >= ? AND (name LIKE ? OR name LIKE ?)"
        " GROUP BY day, client, name", (first, SWITCH_SCREEN_PREFIX + "%", SWITCH_SCREEN_RIG_PREFIX + "%")).fetchall()
    per: dict[tuple, dict[str, int]] = {}
    for day, client, name, n in rows:
        per.setdefault((name.startswith(SWITCH_SCREEN_RIG_PREFIX), day, client), {})[name] = int(n)
    out: dict[str, list[dict[str, Any]]] = {"members": [], "rig": []}
    for (rig, day, client), names in sorted(per.items()):
        hists = named_counts(names, SWITCH_SCREEN_RIG_PREFIX if rig else SWITCH_SCREEN_PREFIX, SWITCH_SCREEN)
        for screen in SWITCH_SCREEN:
            if screen in hists:
                out["rig" if rig else "members"].append({
                    "day": day, "client": client, "screen": screen, "n": hists[screen],
                    **_shares(hists[screen], _SWITCH_UNDER, _SWITCH_GOAL, "under")})
    for v in out.values():
        v.sort(key=lambda x: x["day"], reverse=True)               # newest day first, the rest in key order (stable)
    return out


def _region_and_rig(rows: list[tuple[str, str, int]]) -> dict[str, Any]:
    """`by_region` and `rig_by_day` from the day counters. A name outside the fixed lists is not read."""
    sides = ("under60", "over60", "reports", "senders")
    regions: dict[tuple[str, str], list[int]] = {}
    rig: dict[str, dict[str, int]] = {}
    for day, name, n in rows:
        if name.startswith(REGION_PREFIX):
            region, _, side = name[len(REGION_PREFIX):].partition(":")
            if region in REGIONS and side in sides:
                regions.setdefault((day, region), [0, 0, 0, 0])[sides.index(side)] += int(n)
        elif name.startswith(SWITCH_RIG_PREFIX):
            rig.setdefault(day, {})[name[len(SWITCH_RIG_PREFIX):]] = int(n)
    by_region = []
    for (d, r), (u, o, reports, senders) in sorted(regions.items(), key=lambda kv: (kv[0][0], REGIONS.index(kv[0][1]))):
        if senders < REGION_MIN_SENDERS or u + o < REGION_MIN_SWITCHES:
            # ⛔ nothing countable about a small region's day: not its switches, its share or how few sent them
            by_region.append({"day": d, "region": r, "suppressed": f"<{REGION_MIN_SENDERS} senders"
                              if senders < REGION_MIN_SENDERS else f"<{REGION_MIN_SWITCHES} switches"})
            continue
        by_region.append({"day": d, "region": r, "switches": u + o, "under_60": u, "over_60": o,
                          "under_60_pct": round(100 * u / (u + o), 1), "reports": reports, "senders": senders})
    by_region.sort(key=lambda x: x["day"], reverse=True)
    rig_by_day = []
    for d in sorted(rig, reverse=True):
        counts = [rig[d].get(f"b{i}", 0) for i in range(_SWITCH_NB)]
        rig_by_day.append({"day": d, "n": counts, **_shares(counts, _SWITCH_UNDER, _SWITCH_GOAL, "under"),
                           "reports": rig[d].get("reports", 0),
                           "counters": {c: rig[d].get(c, 0) for c in SWITCH_COUNTERS}})
    return {"by_region": by_region, "rig_by_day": rig_by_day}


def field_switch_speed(days: int = 7, now: float | None = None) -> dict[str, Any]:
    """The goal, read from the field: per ET day of the last `days` (today included), the switch histograms pooled per
    trigger x timeframe class x in-session with the share under GOAL_MS and SWITCH_UNDER_MS, the day's counters, and
    the same samples split by each device class the interactions report carries (members only). FIELD_LEGEND says
    what each name means and what is not carried."""
    now = time.time() if now is None else now
    housekeep(now)
    first = switch_day(now - (max(1, days) - 1) * 86400)
    sums = ", ".join(f"SUM({b})" for b in _SWITCH_B)
    rsums = ", ".join(f"SUM({b})" for b in _RUM_B)
    conn = _connect()
    try:
        rows = conn.execute(
            f"SELECT day, trig, tf, rth, {sums}, SUM(reports), MAX(senders), SUM(senders) FROM perf_switch_days"
            " WHERE day >= ? GROUP BY day, trig, tf, rth ORDER BY day DESC, trig, tf, rth", (first,)).fetchall()
        client_rows = conn.execute(
            f"SELECT day, client, {sums} FROM perf_switch_days WHERE day >= ? GROUP BY day, client", (first,)).fetchall()
        counter_rows = conn.execute(
            f"SELECT day, name, SUM(n) FROM perf_switch_counters WHERE day >= ? AND name IN ({', '.join('?' * len(SWITCH_COUNTERS))})"
            " GROUP BY day, name", (first, *SWITCH_COUNTERS)).fetchall()
        side_rows = conn.execute(
            "SELECT day, name, SUM(n) FROM perf_switch_counters WHERE day >= ? AND (name LIKE ? OR name LIKE ?)"
            " GROUP BY day, name", (first, REGION_PREFIX + "%", SWITCH_RIG_PREFIX + "%")).fetchall()
        env_rows = conn.execute(
            f"SELECT day, itype, tf, (cohort & ?) != 0 AS rig, mem, cores, dpr, vw, {rsums}, SUM(reports)"
            " FROM perf_interaction_days WHERE day >= ? AND measure = ? GROUP BY day, itype, tf, rig, mem, cores, dpr, vw",
            (_RIG_BIT, first, RUM_MEASURES.index("content"))).fetchall()
        ds_rows = _ds_read(conn, first)
        scr_rows = _scr_read(conn, first)
    finally:
        conn.close()

    cells, day_counts = [], {}
    for day, trig, tf, rth, *rest in rows:
        counts, reports, s_max, s_sum = list(rest[:_SWITCH_NB]), *rest[_SWITCH_NB:]
        cells.append({"day": day, "trigger": SWITCH_TRIGGER[trig], "tf": SWITCH_TF[tf], "rth": bool(rth), "n": counts,
                      **_shares(counts, _SWITCH_UNDER, _SWITCH_GOAL, "under"), "reports": reports,
                      "senders_at_least": s_max, "senders_at_most": s_sum})
        merged = day_counts.setdefault(day, [0] * _SWITCH_NB)
        day_counts[day] = [a + b for a, b in zip(merged, counts)]
    clients: dict[str, dict[str, Any]] = {}
    for day, client, *counts in client_rows:
        clients.setdefault(day, {})[client] = _shares(list(counts), _SWITCH_UNDER, _SWITCH_GOAL, "under")
    counters: dict[str, dict[str, int]] = {}
    for day, name, n in counter_rows:
        counters.setdefault(day, {})[name] = n
    by_day = [{"day": day, **_shares(day_counts.get(day, [0] * _SWITCH_NB), _SWITCH_UNDER, _SWITCH_GOAL, "under"),
               "by_client": clients.get(day, {}),
               "counters": {name: counters.get(day, {}).get(name, 0) for name in SWITCH_COUNTERS}}
              for day in sorted(set(day_counts) | set(counters), reverse=True)]

    split: dict[tuple, list[int]] = {}
    reports_of: dict[tuple, int] = {}
    members_day: dict[str, list[int]] = {}
    rig_day: dict[str, list[int]] = {}
    for r in env_rows:
        day, itype, tf, rig = r[0], r[1], r[2], bool(r[3])
        counts, reports = list(r[8:8 + _RUM_NB]), r[8 + _RUM_NB]
        into = rig_day if rig else members_day
        into[day] = [a + b for a, b in zip(into.get(day, [0] * _RUM_NB), counts)]
        if rig:
            continue
        for dim, col, names in _ENV_DIMS:
            k = (day, RUM_TYPES[itype], RUM_TF[tf], dim, names[r[col]])
            split[k] = [a + b for a, b in zip(split.get(k, [0] * _RUM_NB), counts)]
            reports_of[k] = reports_of.get(k, 0) + reports
    env_rows_out = [{"day": d, "type": t, "tf": tf, "dim": dim, "class": cls, "n": c,
                     **_shares(c, _RUM_UNDER, _RUM_GOAL, "le"), "reports": reports_of[(d, t, tf, dim, cls)]}
                    for (d, t, tf, dim, cls), c in sorted(split.items())]
    env_rows_out.sort(key=lambda x: x["day"], reverse=True)       # newest day first, the rest in key order (stable)
    return {
        "days": days, "goal_ms": GOAL_MS, "under_ms": SWITCH_UNDER_MS, "bucket_edges_ms": list(SWITCH_BUCKET_EDGES_MS),
        "by_day": by_day, "cells": cells, **_region_and_rig(side_rows),
        "ds": ds_rows["members"], "ds_rig": ds_rows["rig"],
        "screens": scr_rows["members"], "screens_rig": scr_rows["rig"],
        "env": {"dims": [d for d, _, _ in _ENV_DIMS], "rows": env_rows_out,
                "members_by_day": [{"day": d, **_shares(c, _RUM_UNDER, _RUM_GOAL, "le")}
                                   for d, c in sorted(members_day.items(), reverse=True)],
                "rig_by_day": [{"day": d, **_shares(c, _RUM_UNDER, _RUM_GOAL, "le")}
                               for d, c in sorted(rig_day.items(), reverse=True)]},
        "legend": FIELD_LEGEND,
    }


# -- the interactions read (GET /api/admin/perf `interactions`) ----------------------------------------------------

#: What the read's names mean. Fixed text: nothing here comes from a report.
RUM_LEGEND: dict[str, Any] = {
    "input": "the browser's Event Timing for one interaction: from the input's timestamp to the next paint after its "
             "handlers ran (8 ms steps). Under 16 ms the browser reports nothing: a marked interaction with no entry, "
             "and the interactions the browser's own count says happened unseen, are counted in the first bucket "
             "(`fast-inferred`).",
    "content": "the switch-speed sample: press to every chart of the linked group drawn WITH bars (the `switches` "
               "report's number), here with board shape, device class, cohort and build.",
    "types": {
        "flip-key": "a symbol switch from a list key or a hotkey", "flip-click": "a symbol switch from a pointer",
        "typed": "a symbol typed or picked in a search field, or any key pressed in a text field",
        "tf": "a timeframe button or a timeframe menu choice", "menu": "a menu opened (timeframe, symbol, add widget)",
        "scroll": "the WORST frame gap of one scroll gesture (between two scroll events, or a long frame inside it)",
        "other": "any other interaction",
    },
    "percentiles": "p50 and p95 are read from the buckets: the bucket's upper edge (`<=` that), the longest sample "
                   "when it falls in the open bucket. p100 is the longest sample itself. le_40_pct is the share at or "
                   "under 40 ms (here an edge is IN its bucket, unlike the switches read).",
    "board": "the /charts board when the sample was taken: charts, widget types, linked groups (colors with 2 or more "
             "widgets), most charts in one group, finest chart timeframe. 0 charts: no board on screen.",
    "loaf": "long-animation-frame scripts, from the pages whose detail is kept (PERF_RUM_DETAIL_PCT of pages, and every "
            "page with localStorage uct.rum.detail = '1'). A chunk is a build file's name without its hash; '(3p)' "
            "another origin, '(ext)' an extension, '(page)' the page itself, '(unattributed)' frame time no script "
            "accounts for. `source` is the original file and line, for the build this server is serving only.",
    "buffer": "what the chart's double buffer decided, per chart per press: `flips` showed the prepared layer, `full` "
              "took the full switch for the reason named (`reasons`); hit_pct = flips of all decisions. `type` is the "
              "press's own (flip-key: a list key). `rig` true: an automated browser (the speed rig), never a member.",
    "rig": "cohort `rig` is an automated browser (navigator.webdriver: the speed rig or a test driver). Each cell names "
           "it in `cohort`; `by_type_members` is `by_type` without those cells.",
    "senders": "not counted for interactions: one page behind most of a cell shows as a high p100 with few `reports`.",
}


def _hist_pct(counts: list[int], max_ms: int, p: float) -> int | None:
    """The p-th percentile read from the buckets: the bucket's upper edge, the longest sample in the open bucket."""
    total = sum(counts)
    if not total:
        return None
    rank = max(1, math.ceil(p / 100 * total))
    cum = 0
    for b, n in enumerate(counts):
        cum += n
        if cum >= rank:
            if b >= len(RUM_BUCKET_EDGES_MS):
                return max_ms
            edge = RUM_BUCKET_EDGES_MS[b]
            return min(edge, max_ms) if max_ms > 0 else edge
    return max_ms


def _bits(mask: int, names: tuple[str, ...]) -> list[str]:
    return [n for i, n in enumerate(names) if mask & (1 << i)]


def _rum_stats(counts: list[int], max_ms: int) -> dict[str, Any]:
    total = sum(counts)
    le = sum(counts[:_RUM_UNDER])
    goal = sum(counts[:_RUM_GOAL])
    return {"samples": total, "p50": _hist_pct(counts, max_ms, 50), "p95": _hist_pct(counts, max_ms, 95),
            "p100": max_ms if total else None, "le_40": le, "le_40_pct": round(100 * le / total, 1) if total else None,
            "le_60": goal, "le_60_pct": round(100 * goal / total, 1) if total else None, "over_60": total - goal,
            "n": counts}


def _dist_dir() -> str:
    return os.environ.get("PERF_RUM_DIST_DIR") or os.path.join(os.path.dirname(__file__), "..", "..", "app", "dist")


# the ENTRY script (a module script tag), never a stylesheet or a preload of another index-*.js chunk
_INDEX_RE = re.compile(r'<script[^>]*type="module"[^>]*src="/assets/index-([A-Za-z0-9_-]{8})\.js"')


def serving_build() -> str:
    """The build this server serves: the entry chunk's hash in its index.html, or ''."""
    try:
        with open(os.path.join(_dist_dir(), "index.html"), encoding="utf-8") as fh:
            m = _INDEX_RE.search(fh.read())
        return m.group(1) if m else ""
    except OSError:
        return ""


_B64 = {c: i for i, c in enumerate("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")}


def _vlq(seg: str) -> list[int]:
    out, val, shift = [], 0, 0
    for ch in seg:
        d = _B64[ch]
        val += (d & 31) << shift
        if d & 32:
            shift += 5
            continue
        out.append(-(val >> 1) if val & 1 else val >> 1)
        val, shift = 0, 0
    return out


#: ⛔ THE WEB POD HAS RUN OUT OF MEMORY BEFORE (a member outage, twice). A source map over this many bytes is not read at
#: all (its scripts show no source line); a map is never kept decoded: one is read, decoded for the lines asked of it
#: only, and let go. What is kept is the ANSWERS (a few hundred short strings).
MAX_MAP_BYTES = 8 * 1024 * 1024
_LOC_CACHE_MAX = 512
_loc_cache: dict[tuple[str, float, int], str | None] = {}


def _segments_for(mappings: str, wanted: set[int]) -> dict[int, list[tuple[int, int, int]]]:
    """[(generated col, source index, original line)] of each generated line in `wanted`, decoding the VLQ stream once
    and keeping only those lines (source index and original line are relative across the whole stream)."""
    out: dict[int, list[tuple[int, int, int]]] = {}
    last = max(wanted) if wanted else -1
    src = oline = 0
    for i, line in enumerate(mappings.split(";")):
        if i > last:
            break
        col, segs = 0, []
        for seg in line.split(","):
            if not seg:
                continue
            v = _vlq(seg)
            col += v[0]
            if len(v) >= 4:
                src += v[1]
                oline += v[2]
                if i in wanted:
                    segs.append((col, src, oline))
        if i in wanted:
            out[i] = segs
    return out


def _locate(js_path: str, map_path: str, positions: list[int]) -> dict[int, str | None]:
    """`src/file:line` for each character position in one served chunk (None where it cannot be told). The chunk is read
    once and the map is decoded once, for the asked lines only."""
    out: dict[int, str | None] = {p: None for p in positions}
    try:
        mtime = os.path.getmtime(map_path)
        if os.path.getsize(map_path) > MAX_MAP_BYTES:
            return out
    except OSError:
        return out
    todo = [p for p in positions if (map_path, mtime, p) not in _loc_cache]
    if todo:
        import json as _json
        try:
            with open(js_path, encoding="utf-8", newline="") as fh:     # positions count every character
                text = fh.read(max(todo))
            with open(map_path, encoding="utf-8") as fh:
                sm = _json.load(fh)
            sources = [str(s) for s in sm.get("sources") or []]
            mappings = str(sm.get("mappings") or "")
            del sm                                                       # sourcesContent goes now, not at return
        except (OSError, ValueError, TypeError, AttributeError):
            return out
        where: dict[int, tuple[int, int]] = {}
        for p in todo:
            if len(text) < p:
                continue
            head = text[:p]
            where[p] = (head.count("\n"), p - (head.rfind("\n") + 1))
        try:
            segs = _segments_for(mappings, {ln for ln, _ in where.values()})
        except (KeyError, IndexError):
            segs = {}
        for p in todo:
            found = None
            if p in where:
                ln, col = where[p]
                best = None
                for seg in segs.get(ln, []):
                    if seg[0] > col:
                        break
                    best = seg
                if best and 0 <= best[1] < len(sources):
                    found = f"{re.sub(r'^(?:[.][.]/)+', '', sources[best[1]])}:{best[2] + 1}"
            if len(_loc_cache) >= _LOC_CACHE_MAX:
                _loc_cache.pop(next(iter(_loc_cache)))
            _loc_cache[(map_path, mtime, p)] = found
    return {p: _loc_cache.get((map_path, mtime, p)) for p in positions}


def source_locations(wanted: list[tuple[str, int]]) -> dict[tuple[str, int], str | None]:
    """`src/path/File.jsx:123` for each (chunk, character position) of the SERVED build, from its server-held source maps
    (app/dist/.maps, never public): the assets directory listed once, each chunk read once. None where not found."""
    out: dict[tuple[str, int], str | None] = {w: None for w in wanted}
    assets = os.path.join(_dist_dir(), "assets")
    try:
        files = os.listdir(assets)
    except OSError:
        return out
    by_chunk: dict[str, list[int]] = {}
    for chunk, pos in wanted:
        if isinstance(chunk, str) and _CHUNK_RE.fullmatch(chunk) and isinstance(pos, int) and pos > 0:
            by_chunk.setdefault(chunk, []).append(pos)
    for chunk, positions in by_chunk.items():
        pattern = re.compile(re.escape(chunk) + r"-[A-Za-z0-9_-]{8}\.js")
        names = [n for n in files if pattern.fullmatch(n)]
        if len(names) != 1:
            continue
        found = _locate(os.path.join(assets, names[0]), os.path.join(_dist_dir(), ".maps", names[0] + ".map"), positions)
        for p, v in found.items():
            out[(chunk, p)] = v
    return out


def source_location(chunk: str, pos: int) -> str | None:
    """One position's source line (see `source_locations`)."""
    return source_locations([(chunk, pos)]).get((chunk, pos))


def interaction_summary(days: int = 7, now: float | None = None, limit: int = 500) -> dict[str, Any]:
    """The interactions read: per measure x type x board shape x device class x cohort x build x client (merged over the
    last `days` ET days) the histogram, p50/p95/p100 and the share <= 40 ms; the same rolled up per measure x type; the
    days' counters; and the top long-frame scripts with their source line where this server holds the build's map."""
    now = time.time() if now is None else now
    housekeep(now)
    first = switch_day(now - (max(1, days) - 1) * 86400)
    group_cols = ("client", *_RUM_CELL_COLS, *_RUM_ENV_COLS, "build")
    conn = _connect()
    try:
        rows = conn.execute(
            f"SELECT {', '.join(group_cols)}, {', '.join(f'SUM({b})' for b in _RUM_B)}, MAX(max_ms), SUM(reports)"
            f" FROM perf_interaction_days WHERE day >= ? GROUP BY {', '.join(group_cols)}", (first,)).fetchall()
        scripts = conn.execute(
            "SELECT build, chunk, fn, pos, SUM(n), SUM(total_ms), MAX(max_ms), SUM(forced_ms), SUM(reports)"
            " FROM perf_loaf_scripts WHERE day >= ? GROUP BY build, chunk, fn, pos ORDER BY SUM(total_ms) DESC LIMIT 50",
            (first,)).fetchall()
        counter_rows = conn.execute(
            "SELECT day, name, SUM(n) FROM perf_switch_counters WHERE day >= ? AND name LIKE 'rum:%'"
            " GROUP BY day, name ORDER BY day DESC", (first,)).fetchall()
        buffer_rows = conn.execute(
            "SELECT client, name, SUM(n) FROM perf_switch_counters WHERE day >= ? AND (name LIKE ? OR name LIKE ?)"
            " GROUP BY client, name", (first, BUFFER_PREFIX + "%", BUFFER_RIG_PREFIX + "%")).fetchall()
    finally:
        conn.close()
    cells, rollup, members = [], {}, {}
    nk = len(group_cols)
    for r in rows:
        (client, measure, itype, charts, wmask, groups, maxg, tf, mem, cores, dpr, vw, cohort, build) = r[:nk]
        counts, mx, reports = list(r[nk:nk + _RUM_NB]), r[nk + _RUM_NB], r[nk + _RUM_NB + 1]
        cells.append({
            "measure": RUM_MEASURES[measure], "type": RUM_TYPES[itype], "client": client,
            "board": {"charts": charts, "widgets": _bits(wmask, RUM_WIDGETS), "groups": groups, "max_per_group": maxg,
                      "tf": RUM_TF[tf]},
            "device": {"memory": RUM_MEM[mem], "cores": RUM_CORES[cores], "dpr": RUM_DPR[dpr], "viewport": RUM_VW[vw]},
            "cohort": _bits(cohort, RUM_COHORT), "build": build, "reports": reports, **_rum_stats(counts, mx)})
        for into in ((rollup,) if cohort & _RIG_BIT else (rollup, members)):
            agg = into.setdefault((measure, itype), [[0] * _RUM_NB, 0])
            agg[0] = [a + b for a, b in zip(agg[0], counts)]
            agg[1] = max(agg[1], mx)
    cells.sort(key=lambda c: -c["samples"])
    served = serving_build()
    located = source_locations([(r[1], r[3]) for r in scripts if served and r[0] == served])
    loaf = []
    for build, chunk, fn, pos, n, total, mx, forced, reports in scripts:
        loaf.append({"build": build, "chunk": chunk, "fn": fn, "pos": pos, "count": n, "total_ms": total, "max_ms": mx,
                     "forced_ms": forced, "reports": reports,
                     "source": located.get((chunk, pos)) if served and build == served else None})
    counters: dict[str, dict[str, int]] = {}
    for day, name, n in counter_rows:
        counters.setdefault(day, {})[name[len("rum:"):]] = n
    return {
        "days": days, "bucket_edges_ms": list(RUM_BUCKET_EDGES_MS), "under_ms": RUM_UNDER_MS, "goal_ms": GOAL_MS,
        "detail_pct": rum_detail_pct(), "serving_build": served,
        "by_type": [{"measure": RUM_MEASURES[m], "type": RUM_TYPES[t], **_rum_stats(c, mx)}
                    for (m, t), (c, mx) in sorted(rollup.items())],
        "by_type_members": [{"measure": RUM_MEASURES[m], "type": RUM_TYPES[t], **_rum_stats(c, mx)}
                            for (m, t), (c, mx) in sorted(members.items())],
        "cells": cells[:limit], "cells_total": len(cells),
        "loaf": loaf, "counters": [{"day": d, **c} for d, c in sorted(counters.items(), reverse=True)],
        "buffer": _buffer_summary(buffer_rows),
        "legend": RUM_LEGEND,
    }


def _buffer_summary(rows: list[tuple[str, str, int]]) -> list[dict[str, Any]]:
    """The double buffer's decisions per client, press type and `rig` (an automated browser's, kept apart from the
    members'): flips, full switches, the hit rate (flips of all, in percent) and the refusal reasons, most frequent
    first. A name outside the two lists is not read."""
    by: dict[tuple[str, str, bool], dict[str, int]] = {}
    for client, name, n in rows:
        rig = name.startswith(BUFFER_RIG_PREFIX)
        if not rig and not name.startswith(BUFFER_PREFIX):
            continue
        itype, _, outcome = name[len(BUFFER_RIG_PREFIX if rig else BUFFER_PREFIX):].rpartition(":")
        if itype not in RUM_TYPES or outcome not in RUM_BUFFER or not n:
            continue
        slot = by.setdefault((client, itype, rig), {})
        slot[outcome] = slot.get(outcome, 0) + int(n)
    out = []
    for (client, itype, rig), counts in by.items():
        flips = counts.get("flip", 0)
        total = sum(counts.values())
        reasons = sorted(((k, v) for k, v in counts.items() if k != "flip"), key=lambda kv: (-kv[1], kv[0]))
        out.append({"client": client, "type": itype, "rig": rig, "decisions": total, "flips": flips, "full": total - flips,
                    "hit_pct": round(100.0 * flips / total, 1) if total else None, "reasons": dict(reasons)})
    out.sort(key=lambda r: (r["rig"], RUM_TYPES.index(r["type"]), r["client"]))
    return out
