"""The candles nobody traded (api/services/ffseed_no_trade.py): a listed one leaves the pack, the record fills its depth
with older rows, and a list that is not what it says leaves out nothing."""
import json
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import ffseed, ffseed_format as fmt, ffseed_no_trade as nt
from tests.test_ffseed import _ALL, _eth_day, _fake_read, _offline_split_sources, _trading_days  # noqa: F401

ASOF = date(2026, 11, 18)
DAYS = _trading_days(date(2026, 11, 2), 13)
ROWS = [b for d in DAYS for b in _eth_day(d, 15)]
RTH = [b["t"] for b in ROWS if ffseed.is_rth_bar(b["t"])]            # 13 days of 26: 338
GONE = [RTH[-60], RTH[-59], RTH[-7]]
N = 300


def b36(n):
    out = ""
    while n:
        n, r = divmod(n, 36)
        out = "0123456789abcdefghijklmnopqrstuvwxyz"[r] + out
    return out or "0"


def text(ts):
    at = [t // 300 for t in ts]
    return " ".join(b36(x - y) for x, y in zip(at, [0, *at]))


@pytest.fixture
def listed(tmp_path, monkeypatch):
    """put(tfs, how, count): the list {tf: {ticker: times or an entry's text}} in place, the switch at `how`."""
    def put(tfs, how="1", count=None, **head):
        tfs = {tf: {s: v if isinstance(v, str) else text(v) for s, v in names.items()} for tf, names in tfs.items()}
        said = {tf: [len(names), sum(len(v.split(" ")) for v in names.values())] for tf, names in tfs.items()}
        p = tmp_path / f"{len(list(tmp_path.iterdir()))}.json"
        p.write_text(json.dumps({"v": 1, "made": "2026-12-30", "count": count or said, "tfs": tfs, **head}))
        monkeypatch.setattr(nt, "PATH", str(p))
        monkeypatch.setenv(nt.ENV, how)
    monkeypatch.delenv(nt.ENV, raising=False)
    monkeypatch.delenv(nt.MAX_ENV, raising=False)
    return put


def build(tf="15", rows=ROWS, syms=("AAA", "BBB"), complete=_ALL, **kw):
    counts = {}
    data, st = ffseed.build_tf(tf, list(syms), ASOF, "B", depth=N, read=_fake_read({(s, tf): rows for s in syms}),
                               complete=complete, per_symbol=counts, **kw)
    return data, st, counts


def at(data, sym):
    return [b["t"] for b in fmt.read_served(data, sym)]


PLAIN = RTH[-N:]                                                     # the record without any list


def test_a_listed_candle_leaves_the_pack_and_older_rows_fill_the_depth(listed):
    before, _, _ = build()
    listed({"15": {"AAA": GONE}})
    pack, st, counts = build()
    assert at(before, "AAA") == PLAIN
    assert at(pack, "AAA") == [t for t in RTH if t not in GONE][-N:] and len(at(pack, "AAA")) == N
    assert at(pack, "BBB") == PLAIN                                 # another ticker keeps every candle
    old = {b["t"]: b for b in fmt.read_served(before, "AAA")}
    assert all(old[b["t"]] == b for b in fmt.read_served(pack, "AAA") if b["t"] in old)
    assert (st["no_trade"], st["no_trade_copies"], st["symbols"], st["short"]) == (3, 1, 2, 0)
    assert counts["AAA"][("no_trade", None)] == 3 and ("no_trade", None) not in counts["BBB"]


@pytest.mark.parametrize("how", [None, "0", "on", "true", "2"])
def test_off_is_byte_for_byte_what_it_was(listed, monkeypatch, how):
    before, st0, _ = build()
    listed({"15": {"AAA": GONE}}, how or "")
    if how is None:
        monkeypatch.delenv(nt.ENV)
    pack, st, _ = build()
    assert pack == before and set(st) == set(st0) and "no_trade" not in ffseed.manifest_entry("15", "B", pack, st)
    assert nt.say("B", {"tfs": {"15": ffseed.manifest_entry("15", "B", pack, st)}}) is None


def test_dry_counts_the_same_and_leaves_out_nothing(listed):
    before, _, _ = build()
    listed({"15": {"AAA": GONE, "BBB": GONE[:1]}}, "dry")
    pack, st, _ = build()
    assert pack == before and (st["no_trade"], st["no_trade_copies"]) == (4, 2)


def test_only_the_candles_of_the_records_own_span_are_counted(listed):
    listed({"15": {"AAA": [RTH[0], RTH[5], RTH[-7]]}})               # the record begins at RTH[37] with one refilled
    pack, st, _ = build()
    assert at(pack, "AAA") == [t for t in RTH if t != RTH[-7]][-N:] and st["no_trade"] == 1


def test_a_listed_time_the_store_does_not_hold_changes_nothing(listed):
    before, _, _ = build()
    listed({"15": {"AAA": [RTH[-7] + 300]}})
    pack, st, _ = build()
    assert pack == before and (st["no_trade"], st["no_trade_copies"]) == (0, 0)


def test_another_timeframe_or_another_ticker_is_not_touched(listed):
    before, _, _ = build()
    listed({"30": {"AAA": GONE}, "15": {"CCC": GONE}})
    pack, st, _ = build()
    assert pack == before and st["no_trade"] == 0


def test_a_series_read_from_every_row_is_still_named_whole(listed):
    few = [b for b in ROWS if b["t"] >= RTH[-100]]
    listed({"15": {"AAA": GONE}})
    pack, st, _ = build(rows=few, series_whole=lambda s, tf: True)
    assert at(pack, "AAA") == [t for t in RTH[-100:] if t not in GONE]
    assert set(fmt.read_trailer(pack)["rth_whole"]) == {"AAA", "BBB"} and st["short"] == 2


def test_a_first_read_full_of_listed_candles_is_followed_by_another(listed):
    """(a76c, review of #6932) What the store gave (`raw`) says whether there is more to read, never what is left of it: a
    read that came back as long as it was asked for is not the whole series, however many of its candles are listed."""
    days = _trading_days(date(2026, 8, 3), 77)
    assert days[-1] == ASOF
    rows = [b for d in days for b in _eth_day(d, 15)]                # 77 days of 64, 26 of them in the session: 2,002
    rth = [b["t"] for b in rows if ffseed.is_rth_bar(b["t"])]
    first = ffseed.FIRST_PAINT_READ["15"]
    got = [b["t"] for b in rows[-first:] if ffseed.is_rth_bar(b["t"])]
    assert len(rows) > first and N < len(got) < 2 * N
    gone = got[-1 - 2 * (len(got) - N + 20):-1:2]                    # every other one of the newest: 20 too few are left
    listed({"15": {"AAA": gone}})
    pack, st, _ = build(rows=rows, series_whole=lambda s, tf: True)
    assert at(pack, "AAA") == [t for t in rth if t not in set(gone)][-N:] and at(pack, "BBB") == rth[-N:]
    assert not fmt.read_trailer(pack).get("rth_whole") and st["short"] == 0


def test_a_ticker_that_is_not_packed_is_not_counted(listed):
    listed({"15": {"AAA": GONE, "BBB": GONE}})
    pack, st, _ = build(complete=lambda s, tf: s == "BBB")
    assert set(fmt.read_trailer(pack)["symbols"]) == {"BBB"} and (st["no_trade"], st["no_trade_copies"]) == (3, 1)


@pytest.mark.parametrize("bad, says", [
    (dict(count={"15": [1, 4]}), "3 candles, it says"),
    (dict(count={"15": [2, 3]}), "1 copies"),
    (dict(v=2), "version"),
    (dict(tfs={"D": {"AAA": GONE}}), "timeframe"),
    (dict(tfs={"15": {"AAA": text(GONE).replace(" ", " 0 ", 1)}}), "step 1 is 0"),
    (dict(tfs={"15": {"AAA": text(GONE) + " -3"}}), "step 3 is -3"),
    (dict(tfs={"15": {"AAA": text(GONE) + " ?"}}), "invalid literal"),
    (dict(tfs={"15": {"AAA": [nt.END_T]}}), "outside the days"),
    (dict(tfs={"15": {"AAA": [nt.FIRST_T - 300]}}), "outside the days"),
    (dict(tfs={"15": {"AAA": GONE}, "30": {"AAA": [nt.END_T]}}), "outside the days"),
])
def test_a_list_that_is_not_what_it_says_leaves_out_nothing_and_the_build_says_so(listed, bad, says):
    before, _, _ = build()
    listed(**{"tfs": {"15": {"AAA": GONE}}, **bad})
    pack, st, _ = build()
    assert pack == before and says in st["no_trade_none"] and "no_trade" not in st
    line = nt.say("B", {"tfs": {"15": ffseed.manifest_entry("15", "B", pack, st)}})
    assert "NOTHING IS LEFT OUT of 1 packs" in line and says in line


def test_without_the_file_nothing_is_left_out(listed, monkeypatch, tmp_path):
    before, _, _ = build()
    monkeypatch.setenv(nt.ENV, "1")
    monkeypatch.setattr(nt, "PATH", str(tmp_path / "none.json"))
    pack, st, _ = build()
    assert pack == before and "FileNotFoundError" in st["no_trade_none"]


@pytest.mark.parametrize("most, goes", [("3", True), ("2", False), ("", True), ("many", False), ("0", False)])
def test_more_candles_than_the_limit_leave_out_nothing(listed, monkeypatch, most, goes):
    before, _, _ = build()
    listed({"15": {"AAA": GONE}})
    monkeypatch.setenv(nt.MAX_ENV, most)
    pack, st, _ = build()
    assert (pack != before) is goes and ("no_trade" in st) is goes
    assert goes or "it holds 3 candles, the limit is" in st["no_trade_none"]


def whole_build(**kw):
    table = {(s, "15"): ROWS for s in ("AAA", "BBB", "XXX")}
    return ffseed.build(tfs=["15"], symbols=["AAA", "BBB"], ext_symbols=["XXX"], asof=ASOF, read=_fake_read(table),
                        now=datetime(2026, 11, 19, 1, 31, tzinfo=ZoneInfo("UTC")), min_symbols=1, complete=_ALL, **kw)


@pytest.mark.parametrize("how, words", [("1", "left out: "), ("dry", "would be left out (dry: nothing is): ")])
def test_the_build_says_it_in_one_line_and_in_the_manifest(listed, caplog, how, words):
    listed({"15": {"AAA": GONE, "XXX": GONE[:2]}}, how)
    with caplog.at_level("WARNING"):
        built = whole_build()
    lines = [r.getMessage() for r in caplog.records if "[ffseed-no-trade]" in r.getMessage()]
    assert lines == ["[ffseed-no-trade] build=20261119T0131Z: 5 candles of 2 copies " + words
                     + "15 1/3, ext/15 1/2 (copies/candles; list of 2026-12-30, 5 candles, limit 600000)"]
    m = built["manifest"]
    assert m["tfs"]["15"]["no_trade"] == {"how": "on" if how == "1" else "dry", "copies": 1, "candles": 3,
                                          "list": "2026-12-30, 5 candles"}
    assert m["ext"]["15"]["no_trade"]["candles"] == 2
    left = set(GONE[2:]) if how == "1" else set(GONE)
    assert set(GONE) & set(at(built["packs"]["ext/15"], "XXX")) == left


def test_off_the_build_says_nothing(listed, caplog):
    listed({"15": {"AAA": GONE}}, "0")
    with caplog.at_level("INFO"):
        built = whole_build()
    assert not [r for r in caplog.records if "no-trade" in r.getMessage()] and "no_trade" not in built["manifest"]["tfs"]["15"]
