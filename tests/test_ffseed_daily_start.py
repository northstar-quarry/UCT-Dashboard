"""THE DAYS BEFORE A STORED DAILY'S START THAT MEMBERS ARE SERVED (2026-12-30, api/services/ffseed_daily_start.py,
FFSEED_DAILY_START): the worker's dailies held against the first day bars-api states, the missing older days added.

  J1 a daily that starts later than bars-api's: every missing day is added as bars-api has it, no stored row changes, the
     history moves once, and the copy packed WHOLE starts on bars-api's first day; nothing is asked the next night
  J2 the weeks and months of the same build reach as far: daily + W / M pack = what bars-api serves, every finished period
  S1 a short copy that starts where bars-api's answer does, or before, is WHOLE only with the switch at 1, and only where
     somebody has looked for older days or it is the listing day; a ticker of LATE stays PARTIAL; one the lake stitches keeps
     the older rules' mark: a short copy PARTIAL, a long one WHOLE, its days added
  S2 a copy once found not to be the whole series stays PARTIAL when it grows past 600 rows, also while bars-api is silent
  R1 every refusal: no row written, today's mark kept, the ticker named, asked again the next night after the new ones
  R2 one lone print off at the seam joins; a stretch on another scale joins the night after it was mended
  R3 the store did not take every day: all of them are out again
  R4 bars-api's own close moves by more than x2 at the join: joined and named with the factor; a ticker of STEPS is refused
     until its rows are mended, wherever in the added days its step is
  H1 a long copy whose older rows a gap hides is asked about: joined where those rows are bars-api's own, refused and left as
     it is where they are another company's
  H2 the start compared is the day a chart starts on, for every gap around the two sizes a chart cuts at; a series without
     such a gap is not read as a chart
  H3 a start hidden in both stores is asked about once
  W1 the split pass is waited for, before the first ticker or between two, WAIT_S in all; what else closes the night ends it
  N1 a ticker a round without writing would join keeps its place in the list; only a refused one goes last
  G1 "1" judges every ticker before it writes a row, then asks those to join again
  G2 over one of the limits, or a round that did not get to its end: no row, no mark, the log says why; what an earlier night
     at "1" found stands
  G3 both rounds share the night's time
  U1 no answer, no statement, an old statement: nothing written, no new mark; three silent tickers in a row end the night
  U2 the time budget ends the pass; what is left is counted and asked the next night
  C1 a write cut between two slices leaves no hole, and the next night finishes it
  C2 days that fill a gap INSIDE the stored series move the history number, once a write, also when it was cut; days before
     the first stored one do not (J1)
  K1 what was found is remembered until a start moves; a ticker put into LATE, or taken out of ASKED, loses its mark at once
  O1 "dry" and "0" write nothing and change no mark; the hours; never an error out of the pass
  O2 "undo" takes out the added rows that are as they were logged, and only those
  X1 bars-api's evening statement: every stored daily's first day; a failed write of it costs no pack
  X2 where the pass runs in the night, and never in the rebuild before the open
All data synthetic.
"""
import inspect
import json
import os
from datetime import date, datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api.routers import bars as router
from api.services import bars_rebuild, bars_sanitize, bars_series_start, bars_sqlite as bs, data_sync, ffseed
from api.services import ffseed_daily_start as ds, ffseed_format as fmt, ffseed_preopen, ffseed_wm_exceptions as wx, wm_served
from api.services import bars_d_basis_served as door, bars_night_fill, split_auto
from tests.test_ffseed_wm import WED, _resample, _sessions_through, store  # noqa: F401 -- fixture

BUILD = "20261119T0130Z"
NIGHT = datetime(2026, 11, 18, 21, 45, tzinfo=ZoneInfo("America/New_York"))
DAYS = [int(d.strftime("%Y%m%d")) for d in _sessions_through(WED, 900)]
AT = {d: i for i, d in enumerate(DAYS)}


def _row(day, k=1.0):
    p = 50 + AT[day] * 0.05
    return (*(round(x * k, 4) for x in (p, p + 1, p - 1, p + 0.5)), 1000 + AT[day])


def _daily(days, k=1.0):
    return {d: _row(d, k) for d in days}


def _put(sym, rows):
    bs.put_bars(sym, "D", [dict(zip("ohlcv", r), t=ds._iso(d)) for d, r in sorted(rows.items())], date_tf=True)


def _rows(sym):
    return {int(r[0]): tuple(r[1:6]) for r in bs.get_bars(sym, "D", 60000)}


class Asked(dict):
    """Somebody has looked at every ticker, and has nothing older than what is served here."""

    def get(self, sym, other=None):
        return "9999-12-31"


class Api(dict):
    """bars-api: {ticker: its whole daily}, None when it does not answer. `first`: what it states beside that."""

    def __init__(self):
        super().__init__()
        self.asked, self.asof, self.first = [], WED, {}

    def get_bytes(self, key):
        assert key == wm_served.ENDS_KEY
        return json.dumps({"asof": self.asof.isoformat(),
                           "first": {**{s: min(d) for s, d in self.items() if d}, **self.first}}).encode()

    def read(self, sym):
        self.asked.append(sym)
        return self.get(sym)


@pytest.fixture
def api(store, monkeypatch, tmp_path):  # noqa: F811
    """The worker's store is the temp bars.db (no start proven in it), its switch is at 1, and `api` is bars-api. No ticker
    is known to start too late."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FFSEED_DAILY_START", "1")
    monkeypatch.setenv("FFSEED_D_WHOLE_PROOF", "1")
    monkeypatch.delenv("FFSEED_START_FROM_SERVED", raising=False)
    monkeypatch.setattr(router, "_history_known_complete", lambda s, tf: False)
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda s: None)
    monkeypatch.setattr(bars_series_start, "_stitched", lambda: {})
    monkeypatch.setattr(ds.late, "ASKED", Asked())
    return Api()


def _night(api, how="on", symbols=None, go=None, **k):
    """One round, or with `go=ds.night` both, as the nightly build runs them at "1"."""
    api.asked.clear()
    k = {"get": api.get_bytes, "served": api.read, "clock": lambda: NIGHT, "sleep": lambda s: None, **k,
         "symbols": sorted({*api, *api.first}) if symbols is None else symbols}
    return go(WED, **k) if go else ds.run(WED, how, **k)


def _pack(*syms):
    """({ticker: (named whole, its first day)}, stats) of a D pack."""
    data, st = ffseed.build_tf("D", list(syms), WED, BUILD, comp="raw")
    tr = fmt.read_trailer(data)
    whole = fmt.whole_symbols(tr)
    return {s: (s in whole, int(fmt.read_served(data, s, tr)[0]["t"].replace("-", ""))) for s in tr["symbols"]}, st


def _marks():
    return {s: r["whole"] for s, r in ds._load()["names"].items()}


def test_J1_the_missing_days_are_added_as_bars_api_has_them_and_the_copy_is_whole(api):
    _put("QQQ", _daily(DAYS[200:]))
    api["QQQ"] = _daily(DAYS)
    assert _pack("QQQ")[0] == {"QQQ": (True, DAYS[200])}, "CONTROL: named whole though it starts 200 sessions late"
    before, rev = _rows("QQQ"), bs.series_meta("QQQ", "D")["history_rev"]
    res = _night(api)
    assert (res["found"], res["rows"], res["ended"], api.asked) == ({"joined": 1}, 200, "done", ["QQQ"])
    after = _rows("QQQ")
    assert {d: after[d] for d in before} == before, "no stored row changes"
    assert after == api["QQQ"], "every day is bars-api's own row"
    assert bs.series_meta("QQQ", "D")["history_rev"] == rev, "no day anybody holds changed: no chart is read again"
    assert _pack("QQQ")[0] == {"QQQ": (True, DAYS[0])}
    assert _night(api)["asked"] == 0 and api.asked == [] and _marks() == {"QQQ": True}
    assert ds._unfinished() == set(), "proven, and closed in the log"


def test_J2_the_weeks_and_months_of_the_same_build_reach_as_far(api, monkeypatch):
    """bars-api holds 3,400 sessions (over 600 weeks) with the weeks and months of them; the worker the newest 2,000, whose
    stored weeks begin INSIDE bars-api's newest 600: only the deepened read reaches the first year."""
    got = {}
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, t: got.__setitem__(k, b) or True)
    monkeypatch.setattr(data_sync, "get_bytes", got.get)
    whole = [{"t": d.isoformat(), **{x: round(p + i / 50, 2) for x, p in zip("ohlc", (20, 21, 19, 20.5))}, "v": 1000 + i}
             for i, d in enumerate(_sessions_through(WED, 3400))]
    bs.put_bars("QQQ", "D", whole, date_tf=True)
    for tf in ("W", "M"):
        bs.put_bars("QQQ", tf, _resample(tf, whole), date_tf=True)
    wm_served.export(WED, names=["QQQ"], recent=frozenset(), rest=lambda s: None)
    # ...and now the same file is the worker's store
    key = lambda b: int(b["t"].replace("-", ""))   # noqa: E731
    bs.delete_rows("QQQ", "D", [key(b) for b in whole[:1400]])
    for tf in ("W", "M"):
        bs.delete_rows("QQQ", tf, [key(b) for b in _resample(tf, whole)])
        bs.put_bars("QQQ", tf, _resample(tf, whole[1400:]), date_tf=True)
    served = {key(b): tuple(b[x] for x in "ohlcv") for b in whole}
    assert len(bars_sanitize._built_periods("QQQ", "W")) < 420, "a read of its weeks minutes before the pass: kept 600 s"

    def packs():
        d, _st = ffseed.build_tf("D", ["QQQ"], WED, BUILD, comp="raw")
        m = {"v": 1, "kind": fmt.KIND, "build": BUILD, "asof": WED.isoformat(), "tfs": {"D": {"key": "x"}}}
        got[f"{ffseed.PREFIX}/latest.json"] = json.dumps(m).encode()
        out = wx.after_publish(m, lambda: iter([d]))["tfs"]
        return d, {tf: got[out[tf]["key"]] for tf in ("W", "M") if tf in out}

    res = ds.run(WED, "on", symbols=["QQQ"], served=lambda s: served, clock=lambda: NIGHT, sleep=lambda s: None)
    assert res["found"] == {"joined": 1} and res["rows"] == 1400, "(bars-api's statement is the one its export wrote)"
    d, wm = packs()
    for tf in ("W", "M"):
        draws = {b["t"]: b for b in _resample(tf, fmt.read_served(d, "QQQ"))}
        draws.update({b["t"]: b for b in fmt.read_served(wm[tf], "QQQ")})
        want = {b["t"]: b for b in _resample(tf, whole)}
        now_in = max(want)
        assert min(draws) == min(want) and {t: b for t, b in draws.items() if t != now_in} == {
            t: b for t, b in want.items() if t != now_in}, tf


def test_S1_a_short_copy_that_starts_where_bars_apis_does_is_whole_only_at_1(api, monkeypatch):
    monkeypatch.setattr(bars_series_start, "_stitched", lambda: {"RBC": ("2005-08-10", 0), "MS": ("2003-09-10", 0)})
    monkeypatch.setattr(ds.late, "LATE", {"PTN": "1997-10-15"})
    day = ds._iso(DAYS[-300])
    monkeypatch.setattr(ds.late, "ASKED", dict.fromkeys(("NBIS", "OURS", "PTN", "RBC"), day))
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda s: {"ipo": day} if s == "LISTED" else None)
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: (day, 0) if s == "DFNS" else None)     # (a new ticker's day)
    names = ("DFNS", "LISTED", "NBIS", "NOBODY", "OURS", "PTN", "RBC")
    for s in names:
        _put(s, _daily(DAYS[-300:]))
        api[s] = _daily(DAYS[-290 if s == "OURS" else -300:])                    # (BCSS-U: our copy starts before its answer)
    assert _pack(*names)[0] == {s: (False, DAYS[-300]) for s in names}, "CONTROL: nothing found yet"
    res = _night(api, "dry")
    assert res["found"] == {"same": 7}
    assert res["names"]["nobody has looked for older days, the older rules decide"] == ["DFNS", "NOBODY", "RBC"]
    for how in ("dry", "0", "undo", "yes"):
        monkeypatch.setenv("FFSEED_DAILY_START", how)
        assert _pack(*names)[0] == {s: (False, DAYS[-300]) for s in names}, how
    monkeypatch.setenv("FFSEED_DAILY_START", "1")
    assert _night(api)["asked"] == 0, "(two equal starts are two equal starts, found dry or not)"
    got, st = _pack(*names)
    whole = ["LISTED", "NBIS", "OURS"]
    assert got == {s: (s in whole, DAYS[-300]) for s in names}
    assert st["served_same_names"] == whole and st["starts_late_names"] == ["PTN"]
    assert sorted(st["unproven_names"]) == ["DFNS", "NOBODY", "PTN", "RBC"], "their older days go on being asked for"
    _put("MS", _daily(DAYS[200:]))
    api["MS"] = _daily(DAYS)
    assert _night(api)["found"] == {"joined": 1} and _pack("MS")[0] == {"MS": (True, DAYS[0])}
    # a copy that starts LATER than what was found (a row lost since) is not the whole series
    bs.delete_rows("NBIS", "D", [DAYS[-300]])
    assert _pack("NBIS")[0] == {"NBIS": (False, DAYS[-299])}
    old = json.loads(open(ds._path(), encoding="utf-8").read())
    ds._save({**old, "asof": "2026-11-07"})
    assert ffseed.daily_starts(WED) is None, "findings of eleven days ago are none"


def test_S2_a_copy_found_not_whole_stays_partial_past_600_rows(api, monkeypatch):
    monkeypatch.setattr(ds.late, "LATE", {"PTN": "1997-10-15"})
    for s in ("PTN", "OFF"):
        _put(s, _daily(DAYS[-605:-10], 1.0 if s == "PTN" else 0.5))              # 595 rows; OFF on another scale
    api["PTN"], api["OFF"] = _daily(DAYS[-605:]), _daily(DAYS[-800:])
    assert _night(api)["found"] == {"same": 1, "seam": 1} and _marks() == {"PTN": False, "OFF": False}
    for s in ("PTN", "OFF"):
        _put(s, _daily(DAYS[-10:], 1.0 if s == "PTN" else 0.5))                  # ten sessions on: 605 rows
    first, api["OFF"] = {"OFF": min(api["OFF"])}, None
    api.first = first
    assert _night(api)["found"] == {"unread": 1} and api.asked == ["OFF"]
    assert _pack("OFF", "PTN")[0] == {"OFF": (False, DAYS[-605]), "PTN": (False, DAYS[-605])}
    monkeypatch.setenv("FFSEED_DAILY_START", "0")
    assert _pack("OFF", "PTN")[0] == {"OFF": (True, DAYS[-605]), "PTN": (True, DAYS[-605])}, "CONTROL: the older rule"


def _off(rows, days, k):
    return {d: (*(round(x * k, 4) for x in r[:4]), r[4]) if d in days else r for d, r in rows.items()}


@pytest.mark.parametrize("why, ours, theirs, listed", [
    ("seam", _daily(DAYS[200:], 0.5), _daily(DAYS), None),                                    # another split basis
    ("seam", _daily(DAYS[200:], 1.002), _daily(DAYS), None),                                  # a dividend's worth
    ("seam", _off(_daily(DAYS[200:]), DAYS[203:205], 1.01), _daily(DAYS), None),              # two days off by 1%
    ("seam", _daily(DAYS[200:]), _daily(DAYS[:200] + DAYS[201:]), None),                      # it lacks our first session
    ("days", _daily(DAYS[200:]), {**_daily(DAYS), 20230617: _row(DAYS[0])}, None),            # a Saturday: never drawn here
    ("row", _daily(DAYS[200:]), {**_daily(DAYS), DAYS[90]: (54.5, 540.0, 53.5, 55.0, 1090)}, None),   # a wick clamped here
    ("cut", _daily(DAYS[200:]), _daily(DAYS[:130] + DAYS[200:]), ds._iso(DAYS[200])),         # a gap, and listed after it
    ("rebuilt", _daily(DAYS[200:]), _daily(DAYS), None),
    ("step", _daily(DAYS[200:], 0.2), {**_daily(DAYS), **_daily(DAYS[200:], 0.2)}, None),     # bars-api's own, on our first day
    ("step", _daily(DAYS[200:]), {**_daily(DAYS), **_daily(DAYS[:90], 0.2)}, None),           # ...or inside the added days
])
def test_R1_a_refused_ticker_keeps_its_rows_and_its_mark(api, monkeypatch, why, ours, theirs, listed):
    if listed:
        monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda s: {"ipo": listed, "splits": [], "spinoffs": []})
    if why == "rebuilt":
        monkeypatch.setattr(bars_rebuild, "active", lambda s: s == "REF")
    if why == "step":
        monkeypatch.setattr(ds, "STEPS", {"REF": DAYS[90] if ours == _daily(DAYS[200:]) else DAYS[200]})
    _put("REF", ours)
    _put("XNEW", _daily(DAYS[200:]))
    api["REF"], api["XNEW"] = theirs, _daily(DAYS[200:])
    before, mark = _rows("REF"), _pack("REF")[0]
    res = _night(api)
    assert res["found"] == {why: 1} and res["names"][why] == ["REF"] and res["rows"] == 0
    assert _rows("REF") == before and _pack("REF")[0] == mark and _marks() == {"REF": None}
    api["XNEW"] = _daily(DAYS[199:])                     # a ticker not judged before goes first, whatever the list's order
    _night(api)
    assert api.asked == ["XNEW", "REF"]


def test_R2_a_lone_print_joins_and_a_mended_scale_joins_the_night_after(api):
    _put("ONE", _off(_daily(DAYS[200:]), DAYS[204:205], 1.01))
    _put("OLD", _daily(DAYS[200:], 0.5))
    api["ONE"], api["OLD"] = _daily(DAYS), _daily(DAYS)
    assert _night(api)["found"] == {"joined": 1, "seam": 1} and min(_rows("ONE")) == DAYS[0]
    assert _rows("ONE")[DAYS[204]] == _off(_daily(DAYS), DAYS[204:205], 1.01)[DAYS[204]], "the store's own print stays"
    _put("OLD", _daily(DAYS[200:]))                      # what BARS_D_BASIS_SERVED does to such a stretch
    assert _night(api)["found"] == {"joined": 1} and _rows("OLD") == _daily(DAYS)


def test_R3_a_day_the_store_did_not_take_takes_them_all_out_again(api, monkeypatch):
    _put("REF", _daily(DAYS[200:]))
    api["REF"] = _daily(DAYS[100:])
    assert _night(api)["found"] == {"joined": 1}
    api["REF"] = _daily(DAYS)                            # a hundred more days since
    before, real = _rows("REF"), bs.put_bars
    monkeypatch.setattr(bs, "put_bars", lambda s, tf, bars, **k:
                        real(s, tf, [b for b in bars if b["t"] != ds._iso(DAYS[77])], **k))
    assert _night(api)["found"] == {"raced": 1} and _rows("REF") == before and _marks() == {"REF": None}
    assert ds.undo() == {"removed": 100, "kept": 0, "tickers": 1}, "the log holds the first night's days alone"


def test_R4_a_big_move_at_the_join_is_named_and_a_faulty_step_waits_until_it_is_mended(api, monkeypatch, caplog):
    assert ds.STEPS == {"GPUS": 20061009, "DWSN": 20030911}
    monkeypatch.setattr(ds, "STEPS", {"GPUS": DAYS[200]})
    for s, k in (("DOWN", 0.2), ("GPUS", 0.2), ("LESS", 0.6), ("UP", 2.5)):
        _put(s, _daily(DAYS[200:], k))
        api[s] = {**_daily(DAYS), **_daily(DAYS[200:], k)}    # its own close moves by k on the day our series starts
    moves = "bars-api's own close moves by more than x2 at the join"
    for how, why in (("dry", "join"), ("on", "joined")):
        res = _night(api, how)["names"]
        assert (res[why], res["step"], res[moves]) == (["DOWN", "LESS", "UP"], ["GPUS"], ["DOWN x0.2", "UP x2.5"])
    assert caplog.text.count(f"{moves} 2: DOWN x0.2,UP x2.5") == 2, "a person reads it, before the switch and after"
    assert min(_rows("GPUS")) == DAYS[200] and _rows("DOWN") == api["DOWN"]
    _put("GPUS", _daily(DAYS[200:]))                     # bars-api's rows are mended, and ours
    api["GPUS"] = _daily(DAYS)
    res = _night(api)
    assert res["found"] == {"joined": 1} and res["names"][moves] == [] and _rows("GPUS") == _daily(DAYS)


def test_H1_older_rows_hidden_behind_a_gap_do_not_hide_the_ticker(api):
    """QQQ: its own days under another name. MS: another company's. Both reach as far back as bars-api's, so the first row
    stored says nothing is missing; 700 rows, so no copy of them is short."""
    foreign = {**_daily(DAYS[:40], 7), **_daily(DAYS[200:])}
    _put("QQQ", _daily(DAYS[:3] + DAYS[200:]))
    _put("MS", foreign)
    api["QQQ"] = api["MS"] = _daily(DAYS)
    for s in ("QQQ", "MS"):
        assert bs.get_first_ts(s, "D") == DAYS[0] and not ds.short(s), "NON-VACUITY: neither rule of before asks about it"
    assert _pack("QQQ", "MS")[0] == {"QQQ": (True, DAYS[200]), "MS": (True, DAYS[200])}, "CONTROL: whole, and too late"
    res = _night(api)
    assert res["found"] == {"joined": 1, "row": 1} and api.asked == ["MS", "QQQ"]
    assert sorted(res["names"]["asked, and a long gap hides older rows here"]) == ["MS", "QQQ"]
    assert _rows("QQQ") == _daily(DAYS) and _rows("MS") == foreign
    assert _pack("QQQ", "MS")[0] == {"QQQ": (True, DAYS[0]), "MS": (True, DAYS[200])} and _marks() == {"QQQ": True, "MS": None}
    res = _night(api)
    assert api.asked == ["MS"] and res["names"]["asked, and a long gap hides older rows here"] == ["MS"]


@pytest.mark.parametrize("days, k, hides", [(20, 5, False), (21, 5, True), (22, 5, True), (22, 1, False), (149, 1, False),
                                            (150, 1, True)])
def test_H2_the_start_compared_is_the_day_a_chart_starts_on(api, monkeypatch, days, k, hides):
    on = {datetime.strptime(str(d), "%Y%m%d").date().toordinal(): d for d in DAYS}
    pairs = [(AT[on[n - days]], AT[d]) for n, d in on.items() if n - days in on and AT[on[n - days]] >= 2]
    pairs = pairs[:260]                                  # a year of resume days: every month's end, and the year's
    assert len(pairs) == 260
    for n, (i, j) in enumerate(pairs):
        s = f"T{n}"
        _put(s, {**_daily(DAYS[i - 2:i + 1], k), **_daily(DAYS[j:j + 3])})
        assert ds._start(s) == min(ds._drawn(s, ds._stored(s))) == DAYS[j if hides else i - 2], (s, DAYS[i], DAYS[j])
    _put("KO", _daily(DAYS))
    monkeypatch.setattr(ds, "_drawn", lambda *a: 1 / 0)
    assert (ds._start("KO"), ds._start("GONE")) == (DAYS[0], None), "a series without a gap is not read as a chart"


def test_H3_a_start_hidden_in_both_stores_is_asked_about_once(api):
    _put("KO", _daily(DAYS[:3] + DAYS[200:]))
    api["KO"], api.first["KO"] = _daily(DAYS[200:]), DAYS[0]           # bars-api states its first row, hidden there too
    assert _night(api)["found"] == {"same": 1} and _marks() == {"KO": True}
    assert _night(api)["asked"] == 0


class Split(dict):
    """`split_auto._status`: the split pass comes by once bars-api was asked `at` tickers (each time, with `again`) and is at
    work, or due, for `lasts` seconds of the sleeps this pass waits in."""

    def __init__(self, api, kind, at, lasts, again=False):
        super().__init__(loop=True, running=False)
        self.api, self.kind, self.at, self.lasts, self.again, self.left, self.slept = api, kind, at, lasts, again, lasts, []

    def busy(self):
        if self.again and len(self.api.asked) > self.at:
            self.at, self.left = len(self.api.asked), self.lasts
        return len(self.api.asked) >= self.at and self.left > 0

    def get(self, key, other=None):
        return self.busy() if key == self.kind else super().get(key, other)

    def sleep(self, s):
        self.slept.append(s)
        assert len(self.slept) < 200, "the wait has no end"
        if s != ds.GAP_S:
            self.left -= s


@pytest.mark.parametrize("kind", ["running", "due"])
def test_W1_the_split_pass_is_waited_for_and_nothing_else(api, monkeypatch, kind):
    for s in "ABCDE":
        _put(s, _daily(DAYS[-300:]))
        api[s] = _daily(DAYS[-300:])

    def night(at, lasts, again=False):
        ds._save({})
        split = Split(api, kind, at, lasts, again)
        monkeypatch.setattr(split_auto, "_status", split)
        monkeypatch.setattr(split_auto, "pending", lambda now: kind == "due" and split.busy())
        return _night(api, "dry", sleep=split.sleep)
    for at in (0, 2):                                    # when the pass begins, and between two tickers
        res = night(at, 15)
        assert (res["ended"], res["found"], res["waited"]) == ("done", {"same": 5}, 15.0), at
    res = night(2, 10_000)
    assert (res["ended"], res["left"], res["waited"], api.asked) == ("tonight's time is spent", 3, ds.WAIT_S, ["A", "B"])
    assert night(0, 10_000)["ended"] == "outside the night's hours" and api.asked == []
    res = night(1, 50, again=True)                       # it comes by after every ticker: 50, 50, and 20 are left
    assert (res["left"], res["waited"], api.asked) == (2, ds.WAIT_S, ["A", "B", "C"]), "the wait is the night's, not a ticker's"
    monkeypatch.setitem(bars_night_fill._state, "running", True)
    res = night(0, 15)
    assert res["ended"] == "outside the night's hours" and api.asked == [], "the night fill is no split pass"


def test_W2_what_else_closes_the_night_ends_the_pass_at_once(api, monkeypatch):
    for s in ("A", "B"):
        _put(s, _daily(DAYS[-300:]))
        api[s] = _daily(DAYS[-300:])
    monkeypatch.setattr(bars_night_fill, "_state", Split(api, "running", 1, 15))
    res = _night(api, "dry")
    assert (res["left"], res["waited"], api.asked) == (1, 0.0, ["A"])


def test_N1_a_ticker_to_join_keeps_its_place_and_only_a_refused_one_goes_last(api):
    for s, k in (("AREF", 0.5), ("JOIN", 1), ("ZNEW", 1)):
        _put(s, _daily(DAYS[200:], k))
        api[s] = _daily(DAYS)
    assert _night(api, "dry", symbols=["AREF", "JOIN"])["found"] == {"join": 1, "seam": 1}
    assert _night(api)["found"] == {"joined": 2, "seam": 1} and api.asked == ["JOIN", "ZNEW", "AREF"]


def _four(api):
    """KO and QQQ to join, SNDK starts where bars-api's answer does, WM is on another scale."""
    for s, days, k in (("KO", DAYS[200:], 1), ("QQQ", DAYS[100:], 1), ("SNDK", DAYS[-300:], 1), ("WM", DAYS[200:], 0.5)):
        _put(s, _daily(days, k))
        api[s] = _daily(DAYS[-300:] if s == "SNDK" else DAYS)
    return {s: _rows(s) for s in api}


def test_G1_every_ticker_is_judged_before_a_row_is_written(api, caplog):
    before, at_each_read = _four(api), []

    def read(sym):
        at_each_read.append({s: _rows(s) for s in api} == before)
        return api.read(sym)
    with caplog.at_level("WARNING"):
        res = _night(api, go=ds.night, served=read)
    assert api.asked == ["KO", "QQQ", "WM", "SNDK", "KO", "QQQ"] and at_each_read == [True] * 5 + [False]
    assert (res["mode"], res["found"], res["asked"], res["rows"]) == ("on", {"joined": 2}, 2, 300)
    assert "(judge) join 2: KO,QQQ" in caplog.text and "(judge) seam 1: WM" in caplog.text
    assert "(on) joined 2: KO,QQQ" in caplog.text and "NOTHING IS WRITTEN" not in caplog.text
    assert _rows("KO") == _rows("QQQ") == _daily(DAYS) and _rows("WM") == before["WM"]
    assert _marks() == {"KO": True, "QQQ": True, "SNDK": True, "WM": None} and ds._load()["mode"] == "on"
    assert _pack("KO", "SNDK")[0] == {"KO": (True, DAYS[0]), "SNDK": (True, DAYS[-300])}
    res = _night(api, go=ds.night)
    assert api.asked == ["WM"] and res["asked"] == 0 and len(_marks()) == 4, "nothing to join: what is known stays known"


@pytest.mark.parametrize("limit, value, why", [
    ("JOIN_MOST", 1, "to join 2, at most 1"), ("JOIN_MOST", 2, None),
    ("REFUSED_MOST", 0, "refused 1, at most 0"), ("REFUSED_MOST", 1, None),
    ("UNREAD_MOST", 0, "unread 1, at most 0"), ("UNREAD_MOST", 1, None),
    ("failed", 1, "failed 1, at most 0"), ("BUDGET_S", 0.0, "the round ended \"tonight's time is spent\""),
])
def test_G2_outside_the_limits_the_build_is_the_one_without_the_switch(api, monkeypatch, caplog, limit, value, why):
    before = _four(api)
    if limit == "UNREAD_MOST":
        api["GONE"] = None
        api.first["GONE"] = DAYS[0]
        _put("GONE", _daily(DAYS[200:]))
    if limit == "failed":
        monkeypatch.setattr(ds, "plan", lambda s, server, real=ds.plan: 1 / 0 if s == "WM" else real(s, server))
    else:
        monkeypatch.setattr(ds, limit, value)
    monkeypatch.setenv("FFSEED_DAILY_START", "0")
    without = _pack(*before)
    monkeypatch.setenv("FFSEED_DAILY_START", "1")
    if limit != "BUDGET_S":
        _night(api, "dry")                               # Thursday's night, and what it found
        assert _marks()["SNDK"] is True and ds._load()["mode"] == "dry"
    with caplog.at_level("WARNING"):
        res = _night(api, go=ds.night)
    if why is None:
        assert res["found"] == {"joined": 2} and _rows("KO") == _daily(DAYS) and "NOTHING IS WRITTEN" not in caplog.text
        return
    assert res["written"] is False and f"NOTHING IS WRITTEN: {why}" in caplog.text
    assert {s: _rows(s) for s in before} == before and ds._load() == {}
    got = _pack(*before)
    assert got[0] == without[0] and got[0]["SNDK"] == (False, DAYS[-300]), "no mark is taken, of this round or a dry one"


def test_G2b_what_an_earlier_night_found_stands_when_a_later_one_writes_nothing(api, monkeypatch):
    _four(api)
    assert _night(api, go=ds.night)["found"] == {"joined": 2}
    held = ds._load()
    for s in ("IVV", "MGM"):
        _put(s, _daily(DAYS[200:]))
        api[s] = _daily(DAYS)
    monkeypatch.setattr(ds, "JOIN_MOST", 1)
    assert _night(api, go=ds.night)["written"] is False and ds._load() == held
    assert min(_rows("IVV")) == DAYS[200] and _pack("SNDK")[0] == {"SNDK": (True, DAYS[-300])}
    api.asof = date(2026, 11, 7)                         # no statement: the same
    assert _night(api, go=ds.night)["ended"] == "no statement" and ds._load() == held


def test_G3_both_rounds_share_the_nights_time(api, monkeypatch):
    names = ["ZZQA", "ZZQB", "ZZQC", "ZZQD"]             # (no real ticker: B took over another company's symbol and is cut)
    for s in names:
        _put(s, _daily(DAYS[200:]))
        api[s] = _daily(DAYS)
    monkeypatch.setattr(ds, "time", SimpleNamespace(monotonic=lambda: float(len(api.asked)), time=ds.time.time))
    monkeypatch.setattr(ds, "BUDGET_S", 5.0)
    res = _night(api, go=ds.night)
    assert api.asked == [*names, "ZZQA"] and (res["found"], res["left"]) == ({"joined": 1}, 3)
    assert min(_rows("ZZQA")) == DAYS[0] and min(_rows("ZZQB")) == DAYS[200] and _marks()["ZZQA"] is True


def test_U1_no_answer_and_no_statement_change_nothing(api, monkeypatch):
    for s in ("A", "B", "C", "D", "E"):
        _put(s, _daily(DAYS[-300:]))
        api[s], api.first[s] = None, DAYS[0]
    before = _pack("A", "D")[0]
    res = _night(api)
    assert (res["found"], res["left"], res["ended"]) == ({"unread": 3}, 2, "3 names unread in a row")
    assert _marks() == {} and _pack("A", "D")[0] == before
    api["B"] = _daily(DAYS[-300:])                       # three again, with an answer between them: not in a row
    api["D"] = _daily(DAYS[-300:])
    res = _night(api)
    assert (res["found"], res["ended"], _marks()) == ({"unread": 3, "same": 2}, "done", {"B": True, "D": True})
    for asof in (date(2026, 11, 7), date(2026, 11, 19)):     # eleven days old; of a session to come
        api.asof = asof
        assert _night(api)["ended"] == "no statement" and api.asked == [] and _marks() == {"B": True, "D": True}
    for said in (None, b"<html>"):
        assert ds.run(WED, "on", symbols=["A"], get=lambda k: said, clock=lambda: NIGHT)["ended"] == "no statement"


def test_U2_the_time_budget_ends_the_pass(api, monkeypatch):
    for s in ("A", "B"):
        _put(s, _daily(DAYS[-300:]))
        api[s] = _daily(DAYS[-300:])
    monkeypatch.setattr(ds, "BUDGET_S", 0.0)
    res = _night(api)
    assert (res["asked"], res["left"], api.asked) == (2, 2, []) and "time" in res["ended"]
    monkeypatch.setattr(ds, "BUDGET_S", 900.0)
    from api.services import bars_vendor_check as vc
    monkeypatch.setattr(vc, "_must_stop", lambda now: len(api.asked) >= 1)
    assert _night(api)["left"] == 1 and api.asked == ["A"]
    monkeypatch.setattr(vc, "_must_stop", lambda now: False)
    assert _night(api)["found"] == {"same": 1} and api.asked == ["B"] and _marks() == {"A": True, "B": True}


def test_C1_a_write_cut_between_two_slices_leaves_no_hole(api, monkeypatch):
    _put("QQQ", _daily(DAYS[200:]))
    api["QQQ"] = _daily(DAYS)
    monkeypatch.setattr(ds, "SLICE", 60)
    _cut_the_third(monkeypatch)
    assert _night(api)["found"] == {"failed": 1} and _marks() == {"QQQ": False}
    assert _rows("QQQ") == _daily(DAYS[80:]), "the newest of the missing days, without a hole"
    assert _pack("QQQ")[0] == {"QQQ": (False, DAYS[80])}, "820 rows, and not the whole series"
    assert _night(api)["found"] == {"joined": 1} and _rows("QQQ") == _daily(DAYS)
    assert ds.undo() == {"removed": 200, "kept": 0, "tickers": 1} and _rows("QQQ") == _daily(DAYS[200:])


def _cut_the_third(monkeypatch):
    """The third slice of the next write fails; every one after it is written."""
    real, calls = bs.put_bars, []

    def cut(*a, **k):
        calls.append(1)
        if len(calls) == 3:
            raise RuntimeError("killed")
        return real(*a, **k)
    monkeypatch.setattr(bs, "put_bars", cut)


def test_C2_days_that_fill_a_gap_inside_the_stored_series_are_announced_once(api, monkeypatch):
    """Three days of 2023, a gap, and the days a chart draws (it starts after such a gap): the missing days lie INSIDE the
    stored series, where a chart may hold their absence. The history number moves once a write, also when the write was cut."""
    _put("QQQ", _daily(DAYS[:3] + DAYS[400:]))
    api["QQQ"] = _daily(DAYS)
    assert _pack("QQQ")[0]["QQQ"][1] == DAYS[400], "CONTROL: the chart starts after the gap"
    monkeypatch.setattr(ds, "SLICE", 60)
    moved = []
    real = bs.bump_history_once
    monkeypatch.setattr(bs, "bump_history_once", lambda acc, *a: moved.append(real(acc, *a)))
    rev = bs.series_meta("QQQ", "D")["history_rev"]
    _cut_the_third(monkeypatch)
    assert _night(api)["found"] == {"failed": 1} and _rows("QQQ") == _daily(DAYS[:3] + DAYS[280:])
    os.remove(ds._path())                                # (a kill: the pass wrote no state; the log knows)
    assert not ds.short("QQQ") and bs.get_first_ts("QQQ", "D") == DAYS[0], "NON-VACUITY: neither start says it is short"
    held = bs.series_meta("QQQ", "D")["history_rev"]
    assert held > rev and moved == [1], "what a cut write added is announced too"
    assert _night(api)["found"] == {"joined": 1} and _rows("QQQ") == _daily(DAYS)
    assert bs.series_meta("QQQ", "D")["history_rev"] > held and moved == [1, 1]
    since, = bs._conn().execute("SELECT history_changed_from FROM series_meta WHERE ticker='QQQ' AND tf='D'").fetchone()
    assert since == DAYS[3]


def test_K1_what_was_found_is_remembered_until_a_start_moves(api, monkeypatch):
    for s in ("NBIS", "QQQ"):
        _put(s, _daily(DAYS[-300:]))
        api[s] = _daily(DAYS[-300:])
    assert _night(api)["found"] == {"same": 2}
    assert _night(api)["asked"] == 0
    api["QQQ"] = _daily(DAYS)                            # bars-api took older days since
    res = _night(api)
    assert api.asked == ["QQQ"] and res["found"] == {"joined": 1} and _pack("QQQ")[0] == {"QQQ": (True, DAYS[0])}
    monkeypatch.setattr(ds.late, "LATE", {"NBIS": "2011-05-24"})
    assert _night(api)["asked"] == 0 and _marks() == {"NBIS": False, "QQQ": True}
    assert _pack("NBIS")[0]["NBIS"][0] is False
    for asked, mark in ((ds._iso(DAYS[0]), True), (ds._iso(DAYS[0] - 1), None)):     # (then: another company's days)
        monkeypatch.setattr(ds.late, "ASKED", {"QQQ": asked})
        assert _night(api)["asked"] == 0 and _marks() == {"NBIS": False, "QQQ": mark}


def test_O1_dry_and_off_write_nothing_and_the_pass_never_raises(api, monkeypatch, caplog):
    _put("QQQ", _daily(DAYS[200:]))
    api["QQQ"] = _daily(DAYS)
    before, mark = _rows("QQQ"), _pack("QQQ")[0]
    with caplog.at_level("WARNING"):
        res = _night(api, "dry")
    assert res["found"] == {"join": 1} and res["rows"] == 200
    said = [r.getMessage() for r in caplog.records if "ffseed-dstart" in r.getMessage()]
    assert said[-1] == "[ffseed-dstart] (dry) join 1: QQQ" and '"mode": "dry"' in said[0]
    assert _rows("QQQ") == before and _pack("QQQ")[0] == mark
    assert bs._conn().execute("SELECT count(*) FROM sqlite_master WHERE name='daily_start_log'").fetchone()[0] == 0
    monkeypatch.setenv("FFSEED_DAILY_START", "1")
    caplog.clear()
    api.asked.clear()
    with caplog.at_level("WARNING"):
        res = ds.before_build(WED, now=NIGHT.replace(hour=15))
    assert res["ended"] == "outside the night's hours" and _rows("QQQ") == before, "never in the day's hours"
    assert "NOT RUN (mode judge) at 15:45 ET" in caplog.text
    monkeypatch.setattr(data_sync, "get_bytes", api.get_bytes)
    monkeypatch.setattr(door, "served_days", api.read)
    monkeypatch.setattr(ffseed, "fill_universe", lambda: ["QQQ"])
    monkeypatch.setattr(ffseed, "universe", lambda: ["QQQ"])
    assert ds.before_build(WED, now=NIGHT)["found"] == {"joined": 1} and api.asked == ["QQQ", "QQQ"]
    assert _rows("QQQ") == _daily(DAYS) and ds.undo()["removed"] == 200
    ran = []
    monkeypatch.setattr(ds, "run", lambda asof, how, **k: ran.append(how) or {"ok": 1})
    for value, want in (("0", []), ("", []), ("on", []), ("dry", ["dry"]), ("1", ["judge"]), ("undo", ["undo"])):
        monkeypatch.setenv("FFSEED_DAILY_START", value)
        ran.clear()
        ds.before_build(WED, now=NIGHT)
        assert ran == want, value
    monkeypatch.delenv("FFSEED_DAILY_START")
    assert ds.before_build(WED, now=NIGHT) is None and ran == ["undo"]
    monkeypatch.setenv("FFSEED_DAILY_START", "1")
    monkeypatch.setattr(ds, "run", lambda asof, how, **k: 1 / 0)
    assert ds.before_build(WED, now=NIGHT) is None


def test_O2_undo_takes_out_what_the_pass_added_and_only_that(api):
    _put("QQQ", _daily(DAYS[200:]))
    api["QQQ"] = _daily(DAYS)
    _night(api)
    _put("QQQ", _off(_daily(DAYS[50:51]), DAYS[50:51], 1.01))          # another job's correction since
    res = _night(api, "undo")
    assert (res["removed"], res["kept"], res["tickers"]) == (199, 1, 1)
    assert set(_rows("QQQ")) == {DAYS[50], *DAYS[200:]} and ds._load() == {}
    assert _night(api, "undo")["tickers"] == 0


def test_X1_bars_api_states_both_ends_of_every_stored_daily(api, monkeypatch, caplog):
    got = {}
    _put("QQQ", _daily(DAYS))
    _put("SNDK", _daily(DAYS[-300:]))
    _put("ADSE", _daily(DAYS[5:-3]))                     # it ended three sessions ago

    def put(key, body, ctype):
        if key == wm_served.ENDS_KEY and got.get("fail"):
            raise OSError("no")
        got[key] = body
        return True
    ends = [("ADSE", DAYS[-4]), ("GONE", DAYS[-9]), ("QQQ", DAYS[-1]), ("SNDK", DAYS[-1])]        # (GONE: no row left)
    monkeypatch.setattr(wm_served, "_daily_ends", lambda: ends)
    monkeypatch.setattr(ffseed, "wm_recent_splits", lambda asof: frozenset())
    st = wm_served.export(WED, put=put, rest=lambda s: None)
    first = {"ADSE": DAYS[5], "QQQ": DAYS[0], "SNDK": DAYS[-300]}
    said = {"asof": WED.isoformat(), "first": first, "last": {"ADSE": DAYS[-4]}}
    assert json.loads(got[wm_served.ENDS_KEY]) == said and st["daily_ends"] == [3, 1] and ds.stated(got.get, WED) == first
    # the same for a list of names, whose ends are read one by one
    got.clear()
    wm_served.export(WED, names=[s for s, _last in ends], put=put, rest=lambda s: None)
    assert json.loads(got[wm_served.ENDS_KEY]) == said
    got.clear()
    got["fail"] = True
    st = wm_served.export(WED, put=put, rest=lambda s: None)
    assert st["daily_ends"] == [0, 0] and {wm_served.KEY.format(tf=tf) for tf in ("W", "M")} <= set(got)


def test_X2_the_pass_runs_after_the_intraday_hours_and_before_the_packs():
    src = inspect.getsource(ffseed._nightly)
    at = [src.index(x) for x in ("intraday.run_pass(asof)", "ffseed_daily_start.before_build(asof)",
                                 "ffseed_daily_catchup.before_build(asof)", "build_and_publish(asof=asof)")]
    assert at == sorted(at)
    # the rebuild before the open has no minutes for it: it calls build_and_publish itself, and that holds no such pass
    before_the_open = inspect.getsource(ffseed_preopen)
    assert "ffseed.build_and_publish(" in before_the_open and "nightly(" not in before_the_open.replace("nightly_packs(", "")
    assert "daily_start" not in before_the_open + inspect.getsource(ffseed.build_and_publish)
