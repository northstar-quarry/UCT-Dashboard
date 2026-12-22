"""(2026-12-22) AN INTRADAY ALERT READS ANOTHER SYMBOL'S DAY AS IT FORMS (`alert_other_symbols`), behind one switch.

Held here: each alert bar equals the CHART (its own interpreter, run in node) as it stood when that bar closed; a later bar
moves nothing before it; a bar the other symbol's feed is not proven through has NO value (never false, never zero) and is
judged later, not skipped; one request per timeframe per round, capped; a slow or failed one holds nothing back; and with the
switch off nothing is asked and the words are the old ones. The bars-api side is held to its store: no network, whatever symbol.
No network anywhere: bars-api's answer is built by the test, or by the real route over a temporary store.
"""
from __future__ import annotations

import datetime as dt
import math
import random
import threading
import time
from zoneinfo import ZoneInfo

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_other_symbols as aos
from api.services import alert_user_series as aus
from api.services import ast_interpret as ai
from api.services import indicator_alert_evaluator as ev

ET = ZoneInfo("America/New_York")
FLAG = "ALERT_OTHER_SYMBOLS_INTRADAY_ENABLED"
FULL, HALF, SPRING, AUTUMN = "2026-12-22", "2026-12-24", "2026-03-09", "2026-11-02"      # two are the first sessions after a clock change
CLOSE, HIGH, LOW, VOLUME = ({"type": "series", "name": n} for n in ("close", "high", "low", "volume"))


def at(day, hh, mm=0):
    return int(dt.datetime.combine(dt.date.fromisoformat(day), dt.time(hh, mm), ET).timestamp())


def session(day, seed=1, start=100.0, frm=(9, 30), to=(16, 0), skip=(), tf=5):
    rnd, p, out, t = random.Random(seed), start, [], at(day, *frm)
    while t < at(day, *to):
        o, p = p, round(p * (1 + rnd.gauss(0, 0.002)), 2)
        if t not in skip:
            out.append({"t": t, "o": o, "h": round(max(o, p) + 0.05, 2), "l": round(min(o, p) - 0.05, 2), "c": p, "v": 100 + rnd.randrange(900)})
        t += tf * 60
    return out


def weekdays_before(day, n):
    out, d = [], dt.date.fromisoformat(day)
    while len(out) < n:
        d -= dt.timedelta(days=1)
        if d.weekday() < 5:
            out.append(d.isoformat())
    return out[::-1]


def daily(day, seed, n=60, start=100.0):
    rnd, p, out = random.Random(seed), start, []
    for d in weekdays_before(day, n):
        p = round(p * (1 + rnd.gauss(0, 0.01)), 2)
        out.append({"t": d, "o": p - 0.4, "h": p + 1, "l": p - 1, "c": p, "v": 10_000 + rnd.randrange(999)})
    return out


def of(sym, child):
    return {"type": "tf", "value": "D", "inside": True, "args": [{"type": "sym", "value": sym, "args": [child]}]}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": [{"type": "num", "value": a} if isinstance(a, int) else a for a in args]}


ABOVE_AVERAGE = op(">", of("QQQ", CLOSE), of("QQQ", call("sma", CLOSE, 20)))
TREES = {"close": of("QQQ", CLOSE), "sma20": of("QQQ", call("sma", CLOSE, 20)), "ema10": of("QQQ", call("ema", CLOSE, 10)),
         "high5": of("QQQ", call("highest", HIGH, 5)), "low": of("QQQ", LOW), "volume": of("QQQ", VOLUME), "above its average": ABOVE_AVERAGE,
         "three bars ago": {"type": "offset", "value": 3, "args": [of("QQQ", CLOSE)]}}


def formula(tree, def_id="u_a1b2c3d4e5f6"):
    return aus._make_value_fn(def_id, "v", {
        "id": def_id, "name": "f", "version": 1, "meta": {"semantics": 2}, "plots": [{"key": "v", "style": "line"}], "inputs": [],
        "compute": {"kind": "ast", "fn": "f", "source": "f", "ast": tree}})


def script(source, symbols=("QQQ",), timeframes=("D",)):
    pytest.importorskip("quickjs")
    return aus._make_script_value_fn("u_a1b2c3d4e5f6", "v", {
        "id": "u_a1b2c3d4e5f6", "compute": {"kind": "script", "source": source, "symbols": list(symbols), "timeframes": list(timeframes)},
        "plots": [{"key": "v", "style": "line"}], "inputs": []})


class World:
    """bars-api (``live``: symbol -> 5m bars, ``through``: how far each is proven) and web's daily store."""

    def __init__(self, monkeypatch, day):
        self.day, self.live, self.through, self.uncovered = day, {"QQQ": session(day, 7, 300.0)}, {}, set()
        self.daily = {"AMD": daily(day, 3), "QQQ": daily(day, 4, start=300.0)}
        self.asked, self.requests, self.fail, self.threads = weekdays_before(day, 0) or day, [], None, []
        monkeypatch.setattr(ads, "daily_rows", lambda t, depth: [dict(r) for r in self.daily.get(t, [])][-depth:])
        monkeypatch.setattr(ads, "asked_on", lambda t: self.asked)
        monkeypatch.setattr(aos, "_fetch", self.fetch)

    def fetch(self, tf, symbols, since):
        self.requests.append((tf, tuple(symbols), since))
        self.threads.append(threading.current_thread().name)
        if self.fail:
            self.fail()
        return {s: {"covered": s not in self.uncovered, "through": None if s in self.uncovered else self.through.get(s, at(self.day, 20)),
                    "bars": [[b[k] for k in "tohlcv"] for b in self.live.get(s, []) if b["t"] >= since]} for s in symbols}

    def round(self, alert=None):
        """One evaluator round's request, with nothing evaluated: what was wanted before is asked for and taken."""
        rnd = aos.begin_round([alert] if alert else [])
        rnd.settle()
        aos.end_round(rnd)

    def column(self, fn, bars, sym="AMD", tf="5"):
        with ads.arming():
            aus.call_series(fn.column, bars, {}, tf=tf, sym=sym)          # what arming does: the reads are known
        self.round()
        return aus.call_series(fn.column, bars, {}, tf=tf, sym=sym)


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv(FLAG, "1")
    aos.reset_state()
    ai._TODAY_MEMO.clear()
    aus._SYMBOL_CACHE.clear()
    yield lambda day=FULL: World(monkeypatch, day)
    aos.reset_state()


# ─── the chart's number, as it stood when each bar closed ───────────────────────────────────────────────────────────

#: the chart's interpreter and its own placement of daily bars (`dailyReadSupply.js`), one answer per case at bar `i`
CHART = r"""
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register('./jsonhook.mjs', import.meta.url)
let raw = ''
for await (const chunk of process.stdin) raw += chunk
const p = JSON.parse(raw)
const { interpret } = await import(pathToFileURL(p.interpreter).href)
const { projectFrameColumns } = await import(pathToFileURL(p.placement).href)
const columns = {}
for (const c of p.cases) {
  const place = (column, chartBars, tf, o) => projectFrameColumns(c.bars, { v: column }, 'D', chartBars, tf,
    { newestFinal: false, inside: !!(o && o.inside === true) }).columns.v
  const frames = { D: { bars: c.bars, symbols: c.symbols, newestFinal: false, place } }
  const v = interpret(p.tree, p.bars, {}, undefined, undefined, { tf: '5', frames })[c.i]
  columns[c.i] = Number.isFinite(v) ? v : null
}
process.stdout.write(JSON.stringify({ ok: true, columns }))
"""


def the_chart(tree, bars, qqq, days, day):
    """The chart's own interpreter over ``bars`` with QQQ's forming day as it stood at each bar's close: value per bar."""
    conf = aus._conformance()
    if not conf.js_lane_available():
        pytest.skip("node is not here")
    close = at(day, 13) if day == HALF else at(day, 16)
    cases = []
    for i, b in enumerate(bars):
        seen = [x for x in qqq if at(day, 9, 30) <= x["t"] <= b["t"] and x["t"] < close]
        now = [{"t": day, "o": seen[0]["o"], "h": max(x["h"] for x in seen), "l": min(x["l"] for x in seen), "c": seen[-1]["c"],
                "v": sum(x["v"] for x in seen)}] if seen else []
        own = [{"t": day, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]
        cases.append({"i": i, "bars": days["AMD"] + own, "symbols": {"QQQ": days["QQQ"] + now}})
    placement = conf.JS_INTERPRET_PATH.replace("interpret.js", "../mtfProjection.js")
    got = conf._node_run(CHART, {"interpreter": conf.JS_INTERPRET_PATH, "placement": placement, "tree": tree, "bars": bars, "cases": cases})
    return [got["columns"][str(i)] for i in range(len(bars))]


def same(got, want):
    assert len(got) == len(want)
    for i, (a, b) in enumerate(zip(got, want)):
        assert (a is None) == (b is None) and (a is None or a == pytest.approx(b, rel=1e-12)), (i, a, b)


GAP = [at(FULL, 11, m) for m in (0, 5, 10)] + [at(FULL, 9, 30)]
SHAPES = {"a full day": (FULL, {}, {}), "a half day": (HALF, {}, {}), "a gap in its bars and a late first trade": (FULL, {"skip": GAP}, {}),
          "a gap in the alert's own bars": (FULL, {}, {"skip": GAP}), "the clocks went forward": (SPRING, {}, {}),
          "the clocks went back": (AUTUMN, {}, {})}


@pytest.mark.parametrize("name", TREES)
@pytest.mark.parametrize("shape", SHAPES)
def test_each_bar_is_the_chart_as_it_stood_when_that_bar_closed(on, shape, name):
    day, theirs, mine = SHAPES[shape]
    w = on(day)
    w.live["QQQ"] = session(day, 7, 300.0, **theirs)
    bars = session(day, 1, **mine)
    tree = TREES[name]
    got = w.column(formula(tree), bars)
    if name == "three bars ago":                       # it reads bars that had closed before: each as THAT bar showed it
        inner = the_chart(tree["args"][0], bars, w.live["QQQ"], w.daily, day)
        same(got, [None] * 3 + inner[:-3])
    else:
        same(got, the_chart(tree, bars, w.live["QQQ"], w.daily, day))
    assert any(v is not None for v in got)
    if name == "close":                                # exactly, not nearly
        rth = [x for x in w.live["QQQ"] if x["t"] < at(day, 13 if day == HALF else 16)]
        assert got == [next((x["c"] for x in reversed(rth) if x["t"] <= b["t"]), None) for b in bars]


@pytest.mark.parametrize("tf", ["1", "15", "30", "60"])
def test_every_intraday_timeframe_is_cut_and_proven_at_its_own_buckets(on, tf):
    """The 60 minute buckets are the store's own (`bucket_60_et_unix_seconds`): they start at half past."""
    from api.services.bars_fetch import bucket_60_et_unix_seconds as hour
    w = on()
    starts = list(range(at(FULL, 9, 30), at(FULL, 16), int(tf) * 60))
    if tf == "60":
        starts = sorted({hour(t) for t in range(at(FULL, 9, 30), at(FULL, 16), 300)})
    w.live["QQQ"] = [{"t": t, "o": 1.0, "h": 2.0 + k, "l": 0.5, "c": 1.0 + k, "v": 1} for k, t in enumerate(starts)]
    bars = [{"t": t, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for t in starts]
    w.through["QQQ"] = at(FULL, 10, 30)                                                # 10:30 exactly
    n = {"1": 60, "15": 4, "30": 2, "60": starts.index(hour(at(FULL, 10, 30)))}[tf]
    assert w.column(formula(TREES["close"]), bars, tf=tf) == [1.0 + k for k in range(n)] + [None] * (len(starts) - n)
    assert w.requests[-1][0] == tf


def test_a_later_spike_moves_nothing_before_it(on):
    w = on()
    bars, fn = session(FULL, 1), formula(TREES["high5"])
    before = w.column(fn, bars)
    k = 40
    w.live["QQQ"][k].update(h=9999.0, c=9999.0)
    aos.reset_state()
    after = w.column(fn, bars)
    assert after[:k] == before[:k] and after[k] == 9999.0 and before[k] < 1000


def test_a_symbol_that_did_not_trade_today_has_no_value_and_never_yesterdays(on):
    w = on()
    yday = weekdays_before(FULL, 1)[0]
    w.live["QQQ"] = session(yday, 7, 300.0)
    got = w.column(formula(TREES["close"]), session(yday, 2) + session(FULL, 1))
    assert got == [b["c"] for b in w.live["QQQ"]] + [None] * 78                       # yesterday's are held, and stay yesterday's
    assert w.column(formula(ABOVE_AVERAGE), session(FULL, 1)) == [None] * 78          # not 0.0, a "no"


def test_before_the_open_there_is_none_and_after_the_close_the_session_stands(on):
    w = on(HALF)
    w.live["QQQ"] = session(HALF, 7, 300.0, frm=(8, 0), to=(15, 0))
    got = w.column(formula(TREES["close"]), session(HALF, 1, frm=(9, 0), to=(14, 0)))
    last = next(b["c"] for b in w.live["QQQ"] if b["t"] == at(HALF, 12, 55))
    assert got[:6] == [None] * 6 and got[-12:] == [last] * 12 and got[6] is not None


def test_the_next_morning_yesterdays_bars_read_yesterday_so_far(on):
    w = on(FULL)
    yday = weekdays_before(FULL, 1)[0]
    w.live["QQQ"] = session(yday, 9, 290.0) + session(FULL, 7, 300.0)
    got = w.column(formula(TREES["close"]), session(yday, 2) + session(FULL, 1))
    assert got == [b["c"] for b in w.live["QQQ"]]


def test_an_alert_whose_own_bars_begin_late_still_reads_the_other_symbols_whole_day(on):
    w = on()
    bars = session(FULL, 1)[20:]                                                      # its first held bar is 11:10
    got = w.column(formula(TREES["high5"]), bars)
    same(got, the_chart(TREES["high5"], bars, w.live["QQQ"], w.daily, FULL))
    mixed = of("QQQ", CLOSE)
    mixed = dict(mixed, args=[op("-", CLOSE, mixed["args"][0])])                      # ...but its own day so far is not known
    assert w.column(formula(mixed), bars) == [None] * 58


def test_a_row_of_an_earlier_day_never_stands_for_today():
    yday = weekdays_before(FULL, 1)[0]
    held = {"bars": session(yday, 7), "since": at(yday, 0), "through": at(FULL, 20)}
    rows = ads.other_day_so_far(session(yday, 2) + session(FULL, 1), held, daily(FULL, 4), lambda: None, FULL, "5")
    assert None not in rows[:78] and rows[78:] == [None] * 78


def test_a_day_not_held_from_its_open_has_no_day_so_far():
    bars, qqq = session(FULL, 1), session(FULL, 7)
    held = {"bars": qqq[20:], "since": qqq[20]["t"], "through": at(FULL, 20)}
    rows = ads.other_day_so_far(bars, held, daily(FULL, 4), lambda: None, FULL, "5")
    assert rows == [None] * 78
    finished = {"t": FULL, "o": 1, "h": 2, "l": 0, "c": 1.5, "v": 9}
    rows = ads.other_day_so_far(bars, dict(held), daily(FULL, 4), lambda: finished, FULL, "5")
    assert rows[:77] == [None] * 77 and rows[77] == finished                          # the bar that ends at the close: the finished day


@pytest.mark.parametrize("name", TREES)
def test_computing_only_the_judged_bars_gives_the_same_numbers_there(on, name):
    w = on()
    bars, fn = session(FULL, 1), formula(TREES[name])
    whole = w.column(fn, bars)
    ai._TODAY_MEMO.clear()
    with ads.judging(70):
        judged = aus.call_series(fn.column, bars, {}, tf="5", sym="AMD")
    assert judged[70:] == whole[70:] and None not in judged[70:]
    assert len(ai._TODAY_MEMO) <= 2 * (8 + 3)                                          # and the rest was not computed


def test_the_short_history_gives_the_whole_historys_number_holes_included(on):
    rows, today = daily(FULL, 5), {"t": FULL, "o": 1.0, "h": 101.0, "l": 99.0, "c": 100.5, "v": 5}
    qqq = daily(FULL, 6)
    del qqq[-4]                                                                       # QQQ misses a day AMD traded
    holed = [dict(r) for r in rows]
    for k in (-3, -5, -6):
        holed[k]["c"] = None                                                          # more than one spare row could hide
    for own_rows in (rows, holed):
        for tree in (call("sma", CLOSE, 20), call("lowest", LOW, 7), op("/", op("+", HIGH, LOW), {"type": "num", "value": 2}), call("ema", CLOSE, 9),
                     {"type": "sym", "value": "QQQ", "args": [call("sma", CLOSE, 20)]}, call("sma", {"type": "sym", "value": "QQQ", "args": [CLOSE]}, 5)):
            node = {"type": "tf", "value": "D", "inside": True, "args": [tree]}
            frame = {"bars": own_rows, "symbols": {"QQQ": qqq}, "newestFinal": True}
            bar = session(FULL, 1)[:1]

            def answer(**how):
                ai._TODAY_MEMO.clear()
                return ai.interpret(node, bar, opts={"tf": "5", "frames": {"D": dict(frame, today=dict(
                    {"day": FULL, "rows": [today], "own": [], "others": {"QQQ": [today]}}, **how))}})
            lean = answer(lean=True)
            real = ai._lean_window
            try:
                ai._lean_window = lambda child: None
                assert lean == answer(lean=True), tree
            finally:
                ai._lean_window = real


# ─── missing is never false and never zero ──────────────────────────────────────────────────────────────────────────

def test_the_table_of_missing_cases(on):
    w = on()
    bars, fn = session(FULL, 1), formula(ABOVE_AVERAGE)
    close = formula(TREES["close"], "u_ffffffffffff")
    t = [b["t"] for b in bars]
    w.live["QQQ"] = [b for b in w.live["QQQ"] if b["t"] not in (t[0], t[1], t[30], t[41])]
    w.through["QQQ"] = t[40] + 300
    got = w.column(close, bars)
    held = {b["t"]: b["c"] for b in w.live["QQQ"]}
    assert got[0] is None and got[1] is None                                          # proven, no trade yet today: no value
    assert got[40] == held[t[40]]                                                     # it has the bar
    assert got[30] == held[t[29]]                                                     # no bar, proven: its last of the day stands
    assert got[41:] == [None] * 37                                                    # not proven: not ready
    assert w.column(fn, bars)[41:] == [None] * 37                                     # ...and a comparison is not a "no"
    w.asked = weekdays_before(FULL, 1)[0]                                             # yesterday's bar not confirmed
    assert aus.call_series(close.column, bars, {}, tf="5", sym="AMD") == [None] * 78
    assert ads.NOT_FINISHED in close.withheld(bars, {}, "5", "AMD")


def test_a_bar_that_is_there_but_still_filling_is_not_ready(on):
    w = on()
    bars = session(FULL, 1)
    w.through["QQQ"] = bars[10]["t"] + 240                                            # the bucket's last minute is missing
    got = w.column(formula(TREES["close"]), bars)
    assert got[9] is not None and got[10:] == [None] * 68


# ─── the evaluator's rounds ─────────────────────────────────────────────────────────────────────────────────────────

class Rounds:
    """The real ``_run_one_cycle`` over a fake alert table and a fake store of the alerts' own bars."""

    def __init__(self, monkeypatch, fns, bars):
        from api.services import alert_rev_migration, indicator_alert_service as ias
        self.alerts = [{"id": i, "user_id": "m", "sym": s, "tf": "5", "indicator": f"u_{i:012x}.v", "condition": "above", "threshold": thr,
                        "params_json": None, "def_version": 1, "created_at": f"2026-01-01T00:00:{i:02d}", "judged_through": None}
                       for i, (s, _f, thr) in enumerate(fns)]
        self.fns, self.bars, self.now = [f for _s, f, _t in fns], bars, 0
        self.values, self.fired, self.order = {}, [], []
        monkeypatch.setattr(ias, "list_active", lambda: [dict(a) for a in self.alerts])
        monkeypatch.setattr(ias, "set_judged_through", lambda i, c: c is not None and self.alerts[i].update(judged_through=c))
        monkeypatch.setattr(ias, "record_evaluation", lambda i, last_value: self.values.setdefault(i, []).append(last_value))
        monkeypatch.setattr(ias, "record_trigger", lambda i, last_value, bar_time, message=None: self.fired.append((i, bar_time, last_value)))
        monkeypatch.setattr(alert_rev_migration, "consume_if_suppressed", lambda a, bars: False)
        monkeypatch.setattr(ev, "_dispatch_delivery", lambda *a, **k: None)
        monkeypatch.setattr(ev, "_fetch_bars_for_alert", lambda s, tf, n=400: [b for b in self.bars if b["t"] < self.now])
        monkeypatch.setattr(ev.time, "time", lambda: self.now)

        def resolve(alert, bars=None):
            self.order.append((alert["id"], time.monotonic()))
            return self.fns[alert["id"]]
        monkeypatch.setattr(ev, "_user_value_function", resolve)

    def run(self, now):
        self.now = now
        return ev._run_one_cycle()


OWN = {"type": "series", "name": "close"}


def test_a_bar_that_was_not_ready_is_judged_later_and_never_skipped(on, monkeypatch):
    w = on()
    bars = session(FULL, 1)
    r = Rounds(monkeypatch, [("AMD", formula(TREES["close"]), 0.0)], bars)
    t = [b["t"] for b in bars]
    w.through["QQQ"] = t[10] + 300
    r.run(t[10] + 310)                                                                # the first round learns what is read
    assert w.requests == [] and r.fired == []
    r.run(t[10] + 370)
    assert [f[1] for f in r.fired] == [t[10]]
    for k in (11, 12, 13):                                                            # the proof stops: three bars wait
        r.run(t[k] + 310)
    assert [f[1] for f in r.fired[1:]] == [t[10]] * 3 or [f[1] for f in r.fired] == [t[10]]
    assert r.alerts[0]["judged_through"] == t[10] + 300
    del r.fired[:]
    w.through["QQQ"] = t[13] + 300
    r.run(t[13] + 370)
    closes = {b["t"]: b["c"] for b in w.live["QQQ"]}
    assert [f[1:] for f in r.fired] == [(x, closes[x]) for x in t[11:14]]             # in order, each once, each its own number


def test_one_request_a_round_for_every_alert_and_only_new_bars_after_the_first(on, monkeypatch):
    w = on()
    w.live["SPY"], w.daily["SPY"] = session(FULL, 8, 500.0), daily(FULL, 9, start=500.0)
    bars = session(FULL, 1)
    spy = op("-", of("SPY", CLOSE), of("QQQ", CLOSE))
    r = Rounds(monkeypatch, [("AMD", formula(TREES["close"]), 0.0), ("NVDA", formula(ABOVE_AVERAGE), 0.5), ("AMD", formula(spy), 0.0)], bars)
    w.daily["NVDA"] = w.daily["AMD"]
    for k in range(4):
        r.run(bars[60]["t"] + 310 + 60 * k)
    assert [q[:2] for q in w.requests] == [("5", ("QQQ", "SPY"))] * 3
    assert w.requests[0][2] == at(FULL, 0) and w.requests[1][2] > bars[40]["t"]
    assert {i for i, *_ in r.fired} | set(r.values) == {0, 1, 2}


def test_a_symbol_past_the_cap_is_refused_by_name_and_the_first_twelve_keep_their_places(on, monkeypatch):
    w = on()
    names = [f"SY{chr(65 + i)}" for i in range(14)]
    for n in names:
        w.live[n], w.daily[n] = session(FULL, 7, 300.0), daily(FULL, 4)
    bars = session(FULL, 1)
    r = Rounds(monkeypatch, [("AMD", formula(of(n, CLOSE), f"u_{i:012x}"), 0.0) for i, n in enumerate(names)], bars)
    for k in range(3):
        r.run(bars[60]["t"] + 310 + 60 * k)
    assert all(len(q[1]) == 12 for q in w.requests) and w.requests[-1][1] == tuple(names[:12])
    assert {i for i, *_ in r.fired} == set(range(12))
    why = r.fns[13].withheld(bars, {}, "5", "AMD")
    assert aos.OVER_CAP in why and "SYN" in why and "12 other symbols" in why
    said = aus.withheld_alert_detail(why)
    assert "SYN" in said and "the most they can read at once" in said and len(said) <= aus.ALERT_DETAIL_MAX
    with ads.arming():
        assert aos.OVER_CAP in formula(of("ZZZ", CLOSE)).withheld(bars, {}, "5", "AMD")          # and at the door
        assert r.fns[0].withheld(bars, {}, "5", "AMD") is None
    r.alerts.pop(0)                                                                   # a place frees up: the next in line has it
    r.fns.pop(0)
    for a, i in zip(r.alerts, range(13)):
        a["id"] = i
    for k in range(3, 6):
        r.run(bars[60]["t"] + 310 + 60 * k)
    assert "SYM" in w.requests[-1][1] and "SYN" not in w.requests[-1][1]


def test_a_symbol_bars_api_does_not_keep_is_refused_by_name(on):
    w = on()
    w.uncovered.add("QQQ")
    for fn in (formula(TREES["close"]), formula({"type": "sym", "value": "QQQ", "args": [CLOSE]})):
        bars = session(FULL, 1)
        assert w.column(fn, bars) == [None] * 78
        why = fn.withheld(bars, {}, "5", "AMD")
        assert aos.NOT_COVERED in why and "UCT keeps no live intraday bars for QQQ" in why


def test_a_failed_or_slow_request_is_not_ready_and_holds_nothing_back(on, monkeypatch):
    w = on()
    monkeypatch.setattr(aos, "ROUND_WAIT_S", 0.4)
    bars = session(FULL, 1)
    r = Rounds(monkeypatch, [("AMD", formula(TREES["close"]), 0.0), ("AMD", formula(OWN), 0.0), ("ZION", formula(OWN), 0.0)], bars)
    t = bars[60]["t"]
    r.run(t + 310)

    def broken():
        raise OSError("refused")
    w.fail = broken
    del r.fired[:]
    r.run(t + 370)
    assert {i for i, *_ in r.fired} == {1, 2} and r.alerts[0]["judged_through"] is None       # no value: not judged
    gate = threading.Event()
    w.fail = lambda: gate.wait(5)
    del r.fired[:], r.order[:]
    t0 = time.monotonic()
    out = r.run(t + 430)
    took = time.monotonic() - t0
    assert {i for i, *_ in r.fired} == {1, 2} and out["errors"] == 0
    assert took < 1.5 and [i for i, _s in r.order][-1] == 0                           # the one that waits is judged last
    assert all(s - t0 < 0.3 for i, s in r.order if i)                                 # ...and the others did not wait for it
    n = len(w.requests)
    r.run(t + 490)
    assert len(w.requests) == n                                                       # still one in flight: no second one
    gate.set()
    time.sleep(0.2)
    w.fail = broken                                                                   # nothing newer comes: only the late answer
    del r.fired[:]
    r.run(t + 550)
    assert 0 in {i for i, *_ in r.fired}                                              # the late answer was taken


def test_what_was_proven_stays_readable_when_a_later_request_fails(on, monkeypatch):
    w = on()
    bars = session(FULL, 1)
    fn = formula(TREES["close"])
    r = Rounds(monkeypatch, [("AMD", fn, 0.0)], bars)
    r.run(bars[20]["t"] + 310)
    w.through["QQQ"] = bars[20]["t"] + 300
    r.run(bars[20]["t"] + 370)

    def broken():
        raise OSError("refused")
    w.fail = broken
    r.run(bars[21]["t"] + 310)
    got = aus.call_series(fn.column, bars[:23], {}, tf="5", sym="AMD")
    assert got[20] == w.live["QQQ"][20]["c"] and got[21:] == [None, None]


def test_a_rewritten_recent_bar_is_taken_and_older_ones_are_kept(on):
    w = on()
    fn, bars = formula(TREES["close"]), session(FULL, 1)
    w.through["QQQ"] = bars[50]["t"] + 300
    alert = {"id": 1, "tf": "5"}
    aos._WANTS[aos._key(alert)] = {("QQQ", "5"): bars[0]["t"]}
    w.round(alert)
    w.live["QQQ"][49]["c"], w.live["QQQ"][3]["c"] = 1.25, 9.0                          # one inside the overlap, one long before it
    w.round(alert)
    got = aus.call_series(fn.column, bars, {}, tf="5", sym="AMD")
    assert got[49] == 1.25 and got[3] != 9.0 and got[3] is not None


def test_the_round_says_its_load_in_one_line_with_no_user_data(on, monkeypatch, caplog):
    w = on()
    r = Rounds(monkeypatch, [("AMD", formula(TREES["close"]), 0.0)], session(FULL, 1))
    r.alerts[0]["user_id"] = "secret-member"
    with caplog.at_level("INFO", logger=aos.__name__):
        r.run(at(FULL, 12))
        caplog.clear()
        r.run(at(FULL, 12, 1))
    lines = [x.getMessage() for x in caplog.records if x.name == aos.__name__]
    assert len(lines) == 1 and "secret-member" not in lines[0]
    assert "symbols=1 " in lines[0] and "requests=1 " in lines[0] and "bars=78 " in lines[0] and "request_ms=" in lines[0] and "calc_ms=" in lines[0]
    assert w.requests


# ─── the gap: another symbol at the alert's own timeframe ───────────────────────────────────────────────────────────

SAME = {"type": "sym", "value": "QQQ", "args": [CLOSE]}


def test_another_symbol_at_the_alerts_own_timeframe_reads_the_same_supply(on, monkeypatch):
    w = on()
    bars = session(FULL, 1)
    monkeypatch.setattr(aus, "_symbol_bars", lambda *a: [])                           # web's store holds none of it
    w.through["QQQ"] = bars[50]["t"] + 300
    got = w.column(formula(SAME), bars)
    assert got[:51] == [b["c"] for b in w.live["QQQ"][:51]] and got[51:] == [None] * 27
    ratio = w.column(formula(op(">", OWN, SAME)), bars)
    assert ratio[50] == 0.0 and ratio[51:] == [None] * 27                             # a real "no", then no answer at all
    old = {"t": bars[0]["t"] - 300, "o": 1, "h": 1, "l": 1, "c": 7.0, "v": 1}
    monkeypatch.setattr(aus, "_symbol_bars", lambda *a: [old, dict(old, t=bars[0]["t"], c=8.0)])
    held = aos.bars_at("QQQ", "5", aus._symbol_bars())
    assert [b["c"] for b in held[:2]] == [7.0, w.live["QQQ"][0]["c"]]                 # older history from web, the rest from bars-api


def test_the_javascript_forms_read_it_too_and_a_script_never_turns_a_missing_bar_into_a_no(on, monkeypatch):
    w = on()
    monkeypatch.setattr(aus, "_symbol_bars", lambda *a: [])
    bars = session(FULL, 1)
    same_tf = script("indicator({ symbols: ['QQQ'], outputs: { v: {} }, compute(bar) { return { v: bar.symbol('QQQ', 'close') > 1 ? 1 : 0 } } })",
                     timeframes=())
    w.through["QQQ"] = bars[50]["t"] + 300
    got = w.column(same_tf, bars)
    assert got[:51] == [1.0] * 51 and got[51:] == [None] * 27


DEEPVUE = """globalThis.indicator = { name: 'Q', panel: 'pane', params: {}, outputs: { v: { type: 'line' } },
  resolve: () => ({ q: { symbol: 'QQQ', timeframe: '1D', gaps: 'raw' } }),
  compute(bar) { const q = bar.symbol('q'); return { v: q.close > q.ta.sma('close', 20) ? 1 : 0 } } }"""


@pytest.mark.parametrize("shape", ["a full day", "a half day", "a gap in its bars and a late first trade"])
def test_a_deepvue_program_reads_the_other_symbols_day_as_the_formula_does(on, shape):
    pytest.importorskip("quickjs")
    from api.services import script_server_lane as ssl
    day, theirs, _mine = SHAPES[shape]
    w = on(day)
    w.live["QQQ"] = session(day, 7, 300.0, **theirs)
    bars = session(day, 1)
    w.through["QQQ"] = bars[30]["t"] + 300
    fn = script(ssl.port_deepvue(DEEPVUE)["source"])
    got, plain = w.column(fn, bars), w.column(formula(ABOVE_AVERAGE), bars)
    assert got[31:] == plain[31:] == [None] * (len(bars) - 31)
    assert [v for v, p in zip(got, plain) if p is not None] == [p for p in plain if p is not None] and set(plain[:31]) & {0.0, 1.0}
    assert fn.withheld(bars, {}, "5", "AMD") is None
    w.uncovered.add("QQQ")
    with pytest.raises(ssl.ScriptRefused) as exc:
        w.column(fn, bars)
    assert exc.value.guard == aos.NOT_COVERED and "QQQ" in exc.value.sentence


def test_the_alerts_own_symbol_is_never_asked_of_bars_api(on):
    w = on()
    bars = session(FULL, 1)
    own = formula(of("AMD", CLOSE))
    assert w.column(own, bars) == [b["c"] for b in bars]
    w.column(formula({"type": "sym", "value": "AMD", "args": [CLOSE]}), bars)
    assert w.requests == []


# ─── the switch off: exactly as before ──────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("value", [None, "0", "", "true"])
def test_unset_asks_nothing_starts_nothing_and_says_the_old_words(on, monkeypatch, value):
    w = on()
    monkeypatch.delenv(FLAG) if value is None else monkeypatch.setenv(FLAG, value)
    bars = session(FULL, 1)
    qqq = [dict(b, c=5.0) for b in bars]
    monkeypatch.setattr(aus, "_symbol_bars", lambda *a: qqq)
    handed = []
    real = ads.frame_for
    monkeypatch.setattr(ads, "frame_for", lambda *a, **k: handed.append(real(*a, **k)) or handed[-1])
    before = set(threading.enumerate())
    day, same_tf, own = formula(TREES["close"]), formula(SAME), formula(of("AMD", call("sma", CLOSE, 20)))
    r = Rounds(monkeypatch, [("AMD", day, 0.0), ("AMD", same_tf, 0.0), ("AMD", own, 0.0)], bars)
    for k in range(3):
        r.run(bars[60]["t"] + 310 + 60 * k)
    assert w.requests == [] and set(threading.enumerate()) <= before
    assert not (aos._WANTS or aos._ARMING_WANTS or aos._SERIES or aos._FLYING)
    assert {i for i, *_ in r.fired} == {1, 2}                                         # the same timeframe read web's store, as it did
    assert day.withheld(bars, {}, "5", "AMD") == (
        "a daily value it reads is not in hand (daily-read:day-not-held) — this indicator reads QQQ's day as it forms, built from "
        "that symbol's own bars of the day, and this alert holds only AMD's")
    today = [f["today"] for f, why in handed if why is None and "today" in f]
    assert today and all(set(t) == {"day", "rows", "own"} for t in today)
    assert aos.begin_round([]) is None
    groups = {("AMD", "5"): []}
    assert aos.last(None, groups) is groups


# ─── bars-api: its store, never the vendor ──────────────────────────────────────────────────────────────────────────

@pytest.fixture
def tier(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    import api.bars_api_main as bam
    from api.services import bars_live_store as bls, bars_sqlite
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    monkeypatch.setenv("PUSH_SECRET", "s3cret-for-this-test")
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    bls._reset_for_tests()
    client = TestClient(bam._build_app())
    client.headers["authorization"] = "Bearer s3cret-for-this-test"
    yield client, bls, bars_sqlite
    bls._reset_for_tests()
    bars_sqlite._drop_local_conn()


def _recent(n=36):
    first = int(time.time()) // 3600 * 3600 - n * 300
    return [{"t": first + 300 * k, "o": 10.0 + k, "h": 11.0 + k, "l": 9.0 + k, "c": 10.5 + k, "v": 100} for k in range(n)]


def test_the_route_answers_stored_bars_and_the_proof(tier):
    client, bls, store = tier
    bars = _recent()
    store.put_bars("QQQ", "5", bars, date_tf=False)
    bls._covered5.add("QQQ")
    bls._state.update(last_push_mono=bls._now_mono(), watermark_ms=(bars[-1]["t"] + 240) * 1000)
    ans = client.get("/internal/stored-bars", params={"tf": "5", "symbols": "qqq,QQQ", "since": bars[6]["t"]}).json()["symbols"]
    assert list(ans) == ["QQQ"] and ans["QQQ"]["covered"] is True
    assert ans["QQQ"]["through"] == bls.proven_through_s("QQQ", "5") and ans["QQQ"]["through"]
    assert ans["QQQ"]["bars"] == [[b[k] for k in "tohlcv"] for b in bars[6:]]
    hour = client.get("/internal/stored-bars", params={"tf": "15", "symbols": "QQQ", "since": bars[0]["t"]}).json()["symbols"]["QQQ"]["bars"]
    assert len(hour) == 12 and hour[0] == [bars[0]["t"], 10.0, 13.0, 9.0, 12.5, 300]           # built from the 5m: none is stored
    bls._state["last_push_mono"] = bls._now_mono() - 999                               # the stream went quiet: no proof
    assert client.get("/internal/stored-bars", params={"tf": "5", "symbols": "QQQ", "since": 1}).json()["symbols"]["QQQ"]["through"] is None


def test_the_route_is_service_only_and_bounded(tier):
    client, _bls, _store = tier
    ask = {"tf": "5", "symbols": "QQQ", "since": 1}
    assert client.get("/internal/stored-bars", params=ask, headers={"authorization": ""}).status_code == 401
    assert client.get("/internal/stored-bars", params=ask, headers={"authorization": "Bearer nope"}).status_code == 401
    assert client.get("/internal/stored-bars", params=dict(ask, tf="D")).status_code == 422
    assert client.get("/internal/stored-bars", params=dict(ask, symbols=",".join(f"S{i}" for i in range(13)))).status_code == 422
    assert client.get("/internal/stored-bars", params=dict(ask, symbols=" , ")).status_code == 422
    assert client.get("/internal/stored-bars", params=dict(ask, symbols=",".join(f"S{i}" for i in range(12)))).status_code == 200


@pytest.mark.parametrize("tf", aos.TFS)
def test_the_route_never_asks_the_vendor_whatever_symbol_is_named(tier, monkeypatch, tf):
    import socket

    from api.services import bars_fetch, massive
    client, bls, store = tier
    asked = []

    def never(*a, **k):
        asked.append(a)
        raise AssertionError("bars-api asked the vendor")
    for owner, names in ((bars_fetch, ("_delta_intraday", "_fetch_intraday", "_bounded_job", "get_bars", "_live_derive_on_read")),
                         (massive, ("get_agg_bars", "_get_client")), (bls, ("_fetch", "covered", "_want1", "want_from_follower"))):
        for n in names:
            if hasattr(owner, n):
                monkeypatch.setattr(owner, n, never)
    connect = socket.socket.connect

    def outside_only(sock, address):
        # Windows has no socketpair: asyncio opens its own over a loopback connection when a loop starts
        if isinstance(address, tuple) and address[0] in ("127.0.0.1", "::1"):
            return connect(sock, address)
        return never(address)
    monkeypatch.setattr(socket.socket, "connect", outside_only)
    old = [dict(b, t=b["t"] - 5 * 86400) for b in _recent()]                           # stale: a member's read of it would fetch
    store.put_bars("QQQ", "5", old, date_tf=False)
    bls._covered5.add("AMD")
    bls._state.update(epoch_ms=1, first_full_bucket_ms=1)
    ans = client.get("/internal/stored-bars", params={"tf": tf, "symbols": "QQQ,AMD,NOTREAL,BRK-B,^IXIC,UCTA50", "since": 1})
    assert ans.status_code == 200 and asked == []
    assert not (bls._urgent or bls._urgent_set or bls._urgent1 or bls._queued1)        # nor queued a repair, which would
    got = ans.json()["symbols"]
    assert got["NOTREAL"] == {"covered": False, "through": None, "bars": []} and got["QQQ"]["covered"] is True


def test_web_asks_that_route_with_the_service_bearer(tier, monkeypatch):
    import contextlib
    import io
    import urllib.request
    client, bls, store = tier
    bars = _recent()
    store.put_bars("QQQ", "5", bars, date_tf=False)
    bls._covered5.add("QQQ")
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://bars.internal/")
    seen = {}

    def urlopen(req, timeout):
        seen.update(timeout=timeout, url=req.full_url)
        r = client.get(req.full_url.replace("http://bars.internal", ""), headers=dict(req.header_items()))
        assert r.status_code == 200
        return contextlib.closing(io.BytesIO(r.content))
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    del client.headers["authorization"]
    got = aos._fetch("5", ["QQQ"], bars[0]["t"])
    assert len(got["QQQ"]["bars"]) == 36 and seen["timeout"] == aos.REQUEST_TIMEOUT_S and "/internal/stored-bars?" in seen["url"]
    monkeypatch.delenv("BARS_ORIGIN_URL")
    with pytest.raises(RuntimeError):
        aos._fetch("5", ["QQQ"], 1)
