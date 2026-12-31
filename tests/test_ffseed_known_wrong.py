"""The device packs' known-wrong list (api/services/ffseed_known_wrong.py): a listed bar is corrected, or its ticker left
out, only while the store still holds the wrong bar."""
import json
from datetime import date

import pytest

from api.services import ffseed, ffseed_format as fmt, ffseed_known_wrong as kw
from tests.test_ffseed import _ALL, _eth_day, _fake_read, _offline_split_sources, _trading_days  # noqa: F401

ASOF = date(2026, 11, 18)
DAYS = _trading_days(date(2026, 11, 2), 13)
ROWS = [b for d in DAYS for b in _eth_day(d, 15)]
BAD = dict([b for b in ROWS if ffseed.is_rth_bar(b["t"])][-60], h=140.0)          # one bar with a phantom wick
WRONG = [BAD if b["t"] == BAD["t"] else b for b in ROWS]
OHLC = lambda b: [b["o"], b["h"], b["l"], b["c"]]        # noqa: E731
TRUE = next(b for b in ROWS if b["t"] == BAD["t"])


@pytest.fixture
def listed(tmp_path, monkeypatch):
    def put(fix=None, out=None, drop=None, served=None):
        p = tmp_path / f"{len(list(tmp_path.iterdir()))}.json"
        p.write_text(json.dumps({"fix": fix or {}, "out": out or {}, **({"drop": drop} if drop is not None else {}),
                                 **({"served": served} if served is not None else {})}))
        monkeypatch.setattr(kw, "PATH", str(p))
    monkeypatch.delenv("FFSEED_KNOWN_WRONG", raising=False)
    return put


def build(tf="15", rows=WRONG, syms=("AAA", "BBB")):
    table = {("AAA", tf): rows, ("BBB", tf): WRONG}
    counts = {}
    data, st = ffseed.build_tf(tf, list(syms), ASOF, "B", depth=300, read=_fake_read(table), complete=_ALL,
                               per_symbol=counts)
    return data, st, counts


def high_at(data, sym, t):
    b = next(b for b in fmt.read_served(data, sym) if b["t"] == t)
    return b["h"], b["l"], float(b["v"])


def test_a_listed_bar_is_corrected_and_only_that_ticker(listed):
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    pack, st, _ = build()
    assert high_at(pack, "AAA", BAD["t"]) == (TRUE["h"], TRUE["l"], float(BAD["v"]))
    assert high_at(pack, "BBB", BAD["t"])[0] == 140.0
    assert st["symbols"] == 2 and st["known_wrong"] == 0


def test_a_correction_may_carry_the_volume(listed):
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), [*OHLC(TRUE), 77]]]}})
    pack, _, _ = build()
    assert high_at(pack, "AAA", BAD["t"]) == (TRUE["h"], TRUE["l"], 77.0)


def test_a_bar_the_store_no_longer_holds_wrong_is_not_touched(listed):
    other = dict(BAD, h=139.0)
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    pack, _, _ = build(rows=[other if b["t"] == BAD["t"] else b for b in ROWS])
    assert high_at(pack, "AAA", BAD["t"])[0] == 139.0


def test_a_ticker_is_left_out_while_it_holds_a_listed_bar_and_packed_once_it_does_not(listed):
    listed(out={"15": {"AAA": [[BAD["t"] + 900, [1.0, 1.0, 1.0, 1.0]], [BAD["t"], OHLC(BAD)]]}})
    pack, st, counts = build()
    assert st["known_wrong"] == 1 and st["symbols"] == 1 and counts["AAA"] == {("known_wrong", None): 1}
    assert set(fmt.read_trailer(pack)["symbols"]) == {"BBB"}
    _pack, st, _ = build(rows=ROWS)
    assert st["known_wrong"] == 0 and st["symbols"] == 2


def test_one_timeframe_never_answers_for_another(listed):
    listed(out={"60": {"AAA": [[BAD["t"], OHLC(BAD)]]}}, fix={"5": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    pack, st, _ = build()
    assert st["symbols"] == 2 and high_at(pack, "AAA", BAD["t"])[0] == 140.0


def test_the_off_switch_and_an_unreadable_list_change_nothing(listed, tmp_path, monkeypatch):
    listed(out={"15": {"AAA": [[BAD["t"], OHLC(BAD)]]}})
    monkeypatch.setenv("FFSEED_KNOWN_WRONG", "0")
    assert build()[1]["symbols"] == 2
    monkeypatch.delenv("FFSEED_KNOWN_WRONG")
    assert build()[1]["symbols"] == 1
    for text in ("", "{}", '{"fix": 1, "out": 2}'):
        p = tmp_path / f"broken{len(text)}.json"
        p.write_text(text)
        monkeypatch.setattr(kw, "PATH", str(p))
        assert build()[1]["symbols"] == 2


@pytest.mark.parametrize("entry", [
    7, "x", [7], [[BAD["t"]]], [["noon", OHLC(BAD), OHLC(TRUE)]], [[BAD["t"], ["x"], OHLC(TRUE)]],
    [[BAD["t"], OHLC(BAD), 5]], [[BAD["t"], [None] * 4, OHLC(TRUE)]]])
def test_one_bad_entry_costs_that_ticker_its_correction_and_nothing_else(listed, entry):
    listed(fix={"15": {"AAA": entry, "BBB": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}}, out={"5": {"AAA": entry}})
    pack, st, _ = build()
    assert st["symbols"] == 2 and high_at(pack, "AAA", BAD["t"])[0] == 140.0
    listed(drop={"15": {"AAA": entry}}, fix={"15": {"BBB": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    pack, st, _ = build()
    assert st["symbols"] == 2 and high_at(pack, "AAA", BAD["t"])[0] == 140.0
    assert high_at(pack, "BBB", BAD["t"])[0] == TRUE["h"]
    listed(out={"15": {"AAA": entry, "BBB": [[BAD["t"], OHLC(BAD)]]}})
    _pack, st, _ = build()
    assert st["symbols"] == 1 and st["known_wrong"] == 1


def served_times(data, sym):
    return [b["t"] for b in fmt.read_served(data, sym)]


def test_a_dropped_bar_leaves_the_pack_and_the_ticker_stays(listed):
    """(2026-12-20) A bar the server holds in neither session: gone from the pack, the ticker packed with the rest."""
    listed(drop={"15": {"AAA": [[BAD["t"], OHLC(BAD)]]}})
    pack, st, _ = build()
    aaa, bbb = served_times(pack, "AAA"), served_times(pack, "BBB")
    assert st["symbols"] == 2 and st["known_wrong"] == 0
    assert BAD["t"] not in aaa and BAD["t"] in bbb
    assert sorted(set(bbb) - set(aaa)) == [BAD["t"]], "only the listed bar went"


def test_a_drop_compares_first(listed):
    other = dict(BAD, h=139.0)
    listed(drop={"15": {"AAA": [[BAD["t"], OHLC(BAD)]]}})
    pack, st, _ = build(rows=[other if b["t"] == BAD["t"] else b for b in ROWS])
    assert st["symbols"] == 2 and high_at(pack, "AAA", BAD["t"])[0] == 139.0


def test_a_drop_of_the_windows_first_row_leaves_the_ticker_out(listed):
    listed()
    t0 = served_times(build()[0], "AAA")[0]                     # the window's first row, with nothing listed
    first = next(b for b in WRONG if b["t"] == t0)
    listed(drop={"15": {"AAA": [[first["t"], OHLC(first)]]}})
    pack, st, counts = build()
    assert st["symbols"] == 1 and st["known_wrong"] == 1 and set(fmt.read_trailer(pack)["symbols"]) == {"BBB"}


def test_a_drop_and_a_fix_of_one_ticker_both_hold(listed):
    nxt = next(b for b in WRONG if b["t"] > BAD["t"] and ffseed.is_rth_bar(b["t"]))
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}}, drop={"15": {"AAA": [[nxt["t"], OHLC(nxt)]]}})
    pack, st, _ = build()
    assert st["symbols"] == 2 and high_at(pack, "AAA", BAD["t"])[0] == TRUE["h"] and nxt["t"] not in served_times(pack, "AAA")


def test_a_served_correction_holds_in_the_pack_and_the_store_job_never_sees_it(listed):
    """(2026-12-20) `served`: what /api/bars answers for the bar, for the packs only. bars_own_wicks writes `fix` bars into
    the store; it reads only `fix`."""
    from api.services import bars_own_wicks as ow
    listed(served={"15": {"AAA": [[BAD["t"], OHLC(BAD), [*OHLC(TRUE), 77]]]}})
    pack, st, _ = build()
    assert st["symbols"] == 2 and high_at(pack, "AAA", BAD["t"]) == (TRUE["h"], TRUE["l"], 77.0)
    assert ow.listed(BAD["t"] - 1, BAD["t"] + 1) == {}
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    assert set(ow.listed(BAD["t"] - 1, BAD["t"] + 1)) == {"AAA"}, "CONTROL: a fix entry is the store job's"


def test_a_drop_of_another_timeframe_changes_nothing(listed):
    listed(drop={"60": {"AAA": [[BAD["t"], OHLC(BAD)]]}})
    pack, st, _ = build()
    assert st["symbols"] == 2 and BAD["t"] in served_times(pack, "AAA")


def test_an_extended_hour_is_made_of_the_quarter_hours_as_the_list_says_they_read(listed):
    """(2026-12-30) bars-api makes its extended hours of its stored 15m, which `bars_own_wicks` has put right; the packs'
    were made of the 15m as this worker holds them, and kept the print."""
    from api.services import ffseed_eth as eth
    held = {"15": WRONG}

    def rows():
        return eth.symbol_rows("AAA", 20261118, 300, read=lambda s, tf, n: (held.get(tf, [])[-n:], len(held.get(tf, [])[-n:])),
                               complete=lambda s, tf: tf in held)
    hour = lambda got: next(b for b in got["60"][0] if b["t"] <= BAD["t"] < b["t"] + 3600)              # noqa: E731
    listed()
    was = rows()
    assert hour(was)["h"] == 140.0, "CONTROL: nothing is listed, the hour holds the print"
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    got = rows()
    assert got["60"] == (eth.eth_hours([TRUE if b["t"] == BAD["t"] else b for b in WRONG], False)[-300:], was["60"][1])
    assert hour(got)["h"] < 140.0 and [b for b in got["60"][0] if b != hour(got)] == [b for b in was["60"][0] if b != hour(was)]
    # the ticker left out of the 15m for a bar older than the 15m's own window: the hours of the rows as stored
    listed(out={"15": {"AAA": [[ROWS[0]["t"], OHLC(ROWS[0])]]}})
    assert rows()["60"] == was["60"]


def test_the_manifest_says_how_many_were_left_out(listed):
    listed(out={"15": {"AAA": [[BAD["t"], OHLC(BAD)]]}})
    data, st = ffseed.build_tf("15", ["AAA", "BBB"], ASOF, "B", depth=300,
                               read=_fake_read({("AAA", "15"): WRONG, ("BBB", "15"): WRONG}), complete=_ALL)
    assert ffseed.manifest_entry("15", "B", data, st)["skipped"]["known_wrong"] == 1


def test_the_shipped_list_is_whole():
    """Every entry is (a grid time, four prices, four prices); a correction leaves a possible bar and changes one; no
    ticker is both corrected and left out; and what it leaves out keeps every timeframe above its publish floor."""
    got = json.loads(open(kw.PATH, encoding="ascii").read())
    assert set(got) >= {"fix", "out"}
    step = {"5": 300, "15": 900, "30": 1800, "60": 3600}
    for tf, by in got["fix"].items():
        assert tf in step and not set(by) & set(got["out"].get(tf, {}))
        for sym, rows in by.items():
            for t, old, new in rows:
                o, h, l, c = new[:4]
                assert ffseed.is_rth_bar(t) and len(old) == 4 and old != new[:4] and len(new) in (4, 5), sym
                assert 0 < l <= min(o, c) <= max(o, c) <= h, sym
    for tf, by in got["out"].items():
        assert tf in step and len(by) < 1500
        for sym, rows in by.items():
            assert rows and all(ffseed.is_rth_bar(t) and len(o) == 4 for t, o in rows), sym
    for tf, by in got.get("served", {}).items():
        assert tf in step and not set(by) & set(got["out"].get(tf, {})) and not set(by) & set(got["fix"].get(tf, {}))
        for sym, rows in by.items():
            for t, old, new in rows:
                o, h, l, c = new[:4]
                assert ffseed.is_rth_bar(t) and len(old) == 4 and old != new[:4] and len(new) in (4, 5), sym
                assert 0 < l <= min(o, c) <= max(o, c) <= h, sym
    for tf, by in got.get("drop", {}).items():
        assert tf in step and not set(by) & set(got["out"].get(tf, {}))
        for sym, rows in by.items():
            assert rows and all(ffseed.is_rth_bar(t) and t % step[tf] == 0 and len(o) == 4 for t, o in rows), sym
