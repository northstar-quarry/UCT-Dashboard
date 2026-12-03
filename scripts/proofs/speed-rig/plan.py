"""The speed rig's SWEEP PLAN: which passes run, with which never-used tickers, in which parallel lanes.

THE PASSES are the owner-PC coverage passes (C:/uct-runs/rth-20261130/bin/coverage_passes.sh, 2026-11-27: "every
chart, every timeframe, every switch, any zoom or date: the full correct chart in one paint ... fully zoomed out,
every stocks, test using different ones each time to make sure they are cold"), one entry per pass, verbatim:
  (a) arrows over a fresh 13-ticker list and (b) 6 cold typed Enters, on every board (TEST D+D, TC2000 5m, 1m+15m,
      5m+1h, D+30m, 4h+2h, W+M), each at the DEFAULT zoom and FULLY ZOOMED OUT
  (c) board tabs TEST <-> TC2000, 20 switches, keep-alive as production has it (default and zoomed out)
  (d) typed D and W zoomed out to 2014 on a single chart
  (e) a past date (1/3/2006) through the Time Navigator on D and 15m, arrows and typed
  (f) memory after 50 arrows over a fresh 51-ticker list
45 passes, 475 tickers (37 + the 4 timeframe-change passes, lane C, + the 2 re-open passes, + the kept-board arrows pass, + the zoomed-out fast-repeat arrows pass). Every pass gets its OWN tickers from the shared ledger (ledger.py), recorded there BEFORE
the sweep starts: no ticker is shared between two passes of a sweep, nor between two sweeps (or a sweep and a PC run)
inside the REUSE WINDOW (REUSE_AFTER_DAYS, 2 by default since 2026-11-29; 14 before): never-used tickers are handed out first, then
names whose last run is older than the window. A reused name is cold on the CLIENT (every pass's browser profile is
fresh) but maybe not on the server, so each pass names its reused tickers (--reused, the ledger run's `reused`) and
grade.py grades them apart from the never-used ones.

LANES. isolate=browser (default): each pass's board state lives in its own browser (rig.mjs header), so passes on one
account never collide on its board, but they DO share its rate limit: production's api/rate_limit_policy.py (enforced)
keys a signed-in caller as `member:<user id>`, one bucket per family per member, and the bars family
("market-data") allows 1200 requests a minute. One pass's browser peaks at ~120-425 market-data requests in a minute
(sweep 46113707532: the MEM50 pass 425, the switching passes 155-360), so 8 browsers on one account (~2,000-2,800 a
minute) were answered 429 by the limiter and the grade counted the instrument as product failures. So at most
--per-account browsers (default 2: two peaks, ~850, under the 1200) run on one account at a time: browser lanes are
accounts x per-account, each lane runs its passes one after another, and lane j signs in as account j % accounts
(BENCH_EMAIL, BENCH_EMAIL_2, ...). More accounts = more lanes at once. isolate=account: N lanes for N bench accounts,
a lane's passes one after another (two passes on one account's real board collide).

    python scripts/proofs/speed-rig/plan.py --sweep-id <id> --out <dir> [--select REGEX] [--isolate browser|account]
        [--accounts N] [--per-account P] [--max-parallel M] [--dry] [--limit K] [--ledger-file F] [--reuse-after-days D]
    python scripts/proofs/speed-rig/plan.py --self-check
Writes <out>/plan.json and <out>/matrix.json, and (in Actions) the step outputs matrix / max_parallel / passes.
--dry allocates from the ledger but never writes it (the pull-request dry run). Exit 0 ok, 1 refused, 2 git.
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import random
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ledger as L  # noqa: E402

BOARDS_DIR = "scripts/proofs/speed-rig/boards"
#: the PC driver's common flags (owner_cov.sh `C=`), unchanged; the cloud adds --isolate and the planned tickers
COMMON = ["--port=9466", "--headless=1", "--light-sampler=1", "--pixels=1", "--console=rprobe", "--warmup=30000",
          "--set=base", "--drop-user=1", "--list=SmallCap 600"]
J = ["--jump-probe=2000", "--db-stats=1"]
FC = ["--focus-check=1", "--human-type=1"]
BOARDS = [("dd", "test-board"), ("tc", "tc2000-sw-board"), ("m1", "one-fifteen-board"), ("m5h1", "m5h1-board"),
          ("d30", "d30-board"), ("h4h2", "h4h2-board"), ("wm", "wm-board")]
#: a pass's wall time on the PC (2026-11-28 coverage run: ~85-95 s a switching pass, ~150 s the tab pass), for lanes
SECONDS = {"arrows": 90, "typed": 92, "reopen": 92, "tabs": 155, "zoom": 100, "date": 95, "mem": 175, "tf": 200, "tf-scan": 480, "act": 150, "act-long": 330}


def passes() -> list[dict]:
    out = []

    def add(name, args, lst, typed, kind, board=None, zoom="def"):
        out.append({"name": name, "args": args, "list": lst, "typed": typed, "kind": kind, "board": board, "zoom": zoom})
    for zk, za in (("def", []), ("zo", ["--zoom-out-max=1"])):
        for k, f in BOARDS:
            b = f"--board={BOARDS_DIR}/{f}.json"
            add(f"COV-{zk}-{k}-arrows", [b, "--pattern=down", "--flips=12", "--dwell=1000", *za, *J], 13, 0, "arrows", k, zk)
            add(f"COV-{zk}-{k}-typed", [b, "--pattern=typed", "--dwell=2500", *za, *J, *FC], 3, 6, "typed", k, zk)
        add(f"COV-{zk}-tabs", [f"--board={BOARDS_DIR}/test-board.json", f"--tab-b={BOARDS_DIR}/tc2000-board.json", "--tab-b-ids=own",
                               "--pattern=tabs", "--flips=20", "--dwell=2500", "--stale-check=1", "--tab-diag=1", "--mem-probe=1", *za, *J],
            3, 0, "tabs", "tabs", zk)
    # (2026-11-28, the lead) FAST REPEAT, zoomed out on the two-chart board: a press 200 ms after the last (the re-target
    # lane's case: a press within the post-paint tasks of the one before)
    add("COV-zo-m1-fast", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=down", "--flips=12", "--dwell=200", "--zoom-out-max=1", *J],
        13, 0, "arrows", "m1", "zo")
    # (review of #3052) the default arrows with a KEPT board ticking behind the board pressed on (tab B visited first)
    add("COV-def-kept-arrows", [f"--board={BOARDS_DIR}/test-board.json", f"--tab-b={BOARDS_DIR}/tc2000-board.json", "--tab-b-ids=own",
                                "--kept-tab=1", "--pattern=down", "--flips=12", "--dwell=1000", *J], 13, 0, "arrows", "kept", "def")
    # (2026-11-28, the busy-time attribution of #2954) RE-OPENS: 3 cold typed Enters, then the same 3 again (the PC rig's
    # typed list), so a switch back to a symbol this browser already drew is measured and, with cpu_profile=3,4,5, profiled
    for k in ("dd", "m5h1"):
        f = dict(BOARDS)[k]
        add(f"COV-reopen-{k}", [f"--board={BOARDS_DIR}/{f}.json", "--pattern=typed", "--dwell=2500", *J, *FC], 0, 3, "reopen", f"reopen-{k}", "def")
    add("COV-zoom-D", ["--tf=D", "--pattern=typed", "--dwell=2500", "--zoom-out-to=2014-01-02", *J, *FC, "--screencast=0,1,2"], 3, 6, "zoom", "zoom-D", "zoom")
    add("COV-zoom-W", ["--tf=W", "--pattern=typed", "--dwell=2500", "--zoom-out-to=2014-01-02", *J, *FC], 3, 6, "zoom", "zoom-W", "zoom")
    for tf in ("D", "15"):
        add(f"COV-date-{tf}-arrows", [f"--tf={tf}", "--pattern=down", "--flips=12", "--dwell=1000", "--go-to-date=1/3/2006", *J], 13, 0, "date", f"date-{tf}", "date")
        add(f"COV-date-{tf}-typed", [f"--tf={tf}", "--pattern=typed", "--dwell=2500", "--go-to-date=1/3/2006", *J, *FC], 3, 6, "date", f"date-{tf}", "date")
    # (lane C, 2026-11-28, goal A4) TIMEFRAME CHANGES: on 3 fresh rows in turn, every toolbar timeframe (1, 5, 15, 30, custom 45m,
    # 1h, custom 2h, custom 4h, D, W, M; a code the bar shed is pressed in its More timeframes menu), key = the click;
    # default, zoomed out, at a past date, and with NO list linked (the list on group B, each ticker typed in)
    # (2026-11-30) `zo-inject`: the zoomed-out pass with a DELIBERATE view change 2 frames after every press (--inject-shift),
    # the control that proves the post-frame view read still flags a genuine shift after the first paint
    for name, extra in (("def", []), ("zo", ["--zoom-out-max=1"]), ("date", ["--go-to-date=6/14/2016"]), ("nolist", ["--tf-nolist=1"]),
                        ("zo-inject", ["--zoom-out-max=1", "--inject-shift=1"])):
        add(f"COV-tf-{name}", ["--tf=D", "--pattern=tf", "--tf-syms=3", "--dwell=2500", *extra, *J], 4, 0, "tf", f"tf-{name}", "date" if name == "date" else ("zo" if name == "zo" else "def"))
    # (2026-11-30, #3367's axis split) COV-tf-axis: the tf passes on names whose PRICE AXIS changes width between
    # timeframes (the plain tf passes never move it: every press 'same'). A SCAN pass per zoom walks 16 fresh names
    # (--tf-syms=all) and axis_pick.py keeps those whose settled plot width differs by more than 1 px across timeframes;
    # the COV-tf-axis-<zoom> passes then walk exactly those (the workflow's `tickers`). OPT-IN: they run only when the
    # select names "axis", so the default sweep stays the 49 passes it was
    for zk, za in (("def", []), ("zo", ["--zoom-out-max=1"])):
        add(f"COV-tf-axis-scan-{zk}", ["--tf=D", "--pattern=tf", "--tf-syms=all", "--dwell=1500", *za, *J], 16, 0, "tf-scan", f"tf-axis-scan-{zk}", zk)
        add(f"COV-tf-axis-{zk}", ["--tf=D", "--pattern=tf", "--tf-syms=all", "--dwell=2500", *za, *J], 4, 0, "tf", f"tf-axis-{zk}", zk)
    # (2026-11-30, the lead: XPO 45 -> 60 lost 26k rows ~3.2 s after the press) the zoomed-out tf pass on the fixed names with the
    # NETWORK of press 5 (45 -> 60) captured (rig --net-press): which bars / hist / lake answer arrived when, and its rows.
    # OPT-IN: runs only when the select names "net"
    add("COV-tf-net-zo", ["--tf=D", "--pattern=tf", "--tf-syms=all", "--dwell=2500", "--zoom-out-max=1", "--net-press=5", *J], 4, 0, "tf", "tf-net-zo", "zo")
    # (2026-11-30, the lead) the same with the reducer's VERDICTS logged (rig --log-basis: the applyRest judgement patched to log)
    # and a FULL answer forced (rig --force-full: `since=` dropped) for XPO 60, ALX 1 and STLD 15: what an unproven full answer
    # does to held lake rows. Every press captured. OPT-IN ("net"); walks the fixed names (XPO,ALX,STLD)
    add("COV-tf-net-force-zo", ["--tf=D", "--pattern=tf", "--tf-syms=all", "--dwell=2500", "--zoom-out-max=1", "--log-basis=1",
                                "--force-full=XPO:60,ALX:1,STLD:15", "--net-press=" + ",".join(str(k) for k in range(40)), *J], 4, 0, "tf", "tf-net-force-zo", "zo")
    # (2026-11-30, the A2 test) the same with every forced FULL answer for those series carrying adj_basis "rig-stamp-1" (rig
    # --stamp-basis): a series (re)stamped while the page holds unstamped lake/local rows. Its control is COV-tf-net-force-zo
    add("COV-tf-net-stamp-zo", ["--tf=D", "--pattern=tf", "--tf-syms=all", "--dwell=2500", "--zoom-out-max=1", "--log-basis=1",
                                "--force-full=XPO:60,ALX:1,STLD:15", "--stamp-basis=XPO:60,ALX:1,STLD:15",
                                "--net-press=" + ",".join(str(k) for k in range(40)), *J], 4, 0, "tf", "tf-net-stamp-zo", "zo")
    # (2026-11-30, the lead: the server's own record at the loss times) a RISEN HISTORY: after the first answer each page gets for
    # XPO 60 / ALX 1 / STLD 15, every answer carries history_rev + 1 and a deep history_changed_from (rig --bump-history). Its
    # control COV-tf-net-logctl-zo is the same walk, verdicts logged, nothing rewritten
    add("COV-tf-net-bump-zo", ["--tf=D", "--pattern=tf", "--tf-syms=all", "--dwell=2500", "--zoom-out-max=1", "--log-basis=1",
                               "--bump-history=XPO:60,ALX:1,STLD:15", "--net-press=" + ",".join(str(k) for k in range(40)), *J], 4, 0, "tf", "tf-net-bump-zo", "zo")
    add("COV-tf-net-logctl-zo", ["--tf=D", "--pattern=tf", "--tf-syms=all", "--dwell=2500", "--zoom-out-max=1", "--log-basis=1",
                                 "--net-press=" + ",".join(str(k) for k in range(40)), *J], 4, 0, "tf", "tf-net-logctl-zo", "zo")
    # (2026-11-30, the lead: an in-session 'bars-replaced' / time-shift needs its evidence) the default m1 arrows and the default
    # tf pass with EVERY press's bars / hist / lake answers captured (rig --net-press: URL, X-Bars-Served-By, server-timing,
    # history_rev / history_changed_from). OPT-IN ("net")
    add("COV-def-m1-arrows-net", [f"--board={BOARDS_DIR}/{dict(BOARDS)['m1']}.json", "--pattern=down", "--flips=12", "--dwell=1000",
                                  "--net-press=" + ",".join(str(k) for k in range(12)), *J], 13, 0, "arrows", "m1", "def")
    add("COV-tf-def-net", ["--tf=D", "--pattern=tf", "--tf-syms=3", "--dwell=2500", "--net-press=" + ",".join(str(k) for k in range(30)), *J],
        4, 0, "tf", "tf-def-net", "def")
    # (2026-11-30, the owner's top priority: flipping to RANDOM stocks on intraday charts, instant, smooth and accurate) 30 arrow
    # flips per run through 31 NEVER-USED tickers the ledger draws (dispatch with pool=all: liquid, mid and illiquid, outside the
    # cap included; never the same list twice), on 1m + 5m and on 1m + 15m, every press's answers captured. OPT-IN ("net")
    add("COV-rand-m1m5-net", ["--tf=1", "--tf2=5", "--pattern=down", "--flips=30", "--dwell=1500",
                              "--net-press=" + ",".join(str(k) for k in range(30)), *J], 31, 0, "arrows", "rand-m1m5", "def")
    add("COV-rand-m1m15-net", [f"--board={BOARDS_DIR}/{dict(BOARDS)['m1']}.json", "--pattern=down", "--flips=30", "--dwell=1500",
                               "--net-press=" + ",".join(str(k) for k in range(30)), *J], 31, 0, "arrows", "rand-m1m15", "def")
    add("COV-MEM50", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=down", "--flips=50", "--dwell=1000", "--mem-probe=1", *J], 51, 0, "mem", "m1", "mem")
    # (2026-11-29, E1's cost) the same memory probe on boards of 1, 4 and 9 linked charts (boards/mem<N>-board.json): what
    # the double buffer's hidden layers (and E1's session pane) cost per chart as a board grows
    for n in (1, 4, 9):
        add(f"COV-MEM50-{n}", [f"--board={BOARDS_DIR}/mem{n}-board.json", "--pattern=down", "--flips=50", "--dwell=1000", "--mem-probe=1", *J], 51, 0, "mem", "m1", "mem")
    # (2026-11-30, the lead: master lost history on plain arrow presses, ALX 1m 26,581 -> 13,326 rows ~3.1 s after press 29 of
    # COV-MEM50-9) the same pass with EVERY press's bars / hist / lake answers captured (rig --net-press). OPT-IN ("net")
    add("COV-MEM50-9-net", [f"--board={BOARDS_DIR}/mem9-board.json", "--pattern=down", "--flips=50", "--dwell=1000", "--mem-probe=1",
                            "--net-press=" + ",".join(str(k) for k in range(50)), *J], 51, 0, "mem", "m1", "mem")
    # (2026-12-02, the lead: raise MAX_SHADOWS only with numbers) the 4- and 9-chart memory passes with EVERY chart of the
    # board double-buffered: localStorage `uct.maxShadows.measure` (doubleBuffer.shadowCap; no product code writes it)
    # raises the board's cap of 2 for this browser. Read against COV-MEM50-4 / -9 of the same run (cap 2): heap after a
    # forced GC, canvases, canvas pixels, and each press's long tasks. OPT-IN: runs only when the select names "shadows"
    for n in (4, 9):
        add(f"COV-MEM50-{n}-shadows", [f"--board={BOARDS_DIR}/mem{n}-board.json", "--pattern=down", "--flips=50", "--dwell=1000", "--mem-probe=1",
                                       f"--ls=uct.maxShadows.measure={n}", *J], 51, 0, "mem", "m1", "mem")
    # (2026-12-02, the lead: run 46934467441 flipped presses slower on master since #3704) the 4-chart memory passes with
    # side B on THREE layers (localStorage `uct.fourthLayer` = '0', doubleBuffer.layerCount; side A keeps the default 4):
    # dispatch with base_ref = build_ref, so the A/B difference is the fourth layer alone
    add("COV-MEM50-4-no4l", [f"--board={BOARDS_DIR}/mem4-board.json", "--pattern=down", "--flips=50", "--dwell=1000", "--mem-probe=1",
                             "--ls-b=uct.fourthLayer=0", *J], 51, 0, "mem", "m1", "mem")
    add("COV-MEM50-4-shadows-no4l", [f"--board={BOARDS_DIR}/mem4-board.json", "--pattern=down", "--flips=50", "--dwell=1000", "--mem-probe=1",
                                     "--ls=uct.maxShadows.measure=4", "--ls-b=uct.fourthLayer=0", *J], 51, 0, "mem", "m1", "mem")
    # ACT-trace-m1-plain's walk (12 arrows, traces at 3, 6, 9) the same way, side B on three layers
    add("COV-trace-m1-no4l", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=down", "--flips=12", "--dwell=1500", "--trace=3,6,9",
                              "--ls-b=uct.fourthLayer=0", *J], 13, 0, "arrows", "m1", "def")
    # (2026-11-28, the new categories: interactions.mjs drives them, grade_acts.py grades them) every member-felt
    # interaction that is not a switch: panning into older history, wheel zoom, the crosshair legend, indicators, the
    # session toggle, the range buttons, the search list, a list switch, Multi Chart layouts, a pane resize, a return from
    # a background tab, the first open of /charts, the ticker popup, and the live tick-to-screen (RTH only)
    for name, args, lst, typed, long in ACT_PASSES:
        add(f"ACT-{name}", [*args, *J], lst, typed, "act-long" if long else "act", "act-" + name.split("-")[0], "act")
    return out


#: the interaction passes (name, rig args, list tickers, typed tickers, long): ACT- names never match a ^COV- select
ACT_PASSES = [
    ("pan-D", ["--tf=D", "--pattern=pan", "--act-n=8", "--act-syms=2"], 13, 0, False),
    ("pan-15", ["--tf=15", "--pattern=pan", "--act-n=8", "--act-syms=2"], 13, 0, False),
    ("wheel-D", ["--tf=D", "--pattern=wheel", "--act-n=6", "--act-syms=2"], 13, 0, False),
    ("wheel-5", ["--tf=5", "--pattern=wheel", "--act-n=6", "--act-syms=2"], 13, 0, False),
    ("hover-D", ["--tf=D", "--pattern=hover", "--act-n=24", "--act-syms=2"], 13, 0, False),
    ("ind-D", ["--tf=D", "--pattern=ind", "--ind-defs=rsi,macd,bb"], 13, 0, False),
    ("ext-5", ["--tf=5", "--pattern=ext", "--act-syms=2"], 13, 0, False),
    # (2026-11-29, E1 #3295) the same toggles pressed from the KEYBOARD, the pointer off the chart: no hover to prepare on
    ("ext-5-key", ["--tf=5", "--pattern=ext", "--act-syms=2", "--ext-press=key"], 13, 0, False),
    ("range-D", ["--tf=D", "--pattern=range"], 13, 0, False),
    # (2026-12-02, the date layer #3722) a past date typed into the date box, ~1 s, Enter; 4 dates a symbol, 2 symbols,
    # one arrow down after each symbol's dates. Side B alone holds the measurement key (rig.mjs --ls-b; side A has it
    # removed): with base_ref = build_ref the A/B is key off against key on
    ("godate-D", ["--tf=D", "--pattern=godate", "--act-syms=2", "--date-list=3/14/2024;6/15/2023;11/10/2022;2/12/2025", "--date-wait=1000", "--ls-b=uct.dateLayer=1"], 13, 0, False),
    ("godate-5", ["--tf=5", "--pattern=godate", "--act-syms=2", "--date-list=10/15/2026;8/12/2026;6/10/2026;3/11/2026", "--date-wait=1000", "--ls-b=uct.dateLayer=1"], 13, 0, False),
    ("search-D", ["--tf=D", "--pattern=search"], 13, 3, False),
    ("wlswitch-D", ["--tf=D", "--pattern=wlswitch"], 13, 6, False),
    ("layout-D", ["--tf=D", "--pattern=layout"], 13, 0, False),
    ("resize-D", ["--tf=D", "--pattern=resize", "--act-n=5", "--act-fit=1"], 13, 0, False),
    ("bg-D5", ["--tf=D", "--tf2=5", "--pattern=bg", "--bg-ms=30000,180000"], 13, 0, True),
    ("open-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=open", "--open-reloads=2"], 13, 0, False),
    # (2026-11-29) the repeat visit: the cold document, then 3 new /charts documents in the same profile, then (where a
    # second bench member exists) the same profile signed in as another member (interactions.mjs kind 'reopen')
    ("reopen-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=reopen", "--reopen-n=3", "--reopen-wrong-member=1", "--reopen-trace=1"], 13, 0, True),
    # (2026-11-30, the lead: E1's repeat-open gap) every repeat document traced (boot tasks, network, V8 samples), no
    # wrong-member step: what a repeat /charts open spends its time on, side by side
    ("reopen-prof-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=reopen", "--reopen-n=3", "--reopen-trace=all"], 13, 0, True),
    # the same, the previous document's teardown paid on about:blank first (a forced GC): the new-tab-like repeat
    ("reopen-gc-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=reopen", "--reopen-n=3", "--reopen-trace=1", "--reopen-settle=gc"], 13, 0, True),
    # (2026-11-29, zero shifts) every document watched 30 s past its first chart paint (live updates, the countdown, the late
    # fields), each layout shift with the DOM change before it: CHART_SHIFT / TOOLBAR_SHIFT must be 0
    ("reopen-shift-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=reopen", "--reopen-n=2", "--reopen-watch=30000", "--shift-cause=1"], 13, 0, True),
    # (review of #3331, F3/F4) DIAGNOSTIC copies (ACT-diag-*): the product's opt-in ladder and group-symbol logs (#3332), never
    # graded as the passes they copy; the graded reopen-shift pass above carries no diagnostic
    ("diag-reopen-ladder-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=reopen", "--reopen-n=2", "--reopen-watch=30000", "--shift-cause=1", "--ladder-trace=1"], 13, 0, True),
    ("diag-arrows-ladder-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=down", "--flips=12", "--dwell=1000", "--ladder-trace=1"], 13, 0, False),
    # (2026-11-29) the boot-garbage budget: the same opens, every allocated byte summed (grade_acts OPEN_ALLOC_MB); untimed
    ("openalloc-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=open", "--open-reloads=2", "--open-alloc=1"], 13, 0, False),
    ("popup", ["--tf=D", "--pattern=popup", "--act-n=4"], 13, 0, False),
    # (2026-11-30, #3367 where the axis CAN move) the breadth drill's scan grid (compactAxes cards: axis floor 0): Weekly /
    # Daily pressed 8 times on the drillable list with the most names, every on-screen card sampled after each frame
    ("scangrid", ["--tf=D", "--pattern=scangrid", "--act-n=8", "--act-dwell=3000"], 13, 0, True),
    # (2026-11-30, the owner: slow and buggy in market hours) the sidebar page switch: Charts -> Dashboard -> Options Flow ->
    # Breadth -> Charts, 2 rounds, each switch watched 6 s
    ("pageswitch", ["--tf=D", "--pattern=pageswitch", "--act-n=2", "--act-dwell=6000"], 13, 0, True),
    # (2026-11-30, the owner: "laggy and clunky") the SMOOTHNESS sweep: a member's five minutes on the live 1m + 15m board (idle,
    # hover, pan, zoom, list scroll, search, a menu, timeframes, flips, pages), with INP, long tasks, LoAF scripts, frame deltas,
    # idle busy % and a CPU profile; re-run after each fix
    ("smooth-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=smooth", "--run-timeout-s=1200"], 13, 0, True),
    # (2026-12-01, the owner's board: many panes) the smooth sweep on a NINE-chart linked board (27 double-buffered panes)
    ("smooth-m9", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=smooth", "--run-timeout-s=1500"], 13, 0, True),
    # the same with a favourite drawing tool, so every chart mounts its floating favourites bar (a fresh rig profile has none)
    ("smooth-m9-fav", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=smooth", "--run-timeout-s=1500", '--ls=uct.chart.drawtools.favorites.v1=["trendline"]'], 13, 0, True),
    # (2026-12-01) live ticks on the nine-chart board (synthetic, any hour): the per-frame renders and their header fits
    ("live-m9", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=live", "--live-ms=120000", "--live-synthetic=20"], 13, 0, True),
    # (2026-12-01, the smoothness builder) live-m9 with the page probe, base and build interleaved (ABBA on one runner):
    # the idle board's layout reads by caller and its long frames, any hour (synthetic ticks)
    ("live-m9-pp", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=live", "--live-ms=120000", "--live-synthetic=20", "--page-probe=1"], 13, 0, True),
    # (2026-12-01) the same at the US open, REAL ticks (no synthetic), with the page probe: head / html mutations, layout reads by widget
    ("live-m9-open", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=live", "--live-ms=600000", "--page-probe=1", "--one-run=B", "--run-timeout-s=1500"], 13, 0, True),
    # (2026-11-30, the owner's bar: EVERY interaction <= 40 ms p100) THE 40 ms SCOREBOARD: every member interaction (flips by
    # arrow / click / typed, every timeframe, hover, pan, zoom, list scroll, search keys, menus, page switches both ways, Charts
    # open warm and cold), each graded input -> next paint AND input -> content-correct paint; scoreboard.py writes the table
    # (2026-12-01, the lead) DIRECT CHECKS: 1W / 1M through the member's menu (menu items, drawn tf, spacing, bars requests,
    # screenshots) and Options Flow -> Breadth (pending requests and visible busy elements at 2 / 5 / 10 / 20 s)
    ("diag-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=diag", "--one-run=B", "--run-timeout-s=600"], 13, 0, True),
    ("score-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=score", "--one-run=B", "--run-timeout-s=1500", "--light-sampler=1", "--no-paint-probe=1"], 13, 0, True),
    # (2026-12-01, the owner-shaped scoreboard) the same 40 ms scoreboard on the nine-chart board + list
    ("score-m9", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=score", "--one-run=B", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1"], 13, 0, True),
    # (2026-12-01) the same sweep with a hand's click: the pointer rests on the row 150 ms, the press is held 90 ms
    ("score-m9h", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=score", "--one-run=B", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1"], 13, 0, True),
    # (2026-12-01, the owner's own board, measured in his Chrome: D + 15m linked charts, a scan list, themes, news, notebook,
    # options flow, all linked) the hand-click scoreboard on it, one run and ABBA
    ("score-owner", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--one-run=B", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1"], 13, 0, True),
    ("score-owner-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1"], 13, 0, True),
    # (2026-12-02) the owner sweep once, with a Chromium trace of its pan step (interactions.mjs --score-trace-pan)
    ("score-owner-pantrace", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--one-run=B", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-trace-pan=1"], 13, 0, True),
    # (2026-12-02, PR #3758 shell :has A/B) the owner sweep with traces of its timeframe step AND its pan step (stacks +
    # invalidation tracking), on BOTH sides (ABBA, dispatch ab_reps=1: two runs a side): UpdateLayoutTree element counts and
    # who forces them. ⛔ Its milliseconds are inflated by the tracking; quote timings from score-owner-ab
    ("score-owner-traces-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-trace-pan=1", "--score-trace-tf=1"], 13, 0, True),
    # (2026-12-02, the at-rest split) the owner sweep with an 8 s trace of the board at rest before its crosshair step
    # (interactions.mjs --score-trace-rest): dispatch A/A (base_ref = build_ref); side B adds invalidation tracking (counts),
    # side A is the plain trace (ms). Opt-in: the select must hold "rest"
    ("score-owner-rest-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-trace-rest=8000,invB"], 13, 0, True),
    # (2026-12-03, the lead: TOP PRIORITY, a no-code flag A/B) the pinned tf + arrow-flip sweep on the owner board, side B with
    # localStorage uct.thirdLayer=0 and uct.boardKeepAlive.k=1 set before load (rig.mjs --ls-b; side A has both REMOVED), and a
    # 60 s rest window with the rig's frame recorder paused (--score-rest-plain). Opt-in: the select must hold "flagab"
    ("score-owner-flagab-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--ls-b=uct.thirdLayer=0,uct.boardKeepAlive.k=1", "--score-rest-plain=60000"], 13, 0, True),
    ("score-owner-flagab2-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--ls-b=uct.thirdLayer=0,uct.boardKeepAlive.k=1", "--score-rest-plain=60000"], 13, 0, True),
    # (2026-12-03, the lead) the flag A/B at cpu off with a PLAIN trace of the 20 arrow flips (--score-trace-flip=plain): the flip
    # frame's native ms by event, and canvases produced per commit, on both sides. Opt-in: the select must hold "flagtr"
    ("score-owner-flagtr-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--ls-b=uct.thirdLayer=0,uct.boardKeepAlive.k=1", "--score-rest-plain=60000", "--score-trace-flip=plain"], 13, 0, True),
    ("score-owner-flagtr2-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--ls-b=uct.thirdLayer=0,uct.boardKeepAlive.k=1", "--score-rest-plain=60000", "--score-trace-flip=plain"], 13, 0, True),
    # (2026-12-03, the lead: arrows are the gap) A/A pinned tf + arrow flips with a PLAIN trace of the 20 arrow flips (no flag
    # seed): the arrow flip's main-thread split by event, script by file. Opt-in: the select must hold "arrowtr"
    ("score-owner-arrowtr-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--score-trace-flip=plain"], 13, 0, True),
    ("score-owner-arrowtr2-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--score-trace-flip=plain"], 13, 0, True),
    # (2026-12-03 ~11Z, the owner's board read in his own tab: D (4 MAs + his Inside Bar Highlight, created on the bench
    # account and deleted at the end) + 30m, the Sunday Scans list, a themes widget on its S&P 500 tab, news, notebook,
    # options flow, all colour A). A/A pinned tf + arrow flips. Opt-in: the select must hold "real"
    ("score-owner-real-ab", [f"--board={BOARDS_DIR}/owner-board-1203.json", f"--user-def={BOARDS_DIR}/owner-insidebar-def.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR"], 13, 0, True),
    ("score-owner-real2-ab", [f"--board={BOARDS_DIR}/owner-board-1203.json", f"--user-def={BOARDS_DIR}/owner-insidebar-def.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR"], 13, 0, True),
    # (2026-12-03 ~12:55Z) the real board's arrows are 15% <= 40 on the rig (the replica 92-95%): split it. A PLAIN trace of the
    # arrow flips on the real board; the same board with its themes widget on its own tab (not the 501-row S&P 500 list);
    # the real board without the user definition. Opt-in: the select must hold "realsplit"
    # (2026-12-03 ~13:15Z) the real board with the timeframe step pressed as a hand does (--human-tf: rest, press, hold 90 ms,
    # release), as the row clicks already are: what a press-time preparation (#3803 prepareTf) can show. Opt-in: "realh"
    # (2026-12-03 ~18:30Z) real members' arrows refused 'shadow-unreported' 58 of 350: a quick walker presses before the row
    # ahead is drawn. The real board walked quickly (--arrow-gap=150). Opt-in: "realfast"
    ("score-owner-realfast-ab", [f"--board={BOARDS_DIR}/owner-board-1203.json", f"--user-def={BOARDS_DIR}/owner-insidebar-def.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--human-tf=1", "--score-tf-syms=RMD,PRTH,NJR", "--arrow-gap=150"], 13, 0, True),
    ("score-owner-realfast2-ab", [f"--board={BOARDS_DIR}/owner-board-1203.json", f"--user-def={BOARDS_DIR}/owner-insidebar-def.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--human-tf=1", "--score-tf-syms=RMD,PRTH,NJR", "--arrow-gap=150"], 13, 0, True),
    ("score-owner-realh-ab", [f"--board={BOARDS_DIR}/owner-board-1203.json", f"--user-def={BOARDS_DIR}/owner-insidebar-def.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--human-tf=1", "--score-tf-syms=RMD,PRTH,NJR"], 13, 0, True),
    ("score-owner-realh2-ab", [f"--board={BOARDS_DIR}/owner-board-1203.json", f"--user-def={BOARDS_DIR}/owner-insidebar-def.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--human-tf=1", "--score-tf-syms=RMD,PRTH,NJR"], 13, 0, True),
    ("score-owner-realtr-ab", [f"--board={BOARDS_DIR}/owner-board-1203.json", f"--user-def={BOARDS_DIR}/owner-insidebar-def.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--score-trace-flip=plain"], 13, 0, True),
    ("score-owner-realnosp-ab", [f"--board={BOARDS_DIR}/owner-board-1203-nosp.json", f"--user-def={BOARDS_DIR}/owner-insidebar-def.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR"], 13, 0, True),
    ("score-owner-realnouser-ab", [f"--board={BOARDS_DIR}/owner-board-1203.json", "--drop-user=1", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR"], 13, 0, True),
    # (2026-12-03, the tf-menu builder: #3765 (b)+(d) revert A/B) the owner sweep with its timeframe step pinned to the same
    # three symbols on both sides (interactions.mjs --score-tf-syms), twice: the two passes run side by side in two lanes, so
    # ab_reps=2 gives 8 runs a side inside the lane timeout. Opt-in: the select must hold "tfpin"
    ("score-owner-tfpin-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR"], 13, 0, True),
    ("score-owner-tfpin2-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR"], 13, 0, True),
    # (2026-12-03, the lead: a fresh baseline after #3765 + #3758) the traced owner sweep, tf step pinned to RMD, PRTH, NJR, with
    # traces of its first 20 arrow flips, its tf step and its pan (stacks + invalidation tracking: element counts and forcers,
    # not ms), twice: two identical passes in two lanes (ab_reps=1 gives 4 runs a side). Timings from the plain tfpin passes.
    # Opt-in: the select must hold "basetrace"
    ("score-owner-basetrace-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--score-trace-flip=1", "--score-trace-tf=1", "--score-trace-pan=1"], 13, 0, True),
    ("score-owner-basetrace2-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=2400", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--score-tf-syms=RMD,PRTH,NJR", "--score-trace-flip=1", "--score-trace-tf=1", "--score-trace-pan=1"], 13, 0, True),
    # (2026-12-02) the same sweep with the chart overlays' blur off on side B (rig.mjs --noblur-side): dispatch with
    # base_ref = build_ref, so the A/B difference is the blur alone
    ("score-owner-noblur-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--arm-list=1", "--pattern=score", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1", "--noblur-side=B"], 13, 0, True),
    # (2026-12-01) the same with NO list pressed first: who takes the arrows when no list is active (the Themes steal,
    # fix/arrows-active-list); the walk is graded as ever (the symbol changes on every linked chart)
    ("score-owner-noarm-ab", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--pattern=score", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1"], 13, 0, True),
    # (2026-12-01, the lead: A/B on one machine) the same sweep, ABBA in one job: base and build interleaved on the same runner
    ("score-m9h-ab", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=score", "--run-timeout-s=1800", "--light-sampler=1", "--no-paint-probe=1", "--human-click=1"], 13, 0, True),
    # (2026-12-01, step 5.1) arrow flips on the scoreboard board with Chromium traces + invalidation tracking: who forces layout in the key task
    ("trace-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=down", "--flips=12", "--dwell=1500", "--trace=3,6,9", "--trace-invalidation=1"], 13, 0, False),
    ("trace-m9", [f"--board={BOARDS_DIR}/mem9-board.json", "--board-all=1", "--pattern=down", "--flips=12", "--dwell=1500", "--trace=3,6,9", "--trace-invalidation=1"], 13, 0, False),
    # (2026-12-01) the same on the owner's board (his two charts and five linked widgets): what the press's React commit restyles and lays out
    ("trace-owner", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--pattern=down", "--flips=12", "--dwell=1500", "--trace=3,6,9", "--trace-invalidation=1"], 13, 0, False),
    # (2026-12-02, run 46831408511) ⛔ THE THREE PASSES ABOVE ARE FOR ELEMENT COUNTS AND INVALIDATION ROOTS ONLY. Their
    # MILLISECONDS ARE INFLATED: with invalidation tracking on, every class change emits an event carrying a 200-frame JS
    # stack (31 KB), a flat 5-6 ms each at 4x: 47-54 ms of a 97-120 ms key task was the tracking itself, and every restyled
    # element emits one too, so the side that restyles more is inflated more. Quote timings only from the plain passes
    # below (the same walk, the same traces, no invalidation tracking) or from the scoreboard.
    ("trace-m1-plain", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=down", "--flips=12", "--dwell=1500", "--trace=3,6,9"], 13, 0, False),
    ("trace-owner-plain", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--pattern=down", "--flips=12", "--dwell=1500", "--trace=3,6,9"], 13, 0, False),
    # (2026-12-02, #3744) the same two walks with NEXT-BUCKET synthetic ticks every 3 s (base changes of live keys, as in
    # the session, at any hour): the hidden feed counters (out.hiddenFeed), freshens, pending-at-press and stale
    # refusals per press kind (out.dbPress), what was sent (out.bucketTicks). No traces: the timings are the plain ones.
    ("ticks-m1", [f"--board={BOARDS_DIR}/one-fifteen-board.json", "--pattern=down", "--flips=24", "--dwell=1500", "--bucket-ticks=3000"], 13, 0, False),
    ("ticks-owner", [f"--board={BOARDS_DIR}/owner-board.json", "--board-others=1", "--pattern=down", "--flips=24", "--dwell=1500", "--bucket-ticks=3000"], 13, 0, False),
    ("ticks-tf", ["--tf=D", "--pattern=tf", "--tf-syms=2", "--dwell=2500", "--bucket-ticks=3000"], 4, 0, False),
    # (2026-12-01) one symbol's toolbar timeframes with V8's sampling heap profile of the 4h press (flip 7: 1,5,15,30,45,60,120,240 from D) and the next
    ("tf4h-heap", ["--tf=D", "--pattern=tf", "--tf-syms=1", "--dwell=2500", "--heap-sample=7,8"], 4, 0, False),
    # the same with every press's bars / hist answers captured (the lead: which answer lands when a card's rows fall or it blanks)
    ("scangrid-cap", ["--tf=D", "--pattern=scangrid", "--act-n=8", "--act-dwell=3000", "--scangrid-net=1"], 13, 0, True),
    ("live-m5h1", [f"--board={BOARDS_DIR}/m5h1-board.json", "--pattern=live", "--live-ms=240000", "--live-synthetic=20"], 13, 0, True),
    # (2026-11-30, the owner: today's live open, end to end) one symbol per pass on the rig's own 1m + 5m board, the fixed list
    # holding them all (the workflow's `tickers`), each pass clicking its own row; the window opens at --live-start-at (UTC)
    # and runs 15 min in 5-min chunks. Four browsers at once (2 accounts): the passes run in waves of four, in this order
    # each WAVE its own window (dispatched apart: a lane job holds one pass, so its artifact lands minutes after its window):
    # the open (9:30-9:45 ET), ~10:30 and ~12:00 ET; --live-end-at makes the pass's later sequential runs (ABBA) 10 s each
    *[(f"live-{s}", ["--tf=1", "--tf2=5", "--pattern=live", "--live-ms=900000", f"--live-sym={s}", "--one-run=1", "--run-timeout-s=1500"], 13, 0, True)
      for wave, (st, en) in (((("SPY", "NVDA", "TSLA", "AEHR")), ("14:29:30", "14:45:00")),
                             ((("QQQ", "AAPL", "AMD", "CRSR")), ("15:29:30", "15:45:00")),
                             ((("META", "PLTR", "SMCI", "BAND")), ("16:59:30", "17:15:00")))
      for s in wave],
    # (2026-11-30, the lead: #3452 cuts live receive->paint) a SAME-MINUTE live A/B: side B of the same names in their own passes
    # (--one-run=B), run beside the A-side passes in other lanes; the QQQ trace on B
    *[(f"live-{s}-B", ["--tf=1", "--tf2=5", "--pattern=live", "--live-ms=900000", f"--live-sym={s}", "--one-run=B", "--run-timeout-s=1500",
                       *(["--live-trace-ms=60000"] if s == "QQQ" else [])], 13, 0, True) for s in ("QQQ", "AAPL")],
    # (2026-11-30, the lead: the probe may inflate receive->paint; the tail is GC) the NOON set, all on one side at once: QQQ with
    # the probe ON and OFF (--no-paint-probe + --live-probe=0), each with a 60 s trace (CPU profiler on); AAPL with 60 s of
    # allocation sampling
    *[(name, ["--tf=1", "--tf2=5", "--pattern=live", "--live-ms=900000", f"--live-sym={sym}", "--one-run=1", "--run-timeout-s=1500", *extra], 13, 0, True)
      for name, sym, extra in (("live-QQQ-pon-tr", "QQQ", ["--live-trace-ms=60000"]),
                               ("live-QQQ-poff-tr", "QQQ", ["--live-trace-ms=60000", "--no-paint-probe=1", "--live-probe=0"]),
                               ("live-AAPL-heap", "AAPL", ["--live-heap-ms=60000"]))],
    # (2026-11-30, the lead) THE CLOSE: 15:45-16:05 ET (20:44:30-21:06Z), the board default and fully zoomed out, the server's
    # latency instruments on (--live-lat: sent_ms / ingest_ms per frame); a run that starts after the window takes 10 s
    # (--live-end-at), so each pass's artifact lands minutes after the close
    *[(f"livec-{s}-{z}", ["--tf=1", "--tf2=5", "--pattern=live", "--live-ms=1290000", f"--live-sym={s}", "--live-start-at=20:44:30",
                          "--live-end-at=21:06:00", "--live-lat=1", "--one-run=1", "--run-timeout-s=3000", *(["--zoom-out-max=1"] if z == "zo" else [])], 13, 0, True)
      for s, z in (("SPY", "def"), ("SPY", "zo"), ("NVDA", "def"), ("AEHR", "def"))],
    # ⭐ (2026-11-30, the lead: #3497, the update-only chart path) SPY live, 10 min, lat=1, the same minutes on both sides: the
    # default and zoomed-out views as A (base) and B (the build) at once (four browsers, two accounts); then on B the
    # scroll check (scrollread.py): a view scrolled back must not move at a roll, one at the right edge moves exactly one bar
    # windows baked in (UTC, the open of 2026-12-01; each run waits for its own, so all three dispatch early and build in
    # parallel): l97 14:31-14:41, l97c 14:42-14:52, scroll 14:53-15:03
    *[(f"l97-{z}-{side}", ["--tf=1", "--tf2=5", "--pattern=live", "--live-ms=600000", "--live-sym=SPY", "--live-lat=1", "--live-start-at=14:31:00", "--live-end-at=14:41:00", f"--one-run={'1' if side == 'A' else 'B'}",
                          "--run-timeout-s=1500", *(["--zoom-out-max=1"] if z == "zo" else [])], 13, 0, True)
      for z in ("def", "zo") for side in ("A", "B")],
    # (the lead) lightweight-charts CONFLATION A/B on the zoomed-out 1m (the flag through the workflow's build_env on B): the
    # draw cost (receive -> paint, long tasks) and a PNG of the plot at each chunk's end with the series' visible high / low
    *[(f"l97c-zo-{side}", ["--tf=1", "--tf2=5", "--pattern=live", "--live-ms=600000", "--live-sym=SPY", "--live-lat=1", "--live-start-at=14:42:00", "--live-end-at=14:52:00", f"--one-run={'1' if side == 'A' else 'B'}",
                           "--run-timeout-s=1500", "--zoom-out-max=1", "--live-shot=1", "--live-chunk-ms=120000"], 13, 0, True) for side in ("A", "B")],
    # (2026-12-01, the smoothness builder) the zoomed-out SPY 1m + 5m board live, conflation ON and OFF on ONE build (the
    # switch through localStorage `uct.conflation`), any time of the session: 4 min each, a 60 s Chromium trace (CPU profiler)
    # from minute 1; what the long frames between rolls are and whether a roll falls back to a full setData
    *[(f"lzo-tr-{m}", ["--tf=1", "--tf2=5", "--pattern=live", "--live-ms=240000", "--live-sym=SPY", "--live-lat=1", "--one-run=B",
                      "--run-timeout-s=1200", "--zoom-out-max=1", "--live-trace-ms=60000", f"--ls=uct.conflation={v}"], 13, 0, True)
      for m, v in (("on", "1"), ("off", "0"))],
    *[(f"l97-scroll-{m}", ["--tf=1", "--tf2=5", "--pattern=live", "--live-ms=600000", "--live-sym=SPY", "--live-lat=1", "--live-start-at=14:53:00", "--live-end-at=15:03:00", "--one-run=B",
                           f"--live-scroll={m}", "--run-timeout-s=1500"], 13, 0, True) for m in ("back", "edge")],
]


#: (the lead, 2026-11-28) a ticker is eligible again this many days after its last run: every pass's browser profile is
#: fresh, so the CLIENT side (IndexedDB, the HTTP cache, the bars pack) is cold again; the server-side stores (the
#: origin's bars, the edge, R2) may still be warm, so a reused ticker is recorded per pass and graded apart (grade.py
#: "TICKERS reused"), and never-used names are always handed out first. --reuse-after-days -1 = never reuse.
#: (the lead's policy call, 2026-11-29: 14 -> 2) the server and edge caches cool within hours, so a name last used two or
#: more days ago is still a cold path; it stays graded apart as 'reused', and never-used names still go first while they last.
#: Never add OTC or other venues to the pool to make more never-used names: members do not chart them. Railed in self_check.
REUSE_AFTER_DAYS = 2.0
#: --fixed-tickers: a symbol (the workflow `tickers` input is typed by a person; anything else refuses)
FIXED_TICKER_RE = re.compile(r"[A-Z][A-Z0-9.-]{0,7}")


#: (2026-11-28, the lead) which part of the pool a sweep draws from: "all" (never-used first, the default) or "cap" (the
#: cap universe only, never the ledger's `pool.wide`): an A/B of product speed on the population the claims are made on.
#: ⭐ (the lead's ruling) "cap" MAY REUSE cap names inside the reuse window: never-used ones still go first, every reused
#: name is recorded and graded 'reused', and both sides of an A/B get the same names, so the comparison stays fair. The
#: default "all" keeps the window (cold coverage is the default sweep's job).
POOLS = ("all", "cap")
#: (2026-11-28, dated A/B 46209241352: every COV-date-D-typed switch was EARLIEST_BARS) a DATED pass draws this many times
#: its names again as spare candidates (`dateExtra`, the rig's --date-extra): the rig puts the names listed by the date
#: first (their /api/ticker-ipo first-listing day) and uses the spares only to replace names listed after it. Every spare
#: is recorded in the ledger as used (the rig read its listing day; never cold-claimed again).
DATE_EXTRA_X = 2

#: (the lead, 2026-11-29: the pool ran dry, 5,800 of 5,742 names used in ~1.5 days) FRESH NAMES ONLY WHERE COLDNESS IS
#: MEASURED. A WARM interaction (every ACT- pass except the opens: pan, wheel, hover, ext, range, resize, search, ...)
#: acts on a chart already loaded, so its names come from the cap universe with reuse, used names FIRST, never-used ones
#: only when no used name is left; each is recorded and graded 'reused'. Cold passes (every COV- pass, ACT-open*, the
#: dated ones) keep the never-used-first rule and the reuse window.
#: the memory probes on boards of 1/4/9 charts measure what the layers HOLD, not a cold load: warm too
#: (2026-12-02) interaction passes that run only when the select holds their keyword (the default ACT select stays as it was)
ACT_OPTIN = {"ACT-score-owner-traces-ab": "traces", "ACT-score-owner-rest-ab": "rest", "ACT-score-owner-tfpin-ab": "tfpin", "ACT-score-owner-tfpin2-ab": "tfpin", "ACT-score-owner-basetrace-ab": "basetrace", "ACT-score-owner-basetrace2-ab": "basetrace", "ACT-score-owner-flagab-ab": "flagab", "ACT-score-owner-flagab2-ab": "flagab", "ACT-score-owner-flagtr-ab": "flagtr", "ACT-score-owner-flagtr2-ab": "flagtr", "ACT-score-owner-arrowtr-ab": "arrowtr", "ACT-score-owner-arrowtr2-ab": "arrowtr", "ACT-score-owner-real-ab": "real", "ACT-score-owner-real2-ab": "real", "ACT-score-owner-realtr-ab": "realsplit", "ACT-score-owner-realnosp-ab": "realsplit", "ACT-score-owner-realnouser-ab": "realsplit", "ACT-score-owner-realh-ab": "realh", "ACT-score-owner-realh2-ab": "realh", "ACT-score-owner-realfast-ab": "realfast", "ACT-score-owner-realfast2-ab": "realfast"}
WARM_PASSES = {"COV-MEM50-1", "COV-MEM50-4", "COV-MEM50-9", "COV-MEM50-4-shadows", "COV-MEM50-9-shadows", "COV-MEM50-4-no4l", "COV-MEM50-4-shadows-no4l"}


def is_warm(p: dict) -> bool:
    if str(p.get("name", "")) in WARM_PASSES:
        return True
    return str(p.get("kind", "")).startswith("act") and not str(p.get("name", "")).startswith("ACT-open")


def allocate(sel: list[dict], led: dict, sweep: str, reuse_after_days=REUSE_AFTER_DAYS, pool_sel: str = "all") -> tuple[dict, dict]:
    """(tickers per pass, the ledger with this sweep's runs appended). Seeded by the sweep id, so a re-plan of the
    same sweep against the same ledger draws the same names. NEVER-USED tickers first; then (reuse_after_days not
    None) tickers whose every run is older than that; refuses rather than reuse a recent one. Each pass's pick names
    its reused tickers (`reused`), and so does its ledger run."""
    wide_pool = {str(x).upper() for x in ((led.get("pool") or {}).get("wide") or [])}
    ever = L.used(led, None)
    recent = ever if reuse_after_days is None else L.used(led, reuse_after_days)
    if pool_sel == "cap":
        recent = set()   # the lead's ruling: a cap-pool sweep may reuse any cap name (graded 'reused'), never-used first
    pool = [t.upper() for t in dict.fromkeys((led.get("pool") or {}).get("tickers", []))]
    if pool_sel == "cap":
        pool = [t for t in pool if t not in wide_pool]
    never = [t for t in pool if t not in ever]
    again = [t for t in pool if t in ever and t not in recent]
    extra_n = lambda p: (p["list"] + p["typed"]) * DATE_EXTRA_X if p.get("kind") == "date" else 0  # noqa: E731
    warm_sel = [p for p in sel if is_warm(p)]
    sel = [p for p in sel if not is_warm(p)]
    need = sum(p["list"] + p["typed"] + extra_n(p) for p in sel)
    if len(never) + len(again) < need:
        raise SystemExit(f"REFUSED: {len(never)} never-used and {len(again)} reusable (last used over {reuse_after_days} days ago) tickers "
                         f"in a {len(pool)}-ticker {'cap-universe ' if pool_sel == 'cap' else ''}pool, for {need}: rebuild the pool (ledger.py repool) "
                         "or wait for the reuse window")
    rnd = random.Random(f"speed-rig:{sweep}")
    rnd.shuffle(never)
    rnd.shuffle(again)
    free = never + again
    picks, k = {}, 0
    at = L.now()
    for p in sel:
        lst, typed = free[k:k + p["list"]], free[k + p["list"]:k + p["list"] + p["typed"]]
        k += p["list"] + p["typed"]
        spare = free[k:k + extra_n(p)]
        k += len(spare)
        allp = lst + typed + spare
        reused = [t for t in allp if t in ever]
        # (2026-11-28, the wide pool) the names from outside the cap universe (ledger `pool.wide`): graded apart too
        wide = [t for t in allp if t in wide_pool]
        picks[p["name"]] = {"list": lst, "typed": typed, "reused": reused, **({"wide": wide} if wide else {}), **({"dateExtra": spare} if spare else {})}
        run = {"id": f"cloud/{sweep}/{p['name']}", "at": at, "source": "cloud", "tickers": allp}
        if reused:
            run["reused"] = reused
        led.setdefault("runs", []).append(run)
    # the warm passes: cap names not taken by this sweep's cold passes, USED first (shuffled), never-used last
    taken = set(free[:k])
    cap = [t for t in pool if t not in wide_pool] if pool_sel != "cap" else pool
    used_cap = [t for t in cap if t in ever and t not in taken]
    fresh_cap = [t for t in cap if t not in ever and t not in taken]
    rnd.shuffle(used_cap)
    rnd.shuffle(fresh_cap)
    wfree = used_cap + fresh_cap
    wneed = sum(p["list"] + p["typed"] for p in warm_sel)
    if len(wfree) < wneed:
        raise SystemExit(f"REFUSED: {len(wfree)} cap names left for {wneed} warm-interaction names")
    wk = 0
    for p in warm_sel:
        lst, typed = wfree[wk:wk + p["list"]], wfree[wk + p["list"]:wk + p["list"] + p["typed"]]
        wk += p["list"] + p["typed"]
        allp = lst + typed
        reused = [t for t in allp if t in ever]
        picks[p["name"]] = {"list": lst, "typed": typed, "reused": reused, "warm": True}
        run = {"id": f"cloud/{sweep}/{p['name']}", "at": at, "source": "cloud", "tickers": allp}
        if reused:
            run["reused"] = reused
        led.setdefault("runs", []).append(run)
    return picks, led


#: browsers one bench account carries at once under isolate=browser (see LANES above: two pass peaks stay under the
#: market-data family's 1200 a minute per member)
PER_ACCOUNT = 2


def lanes(sel: list[dict], isolate: str, accounts: int, per_account: int = PER_ACCOUNT, account_base: int = 1) -> list[dict]:
    """(2026-11-28, parallel sweeps) `account_base`: the first account slot (1 = BENCH_EMAIL, 2 = BENCH_EMAIL_2 ...) this
    sweep's lanes sign in as, so two sweeps at once can use different accounts."""
    b = max(1, int(account_base or 1))
    if isolate == "browser":
        n = max(1, min(len(sel), max(1, accounts) * max(1, per_account)))
        acc = [{"lane": f"L{j + 1:02d}", "slot": b + j % max(1, accounts), "passes": [], "s": 0} for j in range(n)]
    else:
        n = max(1, accounts)
        acc = [{"lane": f"A{j + 1}", "slot": b + j, "passes": [], "s": 0} for j in range(n)]
    for p in sorted(sel, key=lambda p: -SECONDS[p["kind"]]):   # longest first onto the least loaded account
        lane = min(acc, key=lambda a: a["s"])
        lane["passes"].append(p["name"])
        lane["s"] += SECONDS[p["kind"]]
    return [{k: v for k, v in a.items() if k != "s"} for a in acc if a["passes"]]


def build(args, led: dict) -> tuple[dict, dict]:
    allp = passes()
    # (2026-11-28) the interaction passes (ACT-*) run only when the select names them: the default '.*' sweep stays the
    # 45 switch passes it was (its tickers, its wall time), and '^ACT-' (or any regex holding "ACT") runs the new ones
    sel = [p for p in allp if re.search(args.select, p["name"]) and (not p["name"].startswith("ACT-") or "ACT" in args.select)
           and (not p["name"].startswith("COV-tf-axis") or "axis" in args.select)
           and (not p["name"].endswith("-net") and not p["name"].startswith("COV-tf-net") or "net" in args.select)
           and (not p["name"].endswith("-shadows") or "shadows" in args.select)
           and (not p["name"].endswith("-no4l") or "no4l" in args.select)
           and (p["name"] not in ACT_OPTIN or ACT_OPTIN[p["name"]] in args.select)]
    if args.limit:
        sel = sel[:args.limit]
    if not sel:
        raise SystemExit(f"REFUSED: --select {args.select!r} matches no pass")
    rad = getattr(args, "reuse_after_days", REUSE_AFTER_DAYS)
    fixed = [t for t in (getattr(args, "fixed_tickers", "") or "").upper().replace(" ", "").split(",") if t]
    if fixed:
        # (2026-11-29, the arrow p100 hunt; on master 2026-11-30 for COV-tf-axis) --fixed-tickers: EVERY selected pass walks
        # exactly these names (known offenders, or the axis picker's list), recorded in the ledger as reused; never a cold claim
        bad = [t for t in fixed if not FIXED_TICKER_RE.fullmatch(t)]
        if bad or len(fixed) > 60:
            raise SystemExit(f"REFUSED: --fixed-tickers takes up to 60 symbols (A-Z, digits, '.', '-'), not {bad or len(fixed)}")
        picks = {p["name"]: {"list": list(fixed), "typed": [], "reused": list(fixed), "fixed": True} for p in sel}
        at = L.now()
        for p in sel:
            led.setdefault("runs", []).append({"id": f"cloud/{args.sweep_id}/{p['name']}", "at": at, "source": "cloud", "tickers": list(fixed), "reused": list(fixed)})
    else:
        picks, led = allocate(sel, led, args.sweep_id, None if rad is None or rad < 0 else rad, getattr(args, "pool", "all") or "all")
    plan = {"sweep": args.sweep_id, "created": L.now(), "isolate": args.isolate, "dry": bool(args.dry), "common": COMMON,
            "passes": {}, "lanes": lanes(sel, args.isolate, args.accounts, getattr(args, "per_account", PER_ACCOUNT), getattr(args, "account_base", 1))}
    for p in sel:
        pk = picks[p["name"]]
        extra = [f"--isolate={args.isolate}", f"--run-id=cloud/{args.sweep_id}/{p['name']}"]
        if pk["list"]:
            extra.append("--fresh-list=" + ",".join(pk["list"]))
        if pk["typed"]:
            # a re-open pass types its tickers twice: the second three are re-opens of the first
            seq = pk["typed"] * 2 if p["kind"] == "reopen" else pk["typed"]
            extra.append("--typed=" + ",".join(seq))
        if pk.get("reused"):
            extra.append("--reused=" + ",".join(pk["reused"]))   # the rig records them; grade.py grades them apart
        if pk.get("dateExtra"):
            extra.append("--date-extra=" + ",".join(pk["dateExtra"]))   # spares: names listed by the date replace later ones
        if pk.get("wide"):
            extra.append("--wide-pool=" + ",".join(pk["wide"]))   # outside-cap names: grade.py's 'outside-cap' rows
        if p["kind"] == "tabs" or "--kept-tab=1" in p["args"]:
            # (review of #3052) the kept-board arrows pass makes tab layouts too: its own suffix, never the tab pass's
            tag = "kept" if "--kept-tab=1" in p["args"] else p["zoom"]
            extra.append(f"--tab-suffix={re.sub(r'[^0-9A-Za-z]', '', args.sweep_id)[-10:]}{tag}")
        # --cpu-profile=i,j: a CPU profile of those switches, written beside the record as <name>.flip<i>.cpuprofile and
        # uploaded with it. The rig names it per pattern: --cpuprofile (arrows: 700 ms after the key; a tab click: 1.5 s) and
        # --typed-profile (a typed Enter: 1.5 s); both are passed, each pattern reads its own
        cp = getattr(args, "cpu_profile", "") or ""
        # (2026-11-28, the interactions lane) `trace:i,j`: a Chromium TRACE of those actions instead of a profile, on the
        # interaction passes only (interactions.mjs --act-trace: input + latencyInfo + scheduler; the action is untimed)
        # `trace+inv:i,j` (2026-11-29): the same trace with Chromium's invalidation tracking (rig.mjs --trace-invalidation=1)
        inv = cp.startswith("trace+inv:")
        if inv:
            cp = "trace:" + cp[len("trace+inv:"):]
        if cp in ("boot", "boot+first"):
            # (2026-11-29, the cold first open) `boot`: a Chromium trace of this profile's FIRST /charts document, from just
            # before the navigation to the first chart's newest bar + 1.5 s (rig.mjs --boot-trace: every chunk and request,
            # main-thread tasks, V8 samples), saved as <name>.boot.trace.json, and out.bootRes: every resource of that document
            # every pass is a RETURNING member's browser by default (rig.mjs --signed-in-hint, default 1); `boot+first`: the
            # same trace as a FIRST-EVER visit in this browser (no signed-in mark: preferences asked only after /me answers)
            extra += ["--boot-trace=1", *(["--signed-in-hint=0"] if cp == "boot+first" else [])]
        elif cp.startswith("trace:"):
            if p["name"].startswith("ACT-"):
                extra += [f"--act-trace={cp[6:]}"]
            else:
                if inv:
                    extra += ["--trace-invalidation=1"]
                # (2026-11-29) a COV pass: rig.mjs --trace=i,j, a Chromium trace of those switches (devtools timeline:
                # style, layout, paint, raster), saved beside the record as <name>.flip<i>.trace.json
                extra += [f"--trace={cp[6:]}"]
        elif cp:
            extra += [f"--cpuprofile={cp}", f"--typed-profile={cp}"]
        # (2026-12-01, the lead: RUM #3600) --cpu-throttle N: every selected pass runs with the page CPU N x slower (a mid-range
        # member machine; rig.mjs --cpu-throttle), and a longer run timeout to match
        thr = int(getattr(args, "cpu_throttle", 0) or 0)
        if thr > 1:
            extra += [f"--cpu-throttle={thr}"]
        if args.dry:
            extra = ["--dry=1"]
        plan["passes"][p["name"]] = {"args": [*COMMON, *p["args"], *extra], "kind": p["kind"], "board": p["board"], "zoom": p["zoom"],
                                     "tickers": pk}
    # every lane is bound to one account, and no account has more lanes than it may carry at once, so any number of
    # lanes at once keeps each account under its limit; 12 is the larger runner's ceiling
    plan["maxParallel"] = max(1, min(args.max_parallel, 12, len(plan["lanes"])))
    return plan, led


# at most this many profiled switches per pass: each profile is 1-4 MB (100 us samples for 1.5 s)
CPU_PROFILE_MAX = 6
CPU_PROFILE_RE = re.compile(r"all|boot(\+first)?|(trace(\+inv)?:)?\d{1,2}(,\d{1,2}){0," + str(CPU_PROFILE_MAX - 1) + r"}")


def self_check() -> None:
    # --cpu-profile: indices only, bounded; reaches each selected pass's rig arguments, and nothing when unset
    assert CPU_PROFILE_RE.fullmatch("3,4,5") and CPU_PROFILE_RE.fullmatch("0")
    assert CPU_PROFILE_RE.fullmatch("trace:0,1,2")
    assert CPU_PROFILE_RE.fullmatch("all") and not CPU_PROFILE_RE.fullmatch("all,1") and not CPU_PROFILE_RE.fullmatch("trace:all")
    for bad in ("", "3;rm -rf /", "1,2,3,4,5,6,7", "a", "3,", "--x", "trace:", "trace:a", "tracex:1", "trace:1;x"):
        assert not CPU_PROFILE_RE.fullmatch(bad), bad
    led0 = L.empty()
    led0["pool"]["tickers"] = [f"P{i:04d}" for i in range(1100)]
    # (2026-11-29) trace:i,j reaches a COV pass as rig.mjs --trace=i,j (it reached the ACT- passes only)
    class Tr:
        sweep_id, select, limit, isolate, accounts, max_parallel, dry, reuse_after_days, cpu_profile = "tr", "^COV-zo-m1-arrows$", 0, "browser", 1, 1, False, None, "trace:3,4,5"
    ptr, _ = build(Tr, json.loads(json.dumps(led0)))
    assert "--trace=3,4,5" in ptr["passes"]["COV-zo-m1-arrows"]["args"], ptr["passes"]["COV-zo-m1-arrows"]["args"]
    assert not any(a.startswith("--cpuprofile") for a in ptr["passes"]["COV-zo-m1-arrows"]["args"])
    assert "--trace-invalidation=1" not in ptr["passes"]["COV-zo-m1-arrows"]["args"]
    Tr.cpu_profile = "trace+inv:3,4,5"
    pti, _ = build(Tr, json.loads(json.dumps(led0)))
    assert {"--trace=3,4,5", "--trace-invalidation=1"} <= set(pti["passes"]["COV-zo-m1-arrows"]["args"]), pti["passes"]["COV-zo-m1-arrows"]["args"]
    assert CPU_PROFILE_RE.fullmatch("trace+inv:3,4,5")
    # (2026-11-29) `boot` traces the first document of every selected pass, and nothing else
    Tr.cpu_profile = "boot"
    pbt, _ = build(Tr, json.loads(json.dumps(led0)))
    ba = pbt["passes"]["COV-zo-m1-arrows"]["args"]
    assert "--boot-trace=1" in ba and not any(a.startswith(("--trace=", "--cpuprofile", "--act-trace")) for a in ba), ba
    assert not any(a.startswith("--signed-in-hint") for a in ba), ba
    Tr.cpu_profile = "boot+first"
    pbh, _ = build(Tr, json.loads(json.dumps(led0)))
    assert {"--boot-trace=1", "--signed-in-hint=0"} <= set(pbh["passes"]["COV-zo-m1-arrows"]["args"])
    assert CPU_PROFILE_RE.fullmatch("boot+first") and not CPU_PROFILE_RE.fullmatch("boot+hint") and CPU_PROFILE_RE.fullmatch("boot") and not CPU_PROFILE_RE.fullmatch("boot:1") and not CPU_PROFILE_RE.fullmatch("boot,1")

    class C:
        sweep_id, select, limit, isolate, accounts, max_parallel, dry, reuse_after_days, cpu_profile = "cp", "^COV-def-dd-typed$", 0, "browser", 1, 8, False, None, "3,4,5"
    pc, _ = build(C, json.loads(json.dumps(led0)))
    assert {"--cpuprofile=3,4,5", "--typed-profile=3,4,5"} <= set(pc["passes"]["COV-def-dd-typed"]["args"]), pc["passes"]
    C.cpu_profile, C.sweep_id = "", "cp2"
    pc2, _ = build(C, json.loads(json.dumps(led0)))
    assert not any(x.startswith(("--cpuprofile", "--typed-profile")) for x in pc2["passes"]["COV-def-dd-typed"]["args"])
    class Rr:
        sweep_id, select, limit, isolate, accounts, max_parallel, dry, reuse_after_days, cpu_profile = "ro", "^COV-reopen-dd$", 0, "browser", 1, 8, False, None, "3,4,5"
    pr, _ = build(Rr, json.loads(json.dumps(led0)))
    ra = pr["passes"]["COV-reopen-dd"]
    ty = [x for x in ra["args"] if x.startswith("--typed=")]
    t3 = ra["tickers"]["typed"]
    assert len(t3) == 3 and len(set(t3)) == 3 and ty == ["--typed=" + ",".join(t3 + t3)], (ty, t3)
    assert {"--cpuprofile=3,4,5", "--typed-profile=3,4,5"} <= set(ra["args"]) and "--pattern=typed" in ra["args"]
    allp = passes()
    names = [p["name"] for p in allp]
    axis = [n for n in names if n.startswith("COV-tf-axis")]
    assert sorted(axis) == ["COV-tf-axis-def", "COV-tf-axis-scan-def", "COV-tf-axis-scan-zo", "COV-tf-axis-zo"], axis
    assert all("--tf-syms=all" in p["args"] and "--pattern=tf" in p["args"] for p in allp if p["name"] in axis)
    assert [n for n in names if n.startswith("COV-tf-net")] == ["COV-tf-net-zo", "COV-tf-net-force-zo", "COV-tf-net-stamp-zo", "COV-tf-net-bump-zo", "COV-tf-net-logctl-zo"]
    assert sorted(n for n in names if n.endswith("-net")) == ["COV-MEM50-9-net", "COV-def-m1-arrows-net", "COV-rand-m1m15-net", "COV-rand-m1m5-net", "COV-tf-def-net"]
    optin = set(axis) | {"COV-tf-net-zo", "COV-tf-net-force-zo", "COV-tf-net-stamp-zo", "COV-tf-net-bump-zo", "COV-tf-net-logctl-zo", "COV-MEM50-9-net",
                          "COV-def-m1-arrows-net", "COV-tf-def-net", "COV-rand-m1m5-net", "COV-rand-m1m15-net",
                          "COV-MEM50-4-shadows", "COV-MEM50-9-shadows", "COV-MEM50-4-no4l", "COV-MEM50-4-shadows-no4l", "COV-trace-m1-no4l"} | set(ACT_OPTIN)
    sh = {p["name"]: p for p in allp if p["name"].endswith("-shadows")}
    assert sorted(sh) == ["COV-MEM50-4-shadows", "COV-MEM50-9-shadows"], sorted(sh)
    for n in (4, 9):   # the cap-2 pass plus the measurement key, nothing else: the pair differs in the cap alone
        ctl = next(p for p in allp if p["name"] == f"COV-MEM50-{n}")
        assert [a for a in sh[f"COV-MEM50-{n}-shadows"]["args"] if a not in ctl["args"]] == [f"--ls=uct.maxShadows.measure={n}"]
        assert not any("maxShadows" in a for a in ctl["args"])
    allp = [p for p in allp if p["name"] not in optin]   # opt-in: the default-sweep counts below are the 49 passes' own
    names = [n for n in names if n not in optin]
    acts_in = [a for a in ACT_PASSES if f"ACT-{a[0]}" not in ACT_OPTIN]
    assert len(names) == 49 + len(acts_in) and len(set(names)) == len(names), len(names)
    need = sum(p["list"] + p["typed"] for p in allp)
    assert need == 479 + 3 * 51 + sum(a[2] + a[3] for a in acts_in), need
    # the interaction passes: their own names (a ^COV- select never runs them), each a known rig pattern
    acts = [p for p in allp if p["name"].startswith("ACT-")]
    assert len(acts) == len(acts_in) and all(any(a.startswith("--pattern=") for a in p["args"]) for p in acts)
    assert not any(re.search("^COV-", p["name"]) for p in acts)
    known = {"godate", "pan", "wheel", "hover", "ind", "ext", "range", "search", "wlswitch", "layout", "resize", "bg", "open", "reopen", "popup", "live", "scangrid", "pageswitch", "smooth", "score", "diag"}
    pats = {next(a.split("=", 1)[1] for a in p["args"] if a.startswith("--pattern=")) for p in acts}
    # (2026-11-29) an ACT pass may also run the switch pattern ('down') with a diagnostic (arrows-ladder-m1)
    assert known <= pats and pats - known <= {"down", "tf"}, "a pattern without a pass or a pass without a pattern"
    names = [n for n in names if n.startswith("COV-")]   # the sweep checks below are the switch passes' own (475 tickers)
    led = L.empty()
    led["pool"]["tickers"] = [f"T{i:04d}" for i in range(1300)]
    led["runs"] = [{"id": "pc/x", "at": L.now(), "tickers": [f"T{i:04d}" for i in range(100)]}]

    class A:
        sweep_id, select, limit, isolate, accounts, max_parallel, dry, reuse_after_days = "s1", ".*", 0, "browser", 1, 8, False, None
    plan, led2 = build(A, json.loads(json.dumps(led)))
    assert not any(n.startswith(("COV-tf-axis", "COV-tf-net")) or n.endswith("-net") for n in plan["passes"]), "the default sweep ran an opt-in pass"

    class Ax:
        sweep_id, select, limit, isolate, accounts, max_parallel, dry, reuse_after_days = "ax", "^COV-tf-axis-scan-", 0, "browser", 1, 8, False, None
    pax, _ = build(Ax, json.loads(json.dumps(led)))
    assert sorted(pax["passes"]) == ["COV-tf-axis-scan-def", "COV-tf-axis-scan-zo"], sorted(pax["passes"])
    assert all(len(q["tickers"]["list"]) == 16 for q in pax["passes"].values())
    assert "--zoom-out-max=1" in pax["passes"]["COV-tf-axis-scan-zo"]["args"] and "--zoom-out-max=1" not in pax["passes"]["COV-tf-axis-scan-def"]["args"]
    Ax.sweep_id, Ax.select, Ax.fixed_tickers = "ax2", "^COV-tf-axis-(def|zo)$", "AAA,BBB,FBK"
    pax2, _ = build(Ax, json.loads(json.dumps(led)))
    assert sorted(pax2["passes"]) == ["COV-tf-axis-def", "COV-tf-axis-zo"]
    assert all("--fresh-list=AAA,BBB,FBK" in q["args"] and "--tf-syms=all" in q["args"] for q in pax2["passes"].values()), "the axis pass does not walk the picked names"
    assert all("--reused=AAA,BBB,FBK" in q["args"] for q in pax2["passes"].values()), "fixed names not tagged reused"
    Ax.fixed_tickers = "BTBT,evil;rm"
    try:
        build(Ax, json.loads(json.dumps(led)))
        raise AssertionError("a bad fixed ticker was accepted")
    except SystemExit as e:
        assert "REFUSED" in str(e)
    got = [t for p in plan["passes"].values() for t in p["tickers"]["list"] + p["tickers"]["typed"]]
    assert len(got) == 479 + 3 * 51 and len(set(got)) == len(got), "two passes share a ticker"
    # (dated A/B 46209241352) each DATED pass also draws DATE_EXTRA_X times its names as spares, told to the rig; no name is
    # shared with any other pass's names or spares, and the ledger records the spares as used
    spares = [t for p in plan["passes"].values() for t in p["tickers"].get("dateExtra", [])]
    dated = [n for n, p in plan["passes"].items() if p["kind"] == "date"]
    assert dated and all(len(plan["passes"][n]["tickers"].get("dateExtra", [])) == DATE_EXTRA_X * (len(plan["passes"][n]["tickers"]["list"]) + len(plan["passes"][n]["tickers"]["typed"])) for n in dated)
    assert all(any(a == "--date-extra=" + ",".join(plan["passes"][n]["tickers"]["dateExtra"]) for a in plan["passes"][n]["args"]) for n in dated), "the rig is not told the spares"
    assert not any(p["tickers"].get("dateExtra") for n, p in plan["passes"].items() if n not in dated), "a pass that is not dated drew spares"
    assert len(set(got + spares)) == len(got) + len(spares) == 567 + 3 * 51, "a spare is shared"
    assert set(spares) <= {t for r in led2["runs"] for t in r["tickers"]}, "a spare was not recorded in the ledger"
    cold_got = [t for n, p in plan["passes"].items() if n not in WARM_PASSES for t in p["tickers"]["list"] + p["tickers"]["typed"]]
    assert not set(cold_got) & {f"T{i:04d}" for i in range(100)}, "a ticker an earlier run used was handed out to a cold pass"
    warm_got = [t for n in WARM_PASSES if n in plan["passes"] for t in plan["passes"][n]["tickers"]["list"]]   # (the -shadows pair is opt-in)
    assert set(warm_got) >= {f"T{i:04d}" for i in range(100)}, "the warm memory passes did not take the used names first"
    # browser lanes on ONE account: PER_ACCOUNT lanes, every pass once, never more lanes per account than it may carry
    flat1 = [n for ln in plan["lanes"] for n in ln["passes"]]
    assert len(led2["runs"]) == 1 + 49 and len(plan["lanes"]) == PER_ACCOUNT and plan["maxParallel"] == PER_ACCOUNT, plan["lanes"]
    assert sorted(flat1) == sorted(names) and {ln["slot"] for ln in plan["lanes"]} == {1}
    A.sweep_id, A.accounts = "s1b", 4
    planb, _ = build(A, json.loads(json.dumps(led)))
    per_slot = {}
    for ln in planb["lanes"]:
        per_slot[ln["slot"]] = per_slot.get(ln["slot"], 0) + 1
    assert len(planb["lanes"]) == 8 and planb["maxParallel"] == 8 and per_slot == {1: 2, 2: 2, 3: 2, 4: 2}, (per_slot, planb["maxParallel"])
    assert sorted(n for ln in planb["lanes"] for n in ln["passes"]) == sorted(names)
    A.accounts = 1
    # a second sweep on the updated ledger never meets the first
    A.sweep_id = "s2"
    plan2, _ = build(A, json.loads(json.dumps(led2)))
    got2 = {t for n, p in plan2["passes"].items() if n not in WARM_PASSES for t in p["tickers"]["list"] + p["tickers"]["typed"]}
    assert not got2 & set(cold_got), "a second sweep's cold pass met the first sweep's names"
    # and a third has too few names left: refused, never reused
    A.sweep_id = "s3"
    led3 = json.loads(json.dumps(led2))
    led3["runs"].append({"id": "s2-all", "at": L.now(), "tickers": sorted(got2)})
    try:
        build(A, led3)
        raise AssertionError("an exhausted pool was not refused")
    except SystemExit as e:
        assert "REFUSED" in str(e)
    # THE WIDE POOL: a pick names its outside-cap names (the ledger's pool.wide) and the rig is told them
    ledw = L.empty()
    ledw["pool"]["tickers"] = [f"W{i:04d}" for i in range(1700)]
    ledw["pool"]["wide"] = [f"W{i:04d}" for i in range(1100, 1700)]
    A.sweep_id = "w1"
    planw, _ = build(A, ledw)
    wset = set(ledw["pool"]["wide"])
    for p in planw["passes"].values():
        picked = p["tickers"]["list"] + p["tickers"]["typed"] + p["tickers"].get("dateExtra", [])
        assert p["tickers"].get("wide", []) == [t for t in picked if t in wset], p["tickers"]
        if p["tickers"].get("wide"):
            assert any(a == "--wide-pool=" + ",".join(p["tickers"]["wide"]) for a in p["args"]), "the rig is not told the outside-cap names"
    assert any(p["tickers"].get("wide") for p in planw["passes"].values()), "no pass drew an outside-cap name from a pool half of them"
    # --pool=cap: the cap universe only, never a pool.wide name; refused (named as the cap pool) when it has too few
    A.pool = "cap"
    A.sweep_id = "w2"
    ledcap = L.empty()
    ledcap["pool"]["tickers"] = list(ledw["pool"]["tickers"])
    ledcap["pool"]["wide"] = list(ledw["pool"]["wide"])
    planc, _ = build(A, json.loads(json.dumps(ledcap)))
    capn = {t for p in planc["passes"].values() for t in p["tickers"]["list"] + p["tickers"]["typed"]}
    assert capn and not capn & wset and not any(p["tickers"].get("wide") for p in planc["passes"].values()), "a cap-pool sweep drew a wide name"
    # a cap pool used inside the window is REUSED (the lead's ruling), every name tagged 'reused'; the never-used go first
    ledc = json.loads(json.dumps(ledcap))
    capall = [t for t in ledw["pool"]["tickers"] if t not in wset]
    ledc["runs"].append({"id": "cap-spent", "at": L.now(), "tickers": capall[:-100]})
    plancr, _ = build(A, ledc)
    gotc = [t for p in plancr["passes"].values() for t in p["tickers"]["list"] + p["tickers"]["typed"] + p["tickers"].get("dateExtra", [])]
    reusedc = [t for p in plancr["passes"].values() for t in p["tickers"]["reused"]]
    assert set(capall[-100:]) <= set(gotc), "the never-used cap names did not all go first"
    assert set(reusedc) == set(gotc) - set(capall[-100:]) and not set(gotc) & wset, "a reused cap name went untagged"
    # ...and the default pool keeps the window: the same ledger with the wide names spent too refuses
    A.pool = "all"
    leda = json.loads(json.dumps(ledc))
    leda["runs"].append({"id": "wide-spent", "at": L.now(), "tickers": sorted(wset)})
    try:
        build(A, leda)
        raise AssertionError("the default pool reused inside the window")
    except SystemExit as e:
        assert "REFUSED" in str(e), e
    # a cap pool smaller than the sweep is still refused, naming the cap-universe pool
    A.pool = "cap"
    ledt = L.empty()
    ledt["pool"]["tickers"] = [f"T{i:03d}" for i in range(50)]
    try:
        build(A, ledt)
        raise AssertionError("a cap pool too small was not refused")
    except SystemExit as e:
        assert "cap-universe" in str(e), e
    A.pool = "all"
    assert any(n == "COV-zo-m1-fast" and "--dwell=200" in p["args"] for n, p in planw["passes"].items()), "no fast-repeat pass"
    # THE REUSE RULE: never-used names first; then names whose every run is older than the window, each pass naming
    # the ones it reuses (and its ledger run too); a name used inside the window is never handed out
    old = "2026-01-01T00:00:00+00:00"
    ledr = L.empty()
    ledr["pool"]["tickers"] = [f"R{i:04d}" for i in range(700)]
    ledr["runs"] = [{"id": "pc/old", "at": old, "tickers": [f"R{i:04d}" for i in range(0, 300)]},
                    {"id": "pc/recent", "at": L.now(), "tickers": [f"R{i:04d}" for i in range(300, 400)]},
                    {"id": "pc/both", "at": old, "tickers": ["R0350"]}]
    # (the reuse rule's counts are the 45 cold-capable passes'; the warm memory passes are railed above)
    A.select = r"^(?!COV-MEM50-\d).*"
    A.sweep_id, A.reuse_after_days = "r1", 14.0
    planr, ledr2 = build(A, json.loads(json.dumps(ledr)))
    allr = [t for p in planr["passes"].values() for t in p["tickers"]["list"] + p["tickers"]["typed"] + p["tickers"].get("dateExtra", [])]
    reused = [t for p in planr["passes"].values() for t in p["tickers"]["reused"]]
    nums = lambda ts: {int(t[1:]) for t in ts}  # noqa: E731
    assert len(allr) == 567 and len(set(allr)) == 567
    assert nums([t for t in allr if t not in reused]) == set(range(400, 700)), "the never-used names did not all go first"
    assert len(reused) == 267 and nums(reused) <= set(range(0, 300)), "a reused name was not an old one"
    assert not nums(allr) & set(range(300, 400)), "a name used inside the window was handed out"
    runs = {r["id"]: r for r in ledr2["runs"]}
    assert sum(len(r.get("reused", [])) for r in runs.values()) == 267
    for p in planr["passes"].values():
        if p["tickers"]["reused"]:
            assert any(a == "--reused=" + ",".join(p["tickers"]["reused"]) for a in p["args"]), "the rig is not told which names are reused"
    # with reuse off (-1 / None) the same ledger is refused
    A.sweep_id, A.reuse_after_days = "r2", None
    try:
        build(A, json.loads(json.dumps(ledr)))
        raise AssertionError("reuse off still reused")
    except SystemExit as e:
        assert "REFUSED" in str(e)
    A.reuse_after_days = None
    # (2026-11-29) THE DEFAULT WINDOW IS 2 DAYS (the lead's policy call): the constant, the CLI default, and the behaviour.
    # A name last used 3 days ago is handed out (tagged 'reused') after the never-used; one used 1 day ago never is.
    assert REUSE_AFTER_DAYS == 2.0, f"REUSE_AFTER_DAYS is {REUSE_AFTER_DAYS}: the lead's ruling (2026-11-29) is 2 days"
    assert build_parser().get_default("reuse_after_days") == REUSE_AFTER_DAYS, "--reuse-after-days does not default to REUSE_AFTER_DAYS"
    ago = lambda d: (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=d)).isoformat(timespec="seconds")  # noqa: E731
    ledd = L.empty()
    ledd["pool"]["tickers"] = [f"D{i:04d}" for i in range(700)]
    ledd["runs"] = [{"id": "pc/3d", "at": ago(3), "tickers": [f"D{i:04d}" for i in range(0, 300)]},
                    {"id": "pc/1d", "at": ago(1), "tickers": [f"D{i:04d}" for i in range(300, 400)]}]
    A.sweep_id, A.reuse_after_days = "r3", REUSE_AFTER_DAYS
    pland, _ = build(A, json.loads(json.dumps(ledd)))
    alld = [t for p in pland["passes"].values() for t in p["tickers"]["list"] + p["tickers"]["typed"] + p["tickers"].get("dateExtra", [])]
    reusedd = {t for p in pland["passes"].values() for t in p["tickers"]["reused"]}
    assert set(range(400, 700)) <= nums(alld), "the never-used names did not all go first"
    assert reusedd and nums(reusedd) <= set(range(0, 300)) and reusedd == {t for t in alld if int(t[1:]) < 400}, "a 3-day-old name was not reused, or went untagged"
    assert not nums(alld) & set(range(300, 400)), "a name used 1 day ago was handed out inside the 2-day window"
    A.reuse_after_days = None
    # (2026-11-29) WARM INTERACTIONS REUSE, COLD PASSES STAY FRESH: on a pool whose never-used names are nearly gone, a warm
    # ACT pass is planned from used cap names (graded 'reused'), takes no never-used name while a used one is left, and
    # never refuses; a cold pass (COV- or ACT-open) still gets the never-used names and still refuses when they run out
    ledw2 = L.empty()
    ledw2["pool"]["tickers"] = [f"W{i:03d}" for i in range(300)]
    ledw2["runs"] = [{"id": "spent", "at": L.now(), "tickers": [f"W{i:03d}" for i in range(290)]}]
    warm = [{"name": "ACT-pan-D", "kind": "act", "list": 13, "typed": 0}, {"name": "ACT-hover-D", "kind": "act", "list": 13, "typed": 0}]
    cold = [{"name": "COV-x", "kind": "arrows", "list": 10, "typed": 0}]
    pk, _ = allocate(warm + cold, json.loads(json.dumps(ledw2)), "wr1", 2.0)
    fresh = {f"W{i:03d}" for i in range(290, 300)}
    assert set(pk["COV-x"]["list"]) == fresh, "the cold pass did not get the never-used names"
    wn = pk["ACT-pan-D"]["list"] + pk["ACT-hover-D"]["list"]
    assert len(wn) == 26 and not set(wn) & fresh and set(wn) == set(pk["ACT-pan-D"]["reused"] + pk["ACT-hover-D"]["reused"]), "a warm pass took a fresh name or went untagged"
    assert not set(wn) & set(pk["COV-x"]["list"]) and len(set(wn)) == 26, "a name was shared inside the sweep"
    try:
        allocate([{"name": "ACT-open-m1", "kind": "act", "list": 13, "typed": 0}], json.loads(json.dumps(ledw2)), "wr2", 2.0)
        raise AssertionError("a cold open on a spent pool was planned")
    except SystemExit as e:
        assert "REFUSED" in str(e)
    assert is_warm({"name": "ACT-ext-5", "kind": "act"}) and not is_warm({"name": "ACT-openalloc-m1", "kind": "act"}) and not is_warm({"name": "COV-a", "kind": "arrows"})
    A.select = ".*"
    # (2026-11-29) --fixed-tickers: every selected pass walks exactly the names given, tagged reused; a bad symbol refuses
    A.sweep_id, A.select, A.fixed_tickers = "fx", "^COV-zo-m1-arrows$", "btbt,EVO, FVR"
    planf, ledf = build(A, json.loads(json.dumps(ledr)))
    pf = planf["passes"]["COV-zo-m1-arrows"]
    assert pf["tickers"]["list"] == ["BTBT", "EVO", "FVR"] and "--fresh-list=BTBT,EVO,FVR" in pf["args"] and "--reused=BTBT,EVO,FVR" in pf["args"], pf
    assert ledf["runs"][-1]["tickers"] == ["BTBT", "EVO", "FVR"]
    A.fixed_tickers = "BTBT,evil;rm"
    try:
        build(A, json.loads(json.dumps(ledr)))
        raise AssertionError("a bad fixed ticker was accepted")
    except SystemExit as e:
        assert "REFUSED" in str(e)
    A.fixed_tickers, A.select = "", ".*"
    # (2026-11-28) a sweep on another account: its lanes sign in from that slot on, the same lanes otherwise
    lb = lanes([{"name": f"p{i}", "kind": "arrows"} for i in range(5)], "browser", 2, 2, 3)
    assert sorted({ln["slot"] for ln in lb}) == [3, 4] and len(lb) == 4, lb
    assert {ln["slot"] for ln in lanes([{"name": "p", "kind": "arrows"}], "account", 1, 2, 2)} == {2}
    # account lanes: every pass once, spread over the accounts, one at a time per account
    A.sweep_id, A.isolate, A.accounts = "s4", "account", 3
    plan4, _ = build(A, json.loads(json.dumps(led)))
    flat = [n for ln in plan4["lanes"] for n in ln["passes"]]
    assert sorted(flat) == sorted(names) and len(plan4["lanes"]) == 3 and plan4["maxParallel"] == 3
    # '.*' never runs an interaction pass; '^ACT-' runs all of them and nothing else, with their typed tickers
    class Ac:
        sweep_id, select, limit, isolate, accounts, max_parallel, dry, reuse_after_days, cpu_profile = "ac", "^ACT-", 0, "browser", 1, 8, False, None, ""
    pac, _ = build(Ac, json.loads(json.dumps(led0)))
    # cpu_profile=trace:i,j traces the interaction passes' actions instead of profiling them, and reaches no other pass
    class At(Ac):
        sweep_id, select, cpu_profile = "at", "^(ACT-wheel-D|COV-def-dd-typed)$", "trace:0,1"
    pat, _ = build(At, json.loads(json.dumps(led0)))
    assert "--act-trace=0,1" in pat["passes"]["ACT-wheel-D"]["args"], pat["passes"]["ACT-wheel-D"]["args"]
    assert not any(x.startswith(("--cpuprofile", "--typed-profile", "--act-trace")) for x in pat["passes"]["COV-def-dd-typed"]["args"])
    assert not any(x.startswith(("--cpuprofile", "--typed-profile")) for x in pat["passes"]["ACT-wheel-D"]["args"])
    assert sorted(pac["passes"]) == sorted("ACT-" + a[0] for a in ACT_PASSES if "ACT-" + a[0] not in ACT_OPTIN), sorted(pac["passes"])
    assert any(x.startswith("--typed=") for x in pac["passes"]["ACT-search-D"]["args"]) and any(x.startswith("--fresh-list=") for x in pac["passes"]["ACT-pan-D"]["args"])
    assert not any(n.startswith("ACT-") for n in plan["passes"]), "the default sweep ran an interaction pass"
    print("plan self-check: ok (45 passes, 475 tickers + 88 dated spares, no ticker shared, exhaustion refused, never-used first, reuse only past the window, at most 2 browsers per account)")


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sweep-id")
    ap.add_argument("--out")
    ap.add_argument("--select", default=".*")
    ap.add_argument("--isolate", default="browser", choices=["browser", "account"])
    ap.add_argument("--accounts", type=int, default=1)
    ap.add_argument("--max-parallel", type=int, default=8)
    ap.add_argument("--per-account", type=int, default=PER_ACCOUNT, help="browser isolation: browsers one account carries at once")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--ledger-file", default=None, help="plan against a ledger FILE (offline; nothing is pushed)")
    ap.add_argument("--reuse-after-days", type=float, default=REUSE_AFTER_DAYS,
                    help="a ticker last used more than this many days ago is eligible again, after every never-used one (-1 = never)")
    ap.add_argument("--git-dir", default=None)
    ap.add_argument("--account-base", type=int, default=1, help="the first bench account slot this sweep signs in as (1 = BENCH_EMAIL)")
    ap.add_argument("--fixed-tickers", default="", help="every selected pass walks exactly these symbols (comma list, up to 60; recorded as reused)")
    ap.add_argument("--pool", default="all", choices=list(POOLS), help="all = never-used first (default); cap = the cap universe only")
    ap.add_argument("--cpu-profile", default="", help="switch indices to CPU-profile in every selected pass (e.g. 3,4,5); trace:i,j = a Chromium trace of those ACT actions instead; empty = none")
    ap.add_argument("--cpu-throttle", type=int, default=0, choices=[0, 1, 2, 4, 6], help="every selected pass with the page CPU throttled N x (rig.mjs --cpu-throttle); 0/1 = off")
    ap.add_argument("--self-check", action="store_true")
    return ap


def main() -> int:
    ap = build_parser()
    a = ap.parse_args()
    if a.cpu_profile and not CPU_PROFILE_RE.fullmatch(a.cpu_profile):
        ap.error(f"--cpu-profile takes switch indices like 3,4,5 or trace:0,1 (at most {CPU_PROFILE_MAX}), not {a.cpu_profile!r}")
    if a.self_check:
        L.self_check()
        self_check()
        return 0
    if not (a.sweep_id and a.out):
        ap.error("--sweep-id and --out are required")
    os.makedirs(a.out, exist_ok=True)
    try:
        if a.ledger_file or a.dry:
            led = json.load(open(a.ledger_file, encoding="utf-8")) if a.ledger_file else L.read(a.git_dir)[1]
            plan, _ = build(a, led)
            commit = None
        else:
            holder = {}

            def fn(led):
                plan, new = build(a, led)
                holder["plan"] = plan
                return new, plan
            commit, _, plan = L.update(fn, f"speed-rig ledger: sweep {a.sweep_id} ({a.select})", a.git_dir)
    except L.GitError as e:
        print(str(e), file=sys.stderr)
        return 2
    except L.Conflict as e:
        print(str(e), file=sys.stderr)
        return 1
    plan["ledgerCommit"] = commit
    json.dump(plan, open(os.path.join(a.out, "plan.json"), "w", encoding="utf-8"), indent=1)
    matrix = {"include": [{"lane": ln["lane"], "slot": ln["slot"], "title": ln["passes"][0] if len(ln["passes"]) == 1 else f"{len(ln['passes'])} passes"} for ln in plan["lanes"]]}
    json.dump(matrix, open(os.path.join(a.out, "matrix.json"), "w", encoding="utf-8"))
    n_t = sum(len(p["tickers"]["list"]) + len(p["tickers"]["typed"]) for p in plan["passes"].values())
    print(f"sweep {a.sweep_id}: {len(plan['passes'])} passes in {len(plan['lanes'])} lanes, {plan['maxParallel']} at a time; "
          f"{n_t} never-used tickers{' (dry: the ledger is not written)' if a.dry or a.ledger_file else f', recorded in {L.REF} at {str(commit)[:12]}'}")
    gh = os.environ.get("GITHUB_OUTPUT")
    if gh:
        with open(gh, "a", encoding="utf-8") as f:
            f.write(f"matrix={json.dumps(matrix)}\nmax_parallel={plan['maxParallel']}\npasses={len(plan['passes'])}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
