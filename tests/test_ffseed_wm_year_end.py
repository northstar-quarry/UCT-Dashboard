"""THE LAST SESSION OF 2026 (Thursday 2026-12-31; Friday 2027-01-01 is a holiday) and the W / M copies of the names bars-api's
export leaves out (FFSEED_WM_LEFT_OUT, api/services/ffseed_wm_left_out.py). The export and the build of that evening see the week of
12-28 and December as the period in progress; a device reads the copy on Friday, on Saturday and on Monday 2027-01-04, when both are
completed periods. Main list and wider list, W and M.

  Y1 what the device draws on each of those days, before and after Monday's first trade, is /api/bars' answer: every completed
     period in all five values, the week of 12-28 and December from the daily, whole, never missing
     (one fixture: resample.yearend.test.js holds the page's own composition to the same rows)
  Y2 a stored candle that is the daily's own through an earlier day is refused for a period that ends with the session, and why:
     after Monday's first trade the server serves it as December (a week waits for the provider first; it is refused all the same)
  Y3 any other candle, another volume alone, or none: refused too
  Y4 the calendar: which sessions end a week or a month; ISO week 53 and its label
  Y5 a period that runs on after the session: the daily's own through an earlier day is taken, and the page's answer is the
     device's picture
All data synthetic.
"""
import hashlib
import json
from datetime import date
from pathlib import Path

import pytest

from api.services import bars_fetch as bf, bars_sqlite as bs, ffseed, ffseed_format as fmt
from api.services import ffseed_wm_exceptions as wx, ffseed_wm_left_out as lw, wm_served
from tests.test_bars_wm_from_live_daily import clock  # noqa: F401 -- fixture
from tests.test_ffseed_wm import _resample, store  # noqa: F401 -- fixture
from tests.test_ffseed_wm_exceptions import BUILD, TFS, _key, _rows, quiet_provider, r2  # noqa: F401
from tests.test_ffseed_wm_left_out import page  # noqa: F401 -- fixture

FIX = json.loads((Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "deviceStore" / "__fixtures__"
                  / "wm_year_end.json").read_text(encoding="utf-8"))
ASOF = date(2026, 12, 31)
READS = {"Friday": (2027, 1, 1, 10, 0), "Saturday": (2027, 1, 2, 12, 0), "Monday before the open": (2027, 1, 4, 8, 0),
         "Monday after its first trade": (2027, 1, 4, 9, 45)}
LABEL = {"W": "2027-01-01", "M": "2026-12-01"}               # the week of 12-28 by its ISO week's Friday, a holiday


def _bars(rows):
    return [{"t": wx._iso(r[0]), **dict(zip("ohlcv", r[1:]))} for r in rows]


def _have(rows):
    return _rows(_bars(rows))


DAILY, MONDAY = _bars(FIX["D"]), _bars([FIX["monday"]])


def _put(sym, tf, rows):
    bs.put_bars(sym, tf, [dict(b) for b in rows], date_tf=True)


def _name(sym, newest=None):
    """A thin name (no trade on 12-15 and 12-29) as bars-api holds it: its days through 12-31, its weeks and months; the newest
    of each as `newest(tf, its own)`, None: not there."""
    _put(sym, "D", DAILY)
    for tf in TFS:
        rows = _bars(FIX[tf]["server"])
        last = newest(tf, rows[-1]) if newest else rows[-1]
        _put(sym, tf, rows[:-1] + ([last] if last else []))


def _through(day):
    """`newest` of `_name`: the daily's own through `day` (nobody asked bars-api for the name since)."""
    return lambda tf, own: _resample(tf, [b for b in DAILY if b["t"] <= day])[-1]


def _evening(r2, main, wider=(), asof=ASOF):  # noqa: F811
    """bars-api's export of the session, then the worker's W / M step over the main list's and the wider one's D packs."""
    st = wm_served.export(asof, names=[*main, *wider], recent=frozenset(), rest=lambda s: None)
    d = [ffseed.build_tf("D", list(names), asof, BUILD, comp="raw")[0] for names in (main, wider) if names]
    m = {"v": 1, "kind": fmt.KIND, "build": BUILD, "asof": asof.isoformat(),
         "tfs": {"D": {"key": "x", "sha256": hashlib.sha256(d[0]).hexdigest()}}}
    r2[f"{ffseed.PREFIX}/latest.json"] = json.dumps(m).encode()
    out = wx.after_publish(m, lambda: iter(d))
    packs = {tf: (r2[out["tfs"][tf]["key"]], fmt.read_trailer(r2[out["tfs"][tf]["key"]])) for tf in TFS if tf in out["tfs"]}
    return st, packs, d


def _device(sym, tf, packs, d, later=()):
    """The page's composition (resample.js composeExceptions, held to these rows by resample.yearend.test.js): the weeks and
    months of the D copy and of the days since, with the pack's bars laid over them."""
    days = next(fmt.read_served(x, sym) for x in d if sym in fmt.read_trailer(x)["symbols"])
    got = _rows(_resample(tf, [*days, *later]))
    got.update(_rows(fmt.read_served(packs[tf][0], sym)))
    return got


@pytest.fixture
def armed(monkeypatch, clock):  # noqa: F811
    monkeypatch.setenv(lw.ENV, "1")
    clock(2026, 12, 31, 20, 45)


def _vendor(monkeypatch, days):
    """The provider's refresh of a stored tail: its days resampled, from the tail's own period on (bars_fetch `_delta_rows`)."""
    for tf, name in (("W", "_delta_weekly"), ("M", "_delta_monthly")):
        monkeypatch.setattr(bf, name, lambda s, last, tf=tf: [dict(b) for b in _resample(tf, days) if _key(b) >= int(last)])


@pytest.mark.parametrize("read", list(READS))
def test_Y1_the_device_draws_the_answer_of_api_bars(r2, page, armed, clock, monkeypatch, read):  # noqa: F811
    for s in ("CTRL", "THIN", "WIDE"):
        _name(s)
    _put("CTRL", "D", [{**DAILY[-1], "t": t} for t in ("2026-09-16", "2026-12-15", "2026-12-29")])     # (no hole: not left out)
    st, packs, d = _evening(r2, ["CTRL", "THIN"], ["WIDE"])
    assert json.loads(r2[wm_served.LEFT_KEY])["W"] == dict.fromkeys(("THIN", "WIDE"), "overlay-daily-hole")
    clock(*READS[read])
    later = MONDAY if read == "Monday after its first trade" else []
    _vendor(monkeypatch, DAILY + later)
    for tf in TFS:
        assert {"THIN", "WIDE"} <= set(packs[tf][1]["symbols"]) and "ended" not in packs[tf][1]
        for s in ("THIN", "WIDE"):
            assert _rows(fmt.read_served(packs[tf][0], s)) == _have(FIX[tf]["ship"]), "the one bar the server serves otherwise"
            if later:
                _put(s, "D", later)
            server, device = _rows(page(s, tf)), _device(s, tf, packs, d, later)
            assert {t: v for t, v in server.items() if t <= LABEL[tf]} == _have(FIX[tf]["server"]), (s, tf)
            assert {t: device.get(t) for t in server} == server, (s, tf, "every period, all five values")
            assert device[LABEL[tf]] == _rows(_resample(tf, DAILY))[LABEL[tf]] == server[LABEL[tf]], "whole, from its days"
            assert set(device) - set(server) <= {wx._iso(FIX[tf]["next"][0]) for _ in later}, "beyond it only Monday's own"
            if later:                                         # the refresh behind that answer adds the new period, nothing else
                _put(s, tf, [b for b in _resample(tf, DAILY + MONDAY) if b["t"] >= LABEL[tf]])
                assert _rows(page(s, tf)) == device, (s, tf)


@pytest.mark.parametrize("day", ["2026-12-24", "2026-12-28", "2026-12-30"])
def test_Y2_behind_is_refused_for_a_period_that_ends_with_the_session(r2, page, armed, clock, monkeypatch, caplog, day):  # noqa: F811
    _name("OWN")
    _name("LATE", _through(day))
    _name("WIDE", _through(day))
    with caplog.at_level("WARNING"):
        _st, packs, d = _evening(r2, ["LATE", "OWN"], ["WIDE"])
    for tf in TFS:
        # (12-24 is before the week of 12-28 began: the stored tail is the week before, the last week's candle not there yet)
        absent = tf == "W" and day == "2026-12-24"
        assert set(packs[tf][1]["symbols"]) == {"OWN"}, tf
        assert f"tf={tf} closing-{'absent' if absent else 'behind'} 1-2 of 2: LATE WIDE" in caplog.text
    clock(*READS["Monday after its first trade"])
    _put("LATE", "D", MONDAY)
    _vendor(monkeypatch, DAILY + MONDAY)
    december, week = _rows(page("LATE", "M"))[LABEL["M"]], _rows(page("LATE", "W"))[LABEL["W"]]
    assert december == _rows(_resample("M", [b for b in DAILY if b["t"] <= day]))[LABEL["M"]], "served as it was stored"
    assert december != _have(FIX["M"]["server"])[LABEL["M"]], "what it is refused for"
    assert week == _have(FIX["W"]["server"])[LABEL["W"]], "bars_fetch._is_cold_stale_weekly"


def test_Y3_another_candle_another_volume_or_none(r2, armed, caplog):  # noqa: F811
    _name("OWN")
    _name("OTHER", lambda tf, own: {**own, "h": own["h"] + 1})
    _name("SHARES", lambda tf, own: {**own, "v": own["v"] + 5})
    _name("NONE", lambda tf, own: None)
    with caplog.at_level("WARNING"):
        _st, packs, _d = _evening(r2, ["NONE", "OTHER", "OWN", "SHARES"])
    for tf in TFS:
        assert set(packs[tf][1]["symbols"]) == {"OWN"}, tf
        assert f"tf={tf} closing 1-2 of 2: OTHER SHARES" in caplog.text and f"tf={tf} closing-absent 1-1 of 1: NONE" in caplog.text


def test_Y4_the_calendar():
    for asof, week, month in (("2026-12-24", True, False), ("2026-12-28", False, False), ("2026-12-30", False, False),
                              ("2026-12-31", True, True), ("2027-01-04", False, False), ("2027-01-08", True, False),
                              ("2026-11-25", False, False), ("2026-11-27", True, False), ("2026-11-30", False, True),
                              ("2027-03-25", True, False), ("2027-03-31", False, True)):
        assert (lw._ends_with(asof, "W"), lw._ends_with(asof, "M")) == (week, month), asof
    assert not bf._is_trading_day_ymd(date(2027, 1, 1)) and bf._is_trading_day_ymd(date(2027, 1, 4))
    assert date(2026, 12, 31).isocalendar()[:2] == date(2027, 1, 1).isocalendar()[:2] == (2026, 53)
    assert date(2027, 1, 4).isocalendar()[:2] == (2027, 1)
    for day, week, month in ((20261224, 20261225, 20261201), (20261228, 20270101, 20261201), (20261231, 20270101, 20261201),
                             (20270104, 20270108, 20270101)):
        assert (bf._wm_key_of("W", day), bf._wm_key_of("M", day)) == (week, month)
        assert (wx._label("W", wx._iso(day)), wx._label("M", wx._iso(day))) == tuple(
            fmt._day_seconds(wx._iso(k)) for k in (week, month))
    assert [r[0] for r in FIX["W"]["server"][-2:]] == [20261225, 20270101] and FIX["W"]["next"][0] == 20270108


@pytest.mark.parametrize("read", [(2026, 12, 30, 20, 50), (2026, 12, 31, 8, 0), (2026, 12, 31, 9, 45)])
def test_Y5_behind_is_taken_while_the_period_runs_on(r2, page, armed, clock, monkeypatch, caplog, read):  # noqa: F811
    asof = date(2026, 12, 30)                                 # (a session of the same week and month follows)
    days = [b for b in DAILY if b["t"] <= asof.isoformat()]
    clock(2026, 12, 30, 20, 45)
    for s in ("LATE", "WIDE"):
        _name(s, _through("2026-12-28"))
        bs.delete_rows(s, "D", [20261231])
    with caplog.at_level("WARNING"):
        _st, packs, d = _evening(r2, ["LATE"], ["WIDE"], asof)
    clock(*read)
    later = [DAILY[-1]] if read[3] == 9 else []
    _vendor(monkeypatch, days + later)
    for tf in TFS:
        assert set(packs[tf][1]["symbols"]) == {"LATE", "WIDE"} and f"tf={tf} ok-behind 1-2 of 2: LATE WIDE" in caplog.text
        assert "2 of them behind the daily, 0 with another volume; not: {}" in caplog.text
        for s in ("LATE", "WIDE"):
            for b in later:
                _put(s, "D", [b])
            stored = _rows(bf._fmt_sqlite_bars(bf.read_newest(s, tf, 600), tf, s))
            server, device = _rows(page(s, tf)), _device(s, tf, packs, d, later)
            assert stored[LABEL[tf]] != device[LABEL[tf]] and LABEL[tf] not in _rows(fmt.read_served(packs[tf][0], s))
            assert server == device, (s, tf, "the page's first answer waits for the provider: the daily's own candle")
